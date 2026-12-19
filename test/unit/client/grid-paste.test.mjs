import test from 'node:test'
import assert from 'node:assert/strict'
import { parseTsv, planPaste, planCopiedRowPaste } from '../../../src/client/grid-paste.ts'

const columns = ['id', 'name', 'note']

test('parseTsv 解析制表符分列、CRLF 换行与末尾单换行', () => {
  assert.deepEqual(parseTsv('a\tb\r\nc\td\r\n'), [['a', 'b'], ['c', 'd']])
  assert.deepEqual(parseTsv('only'), [['only']])
  assert.deepEqual(parseTsv(''), [])
  assert.deepEqual(parseTsv('a\t\tc'), [['a', '', 'c']])
})

test('parseTsv 保留引号内的制表符、换行与转义双引号', () => {
  assert.deepEqual(parseTsv('"a\tb"\t"line1\nline2"\n"say ""hi"""\tplain'), [
    ['a\tb', 'line1\nline2'],
    ['say "hi"', 'plain'],
  ])
})

test('planPaste 从锚点向右下铺开并写入已有数据行', () => {
  const plan = planPaste({
    matrix: [['a', 'b'], ['c', 'd']],
    anchor: { row: 0, col: 0 },
    draftCount: 0,
    dataCount: 3,
    columns,
    order: [0, 1, 2],
    writable: () => true,
  })
  assert.deepEqual(plan.edits, [
    { row: 0, col: 0, value: 'a' },
    { row: 0, col: 1, value: 'b' },
    { row: 1, col: 0, value: 'c' },
    { row: 1, col: 1, value: 'd' },
  ])
  assert.equal(plan.written, 4)
  assert.equal(plan.skipped, 0)
  assert.equal(plan.ignored, 0)
  assert.deepEqual(plan.newDrafts, [])
})

test('planPaste 从新增草稿行锚点起铺开，草稿行用负下标', () => {
  const plan = planPaste({
    matrix: [['x'], ['y']],
    anchor: { row: -1, col: 1 },
    draftCount: 1,
    dataCount: 1,
    columns,
    order: [0, 1, 2],
    writable: () => true,
  })
  assert.deepEqual(plan.edits, [
    { row: -1, col: 1, value: 'x' },
    { row: 0, col: 1, value: 'y' },
  ])
})

test('planPaste 超出表尾自动追加新草稿行，新草稿行探测负下标', () => {
  const probes = []
  const plan = planPaste({
    matrix: [['a', 'b'], ['c', 'd']],
    anchor: { row: 0, col: 0 },
    draftCount: 0,
    dataCount: 1,
    columns,
    order: [0, 1, 2],
    writable: (row, col, value) => { probes.push([row, col, value]); return true },
  })
  assert.deepEqual(plan.edits, [{ row: 0, col: 0, value: 'a' }, { row: 0, col: 1, value: 'b' }])
  assert.deepEqual(plan.newDrafts, [{ id: 'c', name: 'd' }])
  assert.equal(plan.written, 4)
  assert.deepEqual(probes.slice(2), [[-2, 0, 'c'], [-2, 1, 'd']])
})

test('planPaste 跳过只读格并忽略超出列范围的格', () => {
  const plan = planPaste({
    matrix: [['a', 'b', 'c', 'd'], ['e', 'f', 'g', 'h']],
    anchor: { row: 0, col: 0 },
    draftCount: 0,
    dataCount: 2,
    columns,
    order: [0, 1, 2],
    writable: (row, col) => col !== 1,
  })
  assert.deepEqual(plan.edits, [
    { row: 0, col: 0, value: 'a' },
    { row: 0, col: 2, value: 'c' },
    { row: 1, col: 0, value: 'e' },
    { row: 1, col: 2, value: 'g' },
  ])
  assert.equal(plan.skipped, 2)
  assert.equal(plan.ignored, 2)
  assert.equal(plan.written, 4)
})

test('planPaste 新增草稿行中只读列不写入，未写入列保持默认值', () => {
  const plan = planPaste({
    matrix: [['c', 'd'], ['e', 'f']],
    anchor: { row: 0, col: 0 },
    draftCount: 0,
    dataCount: 1,
    columns,
    order: [0, 1, 2],
    writable: (row, col) => !(row < 0 && col === 1),
  })
  assert.deepEqual(plan.edits, [
    { row: 0, col: 0, value: 'c' },
    { row: 0, col: 1, value: 'd' },
  ])
  assert.deepEqual(plan.newDrafts, [{ id: 'e' }])
  assert.equal(plan.skipped, 1)
  assert.equal(plan.written, 3)
})

test('planPaste 按置顶后的显示列序映射写回原始列下标', () => {
  const plan = planPaste({
    matrix: [['p', 'q', 'r']],
    anchor: { row: 0, col: 2 },
    draftCount: 0,
    dataCount: 1,
    columns,
    order: [2, 0, 1],
    writable: () => true,
  })
  assert.deepEqual(plan.edits, [
    { row: 0, col: 2, value: 'p' },
    { row: 0, col: 0, value: 'q' },
    { row: 0, col: 1, value: 'r' },
  ])
})

test('planPaste 锚点无效或矩阵为空时返回空计划', () => {
  const base = { draftCount: 0, dataCount: 1, columns, order: [0, 1, 2], writable: () => true }
  assert.deepEqual(planPaste({ ...base, matrix: [], anchor: { row: 0, col: 0 } }), { edits: [], newDrafts: [], written: 0, skipped: 0, ignored: 0 })
  assert.deepEqual(planPaste({ ...base, matrix: [['a']], anchor: { row: 9, col: 0 } }), { edits: [], newDrafts: [], written: 0, skipped: 0, ignored: 0 })
  assert.deepEqual(planPaste({ ...base, matrix: [['a']], anchor: { row: -2, col: 0 } }), { edits: [], newDrafts: [], written: 0, skipped: 0, ignored: 0 })
})

test('planCopiedRowPaste 只保留可插入列并统计跳过列', () => {
  const result = planCopiedRowPaste({
    rows: [
      [['id', '1'], ['name', 'a'], ['auto', 'x']],
      [['id', '2'], ['auto', 'y']],
    ],
    insertable: column => column !== 'auto',
  })
  assert.deepEqual(result.drafts, [{ id: '1', name: 'a' }, { id: '2' }])
  assert.equal(result.filled, 2)
  assert.equal(result.skippedColumns, 1)
})