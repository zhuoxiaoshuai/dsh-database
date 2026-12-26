import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildDumpChunk, buildDumpSelect, dumpLiteral, dumpQuoteIdent, dumpQuoteString,
  generateDumpDdl, isLargeDumpValue, resolveDumpDefinition,
} from '../../../../src/host/data-sources/dump-common.mjs'

test('identifiers and strings follow each dialect quoting rules', () => {
  assert.equal(dumpQuoteIdent('mysql', 'a`b'), '`a``b`')
  assert.equal(dumpQuoteIdent('oracle', 'a"b'), '"a""b"')
  assert.equal(dumpQuoteIdent('sqlserver', 'a]b'), '[a]]b]')
  assert.equal(dumpQuoteString('mysql', "a'b\\c\n"), "'a''b\\\\c\\n'")
  assert.equal(dumpQuoteString('postgresql', "a'b"), "'a''b'")
  assert.equal(dumpQuoteString('sqlserver', "a'b"), "N'a''b'")
})

test('raw values convert to executable literals per dialect', () => {
  assert.equal(dumpLiteral('mysql', null), 'NULL')
  assert.equal(dumpLiteral('mysql', 42), '42')
  assert.equal(dumpLiteral('mysql', 12n), '12')
  assert.equal(dumpLiteral('mysql', true), 'TRUE')
  assert.equal(dumpLiteral('sqlserver', true), '1')
  assert.equal(dumpLiteral('mysql', new Uint8Array([0xAB, 0x01])), "X'ab01'")
  assert.equal(dumpLiteral('postgresql', new Uint8Array([0xAB, 0x01])), "'\\xab01'::bytea")
  assert.equal(dumpLiteral('oracle', new Uint8Array([0xAB])), "HEXTORAW('ab')")
  assert.equal(dumpLiteral('sqlserver', new Uint8Array([0xAB])), '0xab')
  assert.equal(dumpLiteral('oracle', '2026-12-18 10:00:00.123456000 AD', 'DATE'), "TO_DATE('2026-12-18 10:00:00', 'YYYY-MM-DD HH24:MI:SS')")
  assert.match(dumpLiteral('oracle', '2026-12-18 10:00:00.500000000 AD', 'TIMESTAMP(6)'), /^TO_TIMESTAMP\('2026-12-18 10:00:00\.500000000'/)
  assert.equal(dumpLiteral('postgresql', '{"a":1}'), `'{"a":1}'`)
  assert.equal(dumpLiteral('mysql', { a: 1 }), `'{"a":1}'`)
  const date = new Date(2026, 11, 18, 9, 8, 7, 5)
  assert.equal(dumpLiteral('mysql', date), "'2026-12-18 09:08:07.005'")
})

test('select statements page by primary key and use dialect-specific syntax', () => {
  assert.equal(buildDumpSelect('mysql', { schema: 'shop', table: 't', columns: ['id', 'name'], primaryKeys: ['id'], offset: 0, limit: 11 }), 'SELECT `id`, `name` FROM `shop`.`t` ORDER BY `id` LIMIT 11 OFFSET 0')
  assert.equal(buildDumpSelect('oracle', { schema: 'HR', table: 'T', columns: ['ID'], primaryKeys: ['ID'], offset: 500, limit: 501 }), 'SELECT "ID" FROM "HR"."T" ORDER BY "ID" OFFSET 500 ROWS FETCH NEXT 501 ROWS ONLY')
  assert.equal(buildDumpSelect('sqlserver', { schema: 'dbo', table: 't', columns: ['id'], offset: 0, limit: 501 }), 'SELECT [id] FROM [dbo].[t] ORDER BY (SELECT NULL) OFFSET 0 ROWS FETCH NEXT 501 ROWS ONLY')
  assert.equal(buildDumpSelect('sqlite', { schema: 'main', table: 't', columns: ['id'], offset: 0, limit: 5 }), 'SELECT "id" FROM "t" LIMIT 5 OFFSET 0')
})

test('chunk renders structure on first block, multi-row inserts by default and single-row for Oracle', () => {
  const base = {
    dialect: 'mysql', schema: 'shop', table: 't', columns: ['id', 'name'], columnTypes: ['int', 'varchar'],
    primaryKeys: ['id'], definition: 'CREATE TABLE `t` (`id` int, `name` varchar(20));', options: { structure: true, data: true, multiRow: true, dropTable: true, skipLarge: true },
    rows: [[1, 'a'], [2, "b'c"]], offset: 0, hasMore: false, includeStructure: true,
  }
  const chunk = buildDumpChunk(base)
  assert.match(chunk.sql, /^DROP TABLE IF EXISTS `shop`\.`t`;\nCREATE TABLE `t`/)
  assert.match(chunk.sql, /INSERT INTO `shop`\.`t` \(`id`, `name`\) VALUES\n  \(1, 'a'\),\n  \(2, 'b''c'\);/)
  assert.equal(chunk.rowsWritten, 2)
  assert.equal(chunk.done, true)
  const oracle = buildDumpChunk({ ...base, dialect: 'oracle', schema: 'HR', table: 'T', columns: ['ID', 'NAME'], primaryKeys: ['ID'], options: { ...base.options, multiRow: true } })
  assert.match(oracle.sql, /INSERT INTO "HR"\."T" \("ID", "NAME"\) VALUES \(1, 'a'\);/)
  assert.doesNotMatch(oracle.sql, /VALUES\n/)
})

test('large values skip the row when enabled and chunk stops before exceeding its budget', () => {
  const big = 'x'.repeat(300 * 1024)
  assert.equal(isLargeDumpValue(big), true)
  const base = {
    dialect: 'mysql', schema: 'shop', table: 't', columns: ['id', 'body'], columnTypes: ['int', 'text'],
    definition: '', options: { structure: false, data: true, multiRow: true, dropTable: true, skipLarge: true },
    rows: [[1, 'small'], [2, big]], offset: 0, hasMore: false, includeStructure: false,
  }
  const skipped = buildDumpChunk(base)
  assert.equal(skipped.rowsWritten, 1)
  assert.equal(skipped.skippedLarge, 1)
  assert.equal(skipped.rowsRead, 2)
  assert.match(skipped.warning, /超过 256 KiB/)
  const rows = Array.from({ length: 30 }, (_, index) => [index, 'y'.repeat(30 * 1024)])
  const capped = buildDumpChunk({ ...base, rows, hasMore: true })
  assert.equal(capped.done, false)
  assert.ok(capped.rowsRead > 0 && capped.rowsRead < 30)
  assert.equal(capped.nextOffset, capped.rowsRead)
  assert.ok(Buffer.byteLength(capped.sql) <= 512 * 1024 + 1024)
})

test('structure-only chunk has no inserts and is complete immediately', () => {
  const chunk = buildDumpChunk({
    dialect: 'postgresql', schema: 'public', table: 't', columns: ['id'], definition: 'CREATE TABLE public.t (id int);',
    options: { structure: true, data: false, multiRow: true, dropTable: false, skipLarge: true }, rows: [], offset: 0, hasMore: false, includeStructure: true,
  })
  assert.equal(chunk.sql, 'CREATE TABLE public.t (id int);\n\n')
  assert.equal(chunk.done, true)
  assert.equal(chunk.rowsWritten, 0)
})

test('definition falls back to metadata-generated DDL when catalog has no text', () => {
  const columns = [
    { name: 'id', type: 'int4', nullable: false },
    { name: 'title', type: 'varchar', nullable: true, default: "'x'" },
  ]
  const resolved = resolveDumpDefinition('postgresql', 'public', 'posts', columns, ['id'], { status: 'unavailable' })
  assert.equal(resolved.kind, 'generated')
  assert.match(resolved.ddl, /CREATE TABLE "public"\."posts"/)
  assert.match(resolved.ddl, /"id" integer NOT NULL/)
  assert.match(resolved.ddl, /"title" character varying DEFAULT 'x'/)
  assert.match(resolved.ddl, /PRIMARY KEY \("id"\)/)
  const actual = resolveDumpDefinition('mysql', 'shop', 't', columns, [], { status: 'actual', values: [{ ddl: 'CREATE TABLE `t` (id int)' }] })
  assert.deepEqual(actual, { ddl: 'CREATE TABLE `t` (id int);', kind: 'actual' })
  assert.match(generateDumpDdl('sqlserver', 'dbo', 't', [{ name: 'id', type: 'int', nullable: false }], ['id']), /CREATE TABLE \[dbo\]\.\[t\]/)
})