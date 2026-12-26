import { SQL_FIELD_MAX_LENGTH } from '../shared/limits.ts'
import { KNOWLEDGE_TEXT_MAX_LENGTH, normalizeKnowledgeTags } from './knowledge-metadata.ts'
import { legacyDataSourceId, isSqlDataSourceId } from '../shared/data-sources/registry.ts'
import { createHash, randomUUID } from 'node:crypto'
import { archiveGuard, assertArchiveGuard, parseArchiveTargets } from './knowledge-archive-guard.ts'
import { constants, copyFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalSqlExperience, draftSqlExperience, normalizeSqlExperience, type DialectKind, type NormalizedTemplate, type TemplateFeatures } from './sql-template-normalizer.ts'
import { UNPARSED_TEMPLATE_SUMMARY } from '../shared/sql-text.ts'
import { formatSqlParseIssue, type SqlParseIssue } from '../shared/sql-parse-issue.ts'
import { latestPublishedByFamily, searchTemplates, similarTemplates, type TemplateIndex } from './sql-template-similarity.ts'
import { restoreTemplateLineages, sameTemplateLineage, isWritableLineageHead, lineageHead, markAmbiguousLineages } from './sql-template-lineage.ts'
import { writeJsonFile } from './json-file.ts'
import { knowledgePolicies } from './knowledge-policy-registry.ts'
import type { DataSourceId } from '../shared/data-sources/types.ts'
import { formatSqlExperience, sameSqlExperience } from '../shared/sql-experience.ts'
import { splitStatements } from '../shared/sql-lex.ts'
import { matchSearchFields } from '../shared/search-match.mjs'
import { buildTidyBatch, parseTidyProposals, TIDY_CHANGE_LIMIT, type TidySubject } from './knowledge-tidy.ts'
import type { KnowledgeArchiveGuard, KnowledgeClusterGroup, KnowledgeItem, KnowledgeTidyBatch, KnowledgeTidyChange, KnowledgeTidyRisk } from '../shared/knowledge.ts'

export type SqlTemplate = TemplateIndex & {
  archiveGuard?: KnowledgeArchiveGuard
  variant: string
  dialect: DialectKind | 'any'
  connectionId?: string
  /** 保存时所在的库（schema）；历史条目可能没有，树里不归属任何库，由列表页「未归属」筛选暴露。 */
  schema?: string
  originalSql: string
  /** 标题来源：auto 表示系统生成、可被后续补解析更新；user 表示用户手改过，永不自动覆盖。 */
  titleSource?: 'auto' | 'user'
  /** 合并结果里记录的来源条目 id（被并入并已归档的那些）。 */
  mergedFrom?: string[]
  /** 合并时间，用于审计和撤销时的先后判断。 */
  mergedAt?: string
  /** 只归档来源、不新增版本（保留条目自身就是结果）：撤销时不能把保留条目自己归档。 */
  mergedKeep?: boolean
  /** 仅出现在被并入的归档来源上，指向合并结果，便于“再次保存原 SQL”时反查。 */
  mergedInto?: string
  /**
   * 正文没能解析时的原因与位置（用户 2026-11-23：允许覆盖，但要说清哪里要改）。
   * 只在 parseOk=false 时存在；补解析成功后由 enrich 清掉。
   */
  parseIssue?: SqlParseIssue
}

export type SqlTemplateSummary = Omit<SqlTemplate, 'originalSql' | 'normalizedSql'>

/** 合并面板的一侧：原文、结构与语句条数一次取全，避免界面再猜。 */
export type TemplateMergeSide = {
  id: string
  title: string
  version: number
  connectionId: string
  dialect: DialectKind | 'any'
  archiveGuard: KnowledgeArchiveGuard
  sql: string
  features: TemplateFeatures
  statements: number
}

/** 不能并入的稳定原因码；界面按码出文案，不用正则匹配中文。 */
export type TemplateMergeBlockCode = 'cross-connection' | 'cross-dialect' | 'same-lineage' | 'archived' | 'not-found'

/** 不能并入的条目和原因；跨连接必须给出可读说明，而不是静默消失。 */
export type TemplateMergeBlocked = { id: string; title: string; code: TemplateMergeBlockCode; reason: string }

export type TemplateMergePreview = {
  target: TemplateMergeSide
  sides: TemplateMergeSide[]
  blocked: TemplateMergeBlocked[]
}

/** 合并回执里的来源摘要：正文哈希用于证明合并期间来源一字未改。 */
export type TemplateMergeSourceReceipt = { id: string; title: string; version: number; sha256: string }

export type TitleMigrationDecision = 'rename' | 'dedupe' | 'keep' | 'skip-archived' | 'skip-not-head'

/** 标题迁移台账的一行：改哪条、改成什么、为什么跳过。 */
export type TitleMigrationEntry = {
  id: string
  title: string
  decision: TitleMigrationDecision
  nextTitle: string
  titleSource: 'auto' | 'user'
  reason: string
}

export type TitleMigrationPlan = {
  entries: TitleMigrationEntry[]
  /** 真正需要写盘的条目（改名，或为旧标题补 titleSource）。 */
  changes: TitleMigrationEntry[]
}

type KnowledgeFile = { templates: SqlTemplate[]; commands: KnowledgeItem[]; tidies: KnowledgeTidyBatch[] }

const MAX_TEMPLATES = 500
// One proposal per connection, with each proposal referencing at least one stored item.
// Match the library capacity, including files previously written above the old load-only cap of 50.
const MAX_TIDY_BATCHES = MAX_TEMPLATES
const CLUSTER_GROUPS = 30
const CLUSTER_MEMBERS = 8
const ARCHIVE_BATCH = 20
// 每次启动补解析历史失败记录的批量上限：不是"失败阈值"，而是把后台工作量限制在一轮里。
// 依据：单条热态解析约 0.5ms，实测 20 条全部失败的补解析约 120ms，且不阻塞同步加载；
// 库容量 500 条时最多 25 次启动即可覆盖全部记录。
const REPAIR_BATCH_ON_LOAD = 20
/** 合并来源上限，与相似模板列表展示上限一致。 */
const MERGE_SOURCE_LIMIT = 5
/** `mergedFrom` 只追加的累计上限：达到即拒绝，不静默丢弃最旧 id（丢 id 等于丢撤销能力）。 */
const MERGE_HISTORY_LIMIT = 50
const TITLE_MAX_LENGTH = 40
const PLACEHOLDER_TITLE = /^SQL-\d+$/i

const OPERATION_VERBS: Record<string, string> = {
  select: '查询', insert: '写入', update: '更新', delete: '删除', merge: '合并',
  create: '建表', alter: '改表', drop: '删表', truncate: '清空',
  with: '查询', batch: '批量', unknown: 'SQL',
}

/** 按 SQL 实际内容生成可读名：操作 + 表（最多两张）+ 条件列（最多两个）。 */
function generatedTemplateTitle(features: TemplateFeatures): string {
  const verb = OPERATION_VERBS[features.operation] || 'SQL'
  const tables = features.tables.slice(0, 2).join(' / ')
  const base = tables ? `${verb} ${tables}` : verb
  const conditions = features.conditionColumns.slice(0, 2).join(', ')
  return (conditions ? `${base} · ${conditions}` : base).slice(0, TITLE_MAX_LENGTH)
}

/** 客户端标签页名 SQL-1、SQL-2 这类流水号不是有意义的标题。 */
function isPlaceholderTitle(value: string): boolean {
  return PLACEHOLDER_TITLE.test(value.trim())
}

/** 标题去重的统一实现：重名只追加序号，不改基准名，也不回收已经用掉的序号。 */
function uniqueTitle(base: string, used: Set<string>, limit: number): string {
  const trimmed = base.trim().slice(0, limit) || '未命名查询'
  if (!used.has(trimmed)) return trimmed
  // 只增不改：已存在的「xxx 2」不会因为 xxx 被删而回收，避免两条不同内容在不同时间抢同一个名字。
  for (let index = 2; index <= MAX_TEMPLATES + 1; index += 1) {
    const suffix = ` ${index}`
    const candidate = `${trimmed.slice(0, limit - suffix.length)}${suffix}`
    if (!used.has(candidate)) return candidate
  }
  return trimmed
}

function uniqueTemplateTitle(base: string, used: Set<string>): string {
  return uniqueTitle(base, used, TITLE_MAX_LENGTH)
}

/** 旧版全局判重给系统自动标题追加的 ` N` 后缀（N ≥ 2，不认前导零）；用户标题不据此改写。 */
function numberedTitleBase(title: string): string | undefined {
  const match = /^(.*\S)\s+(\d+)$/.exec(title.trim())
  if (!match) return undefined
  const suffix = Number(match[2])
  if (!Number.isSafeInteger(suffix) || suffix < 2 || match[2] !== String(suffix)) return undefined
  return match[1]
}

/** 查询标题的唯一性只在同一连接、同一数据库（schema）内判定；不同库/不同连接允许同名。 */
function templateScopeKey(item: { connectionId?: string; schema?: string }): string {
  return `${item.connectionId || ''}\u0000${item.schema || ''}`
}

/** 指定作用域内当前可见（每条版本链只有一个 head）且未被排除的标题。 */
function visibleTitles(file: KnowledgeFile, excludeIds: Set<string>, scope: { connectionId?: string; schema?: string }): Set<string> {
  const used = new Set<string>()
  const key = templateScopeKey(scope)
  for (const item of latestPublishedByFamily(file.templates)) {
    if (item.archived || item.unpublished || excludeIds.has(item.id)) continue
    if (templateScopeKey(item) !== key) continue
    used.add(item.title)
  }
  return used
}

/** 命令经验库当前可见（未归档）且未被排除的标题；命令没有版本链，跨连接、跨数据源都算同名。 */
function visibleCommandTitles(file: KnowledgeFile, excludeIds: Set<string>): Set<string> {
  const used = new Set<string>()
  for (const item of file.commands) {
    if (item.archived || excludeIds.has(item.id)) continue
    used.add(item.title)
  }
  return used
}

/** 隐藏条目转为可见时补一次去重：它的标题来自补录建议名，此前从未和可见 head 比较过。 */
function dedupeOnReveal(item: SqlTemplate, file: KnowledgeFile): void {
  if (!item.unpublished) return
  item.title = uniqueTemplateTitle(item.title, visibleTitles(file, new Set([item.id]), item))
}

function resolveTitleMeta(requested: string | undefined, features: TemplateFeatures, used: Set<string>, source?: 'auto' | 'user'): { title: string; titleSource: 'auto' | 'user' } {
  // 保存弹窗预填的是解析名：用户没改时仍按 auto 处理，后续补解析可以继续更新。
  if (source === 'auto') return { title: uniqueTemplateTitle(generatedTemplateTitle(features), used), titleSource: 'auto' }
  const text = requested?.trim() || ''
  if (!text || isPlaceholderTitle(text)) {
    return { title: uniqueTemplateTitle(generatedTemplateTitle(features), used), titleSource: 'auto' }
  }
  return { title: uniqueTemplateTitle(text, used), titleSource: 'user' }
}

