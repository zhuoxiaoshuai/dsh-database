import test from 'node:test'
import assert from 'node:assert/strict'
import { createWriteApprover, writeDenied } from '../src/host/write-approval.ts'

const intent = { action: '执行 UPDATE', target: 'SIT · users', detail: 'update users set name=1' }

test('the switch stays off by default: no approver, no prompt', () => {
  assert.equal(createWriteApprover({}, {}, { enabled: false, toolName: 'database_execute_sql' }), undefined)
})

test('an approved write returns quietly and passes the reason to the answerer', async () => {
  const seen = []
  const ctx = { approval: { async request(req) { seen.push(req); return 'allowed-once' } } }
  const approve = createWriteApprover(ctx, { agent: { id: 'a' } }, { enabled: true, toolName: 'database_execute_sql' })
  await approve(intent)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].toolName, 'database_execute_sql')
  assert.match(seen[0].reason, /执行 UPDATE/)
  assert.match(seen[0].reason, /SIT · users/)
  assert.match(seen[0].reason, /update users set name=1/)
})

test('a rejected write fails closed with the receipt markers that say "never sent"', async () => {
  const ctx = { approval: { async request() { return 'rejected' } } }
  const approve = createWriteApprover(ctx, {}, { enabled: true, toolName: 'database_execute_sql' })
  await assert.rejects(() => approve(intent), (error) => {
    assert.match(error.message, /拒绝/)
    // effect:none / phase:check 让执行回执成为 sent=false、layer=prepare，AI 才不会重试。
    assert.equal(error.effect, 'none')
    assert.equal(error.phase, 'check')
    assert.equal(error.sent, false)
    assert.equal(error.code, 'POLICY_DENIED')
    return true
  })
})

test('a cancelled write is reported as cancelled, not as a failure', async () => {
  const ctx = { approval: { async request() { return 'cancelled' } } }
  const approve = createWriteApprover(ctx, {}, { enabled: true, toolName: 'database_execute_sql' })
  await assert.rejects(() => approve(intent), /取消/)
})

test('without an approver the write is refused instead of silently allowed', async () => {
  const approve = createWriteApprover({}, {}, { enabled: true, toolName: 'database_execute_sql' })
  await assert.rejects(() => approve(intent), /没有可用的审批方/)
})

test('writeDenied carries the same shape for every family', () => {
  const error = writeDenied('x')
  assert.equal(error.effect, 'none')
  assert.equal(error.phase, 'check')
  assert.equal(error.code, 'POLICY_DENIED')
})
