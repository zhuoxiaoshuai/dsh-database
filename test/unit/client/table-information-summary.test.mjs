import test from 'node:test'
import assert from 'node:assert/strict'
import {
  charsetFromCollation, summarizeTableStructure, tableStorageSummary, tableStorageTitle,
} from '../../../src/client/table-information-summary.ts'

test('charsetFromCollation: derives lowercase charset prefix from collation names', () => {
  const cases = [
    ['utf8mb4_0900_ai_ci', 'utf8mb4'],
    ['LATIN1_swedish_ci', 'latin1'],
    ['binary', 'binary'],
    ['  utf8mb4_bin  ', 'utf8mb4'],
  ]
  for (const [input, expected] of cases) {
    assert.equal(charsetFromCollation(input), expected)
  }
})

test('charsetFromCollation: returns null when collation is missing or malformed', () => {
  for (const input of [undefined, null, '', '   ', 42, '_utf8mb4']) {
    assert.equal(charsetFromCollation(input), null)
  }
})

test('tableStorageSummary: sums data and index bytes into total storage', () => {
  const summary = tableStorageSummary({ dataBytes: 25794969, indexBytes: 6815744 })
  assert.deepEqual(summary, { dataBytes: 25794969, indexBytes: 6815744, totalBytes: 32610713 })
})

test('tableStorageSummary: treats missing and invalid byte values as unknown instead of zero', () => {
  assert.deepEqual(tableStorageSummary({ dataBytes: 1024 }), { dataBytes: 1024, indexBytes: null, totalBytes: 1024 })
  assert.deepEqual(tableStorageSummary({ indexBytes: '2048' }), { dataBytes: null, indexBytes: 2048, totalBytes: 2048 })
  assert.deepEqual(tableStorageSummary({ dataBytes: 0, indexBytes: 0 }), { dataBytes: 0, indexBytes: 0, totalBytes: 0 })
  assert.deepEqual(tableStorageSummary({ dataBytes: '', indexBytes: -1 }), { dataBytes: null, indexBytes: null, totalBytes: null })
})

test('tableStorageTitle: lists only known byte parts for the total tooltip', () => {
  const format = value => `${value} B`
  assert.equal(tableStorageTitle({ dataBytes: 1024, indexBytes: 2048 }, format), '数据 1024 B · 索引 2048 B')
  assert.equal(tableStorageTitle({ dataBytes: 1024 }, format), '数据 1024 B')
  assert.equal(tableStorageTitle({}, format), '')
})

test('summarizeTableStructure: counts primary keys, indexes, unique indexes, constraints and foreign keys', () => {
  const summary = summarizeTableStructure({
    primaryKeys: ['id', 'tenant_id'],
    indexes: {
      status: 'actual',
      values: [
        { name: 'PRIMARY', unique: true },
        { name: 'uni_order_no', unique: true },
        { name: 'idx_customer', unique: false },
      ],
    },
    constraints: {
      status: 'actual',
      values: [
        { name: 'PRIMARY', type: 'primary' },
        { name: 'fk_customer', type: 'foreign' },
      ],
    },
  })
  assert.equal(summary.loading, false)
  assert.deepEqual(summary.primaryKeys, ['id', 'tenant_id'])
  assert.equal(summary.primaryKeyTitle, 'id, tenant_id')
  assert.equal(summary.indexCount, 3)
  assert.equal(summary.uniqueIndexCount, 2)
  assert.equal(summary.indexTitle, 'PRIMARY, uni_order_no, idx_customer')
  assert.equal(summary.constraintCount, 2)
  assert.equal(summary.foreignKeyCount, 1)
  assert.equal(summary.constraintTitle, 'PRIMARY, fk_customer')
})

test('summarizeTableStructure: recognizes unique indexes from flags and types', () => {
  const summary = summarizeTableStructure({
    indexes: {
      status: 'partial',
      values: [
        { name: 'PRIMARY', type: 'PRIMARY' },
        { name: 'uni_email', type: 'UNIQUE' },
        { name: 'idx_name', unique: 'YES' },
        { name: 'idx_plain', unique: 'NO' },
      ],
    },
    constraints: { status: 'partial', values: [{ name: 'fk_one', type: 'FOREIGN KEY' }] },
  })
  assert.equal(summary.indexCount, 4)
  assert.equal(summary.uniqueIndexCount, 3)
  assert.equal(summary.constraintCount, 1)
  assert.equal(summary.foreignKeyCount, 1)
})

test('summarizeTableStructure: keeps unavailable sections unknown and exposes their reason', () => {
  const summary = summarizeTableStructure({
    primaryKeys: [],
    indexes: { status: 'unavailable', values: [], reason: '无法读取索引。' },
    constraints: { status: 'omitted', values: [] },
  })
  assert.equal(summary.indexCount, null)
  assert.equal(summary.uniqueIndexCount, null)
  assert.equal(summary.indexTitle, '无法读取索引。')
  assert.equal(summary.constraintCount, null)
  assert.equal(summary.foreignKeyCount, null)
  assert.equal(summary.constraintTitle, '')
  assert.deepEqual(summary.primaryKeys, [])
})

test('summarizeTableStructure: preserves loading flag while structure is being read', () => {
  const summary = summarizeTableStructure({ loading: true, indexes: { status: 'omitted', values: [] } })
  assert.equal(summary.loading, true)
  assert.equal(summary.indexCount, null)
})