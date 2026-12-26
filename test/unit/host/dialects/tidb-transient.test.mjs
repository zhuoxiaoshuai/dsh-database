import test from 'node:test'
import assert from 'node:assert/strict'
import { read as readCatalog, tableStats } from '../../../../src/host/data-sources/mysql/catalog.mjs'
import { inspect } from '../../../../src/host/data-sources/mysql/maintenance.mjs'
import { mysqlDialect } from '../../../../src/host/data-sources/mysql/driver.mjs'
import { statement } from '../../../../src/host/data-sources/mysql/catalog-statement.mjs'
import { nativeDriverError } from '../../../../src/host/connect-error.mjs'
import { DRIVER_TIMEOUTS } from '../../../../src/host/request-timeouts.mjs'
import { MaintenanceError } from '../../../../src/host/data-sources/maintenance-error.mjs'
import { describeMaintenanceFailure } from '../../../../src/host/maintenance.mjs'
import { canFallbackToShow, isConnectionLostError, isPermissionError } from '../../../../src/host/data-sources/mysql/transient.mjs'
import { oracleDialect } from '../../../../src/host/data-sources/oracle/driver.mjs'

// ---- tidb-transient.test.mjs ----
{
// TiDB 4.0 在 PD 短暂不可用时返回的错误包：语句本身没有执行，重试一次即可成功。
const pdTimeout = () => Object.assign(new Error('[tikv:9001]PD server timeout'), { code: 'ER_UNKNOWN_ERROR', errno: 9001 })
const dictionaryFailure = () => Object.assign(new Error("Table 'information_schema.TABLES' doesn't exist"), { code: 'ER_NO_SUCH_TABLE' })
const permissionFailure = () => Object.assign(new Error("SELECT command denied to user 'bench'@'%' for table 'TABLES'"), { code: 'ER_TABLEACCESS_DENIED_ERROR', errno: 1142 })
const statementTimeout = () => Object.assign(new Error('Query inactivity timeout'), { code: 'PROTOCOL_SEQUENCE_TIMEOUT' })
const textOf = statement => (typeof statement === 'string' ? statement : String(statement?.sql || ''))

/** 前 failFirst 次调用抛 PD 超时，之后按 handler 返回结果。 */
function fakeDb(handler, failFirst = 1) {
  let remaining = failFirst
  const calls = []
  const run = async (statement, params) => {
    calls.push(textOf(statement))
    if (remaining > 0) { remaining -= 1; throw pdTimeout() }
    return handler(textOf(statement), params)
  }
  return {
    calls,
    execute(statement, params) { return run(statement, params) },
    query(statement, params) { return run(statement, params) },
  }
}

/** 不自动失败，按语句内容逐条决定返回或抛错。 */
function scriptDb(handler) {
  const calls = []
  const run = async (statement, params) => {
    calls.push(textOf(statement))
    return handler(textOf(statement), params)
  }
  return { calls, execute(statement, params) { return run(statement, params) }, query(statement, params) { return run(statement, params) } }
}

const statusFields = [
  { name: 'Name' }, { name: 'Engine' }, { name: 'Rows' }, { name: 'Comment' }, { name: 'Collation' },
  { name: 'Auto_increment' }, { name: 'Data_length' }, { name: 'Index_length' }, { name: 'Create_time' }, { name: 'Update_time' },
]
const statusRow = { Name: 't_order', Engine: 'InnoDB', Rows: 2, Comment: '订单', Collation: 'utf8mb4_0900_ai_ci', Auto_increment: 3, Data_length: 1024, Index_length: 128, Create_time: '2026-01-01 00:00:00', Update_time: '2026-01-02 00:00:00' }
const showTablesRows = [[{ Tables_in_app: 't_order', Table_type: 'BASE TABLE' }], []]
const columnRows = [[{ Field: 'id', Type: 'int(11)', Null: 'NO', Default: null, Comment: '', Extra: '', Key: 'PRI', Collation: null }], []]
const indexRows = [[{ Key_name: 'PRIMARY', Column_name: 'id', Non_unique: 0, Seq_in_index: 1, Index_type: 'BTREE' }], []]

/** 探测与列表都走 SHOW 的“健康”连接。 */
function showDb(overrides = {}) {
  return scriptDb(sql => {
    if (overrides.handler) {
      const result = overrides.handler(sql)
      if (result !== undefined) return result
    }
    if (/^SHOW FULL TABLES/i.test(sql)) return showTablesRows
    if (/^SHOW TABLE STATUS/i.test(sql)) return [[statusRow], statusFields]
    if (/^SHOW FULL COLUMNS/i.test(sql)) return columnRows
    if (/^SHOW INDEX/i.test(sql)) return indexRows
    throw new Error(`unexpected SQL: ${sql}`)
  })
}

test('should survive one TiDB PD timeout when reading table columns', async () => {
  const db = fakeDb(() => columnRows, 1)
  const result = await readCatalog(db, { kind: 'columns', schema: 'app', table: 't_order' })
  assert.equal(result.columns.length, 1)
  assert.equal(result.columns[0].name, 'id')
  assert.equal(db.calls.length, 2, 'PD 超时后应重试一次')
})

test('should survive one TiDB PD timeout when inspecting a table for maintenance', async () => {
  const db = fakeDb(sql => {
    if (/information_schema\.TABLES/i.test(sql)) return [[{ ENGINE: 'InnoDB', TABLE_TYPE: 'BASE TABLE' }]]
    if (/SHOW FULL COLUMNS/i.test(sql)) return columnRows
    if (/SHOW INDEX/i.test(sql)) return indexRows
    throw new Error(`unexpected SQL: ${sql}`)
  }, 1)
  const metadata = await inspect(db, 'app', 't_order')
  assert.equal(metadata.columns.length, 1)
  assert.equal(metadata.indexes.status, 'actual')
  assert.ok(db.calls.length >= 4)
})

test('should retry one TiDB PD timeout when probing the connection', async () => {
  const db = fakeDb(() => [[{ version: '5.7.25-TiDB-v4.0.12-20231217', db: 'app' }]], 1)
  const probed = await mysqlDialect.probe(db, { username: 'bench' })
  assert.match(probed.version, /TiDB/)
  assert.equal(db.calls.length, 2)
})

test('should keep the raw mysql2 statement timeout text and code', () => {
  const failure = nativeDriverError(Object.assign(new Error('Query inactivity timeout'), { code: 'PROTOCOL_SEQUENCE_TIMEOUT' }))
  assert.equal(failure.code, 'PROTOCOL_SEQUENCE_TIMEOUT')
  assert.equal(failure.message, 'Query inactivity timeout')
  assert.doesNotMatch(failure.message, /数据库在限定时间内没有返回结果/)
})

test('should classify a persistent PD timeout as a retryable timeout reason for maintenance', () => {
  const reason = describeMaintenanceFailure(pdTimeout())
  assert.match(reason, /PD|超时/)
  assert.doesNotMatch(reason, /^\[tikv:9001\]/)
})

test('should keep business maintenance rejections unchanged', () => {
  const rejection = new MaintenanceError('维护仅支持已确认的 InnoDB 普通表或可更新视图。')
  assert.equal(describeMaintenanceFailure(rejection), rejection.message)
})

test('should let the server abort a slow query before the driver timeout fires', () => {
  assert.ok(DRIVER_TIMEOUTS.queryServer > 0)
  assert.ok(DRIVER_TIMEOUTS.queryServer < DRIVER_TIMEOUTS.query)
})

test('should use SHOW FULL TABLES as the primary path for every MySQL-family dialect', () => {
  assert.equal(statement({ kind: 'tables', schema: 'app' }).sql, 'SHOW FULL TABLES FROM `app`')
  assert.equal(statement({ kind: 'tables', schema: 'app', serverVersion: '8.0.36' }).sql, 'SHOW FULL TABLES FROM `app`')
  assert.equal(statement({ kind: 'tables', schema: 'app', serverVersion: '5.7.25-TiDB-v4.0.12-20231217' }).sql, 'SHOW FULL TABLES FROM `app`')
  // 能力探测确认 SHOW 不可用时，只把表名/类型这一项回退字典。
  assert.match(statement({ kind: 'tables', schema: 'app', showTables: false }).sql, /information_schema\.TABLES/)
  assert.equal(statement({ kind: 'tables', schema: 'app', showTables: false, forceShow: true }).sql, 'SHOW FULL TABLES FROM `app`')
})

test('should read the table list from SHOW FULL TABLES and reuse the probe snapshot for the first statistics read', async () => {
  const db = showDb()
  const result = await readCatalog(db, { kind: 'tables', schema: 'app' })
  assert.equal(result.items[0].name, 't_order')
  assert.equal(result.items[0].comment, '', 'SHOW FULL TABLES 不含注释')
  assert.match(result.source, /SHOW FULL TABLES/)
  const probes = () => db.calls.filter(text => /^SHOW TABLE STATUS/i.test(text)).length
  assert.equal(probes(), 0, '首屏不为统计字段多付一次 SHOW TABLE STATUS')
  const stats = await tableStats(db, { schema: 'app', tables: ['t_order'] })
  assert.equal(stats.items.length, 1)
  assert.equal(probes(), 1, '统计通道：探测扫一次全库，首次统计直接复用这次结果')
  await tableStats(db, { schema: 'app', tables: ['t_order'] })
  assert.equal(probes(), 2, '快照只复用一次：第二次统计重新读最新数据')
  await tableStats(db, { schema: 'app2', tables: ['t_order'] })
  assert.equal(probes(), 3, '探测结果按连接复用，换库只多一次统计查询')
})

test('should fall back to the dictionary for names only when SHOW FULL TABLES is unsupported', async () => {
  const db = scriptDb(sql => {
    if (/^SHOW FULL TABLES/i.test(sql)) throw Object.assign(new Error('SHOW FULL TABLES 不支持'), { code: 'ER_NOT_SUPPORTED_YET' })
    if (/^SHOW TABLE STATUS/i.test(sql)) throw Object.assign(new Error('SHOW TABLE STATUS 不支持'), { code: 'ER_NOT_SUPPORTED_YET' })
    if (/information_schema\.TABLES/i.test(sql)) return [[{ name: 't_order', kind: 'BASE TABLE', comment: '订单' }]]
    throw new Error(`unexpected SQL: ${sql}`)
  })
  const result = await readCatalog(db, { kind: 'tables', schema: 'app' })
  assert.equal(result.items[0].comment, '订单')
  assert.match(result.source, /SHOW 不可用回退/)
})

test('should report a permission error instead of falling back to the dictionary', async () => {
  const db = scriptDb(sql => {
    if (/information_schema\.TABLES/i.test(sql)) throw permissionFailure()
    throw Object.assign(new Error('SHOW FULL TABLES 不支持'), { code: 'ER_NOT_SUPPORTED_YET' })
  })
  await assert.rejects(() => readCatalog(db, { kind: 'tables', schema: 'app' }), /command denied/)
  const dictCalls = db.calls.filter(text => /information_schema\.TABLES/i.test(text)).length
  assert.equal(dictCalls, 1, '权限错误只查一次，不循环回退')
})

test('should derive the schema summary from SHOW FULL TABLES', async () => {
  const db = showDb({ handler: sql => (/^SHOW FULL TABLES/i.test(sql) ? [[{ Tables_in_app: 'a' }, { Tables_in_app: 'b' }], []] : undefined) })
  const result = await readCatalog(db, { kind: 'schema', schema: 'app' })
  assert.equal(result.summary.objects, 2)
  assert.equal(result.summary.dataBytes, null)
})

test('should build table statistics from SHOW TABLE STATUS without touching the dictionary', async () => {
  const db = showDb()
  const reply = await tableStats(db, { schema: 'app', tables: ['t_order', 't_missing'] })
  assert.equal(reply.items.length, 1)
  assert.equal(reply.items[0].comment, '订单')
  assert.equal(reply.items[0].engine, 'InnoDB')
  assert.equal(reply.items[0].dataBytes, 1024)
  assert.equal(reply.items[0].collation, 'utf8mb4_0900_ai_ci')
  assert.equal(db.calls.filter(text => /information_schema/i.test(text)).length, 0)
})

test('should fall back only the missing column when SHOW TABLE STATUS lacks it', async () => {
  const db = scriptDb(sql => {
    if (/^SHOW FULL TABLES/i.test(sql)) return showTablesRows
    if (/^SHOW TABLE STATUS/i.test(sql)) return [[statusRow], statusFields.filter(field => field.name !== 'Comment')]
    if (/information_schema\.TABLES/i.test(sql)) return [[{ name: 't_order', comment: '字典注释' }]]
    throw new Error(`unexpected SQL: ${sql}`)
  })
  const reply = await tableStats(db, { schema: 'app', tables: ['t_order'] })
  assert.equal(reply.items[0].comment, '字典注释')
  assert.equal(reply.items[0].dataBytes, 1024, 'SHOW 已有的字段不被覆盖')
})

test('should fall back to the dictionary when the full-schema SHOW TABLE STATUS times out', async () => {
  let statusCalls = 0
  const db = scriptDb(sql => {
    if (/^SHOW FULL TABLES/i.test(sql)) return showTablesRows
    if (/^SHOW TABLE STATUS/i.test(sql)) {
      statusCalls += 1
      // 第一次是字段探测：成功并留下快照；换库后快照不可复用，第二次读取时全库扫描超时。
      if (statusCalls === 1) return [[statusRow], statusFields]
      throw statementTimeout()
    }
    if (/information_schema\.TABLES/i.test(sql)) return [[{ name: 't_order', comment: '字典注释', engine: 'InnoDB' }]]
    throw new Error(`unexpected SQL: ${sql}`)
  })
  const first = await tableStats(db, { schema: 'app', tables: ['t_order'] })
  assert.equal(first.items.length, 1)
  assert.equal(statusCalls, 1, '首次统计复用探测快照，不再扫第二遍全库')
  const reply = await tableStats(db, { schema: 'app', tables: ['t_order'] })
  assert.equal(reply.items.length, 1)
  assert.equal(reply.items[0].comment, '字典注释')
  assert.match(reply.source, /回退/)
  const before = statusCalls
  const retry = await tableStats(db, { schema: 'app', tables: ['t_order'] })
  assert.equal(statusCalls, before + 1, '瞬时超时只降级当前批次，下一批重试 SHOW')
  assert.match(retry.source, /回退/)
  assert.equal(DRIVER_TIMEOUTS.tableStatsShow, 3500)
})

test('should mark statistics unknown and stop retrying once a deterministic dictionary failure occurs', async () => {
  // SHOW TABLE STATUS 不可用、字典返回确定性错误：统计为空（未知），第二次请求不再碰数据库。
  const db = scriptDb(sql => {
    if (/^SHOW FULL TABLES/i.test(sql)) return showTablesRows
    if (/^SHOW TABLE STATUS/i.test(sql)) throw Object.assign(new Error('SHOW TABLE STATUS 不支持'), { code: 'ER_NOT_SUPPORTED_YET' })
    throw dictionaryFailure()
  })
  const first = await tableStats(db, { schema: 'app', tables: ['t_order'] })
  assert.deepEqual(first.items, [])
  assert.match(first.source, /字典不可用/)
  assert.equal(DRIVER_TIMEOUTS.fallback, 2500)
  const before = db.calls.length
  const second = await tableStats(db, { schema: 'app', tables: ['t_order'] })
  assert.deepEqual(second.items, [])
  assert.equal(db.calls.length, before, '熔断后不再发请求')
})

test('should keep the dictionary path retryable after a statement timeout', async () => {
  let dictionaryCalls = 0
  const db = scriptDb(sql => {
    if (/^SHOW FULL TABLES/i.test(sql)) return showTablesRows
    if (/^SHOW TABLE STATUS/i.test(sql)) throw Object.assign(new Error('SHOW TABLE STATUS 不支持'), { code: 'ER_NOT_SUPPORTED_YET' })
    dictionaryCalls += 1
    if (dictionaryCalls === 1) throw statementTimeout()
    return [[{ name: 't_order', comment: '重试成功' }]]
  })
  const first = await tableStats(db, { schema: 'app', tables: ['t_order'] })
  assert.deepEqual(first.items, [])
  assert.match(first.source, /暂不可用/)
  const second = await tableStats(db, { schema: 'app', tables: ['t_order'] })
  assert.equal(second.items[0].comment, '重试成功')
  assert.equal(dictionaryCalls, 2, '语句超时不永久熔断字典')
})

test('should return unavailable on statistics permission failure without falling back to the dictionary', async () => {
  let dictionaryCalls = 0
  const db = scriptDb(sql => {
    if (/^SHOW FULL TABLES/i.test(sql)) return showTablesRows
    if (/^SHOW TABLE STATUS/i.test(sql)) throw permissionFailure()
    dictionaryCalls += 1
    return [[{ name: 't_order' }]]
  })
  const reply = await tableStats(db, { schema: 'app', tables: ['t_order'] })
  assert.deepEqual(reply.items, [])
  assert.match(reply.source, /权限/)
  assert.equal(dictionaryCalls, 0, '权限错误不降级到另一条 SQL 路径')
})

test('should propagate connection loss during statistics instead of returning empty items', async () => {
  const lost = Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' })
  const probeDb = scriptDb(sql => {
    if (/^SHOW FULL TABLES/i.test(sql)) return showTablesRows
    throw lost
  })
  await assert.rejects(() => tableStats(probeDb, { schema: 'app', tables: ['t_order'] }), error => error === lost)

  const fallbackDb = scriptDb(sql => {
    if (/^SHOW FULL TABLES/i.test(sql)) return showTablesRows
    if (/^SHOW TABLE STATUS/i.test(sql)) throw Object.assign(new Error('SHOW TABLE STATUS 不支持'), { code: 'ER_NOT_SUPPORTED_YET' })
    throw lost
  })
  await assert.rejects(() => tableStats(fallbackDb, { schema: 'app', tables: ['t_order'] }), error => error === lost)
})

test('should keep the table list cache for its ttl and reload on expiry or refresh', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  let listCalls = 0
  const db = scriptDb(sql => {
    if (/^SHOW FULL TABLES/i.test(sql)) { listCalls += 1; return showTablesRows }
    throw new Error(`unexpected SQL: ${sql}`)
  })
  const first = await readCatalog(db, { kind: 'tables', schema: 'app' })
  assert.equal(first.items.length, 1)
  await readCatalog(db, { kind: 'tables', schema: 'app' })
  assert.equal(listCalls, 1, 'TTL 内复用表列表缓存')
  t.mock.timers.setTime(61_000)
  await readCatalog(db, { kind: 'tables', schema: 'app' })
  assert.equal(listCalls, 2, 'TTL 到期后重新读取')
  await readCatalog(db, { kind: 'tables', schema: 'app', refresh: true })
  assert.equal(listCalls, 3, '显式 refresh 立即失效并重新探测')
})

