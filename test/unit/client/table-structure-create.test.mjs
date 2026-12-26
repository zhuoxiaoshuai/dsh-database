import test from 'node:test'
import assert from 'node:assert/strict'
import { dialectCapabilities } from '../../../src/shared/dialect-capabilities.ts'
import {
  addColumnDraft,
  addConstraintDraft,
  addIndexDraft,
  compileStructureDraft,
  createTableDraft,
  createTableNameError,
  dropColumnDraft,
  dropConstraintDraft,
  dropIndexDraft,
  structureErrors,
  updateColumnDraft,
  updateConstraintDraft,
  updateIndexDraft,
  updateTableCommentDraft,
  updateTableNameDraft,
} from '../../../src/client/table-structure-draft.ts'

function createDraft(table, dialect = 'mysql') {
  return createTableDraft({ table, capabilities: dialectCapabilities(dialect) })
}

test('create table draft seeds id primary key and created_at with dialect types', () => {
  const expected = [
    ['mysql', 'BIGINT', 'datetime'],
    ['postgresql', 'bigint', 'timestamp'],
    ['oracle', 'NUMBER(19)', 'TIMESTAMP'],
    ['sqlserver', 'bigint', 'datetime2'],
    ['sqlite', 'INTEGER', 'TEXT'],
  ]
  for (const [dialect, idType, createdAtType] of expected) {
    const draft = createDraft('', dialect)
    assert.equal(draft.mode, 'create')
    assert.deepEqual(draft.columns.map(column => [column.name, column.type, column.nullable, column.identity]), [
      ['id', idType, false, true],
      ['created_at', createdAtType, false, false],
    ])
    assert.deepEqual(draft.constraints.map(item => [item.name, item.type, item.columns]), [
      ['PRIMARY', 'primary', ['id']],
    ])
  }
})

test('sqlite create draft keeps primary in createTable while hiding unsupported options', () => {
  const draft = createDraft('logs', 'sqlite')
  assert.equal(draft.tableCommentEditable, false)
  assert.equal(draft.columnCommentEditable, false)
  assert.equal(draft.tableCommentReason, '此数据源不支持表注释。')
  const compiled = compileStructureDraft(draft)
  assert.deepEqual(compiled.errors, [])
  assert.deepEqual(compiled.operations.map(entry => entry.operation.kind), ['createTable'])
  assert.deepEqual(compiled.operations[0].operation.primary, ['id'])
})

test('blank and duplicate table names are rejected before preview', () => {
  const blank = createDraft('  ')
  assert.deepEqual(structureErrors(blank), ['请输入表名称。'])
  assert.deepEqual(compileStructureDraft(blank).operations, [])

  const named = updateTableNameDraft(blank, 'Orders')
  assert.equal(createTableNameError(named, ['orders']), '已存在同名表 Orders')
  assert.equal(createTableNameError(named, ['customers']), '')
  assert.equal(createTableNameError(createDraft('bad\nname')), '表名称不能包含控制字符。')
})

test('create draft compiles inline comments in createTable and appends table comment as a step', () => {
  let draft = updateTableNameDraft(createDraft(''), 'coupons')
  draft = updateColumnDraft(draft, 'new-col-1', { comment: '主键' })
  draft = updateColumnDraft(draft, 'new-col-2', { nullable: true, comment: '创建时间' })
  draft = updateTableCommentDraft(draft, '优惠券')
  const compiled = compileStructureDraft(draft)
  assert.deepEqual(compiled.errors, [])
  assert.deepEqual(compiled.changes, [])
  assert.deepEqual(compiled.operations.map(entry => entry.operation.kind), ['createTable', 'comment'])
  assert.deepEqual(compiled.operations[0].operation, {
    kind: 'createTable',
    columns: [
      { name: 'id', type: 'BIGINT', nullable: false, identity: true, comment: '主键' },
      { name: 'created_at', type: 'datetime', nullable: true, comment: '创建时间' },
    ],
    primary: ['id'],
  })
  assert.equal(compiled.operations[1].operation.comment, '优惠券')
})

test('separate-comment dialect appends index, constraint, column and table comments in order', () => {
  let draft = updateTableNameDraft(createDraft('', 'postgresql'), 'events')
  draft = updateColumnDraft(draft, 'new-col-1', { comment: '主键' })
  const index = addIndexDraft(draft)
  draft = updateIndexDraft(index.draft, index.key, { name: 'idx_created_at', unique: false, columns: ['created_at'] })
  const unique = addConstraintDraft(draft, 'unique', 'created_at')
  draft = updateConstraintDraft(unique.draft, unique.key, { name: 'uq_created_at', columns: ['created_at'] })
  draft = updateTableCommentDraft(draft, '事件')

  const compiled = compileStructureDraft(draft)
  assert.deepEqual(compiled.errors, [])
  assert.deepEqual(compiled.operations.map(entry => entry.operation.kind), [
    'createTable', 'addConstraint', 'addIndex', 'columnComment', 'comment',
  ])
  assert.equal(compiled.operations[0].operation.columns[0].comment, undefined)
  assert.equal(compiled.operations[0].operation.columns[1].nullable, false)
})

