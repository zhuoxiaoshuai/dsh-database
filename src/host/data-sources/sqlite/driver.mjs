// SQLite 驱动：node:sqlite 的 DatabaseSync 是同步 API，无法从 worker 线程内打断，
// 取消/超时由宿主终止执行进程（runtime.terminateOnCancel）。这里负责连接、目录、查询与写入；
// 连接级只读锁（credentials.readOnly）决定文件以只读还是可写方式打开。
import { sqlDriverCapabilities } from '../../../shared/data-sources/sql-capabilities.ts'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { formatFetchedValue } from '../../cell-value.mjs'
import { assertFileTargetAllowed, sqliteRoots } from '../../file-target.mjs'
import { appendManualRow, MANUAL_TRUNCATED_MESSAGE } from '../result-budget.mjs'
import { sqliteQuote, splitSqliteScript } from './sql-shared.mjs'

export { sqliteQuote, sqliteRoots }

const SQLITE_SCHEMA = 'main'

/** SQLite 标识符引号由 sql-shared 提供，host 侧目录语句与驱动共用同一实现。 */

export const sql = Object.freeze({
  id: 'sqlite',
  ...sqlDriverCapabilities('sqlite'),
  quote: sqliteQuote,
  bindPlaceholder: () => '?',
  limitClause: (limit, offset = 0) => `LIMIT ${limit} OFFSET ${offset}`,
  equality: (left, placeholder) => `${left} = ${placeholder}`,
  bindValue: (_column, value, placeholder) => ({ value, expression: placeholder }),
  filterBind: (_column, value, placeholder) => ({ value, expression: placeholder }),
  // 人工脚本拆分：触发器体整条保留；公共链路据此逐条下发并保留每条结果。
  splitScript: splitSqliteScript,
  // 写入前确认目标对象是普通表：视图/缺失对象由公共层统一拒绝。
  writableObjectStatement: (_schema, name) => ({ sql: 'SELECT type AS type FROM sqlite_master WHERE name = ? LIMIT 1', params: [name] }),
  // 结构维护：SQLite 的类型是词法上的亲和度，这里仍按常见声明白名单收口，避免手滑写出奇怪的东西。
  columnTypePattern: /^(?:INTEGER|INT|TINYINT|SMALLINT|MEDIUMINT|BIGINT|UNSIGNED BIG INT|REAL|DOUBLE|DOUBLE PRECISION|FLOAT|NUMERIC|DECIMAL\(\d{1,3}(?:,\d{1,3})?\)|TEXT|CLOB|CHAR\(\d{1,5}\)|NCHAR\(\d{1,5}\)|VARCHAR\(\d{1,5}\)|NVARCHAR\(\d{1,5}\)|BLOB|BOOLEAN|BOOL|DATE|DATETIME|TIMESTAMP|TIME|JSON)$/i,
  maxIdentifierBytes: 255,
  escapeLiteral: value => value,
  identityClause: '',
  createTableSuffix: '',
  renameTable: (target, identifier) => `ALTER TABLE ${target} RENAME TO ${identifier}`,
  // 注释、约束变更与改列都需要重建表；统一给出可读拒绝，而不是让预览抛出未定义行为。
  commentTable: () => { throw new Error('SQLite 不支持表注释。') },
  commentColumn: () => { throw new Error('SQLite 不支持字段注释。') },
  columnDefinition: definition => definition,
  alterColumn: () => { throw new Error('SQLite 不支持直接修改字段类型或约束，请新建表后迁移数据。') },
  indexName: identifier => identifier,
  // SQLite 的 CREATE INDEX ... ON 不接受 schema 限定表名，索引归属由索引名所在 schema 决定。
  indexOnTable: (_schema, table) => sqliteQuote(table),
  dropIndex: (_target, _identifier, qualified) => `DROP INDEX ${qualified}`,
  addConstraint: () => { throw new Error('SQLite 不支持通过结构维护增删约束，请在 SQL 页重建表。') },
  dropConstraint: () => { throw new Error('SQLite 不支持通过结构维护增删约束，请在 SQL 页重建表。') },
  analyzeTable: target => `ANALYZE ${target}`,
  // SQLite 没有 TRUNCATE，用不带条件的 DELETE 保留审批链路（影响行数由执行阶段核对）。
  truncateTable: target => `DELETE FROM ${target}`,
})

/**
 * 打开连接：扩展名必校验；配置了 `DSH_SQLITE_ROOTS` 时再收紧到白名单目录。
 * 只读由连接级只读锁决定；可写打开只接受已存在的文件，避免路径写错时静默创建空库。
 */
export function openSqlite(credentials, options = {}) {
  const roots = options.roots || sqliteRoots(options.env)
  const file = assertFileTargetAllowed(credentials?.filePath, { roots })
  if (credentials?.readOnly === true) return new DatabaseSync(file, { readOnly: true })
  if (!existsSync(file)) throw new Error('SQLite 文件不存在，请检查路径。')
  return new DatabaseSync(file)
}

