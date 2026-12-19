/**
 * 门禁一 · 候选注册一致性（永久门禁）。
 *
 * 目标：v2 候选面只能由 `registerV2CandidateTools` 独自装配出「9 公共 + 6 专属 = 15」，
 * 不得重复注册、不得混入 v1 公共工具，帮助入口与建议引用的工具必须真的注册过。
 *
 * 装配说明：生产里 `registerV2CandidateTools` 内部已经调用 `registerV2DedicatedTools`，
 * 且 extras 的第 6 个参数是 `{ planFor }` 选项对象；再叠加一个 `registerV2DedicatedTools`
 * 会把选项对象当 `planFor` 函数调用并重复注册六个专属入口。门禁因此按生产形态只挂候选注册，
 * 并用注册计数器证明「15 个、每个恰好一次」。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools, V2_TOOL_NAMES, V2_DEDICATED_TOOLS } from '../../../src/host/ai-tools-v2.ts'

/** v1 公共面与旧专属面的工具名：候选注册面里出现任何一个都算混装。 */
const V1_NAMES = [
  'database_status', 'database_import_connections', 'database_catalog', 'database_history', 'database_templates',
  'database_execute_sql', 'database_editor',
  'kafka_status', 'kafka_topics', 'kafka_peek', 'kafka_groups', 'kafka_produce_batch',
  'redis_status', 'redis_key',
  'nacos_status', 'nacos_namespaces', 'nacos_config', 'nacos_services',
]

const EXPECTED = [...V2_TOOL_NAMES, ...V2_DEDICATED_TOOLS].sort()

