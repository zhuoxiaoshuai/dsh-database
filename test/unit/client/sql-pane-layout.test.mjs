import test from 'node:test'
import assert from 'node:assert/strict'
import { clampSplitRatio, ratioAfterDrag, splitGridRows } from '../../../src/client/sql-pane-layout.ts'

test('SQL split ratio reserves visible space for both panes', () => {
  assert.equal(clampSplitRatio(0.95, 400), 0.26)
  assert.equal(clampSplitRatio(0.05, 400), 66 / 400)
  assert.equal(clampSplitRatio(0.6, 120), 66 / 362)
})

test('SQL split drag uses only the split tracks, not toolbar height', () => {
  // 分隔条 4px 线 + 1px 边框 = 5（SQL_PANE_GUTTER），可分配高度 = 514 - 5 = 509。
  assert.equal(ratioAfterDrag(0.5, 250, 514), 1 - 296 / 509)
  assert.equal(ratioAfterDrag(0.5, -250, 514), 66 / 509)
})

test('SQL split rows cover expanded and collapsed states', () => {
  assert.equal(splitGridRows(true, true, 0.6, 514), '213px 5px minmax(0,1fr)')
  // 结果收起后是 24px 整条恢复条（SQL_RESULT_RESTORE），不是 14px 拖拽缝。
  assert.equal(splitGridRows(true, false, 0.6, 514), 'minmax(0,1fr) 24px')
  assert.equal(splitGridRows(false, true, 0.6, 514), '5px minmax(0,1fr)')
  assert.equal(splitGridRows(true, true, 0.6, 0), '0.6fr 5px 0.4fr')
})
