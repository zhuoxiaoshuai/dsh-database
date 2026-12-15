/**
 * A2 第二批 · 辅助入口（db_templates / db_import）与六个专属入口核对。
 *
 * 断言口径：
 * - 经验库与导入都是本地数据，解析目标后也不得登录；
 * - 已解析目标的回执与异常都要带归属（F3-01）；
 * - 非法参数、歧义目标在派发前返回结构化回执，零登录零业务派发（F3-06）；
 * - 公共入口不得扩大 Kafka/Nacos 的写动作范围。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf, describeSurface } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools, V2_TOOL_NAMES, V2_DEDICATED_TOOLS } from '../src/host/ai-tools-v2.ts'

const KNOWLEDGE_TOOLS = ['db_templates', 'db_import']

/** 可观测的经验库替身：记录每个动作，避免只断言返回体。 */
function templatesOf(overrides = {}) {
  const calls = []
  const base = {
    list: () => [],
    libraryCount: () => 0,
    getTidy: () => undefined,
    get: (id, withSql) => { calls.push(['get', id, withSql]); return undefined },
    search: (query, dialect, connectionId) => { calls.push(['search', query, dialect, connectionId]); return [] },
    searchKnowledge: (sourceId, connectionId, query) => { calls.push(['searchKnowledge', sourceId, connectionId, query]); return [] },
    getKnowledge: (sourceId, id, connectionId) => { calls.push(['getKnowledge', sourceId, id, connectionId]); return undefined },
    clusterKnowledge: (sourceId, connectionId) => { calls.push(['clusterKnowledge', sourceId, connectionId]); return [] },
    clusterPublished: (connectionId, sourceId) => { calls.push(['clusterPublished', connectionId, sourceId]); return [] },
    publishFromSql: () => undefined,
    proposeTidy: () => undefined,
    publishKnowledge: () => undefined,
  }
  return { templates: { ...base, ...overrides }, calls }
}

function surfaceOf({ connections = [connectionOf()], templates, importResult } = {}) {
  const control = createControlledService({ connections, templates, importResult })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })
  return { control, surface }
}

const logins = control => control.dispatch.filter(record => record.method === 'ensureAiConnection')
const business = control => control.dispatch.filter(record => record.method !== 'ensureAiConnection')

test('should list knowledge libraries without logging in when db_templates action=libraries', async () => {
  const connections = [
    connectionOf({ id: 'sql-a', generation: 'gen-a' }),
    connectionOf({ id: 'redis-b', name: '缓存', dialect: 'redis', generation: 'gen-b' }),
    connectionOf({ id: 'nacos-c', name: '配置', dialect: 'nacos', generation: 'gen-c' }),
  ]
  const { control, surface } = surfaceOf({ connections })

  const receipt = await surface.invoke('db_templates', { action: 'libraries' })

  assert.equal(receipt.ok, undefined, 'libraries 沿用 v1 本地回执形状')
  assert.deepEqual(receipt.libraries.map(item => item.connectionId), ['sql-a', 'redis-b'], 'Nacos 没有经验库')
  assert.deepEqual(control.dispatch, [], '经验库是本地数据，不登录也不派发业务查询')
})

test('should pin the resolved target in receipt when db_templates action=cluster', async () => {
  const { templates, calls } = templatesOf({
    clusterPublished: (connectionId, sourceId) => {
      calls.push(['clusterPublished', connectionId, sourceId])
      return [{ familyId: 'fam-1', count: 2 }]
    },
  })
  const { control, surface } = surfaceOf({ connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })], templates })

  const receipt = await surface.invoke('db_templates', { action: 'cluster', target: 'sql-a' })

  assert.deepEqual(receipt.groups, [{ familyId: 'fam-1', count: 2 }])
  assert.equal(receipt.target.connectionId, 'sql-a')
  assert.equal(receipt.target.generation, 'gen-a')
  assert.deepEqual(calls, [['clusterPublished', 'sql-a', 'mysql']])
  assert.deepEqual(logins(control), [], '经验库分组不需要登录')
})

test('should reject ambiguous knowledge targets before dispatch when db_templates action=cluster', async () => {
  const connections = [
    connectionOf({ id: 'sql-a', generation: 'gen-a' }),
    connectionOf({ id: 'sql-b', name: '备用库', generation: 'gen-b' }),
  ]
  const { control, surface } = surfaceOf({ connections })

  const receipt = await surface.invoke('db_templates', { action: 'cluster' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'AMBIGUOUS_TARGET')
  assert.equal(receipt.candidateCount, 2)
  assert.deepEqual(control.dispatch, [], '歧义目标不得登录或派发')
})

test('should reject nacos as a knowledge target when db_templates names one', async () => {
  const connections = [connectionOf({ id: 'nacos-c', name: '配置', dialect: 'nacos', generation: 'gen-c' })]
  const { control, surface } = surfaceOf({ connections })

  const receipt = await surface.invoke('db_templates', { action: 'cluster', target: 'nacos-c' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'TARGET_CONFLICT')
  assert.deepEqual(control.dispatch, [])
})

test('should reject get without id before touching the library when db_templates action=get', async () => {
  const { templates, calls } = templatesOf()
  const { control, surface } = surfaceOf({ templates })

  const receipt = await surface.invoke('db_templates', { action: 'get', target: 'sql-a' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.match(receipt.error, /id/)
  assert.deepEqual(calls, [], '缺 id 时不得查库')
  assert.deepEqual(control.dispatch, [])
})

test('should attribute the resolved target when the library read throws', async () => {
  const { templates } = templatesOf({
    get: () => { throw new Error('经验库暂时不可用。') },
  })
  const { surface } = surfaceOf({ connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })], templates })

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'tpl-1', target: 'sql-a' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'sql-a', '已解析目标的异常必须能追溯')
  assert.equal(receipt.target.generation, 'gen-a')
  assert.match(String(receipt.error), /经验库暂时不可用/)
})

