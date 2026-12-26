import test from 'node:test'
import assert from 'node:assert/strict'
import { dialectCapabilities } from '../../../src/shared/dialect-capabilities.ts'
import {
  addIndexDraft,
  columnKeyInfo,
  columnRowState,
  compileStructureDraft,
  createStructureDraft,
  setColumnKeyTag,
  structureChanges,
  structureErrors,
  structureSqlModes,
  updateColumnDraft,
  updateConstraintDraft,
  updateIndexDraft,
} from '../../../src/client/table-structure-draft.ts'

const mysqlCaps = dialectCapabilities('mysql')

function metadata(overrides = {}) {
  return {
    columns: [
      { name: 'id', type: 'BIGINT', nullable: false, comment: '', extra: 'auto_increment', defaultValue: null, key: 'PRI' },
      { name: 'name', type: 'VARCHAR(64)', nullable: true, comment: '名称', defaultValue: 'anonymous', key: 'MUL' },
      { name: 'status', type: 'VARCHAR(16)', nullable: false, comment: '', defaultValue: '', key: '' },
      { name: 'updated_at', type: 'TIMESTAMP', nullable: false, comment: '', defaultValue: 'CURRENT_TIMESTAMP', extra: 'DEFAULT_GENERATED on update CURRENT_TIMESTAMP' },
    ],
    indexes: {
      status: 'actual',
      values: [
        { name: 'PRIMARY', type: 'PRIMARY', unique: true, columns: ['id'] },
        { name: 'idx_name', type: 'INDEX', unique: false, columns: ['name'] },
      ],
    },
    constraints: {
      status: 'actual',
      values: [
        { name: 'PRIMARY', type: 'primary', columns: ['id'] },
        { name: 'uq_status', type: 'unique', columns: ['status', 'name'] },
      ],
    },
    ...overrides,
  }
}

test('existing columns can edit default, nullable, comment and extra and compile explicit default semantics', () => {
  let draft = createStructureDraft({ table: 'orders', metadata: metadata(), capabilities: mysqlCaps, tableComment: '' })
  const nameKey = draft.columns.find(item => item.name === 'name').key
  assert.equal(draft.columnDefaultEditable, true)
  assert.equal(draft.columnExtraEditable, true)

  draft = updateColumnDraft(draft, nameKey, { defaultValue: 'guest', nullable: false })
  let compiled = compileStructureDraft(draft)
  assert.deepEqual(compiled.errors, [])
  assert.equal(compiled.operations[0].operation.kind, 'modifyColumn')
  assert.equal(compiled.operations[0].operation.column.default, 'guest')
  assert.equal(compiled.operations[0].operation.column.defaultExpression, undefined)

  draft = updateColumnDraft(draft, nameKey, { defaultValue: 'CURRENT_TIMESTAMP' })
  compiled = compileStructureDraft(draft)
  assert.equal(compiled.operations[0].operation.column.default, 'CURRENT_TIMESTAMP')
  assert.equal(compiled.operations[0].operation.column.defaultExpression, true)

  draft = updateColumnDraft(draft, nameKey, { defaultValue: '' })
  compiled = compileStructureDraft(draft)
  assert.equal(compiled.operations[0].operation.column.default, null)

  const updatedKey = draft.columns.find(item => item.name === 'updated_at').key
  assert.equal(draft.columns.find(item => item.key === updatedKey).extra, 'on update CURRENT_TIMESTAMP')
  draft = updateColumnDraft(draft, updatedKey, { extra: '' })
  compiled = compileStructureDraft(draft)
  const updateOp = compiled.operations.find(entry => entry.operation.column?.name === 'updated_at')
  assert.equal(updateOp.operation.column.extra, '')
  assert.equal(updateOp.operation.column.identity, false)
  assert.equal(structureChanges(draft).some(change => change.label === 'updated_at' && change.kind === 'edit'), true)
})