test('should propagate connection loss while filling missing statistics fields', async () => {
  const lost = Object.assign(new Error('Connection lost'), { code: 'ECONNRESET' })
  const db = scriptDb(sql => {
    if (/^SHOW FULL TABLES/i.test(sql)) return showTablesRows
    if (/^SHOW TABLE STATUS/i.test(sql)) return [[statusRow], statusFields.filter(field => field.name !== 'Comment')]
    throw lost
  })
  await assert.rejects(() => tableStats(db, { schema: 'app', tables: ['t_order'] }), error => error === lost)
})

test('should keep maintenance inspection working when the dictionary is unavailable', async () => {
  const db = fakeDb(sql => {
    if (/information_schema\.TABLES/i.test(sql)) throw dictionaryFailure()
    if (/SHOW FULL TABLES/i.test(sql)) return [[{ Tables_in_app: 't_order', Table_type: 'BASE TABLE' }]]
    if (/SHOW FULL COLUMNS/i.test(sql)) return columnRows
    if (/SHOW INDEX/i.test(sql)) return indexRows
    throw new Error(`unexpected SQL: ${sql}`)
  }, 0)
  const metadata = await inspect(db, 'app', 't_order')
  assert.equal(metadata.columns.length, 1)
  assert.ok(db.calls.some(text => /^SHOW FULL TABLES/.test(text)), '应降级到 SHOW FULL TABLES')
})

