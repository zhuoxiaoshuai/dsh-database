import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf, OWNER, createMixedWorksetSurface, mixedWorksetFixture } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'
import { describeWorksetTarget, worksetTargets, resolveWorksetTarget } from '../../../src/host/workset-capabilities.ts'
import { DEFAULT_QUERY_ROW_LIMIT, SQL_CATALOG_MAX_OFFSET } from '../../../src/shared/limits.ts'
import { createV2PlanGuard } from '../../../src/host/ai-v2-plan.ts'
import { databaseWorksetPlanProvider, databaseWorksetPlanSource } from '../../../src/host/database-workset-plan.ts'

// ---- ai-v2-template-origin-sources.test.mjs ----
{
/**
 * Redis / Kafka 经验来源。
 *
 * 命令经验存在 `getKnowledge(sourceId, id, connectionId)` 里，SQL 模板存在 `get` 里。
 * v2 不能再拿 SQL 存储判断来源，否则连接专属命令经验会被误标成 global。
 */

function knowledgeOf(overrides = {}) {
  return {
    id: 'k-1', title: '命令经验', summary: '', tags: [], sourceId: 'redis', text: 'GET order:1',
    version: 1, familyId: 'fam-k', connectionId: 'redis-a', analysis: {}, ...overrides,
  }
}

function templatesOf(item, calls) {
  return {
    list: () => [],
    libraryCount: () => 0,
    getTidy: () => undefined,
    get: (id, published) => { calls.push(['get', id, published]); return undefined },
    search: () => [],
    searchKnowledge: () => [],
    getKnowledge: (sourceId, id, connectionId) => {
      calls.push(['getKnowledge', sourceId, id, connectionId])
      return item.sourceId === sourceId && item.id === id && item.connectionId === connectionId ? item : undefined
    },
    clusterKnowledge: () => [],
    clusterPublished: () => [],
    publishFromSql: () => undefined,
    proposeTidy: () => undefined,
    publishKnowledge: () => undefined,
  }
}

function surfaceOf(item) {
  const calls = []
  const control = createControlledService({
    connections: [
      connectionOf({ id: 'redis-a', name: '缓存 A', dialect: 'redis', generation: 'gen-r' }),
      connectionOf({ id: 'redis-b', name: '缓存 B', dialect: 'redis', generation: 'gen-r2' }),
      connectionOf({ id: 'kafka-a', name: '消息 A', dialect: 'kafka', generation: 'gen-k' }),
    ],
    templates: templatesOf(item, calls),
  })
  return { control, calls, surface: createSurface({ service: control.service, extras: [registerV2CandidateTools] }) }
}

test('should mark a Redis knowledge entry with its real connection origin', async () => {
  const { calls, surface } = surfaceOf(knowledgeOf())

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'k-1', target: 'redis-a' })

  assert.equal(receipt.ok !== false, true, JSON.stringify(receipt))
  assert.equal(receipt.origin, 'connection', '连接专属命令经验不能标成 global')
  assert.equal(receipt.originConnectionId, 'redis-a')
  assert.equal(receipt.sourceId, 'redis')
  assert.equal(calls.some(call => call[0] === 'get'), false, '不能再用 SQL 模板存储判断来源')
})

test('should mark a Kafka knowledge entry with its real connection origin', async () => {
  const { surface } = surfaceOf(knowledgeOf({ id: 'k-2', sourceId: 'kafka', connectionId: 'kafka-a', text: 'PEEK orders' }))

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'k-2', target: 'kafka-a' })

  assert.equal(receipt.ok !== false, true, JSON.stringify(receipt))
  assert.equal(receipt.origin, 'connection')
  assert.equal(receipt.originConnectionId, 'kafka-a')
  assert.equal(receipt.sourceId, 'kafka')
})

test('should not report a Redis entry read with another connection as global', async () => {
  const { surface } = surfaceOf(knowledgeOf())

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'k-1', target: 'redis-b' })

  assert.equal(receipt.ok, false)
  assert.notEqual(receipt.origin, 'global')
})

