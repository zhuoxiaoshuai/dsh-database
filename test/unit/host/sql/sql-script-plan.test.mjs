import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeMysqlDelimiters, planSqlScript } from '../../../../src/host/data-sources/sql-script-plan.mjs'

test('MySQL DELIMITER is normalized without shifting line numbers', async () => {
  const source = 'DELIMITER $$\nCREATE PROCEDURE p()\nBEGIN\n  SELECT 1;\nEND$$\nDELIMITER ;\nCALL p();\n'
  const normalized = normalizeMysqlDelimiters(source)
  assert.equal(normalized.directives, 2)
  assert.equal(normalized.sql.split('\n').length, source.split('\n').length)
  assert.match(normalized.sql, /END;\n/)
  assert.doesNotMatch(normalized.sql, /DELIMITER/i)
  assert.match(normalized.sql, /^\nCREATE PROCEDURE p\(\)/)
  const plan = await planSqlScript('mysql', { sql: source })
  assert.equal(plan.issues.length, 0)
  assert.equal(plan.fallback, true)
  assert.equal(plan.lead, '预检完成 · 2 处 DELIMITER 已规范化')
  assert.equal(plan.units.length, 1)
})

test('MySQL ordinary script counts reads, writes and DDL with source line numbers', async () => {
  const plan = await planSqlScript('mysql', { sql: '\uFEFFSELECT 1;\nINSERT INTO t VALUES (1);\n\nCREATE TABLE t2 (id int);' })
  assert.deepEqual(plan.counts, { units: 3, read: 1, write: 1, ddl: 1 })
  assert.deepEqual(plan.units.map(unit => [unit.line, unit.kind]), [[1, 'read'], [2, 'write'], [4, 'ddl']])
  assert.equal(plan.lead, '预检完成 · 3 个执行单元')
  assert.equal(plan.sql.startsWith('SELECT'), true)
})

test('OceanBase MySQL shares MySQL planning but uses its own lead', async () => {
  const plan = await planSqlScript('oceanbase-mysql', { sql: 'SELECT 1; UPDATE t SET a = 1;' })
  assert.equal(plan.counts.write, 1)
  assert.equal(plan.lead, '预检完成 · 按 MySQL 规则拆分')
})

test('MySQL unclosed string and read-only writes block execution', async () => {
  const unclosed = await planSqlScript('mysql', { sql: "SELECT 'unterminated;\nSELECT 2;" })
  assert.equal(unclosed.issues[0].code, 'unclosed')
  assert.match(unclosed.lead, /^预检未通过 · 第 1 行/)
  const readOnly = await planSqlScript('postgresql', { sql: 'SELECT 1; DELETE FROM t;', readOnly: true })
  assert.equal(readOnly.issues.at(-1).code, 'readonly')
  assert.equal(readOnly.lead, '预检未通过 · 只读连接')
})

test('Oracle keeps PL/SQL blocks whole and reports block count', async () => {
  const source = 'CREATE TABLE t (id NUMBER);\nCREATE OR REPLACE PROCEDURE p AS\nBEGIN\n  NULL;\nEND;\n/\nBEGIN\n  p;\nEND;\n/'
  const plan = await planSqlScript('oracle', { sql: source })
  assert.equal(plan.issues.length, 0)
  assert.equal(plan.units.length, 3)
  assert.equal(plan.units[1].line, 2)
  assert.match(plan.units[1].sql, /PROCEDURE p/)
  assert.equal(plan.lead, '预检完成 · 2 个 PL/SQL 块')
  assert.equal(plan.transaction, 'whole')
})

test('Oracle blocks SQL*Plus directives and substitution variables but ignores literals', async () => {
  const source = "SET SERVEROUTPUT ON\nSELECT '&not_a_var' FROM dual;\nSELECT * FROM t WHERE id = &id;\n@other.sql"
  const plan = await planSqlScript('oracle', { sql: source })
  assert.deepEqual(plan.issues.map(issue => [issue.code, issue.line]), [['sqlplus', 1], ['substitution', 3], ['sqlplus', 4]])
  assert.equal(plan.lead, '预检未通过 · 第 1 行 SET')
  assert.equal(plan.issues[2].text, '@other.sql')
})

test('OceanBase Oracle follows Oracle planning', async () => {
  const plan = await planSqlScript('oceanbase-oracle', { sql: 'CREATE TABLE t (id NUMBER);\nINSERT INTO t VALUES (1);' })
  assert.equal(plan.counts.units, 2)
  assert.equal(plan.lead, '预检完成 · 按 Oracle 规则拆分')
})

test('PostgreSQL splits dollar-quoted bodies and blocks psql meta commands and COPY FROM STDIN', async () => {
  const clean = await planSqlScript('postgresql', { sql: 'CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RETURN 1; END; $$;\nSELECT f();' })
  assert.equal(clean.issues.length, 0)
  assert.equal(clean.units.length, 2)
  assert.equal(clean.units[1].line, 2)
  const blocked = await planSqlScript('postgresql', { sql: 'SELECT 1;\n\\copy t from stdin\nCOPY t FROM STDIN;\nSELECT 2;' })
  assert.deepEqual(blocked.issues.map(issue => [issue.code, issue.line]), [['meta', 2], ['copy-stdin', 3]])
  assert.equal(blocked.lead, '预检未通过 · 第 2 行 \\copy')
})

test('SQL Server splits on GO lines and ignores GO inside literals', async () => {
  const plan = await planSqlScript('sqlserver', { sql: "SELECT 'GO\n' AS x;\nGO\nCREATE TABLE t (id int);\nGO 2\nINSERT INTO t VALUES (1);" })
  assert.equal(plan.issues.length, 0)
  assert.equal(plan.units.length, 3)
  assert.deepEqual(plan.units.map(unit => unit.line), [1, 4, 6])
  assert.equal(plan.lead, '预检完成 · 3 个 GO 批次')
})

test('SQLite keeps trigger bodies whole and reports the fixed target', async () => {
  const trigger = 'CREATE TABLE orders (id INTEGER, updated_at TEXT);\nCREATE TRIGGER trg AFTER UPDATE ON orders BEGIN\n  UPDATE orders SET updated_at = 1 WHERE id = NEW.id;\nEND;\nINSERT INTO orders (id) VALUES (1);'
  const plan = await planSqlScript('sqlite', { sql: trigger })
  assert.equal(plan.issues.length, 0)
  assert.equal(plan.units.length, 3)
  assert.match(plan.units[1].sql, /CREATE TRIGGER [\s\S]*END/)
  assert.equal(plan.lead, '预检完成 · 目标 main（固定）')
})

test('non-SQL dialects and empty scripts are rejected', async () => {
  await assert.rejects(() => planSqlScript('redis', { sql: 'GET a' }), /不支持 SQL 脚本/)
  await assert.rejects(() => planSqlScript('mysql', { sql: '   \n ' }), /内容为空/)
})