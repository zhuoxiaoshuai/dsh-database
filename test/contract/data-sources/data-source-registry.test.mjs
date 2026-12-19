import test from 'node:test'
import assert from 'node:assert/strict'
import { createDataSourceRegistry, getDataSource, getRedisDataSource, registeredDataSources, registeredAllDataSources } from '../../support/runtime-providers.mjs'
import { createHostModuleRegistry, hostModules, getSourceRuntime } from '../../../src/host/data-sources/modules.ts'
import { getSqlDataSource as getSqlRuntimeProvider, registeredDataSources as registeredSqlRuntimeProviders } from '../../../src/host/data-sources/sql-registry.mjs'
import { getRedisDataSource as getRedisRuntimeProvider } from '../../../src/host/data-sources/redis-registry.mjs'
import { clientWorkspaceDescriptor, supportedAllDataSources, isSqlDataSourceId } from '../../../src/shared/data-sources/registry.ts'
import * as mysqlRuntimeModule from '../../../src/host/data-sources/mysql/runtime.mjs'
import * as oracleRuntimeModule from '../../../src/host/data-sources/oracle/runtime.mjs'
import * as redisRuntimeModule from '../../../src/host/data-sources/redis/runtime.mjs'

test('SQL static capability projections retain dialect values and intentional omissions', () => {
  const dialects = {
    mysql: ['preserve', true, 65535, true, true, false, true],
    'oceanbase-mysql': ['preserve', true, 65535, false, true, false, true],
    oracle: ['upper', false, undefined, true, false, true, false],
    'oceanbase-oracle': ['upper', false, undefined, false, false, true, false],
    sqlite: ['preserve', true, 32766, true, true, false, false],
    sqlserver: ['preserve', true, 2000, true, true, true, false],
    postgresql: ['lower', true, 65535, true, false, true, false],
  }
  for (const [id, [identifierCase, batch, limit, structure, showIndex, columnComment, inlineColumnComment]] of Object.entries(dialects)) {
    const client = clientWorkspaceDescriptor(id)
    const { capabilities, driver: { sql } } = getDataSource(id)
    assert.deepEqual(
      [client.identifierCase, client.supportsStructureMaintenance, client.supportsShowIndex, client.supportsColumnComment, client.inlineColumnComment],
      [identifierCase, structure, showIndex, columnComment, inlineColumnComment], id,
    )
    assert.deepEqual(
      [capabilities.dataMaintenance, capabilities.structureMaintenance, capabilities.showIndex, capabilities.columnComment],
      [true, structure, showIndex, columnComment], id,
    )
    assert.equal(Object.hasOwn(client, 'supportsBatchInsert'), batch, id)
    assert.equal(client.supportsBatchInsert, batch || undefined, id)
    assert.equal(Object.hasOwn(capabilities, 'batchInsert'), batch, id)
    assert.equal(capabilities.batchInsert, batch || undefined, id)
    assert.equal(sql.supportsBatchInsert, batch, id)
    assert.equal(Object.hasOwn(sql, 'batchParameterLimit'), batch, id)
    assert.equal(Object.hasOwn(client, 'batchParameterLimit'), batch, id)
    assert.equal(sql.batchParameterLimit, limit, id)
    assert.equal(client.batchParameterLimit, limit, id)
    assert.equal(sql.identifierCase, identifierCase, id)
    if (id === 'oceanbase-oracle') {
      assert.equal(Object.hasOwn(sql, 'supportsColumnComment'), false, id)
      assert.equal(Object.hasOwn(sql, 'inlineColumnComment'), false, id)
    } else {
      assert.equal(sql.supportsColumnComment, columnComment, id)
      assert.equal(sql.inlineColumnComment, inlineColumnComment, id)
    }
  }
})

