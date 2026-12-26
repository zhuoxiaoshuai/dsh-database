import test from 'node:test'
import assert from 'node:assert/strict'
import { createDdlPlan } from '../../../src/host/ddl-plan.mjs'
import { MaintenancePlans } from '../../../src/host/maintenance-plans.mjs'

function mysqlMetadata(overrides = {}) {
  return {
    columns: [
      { name: 'id', type: 'BIGINT', extra: 'auto_increment', defaultValue: null },
      { name: 'name', type: 'VARCHAR(64)', extra: '', defaultValue: 'old' },
      { name: 'updated_at', type: 'TIMESTAMP', extra: 'DEFAULT_GENERATED on update CURRENT_TIMESTAMP', defaultValue: 'CURRENT_TIMESTAMP' },
    ],
    indexes: { status: 'actual', values: [{ name: 'idx_name', columns: ['name'] }] },
    constraints: { status: 'actual', values: [{ name: 'PRIMARY', type: 'primary', columns: ['id'] }] },
    ...overrides,
  }
}

test('mysql modify column can set, express and clear defaults without losing identity attributes', () => {
  const metadata = mysqlMetadata()
  const set = createDdlPlan('mysql', 'db', 'orders', [
    { kind: 'modifyColumn', column: { name: 'name', type: 'VARCHAR(64)', nullable: false, default: 'guest' } },
  ], metadata)
  assert.match(set.steps[0].sql, /DEFAULT 'guest'/)

  const expression = createDdlPlan('mysql', 'db', 'orders', [
    { kind: 'modifyColumn', column: { name: 'updated_at', type: 'TIMESTAMP', nullable: false, default: 'CURRENT_TIMESTAMP', defaultExpression: true, comment: '' } },
  ], metadata)
  assert.match(expression.steps[0].sql, /DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP/)

  const clear = createDdlPlan('mysql', 'db', 'orders', [
    { kind: 'modifyColumn', column: { name: 'name', type: 'VARCHAR(64)', nullable: true, default: null } },
  ], metadata)
  assert.doesNotMatch(clear.steps[0].sql, /DEFAULT/)

  const invalid = () => createDdlPlan('mysql', 'db', 'orders', [
    { kind: 'modifyColumn', column: { name: 'name', type: 'VARCHAR(64)', nullable: true, default: 'NOW(); DROP TABLE x', defaultExpression: true } },
  ], metadata)
  assert.throws(invalid, /默认值表达式尚未验证/)
})

test('mysql extra edits add or remove auto_increment and on update attributes', () => {
  const metadata = mysqlMetadata()
  const remove = createDdlPlan('mysql', 'db', 'orders', [
    { kind: 'modifyColumn', column: { name: 'id', type: 'BIGINT', nullable: false, extra: '' } },
  ], metadata)
  assert.doesNotMatch(remove.steps[0].sql, /AUTO_INCREMENT/)

  const addOnUpdate = createDdlPlan('mysql', 'db', 'orders', [
    { kind: 'modifyColumn', column: { name: 'name', type: 'VARCHAR(64)', nullable: false, extra: 'on update CURRENT_TIMESTAMP', comment: '' } },
  ], metadata)
  assert.match(addOnUpdate.steps[0].sql, /ON UPDATE CURRENT_TIMESTAMP/)

  assert.throws(() => createDdlPlan('mysql', 'db', 'orders', [
    { kind: 'modifyColumn', column: { name: 'name', type: 'VARCHAR(64)', nullable: true, extra: 'invisible' } },
  ], metadata), /额外属性尚未验证/)
})

test('postgresql default set, expression and drop compile into alter column commands', () => {
  const metadata = {
    columns: [{ name: 'age', type: 'integer', defaultValue: 0 }],
    indexes: { status: 'actual', values: [] },
    constraints: { status: 'actual', values: [] },
  }
  const set = createDdlPlan('postgresql', 'public', 'users', [
    { kind: 'modifyColumn', column: { name: 'age', type: 'integer', nullable: true, default: 18 } },
  ], metadata)
  assert.match(set.steps[0].sql, /ALTER COLUMN "age" SET DEFAULT '18'/)

  const expression = createDdlPlan('postgresql', 'public', 'users', [
    { kind: 'modifyColumn', column: { name: 'age', type: 'integer', nullable: true, default: 'CURRENT_TIMESTAMP', defaultExpression: true } },
  ], metadata)
  assert.match(expression.steps[0].sql, /SET DEFAULT CURRENT_TIMESTAMP/)

  const drop = createDdlPlan('postgresql', 'public', 'users', [
    { kind: 'modifyColumn', column: { name: 'age', type: 'integer', nullable: true, default: null } },
  ], metadata)
  assert.match(drop.steps[0].sql, /ALTER COLUMN "age" DROP DEFAULT/)
})

