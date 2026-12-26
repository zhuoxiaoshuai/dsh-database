import { sqlDriverCapabilities } from '../../../shared/data-sources/sql-capabilities.ts'
import { splitStatements as splitCommonStatements } from '../../../shared/sql-lex.ts'
import { DRIVER_TIMEOUTS } from '../../request-timeouts.mjs'
import { formatFetchedValue } from '../../cell-value.mjs'
import { appendManualRow, MANUAL_READ_MAX_BYTES, MANUAL_TRUNCATED_MESSAGE } from '../result-budget.mjs'
import { sqlserverConfig, validateTarget } from './connection.mjs'
import { sqlserverQuote, splitGoBatches, stripGoBatches } from './sql-shared.mjs'

export { MANUAL_TRUNCATED_MESSAGE }

const activeRequests = new WeakMap()
const BINARY_TYPE = /^(?:binary|varbinary|image|rowversion|timestamp)\b/i
const COMPLEX_TYPE = /^(?:xml|geography|geometry|hierarchyid|sql_variant)\b/i

function driverError(error) {
  const next = new Error(String(error?.message || error || '数据库没有返回错误说明。'))
  for (const key of ['code', 'number', 'state', 'class', 'lineNumber', 'serverName', 'procName', 'fatal']) {
    if (error?.[key] != null) next[key] = error[key]
  }
  return next
}

/** 服务器明确拒绝（带 SQL 错误号）是可证明未执行；网络/取消无法证明。 */
function writeError(error) {
  const number = Number(error?.number || 0)
  const rejected = number > 0 || ['EREQUEST', 'EVALIDREQUEST'].includes(String(error?.code || '')) && !error?.fatal
  return Object.assign(new Error(String(error?.message || '数据库没有返回错误说明。')), {
    code: error?.code,
    number: error?.number,
    category: rejected ? 'database-rejection' : 'transport-or-interruption',
    phase: 'execute',
    effect: rejected ? 'none' : 'unknown',
  })
}

function trackRequest(pool, request) {
  let set = activeRequests.get(pool)
  if (!set) {
    set = new Set()
    activeRequests.set(pool, set)
  }
  set.add(request)
  const done = () => set.delete(request)
  request.once('done', done)
  request.once('error', done)
  return request
}

function requestOf(pool, params = [], timeout = DRIVER_TIMEOUTS.query) {
  const request = trackRequest(pool, pool.request())
  ;(params || []).forEach((value, index) => request.input(`p${index + 1}`, value))
  request.timeout = timeout
  return request
}

function columnType(column) {
  const type = column?.type
  try {
    if (typeof type?.declaration === 'function') {
      return String(type.declaration({ precision: column.precision, scale: column.scale, length: column.length }))
    }
    if (type?.declaration) return String(type.declaration)
  } catch { /* 未知类型按名称展示 */ }
  return String(type?.name || type || '')
}

function formatDate(value, type) {
  const text = value.toISOString()
  if (/^date\b/i.test(type)) return text.slice(0, 10)
  if (/^time\b/i.test(type)) return text.slice(11, 23)
  if (/^datetimeoffset\b/i.test(type)) return `${text.slice(0, 10)} ${text.slice(11, 23)} +00:00`
  return `${text.slice(0, 10)} ${text.slice(11, 23)}`.replace(/\.000$/, '')
}

function formatValue(value, type = '') {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return formatDate(value, type)
  if (typeof value === 'boolean') return value ? '1' : '0'
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Uint8Array) return formatFetchedValue(value)
  return formatFetchedValue(value)
}

function rowValues(row, columns) {
  return row.map((value, index) => formatValue(value, columnType(columns[index])))
}

function binaryIndexes(columns) {
  return columns.flatMap((column, index) => BINARY_TYPE.test(columnType(column)) ? [index] : [])
}

function cancelledError() {
  return Object.assign(new Error('执行已取消。'), { cancelled: true, code: 'REQUEST_CANCELLED' })
}

function isSingleRead(statement) {
  const text = stripGoBatches(String(statement || ''))
  if (text.trim().replace(/;\s*$/, '').includes(';')) return false
  return /^\s*(?:select|with)\b/i.test(text)
}