test('host and client register the same isolated SQL sources and capabilities', () => {
  assert.deepEqual(registeredDataSources(), ['mysql', 'oceanbase-mysql', 'oracle', 'oceanbase-oracle', 'sqlite', 'sqlserver', 'postgresql'])
  assert.deepEqual(registeredSqlRuntimeProviders(), registeredDataSources())
  for (const id of registeredDataSources()) assert.equal(getSqlRuntimeProvider(id), getDataSource(id))
  assert.equal(getRedisRuntimeProvider('redis'), getRedisDataSource('redis'))
  assert.deepEqual(supportedAllDataSources.filter(isSqlDataSourceId), registeredDataSources())
  for (const id of registeredDataSources()) {
    const host = getDataSource(id), client = clientWorkspaceDescriptor(id)
    assert.equal(host.id, client.id)
    assert.equal(host.family, 'sql')
    assert.equal(client.family, 'sql')
    assert.equal(host.capabilities.showIndex, client.supportsShowIndex)
    assert.equal(host.capabilities.columnComment, client.supportsColumnComment)
    assert.ok(['upper', 'lower', 'preserve'].includes(client.identifierCase), `${id}.identifierCase`)
    assert.equal(host.driver.sql.identifierCase, client.identifierCase)
    for (const [target, mode] of [['', 'service'], ['ORCLPDB1', 'service'], ['ORCL', 'sid'], ['bad)(SID=x', 'sid']]) {
      const rejected = fn => { try { fn(target, mode); return false } catch { return true } }
      assert.equal(rejected(host.connection.validateTarget), rejected((database,oracleMode)=>client.connection.validateConnectionTarget(database,{oracleMode,tenant:'tenant',username:'user'})))
    }
  }
  assert.throws(() => getDataSource('unknown'), /不支持/)
  assert.throws(() => clientWorkspaceDescriptor('unknown'), /不支持/)
})

test('registry rejects duplicates and incomplete provider contracts', () => {
  const mysql = getDataSource('mysql')
  assert.throws(() => createDataSourceRegistry([mysql, mysql]), /重复/)
  assert.throws(() => createDataSourceRegistry([{ ...mysql, connection: {} }]), /连接能力不完整/)
  assert.throws(() => createDataSourceRegistry([{ ...mysql, runtime: {} }]), /不完整/)
  assert.throws(() => createDataSourceRegistry([{ ...mysql, catalog: {} }]), /目录能力不完整/)
  assert.throws(() => createDataSourceRegistry([{ ...mysql, policy: {} }]), /策略能力不完整/)
  assert.throws(() => createDataSourceRegistry([{ ...mysql, maintenance: {} }]), /维护能力不完整/)
  assert.throws(() => createDataSourceRegistry([{ ...mysql, recovery: {} }]), /恢复能力不完整/)
})

test('maintenance requirements follow declared capabilities without requiring config aliases', () => {
  const mysql = getDataSource('mysql'), ob = getDataSource('oceanbase-oracle')
  const connection = { validateTarget: mysql.connection.validateTarget }
  assert.equal(createDataSourceRegistry([{...mysql,connection}]).get('mysql').id,'mysql')
  assert.equal(createDataSourceRegistry([ob]).get('oceanbase-oracle'),ob)
  assert.equal(ob.maintenance.prepareDdl,undefined)
  assert.throws(()=>createDataSourceRegistry([{...ob,capabilities:{...ob.capabilities,structureMaintenance:true}}]),/维护能力不完整/)
  assert.throws(()=>createDataSourceRegistry([{...ob,maintenance:{...ob.maintenance,executeDml:undefined}}]),/维护能力不完整/)
})