test('sqlserver modify column rejects defaults and non-mysql extras', () => {
  const metadata = {
    columns: [{ name: 'age', type: 'INT', defaultValue: 0 }],
    indexes: { status: 'actual', values: [] },
    constraints: { status: 'actual', values: [] },
  }
  const ok = createDdlPlan('sqlserver', 'dbo', 'users', [
    { kind: 'modifyColumn', column: { name: 'age', type: 'INT', nullable: false } },
  ], metadata)
  assert.match(ok.steps[0].sql, /ALTER COLUMN \[age\] INT NOT NULL/)
  assert.throws(() => createDdlPlan('sqlserver', 'dbo', 'users', [
    { kind: 'modifyColumn', column: { name: 'age', type: 'INT', nullable: true, extra: 'auto_increment' } },
  ], metadata), /不支持额外字段属性/)
})

test('column rename compiles per dialect and then modifies the new name', () => {
  const mysql = createDdlPlan('mysql', 'db', 'orders', [
    { kind: 'renameColumn', name: 'name', rename: 'display_name' },
    { kind: 'modifyColumn', column: { name: 'display_name', type: 'VARCHAR(128)', nullable: true, comment: '' } },
  ], mysqlMetadata())
  assert.deepEqual(mysql.steps.map(step => step.sql), [
    'ALTER TABLE `db`.`orders` RENAME COLUMN `name` TO `display_name`',
    'ALTER TABLE `db`.`orders` MODIFY COLUMN `display_name` VARCHAR(128) NULL COMMENT \'\'',
  ])

  const sqlserver = createDdlPlan('sqlserver', 'dbo', 'users', [
    { kind: 'renameColumn', name: 'age', rename: 'years' },
  ], { columns: [{ name: 'age', type: 'INT', defaultValue: 0 }], indexes: { status: 'actual', values: [] }, constraints: { status: 'actual', values: [] } })
  assert.match(sqlserver.steps[0].sql, /sp_rename N'dbo\.users\.age', N'years', N'COLUMN'/)

  assert.throws(() => createDdlPlan('mysql', 'db', 'orders', [
    { kind: 'renameColumn', name: 'missing', rename: 'x' },
  ], mysqlMetadata()), /字段不存在或新名称已存在/)
  assert.throws(() => createDdlPlan('sqlite', 'main', 'orders', [
    { kind: 'renameColumn', name: 'name', rename: 'display_name' },
  ], mysqlMetadata()), /暂不支持修改字段名称/)
})

test('ddl consume requires typed target only for dropTable and truncateTable plans', () => {
  const plans = new MaintenancePlans()
  const metadata = {}
  const inline = plans.add({ kind: 'ddl', table: 'orders', destructive: true, operations: [{ kind: 'dropColumn', name: 'remark' }] }, metadata)
  assert.equal(plans.consume({ kind: 'execute', confirmed: true, id: inline.id }, true).plan.table, 'orders')

  const drop = plans.add({ kind: 'ddl', table: 'orders', destructive: true, operations: [{ kind: 'dropTable' }] }, metadata)
  assert.throws(() => plans.consume({ kind: 'execute', confirmed: true, id: drop.id }, true), /完整目标表名/)
  assert.equal(plans.consume({ kind: 'execute', confirmed: true, id: drop.id, targetName: 'orders' }, true).plan.table, 'orders')

  const truncate = plans.add({ kind: 'ddl', table: 'orders', destructive: true, operations: [{ kind: 'truncateTable' }] }, metadata)
  assert.throws(() => plans.consume({ kind: 'execute', confirmed: true, id: truncate.id }, true), /完整目标表名/)
  assert.equal(plans.consume({ kind: 'execute', confirmed: true, id: truncate.id, targetName: 'orders' }, true).plan.table, 'orders')
})