test('should read TiDB storage detail from SHOW TABLE STATUS without touching the dictionary', async () => {
  const db = showDb({ handler: sql => (/^SHOW TABLE STATUS.*LIKE/i.test(sql) ? [[{ Name: 't_order', Engine: 'InnoDB', Data_length: 2048, Index_length: 512 }], statusFields] : undefined) })
  const result = await readCatalog(db, { kind: 'table', schema: 'app', table: 't_order', detailScope: 'storage' })
  assert.equal(result.storage.status, 'actual')
  assert.equal(result.storage.values[0].DATA_LENGTH, 2048)
  assert.equal(db.calls.filter(text => /information_schema/i.test(text)).length, 0)
})

test('should use the dictionary for storage only when SHOW TABLE STATUS is unsupported', async () => {
  const db = scriptDb(sql => {
    if (/^SHOW FULL TABLES/i.test(sql)) return showTablesRows
    if (/^SHOW TABLE STATUS/i.test(sql)) throw Object.assign(new Error('SHOW TABLE STATUS 不支持'), { code: 'ER_NOT_SUPPORTED_YET' })
    if (/information_schema\.TABLES/i.test(sql)) return [[{ ENGINE: 'InnoDB', DATA_LENGTH: 1024, INDEX_LENGTH: 256 }]]
    throw new Error(`unexpected SQL: ${sql}`)
  })
  const result = await readCatalog(db, { kind: 'table', schema: 'app', table: 't_order', detailScope: 'storage' })
  assert.equal(result.storage.values[0].DATA_LENGTH, 1024)
})

