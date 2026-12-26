// PostgreSQL 驱动：pg 只在本文件内动态加载，Host 主包与 Worker 启动路径都不静态引用。
import { sqlDriverCapabilities } from '../../../shared/data-sources/sql-capabilities.ts'
import { DRIVER_TIMEOUTS } from '../../request-timeouts.mjs'
import { formatFetchedValue } from '../../cell-value.mjs'
import { writeDriverError } from '../sql-write-error.mjs'
import { nativeDriverError, nativeErrorText } from '../../connect-error.mjs'
import { appendManualRow, MANUAL_READ_MAX_BYTES, MANUAL_TRUNCATED_MESSAGE } from '../result-budget.mjs'
import { pgConnectionConfig, pgSslConfig } from './connection.mjs'
import { postgresQuote } from './sql-shared.mjs'
import { splitPostgresManualScript } from '../manual-script.mjs'

export { MANUAL_TRUNCATED_MESSAGE }

/** date/time/timetz/timestamp/timestamptz 一律按服务器原文返回，避免驱动转 Date 造成时区漂移。 */
const TEXT_OIDS = new Set([1082, 1083, 1114, 1184, 1266])
const BYTEA_OID = 17

/** 每个 pg.Client 的连接参数与 backend pid；pid 只用于服务端取消。 */
const sessionState = new WeakMap()

const cancelledError = () => Object.assign(new Error('执行已取消。'), { cancelled: true })

function textTypes(pg) {
  const base = pg.types.getTypeParser
  return {
    getTypeParser(oid, format) {
      return TEXT_OIDS.has(oid) && format === 'text' ? value => value : base(oid, format)
    },
  }
}

async function openClient(credentials, options = {}) {
  const pg = (await import('pg')).default
  const client = new pg.Client(pgConnectionConfig(credentials, {
    connectTimeout: options.connectTimeout ?? DRIVER_TIMEOUTS.connect,
    statementTimeout: options.statementTimeout,
    queryTimeout: options.queryTimeout,
    ssl: pgSslConfig(credentials, options.caPem ?? credentials.caPem ?? ''),
    types: textTypes(pg),
  }))
  await client.connect()
  const state = {
    credentials: { ...credentials },
    pid: 0,
    lost: false,
    closing: false,
    listeners: new Set(),
  }
  sessionState.set(client, state)
  client.on('error', () => {
    if (state.closing || state.lost) return
    state.lost = true
    for (const listener of state.listeners) listener()
  })
  client.on('end', () => {
    if (state.closing || state.lost) return
    state.lost = true
    for (const listener of state.listeners) listener()
  })
  if (options.skipPid !== true) {
    try {
      const result = await client.query('SELECT pg_backend_pid() AS pid')
      state.pid = Number(result.rows?.[0]?.pid || 0)
    } catch {
      // pid 只服务于取消：拿不到就退化为「取消即断开连接」，不影响正常查询。
      state.pid = 0
    }
  }
  return client
}

function watchConnection(connection, listener) {
  const state = sessionState.get(connection)
  if (!state) return () => {}
  if (state.lost) {
    queueMicrotask(() => { if (state.listeners.has(listener)) listener() })
    return () => state.listeners.delete(listener)
  }
  state.listeners.add(listener)
  return () => state.listeners.delete(listener)
}

function manualDriverError(error) {
  return writeDriverError(error, nativeErrorText(error, '数据库没有返回错误说明。'))
}

function columnCapabilities(column) {
  return /^bytea/i.test(String(column?.type || ''))
    ? { writable: false, sortable: false, reason: '二进制字段只支持查看。' }
    : { writable: true, sortable: true }
}

const literal = value => `'${String(value).replaceAll("'", "''")}'`

/**
 * 改列必须拆子命令：PostgreSQL 不接受 MySQL 的「重述整条列定义」。
 * 未显式给出的 nullable / default 保持原状，避免把「只改类型」放大成整列重写。
 */
const DEFAULT_EXPRESSION = /^(?:CURRENT_TIMESTAMP(?:\(\d+\))?|CURRENT_DATE|CURRENT_TIME(?:\(\d+\))?|LOCALTIME(?:\(\d+\))?|LOCALTIMESTAMP(?:\(\d+\))?|NOW(?:\(\d+\))?|UUID\(\))$/i

