import assert from 'node:assert/strict'
import test from 'node:test'
import { executeDmlBatch, saveDmlOperationsBatch, takeDmlBatch } from '../../../src/client/execute-dml.ts'

const connection = { id: 'c1', name: 'local', generation: 'g1' }

test('takeDmlBatch caps each chunk at 100 operations and batches preserve order', async () => {
  const operations = Array.from({ length: 101 }, (_, index) => ({ kind: 'insert', values: { id: String(index) } }))
  assert.equal(takeDmlBatch(operations).length, 100)
  const batches = []
  const committed = []
  await saveDmlOperationsBatch(operations, async batch => {
    batches.push(batch.length)
  }, op => committed.push(op.values.id))
  assert.deepEqual(batches, [100, 1])
  assert.equal(operations.length, 0)
  assert.equal(committed.length, 101)
  assert.equal(committed[100], '100')
})

test('saveDmlOperationsBatch keeps the whole batch on rollback and freezes it when the receipt is unknown', async () => {
  const rolledBack = [{ kind: 'update', values: { label: 'B' }, original: { id: '1', label: 'A' } }]
  let committed = 0
  await assert.rejects(saveDmlOperationsBatch(rolledBack, async () => {
    throw Object.assign(new Error('duplicate'), { effect: 'none' })
  }, () => { committed += 1 }), /duplicate/)
  assert.equal(rolledBack.length, 1)
  assert.equal(committed, 0)
  assert.equal(rolledBack[0].unknown, undefined)

  const uncertain = [{ kind: 'insert', values: { label: 'x' } }, { kind: 'insert', values: { label: 'y' } }]
  let calls = 0
  await assert.rejects(saveDmlOperationsBatch(uncertain, async () => {
    calls += 1
    throw Object.assign(new Error('lost receipt'), { effect: 'unknown' })
  }, () => { committed += 1 }), /lost receipt/)
  assert.equal(calls, 1)
  assert.equal(committed, 0)
  assert.equal(uncertain.every(operation => operation.unknown === true), true)
  await assert.rejects(saveDmlOperationsBatch(uncertain, async () => { calls += 1 }, () => { committed += 1 }), /不能再次提交/)
  assert.equal(calls, 1)
})

test('executeDmlBatch submits one batch preview and one execute without per-row requests', async () => {
  const requests = []
  const bridge = {
    maintenance: async (_connection, input) => {
      requests.push(input)
      if (input.kind === 'preview') return { id: 'plan-1', sql: 'INSERT ...; UPDATE ...', params: [null], expectedRows: 2 }
      if (input.kind === 'execute') return { status: 'success', affectedRows: 2 }
      return { rejected: true }
    },
  }
  const operations = [
    { kind: 'insert', values: { label: 'A' } },
    { kind: 'update', values: { label: 'B' }, original: { id: '1', label: 'A' } },
  ]
  await executeDmlBatch(bridge, connection, 'app', 'demo', operations)
  assert.deepEqual(requests.map(request => request.kind), ['preview', 'execute'])
  assert.equal(requests[0].operation.kind, 'batch')
  assert.equal(requests[0].operation.operations.length, 2)
  assert.equal(requests[1].id, 'plan-1')
  assert.equal(requests[1].confirmed, true)
})

test('executeDmlBatch rejects before preview or execute when the target changed, and maps unknown receipts', async () => {
  const requests = []
  const bridge = {
    maintenance: async (_connection, input) => {
      requests.push(input)
      if (input.kind === 'preview') return { id: 'plan-2', sql: 'DELETE ...', params: [] }
      if (input.kind === 'execute') throw new Error('network lost')
      return { rejected: true }
    },
  }
  const operations = [{ kind: 'delete', original: { id: '1' }, values: {} }]
  await assert.rejects(executeDmlBatch(bridge, connection, 'app', 'demo', operations, () => false), /执行目标或原结果已变化/)
  assert.equal(requests.length, 0)

  await assert.rejects(executeDmlBatch(bridge, connection, 'app', 'demo', operations), error => {
    assert.equal(error.effect, 'unknown')
    assert.equal(error.unknownWrite.previewId, 'plan-2')
    assert.equal(error.unknownWrite.sql, 'DELETE ...')
    return true
  })
  assert.deepEqual(requests.map(request => request.kind), ['preview', 'execute', 'reject'])
})