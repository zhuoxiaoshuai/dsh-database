import test from 'node:test'
import assert from 'node:assert/strict'
import { cellsInSelection, formatCommaList, formatInsert, formatTsv, formatUpdate, sqlLiteral } from '../../../src/client/grid-copy/format.ts'
import { selectColumn, sameSelection, selectionContains, selectionRows } from '../../../src/client/grid-copy/selection.ts'
import { placeCopyMenu } from '../../../src/client/grid-copy/placement.ts'
import { buildSearchIndex, searchCells, searchColumns } from '../../../src/client/grid-search/match.ts'
import { planGridReplace, replaceTextAll, replaceTextOnce } from '../../../src/client/grid-search/replace.ts'
import { revealInScroller } from '../../../src/client/grid-search/reveal.ts'
import { compensateSuppressedDelete } from '../../../src/client/text-input-delete.ts'
import { isHostDark, HOST_DARK_ATTRIBUTE } from '../../../src/client/workspace/parts/theme/host-theme.ts'
import { overlayMenuClass } from '../../../src/client/workspace/parts/overlay-menu.ts'
import { generateKafkaCommand, kafkaBuilderOperations, messageDraft, newBuilderDraft } from '../../../src/client/kafka/builder-model.ts'
import { parseKafkaCommand, kafkaBytes } from '../../../src/shared/kafka-command.mjs'
import { kafkaBytes as hostBytes } from '../../../src/host/data-sources/kafka/command.mjs'
import { createKafkaBatch, splitKafkaCommands, kafkaWriteSummary, runKafkaBatch } from '../../../src/shared/kafka-batch.ts'
import { connectionBridge } from '../../../src/client/connection-bridge.ts'
import { trapDialogTabKey } from '../../../src/client/kafka/dialog-focus.ts'
import { assistNativeInputKey } from '../../../src/client/workspace/parts/controls/native-input-assist.ts'