export const sql = Object.freeze({
  id: 'sqlserver',
  ...sqlDriverCapabilities('sqlserver'),
  quote: sqlserverQuote,
  bindPlaceholder: position => '@p' + position,
  limitClause: (limit, offset = 0) => `OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`,
  // T-SQL 的 OFFSET/FETCH 要求同一层查询带 ORDER BY，公共分页拼装据此在无排序时补占位。
  pageClauseNeedsOrder: true,
  equality: (left, placeholder) => `${left} = ${placeholder}`,
  columnTypePattern: /^(?:BIGINT|INT|SMALLINT|TINYINT|BIT|DECIMAL(?:\(\d{1,2}(?:,\d{1,2})?\))?|NUMERIC(?:\(\d{1,2}(?:,\d{1,2})?\))?|MONEY|SMALLMONEY|FLOAT(?:\(\d{1,2}\))?|REAL|DATE|TIME(?:\(\d\))?|DATETIME|DATETIME2(?:\(\d\))?|DATETIMEOFFSET(?:\(\d\))?|SMALLDATETIME|CHAR(?:\(\d{1,4}\))?|VARCHAR(?:\(\d{1,4}\)|\(MAX\))?|NCHAR(?:\(\d{1,4}\))?|NVARCHAR(?:\(\d{1,4}\)|\(MAX\))?|TEXT|NTEXT|BINARY(?:\(\d{1,4}\))?|VARBINARY(?:\(\d{1,4}\)|\(MAX\))?|IMAGE|UNIQUEIDENTIFIER|XML|SQL_VARIANT|ROWVERSION|TIMESTAMP)$/i,
  identityClause: ' IDENTITY(1,1)',
  writableObjectStatement: (schema, name) => ({
    sql: `SELECT o.type AS type FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id
WHERE s.name = @p1 AND o.name = @p2 AND o.is_ms_shipped = 0`,
    params: [schema, name],
  }),
  maxIdentifierBytes: 128,
  escapeLiteral: value => value,
  createTableSuffix: '',
  renameTable: (target, nextIdentifier) => `EXEC sp_rename N'${target}', N'${bareIdentifier(nextIdentifier)}'`,
  commentTable: (target, literal, schema, table) => extendedProperty('TABLE', target, literal, schema, table),
  commentColumn: (target, identifier, literal, schema, table) => extendedProperty('COLUMN', target, literal, schema, table, bareIdentifier(identifier)),
  columnDefinition: definition => definition,
  alterColumn: (target, columnDefinition, column) => {
    if (column && (column.identity || column.default !== undefined || column.comment !== undefined)) {
      throw new Error('SQL Server 改列不支持同时修改默认值、注释或 IDENTITY。')
    }
    return `ALTER TABLE ${target} ALTER COLUMN ${columnDefinition}`
  },
  renameColumn: (_target, identifier, _next, schema, table, bare) => `EXEC sp_rename N'${schema}.${table}.${bareIdentifier(identifier)}', N'${bare}', N'COLUMN'`,
  indexName: identifier => identifier,
  dropIndex: (target, identifier) => `DROP INDEX ${identifier} ON ${target}`,
  dropConstraint: (target, identifier) => `ALTER TABLE ${target} DROP CONSTRAINT ${identifier}`,
  analyzeTable: target => `UPDATE STATISTICS ${target}`,
  bindValue: (_column, value, placeholder) => ({ value, expression: placeholder }),
  filterBind: (_column, value, placeholder) => ({ value, expression: placeholder }),
  columnCapabilities(column) {
    const type = String(column?.type || '')
    if (BINARY_TYPE.test(type)) return { writable: false, comparable: false, sortable: false, binary: true, reason: '二进制字段只支持查看。' }
    if (COMPLEX_TYPE.test(type)) return { writable: false, comparable: false, sortable: false, reason: '该字段类型暂不支持文本写入与比较。' }
    return { writable: true, comparable: true, sortable: true }
  },
})

function bareIdentifier(value) {
  const text = String(value ?? '')
  if (text.startsWith('[') && text.endsWith(']')) return text.slice(1, -1).replaceAll(']]', ']')
  return text
}

function sqlString(value) {
  return `N'${String(value ?? '').replaceAll("'", "''")}'`
}

