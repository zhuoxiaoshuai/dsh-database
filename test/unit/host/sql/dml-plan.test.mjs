import test from 'node:test'
import assert from 'node:assert/strict'
import { createDmlPlan } from '../../../../src/host/dml-plan.mjs'
import { resolvePrimaryKeys } from '../../../../src/shared/primary-keys.ts'
import { resolvePrimaryKeys as resolveHostPrimaryKeys } from '../../../../src/shared/primary-keys.mjs'

const metadata = { columns: [{ name: 'id', type: 'bigint', key: 'PRI' }, { name: 'note', type: 'varchar(100)' }] }
test('host and typed shared entry points use one primary-key runtime', () => {
  assert.equal(resolvePrimaryKeys, resolveHostPrimaryKeys)
})
test('DML uses parameters and compares primary key plus changed fields', () => {
  const plan = createDmlPlan('mysql', 'business', 'records', { kind: 'update', original: { id: '9007199254740993', note: null }, values: { note: "' ; DROP TABLE x --" } }, metadata)
  assert.ok(plan.sql.includes('`note` IS NULL'))
  assert.ok(plan.sql.includes('`id`'))
  assert.ok(!plan.sql.includes('DROP'))
  assert.deepEqual(plan.params, ["' ; DROP TABLE x --", '9007199254740993'])
  assert.equal(plan.expectedRows, 1)
})
test('update with only the primary key locates the row and does not require old values', () => {
  const plan = createDmlPlan('mysql', 'business', 'records', { kind: 'update', original: { id: '1' }, values: { note: 'x' } }, metadata)
  assert.match(plan.sql, /WHERE `id`/)
  assert.doesNotMatch(plan.sql, /`note`\s*<=>/)
  assert.match(plan.sql, /SET `note`=\?/)
  assert.deepEqual(plan.params, ['x', '1'])
})
test('primary-key edits update through the old key while forged inserts are rejected', () => {
  const editKey = createDmlPlan('mysql', 'business', 'records', { kind: 'update', original: { id: '1', note: 'x' }, values: { id: '2' } }, metadata)
  assert.match(editKey.sql, /SET `id`=\?/)
  assert.match(editKey.sql, /WHERE `id`/)
  assert.deepEqual(editKey.params, ['2', '1'])
  assert.throws(() => createDmlPlan('mysql', 'business', 'records', { kind: 'insert', values: { unknown: 'x' } }, metadata), /写入字段不存在/)
  const fromIndex = createDmlPlan('mysql', 'business', 'records', { kind: 'delete', original: { id: '1', note: 'x' }, values: {} }, {
    columns: [{ name: 'id', type: 'bigint', columnKey: '' }, { name: 'note', type: 'varchar(100)' }],
    indexes: { values: [{ INDEX_NAME: 'PRIMARY', COLUMN_NAME: 'id', SEQ_IN_INDEX: 1 }] },
  })
  assert.ok(fromIndex.sql.includes('DELETE'))
})
test('PRIMARY KEY constraints recover keys when COLUMN_KEY is missing', () => {
  assert.deepEqual(resolvePrimaryKeys('mysql', {
    columns: [{ name: 'aircraft_code', type: 'char(3)' }, { name: 'model', type: 'json' }],
    constraints: { values: [{ CONSTRAINT_TYPE: 'PRIMARY KEY', COLUMN_NAME: 'aircraft_code', ORDINAL_POSITION: 1 }] },
  }), ['aircraft_code'])
})

