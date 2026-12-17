/**
 * F4-01 · 执行入口的登录失败归属。
 *
 * 断言口径：登录阶段失败的 `sent` 必须为 false，`phase=check`、`effect=none`，
 * 且回执带已解析目标；业务派发次数为 0。正常在线执行才允许 `sent=true`。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'

function surfaceOf(options) {
  const control = createControlledService(options)
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })
  return { control, surface }
}

const business = control => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
const logins = control => control.dispatch.filter(record => record.method === 'ensureAiConnection')

test('should report an undispatched Redis command when the saved password is missing', async () => {
  const { control, surface } = surfaceOf({
    connections: [connectionOf({ id: 'redis-1', name: '缓存', dialect: 'redis', generation: 'gen-r', live: false })],
    loginOutcome: () => { throw Object.assign(new Error('未保存密码，请先在数据库工作台登录。'), { code: 'no-password' }) },
  })

  const receipt = await surface.invoke('db_execute', { kind: 'redis', command: 'GET orders:1', connectionId: 'redis-1' })

  assert.equal(logins(control).length, 1)
  assert.deepEqual(business(control), [], '登录失败时不得派发业务命令')
  assert.equal(receipt.ok, false)
  assert.equal(receipt.attempt.sent, false)
  assert.equal(receipt.attempt.layer, 'validate')
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(receipt.target.connectionId, 'redis-1')
  assert.ok(receipt.next.length > 0)
  assert.equal(receipt.next[0].tool, 'db_status')
})

test('should report an undispatched SQL statement when login times out', async () => {
  const { control, surface } = surfaceOf({
    connections: [connectionOf({ id: 'sql-1', generation: 'gen-s', live: false })],
    loginOutcome: () => { throw Object.assign(new Error('登录超时。'), { code: 'timeout' }) },
  })

  const receipt = await surface.invoke('db_execute', { command: 'SELECT 1', connectionId: 'sql-1' })

  assert.equal(logins(control).length, 1)
  assert.deepEqual(business(control), [], '超时发生在登录阶段，业务语句零派发')
  assert.equal(receipt.attempt.sent, false)
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(receipt.target.connectionId, 'sql-1')
})

test('should report an undispatched statement when the connection disappears after login', async () => {
  const { control, surface } = surfaceOf({
    connections: [connectionOf({ id: 'sql-1', generation: 'gen-s', live: false })],
    // 登录返回成功，但 refs 仍是离线：模拟登录后连接被关闭。
    loginOutcome: () => undefined,
  })

  const receipt = await surface.invoke('db_execute', { command: 'SELECT 1', connectionId: 'sql-1' })

  assert.equal(logins(control).length, 1)
  assert.deepEqual(business(control), [])
  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'connection-missing')
  assert.equal(receipt.retryable, false, '目标仍未就绪时不应提示立即重试')
  assert.match(receipt.next[0].note, /不要立即重试/)
  assert.equal(receipt.attempt.sent, false)
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(receipt.target.connectionId, 'sql-1')
})

test('should classify an unclear login error as connection-missing and not suggest blind retry', async () => {
  const { control, surface } = surfaceOf({
    connections: [connectionOf({ id: 'sql-1', name: 'UAT 库', generation: 'gen-s', live: false })],
    loginOutcome: () => { throw new Error('Connection lost') },
  })

  const receipt = await surface.invoke('db_execute', { command: 'SELECT 1', connectionId: 'sql-1' })

  assert.equal(logins(control).length, 1)
  assert.deepEqual(business(control), [], '登录失败时业务语句零派发')
  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'connection-missing')
  assert.equal(receipt.retryable, false, '登录失败不应提示原地重试')
  assert.equal(receipt.attempt.sent, false)
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(receipt.target.connectionId, 'sql-1')
  assert.equal(receipt.next[0].tool, 'db_status')
  assert.match(receipt.next[0].note, /不要立即重试/)
  assert.match(receipt.help, /未派发/)
})

test('should report zero login and zero dispatch when the login service is unavailable', async () => {
  const control = createControlledService({
    connections: [connectionOf({ id: 'sql-1', generation: 'gen-s', live: false })],
  })
  delete control.service.ensureAiConnection
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })

  const receipt = await surface.invoke('db_execute', { command: 'SELECT 1', connectionId: 'sql-1' })

  assert.deepEqual(control.dispatch, [], '没有登录能力时不得尝试派发')
  assert.equal(receipt.ok, false)
  assert.equal(receipt.attempt.sent, false)
  assert.equal(receipt.target.connectionId, 'sql-1')
})

test('should keep sent true only after the statement actually reaches the data source', async () => {
  const { control, surface } = surfaceOf({
    connections: [connectionOf({ id: 'sql-1', generation: 'gen-s' })],
  })

  const receipt = await surface.invoke('db_execute', { command: 'SELECT 1', connectionId: 'sql-1' })

  assert.equal(receipt.ok, true)
  assert.deepEqual(logins(control), [], '在线连接不需要重复登录')
  assert.equal(business(control).length, 1, JSON.stringify(business(control).map(record => record.method)))
  assert.equal(receipt.attempt.sent, true)
})
