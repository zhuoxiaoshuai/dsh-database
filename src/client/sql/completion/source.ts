import { completionStatus, currentCompletions, startCompletion, type Completion, type CompletionContext, type CompletionSource } from '@codemirror/autocomplete'
import { skipRegion } from '../../../shared/sql-lex.ts'
import type { EditorView } from '@codemirror/view'
import type { Connection, Dialect } from '../../../shared/workbench.ts'
import type { SchemaCache } from '../../schema/schema-cache.ts'
import { analyzeContext, buildCompletion, isInsideCommentOrLiteral, locateCompletionStatement, matchSuggestion, resolveCompletionScopes, resolveScope, shouldOfferCompletions, type QueryScope, type Suggestion } from './engine.ts'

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

type CompletionOption = { label: string; apply: string; type?: string; detail?: string; info?: string; boost: number; match: number[] }

const COMPLETION_ICON: Record<string, string> = { table: 'namespace', column: 'property', keyword: 'keyword' }

function ensureMetadata(live: CompletionLive, scope: QueryScope): void {
  if (!live.connection || !live.cache || !live.schema) return
  live.cache.warmSchema(live.connection, live.schema)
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

function rankSuggestions(typed: string, suggestions: Suggestion[]): CompletionOption[] {
  const ranked: { item: Suggestion; score: number; match: number[] }[] = []
  for (const item of suggestions) {
    const matched = matchSuggestion(typed, item)
    if (matched.score > 0) ranked.push({ item, score: matched.score, match: matched.ranges })
  }
  ranked.sort((a, b) => b.score - a.score || b.item.boost - a.item.boost || a.item.label.localeCompare(b.item.label))
  return ranked.map(({ item, match }) => {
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
      label: item.label, apply: item.insert, type: COMPLETION_ICON[item.kind] || item.kind, detail: item.detail, boost: item.boost, match,
      ...(lines.length ? { info: lines.join('\n') } : {}),
    }
  })
}

function computeFromScope(live: CompletionLive, statementSql: string, offset: number, typed: string, explicit: boolean, scope: QueryScope): { options: CompletionOption[]; pending: string[] } | null {
  const analyzed = analyzeContext(statementSql, offset, live.dialect)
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
  return { options: rankSuggestions(typed, suggestions), pending }
}

function prepareCompletion(live: CompletionLive, sql: string, pos: number) {
  const { statement, offset } = statementAt(sql, pos, live.dialect)
  return {
    statement,
    offset,
    word: completionIdentifierRange(statement.sql, offset, live.dialect),
    scopes: resolveCompletionScopes(statement.sql, live.dialect, offset),
  }
}

function computePrepared(live: CompletionLive, prepared: ReturnType<typeof prepareCompletion>, typed: string, explicit: boolean) {
  return computeFromScope(live, prepared.statement.sql, prepared.offset, typed, explicit, prepared.scopes.at)
}

export function computeCompletion(live: CompletionLive, sql: string, pos: number, typed: string, explicit: boolean): { options: CompletionOption[]; pending: string[] } | null {
  return computePrepared(live, prepareCompletion(live, sql, pos), typed, explicit)
}


function listedOptions(live: CompletionLive, sql: string, pos: number): CompletionOption[] {
  const prepared = prepareCompletion(live, sql, pos)
  const computed = computePrepared(live, prepared, prepared.word.typed, false)
  if (!computed) return []
  return computed.options
}

function optionFingerprint(options: readonly { label: string; apply?: unknown; type?: string; detail?: string }[]): string {
  return options.map(item => `${item.label}\0${typeof item.apply === 'string' ? item.apply : ''}\0${item.type || ''}\0${item.detail || ''}`).join('\n')
}