/** 扩展属性：先查是否存在，存在则更新，不存在则新增。 */
function extendedProperty(level, target, literal, schema, table, column = '') {
  const columnLevel = level === 'COLUMN'
    ? ', @level2type=N\'COLUMN\', @level2name=' + sqlString(column)
    : ''
  const exists = level === 'COLUMN'
    ? `IF EXISTS (SELECT 1 FROM sys.extended_properties WHERE class = 1 AND major_id = OBJECT_ID(${sqlString(target)}) AND minor_id = COLUMNPROPERTY(OBJECT_ID(${sqlString(target)}), ${sqlString(column)}, 'ColumnId') AND name = N'MS_Description')`
    : `IF EXISTS (SELECT 1 FROM sys.extended_properties WHERE class = 1 AND major_id = OBJECT_ID(${sqlString(target)}) AND minor_id = 0 AND name = N'MS_Description')`
  const args = `@name=N'MS_Description', @value=${literal}, @level0type=N'SCHEMA', @level0name=${sqlString(schema)}, @level1type=N'TABLE', @level1name=${sqlString(table)}${columnLevel}`
  return `${exists} EXEC sp_updateextendedproperty ${args}; ELSE EXEC sp_addextendedproperty ${args}`
}

async function openPool(credentials, options = {}) {
  const sqlModule = (await import('mssql')).default
  const pool = new sqlModule.ConnectionPool(sqlserverConfig(credentials, options))
  pool.on('error', () => { /* 连接级错误由 watchConnection/恢复流程处理 */ })
  await pool.connect()
  return pool
}

