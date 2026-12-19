/**
 * 执行回执的两个边界。
 *
 * 1) 明确的 phase=check 优先于驱动错误码：登录失败带 errno 也不能报 sent=true。
 * 2) 自动登录后的业务异常要保留登录后取得的新 generation，不能被外层旧目标覆盖。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { aiToolFailure } from '../../../src/host/ai-tool-contract.ts'
import { createControlledService, createSurface, connectionOf } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'

test('should keep sent false when a login failure carries a driver errno', () => {
  const error = Object.assign(new Error('Access denied for user.'), {
    errno: 1045,
    code: 'no-password',
    phase: 'check',
    effect: 'none',
  })

  const receipt = JSON.parse(aiToolFailure('db_execute', error, { kind: 'command', command: 'SELECT 1', connectionId: 'sql-a' }))

  assert.equal(receipt.attempt.sent, false)
  assert.equal(receipt.attempt.layer, 'prepare')
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
})

test('should keep the post-login generation when the statement fails after auto-login', async () => {
  const control = createControlledService({
    connections: [connectionOf({ id: 'sql-a', generation: 'gen-old', live: false })],
    loginOutcome: () => {
      control.connections[0] = { ...control.connections[0], live: true, generation: 'gen-new' }
    },
    queryOutcome: () => { throw Object.assign(new Error("Unknown column 'nope'"), { errno: 1054 }) },
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })

  const receipt = await surface.invoke('db_execute', { command: 'SELECT nope FROM orders', connectionId: 'sql-a' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.generation, 'gen-new', '回执必须使用登录后取得的新代次')
  assert.equal(receipt.next[0].args.generation, 'gen-new', 'next 也必须固定新代次')
})
