import test from 'node:test'
import assert from 'node:assert/strict'
import { selectionTargets, partitionBulkTargets } from '../../../src/client/grid-bulk-fill.ts'

test('selectionTargets 按可见行序枚举框选：草稿行在前、数据行在后', () => {
  const targets = selectionTargets({
    selection: { kind: 'range', r1: -1, c1: 0, r2: 0, c2: 1 },
    selected: undefined,
    draftCount: 1,
    dataCount: 2,
    columnCount: 3,
    order: [0, 1, 2],
  })
  assert.deepEqual(targets, [
    { row: -1, col: 0 }, { row: -1, col: 1 },
    { row: 0, col: 0 }, { row: 0, col: 1 },
  ])
})

test('selectionTargets 没有显式选区时退回当前焦点格', () => {
  const targets = selectionTargets({
    selection: undefined,
    selected: { row: 1, col: 2 },
    draftCount: 0,
    dataCount: 2,
    columnCount: 3,
    order: [0, 1, 2],
  })
  assert.deepEqual(targets, [{ row: 1, col: 2 }])
})

test('selectionTargets 按置顶显示列序遍历，覆盖所有已载入行', () => {
  const targets = selectionTargets({
    selection: { kind: 'columns', columns: [0, 2] },
    selected: undefined,
    draftCount: 0,
    dataCount: 2,
    columnCount: 3,
    order: [2, 0, 1],
  })
  assert.deepEqual(targets, [
    { row: 0, col: 2 }, { row: 0, col: 0 },
    { row: 1, col: 2 }, { row: 1, col: 0 },
  ])
})

test('selectionTargets 空白选区/零列/越界行返回空数组', () => {
  const base = { selected: undefined, draftCount: 0, dataCount: 1, columnCount: 2, order: [0, 1] }
  assert.deepEqual(selectionTargets({ ...base, selection: { kind: 'columns', columns: [] } }), [])
  assert.deepEqual(selectionTargets({ ...base, selection: undefined }), [])
  assert.deepEqual(selectionTargets({ ...base, columnCount: 0, selection: { kind: 'columns', columns: [0] } }), [])
  assert.deepEqual(selectionTargets({ ...base, selection: { kind: 'range', r1: -2, c1: 0, r2: -2, c2: 1 } }), [])
})

test('partitionBulkTargets 拆出可写格并统计跳过数，保留原始附加字段', () => {
  const targets = [
    { row: 0, col: 0, value: 'a' },
    { row: 0, col: 1, value: 'b' },
    { row: 1, col: 0, value: 'c' },
  ]
  const result = partitionBulkTargets(targets, target => target.col === 0)
  assert.deepEqual(result.writable, [{ row: 0, col: 0, value: 'a' }, { row: 1, col: 0, value: 'c' }])
  assert.equal(result.skipped, 1)
})