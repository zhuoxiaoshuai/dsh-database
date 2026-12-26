import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, findNodes, loadTsxModule } from '../../support/tsx-harness.mjs'
import { OBJECT_LIST_TAB_ID, ensureHomeTab, listStateFromFocus, patchHomeList, readHomeList } from '../../../src/client/workspace/source/object-list.ts'
import { shouldDismissBackdrop } from '../../../src/client/workspace/parts/overlay/dialog.ts'
import { defaultThemeCss } from '../../../src/client/workspace/parts/theme/theme-tokens.ts'
import { applyDockDrag, dockMaxHeight, DOCK_MIN_HEIGHT, GRID_RESERVE } from '../../../src/client/query-detail-layout.ts'
import { SQL_EDITOR_MIN, stealEditorPixels } from '../../../src/client/sql-pane-layout.ts'
import { queryStatusChip, queryTablesText, queryContextText, sqlPreviewLines, SQL_PREVIEW_MAX_LINES } from '../../../src/client/sql/query-list-view.ts'
import { redisResourceIdentity } from '../../../src/client/redis/resource-identity.ts'
import { parseRedisCommandResult, parseRedisStructured } from '../../../src/client/redis/result-model.ts'

// ---- table-structure-inline.test.mjs ----
{
async function loadInline() {
  const runtime = createHookRuntime()
  const module = await loadTsxModule(new URL('../../../src/client/table-structure-inline.tsx', import.meta.url), runtime)
  return { runtime, ...module }
}

const textOf = node => {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!node || typeof node !== 'object') return ''
  const children = node.props?.children
  return Array.isArray(children) ? children.map(textOf).join('') : textOf(children)
}
const byLabel = (tree, label) => findNodes(tree, node => node.type === 'button' && node.props?.['aria-label'] === label)[0]

test('definition side view renders read-only ddl with copy/download/refresh actions', async () => {
  const { runtime, StructureDdlView } = await loadInline()
  const calls = { copy: 0, download: 0, refresh: 0 }
  const tree = runtime.render(StructureDdlView, {
    ddl: 'CREATE TABLE `text` (`id` bigint);',
    reason: '',
    busy: false,
    error: '',
    dialectLabel: 'MySQL',
    onCopy: () => { calls.copy += 1 },
    onDownload: () => { calls.download += 1 },
    onRefresh: () => { calls.refresh += 1 },
  })
  assert.equal(findNodes(tree, node => node.type === 'pre')[0].props.children, 'CREATE TABLE `text` (`id` bigint);')
  assert.match(textOf(tree), /MySQL/)
  const copy = byLabel(tree, '复制建表语句')
  const download = byLabel(tree, '下载建表语句')
  const refresh = byLabel(tree, '刷新建表语句')
  assert.equal(copy.props.disabled, false)
  assert.equal(download.props.disabled, false)
  copy.props.onClick(); download.props.onClick(); refresh.props.onClick()
  assert.deepEqual(calls, { copy: 1, download: 1, refresh: 1 })
})

test('definition side view shows loading, reason and error states without empty ddl', async () => {
  const { runtime, StructureDdlView } = await loadInline()
  const base = { ddl: '', reason: '', error: '', busy: false, dialectLabel: 'MySQL', onCopy() {}, onDownload() {}, onRefresh() {} }
  const loading = runtime.render(StructureDdlView, { ...base, busy: true })
  assert.match(textOf(loading), /正在读取建表语句/)
  const unavailable = runtime.render(StructureDdlView, { ...base, reason: '当前账号无权查看定义' })
  assert.match(textOf(unavailable), /当前账号无权查看定义/)
  assert.equal(byLabel(unavailable, '复制建表语句').props.disabled, true)
  assert.equal(byLabel(unavailable, '下载建表语句').props.disabled, true)
  const error = runtime.render(StructureDdlView, { ...base, error: '读取失败' })
  assert.equal(findNodes(error, node => node.props?.message === '读取失败').length, 1)
})
}