// ---- grid-copy.test.mjs ----
{
const columns = ['a字段', 'b字段', 'c字段']
const rows = [['a', 'b', '1'], ['e', '2', 'g']]

test('tsv copies fields, values, or both', () => {
  assert.equal(formatTsv(columns, rows, 'fields'), 'a字段\tb字段\tc字段')
  assert.equal(formatTsv(columns, rows, 'values'), 'a\tb\t1\ne\t2\tg')
  assert.equal(formatTsv(columns, rows, 'both'), 'a字段\tb字段\tc字段\na\tb\t1\ne\t2\tg')
  assert.equal(formatTsv(['note'], [[null], ['']], 'values'), 'NULL\n""')
})

test('comma list flattens rows, quotes strings and leaves numbers', () => {
  assert.equal(formatCommaList(columns, rows, 'fields'), 'a字段,b字段,c字段')
  assert.equal(formatCommaList(columns, rows, 'values'), "'a','b',1,'e',2,'g'")
  assert.equal(formatCommaList(columns, rows, 'both'), "a字段,b字段,c字段\n'a','b',1,'e',2,'g'")
  assert.equal(formatCommaList(['note', 'n'], [['a', '2']], 'values', ['varchar(10)', 'int']), "'a',2")
  assert.equal(formatCommaList(['note'], [[null]], 'values'), 'NULL')
  assert.equal(formatCommaList(['note'], [['a'], ['b']], 'values'), "'a','b'")
  assert.equal(formatCommaList(['note'], [["a'b"], [null], ['']], 'values'), "'a''b',NULL,''")
  assert.equal(formatCommaList(['note'], [], 'both'), 'note\n')
  assert.equal(sqlLiteral("a'b", 'varchar(10)'), "'a''b'")
})

test('column selection toggles arbitrary columns and extends in either direction', () => {
  let selection = selectColumn(undefined, 2, null, false, false)
  selection = selectColumn(selection, 0, 2, false, true)
  assert.deepEqual(selection.columns, [0, 2])
  selection = selectColumn(selection, 2, 0, false, true)
  assert.deepEqual(selection.columns, [0])
  selection = selectColumn(selection, 0, 0, false, true)
  assert.deepEqual(selection.columns, [])
  assert.deepEqual(selectionRows(selection, 2, 3), [])
  assert.deepEqual(selectColumn(selection, 0, 2, true, false).columns, [0, 1, 2])
  assert.deepEqual(selectColumn(selection, 2, 0, true, false).columns, [0, 1, 2])
  assert.deepEqual(selectColumn(selection, 1, null, true, false).columns, [1])
})

test('discontinuous columns copy in table order with draft and changed values', () => {
  const selection = { kind: 'columns', columns: [2, 0] }
  const picked = cellsInSelection({ columns: ['id', 'ignored', 'note'], rows: [['1', 'skip', 'old']] },
    [{ values: { id: '7', note: 'draft' } }, { values: { id: '8', note: '' } }],
    { '["1"]': { note: 'edited' } }, ['id'], selection, ['int', 'varchar', 'varchar'])
  assert.deepEqual(picked, { columns: ['id', 'note'], rows: [['7', 'draft'], ['8', ''], ['1', 'edited']], types: ['int', 'varchar'] })
  assert.equal(selectionContains(selection, { row: -2, col: 2 }, 2, 1), true)
  assert.equal(selectionContains(selection, { row: 0, col: 1 }, 2, 1), false)
  assert.equal(selectionContains(selection, { row: 1, col: 2 }, 2, 1), false)
  assert.deepEqual(cellsInSelection({ columns: ['id', 'note'], rows: [] }, [], {}, [], selection), { columns: ['id'], rows: [], types: [''] })
})

test('range highlighting and copying agree on reverse draft row order', () => {
  const selection = { kind: 'range', r1: 1, c1: 2, r2: -2, c2: 0 }
  const rows = selectionRows(selection, 3, 2)
  assert.deepEqual(rows, [-2, -3, 0, 1])
  for (const row of [-1, -2, -3, 0, 1, 2]) {
    assert.equal(selectionContains(selection, { row, col: 1 }, 3, 2), rows.includes(row))
  }
})

test('copy popup placement keeps both levels inside viewport without overlap', () => {
  const main = { width: 208, height: 280 }, fly = { width: 156, height: 102 }, viewport = { width: 1200, height: 800 }
  for (const [x, y] of [[8, 8], [1195, 8], [8, 795], [1195, 795], [180, 650]]) {
    const p = placeCopyMenu(x, y, main, fly, 200, viewport)
    assert.equal(p.inline, false)
    assert.ok(p.left >= 8 && p.left + main.width <= viewport.width - 8)
    assert.ok(p.top >= 8 && p.top + main.height <= viewport.height - 8)
    assert.ok(p.flyLeft >= 8 && p.flyLeft + fly.width <= viewport.width - 8)
    assert.ok(p.flyTop >= 8 && p.flyTop + fly.height <= viewport.height - 8)
    assert.ok(p.flyLeft >= p.left + main.width + 6 || p.flyLeft + fly.width + 6 <= p.left)
  }
  const shifted = placeCopyMenu(100, 10, main, fly, 100, { width: 400, height: 500 })
  assert.equal(shifted.inline, false)
  assert.ok(shifted.flyLeft >= shifted.left + main.width + 6)
  assert.equal(placeCopyMenu(250, 10, main, fly, 100, { width: 320, height: 500 }).inline, true)
})

test('insert quotes identifiers and values', () => {
  assert.equal(
    formatInsert('mysql', 'records', ['a字段', 'c字段'], [['a', '1']], ['varchar(10)', 'int'], 'app'),
    "INSERT INTO `app`.`records` (`a字段`, `c字段`) VALUES ('a', 1);",
  )
  // 表名未知也不拒绝：落成显眼的占位符，粘进客户端会立刻报错而不是静默改错表。
  assert.equal(formatInsert('oracle', '', ['id'], [['7']]), "INSERT INTO <表名> (\"id\") VALUES (7);")
  assert.equal(
    formatInsert('mysql', 'records', ['note'], [['a'], ['b']]),
    "INSERT INTO `records` (`note`) VALUES ('a');\nINSERT INTO `records` (`note`) VALUES ('b');",
  )
})

test('update sets the selected columns and filters by primary key', () => {
  const names = ['id', 'note', 'extra']
  const rows = [['1', 'a', 'x'], ['2', null, 'y']]
  // 全列选中：SET 覆盖所有字段，WHERE 只用主键。
  assert.equal(
    formatUpdate('mysql', 'records', rows, names, ['int', 'varchar', 'varchar'], [0, 1, 2], [0], 'app'),
    "UPDATE `app`.`records` SET `id` = 1, `note` = 'a', `extra` = 'x' WHERE `id` = 1;\n"
    + "UPDATE `app`.`records` SET `id` = 2, `note` = NULL, `extra` = 'y' WHERE `id` = 2;",
  )
  // 只选中部分字段：SET 收窄，WHERE 不变。
  assert.equal(
    formatUpdate('mysql', 'records', rows, names, ['int', 'varchar', 'varchar'], [1], [0]),
    "UPDATE `records` SET `note` = 'a' WHERE `id` = 1;\nUPDATE `records` SET `note` = NULL WHERE `id` = 2;",
  )
  // 复合主键用 AND 连接；主键为 NULL 时退化成 IS NULL。
  assert.equal(
    formatUpdate('oracle', 't', [[null, 'n', 'v']], ['ID', 'NOTE', 'EXTRA'], [], [2], [0, 1]),
    'UPDATE "t" SET "EXTRA" = \'v\' WHERE "ID" IS NULL AND "NOTE" = \'n\';',
  )
  // 没有主键不再拒绝：退化成用选中字段定位，粘出去至少是一份能改的草稿。
  assert.equal(
    formatUpdate('mysql', 'records', [['1', 'a']], ['id', 'note'], [], [1], []),
    "UPDATE `records` SET `note` = 'a' WHERE `note` = 'a';",
  )
  // 表名确认不了用占位符，而不是拒绝生成。
  assert.equal(
    formatUpdate('oracle', '', [['7', 'n']], ['ID', 'NOTE'], [], [1], [0]),
    'UPDATE <表名> SET "NOTE" = \'n\' WHERE "ID" = 7;',
  )
  // 唯一还拦的情况：完全没有 SET 字段。
  assert.throws(() => formatUpdate('mysql', 'records', rows, names, [], [], [0]), /字段/)
})

test('sameSelection compares ranges, explicit column sets and column selections', () => {
  const range = { kind: 'range', r1: 1, c1: 0, r2: 5, c2: 3 }
  assert.equal(sameSelection(range, { ...range }), true)
  assert.equal(sameSelection(range, { ...range, r2: 6 }), false)
  assert.equal(sameSelection(range, { kind: 'columns', columns: [0, 1, 2, 3] }), false)
  assert.equal(sameSelection(range, { ...range, columns: [0, 1, 2, 3] }), false)
  assert.equal(sameSelection({ ...range, columns: [0, 1, 2, 3] }, { ...range, columns: [0, 1, 2, 3] }), true)
  assert.equal(sameSelection({ ...range, columns: [0, 2] }, { ...range, columns: [0, 1] }), false)
  assert.equal(sameSelection({ kind: 'columns', columns: [2, 0] }, { kind: 'columns', columns: [0, 2] }), false)
  assert.equal(sameSelection({ kind: 'columns', columns: [2, 0] }, { kind: 'columns', columns: [2, 0] }), true)
  assert.equal(sameSelection(null, undefined), false)
  assert.equal(sameSelection(null, null), true)
})

test('range copy keeps edits and draft rows in screen order', () => {
  const picked = cellsInSelection(
    { columns: ['id', 'note'], rows: [['1', 'old']] },
    [{ values: { id: '', note: 'new' } }],
    { '["1"]': { note: 'edited' } },
    ['id'],
    { kind: 'range', r1: -1, c1: 1, r2: 0, c2: 1 },
  )
  assert.deepEqual(picked, { columns: ['note'], rows: [['new'], ['edited']], types: [''] })
  const bothDrafts = cellsInSelection(
    { columns: ['id', 'note'], rows: [['1', 'old']] },
    [{ values: { note: 'first' } }, { values: { note: 'second' } }],
    {},
    [],
    { kind: 'range', r1: -1, c1: 1, r2: 0, c2: 1 },
  )
  assert.deepEqual(bothDrafts.rows, [['first'], ['second'], ['old']])
})
}