test('should keep SQL templates on the SQL template store', async () => {
  const calls = []
  const sqlTemplate = {
    id: 'tpl-a', title: 'SQL 模板', summary: '', tags: [], dialect: 'mysql',
    originalSql: 'SELECT 1', features: { operation: 'SELECT', tables: [], risk: 'low' }, version: 1, familyId: 'fam-s', connectionId: 'sql-a',
  }
  const templates = {
    ...templatesOf(knowledgeOf(), calls),
    get: (id, published) => { calls.push(['get', id, published]); return id === 'tpl-a' ? sqlTemplate : undefined },
    getKnowledge: (sourceId, id, connectionId) => { calls.push(['getKnowledge', sourceId, id, connectionId]); return undefined },
  }
  const control = createControlledService({
    connections: [connectionOf({ id: 'redis-a', name: '缓存 A', dialect: 'redis', generation: 'gen-r' })],
    templates,
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'tpl-a' })

  assert.equal(receipt.origin, 'connection')
  assert.equal(receipt.originConnectionId, 'sql-a')
  assert.equal(calls.some(call => call[0] === 'get'), true)
  assert.equal(calls.some(call => call[0] === 'getKnowledge'), false, 'SQL 模板不得去命令经验库找')
})
}

// ---- ai-v2-template-origin.test.mjs ----
{
/**
 * 经验库归属。
 *
 * 模板可能属于某条连接，也可能是全局条目；不能因为调用方指定了 A 就把 B 的模板标成 A。
 * 环境筛选必须真的生效，做不到时明确拒绝，不静默忽略。
 */

const templateB = {
  id: 'tpl-b', title: 'B 的模板', summary: '', tags: [], dialect: 'mysql',
  originalSql: 'SELECT 1', features: { operation: 'SELECT', tables: [], risk: 'low' }, version: 1, familyId: 'fam-b', connectionId: 'sql-b',
}

function templatesOf(item) {
  const calls = []
  const base = {
    list: () => [], libraryCount: () => 0, getTidy: () => undefined,
    get: (id, published) => { calls.push(['get', id, published]); return item },
    search: (query, dialect, connectionId) => { calls.push(['search', query, dialect, connectionId]); return [] },
    searchKnowledge: () => [], getKnowledge: () => undefined,
    clusterKnowledge: () => [], clusterPublished: () => [],
    publishFromSql: () => undefined, proposeTidy: () => undefined, publishKnowledge: () => undefined,
  }
  return { templates: base, calls }
}

function surfaceOf(item) {
  const { templates, calls } = templatesOf(item)
  const control = createControlledService({
    connections: [
      connectionOf({ id: 'sql-a', name: 'A 库', generation: 'gen-a' }),
      connectionOf({ id: 'sql-b', name: 'B 库', generation: 'gen-b' }),
    ],
    templates,
  })
  return { control, calls, surface: createSurface({ service: control.service, extras: [registerV2CandidateTools] }) }
}

test('should reject a template that belongs to another connection', async () => {
  const { control, surface } = surfaceOf(templateB)

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'tpl-b', target: 'sql-a' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'TEMPLATE_ORIGIN_MISMATCH')
  assert.equal(receipt.originConnectionId, 'sql-b')
  assert.deepEqual(control.dispatch, [], '归属不符时零登录零派发')
})

test('should accept a template when the target owns it', async () => {
  const { surface } = surfaceOf(templateB)

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'tpl-b', target: 'sql-b' })

  assert.equal(receipt.ok, undefined)
  assert.equal(receipt.origin, 'connection')
  assert.equal(receipt.target.connectionId, 'sql-b')
})

test('should mark the real origin instead of inventing a target', async () => {
  const { surface } = surfaceOf(templateB)

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'tpl-b' })

  assert.equal(receipt.origin, 'connection')
  assert.equal(receipt.originConnectionId, 'sql-b')
  assert.equal('target' in receipt, false, '没有解析目标时不得标注 target')
})

test('should mark a template without an owner as global', async () => {
  const { surface } = surfaceOf({ ...templateB, connectionId: undefined })

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'tpl-b' })

  assert.equal(receipt.origin, 'global')
})