test('partial index and constraint sections cannot provide an incomplete primary key', () => {
  const columns = [{ name: 'id', type: 'number' }, { name: 'tenant_id', type: 'number' }]
  assert.deepEqual(resolvePrimaryKeys('oracle', {
    columns,
    indexes: { status: 'partial', truncated: true, values: [{ name: 'PRIMARY', type: 'PRIMARY', columns: ['id'] }] },
  }), [])
  assert.deepEqual(resolvePrimaryKeys('oracle', {
    columns,
    constraints: { status: 'partial', truncated: true, values: [{ type: 'primary', columns: ['id'] }] },
  }), [])
  assert.deepEqual(resolvePrimaryKeys('oracle', {
    columns,
    indexes: { status: 'partial', truncated: true, values: [{ name: 'PRIMARY', type: 'PRIMARY', columns: ['id'] }] },
    constraints: { status: 'actual', values: [{ type: 'primary', columns: ['id', 'tenant_id'] }] },
  }), ['id', 'tenant_id'])
})
test('tables with json columns can update a scalar field', () => {
  const columns = [
    { name: 'aircraft_code', type: 'char(3)', key: 'PRI' },
    { name: 'model', type: 'json' },
    { name: 'range', type: 'int' },
  ]
  const plan = createDmlPlan('mysql', 'XIE_CHENG', 'aircrafts_data', {
    kind: 'update',
    original: { aircraft_code: '763', model: '{"en":"Boeing"}', range: '7900' },
    values: { range: '8000' },
  }, { columns })
  assert.match(plan.sql, /UPDATE/)
  assert.equal(plan.params[0], '8000')
  const json = createDmlPlan('mysql', 'XIE_CHENG', 'aircrafts_data', {
    kind: 'update',
    original: { aircraft_code: '763', model: '{"en":"Boeing"}', range: '7900' },
    values: { model: '{}' },
  }, { columns })
  assert.match(json.sql, /`model`=\?/)
  assert.doesNotMatch(json.sql, /`model`\s*<=>/)
  assert.deepEqual(json.params, ['{}', '763'])
  const pkOnly = createDmlPlan('mysql', 'XIE_CHENG', 'aircrafts_data', {
    kind: 'update',
    original: { aircraft_code: '763' },
    values: { model: '{}' },
  }, { columns })
  assert.match(pkOnly.sql, /`model`=\?/)
  assert.match(pkOnly.sql, /WHERE BINARY `aircraft_code`/)
  assert.doesNotMatch(pkOnly.sql, /`model`\s*<=>/)
  assert.deepEqual(pkOnly.params, ['{}', '763'])
})
test('Oracle DML binds DATE/TIMESTAMP with conversion functions and deletes keyless rows by comparable values', () => {
  const columns = [
    { name: 'ID', type: 'NUMBER' },
    { name: 'CREATED_AT', type: 'DATE', scale: 0 },
    { name: 'TS', type: 'TIMESTAMP(3)', scale: 3 },
    { name: 'TZ', type: 'TIMESTAMP(6) WITH TIME ZONE', scale: 6 },
  ]
  const metadata = { columns, constraints: { values: [{ constraint_type: 'P', column_name: 'ID', position: 1 }] } }
  const update = createDmlPlan('oracle', 'HR', 'EVENTS', {
    kind: 'update',
    original: { ID: '1', CREATED_AT: '2024-01-02 03:04:05', TS: '2024-01-02 03:04:05.12', TZ: '2024-01-02 03:04:05.123456 +08:00' },
    values: { TS: '2024-01-02 03:04:05.999', TZ: '2024-01-02 03:04:05.123456 +00:00' },
  }, metadata)
  assert.match(update.sql, /TO_TIMESTAMP\(:1, 'YYYY-MM-DD HH24:MI:SS\.FF3'\)/)
  assert.match(update.sql, /TO_TIMESTAMP_TZ\(:2, 'YYYY-MM-DD HH24:MI:SS\.FF6 TZH:TZM'\)/)
  assert.match(update.sql, /"ID"=TO_NUMBER\(:3\)/)
  assert.match(update.sql, /TO_TIMESTAMP\(:4, 'YYYY-MM-DD HH24:MI:SS\.FF3'\)/)
  assert.match(update.sql, /TO_TIMESTAMP_TZ\(:5/)
  assert.deepEqual(update.params, [
    '2024-01-02 03:04:05.999',
    '2024-01-02 03:04:05.123456 +00:00',
    '1',
    '2024-01-02 03:04:05.120',
    '2024-01-02 03:04:05.123456 +08:00',
  ])
  const insert = createDmlPlan('oracle', 'HR', 'EVENTS', {
    kind: 'insert',
    values: { ID: '2', CREATED_AT: '2024-01-02 03:04:05' },
  }, metadata)
  assert.match(insert.sql, /TO_DATE\(:2, 'YYYY-MM-DD HH24:MI:SS'\)/)
  assert.throws(() => createDmlPlan('oracle', 'HR', 'EVENTS', {
    kind: 'update',
    original: { ID: '1', CREATED_AT: '2024-01-02 03:04:05', TS: 'bad', TZ: '2024-01-02 03:04:05.123456 +08:00' },
    values: { TS: '2024-01-02 03:04:05.100' },
  }, metadata), /时间值无效/)
  assert.throws(() => createDmlPlan('oracle', 'HR', 'EVENTS', {
    kind: 'delete',
    original: { CREATED_AT: '2024-01-02 03:04:05' },
  }, { columns }), /缺少完整且非空的主键或唯一键/)
})

test('Oracle optimistic WHERE uses the original temporal snapshot, not the new value', () => {
  const metadata = {
    columns: [
      { name: 'ID', type: 'NUMBER' },
      { name: 'TS', type: 'TIMESTAMP(6)', scale: 6 },
    ],
    constraints: { values: [{ constraint_type: 'P', column_name: 'ID', position: 1 }] },
  }
  const first = createDmlPlan('oracle', 'HR', 'EVENTS', {
    kind: 'update',
    original: { ID: '1', TS: '2024-01-02 03:04:05.000001' },
    values: { TS: '2024-01-02 03:04:05.000002' },
  }, metadata)
  const stale = createDmlPlan('oracle', 'HR', 'EVENTS', {
    kind: 'update',
    original: { ID: '1', TS: '2024-01-02 03:04:05.000009' },
    values: { TS: '2024-01-02 03:04:05.000002' },
  }, metadata)
  assert.equal(first.params[0], '2024-01-02 03:04:05.000002')
  assert.equal(first.params[2], '2024-01-02 03:04:05.000001')
  assert.equal(stale.params[2], '2024-01-02 03:04:05.000009')
  assert.notEqual(first.params[2], stale.params[2])
})

test('MySQL update/delete without keys reject instead of guessing the full original snapshot', () => {
  const columns = [{ name: 'aircraft_code', type: 'char(3)' }, { name: 'model', type: 'varchar(200)' }, { name: 'range', type: 'int' }]
  const original = { aircraft_code: '321', model: 'Airbus A321-200', range: '5600' }
  assert.throws(() => createDmlPlan('mysql', 'XIE_CHENG', 'aircrafts_data', {
    kind: 'update', original, values: { range: '5700' },
  }, { columns }), /缺少完整且非空的主键或唯一键/)
  assert.throws(() => createDmlPlan('mysql', 'XIE_CHENG', 'aircrafts_data', {
    kind: 'delete', original,
  }, { columns }), /缺少完整且非空的主键或唯一键/)
  const insert = createDmlPlan('mysql', 'XIE_CHENG', 'aircrafts_data', {
    kind: 'insert',
    values: { aircraft_code: '321', model: 'Airbus A321-200' },
  }, { columns })
  assert.match(insert.sql, /INSERT INTO `XIE_CHENG`\.`aircrafts_data`/)
  assert.deepEqual(insert.params, ['321', 'Airbus A321-200'])
})

test('unique keys safely locate update/delete without a primary key', () => {
  const columns = [
    { name: 'id', type: 'bigint', key: 'PRI' },
    { name: 'email', type: 'varchar(160)' },
    { name: 'tenant_id', type: 'bigint' },
    { name: 'name', type: 'varchar(100)' },
  ]
  const metadata = {
    columns,
    indexes: { status: 'actual', values: [
      { name: 'PRIMARY', unique: true, type: 'PRIMARY', columns: ['id'] },
      { name: 'uk_email', unique: true, type: 'UNIQUE', columns: ['email'] },
      { name: 'uk_tenant_email', unique: true, type: 'UNIQUE', columns: ['tenant_id', 'email'] },
    ] },
    constraints: { status: 'actual', values: [] },
  }
  const update = createDmlPlan('mysql', 'app', 'users', {
    kind: 'update', original: { email: 'a@example.com', tenant_id: '7', name: 'Ada' }, values: { name: 'Ada2' },
  }, metadata)
  assert.match(update.sql, /UPDATE `app`\.`users` SET `name`=\? WHERE BINARY `email` <=> BINARY \? AND BINARY `name` <=> BINARY \?/)
  assert.deepEqual(update.params, ['Ada2', 'a@example.com', 'Ada'])

  const remove = createDmlPlan('mysql', 'app', 'users', {
    kind: 'delete', original: { email: 'a@example.com', tenant_id: '7', name: 'Ada' },
  }, metadata)
  assert.match(remove.sql, /DELETE FROM `app`\.`users` WHERE BINARY `email` <=> BINARY \? AND `tenant_id` <=> \? AND BINARY `name` <=> BINARY \?/)
  assert.deepEqual(remove.params, ['a@example.com', '7', 'Ada'])

  // 唯一键为 NULL 时不能定位（数据库允许多行 NULL）。
  assert.throws(() => createDmlPlan('mysql', 'app', 'users', {
    kind: 'update', original: { email: null, tenant_id: '7', name: 'Ada' }, values: { name: 'Ada2' },
  }, metadata), /缺少完整且非空的主键或唯一键/)

  const constraintOnly = {
    columns,
    indexes: { status: 'omitted', values: [] },
    constraints: { status: 'actual', values: [{ name: 'uq_tenant_email', type: 'unique', columns: ['tenant_id', 'email'] }] },
  }
  const composite = createDmlPlan('mysql', 'app', 'users', {
    kind: 'delete', original: { tenant_id: '7', email: 'a@example.com' },
  }, constraintOnly)
  assert.match(composite.sql, /WHERE `tenant_id` <=> \? AND BINARY `email` <=> BINARY \?/)

  // 部分唯一索引不能保证整表唯一。
  const partial = {
    columns,
    indexes: { status: 'actual', values: [{ name: 'uk_partial', unique: true, type: 'UNIQUE', columns: ['email'], partial: true }] },
    constraints: { status: 'actual', values: [] },
  }
  assert.throws(() => createDmlPlan('mysql', 'app', 'users', {
    kind: 'delete', original: { email: 'a@example.com' },
  }, partial), /缺少完整且非空的主键或唯一键/)
})

test('wide tables stay editable until the catalog marks the structure truncated', () => {
  const columns = [
    { name: 'id', type: 'bigint', key: 'PRI' },
    ...Array.from({ length: 120 }, (_, index) => ({ name: `c${index}`, type: 'varchar(20)' })),
  ]
  const plan = createDmlPlan('mysql', 'business', 'wide', {
    kind: 'update',
    original: { id: '1' },
    values: { c0: 'next' },
  }, { columns, truncated: false })
  assert.match(plan.sql, /SET `c0`=\?/)
  assert.match(plan.sql, /WHERE `id`/)
  assert.throws(() => createDmlPlan('mysql', 'business', 'wide', {
    kind: 'update',
    original: { id: '1' },
    values: { c0: 'next' },
  }, { columns, truncated: true }), /结构已截断/)
  assert.throws(() => createDmlPlan('mysql', 'business', 'wide', {
    kind: 'update',
    original: { id: '1' },
    values: { c0: 'next' },
  }, { columns: [] }), /缺少表结构/)
})

test('DEFAULT_GENERATED columns stay writable while generated columns are rejected', () => {
  const metadata = {
    columns: [
      { name: 'id', type: 'bigint', key: 'PRI' },
      { name: 'created_at', type: 'timestamp', extra: 'DEFAULT_GENERATED on update CURRENT_TIMESTAMP' },
      { name: 'total', type: 'int', extra: 'STORED GENERATED' },
    ],
  }
  const plan = createDmlPlan('mysql', 'app', 'records', {
    kind: 'update', original: { id: '1' }, values: { created_at: '2026-01-01 00:00:00' },
  }, metadata)
  assert.match(plan.sql, /`created_at`=\?/)
  assert.throws(() => createDmlPlan('mysql', 'app', 'records', {
    kind: 'update', original: { id: '1' }, values: { total: '1' },
  }, metadata), /生成列/)
})

test('partial SELECT snapshots may delete by complete primary key', () => {
  const plan = createDmlPlan('mysql', 'business', 'records', {
    kind: 'delete',
    values: {},
    original: { id: '9', note: 'visible-old-value' },
  }, {
    columns: [
      { name: 'id', type: 'bigint', key: 'PRI' },
      { name: 'note', type: 'varchar(100)' },
      { name: 'not_selected', type: 'varchar(100)' },
    ],
  })
  assert.match(plan.sql, /DELETE/)
  assert.match(plan.sql, /`id`\s*<=>/)
  assert.match(plan.sql, /`note`\s*<=>/)
  assert.doesNotMatch(plan.sql, /not_selected/)
  assert.deepEqual(plan.params, ['9', 'visible-old-value'])
})
