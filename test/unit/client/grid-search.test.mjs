import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSearchIndex, searchCells, searchColumns } from '../../../src/client/grid-search/match.ts'
import { planGridReplace, replaceTextAll, replaceTextOnce } from '../../../src/client/grid-search/replace.ts'
import { revealInScroller } from '../../../src/client/grid-search/reveal.ts'
import { compensateSuppressedDelete } from '../../../src/client/text-input-delete.ts'

const result = {
  columns: ['id', 'name', 'note'],
  rows: [
    ['1', 'Ada', 'nullable'],
    ['2', 'bob', null],
    ['3', 'OLD', 'x'.repeat(90) + 'Tail'],
  ],
}

test('matches raw values without case, and not a short prefix of NULL', () => {
  assert.deepEqual(searchCells({ result, draftRows: [], changed: {}, primaryKeys: ['id'], query: 'ada' }), [{ row: 0, col: 1 }])
  assert.deepEqual(searchCells({ result, draftRows: [], changed: {}, primaryKeys: ['id'], query: 'TAIL' }), [{ row: 2, col: 2 }])
  assert.deepEqual(searchCells({ result, draftRows: [], changed: {}, primaryKeys: ['id'], query: 'nu' }), [{ row: 0, col: 2 }])
  assert.deepEqual(searchCells({ result, draftRows: [], changed: {}, primaryKeys: [], query: '  ' }), [])
})

test('NULL matches only the keyword NULL, including the text NULL', () => {
  const withText = {
    columns: ['note'],
    rows: [['NULL'], [null], ['ok']],
  }
  assert.deepEqual(searchCells({ result: withText, draftRows: [], changed: {}, primaryKeys: [], query: 'Null' }), [
    { row: 0, col: 0 },
    { row: 1, col: 0 },
  ])
  assert.deepEqual(searchCells({ result: withText, draftRows: [], changed: {}, primaryKeys: [], query: 'n' }), [
    { row: 0, col: 0 },
  ])
})

test('draft rows and unsaved values replace the stored cell', () => {
  const hits = searchCells({
    result,
    draftRows: [
      { values: { id: null, name: 'Draft', note: 'first' } },
      { values: { id: null, name: 'second', note: 'zzz' } },
    ],
    changed: { '["3"]': { name: 'Edited' } },
    primaryKeys: ['id'],
    query: 'draft',
  })
  assert.deepEqual(hits, [{ row: -1, col: 1 }])
  assert.deepEqual(searchCells({
    result,
    draftRows: [{ values: { name: 'Draft' } }, { values: { name: 'second' } }],
    changed: { '["3"]': { name: 'Edited' } },
    primaryKeys: ['id'],
    query: 'edited',
  }), [{ row: 2, col: 1 }])
  assert.deepEqual(searchCells({
    result,
    draftRows: [{ values: { name: 'Draft' } }, { values: { name: 'second' } }],
    changed: { '["3"]': { name: 'Edited' } },
    primaryKeys: ['id'],
    query: 'old',
  }), [])
  assert.deepEqual(searchCells({
    result,
    draftRows: [{ values: { name: 'Draft' } }, { values: { name: 'second' } }],
    changed: {},
    primaryKeys: ['id'],
    query: 'second',
  }), [{ row: -2, col: 1 }])
})

test('should match column names only when the scope is field', () => {
  // Arrange
  const columns = ['id', 'name', 'created_at']
  // Act & Assert：查列名命中，查单元格值不命中
  assert.deepEqual(searchColumns(columns, 'NAME'), [1])
  assert.deepEqual(searchColumns(columns, 'Ada'), [])
  // 范围切到 field 后不再产出单元格命中
  assert.deepEqual(searchCells({ result, draftRows: [], changed: {}, primaryKeys: [], query: 'ada', scope: 'field' }), [])
  // 空查询不命中任何列
  assert.deepEqual(searchColumns(columns, '  '), [])
})

