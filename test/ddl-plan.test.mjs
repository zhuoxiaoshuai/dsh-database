import test from 'node:test'
import assert from 'node:assert/strict'
import { createDdlPlan } from '../src/host/ddl-plan.mjs'
const metadata = { columns: [{ name: 'id' }, { name: 'note' }] }
test('DDL serial plan follows table renames and marks data-loss operations', () => {
  const plan = createDdlPlan('mysql', 'business', 'records', [{ kind: 'renameTable', name: 'renamed' }, { kind: 'addColumn', column: { name: 'amount', type: 'DECIMAL(20,4)', nullable: true } }, { kind: 'dropColumn', name: 'note' }], metadata)
  assert.ok(plan.steps[1].sql.includes('`business`.`renamed`')); assert.equal(plan.destructive, true); assert.equal(plan.steps.length, 3)
})
test('DDL rejects arbitrary statements in types, checks, sort-like identifiers and step overflow', () => {
  for (const ops of [[{ kind: 'addColumn', column: { name: 'x', type: 'INT); DROP DATABASE business;--' } }], [{ kind: 'dropDatabase' }], Array.from({ length: 21 }, () => ({ kind: 'comment', comment: 'x' })), [{ kind: 'addConstraint', name: 'x', type: 'check', check: { column: 'id', operator: 'gt', value: '0 OR 1=1' } }]]) assert.throws(() => createDdlPlan('mysql', 'business', 'records', ops, metadata))
})
test('destructive DDL never adds CASCADE or PURGE; literal text stays quoted for both MySQL modes', () => {
  for (const dialect of ['mysql', 'oracle']) { const plan = createDdlPlan(dialect, 'business', 'records', [{ kind: 'truncateTable' }, { kind: 'dropTable' }], metadata); assert.ok(!/CASCADE|PURGE/.test(plan.steps.map(s => s.sql).join(' '))); assert.equal(plan.destructive, true) }
  for (const mode of ['', 'NO_BACKSLASH_ESCAPES']) assert.ok(createDdlPlan('mysql', 'business', 'records', [{ kind: 'comment', comment: "hello\\'world" }], metadata, mode).steps[0].sql.endsWith("world'"))
})

test('DDL refuses index and constraint changes when Oracle dictionary sections are partial', () => {
  const partialIndexes = { ...metadata, indexes: { status: 'partial', truncated: true, values: [] } }
  const partialConstraints = { ...metadata, constraints: { status: 'partial', truncated: true, values: [] } }
  assert.throws(() => createDdlPlan('oracle', 'APP', 'RECORDS', [{ kind: 'addIndex', name: 'IX_NEW', columns: ['id'] }], partialIndexes), /索引.*不完整/)
  assert.throws(() => createDdlPlan('oracle', 'APP', 'RECORDS', [{ kind: 'dropIndex', name: 'IX_OLD' }], partialIndexes), /索引.*不完整/)
  assert.throws(() => createDdlPlan('oracle', 'APP', 'RECORDS', [{ kind: 'addConstraint', name: 'CK_NEW', type: 'check', check: { column: 'id', operator: 'gt', value: '0' } }], partialConstraints), /约束.*不完整/)
  assert.throws(() => createDdlPlan('oracle', 'APP', 'RECORDS', [{ kind: 'dropConstraint', name: 'CK_OLD' }], partialConstraints), /约束.*不完整/)
})

test('column alteration statements come from dialect hooks and keep the existing text', () => {
  const modify = (dialect, type) => createDdlPlan(dialect, 'business', 'records', [{ kind: 'modifyColumn', column: { name: 'note', type, nullable: true } }], metadata).steps[0].sql
  assert.equal(modify('mysql', 'TEXT'), 'ALTER TABLE `business`.`records` MODIFY COLUMN `note` TEXT NULL')
  assert.equal(modify('oracle', 'VARCHAR2(10)'), 'ALTER TABLE "business"."records" MODIFY ("note" VARCHAR2(10) NULL)')

  const comment = (dialect, text) => createDdlPlan(dialect, 'business', 'records', [{ kind: 'columnComment', name: 'note', comment: text }], metadata).steps[0].sql
  assert.equal(comment('oracle', '说明'), `COMMENT ON COLUMN "business"."records"."note" IS '说明'`)
  // MySQL 的字段注释只能内联在列定义里，独立语句必须明确拒绝。
  assert.throws(() => comment('mysql', '说明'), /不支持独立的字段注释语句/)
})