// ---- object-list.test.mjs ----
{
test('object list tab is a single workbench-wide tab', () => {
  assert.equal(OBJECT_LIST_TAB_ID, 'object-list')
  const tabs = ensureHomeTab([{ id: 'sql:1' }])
  assert.deepEqual(tabs.map(tab => tab.id), ['sql:1', OBJECT_LIST_TAB_ID])
  assert.equal(tabs[1].kind, 'objects')
})

test('ensureHomeTab returns the same array when the object tab already exists', () => {
  const tabs = [{ id: OBJECT_LIST_TAB_ID, kind: 'objects' }]
  assert.equal(ensureHomeTab(tabs), tabs)
})

test('patchHomeList writes state.lists per connection without appending a duplicate tab', () => {
  const tabs = [
    { id: OBJECT_LIST_TAB_ID, kind: 'objects' },
    { id: 'object:A:app:table:t1', kind: 'object' },
  ]
  const next = patchHomeList(tabs, 'A', { category: 'views', schema: 'app', name: 'v1' })
  assert.deepEqual(next.map(tab => tab.id), [OBJECT_LIST_TAB_ID, 'object:A:app:table:t1'])
  assert.equal(next.filter(tab => tab.id === OBJECT_LIST_TAB_ID).length, 1, '对象页签全工作台只能有一个')
  assert.deepEqual(readHomeList(next, 'A'), { category: 'views', schema: 'app', name: 'v1' })
})

test('patchHomeList keeps each connection list isolated and preserves the other one', () => {
  const first = patchHomeList([], 'A', { category: 'tables', schema: 'app' })
  const second = patchHomeList(first, 'B', { category: 'queries', schema: 'report' })
  assert.equal(second.filter(tab => tab.id === OBJECT_LIST_TAB_ID).length, 1, '写第二个连接不得再建对象页签')
  assert.deepEqual(readHomeList(second, 'A'), { category: 'tables', schema: 'app' })
  assert.deepEqual(readHomeList(second, 'B'), { category: 'queries', schema: 'report' })
})

test('readHomeList returns undefined when the object tab or its connection list is absent', () => {
  assert.equal(readHomeList([], 'A'), undefined)
  assert.equal(readHomeList([{ id: OBJECT_LIST_TAB_ID, kind: 'objects' }], 'A'), undefined)
})

test('listStateFromFocus maps schema and folder clicks to list categories without opening detail', () => {
  assert.deepEqual(listStateFromFocus({ kind: 'schema', schema: 's1' }), { category: 'tables', schema: 's1' })
  assert.deepEqual(listStateFromFocus({ kind: 'folder', schema: 's1', folder: 'view' }), { category: 'views', schema: 's1' })
  assert.deepEqual(listStateFromFocus({ kind: 'table', schema: 's1', table: 't1', objectKind: 'view' }), { category: 'views', schema: 's1', name: 't1' })
  assert.deepEqual(listStateFromFocus({ kind: 'column', schema: 's1', table: 't1', objectKind: 'table' }), { category: 'tables', schema: 's1', name: 't1' })
})
}

// ---- overlay.test.mjs ----
{
test('backdrop click closes only when the press started on the dimmed area', () => {
  const overlay = { id: 'overlay' }
  const input = { id: 'input' }
  assert.equal(shouldDismissBackdrop(true, overlay, overlay), true)
  assert.equal(shouldDismissBackdrop(false, overlay, overlay), false)
  assert.equal(shouldDismissBackdrop(true, input, overlay), false)
  assert.equal(shouldDismissBackdrop(false, input, overlay), false)
})

test('isolated previews retain shared light and legacy host-dark defaults', () => {
  const defaults = defaultThemeCss()
  assert.match(defaults, /body\[data-ds-dark-theme\] \.db-workbench/)
  assert.match(defaults, /body\[data-ds-dark-theme\] \.db-search-select-menu/)
  assert.match(defaults, /body\[data-ds-dark-theme\] \.cm-tooltip\.cm-tooltip-autocomplete/)
})
}

