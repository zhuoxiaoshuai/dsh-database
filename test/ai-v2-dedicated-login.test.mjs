/**
 * F5-02 · 六个专属入口的按需登录与目标约束。
 *
 * 矩阵：在线 0/1、离线自动登录 1/1、缺目标 0/0、登录失败 1/0、登录后不存在 1/0、旧 generation 0/0。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools, V2_DEDICATED_TOOLS } from '../src/host/ai-tools-v2.ts'

/** 每个专属入口的一次合法调用；写入入口会带 connectionId。 */
const ENTRIES = [
  ['kafka_scan', { topic: 't', partitions: [0], offsets: { 0: '0' }, connectionId: 'kafka-a' }, false, 'executeText'],
  ['kafka_produce', { topic: 't', value: 'v', connectionId: 'kafka-a' }, true, 'executeText'],
  ['kafka_tombstone', { topic: 't', key: 'k', connectionId: 'kafka-a' }, true, 'executeText'],
  ['kafka_create_topic', { topic: 'dsh-test-x', partitions: 1, replicationFactor: 1, cleanupPolicy: 'delete', connectionId: 'kafka-a' }, true, 'executeText'],
  ['kafka_set_group_offsets', { groupId: 'g', topic: 't', expected: { 0: null }, offsets: { 0: '1' }, connectionId: 'kafka-a' }, true, 'executeText'],
  ['nacos_config_write', { action: 'preview', kind: 'create', namespaceId: 'public', group: 'G', dataId: 'd', content: 'x', connectionId: 'nacos-a' }, true, 'sourceNative'],
]

function setup({ live = true } = {}) {
  const control = createControlledService({
    connections: [
      connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k', live }),
      connectionOf({ id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n', live }),
    ],
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
  const calls = method => control.dispatch.filter(record => record.method === method).length
  return { control, surface, calls }
}

test('should not log in again when every exclusive entry has an online target', async () => {
  for (const [name, args, , method] of ENTRIES) {
    const { control, surface, calls } = setup()
    const receipt = await surface.invoke(name, args)

    assert.notEqual(receipt.ok, false, `${name} 应能执行：${JSON.stringify(receipt)}`)
    assert.equal(control.state.logins, 0, `${name} 在线目标不应重复登录`)
    assert.equal(calls(method), 1, `${name} 应派发一次`)
  }
})

test('should log in once and dispatch when an offline exclusive target can auto-login', async () => {
  for (const [name, args, , method] of ENTRIES) {
    const { control, surface, calls } = setup({ live: false })
    control.state.loginOutcome = () => {
      control.connections[0] = { ...control.connections[0], live: true, generation: 'gen-new' }
      control.connections[1] = { ...control.connections[1], live: true, generation: 'gen-new' }
    }
    const receipt = await surface.invoke(name, args)

    assert.notEqual(receipt.ok, false, `${name} 登录后应能执行：${JSON.stringify(receipt)}`)
    assert.equal(control.state.logins, 1, `${name} 应登录一次`)
    assert.equal(calls(method), 1, `${name} 登录后应派发一次`)
  }
})

test('should stay zero-dispatch when an exclusive write has no explicit target', async () => {
  for (const [name, args, write] of ENTRIES) {
    if (!write) continue
    const { control, surface } = setup()
    const { connectionId: _ignored, ...withoutTarget } = args

    const receipt = await surface.invoke(name, withoutTarget)

    assert.equal(receipt.ok, false, `${name} 缺目标应拒绝`)
    assert.equal(receipt.code, 'TARGET_REQUIRED')
    assert.deepEqual(control.dispatch, [], `${name} 缺目标不得登录或派发`)
  }
})

test('should keep login failure zero-dispatch for every exclusive entry', async () => {
  for (const [name, args, , method] of ENTRIES) {
    const { control, surface, calls } = setup({ live: false })
    control.state.loginOutcome = () => { throw Object.assign(new Error('未保存密码。'), { code: 'no-password' }) }

    const receipt = await surface.invoke(name, args)

    assert.equal(receipt.ok, false, `${name} 登录失败应回执失败`)
    assert.equal(control.state.logins, 1)
    assert.equal(calls(method), 0, `${name} 登录失败不得派发`)
  }
})

test('should keep zero-dispatch when the connection disappears after login', async () => {
  for (const [name, args, , method] of ENTRIES) {
    const { control, surface, calls } = setup({ live: false })
    control.state.loginOutcome = () => undefined

    const receipt = await surface.invoke(name, args)

    assert.equal(receipt.ok, false, `${name} 登录后离线应回执失败`)
    assert.equal(receipt.attempt?.sent ?? false, false, `${name} 未派发时不得报 sent=true`)
    assert.equal(calls(method), 0)
  }
})

test('should reject a stale generation before login for every exclusive entry', async () => {
  for (const [name, args] of ENTRIES) {
    const { control, surface } = setup()
    const receipt = await surface.invoke(name, { ...args, generation: 'old-gen' })

    assert.equal(receipt.ok, false, `${name} 旧代次应拒绝`)
    assert.deepEqual(control.dispatch, [], `${name} 旧代次不得登录或派发`)
  }
})

test('should reject batch produce top-level key, headers or partition', async () => {
  const { control, surface } = setup()

  for (const extra of [{ key: 'k' }, { headers: { h: '1' } }, { partition: 0 }]) {
    const receipt = await surface.invoke('kafka_produce', { topic: 't', messages: [{ value: 'a' }], connectionId: 'kafka-a', ...extra })
    assert.equal(receipt.ok, false, `messages 批量不接受 ${Object.keys(extra)[0]}`)
    assert.deepEqual(control.dispatch, [])
  }
})

test('should register the same six exclusive names as the capability list', () => {
  const { surface } = setup()

  for (const name of V2_DEDICATED_TOOLS) assert.ok(surface.tools.has(name), `缺少专属入口 ${name}`)
})
