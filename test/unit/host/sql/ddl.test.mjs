import test from 'node:test'
import assert from 'node:assert/strict'
import { runDdlSteps } from '../../../../src/host/maintenance.mjs'
import { createDdlPlan } from '../../../../src/host/ddl-plan.mjs'
import { createHash } from 'node:crypto'

const executionMetadata = { columns: [{ name: 'id' }], indexes: {}, constraints: {} }
const revision = createHash('sha256').update(JSON.stringify(executionMetadata)).digest('hex')
const executionSteps = Array.from({ length: 3 }, (_, i) => ({ kind: 'comment', table: 'example', afterTable: 'example', sql: `step ${i}`, state: 'not-run' }))
const executionBase = { steps: executionSteps, revision, read: async () => executionMetadata, dependencies: async () => {}, peek: async () => [] }

const planMetadata = { columns: [{ name: 'id' }, { name: 'note' }] }

test('DDL preserves committed steps and stops after database rejection without retry', async () => {
  const calls = [], receipts = []
  const result = await runDdlSteps({ ...executionBase, progress: value => receipts.push(structuredClone(value)), execute: async sql => { calls.push(sql); if (sql === 'step 1') throw Object.assign(new Error('constraint violation'), { code: 'ORA-02293' }) } })
  assert.deepEqual(calls, ['step 0', 'step 1'])
  assert.deepEqual(result.steps.map(s => s.state), ['success', 'failed', 'not-run'])
  assert.equal(result.status, 'partial')
  assert.equal(receipts[0].steps[0].state, 'unknown', 'Emit uncertainty before sending SQL')
  assert.equal(executionSteps[0].state, 'not-run', 'Execution cannot mutate approval plan')
})

test('DDL committed command with failed reconciliation stays unknown even if later dictionary read succeeds', async () => {
  let reads = 0, executions = 0
  const result = await runDdlSteps({ ...executionBase, execute: async () => { executions++ }, read: async () => { if (++reads === 1) throw Object.assign(new Error('dictionary failure'), { code: 'ER_TABLEACCESS_DENIED_ERROR' }); return executionMetadata } })
  assert.equal(executions, 1)
  assert.deepEqual(result.steps.map(s => s.state), ['unknown', 'not-run', 'not-run'])
  assert.equal(result.status, 'unknown')
})

test('DDL disconnect and nonempty truncate reconciliation stop with unknown status', async () => {
  const disconnected = await runDdlSteps({ ...executionBase, execute: async () => { throw Object.assign(new Error('connection lost'), { code: 'ECONNRESET' }) } })
  assert.equal(disconnected.steps[0].state, 'unknown')
  const truncated = await runDdlSteps({ ...executionBase, steps: [{ ...executionSteps[0], kind: 'truncateTable' }, executionSteps[1]], execute: async () => {}, peek: async () => [[1]] })
  assert.deepEqual(truncated.steps.map(s => s.state), ['unknown', 'not-run'])
})

test('DDL refuses subsequent statement when external structure changes between steps', async () => {
  let reads = 0, executions = 0
  const result = await runDdlSteps({ ...executionBase, execute: async () => { executions++ }, read: async () => ++reads > 1 ? { ...executionMetadata, columns: [...executionMetadata.columns, { name: 'external' }] } : executionMetadata })
  assert.equal(executions, 1)
  assert.deepEqual(result.steps.map(s => s.state), ['success', 'failed', 'not-run'])
})

test('DDL serial plan follows table renames and marks data-loss operations', () => {
  const plan = createDdlPlan('mysql', 'business', 'records', [{ kind: 'renameTable', name: 'renamed' }, { kind: 'addColumn', column: { name: 'amount', type: 'DECIMAL(20,4)', nullable: true } }, { kind: 'dropColumn', name: 'note' }], planMetadata)
  assert.ok(plan.steps[1].sql.includes('`business`.`renamed`')); assert.equal(plan.destructive, true); assert.equal(plan.steps.length, 3)
})

test('DDL rejects arbitrary statements in types, checks, sort-like identifiers and step overflow', () => {
  for (const ops of [[{ kind: 'addColumn', column: { name: 'x', type: 'INT); DROP DATABASE business;--' } }], [{ kind: 'dropDatabase' }], Array.from({ length: 21 }, () => ({ kind: 'comment', comment: 'x' })), [{ kind: 'addConstraint', name: 'x', type: 'check', check: { column: 'id', operator: 'gt', value: '0 OR 1=1' } }]]) assert.throws(() => createDdlPlan('mysql', 'business', 'records', ops, planMetadata))
})

test('destructive DDL never adds CASCADE or PURGE; literal text stays quoted for both MySQL modes', () => {
  for (const dialect of ['mysql', 'oracle']) { const plan = createDdlPlan(dialect, 'business', 'records', [{ kind: 'truncateTable' }, { kind: 'dropTable' }], planMetadata); assert.ok(!/CASCADE|PURGE/.test(plan.steps.map(s => s.sql).join(' '))); assert.equal(plan.destructive, true) }
  for (const mode of ['', 'NO_BACKSLASH_ESCAPES']) assert.ok(createDdlPlan('mysql', 'business', 'records', [{ kind: 'comment', comment: "hello\\'world" }], planMetadata, mode).steps[0].sql.endsWith("world'"))
})

test('DDL refuses index and constraint changes when Oracle dictionary sections are partial', () => {
  const partialIndexes = { ...planMetadata, indexes: { status: 'partial', truncated: true, values: [] } }
  const partialConstraints = { ...planMetadata, constraints: { status: 'partial', truncated: true, values: [] } }
  assert.throws(() => createDdlPlan('oracle', 'APP', 'RECORDS', [{ kind: 'addIndex', name: 'IX_NEW', columns: ['id'] }], partialIndexes), /索引.*不完整/)
  assert.throws(() => createDdlPlan('oracle', 'APP', 'RECORDS', [{ kind: 'dropIndex', name: 'IX_OLD' }], partialIndexes), /索引.*不完整/)
  assert.throws(() => createDdlPlan('oracle', 'APP', 'RECORDS', [{ kind: 'addConstraint', name: 'CK_NEW', type: 'check', check: { column: 'id', operator: 'gt', value: '0' } }], partialConstraints), /约束.*不完整/)
  assert.throws(() => createDdlPlan('oracle', 'APP', 'RECORDS', [{ kind: 'dropConstraint', name: 'CK_OLD' }], partialConstraints), /约束.*不完整/)
})

test('column alteration statements come from dialect hooks and keep the existing text', () => {
  const modify = (dialect, type) => createDdlPlan(dialect, 'business', 'records', [{ kind: 'modifyColumn', column: { name: 'note', type, nullable: true } }], planMetadata).steps[0].sql
  assert.equal(modify('mysql', 'TEXT'), 'ALTER TABLE `business`.`records` MODIFY COLUMN `note` TEXT NULL')
  assert.equal(modify('oracle', 'VARCHAR2(10)'), 'ALTER TABLE "business"."records" MODIFY ("note" VARCHAR2(10) NULL)')

  const comment = (dialect, text) => createDdlPlan(dialect, 'business', 'records', [{ kind: 'columnComment', name: 'note', comment: text }], planMetadata).steps[0].sql
  assert.equal(comment('oracle', '说明'), `COMMENT ON COLUMN "business"."records"."note" IS '说明'`)
  // MySQL 的字段注释只能内联在列定义里，独立语句必须明确拒绝。
  assert.throws(() => comment('mysql', '说明'), /不支持独立的字段注释语句/)
})