test('should apply the optional metadata budget to MySQL table detail reads', async () => {
  const timeouts = []
  const db = { query: async config => { timeouts.push(config.timeout); return indexRows } }
  const result = await readCatalog(db, { kind: 'table', schema: 'app', table: 't_order', detailScope: 'indexes' })
  assert.equal(result.indexes.status, 'actual')
  assert.ok(timeouts.length > 0 && timeouts.every(ms => ms > 0 && ms <= 10_000), '可选详情按 10 秒软预算下发驱动超时')
})

test('should degrade MySQL optional details when the optional metadata budget is exhausted', async () => {
  const exhausted = Object.assign(new Error('可选详情读取预算已用完。'), { code: 'METADATA_BUDGET' })
  const db = scriptDb(() => { throw exhausted })
  const result = await readCatalog(db, { kind: 'table', schema: 'app', table: 't_order', detailScope: 'indexes' })
  assert.equal(result.indexes.status, 'unavailable')
  assert.match(result.indexes.reason, /可选详情/)
})

test('should shape MySQL keys detail as explicit unavailable sections on permission or budget errors', async () => {
  const denied = await readCatalog(scriptDb(() => { throw permissionFailure() }), { kind: 'table', schema: 'app', table: 't_order', detailScope: 'keys' })
  assert.equal(denied.detailScope, 'keys')
  assert.deepEqual(denied.columns, [])
  assert.equal(denied.columnsUnavailable?.status, 'unavailable')
  assert.match(denied.columnsUnavailable.reason, /无权/)
  assert.equal(denied.indexes.status, 'unavailable')
  assert.equal(denied.constraints.status, 'unavailable')
  assert.equal(denied.keys, undefined)
  const exhaustedError = Object.assign(new Error('可选详情读取预算已用完。'), { code: 'METADATA_BUDGET' })
  const exhausted = await readCatalog(scriptDb(() => { throw exhaustedError }), { kind: 'table', schema: 'app', table: 't_order', detailScope: 'keys' })
  assert.equal(exhausted.columnsUnavailable?.status, 'unavailable')
  assert.match(exhausted.columnsUnavailable.reason, /预算/)
})

