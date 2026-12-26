import test from 'node:test'
import assert from 'node:assert/strict'
import { createDataSourceRegistry, getDataSource, getRedisDataSource, registeredDataSources, registeredAllDataSources } from '../../support/runtime-providers.mjs'
import { createHostModuleRegistry, hostModules, getSourceRuntime } from '../../../src/host/data-sources/modules.ts'
import { getSqlDataSource as getSqlRuntimeProvider, registeredDataSources as registeredSqlRuntimeProviders } from '../../../src/host/data-sources/sql-registry.mjs'
import { getRedisDataSource as getRedisRuntimeProvider } from '../../../src/host/data-sources/redis-registry.mjs'
import { clientWorkspaceDescriptor, supportedAllDataSources, isSqlDataSourceId, createClientSourceRegistry } from '../../../src/shared/data-sources/registry.ts'
import { mysqlRuntime } from '../../../src/host/data-sources/mysql/runtime.mjs'
import * as mysqlRuntimeModule from '../../../src/host/data-sources/mysql/runtime.mjs'
import * as oracleRuntimeModule from '../../../src/host/data-sources/oracle/runtime.mjs'
import * as redisRuntimeModule from '../../../src/host/data-sources/redis/runtime.mjs'
import { normalizeKafkaConfig, kafkaFingerprint, kafkaWorkerConfig } from '../../../src/host/data-sources/kafka/connection.mjs'
import { normalizeLegacyStoredSettings } from '../../../src/host/data-sources/stored-config.ts'
import { connectionInput } from '../../support/connection.mjs'
import { mockHostModule } from '../../fixtures/source-module-host.ts'
import { createKnowledgePolicyRegistry } from '../../../src/host/knowledge-policy-registry.ts'
import { createClientModuleRegistry } from '../../../src/client/data-sources/registry-core.ts'

