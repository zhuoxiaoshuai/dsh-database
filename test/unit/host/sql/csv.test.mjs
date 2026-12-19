import test from 'node:test'
import assert from 'node:assert/strict'
import { CSV_MAX_BYTES, CSV_MAX_ROWS, detectDelimiter, parseCsv } from '../../../../src/shared/csv.ts'

test('parses CRLF rows, quoted commas, escaped quotes and embedded newlines', () => {
  const text = 'id,name,note\r\n1,"Ada, A.","said ""hi"""\r\n2,Bob,"line 1\nline 2"\r\n'
  const table = parseCsv(text)
  assert.equal(table.delimiter, ',')
  assert.deepEqual(table.header, ['id', 'name', 'note'])
  assert.deepEqual(table.rows, [
    ['1', 'Ada, A.', 'said "hi"'],
    ['2', 'Bob', 'line 1\nline 2'],
  ])
})

test('strips a UTF-8 BOM and ignores the trailing empty line', () => {
  const table = parseCsv('\uFEFFa,b\n1,2\n')
  assert.deepEqual(table.header, ['a', 'b'])
  assert.deepEqual(table.rows, [['1', '2']])
})

test('detects tab and semicolon delimiters from the header line', () => {
  assert.equal(detectDelimiter('a\tb\tc\n1\t2\t3'), '\t')
  assert.equal(detectDelimiter('a;b;c\n1;2;3'), ';')
  assert.equal(detectDelimiter('a,b,c\n1,2,3'), ',')
  assert.deepEqual(parseCsv('a;b\n1;2').rows, [['1', '2']])
})

test('keeps empty cells and uneven rows instead of padding them', () => {
  const table = parseCsv('a,b,c\n1,,3\n4,5\n')
  assert.deepEqual(table.rows, [['1', '', '3'], ['4', '5']])
})

test('rejects NUL bytes, an unclosed quote and an empty file with a clear error', () => {
  assert.throws(() => parseCsv('a,b\n1,\0'), /NUL|空字节/)
  assert.throws(() => parseCsv('a,b\n1,"unclosed'), /引号|未闭合/)
  const empty = parseCsv('')
  assert.deepEqual(empty.header, [])
  assert.deepEqual(empty.rows, [])
})

test('enforces the row and byte ceilings', () => {
  const rows = Array.from({ length: CSV_MAX_ROWS + 1 }, (_, index) => `${index},x`).join('\n')
  assert.throws(() => parseCsv(`id,name\n${rows}`), /5000|上限/)
  assert.throws(() => parseCsv('a\n' + 'x'.repeat(CSV_MAX_BYTES + 1)), /5 MiB|上限/)
})