// ---- query-views.test.mjs ----
{
test('opening the dock fills the grid except header plus three rows', () => {
  assert.equal(GRID_RESERVE, 112)
  assert.equal(dockMaxHeight(400), 288)
  assert.equal(dockMaxHeight(80), 0)
})

test('dragging the dock up first eats leftover grid then asks to steal the editor', () => {
  const inside = applyDockDrag({ startHeight: 120, startGridHeight: 400, deltaY: 50 })
  assert.equal(inside.height, 170)
  assert.equal(inside.stealPx, 0)
  assert.equal(inside.pinToMax, false)

  const toMax = applyDockDrag({ startHeight: 200, startGridHeight: 400, deltaY: 200 })
  assert.equal(toMax.height, 288)
  assert.equal(toMax.stealPx, 112)
  assert.equal(toMax.pinToMax, true)

  const afterSteal = applyDockDrag({ startHeight: 200, startGridHeight: 400, currentGridHeight: 484, deltaY: 200 })
  assert.equal(afterSteal.height, 372)
  assert.equal(afterSteal.stealPx, 112)
})

test('dragging the dock down only shrinks the dock', () => {
  const down = applyDockDrag({ startHeight: 316, startGridHeight: 400, deltaY: -80 })
  assert.equal(down.height, 236)
  assert.equal(down.stealPx, 0)
  assert.equal(down.pinToMax, false)
  const floor = applyDockDrag({ startHeight: 130, startGridHeight: 400, deltaY: -40 })
  assert.equal(floor.height, DOCK_MIN_HEIGHT)
  assert.equal(floor.stealPx, 0)
})

test('stealing editor pixels stops at three editor lines', () => {
  assert.equal(SQL_EDITOR_MIN, 66)
  // 分隔条 4px 线 + 1px 边框 = 5（SQL_PANE_GUTTER），可分配高度 = 514 - 5 = 509。
  const { stolen, ratio } = stealEditorPixels(0.6, 514, 400)
  assert.equal(ratio, 66 / 509)
  assert.ok(Math.abs(stolen - (213 - 66)) < 0.0001)
  assert.equal(stealEditorPixels(ratio, 514, 80).stolen, 0)
})

test('query status chip hides normal rows and exposes non-normal states', () => {
  assert.deepEqual(queryStatusChip({ schema: 'demo' }), { label: '普通', tone: 'normal' })
  assert.deepEqual(queryStatusChip({ schema: 'demo', mergedFrom: ['a', 'b'] }), { label: '合并结果', tone: 'merged' })
  assert.deepEqual(queryStatusChip({ schema: 'demo', lineageAmbiguous: true }), { label: '血缘不明确', tone: 'warn' })
  assert.deepEqual(queryStatusChip({ mergedFrom: ['a'] }), { label: '未归属', tone: 'warn' })
})

test('query tables text joins table names for the meta line', () => {
  assert.equal(queryTablesText(undefined), '')
  assert.equal(queryTablesText([]), '')
  assert.equal(queryTablesText(['orders', 'users']), 'orders、users')
})

test('query context keeps the saved schema when present and falls back to the current schema', () => {
  assert.equal(queryContextText({ schema: 'report' }, 'app', 'MySQL'), 'report · MySQL')
  assert.equal(queryContextText({ schema: '' }, 'app', 'MySQL'), 'app · MySQL')
  assert.equal(queryContextText({}, 'app', 'MySQL'), 'app · MySQL')
})

test('sql preview normalizes newlines and clips to the max line count', () => {
  assert.deepEqual(sqlPreviewLines('SELECT 1\r\nFROM demo\rLIMIT 1'), ['SELECT 1', 'FROM demo', 'LIMIT 1'])
  assert.deepEqual(sqlPreviewLines(''), [''])
  const many = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join('\n')
  const lines = sqlPreviewLines(many)
  assert.equal(lines.length, SQL_PREVIEW_MAX_LINES)
  assert.equal(lines.at(-1), 'line 8')
})
}

// ---- redis-resource-identity.test.mjs ----
{
test('redis resource identity treats missing and empty generation as equal', () => {
  assert.equal(redisResourceIdentity({ id: 'c1' }, '0'), redisResourceIdentity({ id: 'c1', generation: '' }, '0'))
})

test('redis resource identity changes when connection, generation or database changes', () => {
  const base = redisResourceIdentity({ id: 'c1', generation: 'g1' }, '0')
  assert.notEqual(base, redisResourceIdentity({ id: 'c2', generation: 'g1' }, '0'))
  assert.notEqual(base, redisResourceIdentity({ id: 'c1', generation: 'g2' }, '0'))
  assert.notEqual(base, redisResourceIdentity({ id: 'c1', generation: 'g1' }, '1'))
})

test('redis resource identity keeps tuple boundaries distinct', () => {
  assert.notEqual(
    redisResourceIdentity({ id: 'a', generation: 'b' }, 'c'),
    redisResourceIdentity({ id: 'a', generation: 'c' }, 'b'),
  )
})
}

