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
  /** 批量表列表：一次读取多个已核验的库/schema（仅 kind=tables）。 */
  schemas?: string[]
  table?: string
  search?: string
  offset?: number
  /** 只取一类详情，透传给数据源层已有的按需查询分支。 */
  detailScope?: string
  /** 默认 true：kind=table 只回写 SQL 需要的列字段，其余给出省略清单。 */
  brief?: boolean
  /** 显式刷新：跳过内存/落盘快照，让 stale 结果可以按需重读。 */
  refresh?: boolean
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
  const batchSchemas = args.schemas === undefined ? undefined
    : kind === 'tables'
      ? [...new Set(args.schemas.map(name => typeof name === 'string' ? name.trim() : '').filter(Boolean))]
      : null
  if (batchSchemas === null) throw new Error('schemas 仅用于 kind=tables 批量目录查询。')
  if (args.schemas !== undefined && (!batchSchemas || batchSchemas.length === 0)) throw new Error('请提供至少一个 schema。')
  if ((kind === 'tables' || kind === 'table') && !args.schema && !batchSchemas?.length) throw new Error('请提供 schema。')
  if (kind === 'table' && !args.table) throw new Error('请提供 table。')
  const scoped = typeof args.detailScope === 'string' && args.detailScope && args.detailScope !== 'full'
    ? args.detailScope as CatalogRequest['detailScope']
    : undefined
  // detailScope:'full' 与 brief:false 都表示要完整结构；旧实现把前者排除后落到 brief 默认值，静默返回精简列。
  const wantsFull = args.detailScope === 'full' || args.brief === false
  const input: CatalogRequest = kind === 'schemas' ? { kind, offset: args.offset || 0, ...(args.refresh ? { refresh: true } : {}) }
    : kind === 'tables' ? { kind, ...(batchSchemas?.length ? { schemas: batchSchemas } : { schema: args.schema || '' }), search: args.search, offset: args.offset || 0, ...(args.refresh ? { refresh: true } : {}) }
    : { kind, schema: args.schema || '', table: args.table || '', ...(scoped ? { detailScope: scoped } : wantsFull ? { detailScope: 'full' } : {}), ...(args.refresh ? { refresh: true } : {}) }
  const title = kind === 'schemas' ? `列出 ${clipName(connection.name)} 的数据库，确认可见库和表数量`
    : kind === 'tables' ? (batchSchemas?.length
      ? `批量查找 ${clipName(connection.name)} 的 ${batchSchemas.length} 个库中匹配“${clipName(args.search || '', 24)}”的表，定位业务表`
      : (args.search ? `查找 ${clipName(args.schema)} 中匹配“${clipName(args.search, 24)}”的表，定位业务表` : `查找 ${clipName(args.schema)} 中的表，确认有哪些业务表`))
    : `查看 ${clipName(args.schema)}.${clipName(args.table)} 的结构，确认字段后再写查询`
  const reason = kind === 'schemas' ? '为确认可见 Schema 和表数量。'
    : kind === 'tables' ? (args.search ? `按表名包含匹配“${clipName(args.search, 24)}”（不区分大小写），定位可用业务表。` : `浏览 ${clipName(args.schema)} 的表和视图，便于后续查询。`)
    : '为确认字段、索引和约束后再写查询。'
  const metadata: OperationMetadata = { operation: 'database_catalog', type: 'catalog', historyVisible: false, initiator: 'ai', title, reason,
    schema: kind === 'schemas' || batchSchemas?.length ? undefined : args.schema, tables: kind === 'table' ? [args.table!] : undefined }
  const dialect = connection.dialect
  const statement = catalogStatementFor(dialect, input)
  const sql = visibleCatalogSql(statement)
  const draftFor = (result?: CatalogResult) => {
    if (kind === 'table') return queryDraft(draftSelects(dialect, args.schema || '', [args.table || '']))
    if (kind === 'tables') {
      if (!result) return undefined
      if (batchSchemas?.length) {
        const first = (result.items || []).find(item => typeof item.schema === 'string' && item.schema && item.name)
        return first ? queryDraft(draftSelects(dialect, String(first.schema), [String(first.name)])) : undefined
      }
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
    // stale=本地持久快照：内容可用但可能过期，必须让模型看见，否则会被当成实时结果。
    // 表详情、列表两条出口都要带，不能只在其中一个分支里补。
    const staleness = result.stale === true ? { stale: true } : {}
    // stale 只是「可用但可能过期」：必须给一条可执行的显式刷新，否则模型没有手段重读。
    const refreshNext = (scope: 'schemas' | 'tables' | 'table') => result.stale === true
      ? [{
          tool: 'database_catalog',
          args: {
            connectionId: connection.id,
            generation: connection.generation,
            kind: scope,
            ...(scope === 'schemas' ? {} : { schema: args.schema }),
            ...(scope === 'tables' && args.search ? { search: args.search } : {}),
            ...(scope === 'table' ? { table: args.table } : {}),
            // 刷新要保留当前分页位置，否则第二页会退回第一页。
            ...(scope === 'table' ? {} : { offset: args.offset || 0 }),
            refresh: true,
          },
          note: '回执来自本地快照：需要实时结构时按 refresh 重读。',
        }]
      : undefined
    if (kind === 'table') {
      let indexes = result.indexes
      if (dialectCapabilities(dialect).supportsShowIndex) indexes = (await catalog({ kind: 'indexes', schema: args.schema || '', table: args.table || '' })).indexes
      const columns = result.columns || []
      const partial = [indexes, result.constraints].find(section => section?.status === 'partial' || section?.truncated === true)
      const warning = partial ? '索引或约束结果达到探测上限，结构信息不完整。' : ''
      const conclusion = `${Array.isArray(columns) ? `读取到 ${columns.length} 个字段。` : '已读取表结构。'}${warning}`
      // 表释义按 schema + 表名命中后注入回执顶层；未命中时整个 note 键都不出现。
      const note = findTableNote(availableNotes, args.schema, args.table || '')
      // 主键：部分方言（SQLite/PG/SQLServer）不给逐列 columnKey，只在上层给 primaryKeys；
      // 两处都透传，模型才能判断能不能用 id 定位行。
      const primaryKeys = Array.isArray(result.primaryKeys) && result.primaryKeys.length ? { primaryKeys: result.primaryKeys } : {}
      // 默认精简：写 SQL 只需要列名/类型/可空/键/注释，精度与 DDL 按需再取。
      const brief = !wantsFull && !scoped
      if (!brief) {
        const refresh = refreshNext('table')
        return { status: 'succeeded', conclusion, value: {
          columns, indexes, constraints: result.constraints, storage: result.storage, definition: result.definition,
          ...primaryKeys, source: result.source, collectedAt: result.collectedAt, truncated: result.truncated, ...staleness, sql,
          ...(note !== undefined ? { note } : {}), ...(refresh ? { next: refresh } : {}) } }
      }
      const rows = Array.isArray(columns) ? columns as unknown as Record<string, unknown>[] : []
      const omitted = [
        ...(result.definition !== undefined ? ['definition'] : []),
        ...(result.storage !== undefined ? ['storage'] : []),
        ...['collation', 'extra'].filter(key => rows.some(column => column[key] !== undefined)),
      ]
      return { status: 'succeeded', conclusion, value: {
        columns: rows.map(column => ({
          name: column.name,
          type: column.type,
          nullable: column.nullable,
          // SQLite 等方言把主键标记放在 key 上；只读 columnKey 会让主键在精简回执里静默消失。
          columnKey: column.columnKey ?? column.key,
          comment: column.comment,
          defaultValue: column.defaultValue,
          // 精度/标度/长度是类型的一部分：Oracle 等方言不把它们拼进 type，精简摘要丢掉就无法判断取值范围。
          ...(column.precision !== undefined ? { precision: column.precision } : {}),
          ...(column.scale !== undefined ? { scale: column.scale } : {}),
          ...(column.length !== undefined ? { length: column.length } : {}),
        })),
        indexes: summarizeCatalogSection(indexes),
        constraints: summarizeCatalogSection(result.constraints),
        ...primaryKeys,
        ...(omitted.length ? { omitted } : {}),
        ...(note !== undefined ? { note } : {}),
        source: result.source, collectedAt: result.collectedAt, truncated: result.truncated, ...staleness, sql,
        next: [
          ...(refreshNext('table') ?? []),
          {
            tool: 'database_catalog',
            // 钉住本次已解析的目标：否则照抄建议会按「最近活跃」重新选连接。
            args: { connectionId: connection.id, generation: connection.generation, kind: 'table', schema: args.schema, table: args.table, detailScope: 'definition' },
            note: '需要建表语句或 DDL 细节时再取；要完整列字段传 detail=full。',
          },
        ],
      } }
    }
    const names = (result.items || []).map(item => String(item.name || '')).filter(Boolean)
    annotate({ sql, params: statement.params, draft: draftFor(result), ...(kind === 'tables' ? { tables: names } : {}) })
    if ((result as CatalogResult & { batchUnsupported?: unknown }).batchUnsupported === true) return {
      status: 'succeeded',
      conclusion: '当前方言不支持批量目录查询，改走已有的逐库目录查询。',
      value: { batchUnsupported: true, source: result.source, collectedAt: result.collectedAt },
    }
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
        next: [{ tool: 'database_catalog', args: { connectionId: connection.id, generation: connection.generation, kind: 'schemas' }, note: '目录探测不可用：先确认连接在线，再重试。' }],
      },
    }
    const count = (result.items || []).length
    // 表列表只注入命中的释义，键沿用回执里的表名；一条都没命中时整个 notes 键不出现。
    const tableNoteMap = kind === 'tables' ? collectTableNotes(availableNotes, args.schema, names) : undefined
    const listScope = kind === 'schemas' ? 'schemas' as const : 'tables' as const
    const refresh = refreshNext(listScope)
    const stalled = result.more === true && count === 0
    // 续页与刷新是两件事：stale 时两条建议都要给，不能让刷新建议挤掉正常翻页；
    // 游标不前进时不再生成同 offset 的续页建议，改为报告未完成。
    const follow = result.more && count > 0
      ? [{
          tool: 'database_catalog',
          args: {
            connectionId: connection.id,
            generation: connection.generation,
            kind: listScope,
            ...(kind === 'tables' ? { schema: args.schema } : {}),
            ...(kind === 'tables' && args.search ? { search: args.search } : {}),
            offset: (args.offset || 0) + count,
          },
          note: '继续下一页；offset 为本次实际返回条数累加。',
        }]
      : undefined
    const conclusion = result.stale === true
      ? (kind === 'schemas'
        ? (count ? `本地快照列出 ${count} 个数据库；快照可能过期，无法确认是否有未列出的数据库。` : '本地快照为空且可能过期，无法确认是否存在可见数据库。')
        : (names.length ? `本地快照返回 ${names.length} 张表；快照可能过期，无法确认是否有未列出的匹配表。` : '本地快照为空且可能过期，无法确认是否存在匹配表。'))
      : stalled
        ? (kind === 'schemas' ? '数据库目录分页未前进，结果不完整。' : '表目录分页未前进，结果不完整。')
        : (kind === 'schemas' ? (count ? `列出 ${count} 个数据库。` : '没有可见数据库。')
          : (names.length ? `查询成功，返回 ${names.length} 张表，可继续查下一个库。` : '查询成功，未找到匹配的表。'))
    const next = [...(refresh ?? []), ...(follow ?? [])]
    return { status: 'succeeded', conclusion,
    value: { items: result.items || [], more: !!result.more, ...(kind === 'tables' ? { estimated: true } : {}),
      ...(stalled ? { incomplete: true, help: '目录分页游标未前进，结果未完成；请刷新后重试。' } : {}),
      ...(tableNoteMap && Object.keys(tableNoteMap).length ? { notes: tableNoteMap } : {}),
      source: result.source, collectedAt: result.collectedAt, ...staleness, sql,
      ...(next.length ? { next } : stalled ? { next: [] } : {}) } }
  } }
}
