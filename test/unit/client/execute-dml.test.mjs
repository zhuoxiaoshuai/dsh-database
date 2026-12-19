import test from 'node:test'
import assert from 'node:assert/strict'
import { executeDmlOp, saveDmlOperations } from '../../../src/client/execute-dml.ts'

test('grid save previews then executes without surfacing SQL to the caller', async () => {
  const calls = []
  const bridge = {
    maintenance: async (_connection, input) => {
      calls.push(input.kind)
      if (input.kind === 'preview') return { id: 'r1', sql: 'UPDATE t SET a=?' }
      if (input.kind === 'execute') return { status: 'success' }
      return {}
    },
  }
  await executeDmlOp(bridge, { id: 'c1' }, 'app', 'orders', { kind: 'update', values: { a: '1' }, original: { id: '9', a: '0' } })
  assert.deepEqual(calls, ['preview', 'execute'])
})

test('failed execute rejects the preview ticket', async () => {
  const calls = []
  const bridge = {
    maintenance: async (_connection, input) => {
      calls.push(input.kind)
      if (input.kind === 'preview') return { id: 'r1' }
      if (input.kind === 'execute') throw new Error('记录已被其他会话修改或删除，本次已回滚；请保留草稿并刷新。')
      return {}
    },
  }
  await assert.rejects(
    () => executeDmlOp(bridge, { id: 'c1' }, 'app', 'orders', { kind: 'update', values: { a: '1' }, original: { id: '9' } }),
    /其他会话/,
  )
  assert.deepEqual(calls, ['preview', 'execute', 'reject'])
})

for (const outcome of ['missing', 'unknown', 'failed', 'rollback']) {
  test(`grid ${outcome} receipt keeps the original draft and freezes only uncertain writes`, async () => {
    const connection = { id: 'one', name: 'first', generation: 'g1' }
    const operations = [{ kind: 'insert', values: { label: 'first' } }, { kind: 'insert', values: { label: 'later' } }]
    const calls = []
    const bridge = { maintenance: async (owner, input) => {
      assert.equal(owner, connection)
      calls.push(input)
      if (input.kind === 'preview') return { id: 'ticket', sql: 'insert', params: ['first'], executionId: 'write' }
      if (input.kind === 'reject') throw new Error('cleanup failed')
      if (outcome === 'missing') throw new Error('lost')
      if (outcome === 'rollback') throw Object.assign(new Error('rollback'), { effect: 'none' })
      return { status: outcome }
    } }
    const save = () => saveDmlOperations(operations, op => executeDmlOp(bridge, connection, 'app', 'a', op), assert.fail)
    const uncertain = outcome === 'missing' || outcome === 'unknown'
    await assert.rejects(save(), error => {
      assert.equal(error.effect, uncertain ? 'unknown' : 'none')
      if (uncertain) {
        const { createdAt, ...evidence } = error.unknownWrite
        assert.ok(Number.isFinite(Date.parse(createdAt)))
        assert.deepEqual(evidence, { connectionId: 'one', connectionName: 'first', generation: 'g1',
          schema: 'app', table: 'a', sql: 'insert', params: ['first'], previewId: 'ticket', executionId: 'write' })
      } else assert.equal(error.unknownWrite, undefined)
      return true
    })
    assert.equal(operations.length, 2)
    assert.equal(!!operations[0].unknown, uncertain)
    assert.equal(operations[1].unknown, undefined)
    if (uncertain) await assert.rejects(save(), /不能再次提交/)
    assert.deepEqual(calls.slice(1), [{ kind: 'execute', id: 'ticket', confirmed: true }, { kind: 'reject', id: 'ticket' }])
  })
}