test('should reject environment-only search when it cannot be applied', async () => {
  const { control, calls, surface } = surfaceOf(templateB)

  const receipt = await surface.invoke('db_templates', { action: 'search', environment: 'sit' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'UNSUPPORTED_SCOPE')
  assert.deepEqual(calls, [], '拒绝时不得查库')
  assert.deepEqual(control.dispatch, [])
})

test('should pass the resolved connection to search when environment is used with a target', async () => {
  const { calls, surface } = surfaceOf(templateB)

  const receipt = await surface.invoke('db_templates', { action: 'search', query: '订单', environment: 'sit', target: 'sql-a' })

  assert.equal(receipt.ok, undefined)
  assert.deepEqual(calls.find(entry => entry[0] === 'search'), ['search', '订单', 'mysql', 'sql-a'])
})
}

// ---- ai-v2-workset-target.test.mjs ----
{
/**
 * 方案在场时的连接解析。
 *
 * 工作集方案**不限定连接**：所有本地连接都可选，方案只补业务字段默认值。
 * 因此这里锁定的都是「连接怎么被唯一确定」的规则：按 family 收窄、按 environment 求交、
 * 同名必须拒绝猜、显式条件冲突要报出来、方案默认值只补不覆盖。
 * 所有断言都落在**实际派发参数**与回执上，而不是只调解析函数。
 */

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
}