function clipText(value: unknown, fallback = ''): string {
  return (typeof value === 'string' && value.trim() ? value : fallback).slice(0, KNOWLEDGE_TEXT_MAX_LENGTH)
}

/** 去重保序：合并来源是历史列表，顺序本身就是“谁先被并入”的证据。 */
function uniqueIds(values: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    const id = value.trim().slice(0, 160)
    if (!id || seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}

/** 合并标签取并集：来源的标签不能在合并后消失。 */
function mergedTags(target: SqlTemplate, sources: SqlTemplate[], input: unknown, suggested: string[]): string[] {
  const union = [...(target.tags || []), ...sources.flatMap(source => source.tags || []), ...normalizeKnowledgeTags(input)]
  const normalized = normalizeKnowledgeTags(union)
  return normalized.length ? normalized : suggested
}

function sha256NormalizedText(text: string): string {
  return createHash('sha256').update(String(text).replace(/\r\n?/g, '\n')).digest('hex')
}

/** 在原始 SQL 中定位第一个未解析语句的行/列，用于合并失败提示。 */
function locateUnparsed(sql: string, dialect: DialectKind, snippet?: string): { statement: number; line: number; column: number } | undefined {
  if (!snippet) return undefined
  const needle = snippet.replace(/…$/, '').slice(0, 40)
  if (!needle) return undefined
  const parts = splitStatements(sql, dialect)
  let cursor = 0
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]
    const found = sql.indexOf(part, cursor)
    const offset = found < 0 ? cursor : found
    cursor = found < 0 ? cursor : found + part.length
    const collapsed = part.replace(/\s+/g, ' ').trim()
    if (!collapsed.includes(needle)) continue
    const before = sql.slice(0, offset)
    const lineStart = before.lastIndexOf('\n') + 1
    return { statement: index + 1, line: before.split('\n').length, column: offset - lineStart + 1 }
  }
  return undefined
}

/**
 * 把草稿里的「哪儿不对」与第一条未解析语句的起点合成一条用户提示。
 * 只在真的跑过解析、且确实失败时返回；`draftSqlExperience` 的「先落盘后解析」不算失败。
 */
function parseIssueOf(draft: NormalizedTemplate, sql: string, dialect: DialectKind): SqlParseIssue | undefined {
  if (draft.features.parseOk || !draft.parseIssue) return undefined
  const spot = locateUnparsed(sql, dialect, draft.unparsed?.[0])
  return { reason: draft.parseIssue.reason, ...(spot ? { statement: spot.statement, line: spot.line, column: spot.column } : {}) }
}
/** 解析提示只在必要时存在：原因一句话，序号/行号是 1 起的正整数，脏值整条丢弃。 */
function sanitizeParseIssue(value: unknown): { parseIssue?: SqlParseIssue } | undefined {
  if (!value || typeof value !== 'object') return undefined
  const row = value as Record<string, unknown>
  if (typeof row.reason !== 'string' || !row.reason.trim()) return undefined
  const position = (input: unknown) => Number.isInteger(input) && (input as number) > 0 ? input as number : undefined
  return { parseIssue: {
    reason: row.reason.slice(0, 120),
    ...(position(row.statement) ? { statement: position(row.statement) } : {}),
    ...(position(row.line) ? { line: position(row.line) } : {}),
    ...(position(row.column) ? { column: position(row.column) } : {}),
  } }
}

/** 旧文件可能把 mergedFrom 写成单个字符串甚至脏值；归一为去重保序数组，非法值直接省略字段。 */
function sanitizeMergedFrom(value: unknown): { mergedFrom?: string[] } {
  const raw = typeof value === 'string' ? [value] : Array.isArray(value) ? value : []
  const ids = uniqueIds(raw.filter((item): item is string => typeof item === 'string')).slice(0, MERGE_HISTORY_LIMIT)
  return ids.length ? { mergedFrom: ids } : {}
}

function dialectOf(item: SqlTemplate): DialectKind {
  return legacyDataSourceId(item.dialect)
}

function sameTemplateContent(a: SqlTemplate, b: SqlTemplate): boolean {
  return a.id === b.id && a.version === b.version && a.originalSql === b.originalSql && a.title === b.title
    && a.summary === b.summary && JSON.stringify(a.tags) === JSON.stringify(b.tags) && a.archived === b.archived
}

function clipPreview(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, KNOWLEDGE_TEXT_MAX_LENGTH)
}

function rankKeep<T extends { updatedAt: string; usageCount?: number }>(items: T[]): T {
  return items.slice().sort((a, b) => (b.usageCount || 0) - (a.usageCount || 0) || b.updatedAt.localeCompare(a.updatedAt))[0]
}

function clusterGroups<T extends { id: string; title: string; summary: string; version: number; fingerprint: string; updatedAt: string; usageCount?: number; familyId: string; tags: string[]; connectionId?: string; sourceId?: string; dialect?: string; originalSql?: string; text?: string }>(
  items: T[],
  textOf: (item: T) => string,
): KnowledgeClusterGroup[] {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const key = item.fingerprint || `id:${item.id}`
    const list = groups.get(key)
    if (list) list.push(item)
    else groups.set(key, [item])
  }
  return [...groups.values()]
    .sort((a, b) => b.length - a.length || rankKeep(b).updatedAt.localeCompare(rankKeep(a).updatedAt))
    .slice(0, CLUSTER_GROUPS)
    .map(members => {
      const keep = rankKeep(members)
      return {
        fingerprint: keep.fingerprint,
        keepId: keep.id,
        count: members.length,
        members: members.slice().sort((a, b) => Number(b.id === keep.id) - Number(a.id === keep.id)).slice(0, CLUSTER_MEMBERS)
          .map(item => ({ id: item.id, title: item.title, summary: item.summary, version: item.version, archiveGuard: archiveGuard(item), text: clipPreview(textOf(item)) })),
      }
    })
}

function parseIdList(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`请提供${label}。`)
  if (value.length > ARCHIVE_BATCH) throw new Error(`单次最多归档 ${ARCHIVE_BATCH} 条。`)
  const ids = value.map(item => {
    if (typeof item !== 'string' || !item.trim()) throw new Error(`${label}无效。`)
    return item.trim()
  })
  if (new Set(ids).size !== ids.length) throw new Error(`${label}不能重复。`)
  return ids
}

/** 入口统一的连接标识校验：空值直接拒绝，返回值保留去空格结果。 */
function requireConnectionId(value: string | undefined): string {
  const connectionId = (value || '').trim()
  if (!connectionId) throw new Error('请提供 connectionId。')
  return connectionId
}

/** 合并请求的来源 id：去空、去重并保序；数量与自引用在入口统一拦截。 */
function mergeSourceIds(raw: readonly string[], targetId: string): string[] {
  const ids = [...new Set(raw.map(id => id.trim()).filter(Boolean))]
  if (!ids.length) throw new Error('请选择要并入的条目。')
  if (ids.length > MERGE_SOURCE_LIMIT) throw new Error(`单次最多合并 ${MERGE_SOURCE_LIMIT} 条。`)
  if (ids.includes(targetId)) throw new Error('保留条目不能同时作为被并入条目。')
  return ids
}

/** 历史条目补记库归属：已有归属不随保存页签漂移。 */
function assignSchema(target: { schema?: string }, schema: string | undefined): void {
  if (!target.schema && schema) target.schema = schema.slice(0, 160)
}

/** 返回给外部的条目投影：tags 浅拷贝防误改 + 附加当前 archiveGuard 供客户端校验。 */
function withArchiveGuard<T extends Parameters<typeof archiveGuard>[0] & { tags: string[] }>(item: T): T & { archiveGuard: KnowledgeArchiveGuard; tags: string[] } {
  return { ...item, tags: [...item.tags], archiveGuard: archiveGuard(item) }
}

export class SqlTemplateStore {
  #upgradeSource?: { path: string; version: number }
  readonly path: string
  readonly legacyPath: string
  #file?: KnowledgeFile
  #fingerprintIndex = new Map<string, string>()
  #parseQueue: Promise<void> = Promise.resolve()
  #enrichments = new Map<string, { receipt: SqlTemplate; task: Promise<SqlTemplate | undefined> }>()
  #repairScheduled = false
  constructor(root: string) {
    this.path = join(root, 'knowledge.json')
    this.legacyPath = join(root, 'sql-templates.json')
  }

  searchKnowledge(sourceId: DataSourceId, connectionId: string, query = ''): KnowledgeItem[] {
    return this.ensure().commands.filter(item => !item.archived && item.sourceId === sourceId && item.connectionId === connectionId
      && matchSearchFields(query, [
        { text: item.title, weight: 1 },
        { text: item.summary, weight: 0.6 },
        { text: item.text, weight: 0.4 },
        { text: item.tags.join(' '), weight: 0.8 },
      ]).matched)
      .map(item => withArchiveGuard(item))
  }

  getKnowledge(sourceId: DataSourceId, id: string, connectionId: string): KnowledgeItem | undefined {
    const item = this.ensure().commands.find(row => row.sourceId === sourceId && row.id === id && row.connectionId === connectionId && !row.archived)
    return item ? withArchiveGuard(item) : undefined
  }

  previewKnowledge(sourceId: DataSourceId, text: string) {
    const { fingerprint, ...analysis } = knowledgePolicies.get(sourceId).analyze(text)
    return { fingerprint, analysis, similar: [] as KnowledgeItem[] }
  }

  publishKnowledge(input: { sourceId: DataSourceId; connectionId: string; text: string; title?: string; summary?: string; tags?: string[]; id?: string; expectedVersion?: number }): KnowledgeItem {
    const connectionId = requireConnectionId(input.connectionId)
    const analysis = knowledgePolicies.get(input.sourceId).analyze(input.text)
    const { fingerprint, operation } = analysis
    const file = structuredClone(this.ensure())
    const current = input.id ? file.commands.find(item => item.id === input.id && item.sourceId === input.sourceId && item.connectionId === connectionId && !item.archived) : file.commands.find(item => item.sourceId === input.sourceId && item.connectionId === connectionId && item.fingerprint === fingerprint && !item.archived)
    if (input.id && !current) throw new Error('知识条目不存在。')
    if (input.expectedVersion !== undefined && current?.version !== input.expectedVersion) throw new Error('知识条目已更新，请刷新后再保存。')
    if (!current && file.commands.length + file.templates.length >= MAX_TEMPLATES) throw new Error('知识条目数量已达上限。')
    // 命令库同样全局去重：同名判定范围是全部可见（未归档）条目，跨连接、跨数据源都算同名；
    // 原地更新时排除自身，避免把同一条反复改名成「xxx 2」。
    const title = uniqueTitle(clipText(input.title, `${operation} 操作`), visibleCommandTitles(file, current ? new Set([current.id]) : new Set()), KNOWLEDGE_TEXT_MAX_LENGTH)
    const item: KnowledgeItem = {
      id: current?.id || randomUUID(), familyId: current?.familyId || randomUUID(), sourceId: input.sourceId, connectionId,
      text: input.text.trim(), title, summary: clipText(input.summary, `${operation} 操作`),
      tags: normalizeKnowledgeTags(input.tags), fingerprint, version: current ? current.version + 1 : 1, archived: false,
      updatedAt: new Date().toISOString(), analysis: { operation, risk: analysis.risk, semantic: analysis.semantic },
    }
    if (current) Object.assign(current, item)
    else file.commands.push(item)
    this.#commit(file)
    return withArchiveGuard(item)
  }

