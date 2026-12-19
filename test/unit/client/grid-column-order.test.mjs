import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canPinColumns, columnsBetween, orderByPinned, pinColumnNames, pinnedIndices, unpinColumnNames,
} from '../../../src/client/grid-column-order.ts'
import { cellsInSelection } from '../../../src/client/grid-copy/format.ts'

const COLUMNS = ['id', 'name', 'city', 'amount']

test('orderByPinned moves pinned columns to the front in pin order and keeps the rest in result order', () => {
  assert.deepEqual(orderByPinned(COLUMNS, ['city']), [2, 0, 1, 3])
  assert.deepEqual(orderByPinned(COLUMNS, ['amount', 'id']), [3, 0, 1, 2])
})

test('orderByPinned leaves rendering untouched when nothing is pinned', () => {
  assert.equal(orderByPinned(COLUMNS, undefined), undefined)
  assert.equal(orderByPinned(COLUMNS, []), undefined)
})

test('orderByPinned ignores names that no longer exist in the result', () => {
  assert.deepEqual(orderByPinned(COLUMNS, ['gone', 'name']), [1, 0, 2, 3])
  assert.equal(orderByPinned(COLUMNS, ['gone']), undefined)
})

test('pinnedIndices resolves names once and keeps the stored order', () => {
  assert.deepEqual(pinnedIndices(COLUMNS, ['name', 'name', 'id']), [1, 0])
  assert.deepEqual(pinnedIndices(COLUMNS, ['nope']), [])
})

test('pinColumnNames appends new names and never duplicates an existing pin', () => {
  assert.deepEqual(pinColumnNames(undefined, ['name']), ['name'])
  assert.deepEqual(pinColumnNames(['name'], ['name', 'id']), ['name', 'id'])
})

test('unpinColumnNames drops the column so it falls back to its original position', () => {
  const pinned = unpinColumnNames(['name', 'id'], ['name'])
  assert.deepEqual(pinned, ['id'])
  assert.deepEqual(orderByPinned(COLUMNS, pinned), [0, 1, 2, 3])
})

test('columnsBetween follows display order and stays undefined for an identity layout', () => {
  assert.equal(columnsBetween(undefined, 0, 2), undefined)
  assert.equal(columnsBetween([0, 1, 2, 3], 0, 2), undefined)
  // city 置顶后显示位是 [2,0,1,3]：从 city 框到 name 应得到 {city, id, name}，而不是下标区间 1..2。
  assert.deepEqual(columnsBetween([2, 0, 1, 3], 2, 1), [2, 0, 1])
  assert.deepEqual(columnsBetween([2, 0, 1, 3], 1, 2), [2, 0, 1])
})

test('columnsBetween reports nothing when a column cannot be located', () => {
  assert.equal(columnsBetween([2, 0, 1, 3], 2, 9), undefined)
})

test('canPinColumns rejects duplicate or empty names because pins are resolved by name', () => {
  assert.equal(canPinColumns(COLUMNS), true)
  assert.equal(canPinColumns(['id', 'id']), false)
  assert.equal(canPinColumns(['id', '']), false)
  assert.equal(canPinColumns([]), false)
})

test('copy follows the displayed column order once a pinned order is active', () => {
  const result = { columns: ['id', 'name', 'city'], rows: [['1', 'amy', 'bj']] }
  const order = [2, 0, 1]
  const grid = cellsInSelection(result, [], {}, [], { kind: 'range', r1: 0, c1: 0, r2: 0, c2: 2, columns: order }, [], 'range', order)
  assert.deepEqual(grid.columns, ['city', 'id', 'name'])
  assert.deepEqual(grid.rows, [['bj', '1', 'amy']])
  // 不传 order 时保持原契约：按下标升序输出。
  const plain = cellsInSelection(result, [], {}, [], { kind: 'range', r1: 0, c1: 0, r2: 0, c2: 2 })
  assert.deepEqual(plain.columns, ['id', 'name', 'city'])
})
