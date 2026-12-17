import test from 'node:test'
import assert from 'node:assert/strict'
import { queryStatusChip, queryTablesText, queryContextText, sqlPreviewLines, SQL_PREVIEW_MAX_LINES } from '../src/client/sql/query-list-view.ts'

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