// ---- grid-search.test.mjs ----
{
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
}

// ---- host-theme.test.mjs ----
{
test('host dark follows body[data-ds-dark-theme] before html class', () => {
  assert.equal(isHostDark({ body: { hasAttribute: name => name === HOST_DARK_ATTRIBUTE } }), true)
  assert.equal(isHostDark({
    documentElement: { classList: { contains: () => false }, dataset: {}, style: { colorScheme: 'light' } },
    body: { hasAttribute: () => false },
  }), false)
})

test('host dark accepts html.dark, data-theme, and color-scheme', () => {
  assert.equal(isHostDark({ documentElement: { classList: { contains: name => name === 'dark' }, dataset: {}, style: {} }, body: { hasAttribute: () => false } }), true)
  assert.equal(isHostDark({ documentElement: { classList: { contains: () => false }, dataset: { theme: 'dark' }, style: {} }, body: { hasAttribute: () => false } }), true)
  assert.equal(isHostDark({ documentElement: { classList: { contains: () => false }, dataset: {}, style: { colorScheme: 'dark' } }, body: { hasAttribute: () => false } }), true)
  assert.equal(isHostDark({ documentElement: { classList: { contains: () => false }, dataset: {}, style: { colorScheme: 'light' } }, body: { hasAttribute: () => false } }), false)
})

test('prefers-color-scheme is last resort when host has no explicit scheme', () => {
  assert.equal(isHostDark({
    documentElement: { classList: { contains: () => false }, dataset: {}, style: {} },
    body: { hasAttribute: () => false },
    defaultView: { matchMedia: () => ({ matches: true }) },
  }), true)
  assert.equal(isHostDark({
    documentElement: { classList: { contains: () => false }, dataset: {}, style: { colorScheme: 'light' } },
    body: { hasAttribute: () => false },
    defaultView: { matchMedia: () => ({ matches: true }) },
  }), false)
})

test('overlay menu class follows workbench or host body dark', () => {
  const light = { closest: () => ({ classList: { contains: () => false } }) }
  const dark = { closest: () => ({ classList: { contains: name => name === 'db-dark' } }) }
  assert.equal(overlayMenuClass(light, '', { body: { hasAttribute: () => false }, documentElement: { classList: { contains: () => false }, dataset: {}, style: { colorScheme: 'light' } } }), 'db-search-select-menu')
  assert.equal(overlayMenuClass(dark, 'db-template-picker-menu', { body: { hasAttribute: () => false } }), 'db-search-select-menu db-dark db-template-picker-menu')
  assert.equal(overlayMenuClass(null, '', { body: { hasAttribute: name => name === HOST_DARK_ATTRIBUTE } }), 'db-search-select-menu db-dark')
  assert.equal(overlayMenuClass(null, '', { body: { hasAttribute: () => false }, documentElement: { classList: { contains: () => false }, dataset: {}, style: { colorScheme: 'light' } } }), 'db-search-select-menu')
})
}