test('should inspect TiDB tables through SHOW only, never information_schema', async () => {
  const db = scriptDb(sql => {
    if (/^SHOW FULL TABLES/i.test(sql)) return [[{ Tables_in_app: 't_order', Table_type: 'BASE TABLE' }]]
    if (/^SHOW FULL COLUMNS/i.test(sql)) return columnRows
    if (/^SHOW INDEX/i.test(sql)) return indexRows
    throw new Error(`unexpected SQL: ${sql}`)
  })
  const metadata = await inspect(db, 'app', 't_order', false, '5.7.25-TiDB-v4.0.12-20231217')
  assert.equal(metadata.columns.length, 1)
  assert.equal(db.calls.some(text => /information_schema/i.test(text)), false, 'TiDB 维护检查不碰字典')
})

test('should skip the VIEWS dictionary for TiDB views', async () => {
  const db = scriptDb(sql => {
    if (/^SHOW FULL TABLES/i.test(sql)) return [[{ Tables_in_app: 'v_order', Table_type: 'VIEW' }]]
    if (/^SHOW FULL COLUMNS/i.test(sql)) return columnRows
    throw new Error(`unexpected SQL: ${sql}`)
  })
  const metadata = await inspect(db, 'app', 'v_order', false, '5.7.25-TiDB-v4.0.12-20231217')
  assert.equal(metadata.isView, true)
  assert.equal(db.calls.some(text => /information_schema\.VIEWS/i.test(text)), false)
})

