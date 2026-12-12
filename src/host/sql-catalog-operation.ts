import { clipName, queryDraft } from './ai-tool-display.ts'
import { visibleCatalogSql } from './data-sources/catalog-common.mjs'
import { statement as mysqlStatement } from './data-sources/mysql/catalog-statement.mjs'
import { statement as oracleStatement } from './data-sources/oracle/catalog-statement.mjs'
import { statement as obStatement } from './data-sources/oceanbase-oracle/catalog-statement.mjs'
import { statement as sqliteStatement } from './data-sources/sqlite/catalog-statement.mjs'
import { statement as sqlserverStatement } from './data-sources/sqlserver/catalog-statement.mjs'
import { statement as postgresqlStatement } from './data-sources/postgresql/catalog-statement.mjs'
/**
 * 方言 → 目录展示语句。这里必须保持"只 import catalog-statement 与纯函数"：
 * 走 getSqlDataSource 会把 driver.mjs 拉进 Host 主包，触发 runtime-output-map 的边界校验。
 * 覆盖完整性由 test/sql-provider-contract.test.mjs 断言，新增方言漏登记会在测试期变红。
 */
export const catalogStatementFor = (dialect: SqlDialect, input: CatalogRequest) => ({mysql:mysqlStatement,
  // OceanBase MySQL 的目录语句与 MySQL 完全同源，直接复用，不为纯再导出单建文件。
  'oceanbase-mysql':mysqlStatement,
  oracle:oracleStatement,'oceanbase-oracle':obStatement,sqlite:sqliteStatement,sqlserver:sqlserverStatement,postgresql:postgresqlStatement})[dialect](input)
import { dialectCapabilities } from '../shared/dialect-capabilities.ts'
import { DEFAULT_QUERY_PAGE_SIZE } from '../shared/limits.ts'
import { classifyOperationFailure } from '../shared/execution.ts'
import { collectTableNotes, findTableNote, type TableNote } from '../shared/table-notes.ts'
import { draftSelects, quoteIdentifier, type CatalogRequest, type CatalogResult, type Connection, type SqlDialect } from '../shared/workbench.ts'

/** 目录工具失败分类：语义接缝，测试直接 import，保持与 classifyOperationFailure 同步。 */
export function catalogToolFailure(error: unknown, lifecycle: { aborted: boolean; dispatched: boolean }) {
  return classifyOperationFailure(error, lifecycle)
}
import type { OperationMetadata } from './operation-runtime.ts'

export type CatalogToolInput = {
  kind?: string
  schema?: string
  table?: string
  search?: string
  offset?: number
  /** 只取一类详情，透传给数据源层已有的按需查询分支。 */
  detailScope?: string
  /** 默认 true：kind=table 只回写 SQL 需要的列字段，其余给出省略清单。 */
  brief?: boolean
}
export type CatalogToolOutcome = { value: Record<string, unknown>; status: 'succeeded' | 'failed'; message?: string; conclusion: string }
const SYSTEM_SCHEMA = /^(information_schema|mysql|performance_schema|sys|sysaux|system)$/i

/** 索引/约束压成「有多少、叫什么」；需要明细时用 detailScope 单独取。 */
function summarizeCatalogSection(section: unknown): unknown {
  if (!section || typeof section !== 'object') return section
  const record = section as { status?: string; values?: unknown[]; reason?: string; truncated?: boolean }
  if (!Array.isArray(record.values)) return section
  const names = record.values
    .slice(0, 20)
    .map(item => (item && typeof item === 'object' ? (item as { name?: unknown }).name : undefined))
    .filter((name): name is string => typeof name === 'string' && name !== '')
  return {
    status: record.status,
    count: record.values.length,
    names,
    ...(record.reason ? { reason: record.reason } : {}),
    ...(record.truncated ? { truncated: true } : {}),
  }
}

/** 运行期只接受保存链路归一化后的释义数组；任意一条形状异常都按「未配置」处理，避免回执注入时抛错。 */
function usableTableNotes(value: unknown): TableNote[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined
    const note = entry as Record<string, unknown>
    if (typeof note.table !== 'string' || typeof note.summary !== 'string') return undefined
    if (note.schema !== undefined && typeof note.schema !== 'string') return undefined
  }
  return value as TableNote[]
}