// ---- kafka-builder.test.mjs ----
{
function validDraft(kind) {
  const draft = newBuilderDraft(kind)
  draft.topic = kind === 'create-topic' ? 'events' : '订单 "quoted"\\path'
  draft.groupId = 'billing'; draft.time = '2026-10-16T12:00:00'
  draft.partitions[0].expected = '9007199254740993'
  draft.partitions[0].offset = '9007199254740994'
  draft.message.key.value = 'key'
  draft.principal = 'User:app'; draft.aclHost = '*'; draft.aclOperations = ['read', 'write']
  return draft
}
for (const {kind} of kafkaBuilderOperations) test(`Kafka builder generates valid ${kind} with shared syntax`, () => {
  const generated = generateKafkaCommand(kind, validDraft(kind))
  assert.deepEqual(generated.errors, {})
  assert.equal(parseKafkaCommand(generated.command).kind, kind)
})

test('shared byte codec matches Host Buffer bytes, rejects noncanonical Base64 and counts UTF-8', () => {
  for (const value of ['中文😀', '', {base64:'AP9h'}, {base64:''}]) assert.deepEqual([...kafkaBytes(value, 'test')], [...hostBytes(value, 'test')])
  assert.ok(Buffer.isBuffer(hostBytes('hello', 'test')))
  assert.equal(hostBytes(null, 'test', {nullable:true}), null)
  assert.throws(() => kafkaBytes({base64:'AB=='}, 'test'), /Base64/)
  assert.throws(() => parseKafkaCommand(`PRODUCE ${JSON.stringify({topic:'x',value:'文'.repeat(22000)})}`), /64 KiB/)
})

test('forms preserve empty versus omitted fields and group repeated Header values safely', () => {
  const draft = validDraft('produce')
  draft.message.value.value = '{"a":1};\nhello'
  draft.message.key.value = ''
  let op = parseKafkaCommand(generateKafkaCommand('produce', draft).command)
  assert.equal(op.key, undefined); assert.equal(op.value, '{"a":1};\nhello')
  draft.message.keyEnabled = true; draft.message.headersEnabled = true
  draft.message.headers = [{name:'__proto__',bytes:{encoding:'utf8',value:'a'}},{name:'__proto__',bytes:{encoding:'base64',value:'AP8='}}]
  op = parseKafkaCommand(generateKafkaCommand('produce', draft).command)
  assert.equal(op.key, '')
  assert.deepEqual(op.headers.__proto__, ['a',{base64:'AP8='}])
  draft.message.headersEnabled = false
  assert.equal(parseKafkaCommand(generateKafkaCommand('produce', draft).command).headers, undefined)
})

test('offset forms retain large string offsets, ignore hidden mode fields and distinguish uncommitted', () => {
  const draft = validDraft('set-group-offsets'); draft.targetMode = 'offset'
  let generated = generateKafkaCommand('set-group-offsets', draft)
  let op = parseKafkaCommand(generated.command)
  assert.deepEqual(op.expected, {'0':'9007199254740993'}); assert.deepEqual(op.offsets, {'0':'9007199254740994'})
  assert.equal(op.timestamp, undefined)
  draft.partitions[0].expected = ''; assert.ok(generateKafkaCommand('set-group-offsets', draft).errors['partitions.0.expected'])
  draft.partitions[0].uncommitted = true; op = parseKafkaCommand(generateKafkaCommand('set-group-offsets', draft).command)
  assert.equal(op.expected['0'], null)
  draft.targetMode = 'time'; draft.partitions[0].offset = 'invalid'
  assert.deepEqual(generateKafkaCommand('set-group-offsets', draft).errors, {})
  draft.partitions.push({...draft.partitions[0]}); assert.ok(generateKafkaCommand('set-group-offsets', draft).errors.partitions)
})

test('builder validates malformed bytes, numeric fields, batch size and replay data', () => {
  const draft = validDraft('produce')
  draft.message.value = {encoding:'base64',value:'bad'}
  assert.ok(generateKafkaCommand('produce', draft).errors['message.value'])
  draft.message = messageDraft(); draft.message.replayEnabled = true
  assert.ok(generateKafkaCommand('produce', draft).errors['message.replayOffset'])
  draft.messages = Array.from({length:11}, messageDraft)
  assert.ok(generateKafkaCommand('produce-batch', draft).errors.messages)
  draft.message = messageDraft(); draft.message.value.value = 'x'.repeat(65537)
  assert.match(generateKafkaCommand('produce', draft).errors['message.value'], /64 KiB/)
  draft.partition = ''; assert.ok(generateKafkaCommand('peek', draft).errors.partition)
  draft.offset = 'abc'; draft.from = 'offset'; assert.ok(generateKafkaCommand('peek', draft).errors.offset)
})

test('Kafka command boundaries handle escaped text, CRLF, semicolons and pretty JSON', () => {
  const source = 'TOPICS;\r\nPRODUCE {\n"topic":"x",\n"value":"hello; \\\"[}]\\\"\\nnext"\n}\n\nGROUP "b" TOPICS;'
  const commands = splitKafkaCommands(source)
  assert.equal(commands.length, 3)
  for (const command of commands) assert.equal(source.slice(command.from, command.to), command.text)
  assert.equal(commands[1].operation.value, 'hello; "[}]"\nnext')
  for (const invalid of ['TOPICS\nPRODUCE {', 'TOPICS\nGROUP "b', 'TOPICS\nDESCRIBE', 'TOPICS\nPRODUCE {"topic":"x","value":"a"]']) assert.throws(() => createKafkaBatch(invalid), /行/)
  assert.throws(() => createKafkaBatch('TOPICS\n'.repeat(51)), /最多执行 50/)
  assert.throws(() => createKafkaBatch('x'.repeat(524289)), /512 KiB/)
  assert.throws(() => createKafkaBatch(' ;\n'), /输入/)
})

test('batch awaits every receipt, executes in order and preserves snapshots', async () => {
  const planned = createKafkaBatch('TOPICS\nGROUPS'), calls = []
  let release
  const waiting = new Promise(done => { release = done })
  const result = runKafkaBatch({steps:planned,signal:new AbortController().signal,execute:async text => {calls.push(text); if(text==='TOPICS')await waiting; return {kind:text.toLowerCase(),executionStatus:'succeeded',executionId:text}}})
  assert.deepEqual(calls,['TOPICS']); release()
  const steps = await result
  assert.deepEqual(calls,['TOPICS','GROUPS']); assert.deepEqual(steps.map(step=>step.status),['succeeded','succeeded'])
  assert.deepEqual(planned.map(step=>step.status),['pending','pending'])
})

for (const outcome of ['failed','unknown','cancelled']) test(`batch stops after ${outcome} even when promise resolves`, async () => {
  const calls=[]
  const steps=await runKafkaBatch({steps:createKafkaBatch('TOPICS\nGROUPS'),signal:new AbortController().signal,execute:async text=>{calls.push(text);return {executionStatus:outcome}}})
  assert.deepEqual(calls,['TOPICS']); assert.deepEqual(steps.map(step=>step.status),[outcome,'skipped'])
})

test('batch stops on missing receipts, transport uncertainty and partial batch publication', async () => {
  for (const execute of [async()=>({kind:'topics'}),async()=>{throw Object.assign(new Error('network'),{effect:'unknown',trustedReceipt:false,executionStatus:'failed'})},async()=>({kind:'produce-batch',executionStatus:'unknown',receipts:[{index:0,acknowledged:true}]})]) {
    const steps=await runKafkaBatch({steps:createKafkaBatch('PRODUCE_BATCH {"topic":"x","messages":[{"value":"a"}]}\nTOPICS'),signal:new AbortController().signal,execute})
    assert.equal(steps[0].status,'unknown');assert.equal(steps[1].status,'skipped')
  }
})

test('stop does not discard a trustworthy success and does not dispatch the next command', async () => {
  const controller=new AbortController()
  const steps=await runKafkaBatch({steps:createKafkaBatch('PRODUCE {"topic":"x","value":"a"}\nTOPICS'),signal:controller.signal,execute:async()=>{controller.abort();return {executionStatus:'succeeded',acknowledged:true}}})
  assert.deepEqual(steps.map(step=>step.status),['succeeded','skipped'])
})

test('aborted write without a receipt stays unknown; before-dispatch cancellation stays cancelled', async () => {
  for (const dispatched of [true,false]) {
    const controller=new AbortController()
    const steps=await runKafkaBatch({steps:createKafkaBatch('PRODUCE {"topic":"x","value":"a"}\nTOPICS'),signal:controller.signal,execute:async()=>{controller.abort();throw Object.assign(new Error('aborted'),dispatched?{}:{effect:'none'})}})
    assert.deepEqual(steps.map(step=>step.status),[dispatched?'unknown':'cancelled','skipped'])
  }
})

test('write confirmation lists all targets in order without copying message contents', () => {
  const summary=kafkaWriteSummary(createKafkaBatch('TOPICS\nPRODUCE {"topic":"x","value":"PRIVATE_BODY"}\nCREATE_TOPIC {"topic":"dsh-test-a","partitions":1,"replicationFactor":1,"cleanupPolicy":"delete"}')).join('\n')
  assert.match(summary,/2\. PRODUCE/);assert.match(summary,/3\. CREATE_TOPIC/);assert.doesNotMatch(summary,/PRIVATE_BODY/)
})

test('unknown batch error preserves trusted partial receipts for result tabs', async () => {
  const partial={kind:'produce-batch',receipts:[{index:0,partition:0,baseOffset:'1',acknowledged:true}],status:'unknown',failedIndex:1}
  const steps=await runKafkaBatch({steps:createKafkaBatch('PRODUCE_BATCH {"topic":"x","messages":[{"value":"a"},{"value":"b"}]}\nTOPICS'),signal:new AbortController().signal,execute:async()=>{throw Object.assign(new Error('receipt lost'),{effect:'unknown',executionStatus:'unknown',sourceResult:partial})}})
  assert.equal(steps[0].status,'unknown');assert.deepEqual(steps[0].result.receipts,partial.receipts);assert.equal(steps[1].status,'skipped')
})

test('HTTP bridge retains partial Kafka publication receipts only with a trusted error envelope', async t => {
  const saved=globalThis.fetch;t.after(()=>{globalThis.fetch=saved})
  const partial={kind:'produce-batch',executionStatus:'unknown',receipts:[{index:0,partition:0,baseOffset:'42',acknowledged:true}]}
  const connection={id:'k',generation:'g',dialect:'kafka'}
  const bridge=connectionBridge('owner',{})
  globalThis.fetch=async()=>new Response(JSON.stringify({error:'receipt lost',executionId:'e1',status:'unknown',effect:'unknown',phase:'receipt',sourceResult:partial}),{status:400})
  const steps=await runKafkaBatch({steps:createKafkaBatch('PRODUCE_BATCH {"topic":"x","messages":[{"value":"a"}]}\nTOPICS'),signal:new AbortController().signal,execute:(text,signal)=>bridge.executeText(connection,text,{},signal)})
  assert.equal(steps[0].status,'unknown');assert.equal(steps[0].result.receipts[0].baseOffset,'42');assert.equal(steps[1].status,'skipped')
  globalThis.fetch=async()=>new Response(JSON.stringify({error:'proxy error',sourceResult:partial}),{status:502})
  await assert.rejects(bridge.executeText(connection,'TOPICS',{},new AbortController().signal),error=>{assert.equal(error.sourceResult,undefined);assert.equal(error.effect,'unknown');return true})
})
}

