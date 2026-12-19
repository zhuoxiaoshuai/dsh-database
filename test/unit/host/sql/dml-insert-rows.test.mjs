import test from 'node:test'
import assert from 'node:assert/strict'
import { createDmlPlan } from '../../../../src/host/dml-plan.mjs'

const metadata = (overrides = {}) => ({
  columns: [
    { name: 'id', type: 'bigint', key: 'PRI', nullable: 'NO' },
    { name: 'name', type: 'varchar(100)', nullable: 'YES' },
    { name: 'note', type: 'text', nullable: 'YES' },
  ],
  indexes: { status: 'actual', values: [] },
  constraints: { status: 'actual', values: [] },
  ...overrides,
})

test('plans one multi-row INSERT on MySQL with a flat parameter list', () => {
  const plan = createDmlPlan('mysql', 'app', 'user', {
    kind: 'insert',
    rows: [
      { id: '1', name: 'Ada', note: null },
      { id: '2', name: 'Bob', note: 'x' },
    ],
  }, metadata())
  assert.equal(plan.sql, 'INSERT INTO `app`.`user` (`id`, `name`, `note`) VALUES (?, ?, ?), (?, ?, ?)')
  assert.deepEqual(plan.params, ['1', 'Ada', null, '2', 'Bob', 'x'])
  assert.equal(plan.expectedRows, 2)
  assert.equal(plan.operation, 'insert')
})

test('uses numbered placeholders on PostgreSQL and quoted identifiers on SQLite', () => {
  const postgres = createDmlPlan('postgresql', 'public', 'notes', {
    kind: 'insert',
    rows: [{ id: '1', name: 'Ada' }, { id: '2', name: 'Bob' }],
  }, metadata())
  assert.equal(postgres.sql, 'INSERT INTO "public"."notes" ("id", "name") VALUES ($1, $2), ($3, $4)')
  assert.deepEqual(postgres.params, ['1', 'Ada', '2', 'Bob'])

  const sqlite = createDmlPlan('sqlite', 'main', 'notes', {
    kind: 'insert',
    rows: [{ id: '1', name: 'Ada' }, { id: '2', name: 'Bob' }],
  }, metadata())
  assert.equal(sqlite.sql, 'INSERT INTO "main"."notes" ("id", "name") VALUES (?, ?), (?, ?)')
})

test('rejects mismatched row shapes, zero rows, unknown columns and more than 100 rows', () => {
  const base = { kind: 'insert', rows: [{ id: '1', name: 'Ada' }] }
  assert.throws(() => createDmlPlan('mysql', 'app', 'user', { kind: 'insert', rows: [{ id: '1' }, { id: '2', name: 'Bob' }] }, metadata()), /字段集合/)
  // 同键数但键集合不同也必须拒绝，不能让缺的键静默变成 NULL。
  assert.throws(() => createDmlPlan('mysql', 'app', 'user', {
    kind: 'insert', rows: [{ id: '1', name: 'Ada' }, { id: '2', note: 'x' }],
  }, metadata()), /字段集合/)
  assert.throws(() => createDmlPlan('mysql', 'app', 'user', { kind: 'insert', rows: [] }, metadata()), /1–100|至少/)
  assert.throws(() => createDmlPlan('mysql', 'app', 'user', { kind: 'insert', rows: [{ missing: '1' }] }, metadata()), /不存在/)
  const many = Array.from({ length: 101 }, (_, index) => ({ id: String(index) }))
  assert.throws(() => createDmlPlan('mysql', 'app', 'user', { kind: 'insert', rows: many }, metadata()), /1–100|100/)
})

test('enforces the 256 KiB batch budget but keeps the single-row 16 KiB limit', () => {
  const wide = metadata({
    columns: [
      { name: 'id', type: 'bigint', key: 'PRI', nullable: 'NO' },
      ...Array.from({ length: 4 }, (_, index) => ({ name: `payload_${index}`, type: 'longtext', nullable: 'YES' })),
    ],
  })
  const values = Object.fromEntries(Array.from({ length: 4 }, (_, index) => [`payload_${index}`, 'x'.repeat(8000)]))
  const rows = Array.from({ length: 100 }, (_, index) => ({ id: String(index), ...values }))
  assert.throws(() => createDmlPlan('mysql', 'app', 'bulk', { kind: 'insert', rows }, wide), /256 KiB|16 KiB|超过/)

  // 单行仍按 16 KiB：两个 9000 字符的值合计已越过旧上限。
  assert.throws(() => createDmlPlan('mysql', 'app', 'bulk', {
    kind: 'insert', values: { id: '1', payload_0: 'x'.repeat(9000), payload_1: 'y'.repeat(9000) },
  }, wide), /16 KiB|256 KiB|超过/)
})

test('keeps the existing single-row INSERT shape and rejects batch rows on unsupported dialects', () => {
  const single = createDmlPlan('mysql', 'app', 'user', { kind: 'insert', values: { id: '1', name: 'Ada' } }, metadata())
  assert.equal(single.sql, 'INSERT INTO `app`.`user` (`id`, `name`) VALUES (?, ?)')
  assert.equal(single.expectedRows, 1)

  assert.throws(() => createDmlPlan('oracle', 'APP', 'USER', {
    kind: 'insert', rows: [{ ID: '1' }, { ID: '2' }],
  }, metadata({ columns: [{ name: 'ID', type: 'NUMBER', key: 'PRI', nullable: 'NO' }] })), /不支持批量插入/)
})

test('rejects a SQL Server batch that would exceed the 2100-parameter ceiling', () => {
  const columns = [
    { name: 'id', type: 'int', key: 'PRI', nullable: 'NO' },
    ...Array.from({ length: 25 }, (_, index) => ({ name: `c${index}`, type: 'varchar(10)', nullable: 'YES' })),
  ]
  const rows = Array.from({ length: 100 }, (_, index) => ({
    id: String(index), ...Object.fromEntries(columns.slice(1).map(column => [column.name, 'x'])),
  }))
  assert.throws(() => createDmlPlan('sqlserver', 'dbo', 'wide', { kind: 'insert', rows }, metadata({ columns })), /绑定参数超过 2000/)
})
