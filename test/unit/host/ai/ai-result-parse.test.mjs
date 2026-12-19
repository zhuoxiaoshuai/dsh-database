import test from 'node:test'
import assert from 'node:assert/strict'
import { cardDataOf, cellOf, CARD_ROW_LIMIT, contentTextOf, receiptOf } from '../../../../src/client/ai-result-parse.ts'

const block = (value, extra = {}) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], ...extra })

test('cardDataOf rebuilds a Result from the model-visible receipt', () => {
  const data = cardDataOf({
    phase: 'result',
    args: { sql: 'select id, name from users\n  where 1=1' },
    meta: { ok: true, rowCount: 2, elapsedMs: 480 },
    ...block({ ok: true, columns: ['id', 'name'], rows: [['1', 'a'], ['2', 'b']], rowCount: 2, elapsedMs: 480 }),
  })
  assert.deepEqual(data.result.columns, ['id', 'name'])
  assert.deepEqual(data.result.rows, [['1', 'a'], ['2', 'b']])
  assert.equal(data.result.truncated, false)
  assert.equal(data.summary.rowCount, 2)
  assert.equal(data.summary.elapsedMs, 480)
  assert.equal(data.summary.shown, 2)
  // SQL 摘要只取首行，卡片头部不撑开。
  assert.equal(data.summary.sql, 'select id, name from users')
})

test('cardDataOf marks a redacted result and drops the rows', () => {
  const data = cardDataOf({ phase: 'result', meta: { ok: true, rowCount: 5, columns: ['id'] }, ...block({ ok: true, columns: ['id'], rowCount: 5 }) })
  assert.equal(data.summary.redacted, true)
  assert.equal(data.result.rows.length, 0)
  assert.match(data.result.message, /脱敏/)
})

test('cardDataOf caps rendered rows and reports truncation', () => {
  const rows = Array.from({ length: CARD_ROW_LIMIT + 50 }, (_, index) => [String(index)])
  const data = cardDataOf({ phase: 'result', meta: { ok: true, rowCount: rows.length, truncated: true }, ...block({ ok: true, columns: ['n'], rows, rowCount: rows.length, truncated: true }) })
  assert.equal(data.result.rows.length, CARD_ROW_LIMIT)
  assert.equal(data.summary.shown, CARD_ROW_LIMIT)
  assert.equal(data.summary.truncated, true)
})

test('cardDataOf returns a summary-only card when there is no result set', () => {
  const data = cardDataOf({ phase: 'result', meta: { ok: true, affectedRows: 3, elapsedMs: 40 }, ...block({ ok: true, affectedRows: 3, elapsedMs: 40 }) })
  assert.equal(data.result, undefined)
  assert.equal(data.summary.rowCount, 0)
  assert.equal(data.summary.elapsedMs, 40)
})

test('cardDataOf takes the first result set from a multi-statement receipt', () => {
  const data = cardDataOf({
    phase: 'result',
    meta: { ok: true, rowCount: 1 },
    ...block({ ok: true, statements: ['select 1', 'select 2'], steps: [{ index: 0, sql: 'select 1', status: 'succeeded', columns: ['a'], rows: [['1']] }] }),
  })
  assert.deepEqual(data.result.columns, ['a'])
  assert.equal(data.summary.statements, 2)
})

test('cardDataOf declines when the node carries no receipt and no meta', () => {
  assert.equal(cardDataOf({ phase: 'preparing' }), undefined)
  assert.equal(cardDataOf(null), undefined)
  assert.equal(cardDataOf({ content: [{ type: 'text', text: 'plain text, not json' }] }), undefined)
})

test('cellOf normalizes every value the grid may receive', () => {
  assert.equal(cellOf(null), null)
  assert.equal(cellOf(undefined), null)
  assert.equal(cellOf('a'), 'a')
  assert.equal(cellOf(42), '42')
  assert.equal(cellOf(false), 'false')
  // 非 SIT 的脱敏单元格是对象：直接交给 DataGrid 会在 value.replace 处崩。
  assert.equal(cellOf({ masked: true, type: 'string', length: 12 }), '⟨已脱敏 string 12 字符⟩')
  assert.equal(cellOf({ masked: true }), '⟨已脱敏⟩')
  assert.equal(cellOf({ a: 1 }), '{"a":1}')
})

test('contentTextOf and receiptOf tolerate the shapes a replay may carry', () => {
  assert.equal(contentTextOf({ result: { content: [{ type: 'text', text: 'nested' }] } }), 'nested')
  assert.equal(contentTextOf({ text: 'plain' }), 'plain')
  assert.equal(receiptOf({ content: [{ type: 'text', text: '{"ok":true}' }] }).ok, true)
  assert.equal(receiptOf({ content: [{ type: 'text', text: 'not json' }] }), undefined)
})