test('field KEY edits primary key and single-column indexes without touching composite indexes', () => {
  let draft = createStructureDraft({ table: 'orders', metadata: metadata(), capabilities: mysqlCaps, tableComment: '' })
  const nameKey = draft.columns.find(item => item.name === 'name').key
  const statusKey = draft.columns.find(item => item.name === 'status').key
  assert.equal(columnKeyInfo(draft, draft.columns.find(item => item.key === nameKey)).tag, 'MUL')
  const statusInfo = columnKeyInfo(draft, draft.columns.find(item => item.key === statusKey))
  assert.equal(statusInfo.tag, 'MUL')
  assert.equal(statusInfo.editable, true)
  const before = draft
  draft = setColumnKeyTag(draft, statusKey, 'UNI')
  assert.deepEqual(draft.constraints.find(item => item.name === 'uq_status').columns, ['status', 'name'])
  const addedUnique = draft.indexes.find(item => item.key !== 'idx:idx_name' && item.columns.length === 1 && item.columns[0] === 'status')
  assert.equal(addedUnique.unique, true)
  draft = before

  draft = setColumnKeyTag(draft, nameKey, 'UNI')
  assert.equal(draft.indexes.find(item => item.key === 'idx:idx_name').unique, true)
  let compiled = compileStructureDraft(draft)
  assert.deepEqual(compiled.operations.map(entry => entry.operation.kind), ['dropIndex', 'addIndex'])
  assert.equal(compiled.operations[1].operation.unique, true)

  draft = setColumnKeyTag(draft, nameKey, '')
  assert.equal(draft.indexes.find(item => item.key === 'idx:idx_name').deleted, true)

  const idKey = draft.columns.find(item => item.name === 'id').key
  assert.equal(columnKeyInfo(draft, draft.columns.find(item => item.key === idKey)).tag, 'PRI')
  draft = setColumnKeyTag(draft, nameKey, 'PRI')
  assert.deepEqual(draft.constraints.find(item => item.type === 'primary').columns, ['name'])
  draft = setColumnKeyTag(draft, idKey, 'PRI')
  assert.deepEqual(draft.constraints.find(item => item.type === 'primary').columns, ['id'])
})

test('existing indexes and constraints support rename, reorder and rebuild', () => {
  let draft = createStructureDraft({ table: 'orders', metadata: metadata(), capabilities: mysqlCaps, tableComment: '' })
  const indexKey = 'idx:idx_name'
  draft = updateIndexDraft(draft, indexKey, { name: 'idx_name_v2', unique: true, columns: ['name', 'status'] })
  assert.equal(structureChanges(draft).some(change => change.label === 'idx_name' && change.kind === 'edit'), true)
  let compiled = compileStructureDraft(draft)
  assert.deepEqual(compiled.operations.map(entry => entry.operation.kind), ['dropIndex', 'addIndex'])
  assert.equal(compiled.operations[0].operation.name, 'idx_name')
  assert.deepEqual(compiled.operations[1].operation, { kind: 'addIndex', name: 'idx_name_v2', columns: ['name', 'status'], unique: true })

  const unique = draft.constraints.find(item => item.name === 'uq_status')
  draft = updateConstraintDraft(draft, unique.key, { columns: ['name', 'status'] })
  compiled = compileStructureDraft(draft)
  const ops = compiled.operations.map(entry => entry.operation)
  assert.deepEqual(ops.filter(op => op.kind === 'dropConstraint').map(op => op.name), ['uq_status'])
  assert.deepEqual(ops.filter(op => op.kind === 'addConstraint').map(op => op.columns), [['name', 'status']])
})

