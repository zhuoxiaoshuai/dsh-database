import test from 'node:test'
import assert from 'node:assert/strict'
import { compareDbIntegers, compareDbValues, dbRowClass, nextDbSort, sortDbRows } from '../../../src/client/workspace/parts/layout/db-table.ts'

test('sorting cycles asc, desc and original order per column', () => {
  assert.deepEqual(nextDbSort(undefined, undefined, 'v'), { key: 'v', order: 'asc' })
  assert.deepEqual(nextDbSort('v', 'asc', 'v'), { key: 'v', order: 'desc' })
  assert.deepEqual(nextDbSort('v', 'desc', 'v'), {})
})

test('numeric strings compare numerically instead of lexicographically', () => {
  assert.ok(compareDbValues('10', '2') > 0)
  assert.ok(compareDbValues('2', '10') < 0)
  assert.equal(compareDbValues('abc', 'abc'), 0)
  assert.ok(compareDbIntegers('9', '10') < 0)
  assert.ok(compareDbIntegers('10', '9') > 0)
})

test('null values sort last regardless of direction', () => {
  const rows = [{ v: 'b' }, { v: null }, { v: 'a' }]
  const value = (row, key) => row[key]
  assert.deepEqual(sortDbRows(rows, 'v', 'asc', value).map(row => row.v), ['a', 'b', null])
  assert.deepEqual(sortDbRows(rows, 'v', 'desc', value).map(row => row.v), ['b', 'a', null])
})

test('row class reflects active selection', () => {
  assert.equal(dbRowClass(true), 'is-active')
  assert.equal(dbRowClass(false), '')
})
