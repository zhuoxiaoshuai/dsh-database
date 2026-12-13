/**
 * F4-05 · 真实审批处理函数（createWriteApprover）+ 延迟审批。
 *
 * 覆盖审批方本身的分支：允许一次、用户拒绝、审批服务异常、等待期间取消。
 * 说明：真实 ConnectionService 的文档执行链由 host-boundary-repair 覆盖；
 * 这里验证的是 AI 工具 → 实际审批处理函数 → 执行/拒绝 的闭环。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'
import { createWriteApprover } from '../src/host/write-approval.ts'

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

function controlled() {
  let resolve
  let reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

/** 用真实 createWriteApprover 处理函数；审批结果由测试放行。 */
async function duringApproval(verdict) {
  const entered = controlled()
  const gate = controlled()
  const controller = new AbortController()
  const control = createControlledService({
    connections: [connectionOf({ id: 'redis-a', generation: 'gen-r', dialect: 'redis' })],
  })
  const approval = {
    request: async () => {
      entered.resolve()
      await gate.promise
      if (verdict === 'error') throw new Error('审批服务不可用。')
      return verdict
    },
  }
  const approver = createWriteApprover(
    { approval },
    { agent: { session: { id: 'conversation-a' } }, signal: controller.signal },
    { enabled: true, toolName: 'database_execute_sql', audit: () => {} },
  )
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], approvals: () => approver })
  const pending = surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: 'redis-a' }, { signal: controller.signal })
  await entered.promise
  if (verdict === 'cancelled') controller.abort()
  gate.resolve()
  const receipt = await pending
  const business = control.dispatch.filter(record => record.method !== 'ensureAiConnection')
  return {
    receipt,
    updates: business.filter(record => record.method === 'updateExecutionDocument').length,
    dispatched: business.filter(record => record.method === 'executeText').length,
  }
}

test('should execute once when the real approver allows once', async () => {
  const { receipt, updates, dispatched } = await duringApproval('allowed-once')

  assert.notEqual(receipt.ok, false)
  assert.equal(updates, 1)
  assert.equal(dispatched, 1)
})

test('should deny without dispatch when the user rejects the write', async () => {
  const { receipt, updates, dispatched } = await duringApproval('rejected')

  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'permission-denied')
  assert.match(String(receipt.error), /拒绝/)
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('should report an approval service failure instead of a user cancellation', async () => {
  const { receipt, updates, dispatched } = await duringApproval('error')

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'APPROVAL_FAILED')
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('should treat a signal cancelled during approval as cancelled', async () => {
  const { receipt, updates, dispatched } = await duringApproval('cancelled')

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'CANCELLED')
  assert.equal(receipt.category, 'cancelled')
  assert.equal(receipt.attempt?.sent, false)
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})
