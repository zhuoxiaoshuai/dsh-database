import test from 'node:test'
import assert from 'node:assert/strict'
import { CSV_IMPORT_BATCH_SIZE, autoMapColumns, batchSizeFor, buildCsvImportRows, chunkRows } from '../../../src/client/csv-import.ts'

const columns = [
  { name: 'id', required: true },
  { name: 'name', required: true },
  { name: 'note' },
  { name: 'created_at', allowed: false },
]

test('auto-maps headers by trimmed, case-insensitive name and leaves unknown headers unmapped', () => {
  assert.deepEqual(autoMapColumns([' ID ', 'Name', 'extra'], columns), ['id', 'name', null])
})

test('distinguishes exact case-sensitive headers and requires a choice for an ambiguous fallback', () => {
  const targets = [{ name: 'id' }, { name: 'Name' }, { name: 'name' }]
  const header = ['id', 'Name', 'name', ' NAME ']
  const csv = { header, rows: [['1', 'upper', 'lower', 'ignored']] }
  const mapping = autoMapColumns(header, targets)
  assert.deepEqual(mapping, ['id', 'Name', 'name', undefined])
  assert.match(buildCsvImportRows(csv, mapping, targets, { emptyAsNull: true }).error, /请选择.*NAME/)
  mapping[3] = null
  assert.deepEqual(buildCsvImportRows(csv, mapping, targets, { emptyAsNull: true }).rows, [
    { id: '1', Name: 'upper', name: 'lower' },
  ])
  assert.deepEqual(autoMapColumns(['name', 'NAME'], targets.with(1, { name: 'Name', allowed: false })), ['name', undefined])
  assert.match(buildCsvImportRows({ header: ['Name', 'Name'], rows: [] }, ['Name', null], targets, { emptyAsNull: true }).error, /表头重复/)
})

test('rejects duplicate targets, missing required columns and unknown or disallowed targets', () => {
  const base = { header: ['id', 'name'], rows: [['1', 'Ada']] }
  assert.match(buildCsvImportRows(base, ['id', 'id'], columns, { emptyAsNull: true }).error, /重复/)
  assert.match(buildCsvImportRows(base, ['id', null], columns, { emptyAsNull: true }).error, /必填列：name/)
  assert.match(buildCsvImportRows(base, ['id', 'missing'], columns, { emptyAsNull: true }).error, /不存在|不可写/)
  assert.match(buildCsvImportRows(base, ['id', 'created_at'], columns, { emptyAsNull: true }).error, /不可写/)
  assert.match(buildCsvImportRows({ header: ['note'], rows: [['x']] }, [null], [{ name: 'note' }], { emptyAsNull: true }).error, /至少映射/)
})

test('converts empty cells to NULL by default and can keep them as empty strings', () => {
  const table = { header: ['id', 'name', 'note'], rows: [['1', 'Ada', '']] }
  const asNull = buildCsvImportRows(table, ['id', 'name', 'note'], columns, { emptyAsNull: true })
  assert.deepEqual(asNull.rows, [{ id: '1', name: 'Ada', note: null }])
  const asEmpty = buildCsvImportRows(table, ['id', 'name', 'note'], columns, { emptyAsNull: false })
  assert.deepEqual(asEmpty.rows, [{ id: '1', name: 'Ada', note: '' }])
})

test('reports the row number for a width mismatch and for an empty required cell', () => {
  const width = buildCsvImportRows({ header: ['id', 'name'], rows: [['1', 'Ada'], ['2']] }, ['id', 'name'], columns, { emptyAsNull: true })
  assert.match(width.error, /第 3 行/)
  const empty = buildCsvImportRows({ header: ['id', 'name'], rows: [['1', '']] }, ['id', 'name'], columns, { emptyAsNull: true })
  assert.match(empty.error, /第 2 行.*name.*为空/)
})

test('chunks rows into 100-row batches and keeps the remainder', () => {
  const rows = Array.from({ length: 250 }, (_, index) => ({ id: String(index) }))
  assert.deepEqual(chunkRows(rows).map(batch => batch.length), [100, 100, 50])
  assert.equal(CSV_IMPORT_BATCH_SIZE, 100)
})

test('shrinks the batch when one statement would exceed the dialect parameter limit', () => {
  assert.equal(batchSizeFor(30, 2000), 66)
  assert.equal(batchSizeFor(50, 2000), 40)
  assert.equal(batchSizeFor(1, 2000), 100)
  assert.equal(batchSizeFor(0, 2000), 100)
  assert.equal(batchSizeFor(300, 2000), 6)
})
