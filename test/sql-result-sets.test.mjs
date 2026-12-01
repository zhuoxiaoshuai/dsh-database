import test from 'node:test'
import assert from 'node:assert/strict'
import { archiveResultSet } from '../src/client/sql/result-sets.ts'

const step = sql => ({ sql, kind: 'select', status: 'ok' })

test('archiving keeps earlier result sets in run order', () => {
  let sets = archiveResultSet([], [step('select 1')], '结果 1', 'a')
  sets = archiveResultSet(sets, [step('select 2')], '结果 2', 'b')
  assert.deepEqual(sets.map(set => set.label), ['结果 1', '结果 2'])
  assert.equal(sets[0].steps[0].sql, 'select 1')
})

test('archiving skips an empty run and caps the kept sets', () => {
  assert.deepEqual(archiveResultSet([], [], '结果 1', 'a'), [])
  let sets = []
  for (let index = 1; index <= 12; index++) sets = archiveResultSet(sets, [step(`select ${index}`)], `结果 ${index}`, String(index), 10)
  assert.equal(sets.length, 10)
  assert.equal(sets[0].label, '结果 3')
  assert.equal(sets.at(-1).label, '结果 12')
})