// ---- data-source-registry.test.mjs ----
{
test('SQL static capability projections retain dialect values and intentional omissions', () => {
  const dialects = {
    mysql: ['preserve', true, 65535, true, true, false, true],
    'oceanbase-mysql': ['preserve', true, 65535, false, true, false, true],
    oracle: ['upper', true, 65535, true, false, true, false],
    'oceanbase-oracle': ['upper', true, 65535, false, false, true, false],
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
  assert.deepEqual(mysql.actions, ['catalog', 'table-stats', 'query', 'manual-query', 'browse', 'maintenance', 'sql-dump'])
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
}

// ---- source-connection-config.test.mjs ----
{
test('legacy SQL settings without locks or notes stay loadable with the old shape', () => {
  const input = connectionInput()
  const stored = normalizeLegacyStoredSettings({ ...input, password: '' })
  assert.equal(stored.host, input.host)
  assert.equal(stored.port, input.port)
  assert.equal(stored.database, input.database)
  assert.equal('tableLocks' in stored, false)
  assert.equal('tableNotes' in stored, false)
})

test('Kafka brokers are bounded, canonical and part of the identity', () => {
  const input = normalizeKafkaConfig({ brokers: ['B.example:9092', 'b.example:9092', '[::1]:9093'], saslMechanism: 'none' })
  assert.deepEqual(input.brokers, ['[::1]:9093', 'b.example:9092'])
  assert.equal(kafkaFingerprint({ ...input, brokers: [...input.brokers].reverse() }), kafkaFingerprint(input))
  assert.throws(() => normalizeKafkaConfig({ brokers: [] }), /Broker/)
  assert.throws(() => normalizeKafkaConfig({ brokers: ['a:0'] }), /Broker/)
  assert.throws(() => normalizeKafkaConfig({ brokers: ['a:9092'], saslMechanism: 'oauth' }), /认证机制/)
})

test('Kafka readOnly lock survives normalization only when explicitly enabled', () => {
  const base = { brokers: ['a:9092'], saslMechanism: 'none' }
  assert.equal('readOnly' in normalizeKafkaConfig(base), false)
  assert.equal(normalizeKafkaConfig({ ...base, readOnly: true }).readOnly, true)
})

test('Kafka PLAIN may omit TLS and credentials never enter fingerprint', () => {
  const plaintext = normalizeKafkaConfig({ brokers: ['a:9092'], saslMechanism: 'plain', username: 'u', password: 'secret' })
  assert.equal(plaintext.tls, false)
  const plainWorker = kafkaWorkerConfig(plaintext)
  assert.equal(plainWorker.sasl.mechanism, 'plain')
  assert.equal(plainWorker.ssl, undefined)
  const config = normalizeKafkaConfig({ brokers: ['a:9092'], tls: true, saslMechanism: 'plain', username: 'u', password: 'secret' })
  const changed = { ...config, password: 'different' }
  assert.equal(kafkaFingerprint(config), kafkaFingerprint(changed))
  const worker = kafkaWorkerConfig(config)
  assert.equal(worker.sasl.password, 'secret')
  assert.equal(worker.ssl.rejectUnauthorized, true)
  assert.equal(worker.allowAutoTopicCreation, false)
})
}

// ---- source-module-contract.test.mjs ----
{
test('registries validate isolated source contracts; full workflow uses source-module UI acceptance', async () => {
  const ids = ['mock-source']
  const client = createClientSourceRegistry([{
    id: 'mock-source', displayName: 'Mock', connection: {
      validateConnectionTarget: database => { if (!database) throw new Error('target required') },
      connectionExtras: () => ({}), connectionFingerprintSuffix: () => ['mock'],
    },
  }], ids)
  const host = createHostModuleRegistry([{ ...mockHostModule, explorer: { id: 'mock-source', list: async () => ({ sourceId: 'mock-source', nodes: [{ ref: 'item:1', title: 'Item', kind: 'item', hasChildren: false }], complete: true }), read: mockHostModule.explorer.read }, knowledge: { id: 'mock-source', dispatch: (_store, connectionId, body) => ({ connectionId, text: body.text }) } }], ids)
  const modules = createClientModuleRegistry([{
    id: 'mock-source', descriptor: { id: 'mock-source' }, connection: { id: 'mock-source',createInput(){},showCredentials(){},fields:input=>input.database },
    history: { id: 'mock-source', renderText: record => record.text,
      resultEnvelope: (_record, payload) => ({ sourceId: 'mock-source', kind: 'document', status: 'succeeded', truncated: false, payload }),
      renderResult: envelope => envelope.payload.value },
  }], ids)
  const knowledgePolicy = createKnowledgePolicyRegistry([{ id: 'mock-source', analyze: text => ({ fingerprint: `mock:${text}`, operation: 'READ', risk: 'readonly', semantic: false }) }], ids)

  client.get('mock-source').connection.validateConnectionTarget('database')
  assert.equal(modules.get('mock-source').connection.fields({ database: 'database' }), 'database')
  const page = await host.get('mock-source').explorer.list({}, {})
  assert.equal((await host.get('mock-source').explorer.read({request: async () => ({value:1})}, { ref: page.nodes[0].ref })).value, 1)
  const history = modules.get('mock-source').history
  const envelope = history.resultEnvelope({}, { value: 1 })
  assert.equal(history.renderResult(envelope), 1)
  assert.deepEqual(host.get('mock-source').knowledge.dispatch({}, 'connection-1', { text: 'READ item' }), { connectionId: 'connection-1', text: 'READ item' })
  assert.equal(knowledgePolicy.get('mock-source').analyze('READ item').fingerprint, 'mock:READ item')
  for (const registry of [client, host, modules, knowledgePolicy]) assert.throws(() => registry.get('unknown'), /不支持/)
})

test('combined modules reject incomplete capabilities and unknown IDs', () => {
  const clientModule = { id: 'mysql', descriptor: { id: 'mysql' }, connection: { id: 'mysql',createInput(){},showCredentials(){},fields(){} },
    history: { id: 'mysql', renderText() {}, resultEnvelope() {}, renderResult() {} } }
  const client = createClientModuleRegistry([clientModule], ['mysql'])
  assert.equal(client.get('mysql'), clientModule)
  assert.throws(() => client.get('unknown'), /不支持/)
  assert.equal(createClientModuleRegistry([{ ...clientModule, history: undefined }], ['mysql']).get('mysql').history, undefined)
  assert.throws(() => createClientModuleRegistry([{ ...clientModule, history: {} }], ['mysql']), /不完整/)
  assert.throws(() => createClientModuleRegistry([{ ...clientModule, tree: { render: 'bad' } }], ['mysql']), /不完整/)
  assert.throws(() => createClientModuleRegistry([clientModule, clientModule], ['mysql']), /重复/)
  const hostModule = { id: 'mysql', runtime: mysqlRuntime, connection: { validate() {}, fingerprint() {}, normalizeStoredSettings() {} },
    explorer: { list() {}, read() {} }, knowledge: { dispatch() {} },
    execution: { mode: 'standard-text', prepareText() {}, normalizeContext() {}, authorize() {} } }
  assert.throws(()=>createClientModuleRegistry([{...clientModule,tree:{}}],['mysql']),/不完整/)
  assert.throws(()=>createHostModuleRegistry([{...hostModule,runtime:{id:'mysql'}}],['mysql']),/不完整/)
  const host = createHostModuleRegistry([hostModule], ['mysql'])
  assert.equal(host.get('mysql'), hostModule)
  assert.throws(() => host.get('unknown'), /不支持/)
  assert.equal(createHostModuleRegistry([{ ...hostModule, knowledge: undefined }], ['mysql']).get('mysql').knowledge, undefined)
  assert.throws(() => createHostModuleRegistry([{ ...hostModule, knowledge: {} }], ['mysql']), /不完整/)
  assert.throws(() => createHostModuleRegistry([{ ...hostModule, native: {} }], ['mysql']), /不完整/)
  const nativeExplorer = { ...hostModule.explorer, nativeActions: ['missing'] }
  assert.throws(() => createHostModuleRegistry([{ ...hostModule, explorer: nativeExplorer, native: () => ({}) }], ['mysql']), /不完整/)
  assert.throws(() => createHostModuleRegistry([{ ...hostModule, explorer: { ...nativeExplorer, nativeActions: ['catalog'] } }], ['mysql']), /不完整/)
  assert.throws(() => createHostModuleRegistry([{ ...hostModule, connection: { ...hostModule.connection, normalizeStoredSettings: undefined } }], ['mysql']), /不完整/)
  const standard = { ...hostModule, execution: { mode: 'standard-text', prepareText() {}, normalizeContext() {}, authorize() {} } }
  assert.equal(createHostModuleRegistry([standard], ['mysql']).get('mysql'), standard)
  for (const missing of ['prepareText', 'normalizeContext', 'authorize']) assert.throws(() => createHostModuleRegistry([{ ...standard, execution: { ...standard.execution, [missing]: undefined } }], ['mysql']), /不完整/)
  assert.throws(() => createHostModuleRegistry([{ ...standard, execution: { mode: 'legacy-adapter' } }], ['mysql']), /不完整/)
  assert.throws(() => createHostModuleRegistry([standard, standard], ['mysql']), /重复/)
})
}