  renameKnowledge(sourceId: DataSourceId, id: string, connectionId: string, title: string): KnowledgeItem {
    const requested = title.replace(/\s+/g, ' ').trim()
    if (!requested) throw new Error('请提供标题。')
    const file = structuredClone(this.ensure())
    const item = file.commands.find(row => row.sourceId === sourceId && row.id === id && row.connectionId === connectionId && !row.archived)
    if (!item) throw new Error('知识条目不存在。')
    const nextTitle = uniqueTitle(clipText(requested, item.analysis.operation + ' 操作'), visibleCommandTitles(file, new Set([item.id])), KNOWLEDGE_TEXT_MAX_LENGTH)
    if (nextTitle === item.title) return withArchiveGuard(item)
    Object.assign(item, { title: nextTitle, version: item.version + 1, updatedAt: new Date().toISOString() })
    this.#commit(file)
    return withArchiveGuard(item)
  }

  archiveKnowledge(sourceId: DataSourceId, id: string, connectionId: string, guard?: unknown): { ok: true } {
    const file = structuredClone(this.ensure())
    const item = file.commands.find(row => row.sourceId === sourceId && row.id === id && row.connectionId === connectionId && !row.archived)
    if (!item) throw new Error('知识条目不存在。')
    assertArchiveGuard(item, guard)
    this.#archiveCommand(item)
    this.#commit(file)
    return { ok: true }
  }

  clusterKnowledge(sourceId: DataSourceId, connectionId: string): KnowledgeClusterGroup[] {
    return clusterGroups(this.searchKnowledge(sourceId, connectionId), item => item.text)
  }

  archiveKnowledgeDuplicates(sourceId: DataSourceId, connectionId: string, keepId: string, ids: string[], guards?: unknown): { ok: true; archived: string[] } {
    const list = parseIdList(ids, '归档列表')
    const expected = parseArchiveTargets(guards, [keepId, ...list])
    const keep = this.getKnowledge(sourceId, keepId, connectionId)
    if (!keep) throw new Error('保留的知识条目不存在。')
    assertArchiveGuard(keep, expected.get(keepId))
    if (list.includes(keepId)) throw new Error('不能归档保留条目。')
    const file = structuredClone(this.ensure())
    const archived: string[] = []
    for (const id of list) {
      const item = file.commands.find(row => row.sourceId === sourceId && row.id === id && row.connectionId === connectionId && !row.archived)
      if (!item) throw new Error('待归档知识条目不存在。')
      assertArchiveGuard(item, expected.get(id))
      if (item.fingerprint !== keep.fingerprint) throw new Error('只能归档同一指纹的重复经验。')
      this.#archiveCommand(item)
      archived.push(id)
    }
    this.#commit(file)
    return { ok: true, archived }
  }

  list(): SqlTemplate[] {
    return this.ensure().templates.map(item => withArchiveGuard(item))
  }

  get(id: string, publishedOnly = false, latest = false): SqlTemplate | undefined {
    const templates = this.ensure().templates
    const item = templates.find(row => row.id === id)
    if (!item || item.archived || (publishedOnly && item.unpublished)) return undefined
    if (!latest) return withArchiveGuard(item)
    const head = lineageHead(templates, item)
    if (!head || head.archived || head.lineageAmbiguous || item.lineageAmbiguous) return undefined
    return withArchiveGuard(head)
  }

  search(query: string, dialect?: string, connectionId?: string): SqlTemplate[] {
    return searchTemplates(query, latestPublishedByFamily(this.ensure().templates), dialect, connectionId).map(item => withArchiveGuard(item))
  }

  /**
   * 归档条目。合并结果默认先把来源恢复回列表，避免“删掉合并结果 = 内容凭空消失”；
   * 只有显式 `orphan: true` 才允许来源留在归档里。
   */
  archive(id: string, expectedVersion: number, guard?: unknown, options?: { orphan?: boolean }): { ok: true; archived: string[]; restored: string[] } {
    const file = structuredClone(this.ensure())
    const item = this.#need(id, file)
    if (!Number.isInteger(expectedVersion)) throw new Error('删除模板需要提供已查看的版本，请刷新后重试。')
    this.#assertVersion(item, expectedVersion, file)
    assertArchiveGuard(item, guard)
    const restored = new Set<string>()
    if (!options?.orphan && item.mergedFrom?.length) {
      for (const sourceId of item.mergedFrom) this.#restoreSource(file, sourceId, restored)
      // 合并结果占用的是目标条目的版本链；删除它时要让合并前的最后一个普通版本重新成为 head，
      // 否则 v1 会被“归档的 v2”挡住，列表只剩来源、目标正文消失。
      const prior = file.templates
        .filter(row => row.id !== item.id && !row.mergedFrom?.length && sameTemplateLineage(row, item))
        .reduce<SqlTemplate | undefined>((head, row) => !head || row.version > head.version ? row : head, undefined)
      if (prior) {
        prior.archived = false
        delete prior.mergedInto
        prior.updatedAt = new Date().toISOString()
        restored.add(prior.id)
      }
      item.lineageId = item.id
    }
    const archived = this.#archiveLineage(file, item)
    this.#dedupeRestoredTitles(file, restored)
    this.#commit(file)
    return { ok: true, archived, restored: [...restored] }
  }