test('renaming and dropping new fields keeps new indexes and constraints in sync', () => {
  let draft = updateTableNameDraft(createDraft(''), 'coupons')
  draft = updateColumnDraft(draft, 'new-col-1', { name: 'code' })
  assert.deepEqual(draft.constraints.find(item => item.type === 'primary')?.columns, ['code'])

  const index = addIndexDraft(draft)
  draft = updateIndexDraft(index.draft, index.key, { name: 'idx_created_at', unique: false, columns: ['created_at', 'code'] })
  const unique = addConstraintDraft(draft, 'unique', 'created_at')
  draft = updateConstraintDraft(unique.draft, unique.key, { name: 'uq_created_at', columns: ['created_at'] })

  draft = dropColumnDraft(draft, 'new-col-2')
  assert.equal(draft.columns.some(column => column.name === 'created_at'), false)
  assert.deepEqual(draft.indexes.find(item => item.name === 'idx_created_at')?.columns, ['code'])
  assert.equal(draft.constraints.some(item => item.name === 'uq_created_at'), false)
  const compiled = compileStructureDraft(draft)
  assert.deepEqual(compiled.errors, [])
  assert.deepEqual(compiled.operations[0].operation.primary, ['code'])
})

test('create validation reports duplicate columns, empty fields and 100-field limit', () => {
  let draft = createDraft('coupons')
  const added = addColumnDraft(draft)
  draft = updateColumnDraft(added.draft, added.key, { name: 'id', type: 'INT' })
  assert.ok(structureErrors(draft).some(error => /字段「id」已存在/.test(error)))

  draft = createDraft('coupons')
  draft = dropColumnDraft(draft, 'new-col-1')
  draft = dropColumnDraft(draft, 'new-col-2')
  assert.deepEqual(structureErrors(draft), ['至少添加一个字段。'])

  draft = createDraft('coupons')
  for (let i = 0; i < 99; i += 1) {
    const next = addColumnDraft(draft)
    draft = updateColumnDraft(next.draft, next.key, { name: `extra_${i}`, type: 'INT' })
  }
  assert.ok(structureErrors(draft).includes('一次最多创建 100 个字段。'))
})

test('only one primary constraint is allowed and PRIMARY stays reserved for it', () => {
  let draft = createDraft('coupons')
  const unique = addConstraintDraft(draft, 'unique', 'created_at')
  draft = updateConstraintDraft(unique.draft, unique.key, { name: 'PRIMARY' })
  assert.ok(structureErrors(draft).includes('索引或约束「PRIMARY」已存在。'))

  const second = addConstraintDraft(createDraft('coupons'), 'unique', 'created_at')
  draft = updateConstraintDraft(second.draft, second.key, { name: 'pk_created_at', type: 'primary' })
  assert.ok(structureErrors(draft).includes('只能定义一个主键约束。'))
})

test('create compilation enforces the twenty-step limit', () => {
  let draft = updateTableNameDraft(createDraft('', 'sqlserver'), 'wide')
  for (let i = 0; i < 20; i += 1) {
    const added = addColumnDraft(draft)
    draft = updateColumnDraft(added.draft, added.key, { name: `extra_${i}`, type: 'int', comment: `备注${i}` })
  }
  const compiled = compileStructureDraft(draft)
  assert.ok(compiled.errors.some(error => /最多预览 20 个结构变更步骤/.test(error)))
  assert.deepEqual(compiled.operations, [])
})

test('create draft ignores edit-only revert and drop helpers for seeded columns', () => {
  const draft = createDraft('coupons')
  const dropped = dropColumnDraft(draft, 'new-col-2')
  assert.equal(dropped.columns.length, 1)
  assert.equal(dropped.columns[0].name, 'id')
  const withIndex = addIndexDraft(draft)
  const cleaned = dropIndexDraft(withIndex.draft, withIndex.key)
  assert.equal(cleaned.indexes.length, 0)
  const withConstraint = addConstraintDraft(draft, 'unique', 'created_at')
  const cleanedConstraint = dropConstraintDraft(withConstraint.draft, withConstraint.key)
  assert.equal(cleanedConstraint.constraints.length, 1)
})