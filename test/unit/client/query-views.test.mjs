import test from 'node:test'
import assert from 'node:assert/strict'
import { applyDockDrag, dockMaxHeight, DOCK_MIN_HEIGHT, GRID_RESERVE } from '../../../src/client/query-detail-layout.ts'
import { SQL_EDITOR_MIN, stealEditorPixels } from '../../../src/client/sql-pane-layout.ts'
import { queryStatusChip, queryTablesText, queryContextText, sqlPreviewLines, SQL_PREVIEW_MAX_LINES } from '../../../src/client/sql/query-list-view.ts'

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