  /** 恢复一条来源的整条版本链；正文与元信息不动，只解除归档与 mergedInto。 */
  #restoreSource(file: KnowledgeFile, sourceId: string, restored: Set<string>): void {
    const source = file.templates.find(row => row.id === sourceId)
    if (!source) return
    for (const item of file.templates) {
      // 中间合并版本属于合并产物，恢复来源时也要保持归档——否则 archive(M) 会把来源后来被并入别处的中间版本也顶上来。
      if (item.mergedFrom?.length) continue
      if (!sameTemplateLineage(item, source)) continue
      item.archived = false
      delete item.mergedInto
      item.updatedAt = new Date().toISOString()
      restored.add(item.id)
    }
  }

  /** 恢复可见时只给同库重名的 head 加序号：正文不变，标题避让。 */
  #dedupeRestoredTitles(file: KnowledgeFile, restored: Set<string>): void {
    if (!restored.size) return
    const usedByScope = new Map<string, Set<string>>()
    const scopeSet = (item: { connectionId?: string; schema?: string }) => {
      const key = templateScopeKey(item)
      let used = usedByScope.get(key)
      if (!used) { used = new Set<string>(); usedByScope.set(key, used) }
      return used
    }
    for (const item of latestPublishedByFamily(file.templates)) {
      if (item.archived || item.unpublished || restored.has(item.id)) continue
      scopeSet(item).add(item.title)
    }
    for (const item of file.templates) {
      if (!restored.has(item.id) || item.archived || !isWritableLineageHead(file.templates, item)) continue
      const used = scopeSet(item)
      item.title = uniqueTemplateTitle(item.title, used)
      used.add(item.title)
    }
  }

  #archiveLineage(file: KnowledgeFile, target: SqlTemplate): string[] {
    const archived: string[] = []
    for (const item of file.templates) if (sameTemplateLineage(item, target)) {
      item.archived = true; item.updatedAt = new Date().toISOString(); archived.push(item.id)
    }
    return archived
  }

  /** 单条命令经验归档：命令无版本链，只标记 archived + 更新时间。 */
  #archiveCommand(item: KnowledgeItem): void {
    item.archived = true
    item.updatedAt = new Date().toISOString()
  }

  clusterPublished(connectionId: string, dialect?: string): KnowledgeClusterGroup[] {
    const published = latestPublishedByFamily(this.ensure().templates)
      .filter(item => item.connectionId === connectionId && (!dialect || item.dialect === 'any' || item.dialect === dialect))
    return clusterGroups(published, item => item.originalSql)
  }

  async annotateSql(input: {
    id: string
    connectionId: string
    sql: string
    title: string
    summary?: string
    tags?: string[]
    expectedVersion?: number
  }): Promise<SqlTemplate> {
    const current = this.get(input.id, true)
    if (!current || current.connectionId !== input.connectionId) throw new Error('模板不属于此连接。')
    const dialect = dialectOf(current)
    if (!sameSqlExperience(current.originalSql, input.sql, dialect)) {
      throw new Error('整理只能加注释和格式化，不能改查询条件、表或列。')
    }
    return this.publish({
      sql: formatSqlExperience(input.sql, dialect),
      dialect,
      connectionId: input.connectionId,
      title: input.title,
      summary: input.summary,
      tags: input.tags,
      action: 'newVersion',
      targetId: input.id,
      expectedVersion: input.expectedVersion,
    })
  }

  /** 原地改名：不新增版本、不改正文；版本号保持用于 CAS，标题变化通过知识域 revision 同步打开页签。 */
  renameTemplate(input: { id: string; connectionId: string; dialect: DialectKind; title: string }): SqlTemplate {
    const connectionId = requireConnectionId(input.connectionId)
    const requested = input.title.replace(/\s+/g, ' ').trim()
    if (!requested) throw new Error('请提供标题。')
    const file = structuredClone(this.ensure())
    const current = this.#need(input.id, file)
    this.#assertTarget(current, { connectionId, dialect: input.dialect })
    if (!isWritableLineageHead(file.templates, current)) throw new Error('模板不存在或已归档。')
    const title = uniqueTemplateTitle(requested, visibleTitles(file, new Set([current.id]), current))
    if (title === current.title) return withArchiveGuard(current)
    Object.assign(current, { title, titleSource: 'user', updatedAt: new Date().toISOString() })
    this.#commit(file)
    return withArchiveGuard(current)
  }

  libraryCount(connectionId: string, sourceId: DataSourceId): number {
    if (isSqlDataSourceId(sourceId)) {
      return latestPublishedByFamily(this.ensure().templates)
        .filter(item => item.connectionId === connectionId && (item.dialect === sourceId || item.dialect === 'any')).length
    }
    if (sourceId === 'redis' || sourceId === 'kafka') return this.searchKnowledge(sourceId, connectionId).length
    return 0
  }

  getTidy(connectionId: string): KnowledgeTidyBatch | undefined {
    const batch = this.ensure().tidies.find(item => item.connectionId === connectionId)
    return batch ? structuredClone(batch) : undefined
  }

  proposeTidy(input: { connectionId: string; sourceId: DataSourceId; changes: unknown }): KnowledgeTidyBatch {
    const connectionId = requireConnectionId(input.connectionId)
    if (input.sourceId === 'nacos') throw new Error('Nacos 没有经验库。')
    const batch = buildTidyBatch({
      connectionId,
      sourceId: input.sourceId,
      proposals: parseTidyProposals(input.changes),
      lookup: id => this.#tidySubject(id),
      prepare: (current, sql) => this.#prepareTidyText(input.sourceId, current, sql),
    })
    const file = structuredClone(this.ensure())
    file.tidies = [...file.tidies.filter(item => item.connectionId !== connectionId), batch]
    if (file.tidies.length > MAX_TIDY_BATCHES) throw new Error('待审批整理批次数量已达上限。')
    this.#commit(file)
    return structuredClone(batch)
  }

  #needTidy(connectionId: string, batchId: string, file = this.ensure()): KnowledgeTidyBatch {
    const batch = file.tidies.find(item => item.connectionId === connectionId)
    if (!batchId || !batch || batch.id !== batchId) throw new Error('整理提案已变化，请刷新后重新审批。')
    return batch
  }

  async applyTidy(connectionId: string, batchId: string, ids?: string[]): Promise<{ applied: string[]; failed: { id: string; message: string }[]; remaining: number }> {
    const batch = structuredClone(this.#needTidy(connectionId, batchId))
    const wanted = ids === undefined ? batch.changes.map(change => change.id) : ids
    const applied: string[] = []
    const failed: { id: string; message: string }[] = []
    for (const id of wanted) {
      const change = batch.changes.find(item => item.id === id)
      if (!change) { failed.push({ id, message: '待审批变更不存在。' }); continue }
      try {
        await this.#applyTidyChange(connectionId, batchId, batch.sourceId, change)
        applied.push(id)
      } catch (error) {
        failed.push({ id, message: error instanceof Error ? error.message : '审批失败。' })
      }
    }
    return { applied, failed, remaining: this.getTidy(connectionId)?.changes.length || 0 }
  }

  rejectTidy(connectionId: string, batchId: string, ids?: string[]): { remaining: number } {
    const batch = this.#needTidy(connectionId, batchId)
    if (ids !== undefined && ids.length === 0) return { remaining: batch.changes.length }
    if (ids?.length) {
      const known = new Set(batch.changes.map(change => change.id))
      if (ids.some(id => !known.has(id))) throw new Error('待审批变更不存在。')
    }
    const file = structuredClone(this.ensure())
    this.#dropTidy(file, connectionId, ids === undefined ? batch.changes.map(change => change.id) : ids)
    this.#commit(file)
    return { remaining: this.getTidy(connectionId)?.changes.length || 0 }
  }

  archiveDuplicates(connectionId: string, keepId: string, ids: string[], dialect?: DialectKind, guards?: unknown): { ok: true; archived: string[] } {
    const list = parseIdList(ids, '归档列表')
    const expected = parseArchiveTargets(guards, [keepId, ...list])
    const keep = this.get(keepId, true)
    if (!keep || keep.connectionId !== connectionId) throw new Error('保留的经验不存在。')
    const target = { connectionId, dialect: dialect || dialectOf(keep) }
    this.#assertTarget(keep, target)
    if (list.includes(keepId)) throw new Error('不能归档保留条目。')
    const file = structuredClone(this.ensure())
    const archived: string[] = []
    this.#assertVersion(this.#need(keepId, file), expected.get(keepId)!.expectedVersion, file)
    assertArchiveGuard(this.#need(keepId, file), expected.get(keepId))
    for (const id of list) {
      const item = file.templates.find(row => row.id === id && !row.archived && !row.unpublished)
      if (!item || item.connectionId !== connectionId) throw new Error('待归档经验不存在。')
      this.#assertTarget(item, target)
      this.#assertVersion(item, expected.get(id)!.expectedVersion, file)
      assertArchiveGuard(item, expected.get(id))
      if (sameTemplateLineage(item, keep)) throw new Error('不能归档保留条目的版本链。')
      if (item.fingerprint !== keep.fingerprint) throw new Error('只能归档同一指纹的重复经验。')
      archived.push(...this.#archiveLineage(file, item))
    }
    this.#commit(file)
    return { ok: true, archived }
  }

  searchSummaries(query: string, dialect?: string, connectionId?: string): SqlTemplateSummary[] {
    return this.search(query, dialect, connectionId).map(({ originalSql: _o, normalizedSql: _n, ...rest }) => rest)
  }

  async whenIdle(): Promise<void> {
    await this.#parseQueue
  }

  async preview(sql: string, dialect: DialectKind, connectionId?: string, schema?: string) {
    const draft = await normalizeSqlExperience(sql, dialect)
    const published = latestPublishedByFamily(this.ensure().templates)
      .filter(item => (!connectionId || item.connectionId === connectionId) && item.dialect === dialect && !item.lineageAmbiguous)
    // 保存弹窗打开时就要显示与落盘一致的解析名；generatedBase 用于提示是否会被加序号。
    const generatedBase = generatedTemplateTitle(draft.features)
    // 完全相同会走「合并元信息」，落盘沿用已有条目的标题，弹窗不能再显示一个带序号的假名字。
    const similar = similarTemplates(draft, published)
    const exact = similar.find(hit => hit.exact)
    const generatedTitle = exact ? exact.title : uniqueTemplateTitle(generatedBase, visibleTitles(this.ensure(), new Set(), { connectionId, schema }))
    return { draft, similar, generatedBase: exact ? generatedTitle : generatedBase, generatedTitle }
  }

  /**
   * 合并面板的只读预览：左右两侧原文、结构化差异字段一次返回。
   * 跨连接 / 跨数据源 / 同一版本链不抛整单错误，而是放进 blocked，界面才能解释“为什么不能合并”。
   */
  mergePreview(input: { targetId: string; sourceIds: string[]; connectionId: string; dialect: DialectKind }): TemplateMergePreview {
    const connectionId = requireConnectionId(input.connectionId)
    const file = this.ensure()
    const target = this.#need(input.targetId, file)
    this.#assertTarget(target, { connectionId, dialect: input.dialect })
    const sourceIds = mergeSourceIds(input.sourceIds, target.id)
    const sides: TemplateMergeSide[] = []
    const blocked: TemplateMergeBlocked[] = []
    for (const id of sourceIds) {
      const source = file.templates.find(row => row.id === id)
      if (!source) {
        blocked.push({ id, title: id, code: 'not-found', reason: '条目不存在或已被删除，不能合并。' })
        continue
      }
      if (source.archived || source.unpublished) {
        blocked.push({ id, title: source.title, code: 'archived', reason: '条目已归档或隐藏，不能合并。' })
        continue
      }
      if (source.connectionId !== connectionId) {
        blocked.push({ id, title: source.title, code: 'cross-connection', reason: '分属不同连接，不能合并：合并结果只能保存在一个连接下，另一条连接里的经验会从自己的列表消失。' })
        continue
      }
      if (source.dialect !== input.dialect) {
        blocked.push({ id, title: source.title, code: 'cross-dialect', reason: '分属不同数据源，不能合并：SQL 解析和风险判断规则不同。' })
        continue
      }
      if (sameTemplateLineage(source, target)) {
        blocked.push({ id, title: source.title, code: 'same-lineage', reason: '与保留条目属于同一版本链，不能合并到自身。' })
        continue
      }
      if (sides.some(side => sameTemplateLineage(source, this.#need(side.id, file)))) {
        blocked.push({ id, title: source.title, code: 'same-lineage', reason: '被并入的条目不能来自同一版本链。' })
        continue
      }
      sides.push(this.#mergeSide(source))
    }
    return { target: this.#mergeSide(target), sides, blocked }
  }

  #mergeSide(item: SqlTemplate): TemplateMergeSide {
    const sql = item.originalSql || ''
    const dialect = item.dialect === 'any' ? 'mysql' : item.dialect
    const statements = splitStatements(sql, dialect).length
    return {
      id: item.id,
      title: item.title,
      version: item.version,
      connectionId: item.connectionId || '',
      dialect: item.dialect,
      archiveGuard: archiveGuard(item),
      sql,
      features: item.features,
      statements: statements || (sql.trim() ? 1 : 0),
    }
  }

  async publishFromSql(input: {
    sql: string
    dialect: DialectKind
    connectionId: string
    /** 保存时所在的库；旧调用方可不传。 */
    schema?: string
    title: string
    /** 保存弹窗未改名时传 auto：落盘仍用解析名，并允许后续补解析更新。 */
    titleSource?: 'auto' | 'user'
    summary?: string
    tags?: string[]
  }): Promise<{ id: string; title: string; merged: boolean; version: number; archiveGuard: KnowledgeArchiveGuard }> {
    const connectionId = requireConnectionId(input.connectionId)
    const draft = draftSqlExperience(input.sql, input.dialect)
    const published = latestPublishedByFamily(this.ensure().templates)
      .filter(item => item.connectionId === connectionId && item.dialect === input.dialect && !item.lineageAmbiguous)
    // 只自动合并规范化文本完全一致的（exact）；结构指纹相同但文本不同（如 AND/OR）不自动合并。
    const exact = similarTemplates(draft, published).find(hit => hit.exact)
    // 已经手工合并过的正文再次保存：回到合并结果，避免列表又冒出第二条。
    const mergedInto = exact ? undefined : this.#findMergedResult(draft, input.dialect, connectionId)
    const saved = await this.publish({
      sql: input.sql,
      dialect: input.dialect,
      connectionId,
      schema: input.schema,
      title: input.title,
      titleSource: input.titleSource,
      summary: input.summary,
      tags: input.tags,
      action: exact ? 'mergeMeta' : mergedInto ? 'useExisting' : 'create',
      targetId: exact?.id || mergedInto?.id,
    })
    const receipt = await this.#settlePublishedReceipt(saved)
    return { id: receipt.id, title: receipt.title, merged: !!(exact || mergedInto), version: receipt.version, archiveGuard: archiveGuard(receipt) }
  }

  async ingestUnpublished(sqls: string[], dialect: DialectKind, options: { enrich?: boolean } = {}): Promise<void> {
    const file = structuredClone(this.ensure())
    const ids: string[] = []
    for (const sql of sqls.slice(0, 20)) {
      // 容量闸门必须在写盘前：加载侧 `templates.length > MAX_TEMPLATES` 会整库拒载，
      // 而遗留连接迁移是逐连接各来一次（每次最多 20 条），攒过 500 就等于把知识库写成重启后打不开。
      if (file.templates.length + file.commands.length >= MAX_TEMPLATES) break
      try {
        const draft = draftSqlExperience(sql, dialect)
        if (file.templates.some(item => !item.archived && (item.fingerprint === draft.fingerprint || item.normalizedSql === draft.normalizedSql))) continue
        const item = this.#fromDraft(draft, dialect, { unpublished: true, title: generatedTemplateTitle(draft.features), titleSource: 'auto', summary: draft.suggestedSummary, tags: draft.suggestedTags })
        file.templates.push(item)
        ids.push(item.id)
      } catch { /* skip invalid leftover sql */ }
    }
    this.#commit(file)
    if (options.enrich === false) return
    for (const id of ids) this.#scheduleEnrich(id)
  }

  async publish(input: {
    sql: string
    dialect: DialectKind
    connectionId?: string
    /** 保存时所在的库；缺省表示历史条目尚未记录归属。 */
    schema?: string
    title?: string
    /** 标题来源：auto 表示沿用解析名（保存弹窗未改名），user 表示用户手改。 */
    titleSource?: 'auto' | 'user'
    summary?: string
    tags?: string[]
    action: 'create' | 'newVersion' | 'variant' | 'mergeMeta' | 'useExisting'
    targetId?: string
    expectedVersion?: number
    expectedSnapshot?: unknown
    variant?: string
  }): Promise<SqlTemplate> {
    let file = structuredClone(this.ensure())
    if (file.templates.length >= MAX_TEMPLATES && input.action === 'create') throw new Error('经验模板数量已达上限。')
    if (input.action === 'useExisting') {
      const current = this.#need(input.targetId, file)
      this.#assertTarget(current, input)
      this.#assertVersion(current, input.expectedVersion, file, input.expectedSnapshot)
      // 历史条目再次保存时补记库归属；已有归属不随保存页签漂移。
      assignSchema(current, input.schema)
      this.#touch(current)
      this.#commit(file)
      return withArchiveGuard(current)
    }
    const needsParsed = input.action === 'newVersion' || input.action === 'variant'
    const draft = needsParsed
      ? await normalizeSqlExperience(input.sql, input.dialect)
      : draftSqlExperience(input.sql, input.dialect)
    // Parsing yields: base the commit on the latest authoritative snapshot.
    file = structuredClone(this.ensure())
    if (file.templates.length + file.commands.length >= MAX_TEMPLATES && ['create', 'variant', 'newVersion'].includes(input.action)) throw new Error('经验模板数量已达上限。')
    const summary = clipText(input.summary, draft.suggestedSummary)
    const tags = normalizeKnowledgeTags(input.tags).length ? normalizeKnowledgeTags(input.tags) : draft.suggestedTags
    if (input.action === 'create') {
      const exact = this.#findExactPublished(draft, input.dialect, input.connectionId, file)
      if (exact) {
        // 历史条目再次保存时补记库归属；已有归属不随保存页签漂移。
        assignSchema(exact, input.schema)
        // 只有用户真改过标题才覆盖；占位名（SQL-1）和自动名不算。
        const requested = input.title?.trim()
        if (input.titleSource !== 'auto' && requested && !isPlaceholderTitle(requested)) {
          exact.title = uniqueTemplateTitle(requested, visibleTitles(file, new Set([exact.id]), exact))
          exact.titleSource = 'user'
        }
        dedupeOnReveal(exact, file)
        if (input.summary?.trim() || draft.suggestedSummary) exact.summary = summary
        exact.tags = normalizeKnowledgeTags([...exact.tags, ...tags])
        exact.unpublished = false
        exact.updatedAt = new Date().toISOString()
        this.#touch(exact)
        this.#commit(file)
        if (!exact.features.parseOk) this.#scheduleEnrich(exact.id)
        return withArchiveGuard(exact)
      }
      // 合并后的来源条目再次保存时，回到已有合并结果，不再新建第二条。
      const mergedInto = this.#findMergedResult(draft, input.dialect, input.connectionId, file)
      if (mergedInto) {
        assignSchema(mergedInto, input.schema)
        this.#touch(mergedInto)
        this.#commit(file)
        if (!mergedInto.features.parseOk) this.#scheduleEnrich(mergedInto.id)
        return withArchiveGuard(mergedInto)
      }
    }
    if (input.action === 'mergeMeta') {
      const current = this.#need(input.targetId, file)
      this.#assertTarget(current, input)
      this.#assertVersion(current, input.expectedVersion, file, input.expectedSnapshot)
      assignSchema(current, input.schema)
      const requested = input.title?.trim()
      if (input.titleSource !== 'auto' && requested && !isPlaceholderTitle(requested)) {
        current.title = uniqueTemplateTitle(requested, visibleTitles(file, new Set([current.id]), current))
        current.titleSource = 'user'
      }
      dedupeOnReveal(current, file)
      if (input.summary?.trim()) current.summary = summary
      current.tags = normalizeKnowledgeTags([...current.tags, ...tags])
      current.unpublished = false
      current.updatedAt = new Date().toISOString()
      this.#commit(file)
      if (!current.features.parseOk) this.#scheduleEnrich(current.id)
      return withArchiveGuard(current)
    }
    const current = input.action === 'create' ? undefined : this.#need(input.targetId, file)
    if (current) { this.#assertTarget(current, input); this.#assertVersion(current, input.expectedVersion, file, input.expectedSnapshot) }
    // 用户 2026-11-23：允许未解析的 SQL 覆盖正文（先落盘、后台补解析），只把原因随版本记下来，
    // 让用户在条目上看得到「哪条语句、哪一行、哪里不对」。
    const parseIssue = parseIssueOf(draft, input.sql, input.dialect)
    // 新版本会顶替旧 head，沿用同名；变体是并列条目，必须另起一个不重名的标题。
    const exemptIds = input.action === 'newVersion' && current ? new Set([current.id]) : new Set<string>()
    const nextConnectionId = input.connectionId || current?.connectionId
    const nextSchema = current?.schema || input.schema
    const titleMeta = resolveTitleMeta(input.title, draft.features, visibleTitles(file, exemptIds, { connectionId: nextConnectionId, schema: nextSchema }), input.titleSource)
    const next = this.#fromDraft(draft, input.dialect, {
      title: titleMeta.title,
      titleSource: titleMeta.titleSource,
      summary,
      tags,
      connectionId: nextConnectionId,
      schema: nextSchema,
      familyId: current?.familyId,
      lineageId: input.action === 'newVersion' ? current?.lineageId : undefined,
      variant: input.action === 'variant' ? clipText(input.variant, input.dialect) : current?.variant,
      version: input.action === 'newVersion' && current ? lineageHead(file.templates, current)!.version + 1 : 1,
      parseIssue,
    })
    file.templates.push(next)
    this.#commit(file)
    if (!next.features.parseOk) this.#scheduleEnrich(next.id)
    return withArchiveGuard(next)
  }

  /** Domain receipt: wait only for metadata enrichment belonging to this publish. */
  async publishReceipt(input: Parameters<SqlTemplateStore['publish']>[0]): Promise<SqlTemplate> {
    const saved = await this.publish(input)
    const receipt = await this.#settlePublishedReceipt(saved)
    return { ...receipt, archiveGuard: archiveGuard(receipt) }
  }
  archiveForConnection(connectionId: string, dialect: DialectKind, id: string, guard: KnowledgeArchiveGuard, options?: { orphan?: boolean }): { ok: true; archived: string[]; restored: string[] } {
    this.#assertTarget(this.#need(id), { connectionId, dialect })
    return this.archive(id, guard.expectedVersion, guard, options)
  }

  /**
   * 手工合并：最终正文由用户在差异界面上产出，这里只负责原子落盘。
   * 结果写成同族新版本；被并入条目整条版本链归档并记 mergedInto，正文一字不改。
   */
  async merge(input: {
    targetId: string
    sourceIds: string[]
    sql: string
    connectionId: string
    dialect: DialectKind
    title?: string
    summary?: string
    tags?: string[]
    expectedVersion?: number
    guards?: unknown
    /** 只保留目标条目：归档来源并累计 mergedFrom，但不新增版本（K1 的「不新增版本」出口）。 */
    keepTarget?: boolean
  }): Promise<SqlTemplate & { mergeSources: TemplateMergeSourceReceipt[] }> {
    const connectionId = requireConnectionId(input.connectionId)
    const sourceIds = mergeSourceIds(input.sourceIds, input.targetId)
    const expected = input.guards === undefined ? undefined : parseArchiveTargets(input.guards, [input.targetId, ...sourceIds])
    /**
     * 在一次快照上完成全部前置校验（目标/来源归属、版本、归档凭据、版本链关系）并算出累计来源。
     * 解析前后的两份快照共用同一套规则：任何一条在当前快照下不再成立，都必须拒绝而不是照着旧结论提交。
     */
    const prepare = (file: KnowledgeFile) => {
      const target = this.#need(input.targetId, file)
      this.#assertTarget(target, { connectionId, dialect: input.dialect })
      this.#assertVersion(target, input.expectedVersion, file)
      if (expected) assertArchiveGuard(target, expected.get(target.id))
      const sources = sourceIds.map(id => this.#need(id, file))
      for (const source of sources) {
        this.#assertTarget(source, { connectionId, dialect: input.dialect })
        this.#assertVersion(source, undefined, file)
        if (expected) assertArchiveGuard(source, expected.get(source.id))
        if (sameTemplateLineage(source, target)) throw new Error('不能把同一版本链上的条目并入自身。')
      }
      for (let left = 0; left < sources.length; left += 1) for (let right = left + 1; right < sources.length; right += 1) {
        if (sameTemplateLineage(sources[left], sources[right])) throw new Error('被并入的条目不能来自同一版本链。')
      }
      // 累计来源只追加：撤销要能把上一轮并入的条目一起带回来，覆盖会让旧来源永久失联。
      const history = uniqueIds([...(target.mergedFrom || []), ...sourceIds])
      if (history.length > MERGE_HISTORY_LIMIT) {
        throw new Error(`合并历史已达 ${MERGE_HISTORY_LIMIT} 条上限，请先把部分来源展开为独立条目。`)
      }
      return { target, sources, history }
    }
    const receiptsOf = (rows: SqlTemplate[]): TemplateMergeSourceReceipt[] => rows.map(source => ({
      id: source.id, title: source.title, version: source.version, sha256: sha256NormalizedText(source.originalSql),
    }))
    let file = structuredClone(this.ensure())
    let state = prepare(file)
    if (input.keepTarget) {
      // keepTarget 分支没有 await，这份快照在提交前就是权威快照。
      const { target, sources, history } = state
      // 正文保持目标原文：只归档来源并把它们记进 mergedFrom，不产生正文相同的新版本。
      target.mergedFrom = history
      target.mergedAt = new Date().toISOString()
      target.mergedKeep = true
      target.usageCount = (target.usageCount || 0) + sources.reduce((sum, source) => sum + (source.usageCount || 0), 0)
      for (const source of sources) {
        for (const archivedId of this.#archiveLineage(file, source)) {
          const row = file.templates.find(item => item.id === archivedId)
          if (row) row.mergedInto = target.id
        }
      }
      this.#commit(file)
      return { ...withArchiveGuard(target), mergeSources: receiptsOf(sources) }
    }
    const draft = await normalizeSqlExperience(input.sql, input.dialect)
    // 合并要把两侧特征合成一份新正文，没有解析结果就没有可合并的结构，这条仍必须拦；
    // 但提示只给用户能改的那条线索（第几条语句、哪一行、哪里不对），不搬解析器原话。
    if (!draft.features.parseOk) {
      const issue = parseIssueOf(draft, input.sql, input.dialect) ?? { reason: '这段 SQL 用到了模板分析不支持的写法' }
      throw new Error(`${formatSqlParseIssue(issue)}，合并需要两侧都能解析，请修好再合并。`)
    }
    // 解析让出了事件循环：按最新权威快照重取目标与来源并重新校验后提交（publish 同款）。
    // 否则这次合并会用解析前的旧快照整体覆盖，期间别人提交的版本、归档以及合并来源回执全部丢失。
    file = structuredClone(this.ensure())
    state = prepare(file)
    const { target, sources, history } = state
    // 合并会新增一行：绕过上限的话，下次启动加载侧 `templates.length > MAX_TEMPLATES` 会整库拒载。
    if (file.templates.length + file.commands.length >= MAX_TEMPLATES) throw new Error('经验模板数量已达上限。')
    const exemptIds = new Set([target.id, ...sourceIds])
    const used = visibleTitles(file, exemptIds, target)
    // 未改名时沿用目标的标题与来源标记：合并不应把 auto 标题变成“用户手改”，否则后续补解析再也改不动。
    const requested = input.title?.trim() || ''
    const titleMeta = requested && requested !== target.title
      ? { title: uniqueTemplateTitle(requested, used), titleSource: 'user' as const }
      : { title: uniqueTemplateTitle(target.title, used), titleSource: target.titleSource || 'auto' as const }
    const summary = clipText(input.summary, target.summary || draft.suggestedSummary)
    const tags = mergedTags(target, sources, input.tags, draft.suggestedTags)
    const next = this.#fromDraft(draft, input.dialect, {
      ...titleMeta,
      summary,
      tags,
      connectionId,
      schema: target.schema,
      familyId: target.familyId,
      lineageId: target.lineageId,
      variant: target.variant,
      version: lineageHead(file.templates, target)!.version + 1,
    })
    next.mergedFrom = history
    next.mergedAt = new Date().toISOString()
    // 合并沿用两边使用热度，避免合并后条目在排序里突然“变冷”。
    next.usageCount = (target.usageCount || 0) + sources.reduce((sum, source) => sum + (source.usageCount || 0), 0)
    file.templates.push(next)
    for (const source of sources) {
      for (const archivedId of this.#archiveLineage(file, source)) {
        const row = file.templates.find(item => item.id === archivedId)
        if (row) row.mergedInto = next.id
      }
    }
    this.#commit(file)
    return { ...withArchiveGuard(next), mergeSources: receiptsOf(sources) }
  }

  /** 只读：按 mergedFrom 顺序取出来源回执（含已归档），用于详情页「来源 N」展示。 */
  mergeSourceRows(resultId: string, connectionId?: string): { id: string; title: string; version: number; sha256: string; connectionId?: string; mergedAt?: string }[] {
    const file = this.ensure()
    const result = file.templates.find(item => item.id === resultId)
    if (!result?.mergedFrom?.length || !result.connectionId || connectionId !== undefined && connectionId !== result.connectionId) return []
    const byId = new Map(file.templates.map(item => [item.id, item]))
    return result.mergedFrom.flatMap(id => {
      const source = byId.get(id)
      if (!source || source.connectionId !== result.connectionId) return []
      return [{
        id: source.id,
        title: source.title,
        version: source.version,
        sha256: sha256NormalizedText(source.originalSql),
        connectionId: source.connectionId,
        mergedAt: source.mergedAt,
      }]
    })
  }

  /** 撤销合并：归档结果（旧版本自动重新成为 head），解除来源归档；不删任何正文。 */
  unmerge(resultId: string, guard?: unknown): { ok: true; archived: string; restored: string[] } {
    const file = structuredClone(this.ensure())
    const result = this.#need(resultId, file)
    if (!result.mergedFrom?.length) throw new Error('该条目不是合并结果。')
    if (result.archived) throw new Error('合并结果已归档。')
    if (!isWritableLineageHead(file.templates, result)) throw new Error('合并结果已被更新，请先处理新版本。')
    assertArchiveGuard(result, guard)
    const mergedSources = result.mergedFrom.slice()
    if (result.mergedKeep) {
      // 不新增版本的合并：保留条目本身就是结果，撤销只需解除 mergedFrom 并恢复来源，不能归档自己。
      delete result.mergedFrom
      delete result.mergedAt
      delete result.mergedKeep
      result.updatedAt = new Date().toISOString()
    } else {
      // 同链上的历史合并版本也是合并产物，撤销时一并归档，否则它们会顶上来继续显示为一条重复经验。
      const intermediates = file.templates.filter(item => item.id !== result.id && !item.archived
        && !!item.mergedFrom?.length && sameTemplateLineage(item, result))
      result.archived = true
      // 版本链的 head 取“含归档版本在内的最高版本”，只归档结果会让整条链没有可写的 head。
      // 把归档结果挂到自己的 lineageId 上，原版本链才能重新暴露上一个版本。
      result.lineageId = result.id
      result.updatedAt = new Date().toISOString()
      for (const item of intermediates) {
        item.archived = true
        // 中间合并版本也要脱离目标版本链，否则归档的 v2 会挡住 v1，让撤销后少一条。
        item.lineageId = item.id
        item.updatedAt = new Date().toISOString()
      }
    }
    const restored = new Set<string>()
    for (const sourceId of mergedSources) this.#restoreSource(file, sourceId, restored)
    // 撤销期间可能有新条目占用了原来源的标题：恢复可见时只加序号，避免两个可见 head 同名。
    this.#dedupeRestoredTitles(file, restored)
    this.#commit(file)
    return { ok: true, archived: resultId, restored: [...restored] }
  }

  /**
   * 标题迁移 dry-run：只读生成台账，不写盘。
   * 规则：SQL-1 这类占位名按 SQL 内容重命名；非占位旧标题一律视为用户标题保留，只在重名时加序号。
   */
  planTitleMigration(): TitleMigrationPlan {
    const file = this.ensure()
    const heads = new Set(latestPublishedByFamily(file.templates).map(item => item.id))
    const usedByScope = new Map<string, Set<string>>()
    const entries: TitleMigrationEntry[] = []
    // 按 updatedAt 升序保证重名时“先来的拿原名”，结果可重复。
    const ordered = file.templates.slice().sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id))
    for (const item of ordered) {
      if (item.archived) {
        entries.push({ id: item.id, title: item.title, decision: 'skip-archived', nextTitle: item.title, titleSource: item.titleSource ?? 'user', reason: '已归档，不出现在列表里' })
        continue
      }
      if (!heads.has(item.id)) {
        entries.push({ id: item.id, title: item.title, decision: 'skip-not-head', nextTitle: item.title, titleSource: item.titleSource ?? 'user', reason: '旧版本或未发布，不参与列表重名' })
        continue
      }
      const scope = templateScopeKey(item)
      let used = usedByScope.get(scope)
      if (!used) { used = new Set<string>(); usedByScope.set(scope, used) }
      const placeholder = !item.title.trim() || isPlaceholderTitle(item.title)
      const base = placeholder ? generatedTemplateTitle(item.features) : item.title.trim()
      const nextTitle = uniqueTemplateTitle(base, used)
      used.add(nextTitle)
      const titleSource = placeholder ? 'auto' : (item.titleSource ?? 'user')
      const decision: TitleMigrationDecision = placeholder ? 'rename' : nextTitle !== item.title ? 'dedupe' : 'keep'
      entries.push({
        id: item.id,
        title: item.title,
        decision,
        nextTitle,
        titleSource,
        reason: placeholder ? '占位流水号，按 SQL 内容生成' : nextTitle !== item.title ? '与已有标题重名，追加序号' : '用户标题或已唯一，保持不变',
      })
    }
    return {
      entries,
      changes: entries.filter(entry => entry.decision === 'rename' || entry.decision === 'dedupe'
        || (entry.decision === 'keep' && entry.titleSource !== file.templates.find(row => row.id === entry.id)?.titleSource)),
    }
  }

  /** 落盘标题迁移：先备份原文件，再一次性提交；返回备份路径以便回滚。 */
  applyTitleMigration(): { applied: boolean; changed: number; backup?: string } {
    const plan = this.planTitleMigration()
    if (!plan.changes.length) return { applied: false, changed: 0 }
    const source = existsSync(this.path) ? this.path : this.legacyPath
    // Windows 文件名不能含冒号，时间戳里的 : 和 . 统一换成 -。
    const backup = `${source}.titles-${new Date().toISOString().replace(/[:.]/g, '-')}.bak`
    copyFileSync(source, backup, constants.COPYFILE_EXCL)
    const file = structuredClone(this.ensure())
    for (const change of plan.changes) {
      const item = file.templates.find(row => row.id === change.id)
      if (!item) continue
      item.title = change.nextTitle
      item.titleSource = change.titleSource
      item.updatedAt = new Date().toISOString()
    }
    this.#commit(file)
    return { applied: true, changed: plan.changes.length, backup }
  }

  #tidySubject(id: string, file = this.ensure()): TidySubject | undefined {
    const sql = file.templates.find(item => item.id === id && !item.archived && !item.unpublished)
    if (sql && sql.dialect !== 'any' && sql.connectionId) return {
      id: sql.id, connectionId: sql.connectionId, sourceId: sql.dialect, version: sql.version,
      title: sql.title, summary: sql.summary, tags: [...sql.tags], text: sql.originalSql,
    }
    const command = file.commands.find(item => item.id === id && !item.archived)
    if (!command) return
    return {
      id: command.id, connectionId: command.connectionId, sourceId: command.sourceId, version: command.version,
      title: command.title, summary: command.summary, tags: [...command.tags], text: command.text,
    }
  }

  #prepareTidyText(sourceId: DataSourceId, current: TidySubject, sql: string | undefined): { text: string; risk: KnowledgeTidyRisk } {
    if (isSqlDataSourceId(sourceId)) {
      const text = (sql === undefined ? current.text : sql).slice(0, SQL_FIELD_MAX_LENGTH)
      if (!text.trim()) throw new Error('请提供 SQL。')
      return { text, risk: sameSqlExperience(current.text, text, sourceId) ? 'same' : 'executable-changed' }
    }
    const text = (sql === undefined ? current.text : sql).trim().slice(0, 65536)
    if (!text.trim()) throw new Error('请提供命令。')
    const policy = knowledgePolicies.get(sourceId)
    const before = policy.analyze(current.text).fingerprint
    const after = policy.analyze(text).fingerprint
    return { text, risk: before === after ? 'same' : 'executable-changed' }
  }

  async #applyTidyChange(connectionId: string, batchId: string, sourceId: DataSourceId, change: KnowledgeTidyChange): Promise<void> {
    const sql = isSqlDataSourceId(sourceId)
    const after = change.after
    if (change.kind === 'update' && !after) throw new Error('整理提案缺少新内容。')
    // Parsing may yield. Validate every subject and the proposal again on the latest snapshot below.
    const draft = sql && after && after.text !== change.before.text
      ? await normalizeSqlExperience(after.text, sourceId) : undefined
    const analysis = !sql && after ? knowledgePolicies.get(sourceId).analyze(after.text) : undefined
    const file = structuredClone(this.ensure())
    const batch = this.#needTidy(connectionId, batchId, file)
    if (!batch.changes.some(row => row.id === change.id)) throw new Error('这条整理已审批，请刷新。')
    const targets = [{ id: change.id, expectedVersion: change.expectedVersion, before: change.before }, ...(change.archiveTargets || [])]
    for (const target of targets) {
      const current = this.#tidySubject(target.id, file)
      const before = target.before
      if (!current || current.connectionId !== connectionId || current.sourceId !== sourceId
        || current.version !== target.expectedVersion || current.text !== before.text
        || current.title !== before.title || current.summary !== before.summary
        || JSON.stringify(current.tags) !== JSON.stringify(before.tags)) {
        throw new Error('经验已被其他人更新或归档，请重新查看差异后再保存。')
      }
      const template = sql ? file.templates.find(row => row.id === target.id)! : undefined
      if (template?.lineageAmbiguous) throw new Error('历史版本关系不明确，请另存为新模板。')
      if (template && !isWritableLineageHead(file.templates, template)) {
        throw new Error('模板已被其他人更新，请重新查看差异后再保存。')
      }
    }
    let enrichId: string | undefined
    if (change.kind === 'update' && after) {
      if (sql) {
        const item = file.templates.find(row => row.id === change.id)!
        // 标题统一走去重：同名判定范围是同一连接、同一数据库内的全部可见（未归档）head。
        // 旧 head 会被新版本顶替（或原地改名），先排除自身，避免和自己重名被加序号。
        const title = uniqueTemplateTitle(after.title, visibleTitles(file, new Set([item.id]), item))
        if (draft) {
          if (file.templates.length + file.commands.length >= MAX_TEMPLATES) throw new Error('经验模板数量已达上限。')
          // 用户 2026-11-23：整理提案同样允许未解析正文落盘，只把原因记下来，不再要求先修好。
          const next = this.#fromDraft(draft, sourceId, {
            ...after, title, connectionId, schema: item.schema, familyId: item.familyId, lineageId: item.lineageId, variant: item.variant,
            version: lineageHead(file.templates, item)!.version + 1, parseIssue: parseIssueOf(draft, after.text, sourceId),
          })
          file.templates.push(next)
          if (!next.features.parseOk) enrichId = next.id
        } else {
          Object.assign(item, { title, summary: after.summary, tags: [...after.tags], updatedAt: new Date().toISOString() })
          if (!item.features.parseOk) enrichId = item.id
        }
      } else {
        const item = file.commands.find(row => row.id === change.id)!
        const title = uniqueTitle(after.title, visibleCommandTitles(file, new Set([item.id])), KNOWLEDGE_TEXT_MAX_LENGTH)
        Object.assign(item, { ...after, title, tags: [...after.tags], fingerprint: analysis!.fingerprint, version: item.version + 1,
          updatedAt: new Date().toISOString(), analysis: { operation: analysis!.operation, risk: analysis!.risk, semantic: analysis!.semantic } })
      }
    }
    const archiveIds = new Set([...(change.kind === 'archive' ? [change.id] : []), ...(change.archiveTargets || []).map(target => target.id)])
    if (sql && change.kind === 'update') {
      const keep = this.#need(change.id, file)
      if ([...archiveIds].some(id => sameTemplateLineage(this.#need(id, file), keep))) throw new Error('不能归档保留条目的版本链。')
    }
    for (const item of sql ? file.templates : file.commands) {
      if (archiveIds.has(item.id)) {
        if (sql) this.#archiveLineage(file, item as SqlTemplate)
        else this.#archiveCommand(item as KnowledgeItem)
      }
    }
    // Published content, all archives and removal of the approved proposal share one durable commit.
    this.#dropTidy(file, connectionId, [change.id])
    this.#commit(file)
    if (enrichId) this.#scheduleEnrich(enrichId)
  }

  #dropTidy(file: KnowledgeFile, connectionId: string, ids: string[]): void {
    const batch = file.tidies.find(item => item.connectionId === connectionId)
    if (!batch) return
    const drop = new Set(ids)
    batch.changes = batch.changes.filter(change => !drop.has(change.id))
    if (!batch.changes.length) file.tidies = file.tidies.filter(item => item.connectionId !== connectionId)
  }

  #need(id: string | undefined, file = this.ensure()): SqlTemplate {
    const current = file.templates.find(row => row.id === id)
    if (!current) throw new Error('目标模板不存在。')
    return current
  }

  #assertTarget(current: SqlTemplate, input: { connectionId?: string; dialect: DialectKind }): void {
    if (!input.connectionId || current.connectionId !== input.connectionId) throw new Error('模板不属于此连接。')
    if (current.dialect !== input.dialect) throw new Error('数据源与目标模板不匹配。')
  }

  #assertVersion(current: SqlTemplate, expected: number | undefined, file: KnowledgeFile, snapshot?: unknown): void {
    if (current.lineageAmbiguous) throw new Error('历史版本关系不明确，请另存为新模板。')
    const before = snapshot as KnowledgeTidyChange['before'] | undefined
    if (!isWritableLineageHead(file.templates, current) || expected !== undefined && expected !== current.version
      || snapshot !== undefined && (!before || before.text !== current.originalSql || before.title !== current.title
        || before.summary !== current.summary || JSON.stringify(before.tags) !== JSON.stringify(current.tags))) {
      throw new Error('模板已被其他人更新或归档，请重新查看差异后再保存。')
    }
  }

  #touch(current: SqlTemplate): void {
    current.usageCount += 1
    current.updatedAt = new Date().toISOString()
  }

  #fromDraft(draft: NormalizedTemplate, dialect: DialectKind, extra: { title: string; titleSource?: 'auto' | 'user'; summary: string; tags: string[]; connectionId?: string; schema?: string; unpublished?: boolean; familyId?: string; lineageId?: string; variant?: string; version?: number; parseIssue?: SqlParseIssue }): SqlTemplate {
    const id = randomUUID()
    return {
      id,
      familyId: extra.familyId || randomUUID(),
      lineageId: extra.lineageId || id,
      version: extra.version || 1,
      variant: extra.variant || dialect,
      dialect,
      ...(extra.connectionId ? { connectionId: extra.connectionId.slice(0, 160) } : {}),
      ...(extra.schema ? { schema: extra.schema.slice(0, 160) } : {}),
      title: extra.title.slice(0, KNOWLEDGE_TEXT_MAX_LENGTH),
      ...(extra.titleSource ? { titleSource: extra.titleSource } : {}),
      summary: extra.summary.slice(0, KNOWLEDGE_TEXT_MAX_LENGTH),
      tags: extra.tags,
      originalSql: draft.originalSql,
      normalizedSql: draft.normalizedSql,
      fingerprint: draft.fingerprint,
      features: draft.features,
      ...(extra.parseIssue ? { parseIssue: extra.parseIssue } : {}),
      unpublished: extra.unpublished,
      archived: false,
      usageCount: 0,
      updatedAt: new Date().toISOString(),
    }
  }

  ensure(): KnowledgeFile {
    if (this.#file) return this.#file
    const source = existsSync(this.path) ? this.path : this.legacyPath
    if (!existsSync(source)) {
      this.#file = { templates: [], commands: [], tidies: [] }
      return this.#file
    }
    try {
      const parsed = JSON.parse(readFileSync(source, 'utf8')) as { version?: number; templates?: SqlTemplate[]; commands?: KnowledgeItem[]; tidies?: unknown }
      if (!((source === this.legacyPath && parsed.version === 1) || (source === this.path && (parsed.version === 2 || parsed.version === 3))) || !Array.isArray(parsed.templates) || parsed.templates.length > MAX_TEMPLATES || (parsed.commands && !Array.isArray(parsed.commands))) throw new Error()
      const templates = parsed.templates.map(sanitizeStoredTemplate)
      if (parsed.version !== 3) {
        restoreTemplateLineages(templates)
        this.#upgradeSource = { path: source, version: parsed.version! }
      } else if (templates.some(item => !item.lineageId)) throw new Error()
      markAmbiguousLineages(templates)
      this.#file = { templates, commands: (parsed.commands || []).map(sanitizeStoredKnowledgeItem), tidies: sanitizeTidies(parsed.tidies) }
      this.#canonicalizeStored(templates)
      this.#repairVisibleTitles()
      this.#rebuildIndex()
      this.#scheduleRepairs(templates)
      return this.#file
    } catch {
      throw new Error('SQL 经验库无法读取，原文件已保留。')
    }
  }

  /**
   * 修复历史落盘里的同名可见 head：按 updatedAt 先到先得，后写入的追加序号。
   * 旧版本曾漏过去重入口；这里只改标题、不动正文，也不在加载时写盘。
   */
  #repairVisibleTitles(): void {
    if (!this.#file) return
    const heads = latestPublishedByFamily(this.#file.templates)
      .filter(item => !item.archived && !item.unpublished)
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id))
    // 按「连接 + 库」分组去重；先把各自作用域内现有标题占住，避免分配 “A 2” 时撞掉本来就唯一存在的 “A 2”。
    const reservedByScope = new Map<string, Set<string>>()
    const keptByScope = new Map<string, Set<string>>()
    const scopeSet = (map: Map<string, Set<string>>, scope: string) => {
      let set = map.get(scope)
      if (!set) { set = new Set<string>(); map.set(scope, set) }
      return set
    }
    for (const head of heads) {
      scopeSet(reservedByScope, templateScopeKey(head)).add(head.title.trim() || '未命名查询')
    }
    // 旧版按全局判重，系统自动标题可能因别的库重名而被追加序号；回到本库作用域后重算一次，
    // 不冲突就恢复原名。用户手改过的标题（titleSource=user）无法判断后缀来源，保持原样。
    for (const head of heads) {
      if (head.titleSource !== 'auto') continue
      const current = head.title.trim() || '未命名查询'
      const base = numberedTitleBase(current)
      if (!base) continue
      const reserved = scopeSet(reservedByScope, templateScopeKey(head))
      const others = new Set(reserved)
      others.delete(current)
      const nextTitle = uniqueTemplateTitle(base, others)
      if (nextTitle === current) continue
      reserved.delete(current)
      reserved.add(nextTitle)
      head.title = nextTitle
    }
    for (const head of heads) {
      const scope = templateScopeKey(head)
      const reserved = scopeSet(reservedByScope, scope)
      const kept = scopeSet(keptByScope, scope)
      const title = head.title.trim() || '未命名查询'
      if (!kept.has(title)) {
        head.title = title
        kept.add(title)
        continue
      }
      head.title = uniqueTemplateTitle(title, reserved)
      if (!head.titleSource) head.titleSource = 'auto'
      reserved.add(head.title)
      kept.add(head.title)
    }
    // 只改内存、不落盘：加载时改写文件会破坏旧库备份与“首次写入前原文件不变”的保证。
  }

  #commit(file: KnowledgeFile): void {
    const next = { templates: file.templates, commands: file.commands, tidies: file.tidies || [] }
    if (this.#upgradeSource) {
      const source = this.#upgradeSource
      // Exclusive backup: never replace the original upgrade evidence on retries.
      const backup = `${this.path}.v${source.version}.bak`
      try { copyFileSync(source.path, backup, constants.COPYFILE_EXCL) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        if (!readFileSync(backup).equals(readFileSync(source.path))) throw new Error('旧经验库备份与原文件不一致，原文件已保留。')
      }
    }
    writeJsonFile(this.path, { version: 3, ...next })
    this.#upgradeSource = undefined
    this.#file = next
    this.#rebuildIndex()
  }

  /** 加载时按当前规范化规则重算存量记录，避免旧格式导致“相同”判不出来。 */
  #canonicalizeStored(templates: SqlTemplate[]): void {
    for (const item of templates) {
      if (!item.originalSql?.trim()) continue
      let canonical = ''
      try { canonical = canonicalSqlExperience(item.originalSql, dialectOf(item)) } catch { continue }
      if (!canonical || item.normalizedSql === canonical) continue
      item.normalizedSql = canonical
      if (!item.features.parseOk) item.fingerprint = `raw|${canonical}`
    }
  }

  /** 仅首次加载时补解析历史失败记录；解析仍失败则保持原样，不影响其它条目。 */
  #scheduleRepairs(templates: SqlTemplate[]): void {
    if (this.#repairScheduled) return
    this.#repairScheduled = true
    // 按 updatedAt 升序轮转：#enrich 每次尝试（无论成败）都会刷新 updatedAt，
    // 试过的记录自然排到队尾，永久失败的记录才不会一直霸占每轮的名额。
    const ids = templates.filter(item => !item.archived && !item.features.parseOk && !!item.originalSql?.trim())
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id))
      .slice(0, REPAIR_BATCH_ON_LOAD).map(item => item.id)
    for (const id of ids) {
      try { this.#scheduleEnrich(id) } catch { /* 单条补解析失败不影响加载 */ }
    }
  }

  #rebuildIndex(): void {
    this.#fingerprintIndex.clear()
    for (const item of latestPublishedByFamily(this.ensure().templates)) {
      if (item.archived || item.unpublished || item.lineageAmbiguous || !item.fingerprint) continue
      const key = `${item.connectionId || ''}:${item.dialect}:${item.fingerprint}`
      const current = this.#fingerprintIndex.get(key)
      if (!current) this.#fingerprintIndex.set(key, item.id)
      else {
        const prev = this.ensure().templates.find(row => row.id === current)
        if (prev && item.version >= prev.version) this.#fingerprintIndex.set(key, item.id)
      }
    }
  }

  #findExactPublished(draft: NormalizedTemplate, dialect: DialectKind, connectionId: string | undefined, file = this.ensure()): SqlTemplate | undefined {
    // 纯注释/只有分号的 SQL 规范化后是空串，fingerprint 都是 'raw|'；不能据此并进别人的正文。
    if (!draft.normalizedSql?.trim()) return undefined
    const key = `${connectionId || ''}:${dialect}:${draft.fingerprint}`
    const id = this.#fingerprintIndex.get(key)
    const byId = id ? file.templates.find(row => row.id === id && !row.unpublished && !row.archived) : undefined
    if (byId) return byId
    return latestPublishedByFamily(file.templates).find(item =>
      !item.unpublished && !item.archived && !item.lineageAmbiguous && item.dialect === dialect
      && (!connectionId || item.connectionId === connectionId)
      && (item.fingerprint === draft.fingerprint || item.normalizedSql === draft.normalizedSql),
    )
  }

  /** 已合并的正文再次保存时，按 mergedInto 反查当前合并结果（只认未归档的）。 */
  #findMergedResult(draft: NormalizedTemplate, dialect: DialectKind, connectionId: string | undefined, file = this.ensure()): SqlTemplate | undefined {
    if (!draft.normalizedSql?.trim()) return undefined
    for (const source of file.templates) {
      if (!source.archived || !source.mergedInto || source.unpublished || source.dialect !== dialect) continue
      if ((source.connectionId || '') !== (connectionId || '')) continue
      if (source.fingerprint !== draft.fingerprint && source.normalizedSql !== draft.normalizedSql) continue
      const result = file.templates.find(item => item.id === source.mergedInto && !item.archived)
      if (result) return result
    }
    return undefined
  }

  async #settlePublishedReceipt(saved: SqlTemplate): Promise<SqlTemplate> {
    const enrichment = this.#enrichments.get(saved.id)
    return enrichment && sameTemplateContent(saved, enrichment.receipt) ? await enrichment.task || saved : saved
  }

  #scheduleEnrich(id: string): void {
    const receipt = structuredClone(this.ensure().templates.find(item => item.id === id)!)
    const task = this.#parseQueue.then(() => this.#enrich(id, receipt)).catch(() => undefined)
    this.#enrichments.set(id, { receipt, task })
    this.#parseQueue = task.then(() => {})
  }

  async #enrich(id: string, receipt: SqlTemplate): Promise<SqlTemplate | undefined> {
    const item = this.ensure().templates.find(row => row.id === id)
    if (!item || item.archived || item.features.parseOk) return
    const dialect = dialectOf(item)
    const cheap = draftSqlExperience(item.originalSql, dialect)
    const draft = await normalizeSqlExperience(item.originalSql, dialect)
    const file = structuredClone(this.ensure())
    const current = file.templates.find(row => row.id === id)
    if (!current || current.archived || current.originalSql !== item.originalSql || current.version !== item.version) return
    current.normalizedSql = draft.normalizedSql
    current.fingerprint = draft.fingerprint
    current.features = draft.features
    // 补解析成功就把提示清掉；仍失败则用最新一次的原因（解析器升级后措辞会变）。
    const issue = parseIssueOf(draft, item.originalSql, dialect)
    if (issue) current.parseIssue = issue
    else delete current.parseIssue
    const ownsMetadata = sameTemplateContent(current, receipt)
    if (ownsMetadata) {
      // 只更新系统起的名字；用户手改过的标题（titleSource=user）永不覆盖。
      // 旧数据可能还是英文 suggestedTitle（INSERT xxx），这里一并按中文解析名统一。
      const titleIsAuto = current.titleSource === 'auto'
        || (current.titleSource === undefined && (current.title === cheap.suggestedTitle || current.title === generatedTemplateTitle(cheap.features)))
      if (titleIsAuto && draft.features.parseOk) {
        current.title = uniqueTemplateTitle(generatedTemplateTitle(draft.features), visibleTitles(file, new Set([current.id]), current))
        current.titleSource = 'auto'
      }
      if (!current.summary.trim() || current.summary === cheap.suggestedSummary || current.summary === UNPARSED_TEMPLATE_SUMMARY) current.summary = draft.suggestedSummary.slice(0, KNOWLEDGE_TEXT_MAX_LENGTH)
      current.tags = normalizeKnowledgeTags([...current.tags, ...draft.suggestedTags])
    }
    current.updatedAt = new Date().toISOString()
    this.#commit(file)
    return ownsMetadata ? structuredClone(current) : undefined
  }
}