test('should not fall back to SHOW when maintenance hits a permission error', async () => {
  const db = scriptDb(() => { throw permissionFailure() })
  await assert.rejects(() => inspect(db, 'app', 't_order'), /command denied/)
  assert.equal(db.calls.length, 1)
  assert.doesNotMatch(db.calls[0], /^SHOW/i)
})

test('should fall back to SHOW FULL TABLES when maintenance keeps hitting PD timeouts', async () => {
  const db = scriptDb(sql => {
    if (/information_schema\.TABLES/i.test(sql)) throw pdTimeout()
    if (/SHOW FULL TABLES/i.test(sql)) return [[{ Tables_in_app: 't_order', Table_type: 'BASE TABLE' }]]
    if (/SHOW FULL COLUMNS/i.test(sql)) return columnRows
    if (/SHOW INDEX/i.test(sql)) return indexRows
    throw new Error(`unexpected SQL: ${sql}`)
  })
  const metadata = await inspect(db, 'app', 't_order')
  assert.equal(metadata.columns.length, 1)
  assert.equal(db.calls.filter(text => /information_schema\.TABLES/i.test(text)).length, 2, 'PD 超时先重试一次')
  assert.ok(db.calls.some(text => /^SHOW FULL TABLES/.test(text)), '仍超时后降级 SHOW FULL TABLES')
})