function alterColumnCommands(target, column) {
  const name = postgresQuote(column.name)
  const commands = [`ALTER COLUMN ${name} TYPE ${String(column.type).trim()}`]
  if (column.nullable === false) commands.push(`ALTER COLUMN ${name} SET NOT NULL`)
  else if (column.nullable === true) commands.push(`ALTER COLUMN ${name} DROP NOT NULL`)
  if (Object.hasOwn(column, 'default')) {
    let value = ''
    if (column.default !== null && column.default !== undefined) {
      if (column.defaultExpression === true) {
        if (typeof column.default !== 'string' || !DEFAULT_EXPRESSION.test(column.default.trim())) throw new Error('默认值表达式尚未验证。')
        value = column.default.trim()
      } else value = literal(column.default)
    }
    commands.push(column.default === null || column.default === undefined
      ? `ALTER COLUMN ${name} DROP DEFAULT`
      : `ALTER COLUMN ${name} SET DEFAULT ${value}`)
  }
  return `ALTER TABLE ${target} ${commands.join(', ')}`
}

export const sql = Object.freeze({
  id: 'postgresql',
  ...sqlDriverCapabilities('postgresql'),
  quote: postgresQuote,
  bindPlaceholder: position => '$' + position,
  limitClause: (limit, offset = 0) => `LIMIT ${limit} OFFSET ${offset}`,
  equality: (left, placeholder) => `${left} = ${placeholder}`,
  bindValue: (_column, value, placeholder) => ({ value, expression: placeholder }),
  filterBind: (_column, value, placeholder) => ({ value, expression: placeholder }),
  // 类型在 ddl-plan 里已转大写，正则用 i 以同时接受大小写与带精度的写法。
  columnTypePattern: /^(?:SMALLINT|INTEGER|INT|BIGINT|SMALLSERIAL|SERIAL|BIGSERIAL|DECIMAL\(\d{1,3}(?:,\d{1,3})?\)|NUMERIC\(\d{1,3}(?:,\d{1,3})?\)|REAL|DOUBLE PRECISION|BOOLEAN|BOOL|TEXT|VARCHAR\(\d{1,5}\)|CHARACTER VARYING\(\d{1,5}\)|CHAR\(\d{1,5}\)|CHARACTER\(\d{1,5}\)|DATE|TIME(?:\(\d\))?(?: WITHOUT TIME ZONE)?|TIMETZ|TIME(?:\(\d\))? WITH TIME ZONE|TIMESTAMP(?:\(\d\))?(?: WITHOUT TIME ZONE)?|TIMESTAMPTZ|TIMESTAMP(?:\(\d\))? WITH TIME ZONE|INTERVAL|UUID|JSON|JSONB|BYTEA|INET|CIDR|MACADDR)$/i,
  identityClause: ' GENERATED BY DEFAULT AS IDENTITY',
  columnCapabilities,
  writableObjectStatement: (schema, name) => ({
    sql: "SELECT CASE c.relkind WHEN 'r' THEN 'BASE TABLE' WHEN 'p' THEN 'BASE TABLE' WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'VIEW' WHEN 'f' THEN 'FOREIGN TABLE' END AS type FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2",
    params: [schema, name],
  }),
  maxIdentifierBytes: 63,
  // standard_conforming_strings 默认 on：反斜杠不是转义符，只需处理单引号。
  escapeLiteral: value => value,
  createTableSuffix: '',
  renameTable: (target, identifier) => `ALTER TABLE ${target} RENAME TO ${identifier}`,
  commentTable: (target, value) => `COMMENT ON TABLE ${target} IS ${value}`,
  columnDefinition: definition => 'COLUMN ' + definition,
  alterColumn: (target, _columnDefinition, column) => {
    if (!column || typeof column.name !== 'string' || typeof column.type !== 'string') throw new Error('改列需要目标字段定义。')
    return alterColumnCommands(target, column)
  },
  renameColumn: (target, identifier, next) => `ALTER TABLE ${target} RENAME COLUMN ${identifier} TO ${next}`,
  commentColumn: (target, identifier, value) => `COMMENT ON COLUMN ${target}.${identifier} IS ${value}`,
  indexName: identifier => identifier,
  dropIndex: (_target, _identifier, qualified) => `DROP INDEX ${qualified}`,
  dropConstraint: (target, identifier) => `ALTER TABLE ${target} DROP CONSTRAINT ${identifier}`,
  analyzeTable: target => `ANALYZE ${target}`,
})