function sanitizeTidies(value: unknown): KnowledgeTidyBatch[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_TIDY_BATCHES) throw new Error()
  return value.filter(batch => batch && typeof batch === 'object' && typeof batch.id === 'string'
    && Array.isArray(batch.changes) && !batch.changes.some((change: Record<string, unknown>) => Array.isArray(change.archiveIds) && change.archiveIds.length)).map(batch => {
    if (!batch || typeof batch !== 'object' || Array.isArray(batch)) throw new Error()
    const row = batch as KnowledgeTidyBatch
    if (typeof row.connectionId !== 'string' || typeof row.sourceId !== 'string' || !Array.isArray(row.changes) || row.changes.length > TIDY_CHANGE_LIMIT) throw new Error()
    return {
      id: row.id,
      connectionId: row.connectionId.slice(0, 160),
      sourceId: row.sourceId,
      createdAt: typeof row.createdAt === 'string' ? row.createdAt : new Date().toISOString(),
      changes: row.changes.map(change => {
        if (!change || change.kind !== 'update' && change.kind !== 'archive' || typeof change.id !== 'string' || !change.before) throw new Error()
        return {
          ...change,
          id: change.id.slice(0, 160),
          before: { ...change.before, tags: [...(change.before.tags || [])] },
          ...(change.after ? { after: { ...change.after, tags: [...(change.after.tags || [])] } } : {}),
        }
      }),
    }
  })
}

