import test from 'node:test'
import assert from 'node:assert/strict'
import { createReadonlyQueryPool } from '../../../src/host/query-pool.mjs'
import { mysqlConnectionConfig } from '../../../src/host/data-sources/mysql/connection.mjs'
import { mysqlProvider } from '../../../src/host/data-sources/mysql/index.mjs'
import { oracleProvider } from '../../../src/host/data-sources/oracle/index.mjs'
import { oceanbaseOracleProvider } from '../../../src/host/data-sources/oceanbase-oracle/index.mjs'

function poolWith(overrides = {}) {
  let created = 0
  const destroyed = []
  const pool = createReadonlyQueryPool({
    size: 1, idleProbeMs: 0,
    create: async () => ({ id: ++created }),
    prepare: async () => {}, reset: async () => {},
    destroy: async conn => { destroyed.push(conn.id) },
    ...overrides,
  })
  return { pool, destroyed, created: () => created }
}

test('an idle SQL session is reused without running a preflight probe', async () => {
  let probes = 0
  const {pool, created} = poolWith({ping:async()=>{probes++;throw new Error('slow ping')}})
  await (await pool.acquire('app')).release()
  const next = await pool.acquire('app')
  assert.equal(probes,0)
  assert.equal(created(),1)
  await next.release(); await pool.close()
})

test('MySQL keeps TCP keepalive on with an explicit initial delay and lets callers override it', () => {
  const config = mysqlConnectionConfig({ host: 'db', port: 3306, username: 'u', password: 'p' })
  assert.equal(config.enableKeepAlive, true)
  assert.equal(config.keepAliveInitialDelay, 30_000)
  assert.equal(mysqlConnectionConfig({ host: 'db', port: 3306, username: 'u', password: 'p' }, { keepAliveInitialDelay: 5_000 }).keepAliveInitialDelay, 5_000)
})

test('MySQL recovery is decided by error codes, not by message text', () => {
  const { recovery } = mysqlProvider
  const lockWait = Object.assign(new Error('Lock wait timeout exceeded; try restarting transaction'), { code: 'ER_LOCK_WAIT_TIMEOUT', errno: 1205, fatal: false })
  assert.equal(recovery.discardOnTimeout(lockWait), false)
  assert.equal(recovery.isFatalCatalog(lockWait), false)
  assert.equal(recovery.isFatalQuery(Object.assign(new Error("Unknown column 'is_closed' in 'where clause'"), { code: 'ER_BAD_FIELD_ERROR', fatal: false })), false)
  assert.equal(recovery.isFatalQuery(Object.assign(new Error('Connection lost: The server closed the connection.'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true })), true)
  assert.equal(recovery.isFatalCatalog(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', fatal: true })), true)
  // 语句超时：会话要丢弃（协议状态不确定），但连接不算丢失，不得降级或触发重连。
  const statementTimeout = Object.assign(new Error('Query inactivity timeout'), { code: 'PROTOCOL_SEQUENCE_TIMEOUT' })
  assert.equal(recovery.discardOnTimeout(statementTimeout), true)
  assert.equal(recovery.isFatalCatalog(statementTimeout), false)
  assert.equal(recovery.isFatalQuery(statementTimeout, {}), false)
})

test('Oracle and OceanBase query recovery ignore generic words in SQL error text', () => {
  const plain = new Error("ORA-00904: \"IS_CLOSED\": invalid identifier")
  assert.equal(oracleProvider.recovery.isFatalQuery(plain), false)
  const generic = Object.assign(new Error('Query was cancelled by the user closed window'), {})
  assert.equal(oceanbaseOracleProvider.recovery.isFatalCatalog(generic), false)
  assert.equal(oceanbaseOracleProvider.recovery.discardOnTimeout(Object.assign(new Error('lock timeout'), {})), false)
  assert.equal(oceanbaseOracleProvider.recovery.isFatalCatalog(Object.assign(new Error('bridge down'), { code: 'OB_BRIDGE_CLOSED' })), true)
})