// ---- redis-result.test.mjs ----
{
test('INFO result is parsed into sections and field-value entries', () => {
  const value = { type: 'string', value: '# Server\r\nredis_version:7.4.0\r\n# Memory\r\nused_memory:1024\r\n' }
  assert.deepEqual(parseRedisStructured('INFO ALL', value), {
    kind: 'info',
    sections: [
      { title: 'Server', entries: [{ key: 'redis_version', value: '7.4.0' }] },
      { title: 'Memory', entries: [{ key: 'used_memory', value: '1024' }] },
    ],
  })
  assert.equal(parseRedisStructured('info', value).kind, 'info')
  assert.equal(parseRedisStructured('INFO ALL', { type: 'string', value: 'no sections here' }), undefined)
})

test('SLOWLOG GET result is parsed into rows for both old and new entry shapes', () => {
  const args = { type: 'array', value: [{ type: 'string', value: 'GET' }, { type: 'string', value: 'key' }] }
  const value = { type: 'array', value: [
    { type: 'array', value: [{ type: 'integer', value: '1' }, { type: 'integer', value: '1700000000' }, { type: 'integer', value: '42' }, args] },
    { type: 'array', value: [{ type: 'integer', value: '2' }, { type: 'integer', value: '1700000001' }, { type: 'integer', value: '7' }, { type: 'array', value: [{ type: 'string', value: 'PING' }] }, { type: 'string', value: '127.0.0.1:1' }] },
  ] }
  const structured = parseRedisStructured('SLOWLOG GET 10', value)
  assert.equal(structured.kind, 'table')
  assert.deepEqual(structured.columns.map(column => column.key), ['id', 'time', 'duration', 'command', 'client'])
  assert.equal(structured.rows[0].command, 'GET key')
  assert.equal(structured.rows[0].duration, '42 μs')
  assert.equal(structured.rows[1].client, '127.0.0.1:1')
  assert.equal(parseRedisStructured('SLOWLOG RESET', value), undefined)
})

test('CLIENT LIST result is parsed as key-value table and falls back on malformed lines', () => {
  const value = { type: 'string', value: 'id=1 addr=127.0.0.1:6379 name= age=12 cmd=client|list\nid=2 addr=127.0.0.1:6380 age=3\n' }
  const structured = parseRedisStructured('CLIENT LIST', value)
  assert.equal(structured.kind, 'table')
  assert.deepEqual(structured.rows.map(row => row.id), ['1', '2'])
  assert.equal(structured.rows[0].cmd, 'client|list')
  assert.equal(structured.rows[1].name, undefined)
  assert.equal(parseRedisStructured('CLIENT LIST', { type: 'string', value: 'not a client line' }), undefined)
})

test('CLUSTER NODES and CLUSTER SLOTS produce tables with malformed fallback', () => {
  const nodes = { type: 'string', value: 'abc 127.0.0.1:7000@17000 myself,master - 0 0 1 connected 0-5460\n' }
  const nodeTable = parseRedisStructured('CLUSTER NODES', nodes)
  assert.equal(nodeTable.kind, 'table')
  assert.equal(nodeTable.rows[0].address, '127.0.0.1:7000@17000')
  assert.equal(nodeTable.rows[0].slots, '0-5460')
  assert.equal(parseRedisStructured('CLUSTER NODES', { type: 'string', value: 'short line' }), undefined)

  const slots = { type: 'array', value: [{
    type: 'array',
    value: [
      { type: 'integer', value: '0' },
      { type: 'integer', value: '5460' },
      { type: 'array', value: [{ type: 'string', value: '127.0.0.1' }, { type: 'integer', value: '7000' }, { type: 'string', value: 'abc' }] },
      { type: 'array', value: [{ type: 'string', value: '127.0.0.1' }, { type: 'integer', value: '7001' }, { type: 'string', value: 'def' }] },
    ],
  }] }
  const slotTable = parseRedisStructured('CLUSTER SLOTS', slots)
  assert.equal(slotTable.kind, 'table')
  assert.equal(slotTable.rows[0].master, '127.0.0.1:7000')
  assert.equal(slotTable.rows[0].replicas, '127.0.0.1:7001')
})

test('structured parsing is disabled for truncated, failed, unknown or cancelled results', () => {
  const info = { type: 'string', value: '# Server\r\nredis_version:7.4.0\r\n' }
  assert.ok(parseRedisCommandResult({ result: info }, 'INFO'))
  assert.equal(parseRedisCommandResult({ result: info, truncated: true }, 'INFO'), undefined)
  assert.equal(parseRedisCommandResult({ result: info, executionStatus: 'failed' }, 'INFO'), undefined)
  assert.equal(parseRedisCommandResult({ result: info, executionStatus: 'unknown' }, 'INFO'), undefined)
  assert.equal(parseRedisCommandResult({ result: info, executionStatus: 'cancelled' }, 'INFO'), undefined)
  assert.equal(parseRedisCommandResult({ result: info }, undefined), undefined)
})
}
