import test from 'node:test'
import assert from 'node:assert/strict'
import { projectResultForAi } from '../../../../src/shared/execution.ts'
import { AI_RESULT_MAX_BYTES } from '../../../../src/shared/limits.ts'

const bytes = value => new TextEncoder().encode(value).length

function result(rows, extra = {}) {
  return {
    columns: ['id', 'payload'],
    rows,
    truncated: false,
    elapsedMs: 3,
    ...extra,
  }
}

test('AI receipt keeps one row array and respects the aggregate byte budget', () => {
  const long = 'x'.repeat(200)
  const batch = Array.from({ length: 8 }, (_, index) => result(
    Array.from({ length: 500 }, (_, row) => [String(row), `${index}-${long}`]),
    { sql: `select ${index}`, stepIndex: index },
  ))
  const receipt = result(batch[0].rows, {
    batch,
    steps: batch.map((_, index) => ({ index, sql: `select ${index}`, status: 'succeeded' })),
  })

  const model = projectResultForAi(receipt, 'exec-1', false, AI_RESULT_MAX_BYTES)
  const body = JSON.stringify(model)
  assert.ok(bytes(body) <= AI_RESULT_MAX_BYTES, `回执 ${bytes(body)} 字节超过预算`)
  assert.equal(model.resultBudget.truncated, true)
  assert.ok(model.rows.length < 8 * 500, '行数组没有按总预算裁剪')
  for (const statement of model.statements || []) {
    assert.equal('rows' in statement, false, 'statements 仍带 rows')
  }
  for (const step of model.steps || []) {
    assert.equal('result' in step, false, 'steps 仍带 result')
    assert.equal('rows' in step, false, 'steps 仍带 rows')
  }
})

test('small AI receipt keeps rows and reports its size', () => {
  const model = projectResultForAi(result([['1', 'a'], ['2', 'b']]), 'exec-2', true)
  assert.deepEqual(model.rows, [['1', 'a'], ['2', 'b']])
  assert.equal(model.rowCount, 2)
  assert.equal(model.controlLost, true)
  assert.equal(model.resultBudget.truncated, false)
  assert.ok(model.resultBudget.bytes <= AI_RESULT_MAX_BYTES)
})
