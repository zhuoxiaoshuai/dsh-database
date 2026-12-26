import { completionStatus, currentCompletions, startCompletion, type Completion, type CompletionContext, type CompletionResult, type CompletionSource } from '@codemirror/autocomplete'
import { skipRegion } from '../../../shared/sql-lex.ts'
import type { EditorView } from '@codemirror/view'
import type { Connection, Dialect } from '../../../shared/workbench.ts'
import { supportsTableStats } from '../../../shared/workbench.ts'
import type { SchemaCache } from '../../schema/schema-cache.ts'
import { adoptCompletionOption } from '../../completion/option-reuse.ts'
import { analyzeContext, buildCompletion, isInsideCommentOrLiteral, locateCompletionStatement, matchSuggestion, resolveCompletionScopes, resolveScope, shouldOfferCompletions, type QueryScope, type Suggestion } from './engine.ts'
import { sqlSnippetCompletions } from './snippets.ts'
import { sharedCompletionUsageStore, type CompletionUsageReader, type CompletionUsageStore, type CompletionUsageTarget } from './usage.ts'

export { opensTableSlot } from './engine.ts'

const IDENT_PREFIX = /[`"\p{L}\p{N}_$#]*$/u

/** 只覆盖光标左侧当前标识符；接受候选时不改动光标右侧内容。 */
export function completionIdentifierRange(text: string, pos: number, dialect: Dialect) {
  for (let index = 0; index < pos;) {
    const region = skipRegion(text, index, dialect)
    if (region.kind === 'quotedIdent' && pos > index && pos <= region.index) {
      const open = text[index], close = open === '[' ? ']' : open
      const afterClose = region.closed && pos === region.index
      const end = afterClose ? pos - 1 : pos
      const typed = text.slice(index + 1, end).replaceAll(close + close, close)
      if (region.closed && pos < region.index) {
        return { from: index + 1, to: pos, typed, quote: open, closeQuote: close, inside: true }
      }
      return { from: index, to: pos, typed, quote: open, closeQuote: close, inside: false }
    }
    index = region.kind ? Math.max(index + 1, region.index) : index + 1
  }
  const prefix = text.slice(0, pos).match(IDENT_PREFIX)?.[0] || ''
  return { from: pos - prefix.length, to: pos, typed: prefix, quote: '', closeQuote: '', inside: false }
}

export type CompletionLive = {
  dialect: Dialect
  schema: string
  connection?: Connection
  cache?: SchemaCache
}

const EXPLICIT_WAIT_MS = 500
const EXPLICIT_WAIT_TABLES = 4

type CompletionApply = NonNullable<Completion['apply']>
type CompletionOption = { label: string; apply: CompletionApply; type?: string; detail?: string; info?: string; boost: number; match: number[]; usage?: CompletionUsageTarget }
type RankedOption = Omit<CompletionOption, 'apply'> & { apply: string; kind: Suggestion['kind']; alias?: string; joinOn?: boolean }

const COMPLETION_ICON: Record<string, string> = { table: 'namespace', column: 'property', keyword: 'keyword' }

// 与目录首屏一致，只为排名最靠前的一屏候选提权。不能先过滤已加载项，
// 否则每次统计回包都会把下一屏排队，最终仍会扫完整个库。
const COMMENT_WINDOW = 24

function ensureTableComments(live: CompletionLive, options: CompletionOption[]): void {
  const { connection, cache, schema } = live
  if (!connection || !cache || !schema || !supportsTableStats(live.dialect)) return
  const pending = options.slice(0, COMMENT_WINDOW)
    .filter(item => item.type === 'namespace' && !item.detail && !cache.statsStatus(connection, schema, item.label))
    .map(item => item.label)
  if (pending.length) cache.loadTableStats(connection, schema, pending, { priority: true })
}

function ensureMetadata(live: CompletionLive, scope: QueryScope, type: ReturnType<typeof analyzeContext>['type']): void {
  if (!live.connection || !live.cache || !live.schema) return
  live.cache.warmSchema(live.connection, live.schema)
  // 表和关键字候选只依赖目录，逗号后的半截表名也可能落在关键字上下文。
  if (type === 'table' || type === 'keyword') return
  const grouped = new Map<string, string[]>()
  const add = (schemaName: string | undefined, table: string) => {
    if (!schemaName || !table || table === '*') return
    const list = grouped.get(schemaName) || []
    list.push(table)
    grouped.set(schemaName, list)
  }
  for (const ref of scope.tables) {
    if (ref.columns?.length || ref.star?.length) {
      for (const entry of ref.star || []) add(entry.database || live.schema, entry.table)
      continue
    }
    add(ref.database || live.schema, ref.table)
  }
  for (const [schemaName, names] of grouped) live.cache.prefetchColumns(live.connection, schemaName, names)
}


function statementAt(sql: string, pos: number, dialect: Dialect) {
  const statement = locateCompletionStatement(sql, pos, dialect)
  return { statement, offset: pos - statement.start }
}

function suggestionUsageTarget(live: CompletionLive, item: Suggestion): CompletionUsageTarget | undefined {
  if (item.kind === 'keyword') return { kind: 'keyword', keyword: item.label }
  if (!live.connection?.id || !live.schema) return undefined
  if (item.kind === 'table') {
    return { kind: 'table', connectionId: live.connection.id, dialect: live.dialect, schema: live.schema, table: item.label }
  }
  if (!item.origin?.table) return undefined
  return {
    kind: 'column',
    connectionId: live.connection.id,
    dialect: live.dialect,
    schema: item.origin.database || live.schema,
    table: item.origin.table,
    column: item.label,
  }
}

function rankSuggestions(live: CompletionLive, typed: string, suggestions: Suggestion[], usage?: CompletionUsageReader): RankedOption[] {
  const ranked: { item: Suggestion; score: number; tier: number; match: number[]; usage?: CompletionUsageTarget; count: number; lastUsedAt: number }[] = []
  for (const item of suggestions) {
    const matched = matchSuggestion(typed, item)
    if (matched.score <= 0) continue
    const target = suggestionUsageTarget(live, item)
    const used = target ? usage?.get(target) : undefined
    ranked.push({ item, score: matched.score, tier: matched.tier, match: matched.ranges, usage: target, count: used?.count || 0, lastUsedAt: used?.lastUsedAt || 0 })
  }
  ranked.sort((a, b) => (
    b.tier - a.tier
    || b.item.boost - a.item.boost
    || b.count - a.count
    || b.lastUsedAt - a.lastUsedAt
    || b.score - a.score
    || a.item.label.localeCompare(b.item.label)
  ))
  return ranked.map(({ item, match, usage: target }) => {
    // 列表项在窄面板里会被省略号截断，键盘上下选中时只看得到半截。
    // 只有可能截断（名称/说明偏长）或注释与说明不同时，才补一份完整说明（Completion.info），
    // 否则每个候选都挂一块说明面板，反而把列表挤得更窄。
    const truncated = item.label.length > 24 || (item.detail?.length ?? 0) > 24
    const lines = truncated || (item.comment && item.comment !== item.detail)
      ? [
        ...(truncated ? [`名称：${item.label}`] : []),
        ...(item.detail ? [`详情：${item.detail}`] : []),
        ...(item.comment && item.comment !== item.detail ? [`注释：${item.comment}`] : []),
      ]
      : []
    return {
      label: item.label, apply: item.insert, kind: item.kind, type: COMPLETION_ICON[item.kind] || item.kind, detail: item.detail, boost: item.boost, match,
      ...(target ? { usage: target } : {}),
      ...(lines.length ? { info: lines.join('\n') } : {}),
      ...(item.alias ? { alias: item.alias } : {}),
      ...(item.joinOn ? { joinOn: true } : {}),
    }
  })
}

const IDENTIFIER_CHAR = /[\p{L}\p{N}_$#]/u
const NO_SPACE_BEFORE = new Set([',', ';', ')', ']', '}', '.'])

function finalizeOptions(text: string, pos: number, word: ReturnType<typeof completionIdentifierRange>, options: RankedOption[]): CompletionOption[] {
  const right = text.slice(pos)
  const nextChar = right[0] ?? ''
  const wordInProgress = IDENTIFIER_CHAR.test(nextChar)
  return options.map(item => {
    const escaped = word.closeQuote ? item.apply.replaceAll(word.closeQuote, word.closeQuote + word.closeQuote) : item.apply
    const base = item.kind === 'keyword' || !word.quote
      ? item.apply
      : word.inside ? escaped : `${word.quote}${escaped}${word.closeQuote}`
    if (word.inside || wordInProgress) return finalized(item, base)
    let apply = base
    if (item.kind === 'table' && item.alias) {
      const trimmed = right.trimStart()
      const afterCondition = /^(?:ON|USING)\b/i.test(trimmed)
      if (trimmed === '' || afterCondition) {
        apply += ` ${item.alias}`
        if (trimmed === '' && item.joinOn) apply += ' ON'
      }
    }
    const blocked = nextChar !== '' && NO_SPACE_BEFORE.has(nextChar)
    const horizontalWhitespaceAfter = /^[^\S\r\n]/.test(right)
    if (nextChar === '' || (!horizontalWhitespaceAfter && !blocked)) apply += ' '
    return finalized(item, apply)
  })
}

function finalized(item: RankedOption, apply: string): CompletionOption {
  return {
    label: item.label,
    apply,
    type: item.type,
    detail: item.detail,
    boost: item.boost,
    match: item.match,
    ...(item.info ? { info: item.info } : {}),
    ...(item.usage ? { usage: item.usage } : {}),
  }
}

function computeFromScope(live: CompletionLive, typed: string, explicit: boolean, scope: QueryScope, analyzed: ReturnType<typeof analyzeContext>, usage?: CompletionUsageReader): { options: RankedOption[]; pending: string[] } | null {
  if (!shouldOfferCompletions(typed, explicit, analyzed)) return null
  const tables = live.connection && live.cache
    ? (live.cache.tablesSnapshot(live.connection, live.schema) || []).map(item => ({ name: item.name, kind: item.kind, comment: item.comment }))
    : []
  const { suggestions, pending } = buildCompletion({
    context: analyzed,
    scope,
    schema: live.schema,
    dialect: live.dialect,
    tables,
    columnsOf: (name, database) => {
      if (!live.connection || !live.cache) return undefined
      const schemaName = database || live.schema
      if (!schemaName) return undefined
      const detail = live.cache.columnsSnapshot(live.connection, schemaName, name)
      return detail?.columns?.map(column => ({ name: String(column.name || ''), type: String(column.type || ''), comment: String(column.comment || '') }))
    },
  })
  return { options: rankSuggestions(live, typed, suggestions, usage), pending }
}

function prepareCompletion(live: CompletionLive, sql: string, pos: number) {
  const { statement, offset } = statementAt(sql, pos, live.dialect)
  return {
    text: sql,
    pos,
    statement,
    offset,
    word: completionIdentifierRange(statement.sql, offset, live.dialect),
    scopes: resolveCompletionScopes(statement.sql, live.dialect, offset),
    analyzed: analyzeContext(statement.sql, offset, live.dialect),
  }
}

function snippetOptions(live: CompletionLive, prepared: ReturnType<typeof prepareCompletion>): CompletionOption[] {
  if (!prepared.word.typed || prepared.word.quote || prepared.word.inside) return []
  if (prepared.analyzed.qualifier) return []
  if (isInsideCommentOrLiteral(prepared.statement.sql, prepared.offset, live.dialect)) return []
  return sqlSnippetCompletions(prepared.word.typed).flatMap(item => item.apply ? [{
    label: item.label,
    apply: item.apply,
    type: item.type,
    detail: item.detail,
    boost: item.boost ?? -1,
    match: [],
  }] : [])
}

function computePrepared(live: CompletionLive, prepared: ReturnType<typeof prepareCompletion>, typed: string, explicit: boolean, usage?: CompletionUsageReader) {
  const computed = computeFromScope(live, typed, explicit, prepared.scopes.at, prepared.analyzed, usage)
  if (!computed) return null
  return {
    options: [...finalizeOptions(prepared.text, prepared.pos, prepared.word, computed.options), ...snippetOptions(live, prepared)],
    pending: computed.pending,
  }
}

export function computeCompletion(live: CompletionLive, sql: string, pos: number, typed: string, explicit: boolean, usage?: CompletionUsageReader): { options: CompletionOption[]; pending: string[] } | null {
  return computePrepared(live, prepareCompletion(live, sql, pos), typed, explicit, usage)
}


function completionSnapshot(live: CompletionLive, sql: string, pos: number, explicit: boolean, usage?: CompletionUsageReader) {
  const prepared = prepareCompletion(live, sql, pos)
  const computed = computePrepared(live, prepared, prepared.word.typed, explicit, usage)
  return { prepared, computed }
}

export type CompletionSnapshot = ReturnType<typeof completionSnapshot>

function optionFingerprint(options: readonly { label: string; apply?: unknown; type?: string; detail?: string }[]): string {
  return options.map(item => `${item.label}\0${typeof item.apply === 'string' ? item.apply : ''}\0${item.type || ''}\0${item.detail || ''}`).join('\n')
}

export function completionOptionFingerprint(live: CompletionLive, sql: string, pos: number, usage?: CompletionUsageReader): string {
  return optionFingerprint(completionSnapshot(live, sql, pos, true, usage).computed?.options || [])
}

export type CompletionRefreshSeen = { tables: number; intoColumns: string; fingerprint?: string; pending?: boolean }

/** 列表已开时指纹不变不重启；未开时只在表清单 0→N、INSERT 列首次就绪，或上次缺元数据的表达式候选指纹变化时打开。 */
export function completionRefreshAction(input: {
  focused: boolean
  live: CompletionLive
  sql: string
  pos: number
  status: 'active' | 'pending' | null
  openFingerprint: string
  seen: CompletionRefreshSeen
  usage?: CompletionUsageReader
}): { action: 'start' | 'skip'; seen: CompletionRefreshSeen; fingerprint?: string; snapshot?: CompletionSnapshot } {
  const { focused, live, sql, pos, status, openFingerprint, seen, usage } = input
  if (!focused || !live.connection || !live.cache) return { action: 'skip', seen }
  if (isInsideCommentOrLiteral(sql, pos, live.dialect)) return { action: 'skip', seen }
  if (status === 'pending' && !openFingerprint) return { action: 'skip', seen }
  if (status === 'active' || status === 'pending') {
    // 已展开的列表按显式口径比较，避免 WHERE 空槽位被隐式规则关掉。
    const snapshot = completionSnapshot(live, sql, pos, true, usage)
    const next = optionFingerprint(snapshot.computed?.options || [])
    return next === openFingerprint ? { action: 'skip', seen, fingerprint: next }
      : { action: 'start', seen, fingerprint: next, snapshot }
  }
  const { statement, offset } = statementAt(sql, pos, live.dialect)
  const analyzed = analyzeContext(statement.sql, offset, live.dialect)
  const next = { ...seen }
  if (analyzed.type === 'table') {
    const count = live.cache.tablesSnapshot(live.connection, live.schema)?.length || 0
    const prev = seen.tables
    next.tables = count
    if (prev === 0 && count > 0) return { action: 'start', seen: next }
    if (!seen.pending || seen.fingerprint) return { action: 'skip', seen: next }
  }
  if (analyzed.type === 'column' && analyzed.lastKeyword === 'INTO') {
    const scope = resolveScope(statement.sql, live.dialect, offset)
    const ready = scope.tables
      .filter(ref => live.cache?.columnsSnapshot(live.connection!, ref.database || live.schema, ref.table)?.columns?.length)
      .map(ref => ref.table.toLowerCase())
      .sort()
      .join('\0')
    const prev = seen.intoColumns
    next.intoColumns = ready
    return { action: !prev && ready ? 'start' : 'skip', seen: next }
  }
  if (!seen.pending) return { action: 'skip', seen }
  const fingerprint = completionOptionFingerprint(live, sql, pos, usage)
  return { action: seen.fingerprint !== undefined && fingerprint && seen.fingerprint !== fingerprint ? 'start' : 'skip', seen: { ...next, fingerprint }, fingerprint }
}

function createEditorCompletionRefresh(start: (view: EditorView) => boolean, cancelSearch: () => void, usage?: CompletionUsageReader) {
  let seen: CompletionRefreshSeen = { tables: -1, intoColumns: '' }
  let shown = '', dismissed = '', position = ''
  // CodeMirror 同步 update 先于编辑器监听器。两处按同一位置进入，后到者保留已记录的等待状态。
  const enter = (sql: string, pos: number, live: CompletionLive) => {
    const at = `${sql}\0${pos}`
    if (at === position) return
    cancelSearch()
    position = at
    dismissed = ''
    shown = ''
    seen = { tables: live.connection && live.cache ? live.cache.tablesSnapshot(live.connection, live.schema)?.length || 0 : -1, intoColumns: '' }
  }
  const refresh = (view: EditorView, live: CompletionLive) => {
    const sql = view.state.doc.toString()
    const pos = view.state.selection.main.head
    enter(sql, pos, live)
    if (dismissed === position || view.composing) return
    const listed = currentCompletions(view.state)
    const listedFingerprint = optionFingerprint(listed)
    // pending 时 open.disabled，currentCompletions 是空的，用上次指纹避免预热 emit 反复 startCompletion。
    const openFingerprint = listed.length ? listedFingerprint : shown
    const result = completionRefreshAction({
      focused: view.hasFocus,
      live,
      sql,
      pos,
      status: completionStatus(view.state),
      openFingerprint,
      seen,
      usage,
    })
    seen = result.seen
    if (listed.length) shown = listedFingerprint
    if (result.action === 'start') {
      shown = result.fingerprint ?? completionOptionFingerprint(live, sql, pos, usage)
      refresh.snapshot = result.snapshot
      try { start(view) } finally { refresh.snapshot = undefined }
    }
  }
  refresh.snapshot = undefined as CompletionSnapshot | undefined
  refresh.enter = enter
  refresh.reopen = () => { dismissed = '' }
  refresh.observe = (view: EditorView, live: CompletionLive) => enter(view.state.doc.toString(), view.state.selection.main.head, live)
  refresh.reset = () => {
    cancelSearch()
    position = dismissed = shown = ''
  }
  refresh.record = (sql: string, pos: number, signature: string, pending: boolean) => {
    if (`${sql}\0${pos}` !== position) return
    seen = { ...seen, fingerprint: signature, pending }
  }
  refresh.dismiss = (view: EditorView) => { cancelSearch(); dismissed = `${view.state.doc.toString()}\0${view.state.selection.main.head}` }
  return refresh
}

async function waitForColumns(live: CompletionLive, tables: string[]): Promise<void> {
  const cache = live.cache, connection = live.connection
  if (!cache || !connection || !live.schema) return
  const loads = tables.slice(0, EXPLICIT_WAIT_TABLES).map(name => cache.loadColumns(connection, live.schema, name, { batched: true }).then(() => {}).catch(() => {}))
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>(resolve => { timer = setTimeout(resolve, EXPLICIT_WAIT_MS) })
  try {
    await Promise.race([Promise.all(loads).then(() => {}), timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export type SqlCompletionSource = ((context: CompletionContext) => ReturnType<CompletionSource>) & {
  refresh: ReturnType<typeof createEditorCompletionRefresh>
  requery(view: EditorView): boolean
  prepareRightMove?(view: EditorView): void
  recordAccepted(completion: Completion): void
}

function emptyCompletionResult(prepared: ReturnType<typeof prepareCompletion>): CompletionResult {
  return {
    from: prepared.statement.start + prepared.word.from,
    to: prepared.statement.start + prepared.word.to,
    options: [],
    filter: false,
  }
}

export function createSqlCompletionSource(getLive: () => CompletionLive, observer?: { record(sql: string, pos: number, signature: string, pending: boolean): void }, usage?: CompletionUsageStore): SqlCompletionSource {
  let requeryState: EditorView['state'] | null = null
  let extendNextResult = false
  let stopSearch: (() => void) | undefined
  const usageStore = usage || sharedCompletionUsageStore()
  function cancelSearch() {
    stopSearch?.()
    stopSearch = undefined
  }
  const session = createEditorCompletionRefresh(view => source.requery(view), cancelSearch, usageStore)
  function record(text: string, pos: number, computed: CompletionSnapshot['computed']) {
    const signature = optionFingerprint(computed?.options || [])
    const pending = !!computed?.pending.length || !!stopSearch
    session.record(text, pos, signature, pending)
    observer?.record(text, pos, signature, pending)
  }
  let previousOptions = new Map<string, Completion>()
  let acceptedTargets = new WeakMap<Completion, CompletionUsageTarget>()

  function buildResult(
    text: string,
    pos: number,
    prepared: ReturnType<typeof prepareCompletion>,
    computed: { options: CompletionOption[]; pending: string[] } | null,
    explicit: boolean,
  ): CompletionResult | null {
    record(text, pos, computed)
    if (!computed?.options.length) return null
    const matches = new Map<Completion, number[]>()
    const nextOptions = new Map<string, Completion>()
    const nextTargets = new WeakMap<Completion, CompletionUsageTarget>()
    const options = computed.options.map(item => {
      const { match, usage: target, ...option } = item
      const completion = adoptCompletionOption(previousOptions, nextOptions, option)
      matches.set(completion, match)
      if (target) nextTargets.set(completion, target)
      return completion
    })
    previousOptions = nextOptions
    acceptedTargets = nextTargets
    return {
      from: prepared.statement.start + prepared.word.from,
      to: prepared.statement.start + prepared.word.to,
      options,
      filter: false,
      getMatch: completion => matches.get(completion) || [],
      // 文档或光标变化时同步重算候选，CodeMirror 不再把已打开的列表置为 pending（disabled 隐藏）
      // 或关闭后重新查询，弹层容器保持挂载，只在原位置更新内部候选。
      update: (_current, _from, _to, next) => updateResult(next.state, next.pos, explicit),
    }
  }

  function query(live: CompletionLive, text: string, pos: number, explicit: boolean) {
    // 刷新快照只在当前同步 dispatch 内有效，不跨异步请求或连接复用。
    session.enter(text, pos, live)
    const snapshot = session.snapshot
    const { prepared, computed } = snapshot?.prepared.text === text && snapshot.prepared.pos === pos
      ? snapshot : completionSnapshot(live, text, pos, explicit, usageStore)
    ensureMetadata(live, prepared.scopes.all, prepared.analyzed.type)
    if (computed && (prepared.analyzed.type === 'table' || prepared.analyzed.type === 'keyword')) {
      ensureTableComments(live, computed.options)
      // 普通前缀仅匹配已有元数据。中文搜索跨批次共享到光标离开，途中命中不能截断后续批次。
      if (!stopSearch && live.cache && live.connection && !prepared.analyzed.qualifier && /\p{Script=Han}/u.test(prepared.word.typed)) {
        stopSearch = live.cache.deferTableComments(live.connection, live.schema)
      }
    }
    return { prepared, computed }
  }

  function updateResult(state: CompletionContext['state'], pos: number, explicit: boolean): CompletionResult | null {
    const live = getLive()
    const text = state.doc.toString()
    if (isInsideCommentOrLiteral(text, pos, live.dialect)) {
      cancelSearch()
      return { from: pos, to: pos, options: [], filter: false }
    }
    const { prepared, computed } = query(live, text, pos, explicit)
    if (!computed?.options.length) {
      record(text, pos, computed)
      // 仍在等列元数据时交回查询流程；确实无候选则返回空结果，让弹层在同一事务里关闭。
      return computed?.pending.length ? null : emptyCompletionResult(prepared)
    }
    const result = buildResult(text, pos, prepared, computed, explicit)
    // 向右移动前的临时扩展：只活在同一按键处理中，紧接着的 selection 事务会重算回光标左界。
    return result && extendNextResult ? { ...result, to: state.doc.length } : result
  }

  const source = ((context: CompletionContext) => {
    const live = getLive(), text = context.state.doc.toString()
    const explicit = context.explicit && context.state !== requeryState
    requeryState = null
    if (context.aborted) return null
    if (explicit) session.reopen()
    if (isInsideCommentOrLiteral(text, context.pos, live.dialect)) { cancelSearch(); return null }
    const { prepared, computed } = query(live, text, context.pos, explicit)
    const finish = (computed: ReturnType<typeof computePrepared>) => {
      if (context.aborted) return null
      return buildResult(text, context.pos, prepared, computed, explicit)
    }
    // Warm metadata is synchronous, so an available list does not become pending again.
    if (explicit && computed?.pending.length) return waitForColumns(live, computed.pending).then(() => finish(computePrepared(live, prepared, prepared.word.typed, explicit, usageStore)))
    return finish(computed)
  }) as SqlCompletionSource
  source.refresh = session
  source.recordAccepted = completion => {
    const target = acceptedTargets.get(completion)
    if (!target) return
    try { usageStore.record(target) } catch { /* 记录失败不影响已接受的补全文本。 */ }
  }
  source.requery = (view: EditorView) => {
    if (view.composing) return false
    // 已有结果时走同步重算事务，不重新进入 pending（否则列表会先隐藏再出现）。
    if (completionStatus(view.state) === 'active') {
      view.dispatch({ userEvent: 'input.type' })
      return true
    }
    const started = startCompletion(view)
    requeryState = started ? view.state : null
    return started
  }
  source.prepareRightMove = (view: EditorView) => {
    if (completionStatus(view.state) !== 'active') return
    extendNextResult = true
    try {
      view.dispatch({ userEvent: 'input.type' })
    } finally {
      extendNextResult = false
    }
  }
  return source
}