export const sqlserverDialect = Object.freeze({
  id: 'sqlserver',
  sql,
  splitManualScript(text) {
    const source = String(text ?? '')
    if (!source.trim()) return { statements: [], fallback: false }
    const batches = splitGoBatches(source)
    const parts = batches.flatMap(part => splitCommonStatements(part, 'sqlserver'))
    return { statements: [source], fallback: batches.length > 1 || parts.length > 1 }
  },
  explainMessage: 'SET SHOWPLAN_XML · 只读查询 · 未发送 AI',
  openCatalog(credentials, options = {}) {
    return openPool(credentials, { connectTimeout: options.connectTimeout ?? DRIVER_TIMEOUTS.connect, requestTimeout: DRIVER_TIMEOUTS.metadata })
  },
  openQuery(credentials, options = {}) {
    return openPool(credentials, { connectTimeout: options.connectTimeout ?? DRIVER_TIMEOUTS.queryConnect, requestTimeout: options.manual ? 0 : DRIVER_TIMEOUTS.query })
  },
  openMaintenance(credentials, options = {}) {
    return openPool(credentials, { connectTimeout: options.connectTimeout ?? DRIVER_TIMEOUTS.maintenanceConnect, requestTimeout: DRIVER_TIMEOUTS.maintenanceCall })
  },
  validateTarget,
  async probe(pool) {
    const result = await pool.request().query("SELECT @@VERSION AS version, DB_NAME() AS database_name, SUSER_SNAME() AS login_name, SCHEMA_NAME() AS schema_name")
    const row = result.recordset?.[0] || {}
    return {
      version: String(row.version || '').slice(0, 120),
      database: String(row.database_name || '').slice(0, 128),
      identity: JSON.stringify(['plugin', String(row.login_name || '')]),
    }
  },
  async ping(pool) {
    await pool.request().query('SELECT 1 AS ok')
  },
  watchConnection(pool, listener) {
    pool.on('error', listener)
    return () => pool.off('error', listener)
  },
  async prepareReadonly() {
    // SQL Server 没有 SET TRANSACTION READ ONLY；只读由策略、只读锁与账号权限共同保证。
  },
  async prepareManual() {},
  /** 人工脚本每条语句都由连接池自动提交，没有需要收尾的事务。 */
  async commit() {},
  async prepareWrite(connection) {
    await connection.request().batch('SET XACT_ABORT ON; SET LOCK_TIMEOUT 10000')
  },
  async reset() {},
  async runSelect(pool, statement, params, limit, appendRow, context = {}) {
    return new Promise((resolve, reject) => {
      const request = requestOf(pool, params, DRIVER_TIMEOUTS.query)
      request.stream = true
      request.arrayRowMode = true
      let metadata = [], rows = [], bytes = 0, truncated = false, done = false
      const finish = error => {
        if (done) return
        done = true
        context.signal?.removeEventListener('abort', onAbort)
        error ? reject(error) : resolve({ columns: metadata.map(column => column.name), binaryColumns: binaryIndexes(metadata), rows, truncated })
      }
      const onAbort = () => {
        try { request.cancel() } catch { /* ignore */ }
        finish(cancelledError())
      }
      if (context.signal?.aborted) return onAbort()
      context.signal?.addEventListener('abort', onAbort, { once: true })
      request.on('recordset', columns => { metadata = columns || [] })
      request.on('row', row => {
        if (done) return
        const values = rowValues(row, metadata)
        const next = appendRow(rows, bytes, limit, values)
        rows = next.rows
        bytes = next.bytes
        if (next.truncated) {
          truncated = true
          try { request.cancel() } catch { /* ignore */ }
          finish()
        }
      })
      request.on('error', error => finish(driverError(error)))
      request.on('done', () => finish())
      request.query(statement)
    })
  },
  async executeManual(pool, statement, params, context = {}) {
    const batches = splitGoBatches(statement)
    const prepared = batches.length > 1 ? batches.join(';\n') : statement
    if (isSingleRead(prepared)) {
      try {
        const fetched = await this.runSelect(pool, prepared, params, Infinity, appendManualRow, context)
        return {
          columns: fetched.columns,
          binaryColumns: fetched.binaryColumns,
          rows: fetched.rows,
          truncated: fetched.truncated,
          ...(fetched.truncated ? { warning: MANUAL_TRUNCATED_MESSAGE } : {}),
        }
      } catch (error) {
        throw writeError(error)
      }
    }
    try {
      const request = requestOf(pool, params, DRIVER_TIMEOUTS.query)
      request.arrayRowMode = true
      const result = await request.batch(prepared)
      const columnsList = result.columns || []
      const recordsets = result.recordsets || []
      const batch = recordsets.map((recordset, index) => {
        const metadata = columnsList[index] || []
        return {
          columns: metadata.map(column => column.name),
          binaryColumns: binaryIndexes(metadata),
          rows: recordset.map(row => rowValues(row, metadata)),
          elapsedMs: 0,
        }
      }).filter(item => item.columns.length || item.rows.length)
      const affectedRows = (result.rowsAffected || []).reduce((sum, value) => sum + Number(value || 0), 0)
      if (batch.length > 1) return { ...batch.at(-1), batch }
      if (batch.length === 1) return { ...batch[0], ...(affectedRows ? { affectedRows } : {}) }
      return { columns: [], binaryColumns: [], rows: [], affectedRows, truncated: false }
    } catch (error) {
      throw writeError(error)
    }
  },
  cancelManual(pool) {
    this.cancel(pool)
  },
  async executeExplain(pool, statement) {
    await pool.request().batch('SET SHOWPLAN_XML ON')
    try {
      const request = requestOf(pool, [], DRIVER_TIMEOUTS.query)
      request.arrayRowMode = true
      const result = await request.query(statement)
      const metadata = result.columns?.[0] || []
      const rows = (result.recordsets?.[0] || []).map(row => rowValues(row, metadata))
      return { columns: metadata.map(column => column.name), binaryColumns: [], rows }
    } catch (error) {
      throw driverError(error)
    } finally {
      try { await pool.request().batch('SET SHOWPLAN_XML OFF') } catch { await pool.close().catch(() => {}) }
    }
  },
  async executeShow(pool, statement) {
    const request = requestOf(pool, [], DRIVER_TIMEOUTS.query)
    request.arrayRowMode = true
    const result = await request.query(statement)
    const metadata = result.columns?.[0] || []
    return {
      columns: metadata.map(column => column.name),
      binaryColumns: binaryIndexes(metadata),
      rows: (result.recordsets?.[0] || []).map(row => rowValues(row, metadata)),
    }
  },
  async executeWrite(pool, statement) {
    try {
      const result = await pool.request().batch(statement)
      return (result.rowsAffected || []).reduce((sum, value) => sum + Number(value || 0), 0)
    } catch (error) {
      throw writeError(error)
    }
  },
  cancel(pool) {
    const set = activeRequests.get(pool)
    if (!set || !set.size) {
      try { pool.close() } catch { /* ignore */ }
      return
    }
    for (const request of set) {
      try { request.cancel() } catch { /* ignore */ }
    }
  },
  async destroy(pool) {
    if (!pool) return
    activeRequests.delete(pool)
    try { await pool.close() } catch { /* ignore */ }
  },
})
