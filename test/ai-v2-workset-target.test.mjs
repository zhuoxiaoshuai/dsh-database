/**
 * F6-03 · 方案在场时的连接解析（T01–T12）。
 *
 * 工作集方案**不限定连接**：所有本地连接都可选，方案只补业务字段默认值。
 * 因此这里锁定的都是「连接怎么被唯一确定」的规则：按 family 收窄、按 environment 求交、
 * 同名必须拒绝猜、显式条件冲突要报出来、方案默认值只补不覆盖。
 * 所有断言都落在**实际派发参数**与回执上，而不是只调解析函数。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { OWNER, createMixedWorksetSurface, createSurface, createControlledService, connectionOf, mixedWorksetFixture } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'
import { describeWorksetTarget } from '../src/host/workset-capabilities.ts'

const business = control => control.dispatch.filter(record => record.method !== 'ensureAiConnection')

test('should pick redis-a when a key read omits the target', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const receipt = await surface.invoke('db_read', { kind: 'key', name: 'order:1' })

  const reads = business(control).filter(record => record.method === 'executeRedisReadTool')
  assert.equal(reads.length, 1, JSON.stringify(receipt))
  assert.equal(reads[0].connectionId, 'redis-a')
  assert.equal(receipt.target.connectionId, 'redis-a')
})

test('should pick kafka-a when a topic read omits the target', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const receipt = await surface.invoke('db_read', { kind: 'topic', name: 'order-events', partition: 0, from: 'BEGINNING' })

  const sent = business(control).filter(record => record.method === 'executeText')
  assert.equal(sent.length, 1, JSON.stringify(receipt))
  assert.equal(sent[0].connectionId, 'kafka-a')
  assert.match(sent[0].text, /PEEK "order-events" PARTITION 0 FROM BEGINNING LIMIT 20/, 'Kafka 用来源默认条数，方案不额外放大')
})

test('should pick nacos-a when a config read omits the target', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const receipt = await surface.invoke('db_read', { kind: 'config', name: 'order.yaml' })

  const native = business(control).filter(record => record.method === 'sourceNative')
  assert.equal(native.length, 1, JSON.stringify(receipt))
  assert.equal(native[0].connectionId, 'nacos-a')
})

test('should ask for connectionId when a table list matches several SQL connections', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const receipt = await surface.invoke('db_list', { kind: 'table' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'AMBIGUOUS_TARGET')
  assert.equal(receipt.candidateCount, 3)
  assert.deepEqual(receipt.candidates.map(item => item.connectionId), ['sql-a', 'sql-b', 'sql-c'])
  assert.deepEqual(business(control), [], '多候选必须零登录、零派发')
})

test('should select sql-b when a table list asks for environment uat', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const receipt = await surface.invoke('db_list', { kind: 'table', environment: 'uat' })

  const catalog = business(control).filter(record => record.method === 'executeCatalogTool')
  assert.equal(catalog.length, 1, JSON.stringify(receipt))
  assert.equal(catalog[0].connectionId, 'sql-b')
  assert.equal(catalog[0].input.kind, 'tables')
})

test('should select sql-b when a table describe asks for environment uat', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const receipt = await surface.invoke('db_describe', { kind: 'table', name: 'orders', environment: 'uat' })

  const catalog = business(control).filter(record => record.method === 'executeCatalogTool')
  assert.equal(catalog.length, 1, JSON.stringify(receipt))
  assert.equal(catalog[0].connectionId, 'sql-b')
})

test('should refuse to guess when two connections share a name', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', target: '订单数据库' })

  assert.equal(receipt.code, 'AMBIGUOUS_TARGET', JSON.stringify(receipt))
  assert.equal(receipt.candidateCount, 2)
  assert.deepEqual(receipt.candidates.map(item => item.connectionId), ['sql-a', 'sql-b'])
  assert.deepEqual(business(control), [])
})

test('should pick the same-named connection by environment instead of calling it ambiguous', async () => {
  const sit = createMixedWorksetSurface()
  const uat = createMixedWorksetSurface()

  const sitReceipt = await sit.surface.invoke('db_read', { kind: 'table', name: 'orders', target: '订单数据库', environment: 'sit' })
  const uatReceipt = await uat.surface.invoke('db_read', { kind: 'table', name: 'orders', target: '订单数据库', environment: 'uat' })

  const sitSql = business(sit.control).filter(record => record.method === 'runSharedQuery')
  const uatSql = business(uat.control).filter(record => record.method === 'runSharedQuery')
  assert.equal(sitSql.length, 1, JSON.stringify(sitReceipt))
  assert.equal(sitSql[0].connectionId, 'sql-a')
  assert.equal(sitSql[0].schema, 'order_db', '没有方案 schema 字段时用连接默认库')
  assert.equal(uatSql.length, 1, JSON.stringify(uatReceipt))
  assert.equal(uatSql[0].connectionId, 'sql-b')
  assert.equal(uatSql[0].schema, 'order_uat')
})

test('should pick the same-named connection by connectionId when no environment is given', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', target: '订单数据库', connectionId: 'sql-a' })

  const sql = business(control).filter(record => record.method === 'runSharedQuery')
  assert.equal(sql.length, 1, JSON.stringify(receipt))
  assert.equal(sql[0].connectionId, 'sql-a')
})

test('should report TARGET_CONFLICT when connectionId and environment point at different connections', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', target: '订单数据库', connectionId: 'sql-a', environment: 'uat' })

  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, 'TARGET_CONFLICT', JSON.stringify(receipt))
  assert.deepEqual(business(control), [], '冲突条件不得先登录或派发')
})

test('should report CONNECTION_STALE for an expired generation', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', target: '订单数据库', environment: 'sit', generation: 'gen-old' })

  assert.equal(receipt.code, 'CONNECTION_STALE', JSON.stringify(receipt))
  assert.deepEqual(business(control), [])
})

test('should reject a non-string connectionId before choosing any candidate', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', connectionId: 42 })

  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.category, 'validation', JSON.stringify(receipt))
  assert.match(String(receipt.error), /connectionId.*string/, '不得把数字悄悄转成字符串')
  assert.deepEqual(business(control), [])
})

test('should reject a Redis connection when a SQL read points at it', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', connectionId: 'redis-a' })

  assert.equal(receipt.code, 'TARGET_CONFLICT', JSON.stringify(receipt))
  assert.match(String(receipt.error), /不是SQL数据源|不是 SQL/, '必须说明家族不符')
  assert.deepEqual(business(control), [])
})

test('should refuse to auto-select a write target when several candidates exist', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const receipt = await surface.invoke('db_execute', { command: 'UPDATE orders SET status = 1' })

  assert.equal(receipt.code, 'AMBIGUOUS_TARGET', JSON.stringify(receipt))
  assert.equal(receipt.candidateCount, 3)
  assert.equal(control.state.logins, 0)
  assert.deepEqual(business(control), [], '多个候选时写操作必须显式指定连接')
})

test('should list every local connection in db_status under a plan', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const status = await surface.invoke('db_status', { family: 'sql' })

  assert.equal(status.ok, true)
  assert.equal(status.workset, 'active')
  assert.equal(status.targetCount, 3, '方案不再筛掉连接：sql-a/sql-b/sql-c 都在')
  assert.deepEqual(status.targets.map(item => item.connectionId).sort(), ['sql-a', 'sql-b', 'sql-c'])
  // 方案默认值照样如实回报，但它是「方案条目字段」，不是某个目标的别名。
  const sqlA = status.targets.find(item => item.connectionId === 'sql-a')
  assert.equal(sqlA.planDefaults.limit, 50)
  assert.equal(sqlA.planDefaults.limitCap, 50)
  assert.equal(sqlA.alias, undefined, '工作集没有别名的概念')
  assert.deepEqual(business(control), [], '状态查询不登录、不派发')
})

test('should keep the original db_status shape when no workset plan exists', async () => {
  const { connections } = createMixedWorksetSurface()
  const control = createControlledService({ connections })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })

  const receipt = await surface.invoke('db_status', {})

  assert.equal(receipt.workset, 'none')
  assert.equal(receipt.targetCount, connections.length)
  assert.equal(receipt.targets.every(item => item.planDefaults === undefined), true)
  assert.deepEqual(business(control), [])
})

test('should mark no-plan when the workset exists but the session has no plan', async () => {
  const { connections } = createMixedWorksetSurface()
  const control = createControlledService({ connections })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false, plans: {} })

  const receipt = await surface.invoke('db_status', {})

  assert.equal(receipt.workset, 'no-plan')
  assert.equal(receipt.targetCount, connections.length)
})

test('should use the plan default Redis database when the request omits it', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const receipt = await surface.invoke('db_read', { kind: 'key', name: 'order:1' })

  const reads = business(control).filter(record => record.method === 'executeRedisReadTool')
  assert.equal(reads.length, 1)
  assert.equal(receipt.database, '2', '实际逻辑 DB 必须被回执如实写出')
})

test('should reject an explicit Redis database that differs from the plan default', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const receipt = await surface.invoke('db_read', { kind: 'key', name: 'order:1', database: '3' })

  assert.equal(receipt.code, 'TARGET_CONFLICT', JSON.stringify(receipt))
  assert.equal(receipt.planDefault, '2')
  assert.equal(receipt.rejected, 'database', '拒绝原因落在逻辑 DB 一致性上')
  assert.deepEqual(business(control), [], '不允许静默切换逻辑 DB')
})

test('should reject when the connection logical DB differs from the plan default', async () => {
  // 连接实际停在 DB 5，而方案字段默认 DB 2：不能为了符合方案悄悄切库。
  const fixture = mixedWorksetFixture()
  const shifted = fixture.connections.map(item => item.id === 'redis-a' ? { ...item, database: '5' } : item)
  const control = createControlledService({ connections: shifted })
  const surface = createSurface({
    service: control.service,
    extras: [registerV2CandidateTools],
    v1: false,
    plans: { [OWNER]: fixture.plan },
  })

  const receipt = await surface.invoke('db_read', { kind: 'key', name: 'order:1' })

  assert.equal(receipt.code, 'TARGET_CONFLICT', JSON.stringify(receipt))
  assert.equal(receipt.currentDatabase, '5')
  assert.equal(receipt.planDatabase, '2')
  assert.deepEqual(business(control), [], '不允许静默切换逻辑 DB')
})

test('should pass the plan default namespace and group into the native Nacos request', async () => {
  const { control, surface } = createMixedWorksetSurface()

  const receipt = await surface.invoke('db_read', { kind: 'config', name: 'order.yaml' })

  const native = business(control).filter(record => record.method === 'sourceNative')
  assert.equal(native.length, 1, JSON.stringify(receipt))
  assert.equal(native[0].input.namespaceId, 'dev')
  assert.equal(native[0].input.group, 'ORDER_GROUP')
  assert.equal(native[0].input.dataId, 'order.yaml')
})

test('should describe a connection without any plan input', () => {
  const fixture = mixedWorksetFixture()
  const control = createControlledService({ connections: fixture.connections })

  const sql = describeWorksetTarget(control.service, 'sql-a')
  const kafka = describeWorksetTarget(control.service, 'kafka-a')
  const redis = describeWorksetTarget(control.service, 'redis-a')

  // 描述只讲连接自己的能力：方案没有「目标」，所以这里没有任何 planDefaults。
  assert.equal(sql.ok, true)
  assert.equal('planDefaults' in sql, false)
  assert.ok(sql.tools.includes('db_read'))
  assert.deepEqual(sql.limits, { scope: 'sql', readRows: 500, catalogOffsetMax: 100000, maxStatements: 8 })
  assert.equal(kafka.kinds.db_read?.includes('topic'), true)
  assert.ok(redis.unsupported.includes('select-database'), '逻辑 DB 只能靠连接自身设置')
  assert.deepEqual(business(control), [], '描述不登录、不派发')
})