import test from 'node:test'
import assert from 'node:assert/strict'
import { buildGridCellIndex, gridCellLockReason, gridCellWritable } from '../../../src/client/grid-cell-access.ts'
import { formatType } from '../../../src/client/column-info.ts'
import {
  verticalActiveRow,
  verticalCellText,
  verticalDraftCellValue,
  verticalExistingCellValue,
  verticalRowEntries,
} from '../../../src/client/vertical-record-model.ts'

const columns = ['id', 'name', 'note']
const result = {
  columns,
  rows: [['1', 'alpha', 'keep'], ['2', 'beta', 'lock']],
  elapsedMs: 1,
  truncated: false,
  columnMeta: [
    { name: 'id', type: 'int', kind: 'number', capabilities: { writable: false } },
    { name: 'name', type: 'varchar', precision: 32, kind: 'string', capabilities: { writable: true } },
    { name: 'note', type: 'text', kind: 'string', capabilities: { writable: true }, },
  ],
}

test('verticalRowEntries 草稿行在前并保留待删除标记与显示顺序', () => {
  const entries = verticalRowEntries(2, 3, new Set([1]))
  assert.deepEqual(entries, [
    { row: -1, draft: true, deleted: false, position: 0 },
    { row: -2, draft: true, deleted: false, position: 1 },
    { row: 0, draft: false, deleted: false, position: 2 },
    { row: 1, draft: false, deleted: true, position: 3 },
    { row: 2, draft: false, deleted: false, position: 4 },
  ])
})

test('verticalActiveRow 有效选中行保留，否则回落到草稿行或首条结果', () => {
  assert.equal(verticalActiveRow(1, 1, 2), 1)
  assert.equal(verticalActiveRow(-1, 1, 2), -1)
  assert.equal(verticalActiveRow(undefined, 1, 2), -1)
  assert.equal(verticalActiveRow(99, 0, 2), 0)
  assert.equal(verticalActiveRow(undefined, 0, 0), undefined)
})

test('verticalExistingCellValue 叠加改值并标出未保存修改', () => {
  const index = buildGridCellIndex(result, ['id'], new Set())
  const snapshot = verticalExistingCellValue(result, index, { '["1"]': { name: 'changed' } }, 0, 1)
  const original = verticalExistingCellValue(result, index, { '["1"]': { name: 'changed' } }, 0, 2)
  assert.deepEqual(snapshot, { raw: 'alpha', value: 'changed', assigned: true, dirty: true })
  assert.deepEqual(original, { raw: 'keep', value: 'keep', assigned: true, dirty: false })
})

test('verticalDraftCellValue 区分未填写默认值与显式 NULL/空串', () => {
  const draft = { id: 'd1', values: { name: null, note: '' } }
  assert.deepEqual(verticalDraftCellValue(draft, 'id'), { raw: null, value: null, assigned: false, dirty: false })
  assert.deepEqual(verticalDraftCellValue(draft, 'name'), { raw: null, value: null, assigned: true, dirty: true })
  assert.deepEqual(verticalDraftCellValue(draft, 'note'), { raw: '', value: '', assigned: true, dirty: true })
})

test('verticalCellText 为默认值、NULL、空串和长文本产出可区分的展示', () => {
  assert.deepEqual(verticalCellText({ value: null, assigned: false }), { text: '默认值', tone: 'unassigned' })
  assert.deepEqual(verticalCellText({ value: null, assigned: true }), { text: 'NULL', tone: 'null' })
  assert.deepEqual(verticalCellText({ value: '', assigned: true }), { text: '""', tone: 'empty' })
  const long = 'x'.repeat(700)
  const shown = verticalCellText({ value: long, assigned: true })
  assert.equal(shown.tone, 'value')
  assert.equal(shown.text.length, 601)
  assert.ok(shown.text.endsWith('…'))
})

test('gridCellLockReason 覆盖删除行、锁定列、未完整读取、复杂类型、自增列、能力范围与二进制', () => {
  const complexResult = {
    ...result,
    cellStates: [{ row: 0, column: 1, status: 'partial' }],
    columnMeta: [
      { name: 'id', capabilities: { writable: true } },
      { name: 'name', kind: 'object', capabilities: { writable: true } },
      { name: 'note', kind: 'string', capabilities: { writable: false } },
    ],
  }
  const complexIndex = buildGridCellIndex(complexResult, ['id'], new Set(['id']))
  const base = { result: complexResult, index: complexIndex, deleted: new Set([1]), editable: new Set(['name']), row: 1, col: 1, value: 'x' }
  assert.equal(gridCellLockReason({ ...base, row: 1, deleted: new Set([1]) }), '该行已标记删除，保存前可在对比弹窗还原。')
  assert.equal(gridCellLockReason({ ...base, row: 0, deleted: new Set() }), '该单元格内容尚未完整读取，暂不可编辑。')
  assert.equal(gridCellLockReason({ ...base, row: 1, deleted: new Set() }), '复杂类型字段请在字段详情中查看。')
  assert.equal(gridCellLockReason({ ...base, row: 1, col: 0, deleted: new Set(), editable: new Set(['id']) }), '自增列或生成列不可修改。')
  const clean = { ...result, cellStates: undefined }
  const cleanIndex = buildGridCellIndex(clean, ['id'], new Set())
  assert.equal(gridCellLockReason({ result: clean, index: cleanIndex, row: 1, col: 2, value: 'x', editable: new Set(['name']) }), '该字段不在当前维护能力范围内。')
  assert.equal(gridCellLockReason({ ...base, row: 1, col: 2, deleted: new Set(), editable: new Set(['name', 'note']) }), '该字段不可编辑。')
  const binaryResult = { ...result, binaryColumns: [2] }
  const binaryIndex = buildGridCellIndex(binaryResult, ['id'], new Set())
  assert.equal(gridCellLockReason({ result: binaryResult, index: binaryIndex, row: 0, col: 2, value: '[BLOB 4 bytes]' }), '二进制字段只支持查看。')
})

test('gridCellWritable 遵守行级只读与草稿新增门禁，并允许草稿可写字段', () => {
  const clean = { ...result, cellStates: undefined }
  const index = buildGridCellIndex(clean, ['id'], new Set())
  const input = { result: clean, index, editable: new Set(['name']), insertable: new Set(['name']), row: 0, col: 1, value: 'alpha' }
  assert.equal(gridCellWritable(input), true)
  assert.equal(gridCellWritable({ ...input, readOnly: true }), false)
  assert.equal(gridCellWritable({ ...input, row: -1 }), true)
  assert.equal(gridCellWritable({ ...input, row: -1, allowInsert: false }), false)
  assert.equal(gridCellWritable({ ...input, row: 0, deleted: new Set([0]) }), false)
})

test('formatType 复用列头类型标签格式，缺省回落到 columnMeta', () => {
  assert.equal(formatType({ type: 'varchar(32)' }), 'varchar(32)')
  assert.equal(formatType(undefined, { name: 'amount', type: 'decimal', precision: 12, scale: 2 }), 'decimal(12,2)')
  assert.equal(formatType(undefined, { name: 'payload', kind: 'object' }), 'object')
})