/** 事务收口：没有活动事务时 SQLite 报错，人工脚本结束后的统一提交要保持静默。 */
function transactionControl(connection, keyword) {
  try {
    connection.exec(keyword)
  } catch (error) {
    if (/no transaction is active/i.test(String(error?.message || ''))) return
    throw error
  }
}

/** 维护链路的事务边界：BEGIN IMMEDIATE 先拿写锁，避免审批后读到一半被别人写。 */
export function beginSqlite(connection) {
  connection.exec('BEGIN IMMEDIATE')
}

export function commitSqlite(connection) {
  transactionControl(connection, 'COMMIT')
}

export function rollbackSqlite(connection) {
  transactionControl(connection, 'ROLLBACK')
}

/**
 * 会话面：公共链路对非 MySQL 连接会在人工脚本结束后调用 commit()/rollback()。
 * SQLite 没有这两个方法，这里映射为 SQL 事务控制，而不是让公共层加方言分支。
 */
function openSession(credentials) {
  const db = openSqlite(credentials)
  db.commit = async () => transactionControl(db, 'COMMIT')
  db.rollback = async () => transactionControl(db, 'ROLLBACK')
  return db
}

export function closeSqlite(connection) {
  connection?.close?.()
}

/** 连接探针：版本与文件名一起返回，便于 UI 显示「已连接哪个文件」。 */
export function probeSqlite(connection) {
  const row = connection.prepare('SELECT sqlite_version() AS version').get()
  const file = connection.prepare('PRAGMA database_list').all().find(item => item.name === SQLITE_SCHEMA)?.file || ''
  return { version: String(row?.version || ''), database: file, databases: [SQLITE_SCHEMA] }
}

/** 目录读取：表/视图、列、索引；SQLite 的 schema 固定为 main。 */
export function readSqliteCatalog(connection, input, signal) {
  if (signal?.aborted) throw Object.assign(new Error('读取已取消。'), { cancelled: true })
  if (input?.kind === 'schemas') return { items: [{ name: SQLITE_SCHEMA }], collectedAt: new Date().toISOString(), estimated: true, source: 'PRAGMA database_list' }
  if (input?.kind === 'tables') {
    const rows = connection.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
    return {
      items: rows.map(row => ({ name: String(row.name), kind: String(row.type) === 'view' ? 'VIEW' : 'TABLE', comment: '' })),
      collectedAt: new Date().toISOString(), estimated: false, source: 'sqlite_master',
    }
  }
  if (input?.kind === 'columns') {
    const table = String(input.table || '')
    if (!table) throw new Error('缺少数据表名。')
    const rows = connection.prepare(`PRAGMA table_info(${sqliteQuote(table)})`).all()
    return {
      columns: rows.map(row => ({
        name: String(row.name), type: String(row.type || ''), nullable: Number(row.notnull) === 0,
        defaultValue: row.dflt_value, key: Number(row.pk) ? 'PRI' : '',
      })),
      collectedAt: new Date().toISOString(), source: 'PRAGMA table_info',
    }
  }
  if (input?.kind === 'indexes') {
    const table = String(input?.table || '')
    if (!table) throw new Error('缺少数据表名。')
    const indexes = connection.prepare(`PRAGMA index_list(${sqliteQuote(table)})`).all().map(row => {
      const columns = connection.prepare(`PRAGMA index_info(${sqliteQuote(String(row.name))})`).all().map(item => item.name == null ? '' : String(item.name))
      return { name: String(row.name), unique: Number(row.unique) === 1, type: Number(row.unique) === 1 ? 'UNIQUE' : 'INDEX', columns, partial: Number(row.partial) === 1 }
    })
    return { indexes: { status: 'actual', values: indexes }, collectedAt: new Date().toISOString(), source: 'PRAGMA index_list' }
  }
  throw new Error('SQLite 目录读取仅支持 schemas/tables/columns/indexes。')
}

/**
 * 只读查询：同步迭代 result set，按 limit 截断。
 * 优先数组模式，避免同名列在对象模式下互相覆盖；值统一走公共格式化。
 */
export function runSqliteSelect(connection, statement, params, limit, appendRow, context = {}) {
  if (context.signal?.aborted) throw Object.assign(new Error('执行已取消。'), { cancelled: true })
  const prepared = connection.prepare(String(statement))
  if (typeof prepared.setReturnArrays === 'function') prepared.setReturnArrays(true)
  // 大整数按 BigInt 读出再转字符串，避免超出安全整数时整条查询抛错或丢精度。
  if (typeof prepared.setReadBigInts === 'function') prepared.setReadBigInts(true)
  const columns = prepared.columns().map(column => String(column.name))
  let rows = [], bytes = 0, truncated = false
  for (const row of prepared.iterate(...(Array.isArray(params) ? params : []))) {
    const values = Array.isArray(row)
      ? row.map(value => formatFetchedValue(value, 'sqlite'))
      : columns.map(name => formatFetchedValue(row[name], 'sqlite'))
    const next = appendRow(rows, bytes, limit, values)
    rows = next.rows
    bytes = next.bytes
    if (next.truncated) { truncated = true; break }
  }
  return { columns, binaryColumns: [], rows, truncated }
}