// ---- workset-capabilities.test.mjs ----
{
/**
 * 工作集能力（数据库侧）：目标列表、目标描述、统一解析。
 *
 * 约束：
 * - 打开目标列表不登录、不加载工作台或执行记录；
 * - 工具与资源种类从注册清单派生，不另维护影子表；
 * - 解析复用方案第 4 节的 `resolveV2Target`，多候选不猜。
 */

function serviceOf(options = {}) {
  const control = createControlledService({
    connections: [
      connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' }),
      connectionOf({ id: 'redis-b', name: '订单缓存', dialect: 'redis', generation: 'gen-b', database: '2' }),
      connectionOf({ id: 'kafka-c', name: '订单消息', dialect: 'kafka', generation: 'gen-c' }),
      connectionOf({ id: 'nacos-d', name: '订单配置', dialect: 'nacos', generation: 'gen-d' }),
    ],
    ...options,
  })
  return control
}

test('should list every local target without login when the workset asks for targets', () => {
  const control = serviceOf()

  const targets = worksetTargets(control.service)

  assert.deepEqual(targets.map(item => item.id), ['sql-a', 'redis-b', 'kafka-c', 'nacos-d'])
  assert.deepEqual(targets.map(item => item.kind), ['database', 'cache', 'messages', 'config'])
  assert.deepEqual(targets.map(item => item.family), ['sql', 'redis', 'kafka', 'nacos'])
  assert.deepEqual(targets.map(item => item.label), ['订单库', '订单缓存', '订单消息', '订单配置'])
  assert.deepEqual(control.dispatch, [], '打开目标列表不得登录或派发业务请求')
})

test('should keep online, generation and read-only facts visible when targets are listed', () => {
  const control = serviceOf()
  const offline = { ...control.connections[0], live: false }
  control.connections[0] = offline
  const readOnly = { ...control.connections[1], environment: 'uat', readOnly: true }
  control.connections[1] = readOnly

  const [sql, redis] = worksetTargets(control.service)

  assert.equal(sql.live, false)
  assert.equal(sql.generation, undefined, '离线目标不暴露旧代次')
  assert.equal(sql.aiWritable, false)
  assert.equal(redis.aiWritable, false, 'UAT 只读连接不可由 AI 写入')
  assert.equal(redis.environment, 'uat')
})

test('should not guess children when no cache reader is provided', () => {
  const control = serviceOf()

  const [sql] = worksetTargets(control.service)

  assert.deepEqual(sql.children, [])
  assert.equal(sql.childrenSource, 'not-loaded')
  assert.deepEqual(control.dispatch, [], '没有缓存读取器时不得为了子项去登录或查目录')
})

test('should use the provided child reader exactly once when targets are listed', () => {
  const control = serviceOf()
  const calls = []

  const targets = worksetTargets(control.service, {
    childrenOf: item => {
      calls.push(item.id)
      return item.family === 'sql' ? [{ id: 'order_db', label: 'order_db', kind: 'schema' }] : []
    },
  })

  assert.deepEqual(calls, ['sql-a', 'redis-b', 'kafka-c', 'nacos-d'])
  assert.deepEqual(targets[0].children, [{ id: 'order_db', label: 'order_db', kind: 'schema' }])
  assert.equal(targets[0].childrenSource, 'cache')
  assert.deepEqual(control.dispatch, [], '子项来自缓存，不应触发登录')
})

test('should describe only the tools that support the target family', () => {
  const control = serviceOf()

  const sql = describeWorksetTarget(control.service, 'sql-a')
  const redis = describeWorksetTarget(control.service, 'redis-b')
  const kafka = describeWorksetTarget(control.service, 'kafka-c')
  const nacos = describeWorksetTarget(control.service, 'nacos-d')

  assert.deepEqual(sql.tools, ['db_status', 'db_list', 'db_describe', 'db_read', 'db_execute', 'db_editor', 'db_history', 'db_templates'])
  assert.deepEqual(redis.tools, ['db_status', 'db_list', 'db_read', 'db_execute', 'db_history', 'db_templates'])
  assert.deepEqual(kafka.tools, ['db_status', 'db_list', 'db_describe', 'db_read', 'db_history', 'db_templates', 'kafka_scan', 'kafka_produce', 'kafka_tombstone', 'kafka_create_topic', 'kafka_set_group_offsets'])
  assert.deepEqual(nacos.tools, ['db_status', 'db_list', 'db_describe', 'db_read', 'db_history', 'nacos_config_write'])
  for (const item of [sql, redis, kafka, nacos]) assert.equal(item.tools.includes('db_import'), false, '导入不按目标核对，不应出现在目标级建议里')
})

test('should derive resource kinds from the same table as dispatch when describing a target', () => {
  const control = serviceOf()

  const sql = describeWorksetTarget(control.service, 'sql-a')
  const kafka = describeWorksetTarget(control.service, 'kafka-c')
  const nacos = describeWorksetTarget(control.service, 'nacos-d')

  assert.deepEqual(sql.kinds.db_list, ['schema', 'table'])
  assert.deepEqual(sql.kinds.db_execute, ['command'])
  assert.deepEqual(kafka.kinds.db_list, ['topic', 'group'])
  assert.deepEqual(kafka.kinds.db_describe, ['topic', 'group'])
  assert.deepEqual(kafka.kinds.db_read, ['topic'])
  assert.deepEqual(nacos.kinds.db_list, ['namespace', 'config', 'config_version', 'service'])
  assert.equal(nacos.kinds.db_execute, undefined, 'Nacos 没有执行入口')
})

test('should publish the shared limits instead of a private copy when describing SQL', () => {
  const control = serviceOf()

  const sql = describeWorksetTarget(control.service, 'sql-a')

  assert.equal(sql.limits.readRows, DEFAULT_QUERY_ROW_LIMIT)
  assert.equal(sql.limits.catalogOffsetMax, SQL_CATALOG_MAX_OFFSET)
  assert.equal(sql.limits.scope, 'sql')
  assert.equal(describeWorksetTarget(control.service, 'redis-b').limits.scope, 'source-adapters')
})

test('should report unsupported capabilities instead of pretending they exist', () => {
  const control = serviceOf()

  const redis = describeWorksetTarget(control.service, 'redis-b')
  const nacos = describeWorksetTarget(control.service, 'nacos-d')

  assert.ok(redis.unsupported.includes('describe-key'), 'Redis 没有独立元数据动作')
  assert.ok(redis.unsupported.includes('select-database'), 'Redis 不支持指定逻辑 DB')
  assert.ok(nacos.unsupported.includes('write-instance'), 'Nacos 不扩展实例写入')
})

test('should reject unknown targets with a structured failure when describing', () => {
  const control = serviceOf()

  const missing = describeWorksetTarget(control.service, 'nope')

  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'TARGET_NOT_FOUND')
  assert.deepEqual(control.dispatch, [])
})

test('should resolve an explicit target once and keep its source when the workset asks', () => {
  const control = serviceOf()

  const resolved = resolveWorksetTarget({ refs: control.service.refs(), family: 'sql', target: '订单库' })

  assert.equal(resolved.ok, true)
  assert.equal(resolved.connection.id, 'sql-a')
  assert.equal(resolved.source, 'explicit')
})