// ---- kafka-dialog-focus.test.mjs ----
{
function withDocument(activeElement, run) {
  const previous = globalThis.document
  globalThis.document = { activeElement }
  try {
    return run()
  } finally {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  }
}

function fakeContainer(nodes) {
  return { querySelectorAll: () => nodes }
}

function fakeEvent(key, shiftKey) {
  const event = { key, shiftKey, prevented: 0, preventDefault() { event.prevented += 1 } }
  return event
}

test('Tab on the last focusable wraps to the first', () => {
  const first = { focused: 0, focus() { this.focused += 1 } }
  const last = { focused: 0, focus() { this.focused += 1 } }
  const event = fakeEvent('Tab', false)
  withDocument(last, () => trapDialogTabKey(event, fakeContainer([first, last])))
  assert.equal(event.prevented, 1)
  assert.equal(first.focused, 1)
  assert.equal(last.focused, 0)
})

test('Shift+Tab on the first focusable wraps to the last', () => {
  const first = { focused: 0, focus() { this.focused += 1 } }
  const last = { focused: 0, focus() { this.focused += 1 } }
  const event = fakeEvent('Tab', true)
  withDocument(first, () => trapDialogTabKey(event, fakeContainer([first, last])))
  assert.equal(event.prevented, 1)
  assert.equal(last.focused, 1)
  assert.equal(first.focused, 0)
})

test('Tab in the middle, non-Tab keys and empty containers are ignored', () => {
  const first = { focused: 0, focus() { this.focused += 1 } }
  const middle = { focused: 0, focus() { this.focused += 1 } }
  const last = { focused: 0, focus() { this.focused += 1 } }
  const nodes = [first, middle, last]
  for (const [event, container] of [[fakeEvent('Tab', false), fakeContainer(nodes)], [fakeEvent('Escape', false), fakeContainer(nodes)], [fakeEvent('Tab', false), fakeContainer([])]]) {
    withDocument(middle, () => trapDialogTabKey(event, container))
    assert.equal(event.prevented, 0)
  }
  assert.deepEqual([first.focused, middle.focused, last.focused], [0, 0, 0])
})
}