test('should reject arguments outside the action whitelist when db_templates runs', async () => {
  const { surface } = surfaceOf()

  const receipt = await surface.invoke('db_templates', { action: 'libraries', query: '订单' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(receipt.rejected, ['query'])
})

test('should register connections without login or password when db_import receives a valid list', async () => {
  const importResult = {
    created: [{ id: 'conn-new', name: '导入库', dialect: 'mysql', database: 'app', environment: 'sit', settings: { host: 'db.example', port: 3306, username: 'reader' } }],
    skipped: [],
  }
  const { control, surface } = surfaceOf({ importResult })

  const receipt = await surface.invoke('db_import', { connections: [{ name: '导入库', dialect: 'mysql', host: 'db.example', port: 3306, username: 'reader' }] })

  assert.equal(receipt.created.length, 1)
  assert.equal(receipt.created[0].connectionId, 'conn-new')
  assert.deepEqual(control.dispatch.map(record => record.method), ['importConnections'], '只登记，不登录')
})

test('should reject invalid ports before calling import when db_import validates', async () => {
  const { control, surface } = surfaceOf()

  const receipt = await surface.invoke('db_import', { connections: [{ name: 'x', dialect: 'mysql', host: 'db.example', port: 70000, username: 'reader' }] })

  assert.ok(receipt.errors.length > 0)
  assert.equal(receipt.errors[0].field, 'port')
  assert.deepEqual(control.dispatch, [], '边界校验失败时零派发')
})

test('should reject a non-array connections argument before dispatch when db_import is called', async () => {
  const { control, surface } = surfaceOf()

  const receipt = await surface.invoke('db_import', { connections: 'mysql' })

  // 宿主按 parameters 声明先拒绝，工具内的 Array.isArray 只兜底 local 直调。
  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'validation')
  assert.deepEqual(control.dispatch, [])
})

test('should expose fifteen targets including six dedicated tools when db_status reports capability', async () => {
  const { surface } = surfaceOf()

  const receipt = await surface.invoke('db_status', {})

  assert.equal(V2_TOOL_NAMES.length + V2_DEDICATED_TOOLS.length, 15)
  assert.deepEqual(receipt.capabilities.tools, [...V2_TOOL_NAMES], '公共入口逐个列出')
  assert.deepEqual(receipt.capabilities.dedicated, [...V2_DEDICATED_TOOLS])
  assert.equal(receipt.capabilities.tools.includes('db_templates'), true)
  assert.equal(receipt.capabilities.tools.includes('db_import'), true)
  assert.doesNotMatch(String(receipt.capabilities.pending), /db_templates|db_import/)
})

test('should keep kafka and nacos writes out of db_execute when kind is not supported', async () => {
  const connections = [connectionOf({ id: 'kafka-1', name: '消息', dialect: 'kafka', generation: 'gen-k' })]
  const { control, surface } = surfaceOf({ connections })

  const receipt = await surface.invoke('db_execute', { kind: 'kafka', command: 'produce x', connectionId: 'kafka-1' })

  assert.equal(receipt.ok, false)
  // kind 枚举先被宿主拒绝；公共入口本身也不声明 kafka 写 kind。
  assert.equal(receipt.code, 'validation')
  assert.deepEqual(control.dispatch, [], '专属写动作不得由公共入口承担')
})

test('should register all fifteen names with stable routes when the candidate surface is built', () => {
  const { surface } = surfaceOf()
  const described = describeSurface(surface)
  const names = described.tools.map(tool => tool.name)

  for (const name of [...V2_TOOL_NAMES, ...V2_DEDICATED_TOOLS]) {
    assert.ok(names.includes(name), `缺少工具 ${name}`)
  }
  assert.equal(described.duplicateNames, 0)
  for (const name of KNOWLEDGE_TOOLS) {
    assert.deepEqual(surface.routes.get(name), { kind: 'local' }, `${name} 必须本地路由`)
  }
  for (const name of V2_DEDICATED_TOOLS) {
    // F4-06：v2 专属入口改为 local 路由，目标由执行体解析，避免路由层先自动补 connectionId。
    assert.deepEqual(surface.routes.get(name), { kind: 'local' }, `${name} 必须本地路由`)
  }
})