test('connection runtime selection and credential rules belong to the registered source', () => {
  const mysql = getSourceRuntime('mysql'), oracle = getSourceRuntime('oracle'), redis = getSourceRuntime('redis'), kafka = getSourceRuntime('kafka'), nacos = getSourceRuntime('nacos')
  assert.deepEqual(hostModules.ids(), [...registeredAllDataSources(), 'kafka', 'nacos'])
  for (const id of registeredAllDataSources()) assert.equal(getSourceRuntime(id), id === 'redis' ? getRedisDataSource(id).runtime : getDataSource(id).runtime)
  assert.equal(mysql.workerEntry, 'connection-worker.mjs')
  assert.equal(oracle.workerEntry, 'connection-worker.mjs')
  assert.equal(redis.workerEntry, 'redis-worker.mjs')
  assert.equal(kafka.workerEntry, 'kafka-worker.mjs')
  assert.equal(nacos.workerEntry, 'nacos-worker.mjs')
  assert.equal(nacos.requiresPassword, false)
  assert.equal(nacos.usesCustomCa({}), false)
  assert.equal(nacos.documentKind, undefined)
  assert.ok(nacos.actions.includes('nacos-write'))
  assert.equal(clientWorkspaceDescriptor('nacos').connection.requiresPassword, false)
  assert.equal(mysql.requiresPassword, true)
  assert.equal(oracle.requiresPassword, true)
  assert.equal(redis.requiresPassword, false)
  assert.equal(redis.usesCustomCa({ tls: true }), true)
  assert.equal(redis.usesCustomCa({ tls: false }), false)
  assert.equal(mysql.documentKind, 'sql')
  assert.equal(oracle.documentKind, 'sql')
  assert.equal(redis.documentKind, 'command')
  assert.equal(kafka.documentKind, 'command')
  for (const id of registeredAllDataSources()) {
    const client = clientWorkspaceDescriptor(id).connection
    assert.equal(client.requiresPassword, getSourceRuntime(id).requiresPassword)
    assert.equal(typeof client.validateConnectionTarget, 'function')
    assert.equal(typeof client.connectionExtras, 'function')
    assert.equal(typeof client.connectionFingerprintSuffix, 'function')
  }
  assert.deepEqual(mysql.actions, ['catalog', 'table-stats', 'query', 'manual-query', 'browse', 'maintenance'])
  assert.deepEqual(redis.actions, ['redis-command', 'redis-scan', 'redis-key-suggest', 'redis-key', 'redis-metadata'])
  assert.deepEqual(kafka.actions, ['kafka-topics', 'kafka-describe', 'kafka-peek', 'kafka-groups', 'kafka-group', 'kafka-topic-groups', 'kafka-topic-owners', 'kafka-produce',
    'kafka-topic-config', 'kafka-time-offsets', 'kafka-scan', 'kafka-produce-batch', 'kafka-tombstone', 'kafka-create-topic',
    'kafka-create-partitions', 'kafka-delete-topic', 'kafka-create-acls', 'kafka-set-group-offsets'])
  assert.throws(() => getSourceRuntime('unknown'), /不支持/)
  assert.throws(() => createHostModuleRegistry([hostModules.get('mysql'),hostModules.get('mysql')],['mysql']), /重复/)
  assert.throws(() => createHostModuleRegistry([{...hostModules.get('mysql'),runtime:{...mysql,actions:['query','query']}}],['mysql']), /不完整/)

  // runtime 声明模块只导出冻结的 runtime 对象，不向 worker 入口暴露驱动/连接句柄。
  const runtimeModules = [
    [mysqlRuntimeModule, 'mysqlRuntime'],
    [oracleRuntimeModule, 'oracleRuntime'],
    [redisRuntimeModule, 'redisRuntime'],
  ]
  for (const [namespace, runtimeKey] of runtimeModules) {
    assert.deepEqual(Object.keys(namespace), [runtimeKey])
    const runtime = namespace[runtimeKey]
    for (const handle of ['driver', 'client', 'pool', 'connection', 'catalog', 'policy', 'maintenance', 'recovery']) {
      assert.equal(Object.hasOwn(runtime, handle), false, `${runtime.id} runtime 不得暴露驱动/连接句柄`)
    }
  }
})

test('each provider owns catalog failure, readonly retry, and uncertain DDL classification', () => {
  const mysql = getDataSource('mysql'), oracle = getDataSource('oracle')
  assert.equal(mysql.recovery.isFatalCatalog({ code: 'ER_TABLEACCESS_DENIED_ERROR' }), false)
  assert.equal(mysql.recovery.isFatalCatalog({ code: 'PROTOCOL_CONNECTION_LOST' }), true)
  assert.equal(oracle.recovery.isFatalCatalog({ code: 'ORA-01031' }), false)
  assert.equal(oracle.recovery.isFatalCatalog({ code: 'ORA-03113' }), true)
  assert.equal(oracle.maintenance.isUncertainDdlError({ code: 'ORA-03113' }), true)
  assert.equal(oracle.maintenance.isUncertainDdlError({ code: 'ORA-02293' }), false)
})

test('provider exports keep driver and runtime boundaries between distinct sources', () => {
  const byId = new Map(registeredDataSources().map(id => [id, getDataSource(id)]))
  const ids = [...byId.keys()]
  for (const a of ids) {
    for (const b of ids) {
      if (a >= b) continue
      assert.notEqual(byId.get(a).runtime, byId.get(b).runtime, `${a}/${b} runtime 不得共用`)
      assert.notEqual(byId.get(a).driver, byId.get(b).driver, `${a}/${b} 驱动不得共用`)
    }
  }
  // 派生方言仅复用父方言的恢复规则，不复用驱动或 runtime。
  assert.equal(byId.get('oceanbase-mysql').recovery, byId.get('mysql').recovery)
  assert.notEqual(byId.get('oceanbase-mysql').driver, byId.get('mysql').driver)
  assert.notEqual(byId.get('oceanbase-mysql').runtime, byId.get('mysql').runtime)
})
