import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatFetchedValue,
  isBinaryPlaceholder as isHostBinaryPlaceholder,
} from '../src/host/cell-value.mjs'
import { formatGridCell, formatGridCellDetail, formatPreview, isBinaryPlaceholder, isLongCell, looksLikeJson } from '../src/shared/cell-value.ts'

test('host and typed shared entry points use one cell-value runtime', () => {
  assert.equal(isBinaryPlaceholder, isHostBinaryPlaceholder)
})

test('formatGridCellDetail marks truncation exactly at the 80-character boundary', () => {
  const cases = [
    { name: '80 chars', value: 'a'.repeat(80), text: 80, truncated: false },
    { name: '81 chars', value: 'a'.repeat(81), text: 81, truncated: true },
    { name: '82 chars', value: 'a'.repeat(82), text: 81, truncated: true },
    { name: '2000 chars', value: 'a'.repeat(2000), text: 81, truncated: true },
    { name: '2001 chars', value: 'a'.repeat(2001), text: 81, truncated: true },
    { name: '5000 chars', value: 'a'.repeat(5000), text: 81, truncated: true },
    { name: 'NULL', value: null, text: 4, truncated: false, exact: 'NULL' },
    { name: 'empty string', value: '', text: 2, truncated: false, exact: '""' },
    { name: 'whitespace only', value: '   ', text: 0, truncated: false, exact: '' },
  ]
  for (const item of cases) {
    const actual = formatGridCellDetail(item.value)
    assert.equal(actual.text.length, item.text, item.name)
    assert.equal(actual.truncated, item.truncated, item.name)
    if (item.exact !== undefined) assert.equal(actual.text, item.exact, item.name)
    assert.equal(actual.text.includes('\n'), false, item.name)
  }
})

test('fetched values preserve NULL, empty strings and readable bytes with legacy placeholder compatibility', () => {
  assert.equal(formatFetchedValue(null, 'mysql'), null)
  assert.equal(formatFetchedValue('', 'mysql'), '')
  assert.equal(formatFetchedValue(Buffer.from('abcd'), 'mysql'), 'abcd')
  assert.equal(formatFetchedValue(new Uint8Array(128), 'mysql'), '0x' + '00'.repeat(128))
  assert.equal(formatFetchedValue('plain', 'mysql'), 'plain')
  assert.equal(isBinaryPlaceholder('[BLOB 128 bytes]'), true)
  assert.equal(isBinaryPlaceholder(''), false)
  assert.equal(isBinaryPlaceholder(null), false)
  assert.equal(formatPreview(null), 'NULL')
  assert.equal(formatPreview(''), '""')
  assert.equal(formatPreview('[BLOB 128 bytes]'), '[BLOB 128 bytes]')
})

test('grid cells stay single-line compact summaries', () => {
  const json = '{"userId":10001,"orderId":"A20260918001","status":"SUCCESS","request":{"xxx":"very long payload"}}'
  assert.equal(looksLikeJson(json), true)
  assert.equal(isLongCell(json), true)
  const grid = formatGridCell(json)
  assert.equal(grid.includes('\n'), false)
  assert.ok(grid.endsWith('…'))
  assert.match(grid, /userId/)
  assert.equal(formatGridCell(null), 'NULL')
  assert.equal(formatGridCell(''), '""')
  assert.equal(formatGridCell('[BLOB 24 bytes]'), '[BLOB 24 bytes]')
  assert.equal(isLongCell('short'), false)
  assert.equal(isLongCell('line1\nline2'), true)
})