test('should respect the case switch when matchCase is on', () => {
  // Arrange
  const query = { result, draftRows: [], changed: {}, primaryKeys: ['id'] }
  // Act & Assert
  assert.deepEqual(searchCells({ ...query, query: 'ADA', matchCase: true }), [])
  assert.deepEqual(searchCells({ ...query, query: 'Ada', matchCase: true }), [{ row: 0, col: 1 }])
  assert.deepEqual(searchColumns(['id', 'name'], 'NAME', true), [])
  assert.deepEqual(searchColumns(['id', 'name'], 'name', true), [1])
})

test('prebuilt lowercase index yields the same hits as direct scan', () => {
  // Arrange：草稿行、非空 unsaved 覆盖、NULL、空串、大小写都覆盖到
  const input = {
    result,
    draftRows: [{ values: { id: null, name: 'Draft', note: 'first' } }, { values: { id: null, name: 'second', note: 'zzz' } }],
    changed: { '["3"]': { name: 'Edited' } },
    primaryKeys: ['id'],
  }
  const index = buildSearchIndex(input)
  // Act & Assert
  for (const query of ['ada', 'TAIL', 'nu', 'Null', 'draft', 'edited', 'old', 'second', '', '  ', 'x']) {
    assert.deepEqual(searchCells({ ...input, query, index }), searchCells({ ...input, query }), `query=${JSON.stringify(query)}`)
  }
  // 大小写敏感查找忽略小写索引，仍按原文匹配
  assert.deepEqual(searchCells({ ...input, query: 'Edited', matchCase: true, index }), searchCells({ ...input, query: 'Edited', matchCase: true }))
  assert.deepEqual(searchCells({ ...input, query: 'edited', matchCase: true, index }), [])
})

test('replace helpers replace literally, follow case mode and preserve untouched text', () => {
  assert.deepEqual(replaceTextOnce('One two ONE', 'one', 'X'), { value: 'X two ONE', count: 1 })
  assert.deepEqual(replaceTextOnce('One two ONE', 'one', 'X', true), { value: 'One two ONE', count: 0 })
  assert.deepEqual(replaceTextAll('One two ONE', 'one', 'X'), { value: 'X two X', count: 2 })
  // 替换串按字面量写入，不当正则/替换模板解释
  assert.deepEqual(replaceTextAll('a.b(a.b)', '.', '-'), { value: 'a-b(a-b)', count: 2 })
  assert.deepEqual(replaceTextAll('aa', 'a', '$&'), { value: '$&$&', count: 2 })
  assert.deepEqual(replaceTextAll('abc', '', 'x'), { value: 'abc', count: 0 })
})

test('replace plan respects writability, current hit, NULL and trims the needle like the search bar', () => {
  const hits = [{ row: 0, col: 1 }, { row: 1, col: 1 }, { row: -1, col: 1 }, { row: 2, col: 1 }]
  const values = new Map([['0:1', 'foo foo'], ['1:1', 'FOO'], ['-1:1', 'foo'], ['2:1', null]])
  const input = {
    hits,
    needle: ' foo ',
    replacement: 'X',
    valueAt: hit => values.get(`${hit.row}:${hit.col}`) ?? null,
    writable: hit => hit.row !== 1,
  }
  assert.deepEqual(planGridReplace({ ...input, all: true }), {
    cells: [
      { row: 0, col: 1, value: 'X X' },
      { row: -1, col: 1, value: 'X' },
    ],
    occurrences: 3,
    skipped: 1,
  })
  assert.deepEqual(planGridReplace({ ...input, all: false, current: hits[0] }), {
    cells: [{ row: 0, col: 1, value: 'X foo' }],
    occurrences: 1,
    skipped: 0,
  })
  assert.deepEqual(planGridReplace({ ...input, all: false, current: hits[1] }), { cells: [], occurrences: 0, skipped: 1 })
  assert.deepEqual(planGridReplace({ ...input, all: false, current: hits[3] }), { cells: [], occurrences: 0, skipped: 0 })
})