test('dialect capability gates default and extra editing; sqlite keeps existing columns read-only', () => {
  const pg = createStructureDraft({
    table: 'notes',
    metadata: {
      columns: [{ name: 'note', type: 'text', nullable: true, defaultValue: null }],
      indexes: { status: 'actual', values: [] },
      constraints: { status: 'actual', values: [] },
    },
    capabilities: dialectCapabilities('postgresql'),
    tableComment: '',
  })
  assert.equal(pg.columnDefaultEditable, true)
  assert.equal(pg.columnExtraEditable, false)
  const oracle = createStructureDraft({
    table: 'notes',
    metadata: {
      columns: [{ name: 'note', type: 'VARCHAR2(20)', nullable: true, defaultValue: null }],
      indexes: { status: 'actual', values: [] },
      constraints: { status: 'actual', values: [] },
    },
    capabilities: dialectCapabilities('oracle'),
    tableComment: '',
  })
  assert.equal(oracle.columnDefaultEditable, false)
  const oracleUpdated = updateColumnDraft(oracle, 'col:note', { defaultValue: 'x' })
  assert.equal(oracleUpdated.columns[0].defaultValue, '')

  const sqlite = createStructureDraft({
    table: 'notes',
    metadata: {
      columns: [{ name: 'note', type: 'TEXT', nullable: true, defaultValue: null }],
      indexes: { status: 'actual', values: [{ name: 'idx_note', unique: false, columns: ['note'] }] },
      constraints: { status: 'actual', values: [] },
    },
    capabilities: dialectCapabilities('sqlite'),
    tableComment: '',
  })
  assert.ok(sqlite.columns[0].blockedReason)
  const sqliteEdit = updateColumnDraft(sqlite, 'col:note', { type: 'INTEGER' })
  assert.ok(structureErrors(sqliteEdit).some(error => /不支持直接修改字段/.test(error)))
})

test('new field KEY and default round-trip and compile', () => {
  let draft = createStructureDraft({ table: 'orders', metadata: metadata(), capabilities: mysqlCaps, tableComment: '' })
  const added = addIndexDraft(draft)
  draft = updateIndexDraft(added.draft, added.key, { name: 'idx_extra', columns: ['status'] })
  draft = updateColumnDraft(draft, 'col:name', { defaultValue: "''" })
  let compiled = compileStructureDraft(draft)
  const modify = compiled.operations.find(entry => entry.operation.column?.name === 'name')
  assert.equal(modify.operation.column.default, '')
  assert.equal(modify.operation.column.defaultExpression, undefined)
})

test('existing field can be renamed and propagates to indexes and constraints', () => {
  let draft = createStructureDraft({ table: 'orders', metadata: metadata(), capabilities: mysqlCaps, tableComment: '' })
  assert.equal(draft.columnRenameEditable, true)
  draft = updateColumnDraft(draft, 'col:name', { name: 'display_name', type: 'VARCHAR(128)' })
  assert.equal(draft.columns.find(column => column.key === 'col:name').name, 'display_name')
  assert.ok(structureChanges(draft).some(change => change.key === 'col:name' && /名称 name → display_name/.test(change.summary)))
  assert.deepEqual(structureChanges(draft).filter(change => change.category !== 'column'), [], '已有索引与约束跟随改名，不算额外变更')
  assert.ok(draft.indexes.find(index => index.name === 'idx_name').columns.includes('display_name'))
  assert.ok(draft.constraints.find(constraint => constraint.name === 'uq_status').columns.includes('display_name'))

  const compiled = compileStructureDraft(draft)
  const rename = compiled.operations.findIndex(entry => entry.operation.kind === 'renameColumn')
  const modify = compiled.operations.findIndex(entry => entry.operation.kind === 'modifyColumn')
  assert.ok(rename >= 0 && rename < modify, '改名校验在改列之前')
  assert.deepEqual(compiled.operations[rename].operation, { kind: 'renameColumn', name: 'name', rename: 'display_name' })
  assert.equal(compiled.operations[modify].operation.column.name, 'display_name')

  draft = updateColumnDraft(draft, 'col:name', { name: 'status' })
  assert.ok(structureErrors(draft).some(error => /已存在/.test(error)), '与其他字段重名要拦截')
})

test('dialects without column rename keep existing names locked', () => {
  const sqlite = createStructureDraft({
    table: 'notes',
    metadata: { columns: [{ name: 'note', type: 'TEXT', nullable: true }], indexes: { status: 'actual', values: [] }, constraints: { status: 'actual', values: [] } },
    capabilities: dialectCapabilities('sqlite'),
    tableComment: '',
  })
  assert.equal(sqlite.columnRenameEditable, false)
  const next = updateColumnDraft(sqlite, 'col:note', { name: 'body' })
  assert.equal(next.columns[0].name, 'note')
  assert.equal(structureChanges(next).length, 0)
})