// ---- native-input-assist.test.mjs ----
{
const key = (key, selectionStart, selectionEnd = selectionStart, extra = {}) => ({ key, selectionStart, selectionEnd, ...extra })

test('native assist auto-closes brackets and quotes when the cursor is at a valid insertion point', () => {
  assert.deepEqual(assistNativeInputKey('', key('(', 0)), { value: '()', selectionStart: 1, selectionEnd: 1 })
  assert.deepEqual(assistNativeInputKey('SELECT ', key("'", 7)), { value: "SELECT ''", selectionStart: 8, selectionEnd: 8 })
  assert.deepEqual(assistNativeInputKey('a', key('(', 1)), { value: 'a()', selectionStart: 2, selectionEnd: 2 })
  assert.deepEqual(assistNativeInputKey('a ', key('(', 1)), { value: 'a() ', selectionStart: 2, selectionEnd: 2 })
})

test('native assist wraps a selection with matching open and close symbols', () => {
  assert.deepEqual(assistNativeInputKey('name', key("'", 0, 4)), { value: "'name'", selectionStart: 1, selectionEnd: 5 })
  assert.deepEqual(assistNativeInputKey('name', key('(', 0, 4)), { value: '(name)', selectionStart: 1, selectionEnd: 5 })
})

test('native assist skips an existing closing symbol and deletes an empty pair together', () => {
  assert.deepEqual(assistNativeInputKey('()', key(')', 1)), { value: '()', selectionStart: 2, selectionEnd: 2 })
  assert.deepEqual(assistNativeInputKey("''", key("'", 1)), { value: "''", selectionStart: 2, selectionEnd: 2 })
  assert.deepEqual(assistNativeInputKey('()', key('Backspace', 1)), { value: '', selectionStart: 0, selectionEnd: 0 })
  assert.deepEqual(assistNativeInputKey("''", key('Backspace', 1)), { value: '', selectionStart: 0, selectionEnd: 0 })
})

test('native assist leaves modified keys, IME composition and invalid contexts to the browser', () => {
  assert.equal(assistNativeInputKey('', key('(', 0, 0, { ctrlKey: true })), null)
  assert.equal(assistNativeInputKey('', key('(', 0, 0, { isComposing: true })), null)
  assert.equal(assistNativeInputKey('abc', key('(', 2)), null)
  assert.equal(assistNativeInputKey('a()', key('Backspace', 3)), null)
  assert.equal(assistNativeInputKey('abc', key('Enter', 3)), null)
})
}