test('should compensate exactly one delete when upstream already prevented the default', () => {
  // Arrange
  const key = (name, prevented, composing = false) => ({ key: name, defaultPrevented: prevented, isComposing: composing })
  // Act & Assert：未拦截时保持原生行为，不介入
  assert.equal(compensateSuppressedDelete(key('Backspace', false), 'abc', 3, 3), null)
  assert.equal(compensateSuppressedDelete(key('Delete', false), 'abc', 0, 0), null)
  // 退格删 caret 前一字符、删除键删 caret 处字符
  assert.deepEqual(compensateSuppressedDelete(key('Backspace', true), 'abc', 3, 3), { next: 'ab', caret: 2 })
  assert.deepEqual(compensateSuppressedDelete(key('Delete', true), 'abc', 0, 0), { next: 'bc', caret: 0 })
  // 有选区时删选区
  assert.deepEqual(compensateSuppressedDelete(key('Backspace', true), 'abcd', 1, 3), { next: 'ad', caret: 1 })
  // 组词中与边界无操作
  assert.equal(compensateSuppressedDelete(key('Backspace', true, true), 'abc', 3, 3), null)
  assert.equal(compensateSuppressedDelete(key('Backspace', true), 'abc', 0, 0), null)
})

// 定位滚动：命中已在可视带内时绝不移动滚动条（否则逐字符输入会把表格一行一行拖着走）
function fakeScroller(overrides = {}) {
  return {
    scrollTop: 0,
    scrollLeft: 0,
    scrollHeight: 1000,
    clientHeight: 200,
    scrollWidth: 300,
    clientWidth: 300,
    getBoundingClientRect: () => ({ top: 0, left: 0, bottom: 200, right: 300, width: 300, height: 200 }),
    ...overrides,
  }
}

test('should not move the scroller when the hit is already inside the visible band', () => {
  // Arrange：可视带 = 表头下沿(20) 到滚动口底边(200)，命中格在带内
  const scroller = fakeScroller()
  const target = { top: 40, bottom: 62, left: 100, right: 160, width: 60, height: 22 }
  // Act
  revealInScroller(scroller, target, { top: 20 })
  // Assert
  assert.equal(scroller.scrollTop, 0)
  assert.equal(scroller.scrollLeft, 0)
})

test('should center the hit below the sticky header when it is out of view', () => {
  // Arrange：命中在下方时滚动量要留出整条可视带的余量，避免下一次只滚一行
  const scroller = fakeScroller()
  const target = { top: 300, bottom: 322, left: 100, right: 160, width: 60, height: 22 }
  // Act
  revealInScroller(scroller, target, { top: 20 })
  // Assert：bandTop=20、bandHeight=180，命中顶端距带顶 280，居中偏移 79
  assert.equal(scroller.scrollTop, 201)
})

test('should reveal a hit hidden under the sticky header without moving when already clear', () => {
  // Arrange：命中顶端在表头下沿之上，需要上滚；表头吸顶时不能把命中压在表头下面
  const hidden = fakeScroller()
  // Act
  revealInScroller(hidden, { top: 5, bottom: 27, left: 0, right: 60, width: 60, height: 22 }, { top: 20 })
  // Assert：向上滚到顶即止（不会产出负滚动）
  assert.equal(hidden.scrollTop, 0)
  // 已完全落在带内的命中重复定位时滚动条不动
  const clear = fakeScroller()
  revealInScroller(clear, { top: 20, bottom: 42, left: 0, right: 60, width: 60, height: 22 }, { top: 20 })
  assert.equal(clear.scrollTop, 0)
})

test('should scroll horizontally by the minimum amount only when the column is clipped', () => {
  // Arrange
  const scroller = fakeScroller({ scrollLeft: 40, scrollWidth: 500 })
  // Act & Assert：右侧被裁切时只补足差值
  revealInScroller(scroller, { top: 40, bottom: 62, left: 280, right: 340, width: 60, height: 22 }, {}, { vertical: false })
  assert.equal(scroller.scrollLeft, 80)
  // 落在可视带内时不动
  const inside = fakeScroller({ scrollLeft: 40 })
  revealInScroller(inside, { top: 40, bottom: 62, left: 100, right: 160, width: 60, height: 22 }, {}, { vertical: false })
  assert.equal(inside.scrollLeft, 40)
})