function sanitizeStoredTemplate(value: SqlTemplate): SqlTemplate {
  if (!value || typeof value.id !== 'string' || typeof value.familyId !== 'string') throw new Error()
  return {
    id: value.id.slice(0, 160),
    familyId: value.familyId.slice(0, 160),
    ...(typeof value.lineageId === 'string' && value.lineageId.trim() ? { lineageId: value.lineageId.slice(0, 160) } : {}),
    ...(value.lineageAmbiguous ? { lineageAmbiguous: true } : {}),
    version: Number.isInteger(value.version) ? value.version : 1,
    variant: clipText(value.variant, 'default'),
    dialect: value.dialect === 'any' ? 'any' : legacyDataSourceId(value.dialect),
    ...(typeof value.connectionId === 'string' && value.connectionId.trim() ? { connectionId: value.connectionId.trim().slice(0, 160) } : {}),
    ...(typeof value.schema === 'string' && value.schema.trim() ? { schema: value.schema.trim().slice(0, 160) } : {}),
    title: clipText(value.title, '未命名模板'),
    ...(value.titleSource === 'auto' || value.titleSource === 'user' ? { titleSource: value.titleSource } : {}),
    // 历史文件里 mergedFrom 可能是单个 string（旧形态），读取即归一为数组；lazy migration，不跑批量脚本。
    ...sanitizeMergedFrom(value.mergedFrom),
    ...(typeof value.mergedAt === 'string' && value.mergedAt.trim() ? { mergedAt: value.mergedAt.trim().slice(0, 40) } : {}),
    ...(typeof value.mergedInto === 'string' && value.mergedInto.trim() ? { mergedInto: value.mergedInto.trim().slice(0, 160) } : {}),
    summary: clipText(value.summary),
    tags: normalizeKnowledgeTags(value.tags),
    originalSql: String(value.originalSql || '').slice(0, SQL_FIELD_MAX_LENGTH),
    normalizedSql: String(value.normalizedSql || '').slice(0, SQL_FIELD_MAX_LENGTH),
    fingerprint: String(value.fingerprint || '').slice(0, 2000),
    features: value.features && typeof value.features === 'object' ? value.features : {
      operation: 'unknown', tables: [], columns: [], conditionColumns: [], joins: [], aggregates: [], groupBy: [], orderBy: [], risk: 'unknown', parseOk: false,
    },
    ...(sanitizeParseIssue(value.parseIssue) ?? {}),
    unpublished: !!value.unpublished,
    archived: !!value.archived,
    usageCount: Number.isInteger(value.usageCount) ? value.usageCount : 0,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString(),
  }
}

function sanitizeStoredKnowledgeItem(value: KnowledgeItem): KnowledgeItem {
  if (!value || typeof value.sourceId !== 'string' || typeof value.id !== 'string' || typeof value.connectionId !== 'string' || typeof value.text !== 'string') throw new Error()
  const analysis = knowledgePolicies.get(value.sourceId as DataSourceId).analyze(value.text)
  return {
    id: value.id.slice(0, 160), familyId: typeof value.familyId === 'string' ? value.familyId.slice(0, 160) : value.id.slice(0, 160), sourceId: value.sourceId as DataSourceId,
    connectionId: value.connectionId.slice(0, 160), text: value.text.slice(0, 65536), title: clipText(value.title, `${analysis.operation} 操作`),
    summary: clipText(value.summary), tags: normalizeKnowledgeTags(value.tags), fingerprint: analysis.fingerprint,
    version: Number.isInteger(value.version) && value.version > 0 ? value.version : 1, archived: !!value.archived,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString(),
    analysis: { operation: analysis.operation, risk: analysis.risk, semantic: analysis.semantic },
  }
}