async function setSchema(connection, schema) {
  if (typeof schema !== 'string' || !schema) return
  await connection.query(`SET search_path TO ${postgresQuote(schema)}`)
}

function mapRows(result) {
  const fields = result.fields || []
  return {
    columns: fields.map(field => field.name),
    binaryColumns: fields.flatMap((field, index) => Number(field.dataTypeID) === BYTEA_OID ? [index] : []),
    rows: (result.rows || []).map(row => (Array.isArray(row) ? row : fields.map(field => row[field.name])).map(value => formatFetchedValue(value))),
  }
}

export const postgresqlDialect = Object.freeze({
  id: 'postgresql',
  sql,
  splitManualScript: splitPostgresManualScript,
  watchConnection,
  explainMessage: 'EXPLAIN 执行计划 · 只读会话 · 未发送 AI',
  openCatalog(credentials, options = {}) {
    // 目录连接在紧随其后的 probe 查询里顺带取 pg_backend_pid，省掉建连后的第一条往返。
    return openClient(credentials, { ...options, skipPid: true, statementTimeout: DRIVER_TIMEOUTS.metadata })
  },
  openMaintenance(credentials, options = {}) {
    return openClient(credentials, { ...options, connectTimeout: DRIVER_TIMEOUTS.maintenanceConnect })
  },
  async openQuery(credentials, options = {}) {
    const client = await openClient(credentials, {
      ...options,
      connectTimeout: DRIVER_TIMEOUTS.queryConnect,
      // 人工自由查询不设服务端语句预算：长查询由用户取消，而不是被 20 秒截断。
      statementTimeout: options.manual === true ? undefined : DRIVER_TIMEOUTS.queryServer,
      queryTimeout: options.manual === true ? undefined : DRIVER_TIMEOUTS.query,
    })
    try {
      await setSchema(client, options.schema)
      return client
    } catch (error) {
      await client.end().catch(() => {})
      throw error
    }
  },
  async probe(connection, credentials) {
    const result = await connection.query('SELECT version() AS version, current_database() AS db, current_user AS principal, pg_backend_pid() AS pid')
    const row = result.rows?.[0] || {}
    const state = sessionState.get(connection)
    if (state && !state.pid) state.pid = Number(row.pid || 0)
    return {
      version: String(row.version || '').slice(0, 160),
      database: String(row.db || '').slice(0, 128),
      identity: JSON.stringify(['user', String(row.principal || credentials?.username || '')]),
    }
  },
  async ping(connection) {
    await connection.query('SELECT 1')
  },
  async isHealthy(connection) {
    try { await connection.query('SELECT 1'); return true } catch { return false }
  },
  async prepareReadonly(connection, schema) {
    await setSchema(connection, schema)
    await connection.query('BEGIN TRANSACTION READ ONLY')
  },
  async prepareManual(connection, schema) {
    await setSchema(connection, schema)
  },
  /** 收尾提交：pg 的 Client 只有 query()，事务命令必须走 COMMIT（无事务时 PostgreSQL 只回 warning）。 */
  commit(connection) {
    return connection.query('COMMIT')
  },
  async executeManual(connection, statement, params, context = {}) {
    if (context.signal?.aborted) throw cancelledError()
    try {
      const results = await connection.query(params?.length
        ? { text: statement, values: params, rowMode: 'array' }
        : { text: statement, rowMode: 'array' })
      const list = Array.isArray(results) ? results : [results]
      const normalize = result => {
        const mapped = mapRows(result)
        if (!mapped.columns.length) {
          return { columns: [], binaryColumns: [], rows: [], truncated: false, affectedRows: Number(result.rowCount || 0) }
        }
        let rows = [], bytes = 0, truncated = false
        for (const row of mapped.rows) {
          const next = appendManualRow(rows, bytes, MANUAL_READ_MAX_BYTES, row)
          rows = next.rows
          bytes = next.bytes
          if (next.truncated) { truncated = true; break }
        }
        return {
          columns: mapped.columns, binaryColumns: mapped.binaryColumns, rows, truncated,
          ...(truncated ? { warning: MANUAL_TRUNCATED_MESSAGE } : {}),
        }
      }
      if (list.length > 1) {
        const batch = list.map(result => ({ ...normalize(result), elapsedMs: 0 }))
        return { ...batch.at(-1), batch }
      }
      return normalize(list[0] || { fields: [], rows: [] })
    } catch (error) {
      throw manualDriverError(error)
    }
  },
  async cancelManual(connection) {
    await postgresqlDialect.cancel(connection)
  },
  async reset(connection) {
    await connection.query('ROLLBACK').catch(() => {})
  },
  async runSelect(connection, statement, params, limit, appendRow, context = {}) {
    if (context.signal?.aborted) throw cancelledError()
    const result = await connection.query(params?.length
      ? { text: statement, values: params, rowMode: 'array' }
      : { text: statement, rowMode: 'array' })
    const mapped = mapRows(result)
    let rows = [], bytes = 0, truncated = false
    for (const row of mapped.rows) {
      if (context.signal?.aborted) throw cancelledError()
      const next = appendRow(rows, bytes, limit, row)
      rows = next.rows
      bytes = next.bytes
      if (next.truncated) { truncated = true; break }
    }
    return { columns: mapped.columns, binaryColumns: mapped.binaryColumns, rows, truncated }
  },
  async executeExplain(connection, statement) {
    try {
      const result = await connection.query({ text: statement, rowMode: 'array' })
      const mapped = mapRows(result)
      const payload = { columns: mapped.columns, binaryColumns: mapped.binaryColumns, rows: mapped.rows }
      if (Buffer.byteLength(JSON.stringify(payload)) > 1024 * 1024) {
        throw Object.assign(new Error('结果超过 1 MiB，请缩小查询范围。'), { sessionUncertain: true })
      }
      return payload
    } catch (error) {
      throw Object.assign(nativeDriverError(error), error?.sessionUncertain ? { sessionUncertain: true } : {})
    }
  },
  async prepareWrite(connection, schema) {
    await setSchema(connection, schema)
    // 等锁超时只影响这条会话的锁等待，不改变事务语义。
    await connection.query("SET lock_timeout = '10s'")
  },
  async verifyWritableTargets(connection, targets, assertWritableTargets) {
    return assertWritableTargets('postgresql', targets, async (statement, binds) => {
      const result = await connection.query({ text: statement, values: binds })
      return result.rows?.[0]
    })
  },
  async executeWrite(connection, statement) {
    try {
      const result = await connection.query(statement)
      return Number(result.rowCount || 0)
    } catch (error) {
      throw writeDriverError(error, nativeErrorText(error, '数据库没有返回错误说明。'))
    }
  },
  /**
   * 取消：PostgreSQL 没有查询级取消 API，必须从另一条连接发 pg_cancel_backend。
   * 取消通道不可用时断开当前连接，宁可让会话退役，也不把语句留在后台继续执行。
   */
  async cancel(connection) {
    const state = connection && sessionState.get(connection)
    if (!state) {
      try { await connection?.end?.() } catch { /* 已关闭 */ }
      return
    }
    state.closing = true
    const { pid, credentials } = state
    if (pid) {
      try {
        const pg = (await import('pg')).default
        const cancelClient = new pg.Client(pgConnectionConfig(credentials, {
          connectTimeout: DRIVER_TIMEOUTS.connectProbe,
          ssl: pgSslConfig(credentials, credentials.caPem || ''),
        }))
        await cancelClient.connect()
        try { await cancelClient.query('SELECT pg_cancel_backend($1)', [pid]) } finally { await cancelClient.end() }
        return
      } catch {
        // 落到断开连接：取消通道失败不能当成取消成功。
      }
    }
    try { await connection.end() } catch { /* 已关闭 */ }
  },
  async destroy(connection) {
    if (!connection) return
    const state = sessionState.get(connection)
    if (state) {
      state.closing = true
      state.listeners.clear()
      state.credentials.password = ''
      state.credentials.caPem = ''
    }
    try { await connection.end() } catch { /* 已关闭 */ }
  },
})
