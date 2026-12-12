import { DRIVER_TIMEOUTS } from '../../request-timeouts.mjs'
import { mysqlConnectionConfig } from './connection.mjs'
import { retryPdTimeout } from './transient.mjs'
import { formatMysqlValue, mysqlBinaryField } from '../../cell-value.mjs'
import { writeDriverError } from '../sql-write-error.mjs'
import { nativeDriverError, nativeErrorText } from '../../connect-error.mjs'
import { appendManualRow, MANUAL_READ_MAX_BYTES, MANUAL_TRUNCATED_MESSAGE } from '../result-budget.mjs'

import { mysqlQuote } from './sql-shared.mjs'
export { MANUAL_TRUNCATED_MESSAGE }
/** 单条只读语句才走流式；多语句保持原有逐条缓冲语义。 */
const MANUAL_READ_STATEMENT = /^\s*(?:\(\s*)?(select|with|table|values|show|describe|desc|explain)\b/i
// 库级前置失败（没有选定库 / 库不存在）必然发生在任何语句执行之前；
// 多语句批里前缀可能已提交，服务端拒绝第二条无法证明整体无副作用，按未知处理。
const NO_DATABASE_CODES = new Set(['ER_NO_DB_ERROR', 'ER_BAD_DB_ERROR'])
function manualDriverError(error, conservative = false) {
  const failure = writeDriverError(error, nativeErrorText(error, '数据库没有返回错误说明。'))
  // 单条语句失败：服务端拒绝（ER_*）就是没执行，直接沿用 writeDriverError 的 none；
  // 只有多语句批量才把确定拒绝升级成 unknown。
  if (conservative && failure.effect === 'none' && !NO_DATABASE_CODES.has(failure.code)) failure.effect = 'unknown'
  // 库级前置拒绝给可操作提示：用户下一步该选库或补连接默认库，而不是读英文 1046。
  if (failure.code === 'ER_NO_DB_ERROR') failure.message = `未选择数据库（MySQL 1046）：请在左侧选择一个库，或在该连接的「默认库」中填写。原始错误：${failure.message}`
  if (failure.code === 'ER_BAD_DB_ERROR') failure.message = `数据库不存在（MySQL 1049）：请检查连接设置里的「默认库」是否正确。原始错误：${failure.message}`
  return failure
}
/** 去掉末尾分号后仍含分号即视为多语句串（方向保守：字符串字面量里的分号会被算成多条）。 */
function hasMultipleStatements(statement) {
  return typeof statement !== 'string' || /;/.test(statement.trim().replace(/;+\s*$/, ''))
}
function isSingleManualRead(statement) {
  if (typeof statement !== 'string') return false
  let trimmed = statement.trim()
  while (trimmed) {
    if (trimmed.startsWith('--') || trimmed.startsWith('#')) {
      const newline = trimmed.search(/[\r\n]/)
      if (newline < 0) return false
      trimmed = trimmed.slice(newline + 1).trim()
    } else if (trimmed.startsWith('/*') && !trimmed.startsWith('/*!') && !trimmed.startsWith('/*M!')) {
      const end = trimmed.indexOf('*/')
      if (end < 0) return false
      trimmed = trimmed.slice(end + 2).trim()
    } else break
  }
  trimmed = trimmed.replace(/;\s*$/, '')
  if (!trimmed || trimmed.includes(';')) return false
  return MANUAL_READ_STATEMENT.test(trimmed)
}
const connectionState = new WeakMap()
const selectedSchemas = new WeakMap()
// MySQL 协议把库名放在 ColumnDefinition 的 schema 段，mysql2 不同版本分别以 field.schema / field.db 暴露，
// 两个都认；orgTable / orgName 是「原始表名 / 原始字段名」，别名查询下才是写 SQL 该用的名字。
const columnOrigins = fields => ({
  dialect: 'mysql',
  columns: fields.map(field => {
    const schema = field.schema || field.db
    return schema && field.orgTable && field.orgName
      ? { schema, table: field.orgTable, column: field.orgName }
      : null
  }),
})

export function trackMysqlConnection(connection) {
  const core = connection.connection || connection
  if (connectionState.has(core)) return connection
  const state = { closing: false, lost: false, listeners: new Set() }
  connectionState.set(core, state)
  const lost = () => {
    if (state.closing || state.lost) return
    state.lost = true
    for (const listener of state.listeners) listener()
  }
  core.on('error', lost)
  core.on('end', lost)
  return connection
}

function watchConnection(connection, listener) {
  trackMysqlConnection(connection)
  const state = connectionState.get(connection.connection || connection)
  state.listeners.add(listener)
  if (state.lost) queueMicrotask(() => { if (state.listeners.has(listener)) listener() })
  return () => state.listeners.delete(listener)
}

export const sql = Object.freeze({
  id: 'mysql',
  supportsBatchInsert: true,
  batchParameterLimit: 65535,
  identifierCase: 'preserve',
  quote: mysqlQuote,
  bindPlaceholder: () => '?',
  limitClause: (limit, offset = 0) => `LIMIT ${limit} OFFSET ${offset}`,
  equality: (left, placeholder, column) => /char/i.test(column?.type || '') ? `BINARY ${left} <=> BINARY ${placeholder}` : `${left} <=> ${placeholder}`,
  columnTypePattern: /^(?:TINYINT|SMALLINT|MEDIUMINT|INT|INTEGER|BIGINT|DECIMAL(?:\(\d{1,2}(?:,\d{1,2})?\))?|NUMERIC(?:\(\d{1,2}(?:,\d{1,2})?\))?|FLOAT|DOUBLE|BOOLEAN|DATE|DATETIME(?:\([0-6]\))?|TIMESTAMP(?:\([0-6]\))?|TIME|CHAR\(\d{1,5}\)|VARCHAR\(\d{1,5}\)|TEXT|MEDIUMTEXT|LONGTEXT|JSON|BLOB)$/,
  identityClause: ' AUTO_INCREMENT',
  inlineColumnComment: true,
  supportsColumnComment: false,
  writableObjectStatement: (schema, name) => ({ sql: 'SELECT TABLE_TYPE AS type FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME=? LIMIT 1', params: [schema, name] }),
  maxIdentifierBytes: 64,
  escapeLiteral: (value, sqlMode = '') => sqlMode.split(',').includes('NO_BACKSLASH_ESCAPES') ? value : value.replaceAll('\\', '\\\\'),
  createTableSuffix: ' ENGINE=InnoDB',
  renameTable: (target, next) => `RENAME TABLE ${target} TO ${next}`,
  commentTable: (target, literal) => `ALTER TABLE ${target} COMMENT = ${literal}`,
  columnDefinition: definition => 'COLUMN ' + definition,
  alterColumn: (target, columnDefinition, _column) => `ALTER TABLE ${target} MODIFY ${columnDefinition}`,
  // MySQL 的字段注释只能内联在列定义里，独立语句入口必须明确拒绝。
  commentColumn: () => { throw new Error('该方言不支持独立的字段注释语句，请通过修改字段保存完整定义。') },
  indexName: identifier => identifier,
  dropIndex: (target, identifier) => `DROP INDEX ${identifier} ON ${target}`,
  dropConstraint: (target, identifier, clause) => `ALTER TABLE ${target} DROP ${clause(identifier)}`,
  analyzeTable: target => `ANALYZE TABLE ${target}`,
  bindValue: (_column, value, placeholder) => ({ value, expression: placeholder }),
  filterBind: (_column, value, placeholder) => ({ value, expression: placeholder }),
})

async function openPromise(credentials, options = {}) {
  const mysql = (await import('mysql2/promise')).default
  return trackMysqlConnection(await mysql.createConnection(mysqlConnectionConfig(credentials, options)))
}

async function openCallback(credentials, options = {}) {
  const mysql = (await import('mysql2')).default
  const db=trackMysqlConnection(mysql.createConnection(mysqlConnectionConfig(credentials,options)))
  try{await new Promise((resolve,reject)=>db.connect(error=>error?reject(error):resolve()))}catch(error){db.destroy();throw error}
  return db
}

export const mysqlDialect = Object.freeze({
  id: 'mysql',
  sql,
  watchConnection,
  explainMessage: 'EXPLAIN 执行计划 · 只读会话 · 未发送 AI',
  openCatalog(credentials, options = {}) {
    return openPromise(credentials, {
      database: credentials.database || undefined,
      connectTimeout: options.connectTimeout ?? DRIVER_TIMEOUTS.connect,
      supportBigNumbers: true,
      bigNumberStrings: true,
      dateStrings: true,
      decimalNumbers: false,
      ...options,
    })
  },
  openMaintenance(credentials, options = {}) {
    return openPromise(credentials, {
      connectTimeout: DRIVER_TIMEOUTS.maintenanceConnect,
      supportBigNumbers: true,
      bigNumberStrings: true,
      dateStrings: true,
      ...options,
    })
  },
  async openQuery(credentials, options = {}) {
    const db = await openCallback(credentials, {
      database: options.schema || credentials.database || undefined,
      multipleStatements: options.manual === true,
      connectTimeout: DRIVER_TIMEOUTS.queryConnect,
      supportBigNumbers: true,
      bigNumberStrings: true,
      decimalNumbers: false,
      dateStrings: true,
      rowsAsArray: options.rowsAsArray !== false,
    })
    if (options.manual) return db
    try {
      // 服务端上限必须严格小于驱动侧 25s，让慢查询以 ER_QUERY_TIMEOUT 明确收尾，而不是先抛驱动的 Query inactivity timeout。
      try { await db.promise().query({ sql: 'SET SESSION MAX_EXECUTION_TIME=' + DRIVER_TIMEOUTS.queryServer, timeout: DRIVER_TIMEOUTS.connectProbe }) } catch (error) { if (error?.fatal || /TIMEOUT|PROTOCOL|ECONN/.test(error?.code || '')) throw error /* compatible servers may not support it */ }
      return db
    } catch (error) { db.destroy(); throw error }
  },
  async probe(connection, credentials) {
    // TiDB 建连探测也可能撞上 PD 抖动；重试一次，避免把可用的库判成连不上。
    const [[row]] = await retryPdTimeout(() => connection.query({ sql: 'SELECT VERSION() AS version, DATABASE() AS db', timeout: DRIVER_TIMEOUTS.connectProbe }))
    return {
      version: String(row.version || '').slice(0, 120),
      database: String(row.db || '').slice(0, 128),
      identity: JSON.stringify(['plugin', credentials.username]),
    }
  },
  async ping(connection) {
    const promise = typeof connection.promise === 'function' ? connection.promise() : connection
    await promise.query({ sql: 'SELECT 1', timeout: DRIVER_TIMEOUTS.connectProbe })
  },
  /** 人工 SQL 的连接是回调式 mysql2 连接：commit() 返回 Query 而非 Promise，公共收尾必须走 promise 包装。 */
  commit(connection) {
    return (typeof connection.promise === 'function' ? connection.promise() : connection).commit()
  },
  async prepareReadonly(connection, schema) {
    const promise = connection.promise()
    if(selectedSchemas.get(connection)!==schema){await promise.query('USE '+mysqlQuote(schema));selectedSchemas.set(connection,schema)}
    await promise.query('SET TRANSACTION READ ONLY')
    await promise.beginTransaction()
  },
  async prepareManual(connection, schema) {
    if (schema) await connection.promise().query('USE ' + mysqlQuote(schema))
  },
  async executeManual(connection, statement, params, context = {}) {
    // 单条只读语句走流式：整包缓冲会把 select * 大表的结果复制两遍，直接打爆 worker 堆（ERR_WORKER_OUT_OF_MEMORY）。
    if (isSingleManualRead(statement)) {
      try {
        const fetched = await this.runSelect(connection, statement, params, Infinity, appendManualRow, { ...context, wireLimit: MANUAL_READ_MAX_BYTES + 1024 * 1024 })
        return {
          columns: fetched.columns, binaryColumns: fetched.binaryColumns, rows: fetched.rows, truncated: fetched.truncated,
          sqlSource: fetched.sqlSource, ...(fetched.affectedRows === undefined ? {} : { affectedRows: fetched.affectedRows }),
          ...(fetched.truncated ? { warning: MANUAL_TRUNCATED_MESSAGE } : {}),
        }
      } catch (error) {
        throw manualDriverError(error)
      }
    }
    try {
      const [raw, metadata] = await connection.promise().query({ sql: statement, rowsAsArray: true }, params)
      const normalize = (rows, fields) => Array.isArray(fields)
        ? { columns: fields.map(field => field.name), sqlSource: columnOrigins(fields), binaryColumns: fields.flatMap((field, index) => mysqlBinaryField(field) ? [index] : []),
            rows: rows.map(row => row.map((value, index) => formatMysqlValue(value, fields[index]))), truncated: false }
        : { columns: [], binaryColumns: [], rows: [], affectedRows: Number(rows?.affectedRows ?? 0), truncated: false }
      if (Array.isArray(metadata) && (metadata.some(Array.isArray) || metadata.some(field => field == null))) {
        const batch = raw.map((rows, index) => ({ ...normalize(rows, metadata[index]), elapsedMs: 0 }))
        return { ...batch.at(-1), batch }
      }
      return normalize(raw, metadata)
    } catch (error) {
      throw manualDriverError(error, hasMultipleStatements(statement))
    }
  },
  cancelManual(connection) {
    // mysql2.destroy() marks a graceful close and skips rejecting the active command.
    connection?.stream.destroy(Object.assign(new Error('执行已取消。'), { code: 'QUERY_CANCELLED' }))
  },
  async reset(connection) {
    await connection.promise().rollback()
  },
  async runSelect(connection, statement, params, limit, appendRow, context = {}) {
    return new Promise((resolve, reject) => {
      let columns = [], fields = [], binaryColumns = [], rows = [], bytes = 0, truncated = false, done = false, okResult
      const finish = error => {
        if (done) return
        done = true
        try { connection.stream.off('data', wire) } catch { /* ignore */ }
        signal?.removeEventListener('abort', onAbort)
        error ? reject(error) : resolve({ columns, binaryColumns, rows, truncated, sqlSource: columnOrigins(fields),
          ...(okResult && !columns.length ? { affectedRows: Number(okResult.affectedRows ?? 0) } : {}) })
      }
      // 取消必须能落地：驱动销毁套接字后 mysql2 的流式查询不保证回 'error'，这里显式收口。
      const signal = context.signal
      const onAbort = () => finish(Object.assign(new Error('执行已取消。'), { cancelled: true }))
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) { onAbort(); return }
      // 人工读取按字节预算截断，传输上限必须高于该预算，否则会先报错而不是给出可读的截断结果。
      const wireLimit = Number(context.wireLimit) > 0 ? Number(context.wireLimit) : 2 * 1024 * 1024
      let wireBytes = 0
      const wire = chunk => {
        wireBytes += chunk.length
        if (wireBytes > wireLimit) finish(Object.assign(new Error('响应超过传输上限，请选择更少字段或缩小查询范围。'), { sessionUncertain: true }))
      }
      connection.stream.prependListener('data', wire)
      const query = connection.query({ sql: statement, timeout: DRIVER_TIMEOUTS.query, rowsAsArray: true }, params)
      query.on('fields', metadata => {
        fields = metadata
        columns = fields.map(field => field.name)
        binaryColumns = fields.flatMap((field, index) => mysqlBinaryField(field) ? [index] : [])
        if (columns.length > 500 || Buffer.byteLength(JSON.stringify(columns)) > 8192) finish(Object.assign(new Error('结果字段过多或过长。'), { sessionUncertain: true }))
      })
      query.on('result', row => {
        if (done) return
        // 非结果集回执（OkPacket，如 CTE 里的写入）：只记录影响行数，不当成数据行映射。
        if (!Array.isArray(row)) { okResult = row; return }
        const next = appendRow(rows, bytes, limit, row.map((value, index) => formatMysqlValue(value, fields[index])))
        rows = next.rows
        bytes = next.bytes
        if (next.truncated) { truncated = true; finish() }
      })
      query.on('error', error => {
        finish(nativeDriverError(error))
      })
      query.on('end', () => finish())
    })
  },
  async executeExplain(connection, statement) {
    try {
      const [rows, fields] = await connection.promise().query({ sql: statement, timeout: DRIVER_TIMEOUTS.query, rowsAsArray: true })
      const result = { columns: fields.map(field => field.name), binaryColumns: fields.flatMap((field, index) => mysqlBinaryField(field) ? [index] : []), rows: rows.map(row => row.map((value, index) => formatMysqlValue(value, fields[index]))) }
      if (Buffer.byteLength(JSON.stringify(result)) > 1024 * 1024) throw Object.assign(new Error('结果超过 1 MiB，请缩小查询范围。'), { sessionUncertain: true })
      return result
    } catch (error) {
      throw Object.assign(nativeDriverError(error), error?.sessionUncertain ? { sessionUncertain: true } : {})
    }
  },
  async executeShow(connection, statement) {
    return this.executeExplain(connection, statement)
  },
  async prepareWrite(connection, schema) {
    if(selectedSchemas.get(connection)!==schema){await connection.promise().query({sql:'USE '+mysqlQuote(schema),timeout:DRIVER_TIMEOUTS.write});selectedSchemas.set(connection,schema)}
    await connection.promise().query({ sql: 'SET SESSION innodb_lock_wait_timeout=10, SESSION lock_wait_timeout=10', timeout: DRIVER_TIMEOUTS.write })
  },
  async verifyWritableTargets(connection, targets, assertWritableTargets) {
    return assertWritableTargets('mysql', targets, async (statement, binds) => (await connection.promise().execute({ sql: statement, timeout: DRIVER_TIMEOUTS.write }, binds))[0])
  },
  async executeWrite(connection, statement) {
    try {
      const [result] = await connection.promise().query({ sql: statement, timeout: DRIVER_TIMEOUTS.write })
      return Number(result?.affectedRows ?? 0)
    } catch (error) {
      throw writeDriverError(error, nativeErrorText(error, '数据库没有返回错误说明。'))
    }
  },
  cancel(connection) {
    const state = connection && connectionState.get(connection.connection || connection)
    if (state) state.closing = true
    connection?.destroy?.()
  },
  async destroy(connection) {
    if (!connection) return
    const state = connectionState.get(connection.connection || connection)
    if (state) { state.closing = true; state.listeners.clear() }
    try { connection.destroy() } catch { try { await connection.end() } catch { /* ignore */ } }
  },
})