test('structure SQL keeps executable semicolons and combines same-table MySQL ALTER statements', () => {
  const modes = structureSqlModes([
    "ALTER TABLE `trade`.`orders` MODIFY COLUMN `id` bigint NOT NULL COMMENT '111'",
    "ALTER TABLE `trade`.`orders` MODIFY COLUMN `order_no` varchar(32) NOT NULL COMMENT '222'",
  ], 'mysql')
  assert.equal(modes.canCombine, true)
  assert.equal(modes.statementCount, 2)
  assert.equal(modes.combinedCount, 1)
  assert.equal(modes.combined, "ALTER TABLE `trade`.`orders`\n  MODIFY COLUMN `id` bigint NOT NULL COMMENT '111',\n  MODIFY COLUMN `order_no` varchar(32) NOT NULL COMMENT '222';")
  assert.equal(modes.split, "ALTER TABLE `trade`.`orders` MODIFY COLUMN `id` bigint NOT NULL COMMENT '111';\nALTER TABLE `trade`.`orders` MODIFY COLUMN `order_no` varchar(32) NOT NULL COMMENT '222';")
})

test('structure SQL does not double semicolons and falls back to split when combining is unsafe', () => {
  const single = structureSqlModes(["ALTER TABLE users ADD COLUMN note varchar(32);"], 'mysql')
  assert.equal(single.canCombine, false)
  assert.equal(single.combined, 'ALTER TABLE users ADD COLUMN note varchar(32);')
  assert.equal(single.combinedCount, 1)

  const differentTables = structureSqlModes(['ALTER TABLE a ADD COLUMN x int', 'ALTER TABLE b ADD COLUMN y int'], 'mysql')
  assert.equal(differentTables.canCombine, false)
  assert.equal(differentTables.combined, 'ALTER TABLE a ADD COLUMN x int;\nALTER TABLE b ADD COLUMN y int;')

  const mixed = structureSqlModes(['ALTER TABLE a ADD COLUMN x int', 'CREATE INDEX ix ON a (x)'], 'mysql')
  assert.equal(mixed.canCombine, false)
  assert.equal(mixed.statementCount, 2)

  const postgres = structureSqlModes(['ALTER TABLE a ADD COLUMN x int', 'ALTER TABLE a ADD COLUMN y int'], 'postgres')
  assert.equal(postgres.canCombine, false)
  assert.equal(postgres.split, 'ALTER TABLE a ADD COLUMN x int;\nALTER TABLE a ADD COLUMN y int;')
})

test('structure SQL refuses unsafe MySQL merges that alter the same column or mix dropping and adding keys', () => {
  const renameModify = structureSqlModes(['ALTER TABLE t RENAME COLUMN a TO b', 'ALTER TABLE t MODIFY COLUMN b int'], 'mysql')
  assert.equal(renameModify.canCombine, false)
  assert.equal(renameModify.split, 'ALTER TABLE t RENAME COLUMN a TO b;\nALTER TABLE t MODIFY COLUMN b int;')

  const renameOther = structureSqlModes(['ALTER TABLE t RENAME COLUMN a TO b', 'ALTER TABLE t MODIFY COLUMN c int'], 'mysql')
  assert.equal(renameOther.canCombine, true)

  const keySwap = structureSqlModes(['ALTER TABLE t DROP FOREIGN KEY fk_a', 'ALTER TABLE t ADD CONSTRAINT fk_b FOREIGN KEY (c) REFERENCES p (id)'], 'mysql')
  assert.equal(keySwap.canCombine, false)

  const addColumns = structureSqlModes(['ALTER TABLE t ADD COLUMN a int', 'ALTER TABLE t ADD COLUMN b int'], 'mysql')
  assert.equal(addColumns.canCombine, true)
})