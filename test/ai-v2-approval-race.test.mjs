/**
 * F3-02 · 审批等待期间的状态变化。
 *
 * 审批是可等待的 Promise：等待中接管、改文本、切 DB、重连、取消或审批故障，
 * 都必须零文档更新、零命令派发，并给出与真实阶段一致的 attempt。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'
import { writeDenied } from '../src/host/write-approval.ts'

function controlled() {
  let resolve
  let reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

function surfaceOf(options = {}) {
  const control = createControlledService({
    connections: [connectionOf({ id: 'redis-a', generation: 'gen-r', dialect: 'redis' })],
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], approvals: options.approvals })
  const business = () => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
  return { control, surface, business }
}

/** 启动一次 SET，进入审批后执行 mutate，再放行审批并返回回执。 */
async function duringApproval(options = {}) {
  const entered = controlled()
  const gate = controlled()
  const controller = new AbortController()
  const { control, surface, business } = surfaceOf({
    approvals: () => async () => {
      entered.resolve()
      await gate.promise
      if (options.rejectWith) throw options.rejectWith
    },
  })
  const document = { text: '', controller: 'ai', revision: 1, context: { database: 0 }, sourceId: 'redis' }
  control.state.documents.set('redis-a', document)
  const pending = surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: 'redis-a' }, { signal: controller.signal })
  await entered.promise
  await options.mutate?.({ control, document, controller })
  if (options.gateError) gate.reject(options.gateError)
  else gate.resolve()
  const receipt = await pending
  const updates = business().filter(record => record.method === 'updateExecutionDocument').length
  const dispatched = business().filter(record => record.method === 'executeText').length
  return { receipt, updates, dispatched, control, business }
}

test('F3-02 正常批准：一次文档更新、一次执行', async () => {
  const { receipt, updates, dispatched } = await duringApproval()
  assert.equal(receipt.ok, true)
  assert.equal(updates, 1)
  assert.equal(dispatched, 1)
})

test('F3-02 等待期间用户接管：零更新零派发', async () => {
  const { receipt, updates, dispatched } = await duringApproval({
    mutate: ({ document }) => { document.controller = 'user' },
  })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'DOCUMENT_TAKEOVER')
  assert.equal(receipt.attempt?.sent, false)
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('F3-02 等待期间修改文本：revision 变化即停止', async () => {
  const { receipt, updates, dispatched } = await duringApproval({
    mutate: ({ document }) => { document.text = 'SELECT 1'; document.revision = 2 },
  })
  assert.equal(receipt.code, 'DOCUMENT_CHANGED')
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('F3-02 接管后又交回 AI：revision 已变仍停止', async () => {
  const { receipt, updates, dispatched } = await duringApproval({
    mutate: ({ document }) => { document.controller = 'user'; document.revision = 2; document.controller = 'ai' },
  })
  assert.equal(receipt.code, 'DOCUMENT_CHANGED')
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('F3-02 等待期间切换逻辑 DB：按范围变化拒绝', async () => {
  const { receipt, updates, dispatched } = await duringApproval({
    // 单独变更 DB 范围，避免 revision 校验先命中；真实实现中切库也会推进 revision。
    mutate: ({ document }) => { document.context = { database: 1 } },
  })
  assert.equal(receipt.code, 'DOCUMENT_CHANGED')
  assert.equal(receipt.currentDatabase, 1)
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('F3-02 等待期间连接换代：CONNECTION_STALE 且零派发', async () => {
  const { receipt, updates, dispatched } = await duringApproval({
    mutate: ({ control }) => { control.connections[0].generation = 'gen-new' },
  })
  assert.equal(receipt.code, 'CONNECTION_STALE')
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('F3-02 等待期间取消：CANCELLED 且零更新零派发', async () => {
  const { receipt, updates, dispatched } = await duringApproval({
    mutate: ({ controller }) => { controller.abort() },
  })
  assert.equal(receipt.code, 'CANCELLED')
  assert.equal(receipt.attempt?.sent, false)
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('F3-02 用户拒绝审批：POLICY_DENIED 且零更新零派发', async () => {
  const { receipt, updates, dispatched } = await duringApproval({
    rejectWith: writeDenied('用户拒绝写入，未执行。'),
  })
  assert.equal(receipt.code, 'POLICY_DENIED')
  assert.equal(receipt.attempt?.sent, false)
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('F3-02 审批服务异常：不得误报为用户取消', async () => {
  const { receipt, updates, dispatched } = await duringApproval({
    gateError: new Error('审批服务不可用。'),
  })
  assert.equal(receipt.code, 'APPROVAL_FAILED')
  assert.notEqual(receipt.category, 'cancelled')
  assert.equal(receipt.attempt?.sent, false)
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})