test('should return ambiguity instead of picking the first live target when resolving', () => {
  const control = createControlledService({
    connections: [
      connectionOf({ id: 'sql-a', generation: 'gen-a' }),
      connectionOf({ id: 'sql-b', name: '备用库', generation: 'gen-b' }),
    ],
  })

  const resolved = resolveWorksetTarget({ refs: control.service.refs(), family: 'sql' })

  assert.equal(resolved.ok, false)
  assert.equal(resolved.receipt.code, 'AMBIGUOUS_TARGET')
  assert.equal(resolved.receipt.candidateCount, 2)
})
}

// ---- workset-host-plan.test.mjs ----
{
/**
 * 真实宿主接缝：`worksetPlans` + 真实 `databaseWorksetPlanProvider`。
 *
 * 与 `ai-v2-workset-*.test.mjs` 的分工：那两份用 `plans` 替身提供器，只能证明「方案形状可用」；
 * 这里用**真实** provider（读假 ctx 的 `worksetPlans` / `worksetEntries`）走真实注册包装层，
 * 证明生产形状（`{revision, environment:{id}, injectedTools, entries:[{plugin, hint, fields}]}`）
 * 真的能把条目 `fields` 落成默认 schema 与上限——但**不限定连接**。
 */

const business = control => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
const queries = control => business(control).filter(record => record.method === 'runSharedQuery')

/** 假宿主 ctx：只实现两个服务位，读取形状与真实 Workset 一致（返回结构化副本）。 */
function hostContext({ plans, entries }) {
  return {
    get(name, fallback) {
      if (name === 'worksetPlans') {
        if (plans === undefined) return fallback
        return { read: sessionId => (plans[sessionId] === undefined ? undefined : structuredClone(plans[sessionId])) }
      }
      if (name === 'worksetEntries') return entries === undefined ? fallback : entries
      return fallback
    },
  }
}

/** 真实方案数据：生产形状，不是插件内部的 WorksetPlan。 */
function hostPlan({ entries, environmentId = 'local', revision = 4 }) {
  return { revision, environment: { id: environmentId }, injectedTools: ['db_read', 'db_execute'], entries }
}

const dbEntry = (fields) => [
  { plugin: 'dsh-db-suite', hint: '只查询', ...(fields === undefined ? {} : { fields }) },
]

function surfaceOf({ plan, connections } = {}) {
  const control = createControlledService({
    connections: connections ?? [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' })],
  })
  const entries = { register: () => () => {} }
  const plans = plan === undefined ? undefined : { [OWNER]: plan }
  const ctx = hostContext({ plans, entries })
  const planSource = databaseWorksetPlanSource(ctx)
  const provider = databaseWorksetPlanProvider(ctx)
  const surface = createSurface({
    service: control.service,
    extras: [registerV2CandidateTools],
    v1: false,
    planFor: provider,
    planSource,
  })
  return { control, surface, planSource, entries }
}

test('should take the read limit and default schema from the plan fields', async () => {
  // Arrange：真实方案只给了 fields，默认 schema 与上限都来自业务字段。
  const { control, surface } = surfaceOf({ plan: hostPlan({ entries: dbEntry({ schema: 'shop', limit: 100 }) }) })

  // Act
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders' })

  // Assert
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.equal(queries(control).length, 1)
  assert.equal(queries(control)[0].schema, 'shop', '派发必须带上方案字段默认 schema')
  assert.equal(queries(control)[0].limit, 100, '派发上限必须来自 fields.limit')
  assert.equal(receipt.defaultsSource, 'workset')
})

test('should let an explicit schema win over the plan default', async () => {
  const { control, surface } = surfaceOf({ plan: hostPlan({ entries: dbEntry({ schema: 'shop' }) }) })

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', schema: 'app' })

  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.equal(queries(control)[0].schema, 'app')
  assert.equal(receipt.defaultsSource, 'none', '显式给值时没有用到默认值')
})

test('should allow db_execute to inherit the plan default schema', async () => {
  // Arrange：方案字段给了默认库，执行入口可以省略 schema。
  const { control, surface } = surfaceOf({ plan: hostPlan({ entries: dbEntry({ schema: 'shop' }) }) })

  // Act
  const receipt = await surface.invoke('db_execute', { kind: 'command', command: 'UPDATE orders SET status = 1', connectionId: 'sql-a' })

  // Assert
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.equal(queries(control).length, 1, '写入口必须真的派发一次')
  assert.equal(queries(control)[0].schema, 'shop', '方案字段默认库必须落到执行参数')
  assert.match(String(queries(control)[0].sql), /UPDATE orders SET status = 1/)
})

test('should not restrict connections to anything named in the plan', async () => {
  // Arrange：方案条目里没有任何连接信息，本地却有两个 SQL 连接。
  const { control, surface } = surfaceOf({
    plan: hostPlan({ entries: dbEntry({ schema: 'shop' }) }),
    connections: [
      connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' }),
      connectionOf({ id: 'sql-b', name: '报表库', generation: 'gen-b', database: 'report_db' }),
    ],
  })

  // Act：指向第二个连接
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', connectionId: 'sql-b' })

  // Assert：方案不参与连接选择
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.equal(queries(control).length, 1)
  assert.equal(queries(control)[0].connectionId, 'sql-b')
})

test('should run without a plan when only worksetEntries exists', async () => {
  // Arrange：旧版 Workset 只有 entries，没有 worksetPlans。
  const { control, surface, planSource } = surfaceOf()

  // Act
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', connectionId: 'sql-a' })
  const status = await surface.invoke('db_status', {})

  // Assert：不抛错、按无方案运行、零额外派发
  assert.equal(planSource, 'entries-only')
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.equal(queries(control).length, 1)
  assert.equal(status.workset, 'entries-only')
  assert.match(String(status.worksetNotice), /工作集已安装但当前版本不提供方案读取/)
})

test('should report plan fields in db_status without narrowing the connection list', async () => {
  const { surface } = surfaceOf({
    plan: hostPlan({ entries: dbEntry({ schema: 'shop', limit: 100 }) }),
    connections: [
      connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' }),
      connectionOf({ id: 'sql-b', name: '报表库', generation: 'gen-b', database: 'report_db' }),
    ],
  })

  const status = await surface.invoke('db_status', {})

  assert.equal(status.workset, 'active')
  const ids = (status.targets ?? status.entries ?? []).map(item => item.connectionId ?? item.id)
  assert.deepEqual(ids.sort(), ['sql-a', 'sql-b'], '方案不再筛掉方案外连接')
  const sqlA = (status.targets ?? status.entries ?? []).find(item => (item.connectionId ?? item.id) === 'sql-a')
  assert.equal(sqlA.planDefaults.schema, 'shop')
  assert.equal(sqlA.planDefaults.limit, 100)
})

test('should refuse a plan whose environment is not local with a structured receipt', async () => {
  // Arrange：方案环境不是本机。
  const { control, surface } = surfaceOf({ plan: hostPlan({ entries: dbEntry({ schema: 'shop' }), environmentId: 'staging' }) })

  // Act
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders' })

  // Assert：可归类、派发前、零发射，且不再自指 db_status
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, 'WORKSET_PLAN_UNAVAILABLE')
  assert.equal(receipt.category, 'permission-denied')
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(receipt.retryable, false)
  assert.deepEqual(receipt.next, [])
  assert.equal(business(control).length, 0, '零派发')
})

test('should turn a plan provider error in the guard into a structured receipt', () => {
  // Arrange：提供器在等待（登录/审批）后复核时抛方案错误。
  const guard = createV2PlanGuard({
    plan: { sessionId: OWNER, revision: 9 },
    connectionId: 'sql-a',
    current() { throw Object.assign(new Error('当前工作集方案不允许在本机派发数据库工具。'), { code: 'WORKSET_PLAN_UNAVAILABLE' }) },
    refs: () => [connectionOf({ id: 'sql-a', generation: 'gen-a' })],
  })

  // Act
  const receipt = guard.check()

  // Assert：裸 Error 不得逃逸成 execution-failed
  assert.equal(receipt.code, 'WORKSET_PLAN_UNAVAILABLE')
  assert.equal(receipt.category, 'permission-denied')
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.deepEqual(receipt.next, [])
  assert.throws(() => guard.assertCurrent(), error => error.code === 'WORKSET_PLAN_UNAVAILABLE' && error.effect === 'none')
})
}
