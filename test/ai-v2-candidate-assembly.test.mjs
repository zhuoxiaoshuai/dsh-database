/**
 * F4-06 · v2 候选独立装配。
 *
 * v1 与 v2 不能混装：候选注册面必须精确等于 9 个公共 + 6 个专属，
 * 不能出现旧公共工具或 `kafka_produce_batch`；15 个工具各至少一次有效调用。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf, describeSurface } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools, V2_TOOL_NAMES, V2_DEDICATED_TOOLS } from '../src/host/ai-tools-v2.ts'

function surfaceOf() {
  const control = createControlledService({
    connections: [
      connectionOf({ id: 'sql-a', generation: 'gen-s' }),
      connectionOf({ id: 'redis-a', name: '缓存', dialect: 'redis', generation: 'gen-r', database: '2' }),
      connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' }),
      connectionOf({ id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n' }),
    ],
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
  return { control, surface }
}

const calls = control => control.dispatch.filter(record => record.method !== 'ensureAiConnection')

test('should register exactly fifteen candidate tools without any v1 leftovers', () => {
  const { surface } = surfaceOf()
  const described = describeSurface(surface)
  const names = described.tools.map(tool => tool.name).sort()

  assert.deepEqual(names, [...V2_TOOL_NAMES, ...V2_DEDICATED_TOOLS].sort())
  assert.equal(described.tools.length, 15)
  assert.equal(names.includes('kafka_produce_batch'), false)
  assert.equal(names.some(name => name.startsWith('database_')), false)
  assert.equal(described.duplicateNames, 0)
})

test('should route every candidate tool locally so the layer cannot auto-pick a target', () => {
  const { surface } = surfaceOf()

  for (const name of [...V2_TOOL_NAMES, ...V2_DEDICATED_TOOLS]) {
    assert.deepEqual(surface.routes.get(name), { kind: 'local' }, `${name} 必须是 local 路由`)
  }
})

test('should execute every candidate tool at least once', async () => {
  const { control, surface } = surfaceOf()
  // 先落一条真实执行记录，供 db_history 回看。
  const record = surface.executions.create({ conversationId: 'conversation-a', operation: 'db_read', initiator: 'ai', type: 'tool', title: '冒烟', historyVisible: true })
  surface.executions.complete(record.executionId, 'succeeded', 'ok')
  const callsToMake = [
    ['db_status', {}],
    ['db_list', { kind: 'table', connectionId: 'sql-a' }],
    ['db_describe', { kind: 'table', name: 'orders', connectionId: 'sql-a' }],
    ['db_read', { kind: 'table', name: 'orders', connectionId: 'sql-a' }],
    ['db_execute', { command: 'SELECT 1', connectionId: 'sql-a' }],
    ['db_editor', { scope: 'current', connectionId: 'sql-a' }],
    ['db_history', { executionId: record.executionId }],
    ['db_templates', { action: 'libraries' }],
    ['db_import', { connections: [{ name: 'x', dialect: 'mysql', host: 'db.example', port: 3306, username: 'u' }] }],
    ['kafka_scan', { topic: 't', partitions: [0], offsets: { 0: '0' }, connectionId: 'kafka-a' }],
    ['kafka_produce', { topic: 't', value: 'v', connectionId: 'kafka-a' }],
    ['kafka_tombstone', { topic: 't', key: 'k', connectionId: 'kafka-a' }],
    ['kafka_create_topic', { topic: 'dsh-test-x', partitions: 1, replicationFactor: 1, cleanupPolicy: 'delete', connectionId: 'kafka-a' }],
    ['kafka_set_group_offsets', { groupId: 'g', topic: 't', expected: { 0: null }, offsets: { 0: '1' }, connectionId: 'kafka-a' }],
    ['nacos_config_write', { action: 'preview', kind: 'update', namespaceId: 'public', group: 'G', dataId: 'd', edits: [{ oldText: 'a', newText: 'b' }], expectedMd5: 'm', connectionId: 'nacos-a' }],
  ]

  for (const [name, args] of callsToMake) {
    const receipt = await surface.invoke(name, args)
    assert.notEqual(receipt.ok, false, `${name} 应能有效调用：${JSON.stringify(receipt)}`)
  }
  assert.ok(calls(control).length > 0)
})

test('should merge single and batch produce behind one tool with strict either-or', async () => {
  const { control, surface } = surfaceOf()

  const single = await surface.invoke('kafka_produce', { topic: 't', value: 'v', connectionId: 'kafka-a' })
  assert.notEqual(single.ok, false)
  const afterSingle = calls(control).filter(record => record.method === 'executeText').length
  assert.equal(afterSingle, 1)
  assert.match(calls(control).find(record => record.method === 'executeText').text, /PRODUCE/i)

  const batch = await surface.invoke('kafka_produce', { topic: 't', messages: [{ value: 'a' }, { value: 'b' }], connectionId: 'kafka-a' })
  assert.notEqual(batch.ok, false)
  assert.equal(calls(control).filter(record => record.method === 'executeText').length, 2)

  for (const invalid of [
    { topic: 't', connectionId: 'kafka-a' },
    { topic: 't', value: 'v', messages: [{ value: 'a' }], connectionId: 'kafka-a' },
    { topic: 't', messages: Array.from({ length: 11 }, () => ({ value: 'a' })), connectionId: 'kafka-a' },
  ]) {
    const before = calls(control).length
    const receipt = await surface.invoke('kafka_produce', invalid)
    assert.equal(receipt.ok, false)
    assert.equal(calls(control).length, before, '非法参数不得派发')
  }
})

test('should require an explicit target for exclusive writes and stay zero-dispatch', async () => {
  const { control, surface } = surfaceOf()

  const receipt = await surface.invoke('kafka_produce', { topic: 't', value: 'v' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'TARGET_REQUIRED')
  assert.deepEqual(control.dispatch, [], '缺目标时不得登录或派发')
  assert.equal(receipt.candidates.length >= 1, true)
})