test('should classify dictionary, permission and connection failures separately', () => {
  assert.equal(canFallbackToShow(pdTimeout()), true)
  assert.equal(canFallbackToShow(dictionaryFailure()), true)
  assert.equal(canFallbackToShow(statementTimeout()), true)
  assert.equal(canFallbackToShow(permissionFailure()), false)
  assert.equal(isPermissionError(permissionFailure()), true)
  assert.equal(canFallbackToShow(Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' })), false)
  assert.equal(canFallbackToShow(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })), false)
  assert.equal(isConnectionLostError(Object.assign(new Error('gone away'), { code: 'PROTOCOL_CONNECTION_LOST' })), true)
  assert.equal(canFallbackToShow(Object.assign(new Error('读取已取消。'), { cancelled: true })), false)
})
}

// ---- write-rejection.test.mjs ----
{
// 行为覆盖用例。

for (const [name, driver, db, code] of [
  ['mysql', mysqlDialect, { promise: () => ({ query: async () => { throw { code: 'ER_DUP_ENTRY' } } }) }, 'ER_DUP_ENTRY'],
  ['oracle', oracleDialect, { execute: async () => { throw { errorNum: 1 } } }, 'ORA-00001'],
]) test(`${name} actual write adapter retains definitive rejection classification`, async () => {
  await assert.rejects(driver.executeWrite(db, 'INSERT INTO records VALUES (1)'), error => error.effect === 'none' && error.databaseCode === code && error.category === 'database-rejection')
})
}