function connections() {
  return [
    connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-s' }),
    connectionOf({ id: 'redis-a', name: '缓存', dialect: 'redis', generation: 'gen-r', database: '2' }),
    connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' }),
    connectionOf({ id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n' }),
  ]
}

/** 在真实注册链外包一层计数：记录每一次 register 调用，重复注册会进两次。 */
function registeredSurface() {
  const log = []
  const recorder = (ctx, ...rest) => {
    const wrapped = {
      ...ctx,
      tools: { register: (tool, route) => { log.push({ name: tool.name, route }); ctx.tools.register(tool, route) } },
    }
    registerV2CandidateTools(wrapped, ...rest)
  }
  const control = createControlledService({ connections: connections() })
  const surface = createSurface({ service: control.service, extras: [recorder], v1: false })
  return { control, surface, log }
}

test('should register nine public and six dedicated tools once each', () => {
  // Arrange / Act
  const { surface, log } = registeredSurface()

  // Assert
  assert.equal(log.length, 15, `注册次数应为 15，实际 ${log.length}：${log.map(item => item.name).join('、')}`)
  assert.equal(V2_TOOL_NAMES.length, 9, '公共入口必须正好九个')
  assert.equal(V2_DEDICATED_TOOLS.length, 6, '专属入口必须正好六个')
  const names = log.map(item => item.name).sort()
  assert.deepEqual(names, EXPECTED, '注册清单必须精确等于设计清单')
  const duplicates = names.filter((name, index) => index > 0 && names[index - 1] === name)
  assert.deepEqual(duplicates, [], '不允许重复注册')
  assert.equal(surface.tools.size, 15, '注册表里必须恰好十五个工具')
})

test('should not mix any v1 public or legacy exclusive tool into the candidate surface', () => {
  const { surface } = registeredSurface()

  for (const name of V1_NAMES) {
    assert.equal(surface.tools.has(name), false, `${name} 是 v1 工具，不能出现在候选注册面`)
  }
  for (const name of surface.tools.keys()) {
    assert.equal(name.startsWith('database_'), false, `${name} 使用了 v1 的 database_ 前缀`)
  }
})

test('should expose every registered tool with a local route and a typed parameter schema', () => {
  const { surface } = registeredSurface()

  for (const name of EXPECTED) {
    const tool = surface.tools.get(name)
    assert.ok(tool, `${name} 未注册`)
    assert.deepEqual(surface.routes.get(name), { kind: 'local' }, `${name} 必须是 local 路由，否则连接层会自动挑目标`)
    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 0, `${name} 缺少描述`)
    const schema = tool.parameters
    assert.equal(schema?.type, 'object', `${name} 的参数必须是对象`)
    assert.equal(typeof schema.properties, 'object', `${name} 缺少 properties`)
  }
})

test('should make every advertised help topic a real registered tool or workflow', async () => {
  const { surface } = registeredSurface()
  const unknown = await surface.invoke('db_status', { topic: '__missing__' })
  const topics = Array.isArray(unknown.topics) ? unknown.topics : []

  assert.ok(topics.length > 0, '未知 topic 必须回可用清单')
  assert.ok(topics.includes('workflow'), 'workflow 是唯一非工具 topic')
  // workflow 是模型最先读的那一篇：它点名的工具必须都存在。
  const workflow = await surface.invoke('db_status', { topic: 'workflow' })
  assert.equal(workflow.ok, true, `workflow 指南读取失败：${JSON.stringify(workflow)}`)
  const guides = [workflow.guide]
  for (const topic of topics) {
    if (topic === 'workflow') continue
    assert.equal(surface.tools.has(topic), true, `帮助 topic ${topic} 没有对应注册工具`)
    const guide = await surface.invoke('db_status', { topic })
    assert.equal(guide.ok, true, `帮助 topic ${topic} 读取失败：${JSON.stringify(guide)}`)
    assert.equal(typeof guide.guide, 'string')
    guides.push(guide.guide)
  }
  // 指南正文里点名的工具也必须存在：否则模型按说明操作会撞未注册工具。
  const referenced = new Set(guides.flatMap(text => text.match(/db_[a-z_]+/g) ?? []))
  for (const name of referenced) {
    assert.equal(surface.tools.has(name), true, `帮助正文引用了未注册工具 ${name}`)
  }
  assert.ok(referenced.size > 0, '帮助正文至少要引用一个真实工具名')
})

/** 每个工具的必然失败样本：用回执里的 next 证明建议引用的工具都真实存在。 */
const FAILING_SAMPLES = [
  ['db_status', { topic: '__missing__' }],
  ['db_list', { kind: 'table', connectionId: 'missing' }],
  ['db_describe', { kind: 'table', name: 'orders', connectionId: 'missing' }],
  ['db_read', { kind: 'table', name: 'orders', connectionId: 'missing' }],
  ['db_execute', { command: 'SELECT 1', connectionId: 'missing' }],
  ['db_editor', { scope: 'current', connectionId: 'missing' }],
  ['db_history', { executionId: 'missing' }],
  ['db_templates', { action: 'get', id: 'missing' }],
  ['db_import', { connections: 'not-an-array' }],
  ['kafka_scan', { topic: 't', partitions: [0], connectionId: 'kafka-a' }],
  ['kafka_produce', { topic: 't', connectionId: 'kafka-a' }],
  ['kafka_tombstone', { topic: 't', connectionId: 'kafka-a' }],
  ['kafka_create_topic', { topic: 'dsh-test-x', connectionId: 'kafka-a' }],
  ['kafka_set_group_offsets', { groupId: 'g', topic: 't', expected: { 0: null }, connectionId: 'kafka-a' }],
  ['nacos_config_write', { action: 'publish', kind: 'create', namespaceId: 'public', group: 'G', dataId: 'd', connectionId: 'nacos-a' }],
]

test('should only reference registered tools from every failure receipt next step', async () => {
  const { surface } = registeredSurface()
  const missing = []

  for (const [name, args] of FAILING_SAMPLES) {
    const receipt = await surface.invoke(name, args)
    assert.equal(receipt.ok, false, `${name} 的样本应失败：${JSON.stringify(receipt)}`)
    for (const step of Array.isArray(receipt.next) ? receipt.next : []) {
      if (surface.tools.has(step.tool) !== true) missing.push(`${name} → ${step.tool}`)
    }
  }

  assert.deepEqual(missing, [], '失败建议引用了未注册工具')
})