export function completionOptionFingerprint(live: CompletionLive, sql: string, pos: number): string {
  return optionFingerprint(listedOptions(live, sql, pos))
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
}): { action: 'start' | 'skip'; seen: CompletionRefreshSeen; fingerprint?: string } {
  const { focused, live, sql, pos, status, openFingerprint, seen } = input
  if (!focused || !live.connection || !live.cache) return { action: 'skip', seen }
  if (isInsideCommentOrLiteral(sql, pos, live.dialect)) return { action: 'skip', seen }
  if (status === 'pending' && !openFingerprint) return { action: 'skip', seen }
  if (status === 'active' || status === 'pending') {
    const next = completionOptionFingerprint(live, sql, pos)
    return { action: next === openFingerprint ? 'skip' : 'start', seen, fingerprint: next }
  }
  const { statement, offset } = statementAt(sql, pos, live.dialect)
  const analyzed = analyzeContext(statement.sql, offset, live.dialect)
  const next = { ...seen }
  if (analyzed.type === 'table') {
    const count = live.cache.tablesSnapshot(live.connection, live.schema)?.length || 0
    const prev = seen.tables
    next.tables = count
    return { action: prev === 0 && count > 0 ? 'start' : 'skip', seen: next }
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
  const fingerprint = completionOptionFingerprint(live, sql, pos)
  return { action: seen.fingerprint !== undefined && fingerprint && seen.fingerprint !== fingerprint ? 'start' : 'skip', seen: { ...seen, fingerprint }, fingerprint }
}

export function createEditorCompletionRefresh(start: (view: EditorView) => boolean = startCompletion) {
  let seen: CompletionRefreshSeen = { tables: -1, intoColumns: '' }
  let shown = '', dismissed = '', position = ''
  const refresh = (view: EditorView, live: CompletionLive) => {
    const sql = view.state.doc.toString()
    const pos = view.state.selection.main.head
    const at = `${sql}\0${pos}`
    if (at !== position) { position = at; dismissed = ''; seen = { tables: -1, intoColumns: '', fingerprint: '' }; shown = '' }
    if (dismissed === at || view.composing) return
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
    })
    seen = result.seen
    if (listed.length) shown = listedFingerprint
    if (result.action === 'start') {
      shown = result.fingerprint ?? completionOptionFingerprint(live, sql, pos)
      start(view)
    }
  }
  refresh.observe = (view: EditorView, live: CompletionLive) => {
    const sql = view.state.doc.toString(), pos = view.state.selection.main.head
    position = `${sql}\0${pos}`; dismissed = ''; shown = ''
    seen = { tables: live.connection && live.cache ? live.cache.tablesSnapshot(live.connection, live.schema)?.length || 0 : -1, intoColumns: '' }
  }
  refresh.record = (sql: string, pos: number, signature: string, pending: boolean) => {
    if (`${sql}\0${pos}` !== position) return
    seen = { ...seen, fingerprint: signature, pending }
  }
  refresh.dismiss = (view: EditorView) => { dismissed = `${view.state.doc.toString()}\0${view.state.selection.main.head}` }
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

export type SqlCompletionSource = ((context: CompletionContext) => ReturnType<CompletionSource>) & { requery(view: EditorView): boolean }

export function createSqlCompletionSource(getLive: () => CompletionLive, session?: { record(sql: string, pos: number, signature: string, pending: boolean): void }): SqlCompletionSource {
  let requeryState: EditorView['state'] | null = null
  let previousOptions = new Map<string, Completion>()
  const source = ((context: CompletionContext) => {
    const live = getLive(), text = context.state.doc.toString()
    const explicit = context.explicit && context.state !== requeryState
    requeryState = null
    if (context.aborted || isInsideCommentOrLiteral(text, context.pos, live.dialect)) return null
    const prepared = prepareCompletion(live, text, context.pos)
    ensureMetadata(live, prepared.scopes.all)
    const word = prepared.word
    const from = prepared.statement.start + word.from, to = prepared.statement.start + word.to
    // 同一份候选只组装一次：等待列元数据后重算时才重新走 computeFromScope。
    const finish = (computed: { options: CompletionOption[]; pending: string[] } | null) => {
      if (context.aborted) return null
      session?.record(text, context.pos, optionFingerprint(computed?.options || []), (computed?.pending.length || 0) > 0)
      if (!computed?.options.length) return null
      const matches = new Map<Completion, number[]>()
      const nextOptions = new Map<string, Completion>()
      const options = computed.options.map(item => {
        const { match, ...option } = item
        const apply = word.quote && item.type !== 'keyword'
          ? word.inside
            ? item.apply.replaceAll(word.closeQuote, word.closeQuote + word.closeQuote)
            : word.quote + item.apply.replaceAll(word.closeQuote, word.closeQuote + word.closeQuote) + word.closeQuote
          : item.apply
        const candidate = apply === item.apply ? option : { ...option, apply }
        const key = `${candidate.label}\0${candidate.apply}\0${candidate.type || ''}\0${candidate.detail || ''}\0${candidate.info || ''}\0${candidate.boost}`
        const completion = previousOptions.get(key) ?? candidate
        nextOptions.set(key, completion)
        matches.set(completion, match)
        return completion
      })
      previousOptions = nextOptions
      return { from, to, options, filter: false, getMatch: (completion: Completion) => matches.get(completion) || [] }
    }
    const computed = computePrepared(live, prepared, word.typed, explicit)
    // Warm metadata is synchronous, so an available list does not become pending again.
    if (explicit && computed?.pending.length) return waitForColumns(live, computed.pending).then(() => finish(computePrepared(live, prepared, word.typed, explicit)))
    return finish(computed)
  }) as SqlCompletionSource
  source.requery = (view: EditorView) => {
    if (view.composing) return false
    const started = startCompletion(view)
    requeryState = started ? view.state : null
    return started
  }
  return source
}