export function prepareCatalogTool(connection: Connection & { dialect: SqlDialect }, args: CatalogToolInput, tableNotes?: readonly TableNote[]) {
  args = { ...args }
  // 释义由 gateway 从连接设置传入；未配置或配置损坏时保持 undefined，回执不出现 note/notes 键。
  const availableNotes = usableTableNotes(tableNotes)
  const kind = args.kind
  if (kind !== 'schemas' && kind !== 'tables' && kind !== 'table') throw new Error('kind 须为 schemas、tables 或 table。')
  if ((kind === 'tables' || kind === 'table') && !args.schema) throw new Error('请提供 schema。')
  if (kind === 'table' && !args.table) throw new Error('请提供 table。')
  const scoped = typeof args.detailScope === 'string' && args.detailScope && args.detailScope !== 'full'
    ? args.detailScope as CatalogRequest['detailScope']
    : undefined
  // detailScope:'full' 与 brief:false 都表示要完整结构；旧实现把前者排除后落到 brief 默认值，静默返回精简列。
  const wantsFull = args.detailScope === 'full' || args.brief === false
  const input: CatalogRequest = kind === 'schemas' ? { kind, offset: args.offset || 0 }
    : kind === 'tables' ? { kind, schema: args.schema || '', search: args.search, offset: args.offset || 0 }
    : { kind, schema: args.schema || '', table: args.table || '', ...(scoped ? { detailScope: scoped } : wantsFull ? { detailScope: 'full' } : {}) }
  const title = kind === 'schemas' ? `列出 ${clipName(connection.name)} 的数据库，确认可见库和表数量`
    : kind === 'tables' ? (args.search ? `查找 ${clipName(args.schema)} 中匹配“${clipName(args.search, 24)}”的表，定位业务表` : `查找 ${clipName(args.schema)} 中的表，确认有哪些业务表`)
    : `查看 ${clipName(args.schema)}.${clipName(args.table)} 的结构，确认字段后再写查询`
  const reason = kind === 'schemas' ? '为确认可见 Schema 和表数量。'
    : kind === 'tables' ? (args.search ? `按名称或字段匹配“${clipName(args.search, 24)}”，定位可用业务表。` : `浏览 ${clipName(args.schema)} 的表和视图，便于后续查询。`)
    : '为确认字段、索引和约束后再写查询。'
  const metadata: OperationMetadata = { operation: 'database_catalog', type: 'catalog', historyVisible: false, initiator: 'ai', title, reason,
    schema: kind === 'schemas' ? undefined : args.schema, tables: kind === 'table' ? [args.table!] : undefined }
  const dialect = connection.dialect
  const statement = catalogStatementFor(dialect, input)
  const sql = visibleCatalogSql(statement)
  const draftFor = (result?: CatalogResult) => {
    if (kind === 'table') return queryDraft(draftSelects(dialect, args.schema || '', [args.table || '']))
    if (kind === 'tables') {
      if (!result) return undefined
      const names = (result.items || []).map(item => String(item.name || '')).filter(Boolean)
      return queryDraft(draftSelects(dialect, args.schema || '', names.length ? names : ['请填写表名']))
    }
    const rows = (result?.items || []).filter(item => !SYSTEM_SCHEMA.test(String(item.name || '')))
    if (!rows.length) return undefined
    const q = (name: string) => quoteIdentifier(dialect, name)
    const limit = dialectCapabilities(dialect).pageClause(DEFAULT_QUERY_PAGE_SIZE, 0).replace(/^OFFSET 0 ROWS /, '')
    // 列表阶段不再做全库计数（Oracle 等方言可能不返回 tables/views），缺失时只列名称，不显示 `?`。
    const notes = rows.slice(0, 20).map(item => item.tables === undefined && item.views === undefined
      ? `-- ${item.name}` : `-- ${item.name} · 基表 ${item.tables ?? '?'} · 视图 ${item.views ?? '?'}`).join('\n')
    return queryDraft(`${notes}\n\n-- 把「请填写表名」改成真实表名后，选中下面语句运行\nSELECT * FROM ${q(String(rows[0].name))}.${q('请填写表名')}\n${limit};`)
  }
  return { metadata, input, async read(catalog: (input: CatalogRequest) => Promise<CatalogResult>, annotate: (patch: { sql: string; params: unknown; draft?: Record<string, unknown>; tables?: string[] }) => void): Promise<CatalogToolOutcome> {
    annotate({ sql, params: statement.params, draft: draftFor() })
    const result = await catalog(input)
    if (kind === 'table') {
      let indexes = result.indexes
      if (dialectCapabilities(dialect).supportsShowIndex) indexes = (await catalog({ kind: 'indexes', schema: args.schema || '', table: args.table || '' })).indexes
      const columns = result.columns || []
      const partial = [indexes, result.constraints].find(section => section?.status === 'partial' || section?.truncated === true)
      const warning = partial ? '索引或约束结果达到探测上限，结构信息不完整。' : ''
      const conclusion = `${Array.isArray(columns) ? `读取到 ${columns.length} 个字段。` : '已读取表结构。'}${warning}`
      // 表释义按 schema + 表名命中后注入回执顶层；未命中时整个 note 键都不出现。
      const note = findTableNote(availableNotes, args.schema, args.table || '')
      // 默认精简：写 SQL 只需要列名/类型/可空/键/注释，精度与 DDL 按需再取。
      const brief = !wantsFull && !scoped
      if (!brief) {
        return { status: 'succeeded', conclusion, value: {
          columns, indexes, constraints: result.constraints, storage: result.storage, definition: result.definition,
          source: result.source, collectedAt: result.collectedAt, truncated: result.truncated, sql,
          ...(note !== undefined ? { note } : {}) } }
      }
      const rows = Array.isArray(columns) ? columns as unknown as Record<string, unknown>[] : []
      const omitted = [
        ...(result.definition !== undefined ? ['definition'] : []),
        ...(result.storage !== undefined ? ['storage'] : []),
        ...['precision', 'scale', 'length', 'collation', 'extra'].filter(key => rows.some(column => column[key] !== undefined)),
      ]
      return { status: 'succeeded', conclusion, value: {
        columns: rows.map(column => ({
          name: column.name,
          type: column.type,
          nullable: column.nullable,
          columnKey: column.columnKey,
          comment: column.comment,
          defaultValue: column.defaultValue,
        })),
        indexes: summarizeCatalogSection(indexes),
        constraints: summarizeCatalogSection(result.constraints),
        ...(omitted.length ? { omitted } : {}),
        ...(note !== undefined ? { note } : {}),
        source: result.source, collectedAt: result.collectedAt, truncated: result.truncated, sql,
        next: [{
          tool: 'database_catalog',
          args: { kind: 'table', schema: args.schema, table: args.table, detailScope: 'definition' },
          note: '需要建表语句或 DDL 细节时再取；要完整列字段传 brief=false。',
        }],
      } }
    }
    const names = (result.items || []).map(item => String(item.name || '')).filter(Boolean)
    annotate({ sql, params: statement.params, draft: draftFor(result), ...(kind === 'tables' ? { tables: names } : {}) })
    const bags = [result, result.indexes, result.constraints, result.definition, result.storage] as { status?: string; reason?: string }[]
    const unavailable = bags.find(item => item?.status === 'unavailable')?.reason
    if (unavailable) return {
      status: 'failed',
      message: unavailable,
      conclusion: `${kind === 'schemas' ? '无法列出数据库' : '无法查找表'}：${unavailable}`,
      // 顶层带 ok:false 才能进统一失败信封：以前只有 {unavailable, reason}，字段集合与其它失败形状不一致。
      value: {
        ok: false,
        category: 'execution-failed',
        code: 'CATALOG_UNAVAILABLE',
        retryable: false,
        unavailable: true,
        reason: unavailable,
        sql,
        next: [{ tool: 'database_catalog', args: { kind: 'schemas' }, note: '目录探测不可用：先确认连接在线，再重试。' }],
      },
    }
    const count = (result.items || []).length
    // 表列表只注入命中的释义，键沿用回执里的表名；一条都没命中时整个 notes 键不出现。
    const tableNoteMap = kind === 'tables' ? collectTableNotes(availableNotes, args.schema, names) : undefined
    return { status: 'succeeded', conclusion: kind === 'schemas' ? (count ? `列出 ${count} 个数据库。` : '没有可见数据库。')
      : (names.length ? `查询成功，返回 ${names.length} 张表，可继续查下一个库。` : '查询成功，未找到匹配的表。'),
    value: { items: result.items || [], more: !!result.more, ...(kind === 'tables' ? { estimated: true } : {}),
      ...(tableNoteMap && Object.keys(tableNoteMap).length ? { notes: tableNoteMap } : {}),
      source: result.source, collectedAt: result.collectedAt, sql } }
  } }
}