/** 写入：同步执行单条语句，返回影响行数；失败由 SQLite 抛出，单条语句本身是原子的。 */
export function executeSqliteWrite(connection, statement, params = []) {
  const result = connection.prepare(String(statement)).run(...(Array.isArray(params) ? params : []))
  return Number(result?.changes ?? 0)
}

/** 驱动错误：单条语句失败即「没有产生写入」，不要把可重试的失败报成未知状态。 */
function writeFailure(error, phase = 'execute') {
  const failure = error instanceof Error ? error : new Error(String(error))
  return Object.assign(failure, { effect: 'none', phase, sent: true })
}

/** 单条语句是否改行：SQLite 的 changes() 在 DDL 之后仍保留上一次 DML 的计数，必须自己区分。 */
const LEADING_NOISE = /^(?:\s+|--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)+/
const ROW_CHANGE_START = /^(?:INSERT|UPDATE|DELETE|REPLACE|WITH)\b/i

/**
 * 人工 SQL：有结果集的语句（SELECT/PRAGMA/RETURNING）走读通道，其余按写入执行。
 * columns() 为空是 SQLite 区分「返回行」与「只改数据」的可靠信号。
 */
function executeSqliteManual(connection, statement, params, context = {}) {
  if (context.signal?.aborted) throw Object.assign(new Error('执行已取消。'), { cancelled: true })
  const prepared = connection.prepare(String(statement))
  if (prepared.columns().length === 0) {
    const result = prepared.run(...(Array.isArray(params) ? params : []))
    const rowChange = ROW_CHANGE_START.test(String(statement).replace(LEADING_NOISE, ''))
    return { columns: [], binaryColumns: [], rows: [], truncated: false, affectedRows: rowChange ? Number(result?.changes ?? 0) : 0 }
  }
  const fetched = runSqliteSelect(connection, statement, params, Infinity, appendManualRow, context)
  return {
    columns: fetched.columns, binaryColumns: fetched.binaryColumns, rows: fetched.rows, truncated: fetched.truncated,
    ...(fetched.truncated ? { warning: MANUAL_TRUNCATED_MESSAGE } : {}),
  }
}

export const sqliteDialect = Object.freeze({
  id: 'sqlite',
  sql,
  splitManualScript(text) {
    const source = String(text ?? '')
    if (!source.trim()) return { statements: [], fallback: false }
    const statements = splitSqliteScript(source)
    return { statements: statements.length ? statements : [source], fallback: false }
  },
  explainMessage: 'EXPLAIN QUERY PLAN · 未发送 AI',
  openCatalog(credentials) {
    return openSession(credentials)
  },
  openQuery(credentials) {
    return openSession(credentials)
  },
  openMaintenance(credentials) {
    return openSession(credentials)
  },
  probe(connection) {
    return probeSqlite(connection)
  },
  isHealthy(connection) {
    try { connection.prepare('SELECT 1').get(); return true } catch { return false }
  },
  async prepareReadonly() {},
  async reset() {},
  async destroy(connection) {
    closeSqlite(connection)
  },
  cancel(connection) {
    // 同步驱动在同一线程内无法被中断；真正的取消由宿主终止进程完成。
    try { closeSqlite(connection) } catch { /* 会话可能已随进程退出 */ }
  },
  async prepareWrite() {
    // SQLite 没有会话级写准备；只读锁在连接打开时由文件模式体现。
  },
  async verifyWritableTargets(connection, targets, assertWritableTargets) {
    return assertWritableTargets('sqlite', targets, (statement, binds) => connection.prepare(statement).all(...binds))
  },
  async executeWrite(connection, statement) {
    try {
      return executeSqliteWrite(connection, statement)
    } catch (error) {
      throw writeFailure(error)
    }
  },
  async runSelect(connection, statement, params, limit, appendRow, context = {}) {
    return runSqliteSelect(connection, statement, params, limit, appendRow, context)
  },
  async prepareManual() {},
  cancelManual() {},
  async executeManual(connection, statement, params, context = {}) {
    try {
      return executeSqliteManual(connection, statement, params, context)
    } catch (error) {
      throw writeFailure(error, 'check')
    }
  },
  async executeExplain(connection, statement) {
    return runSqliteSelect(connection, statement, [], Infinity, appendManualRow)
  },
})
