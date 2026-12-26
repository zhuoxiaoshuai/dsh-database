import test from 'node:test'
import assert from 'node:assert/strict'
import { batchNeedsCommit, executeDml, executeSelect, executeSql } from '../../../../src/host/query.mjs'
import { emptySharedQuery } from '../../../support/shared-query.mjs'
import { format } from 'sql-formatter'
import { EditorState, EditorSelection } from '@codemirror/state'
import { history, undo, redo } from '@codemirror/commands'
import { parseSqlFormatRange, prepareSqlFormat } from '../../../../src/shared/sql-format.ts'
import { captureSqlEditorFormat, sqlFormatEdit, sqlFormatTransaction } from '../../../../src/client/sql/editor-format.ts'
import { hasUserTextChange } from '../../../../src/client/workspace/parts/hooks/editor-host.ts'
import { validateBrowserFormat } from '../../../../src/host/sql-browser-request.ts'
import { SQL_FIELD_MAX_LENGTH } from '../../../../src/shared/limits.ts'
import { sameSqlExperience } from '../../../../src/shared/sql-experience.ts'
import { sqlKnowledgeProvider } from '../../../../src/host/data-sources/sql-knowledge.ts'
import { sqlReceiptSteps } from '../../../../src/shared/sql-receipts.ts'
import { createSqlBatch, runSqlBatch } from '../../../../src/shared/sql-batch.ts'
import { clipResultPreview } from '../../../../src/shared/execution.ts'
import { preferLiveGrid } from '../../../../src/shared/query-sync.ts'
import { sqlModel } from '../../../../src/host/sql-operation.ts'
import { createReadonlyQueryPool } from '../../../../src/host/query-pool.mjs'
import { appendManualRow, MANUAL_READ_MAX_BYTES } from '../../../../src/host/data-sources/result-budget.mjs'
import { archiveResultSet } from '../../../../src/client/sql/result-sets.ts'
import { annotateSqlResult, singleTableFromOrigins } from '../../../../src/host/sql-result-source.mjs'
import { isExplainSql, unwrapExplainSql, wrapExplainSql } from '../../../../src/shared/sql-text.ts'

// ---- sql-execution.test.mjs ----
{
function fakeOracleSelectPool(total) {
  const values = Array.from({ length: total }, (_, index) => ['v' + index])
  const db = {
    execute: async () => {
      let offset = 0
      return {
        metaData: [{ name: 'V', dbTypeName: 'VARCHAR2' }],
        resultSet: {
          getRows: async count => { const page = values.slice(offset, offset + count); offset += page.length; return page },
          close: async () => {},
        },
      }
    },
  }
  return { acquire: async () => ({ connection: db, release: async () => {}, discard: async () => {} }) }
}

test('should only require a commit when the manual batch contains a write statement', () => {
  // 只读批次的收尾提交失败不能改写结果状态；写入批次仍必须提交。
  assert.equal(batchNeedsCommit(['SELECT 1']), false)
  assert.equal(batchNeedsCommit(['SHOW TABLES', 'EXPLAIN SELECT 1']), false)
  assert.equal(batchNeedsCommit(['SELECT 1', 'UPDATE t SET x = 1']), true)
  assert.equal(batchNeedsCommit(['CREATE TABLE t (id INT)']), true)
})

test('should cap the default query at 500 rows and truncate oversized limits when rows exceed the cap', async () => {
  const input = { sql: 'SELECT V FROM T', schema: 'HR' }
  const extras = { authorized: { kind: 'select', sql: input.sql }, pool: fakeOracleSelectPool(600) }
  const defaulted = await executeSelect(input, { dialect: 'oracle' }, undefined, extras)
  assert.equal(defaulted.rows.length, 500)
  assert.equal(defaulted.truncated, true)
  const oversized = await executeSelect({ ...input, limit: 1000 }, { dialect: 'oracle' }, undefined, extras)
  assert.equal(oversized.rows.length, 500)
  assert.equal(oversized.truncated, true)
  const small = await executeSelect({ ...input, limit: 7 }, { dialect: 'oracle' }, undefined, extras)
  assert.equal(small.rows.length, 7)
})

test('should refuse non-manual sql-page writes when the connection is read-only uat or pvt', async () => {
  for (const env of ['uat', 'pvt']) {
    await assert.rejects(
      executeDml({ sql: 'UPDATE t SET x = 1', schema: 'biz' }, { dialect: 'mysql', environment: env, identity: 'x' }, undefined),
      /只读/,
    )
  }
})

test('manual sql-page writes are allowed in sit/uat/pvt and fail fast without a real database', async () => {
  for (const env of ['sit', 'uat', 'pvt']) {
    await assert.rejects(
      executeSql({ sql: 'DELETE FROM t WHERE x = 1', schema: 'biz', lane: 'manual' }, { dialect: 'mysql', environment: env, host: '127.0.0.1', port: 1, username: 'u', password: 'p', identity: 'x' }, undefined),
      error => !/只读权限/.test(error.message),
    )
  }
})

test('should refuse sql-page writes when dialect is unknown', async () => {
  await assert.rejects(
    executeDml({ sql: 'UPDATE t SET x = 1', schema: 'biz' }, { dialect: 'mssql', environment: 'sit', identity: 'x' }, undefined),
    /方言/,
  )
})

test('should attempt connection for sit environment write and fail fast without a real database', async () => {
  await assert.rejects(
    executeDml({ sql: 'UPDATE t SET x = 1', schema: 'biz' }, { dialect: 'mysql', environment: 'sit', host: '127.0.0.1', port: 1, username: 'u', password: 'p', identity: 'x' }, undefined),
  )
})

test('readOnly lock refuses manual sql writes before any connection is opened', async () => {
  await assert.rejects(
    executeSql({ sql: 'UPDATE t SET x = 1', schema: 'biz', lane: 'manual' },
      { dialect: 'mysql', environment: 'sit', readOnly: true, host: '127.0.0.1', port: 1, username: 'u', password: 'p', identity: 'x' }, undefined),
    error => /只读锁/.test(error.message) && error.effect === 'none' && error.code === 'POLICY_DENIED',
  )
})

test('readOnly lock treats executable version comments as writes', async () => {
  await assert.rejects(
    executeSql({ sql: '/*!50000 UPDATE t SET x = 1 */ SELECT 1', lane: 'manual' },
      { dialect: 'mysql', environment: 'sit', readOnly: true, host: '127.0.0.1', port: 1, username: 'u', password: 'p', identity: 'x' }, undefined),
    error => /只读锁/.test(error.message) && error.effect === 'none',
  )
})

test('sqlTextWrites treats multi-statement scripts and EXPLAIN ANALYZE writes as writes', async () => {
  const { sqlTextWrites } = await import('../../../../src/shared/sql-text.ts')
  const cases = [
    ['SELECT 1; UPDATE t SET x = 1', 'mysql', true],
    ['SELECT 1; UPDATE t SET x = 1', 'oracle', true],
    ['SELECT 1; DELETE FROM t', 'mysql', true],
    ["SELECT ';' AS s", 'mysql', false],
    ['-- ;\nSELECT 1', 'mysql', false],
    ['/* ; */ SELECT 1', 'mysql', false],
    ['SELECT 1; -- trailing comment', 'mysql', false],
    ['SELECT 1; /* trailing comment */', 'mysql', false],
    ['EXPLAIN ANALYZE UPDATE t SET x = 1', 'mysql', true],
    ['EXPLAIN (ANALYZE, BUFFERS) UPDATE t SET x = 1', 'mysql', true],
    ['EXPLAIN SELECT 1', 'mysql', false],
    ['EXPLAIN ANALYZE SELECT 1', 'mysql', false],
    ['EXPLAIN FORMAT=JSON SELECT 1', 'mysql', false],
    ['EXPLAIN PLAN FOR UPDATE t SET x = 1', 'oracle', true],
    ['/*!50000 UPDATE t SET x = 1 */ SELECT 1', 'mysql', true],
    ['SELECT 1; /*!50000 UPDATE t SET x = 1 */', 'mysql', true],
    // SQLite：只读 PRAGMA 不写盘；带赋值或会写统计/页的 PRAGMA 按写入处理。
    ['PRAGMA table_info(books)', 'sqlite', false],
    ['PRAGMA main.table_info("books")', 'sqlite', false],
    ['PRAGMA journal_mode = WAL', 'sqlite', true],
    ['PRAGMA user_version=7', 'sqlite', true],
    ['PRAGMA wal_checkpoint', 'sqlite', true],
  ]
  for (const [sql, dialect, expected] of cases) {
    assert.equal(sqlTextWrites(sql, dialect), expected, `${sql} (${dialect})`)
  }
})

test('readOnly denial keeps the original message for environment-only rejections', async () => {
  await assert.rejects(
    executeDml({ sql: 'UPDATE t SET x = 1', schema: 'biz' }, { dialect: 'mysql', environment: 'uat', identity: 'x' }, undefined),
    error => error.message === '只读权限连接不能提交写入。',
  )
  await assert.rejects(
    executeDml({ sql: 'UPDATE t SET x = 1', schema: 'biz' }, { dialect: 'mysql', environment: 'sit', readOnly: true, identity: 'x' }, undefined),
    error => error.message === '只读连接不能提交写入。',
  )
})

test('readOnly lock keeps manual sql reads on the normal database path', async () => {
  await assert.rejects(
    executeSql({ sql: 'SELECT 1', lane: 'manual' },
      { dialect: 'mysql', environment: 'sit', readOnly: true, host: '127.0.0.1', port: 1, username: 'u', password: 'p', identity: 'x' }, undefined),
    error => !/只读锁/.test(error.message),
  )
})

test('readOnly lock refuses AI writes and keeps AI reads available', async () => {
  const { createSqlTextExecution } = await import('../../../../src/host/data-sources/sql-execution.ts')
  const execution = createSqlTextExecution('mysql')
  const binding = { id: 'c', name: 'c', dialect: 'mysql', environment: 'sit', database: 'biz', settings: { readOnly: true } }
  const write = execution.prepareText('UPDATE t SET x = 1', { schema: 'biz' }, { sourceKind: 'sql', entry: 'shared-query' })
  await assert.rejects(Promise.resolve().then(() => execution.authorize(write, 'ai', binding, { sourceKind: 'sql', entry: 'shared-query' })),
    error => /只读锁/.test(error.message) && error.effect === 'none' && error.code === 'POLICY_DENIED')
  const read = execution.prepareText('SELECT 1', { schema: 'biz' }, { sourceKind: 'sql', entry: 'shared-query' })
  const authorized = await execution.authorize(read, 'ai', binding, { sourceKind: 'sql', entry: 'shared-query' })
  assert.equal(authorized.queue, 'ai')
})

test('readOnly lock refuses query-lane DML before the dialect is resolved', async () => {
  await assert.rejects(
    executeDml({ sql: 'UPDATE t SET x = 1', schema: 'biz' }, { dialect: 'mysql', environment: 'sit', readOnly: true, identity: 'x' }, undefined),
    error => /只读/.test(error.message) && error.effect === 'none',
  )
})

test('postgres: AI writes hidden in a CTE or SELECT INTO are refused in read-only environments', async () => {
  const { createSqlTextExecution } = await import('../../../../src/host/data-sources/sql-execution.ts')
  const execution = createSqlTextExecution('postgresql')
  const binding = { id: 'c', name: 'c', dialect: 'postgresql', environment: 'uat', database: 'biz', settings: {} }
  const statements = [
    'WITH x AS (INSERT INTO orders (id) VALUES (1) RETURNING id) SELECT * FROM x',
    'WITH x AS (DELETE FROM orders RETURNING id) SELECT * FROM x',
    'SELECT * INTO orders_backup FROM orders',
  ]
  for (const sql of statements) {
    const prepared = execution.prepareText(sql, { schema: 'biz' }, { sourceKind: 'sql', entry: 'shared-query' })
    await assert.rejects(
      Promise.resolve().then(() => execution.authorize(prepared, 'ai', binding, { sourceKind: 'sql', entry: 'shared-query' })),
      error => /只读/.test(error.message) && error.effect === 'none' && error.code === 'POLICY_DENIED',
      sql,
    )
  }
})

test('postgres: readOnly lock refuses manual SELECT INTO before any connection is opened', async () => {
  const { createSqlTextExecution } = await import('../../../../src/host/data-sources/sql-execution.ts')
  const execution = createSqlTextExecution('postgresql')
  const binding = { id: 'c', name: 'c', dialect: 'postgresql', environment: 'sit', database: 'biz', settings: { readOnly: true } }
  const prepared = execution.prepareText('SELECT * INTO orders_backup FROM orders', { schema: 'biz' }, { sourceKind: 'sql', entry: 'manual-query' })
  await assert.rejects(
    Promise.resolve().then(() => execution.authorize(prepared, 'user', binding, { sourceKind: 'sql', entry: 'manual-query' })),
    error => /只读锁/.test(error.message) && error.effect === 'none' && error.code === 'POLICY_DENIED',
  )
})

/** 构造带表级数据锁的 AI 执行绑定；settings 形状与连接保存链路一致。 */
function lockedBinding(tableLocks, extra = {}) {
  return { id: 'c', name: 'c', dialect: 'mysql', environment: 'sit', database: 'biz', settings: { tableLocks }, ...extra }
}

async function authorizeAi(sqlText, binding, options = {}) {
  const { createSqlTextExecution } = await import('../../../../src/host/data-sources/sql-execution.ts')
  const execution = createSqlTextExecution('mysql')
  const prepared = execution.prepareText(sqlText, { schema: 'biz' }, { sourceKind: 'sql', entry: 'shared-query', ...options })
  return execution.authorize(prepared, 'ai', binding, { sourceKind: 'sql', entry: 'shared-query', ...options })
}

test('should deny AI reads when a deny lock matches the table', async () => {
  const binding = lockedBinding([{ table: 'users', action: 'deny' }])
  await assert.rejects(
    authorizeAi('SELECT * FROM users', binding),
    error => error.message.includes('users') && error.message.includes('数据锁已禁止') && error.effect === 'none' && error.code === 'POLICY_DENIED',
  )
})

test('should deny AI writes when a deny lock matches the table', async () => {
  const binding = lockedBinding([{ table: 'users', action: 'deny' }])
  await assert.rejects(
    authorizeAi('UPDATE users SET name = 1', binding),
    error => error.message.includes('users') && error.effect === 'none',
  )
})

test('should allow AI reads when a readonly lock matches the table', async () => {
  const binding = lockedBinding([{ table: 'users', action: 'readonly' }])
  const authorized = await authorizeAi('SELECT * FROM users', binding)
  assert.equal(authorized.queue, 'ai')
})

test('should deny AI writes when a readonly lock matches the table', async () => {
  const binding = lockedBinding([{ table: 'users', action: 'readonly' }])
  await assert.rejects(
    authorizeAi('UPDATE users SET name = 1', binding),
    error => error.message.includes('users') && error.message.includes('只读') && error.effect === 'none',
  )
})

test('should deny AI statements whose tables cannot be located once table locks are configured', async () => {
  // SQLite 的写 PRAGMA 没有 FROM 子句，收表为空；有数据锁时不能当成「未命中」放行。
  const { createSqlTextExecution } = await import('../../../../src/host/data-sources/sql-execution.ts')
  const execution = createSqlTextExecution('sqlite')
  const binding = { id: 'c', name: 'c', dialect: 'sqlite', environment: 'sit', database: 'books.db', settings: { tableLocks: [{ table: 'books', action: 'deny' }] } }
  const prepared = execution.prepareText('PRAGMA user_version = 7', { schema: 'main' }, { sourceKind: 'sql', entry: 'shared-query' })
  await assert.rejects(
    execution.authorize(prepared, 'ai', binding, { sourceKind: 'sql', entry: 'shared-query' }),
    error => error.message.includes('无法确定') && error.effect === 'none' && error.code === 'POLICY_DENIED',
  )
})

test('should keep manual execution unchanged when the same table lock matches', async () => {
  const { createSqlTextExecution } = await import('../../../../src/host/data-sources/sql-execution.ts')
  const execution = createSqlTextExecution('mysql')
  const binding = lockedBinding([{ table: 'users', action: 'deny' }])
  const prepared = execution.prepareText('SELECT * FROM users', { schema: 'biz' }, { sourceKind: 'sql', entry: 'shared-query' })
  const authorized = await execution.authorize(prepared, 'user', binding, { sourceKind: 'sql', entry: 'shared-query' })
  assert.equal(authorized.queue, 'manual')
  assert.equal(authorized.action, 'manual-query')
})

test('should keep AI read and write results unchanged when no table locks are configured', async () => {
  const binding = { id: 'c', name: 'c', dialect: 'mysql', environment: 'sit', database: 'biz', settings: {} }
  const read = await authorizeAi('SELECT * FROM users', binding)
  assert.equal(read.queue, 'ai')
  const write = await authorizeAi('UPDATE users SET name = 1', binding)
  assert.equal(write.queue, 'ai')
  assert.equal(write.authorized.kind, 'write')
})

test('should not call confirmWrite when a table lock denies the AI write', async () => {
  let confirmations = 0
  const binding = lockedBinding([{ table: 'users', action: 'deny' }])
  const confirmWrite = async () => { confirmations += 1; throw new Error('confirmWrite 不应被调用') }
  await assert.rejects(
    authorizeAi('UPDATE users SET name = 1', binding, { confirmWrite }),
    error => error.message.includes('users') && error.effect === 'none',
  )
  assert.equal(confirmations, 0)
})

test('should deny when a schema rule matches the statement schema', async () => {
  const binding = lockedBinding([{ schema: 'app', table: 'salary', action: 'deny' }])
  await assert.rejects(
    authorizeAi('SELECT * FROM salary', binding, { input: { sql: 'SELECT * FROM salary', schema: 'app', limit: 500 } }),
    error => error.message.includes('salary') && error.effect === 'none',
  )
})

test('should deny the whole multi-statement batch when a later statement hits a deny lock', async () => {
  // authorizeStatement 先整批授权再下发：第 2 句命中时第 1 句同样不会执行。
  const binding = lockedBinding([{ table: 'salary', action: 'deny' }])
  await assert.rejects(
    authorizeAi('SELECT * FROM users; DELETE FROM salary', binding),
    error => error.message.includes('salary') && error.effect === 'none',
  )
})
}

// ---- sql-format.test.mjs ----
{
for (const dialect of ['mysql', 'oracle']) {
  const language = dialect === 'mysql' ? 'mysql' : 'plsql'
  for (const [source, expected] of [
    ['A001 A002 A003', "'A001', 'A002', 'A003'"],
    ['(001 002)', "('001', '002')"],
    ['甲\n乙', "'甲', '乙'"],
    ['A001 A002, A003', "'A001', 'A002', 'A003'"],
    ['  A001\tA001\r\n0002  ', "  'A001', 'A001', '0002'  "],
    ['( \nA001 A002\t)', "('A001', 'A002')"],
    [',A001 A002,,', "'A001', 'A002'"],
    ['a b', "'a', 'b'"],
  ]) test(`${dialect}: raw selection ${JSON.stringify(source)}`, () => {
    const result = prepareSqlFormat(source, dialect, { from: 0, to: source.length })
    assert.equal(result.kind, 'values')
    assert.equal(result.text, expected)
    const repeated = prepareSqlFormat(result.text, dialect, { from: 0, to: result.text.length })
    assert.equal(repeated.kind, 'sql')
    assert.equal((repeated.text.match(/'/g) || []).length, (expected.match(/'/g) || []).length)
  })
  test(`${dialect}: existing SQL and complex values only receive SQL whitespace formatting`, () => {
    for (const source of ['1, 2', 'A001, A002', '1,\n2', "'New York', 'London'", "'a''b', 'c'", 'a + b', 'SELECT id FROM t',
      'SELECT foo', 'varchar thing', 'count other', 'NULL other', '2026-10-11 2026-10-12', 'uuid-one uuid-two', 'a@b.com c@d.com',
      '(A001, A002)', '((A001, A002))', 'one /* comment */ two', 'A001']) {
      const result = prepareSqlFormat(source, dialect, { from: 0, to: source.length })
      assert.equal(result.kind, 'sql', source)
      assert.equal(result.text, format(source, { language }), source)
    }
    assert.equal(prepareSqlFormat('A001 A002', dialect).kind, 'sql', 'whole document never auto-converts')
  })
  test(`${dialect}: IN list selection converts common value shapes to single-line quoted items`, () => {
    const cases = [
      ['A001 A002 A003', "'A001', 'A002', 'A003'"],
      ["'A001'\n'A002'", "'A001', 'A002'"],
      ['A-001 A-002', "'A-001', 'A-002'"],
      ['a@b.com c@d.com', "'a@b.com', 'c@d.com'"],
      ['2026-10-11 2026-10-12', "'2026-10-11', '2026-10-12'"],
      ["'New York' 'London'", "'New York', 'London'"],
      ['(A001 A002)', "('A001', 'A002')"],
    ]
    for (const [source, expected] of cases) {
      const sql = `SELECT * FROM t WHERE code IN (${source}) AND id = 1;`
      const from = sql.indexOf('(') + 1
      const range = { from, to: from + source.length }
      const result = prepareSqlFormat(sql, dialect, range)
      assert.equal(result.kind, 'values', source)
      assert.equal(result.insert, expected, source)
      assert.equal(result.text, sql.slice(0, from) + expected + sql.slice(range.to), source)
      const repeated = prepareSqlFormat(result.text, dialect, { from, to: from + expected.length })
      assert.equal(repeated.kind, 'sql', source)
    }
  })
  test(`${dialect}: IN list selection keeps existing SQL lists and non-value expressions on the SQL path`, () => {
    for (const source of ['1, 2', 'A001, A002', 'a + b', 'other', 'func(A001 A002)']) {
      const sql = `SELECT * FROM t WHERE code IN (${source});`
      const from = sql.indexOf('(') + 1
      const result = prepareSqlFormat(sql, dialect, { from, to: from + source.length })
      assert.equal(result.kind, 'sql', source)
    }
    assert.equal(prepareSqlFormat('A-001 A-002', dialect, { from: 0, to: 11 }).kind, 'sql', 'outside IN keeps previous conservative conversion')
  })
  test(`${dialect}: IN context ignores IN text inside comments and string literals`, () => {
    const sql = "SELECT 'IN (A-001 A-002)' AS note, x FROM t AND code IN (A-001 A-002);"
    const from = sql.lastIndexOf('A-001')
    const range = { from, to: from + 'A-001 A-002'.length }
    const result = prepareSqlFormat(sql, dialect, range)
    assert.equal(result.kind, 'values')
    assert.equal(result.insert, "'A-001', 'A-002'")
    const literal = "SELECT 'IN (A-001 A-002)'"
    const literalFrom = literal.indexOf('A-001')
    assert.throws(() => prepareSqlFormat(literal, dialect, { from: literalFrom, to: literalFrom + 'A-001 A-002'.length }), /截断/)
  })
  test(`${dialect}: real offsets and edge whitespace preserve everything outside the selection`, () => {
    const sql = 'SELECT * FROM t WHERE x IN ( A001 A002 );\nSELECT * FROM t WHERE x IN ( A001 A002 );'
    const from = sql.lastIndexOf(' A001'), to = from + ' A001 A002 '.length
    const result = prepareSqlFormat(sql, dialect, { from, to })
    assert.equal(result.insert, " 'A001', 'A002' ")
    assert.equal(result.text.slice(0, from), sql.slice(0, from))
    assert.equal(result.text.slice(from + result.insert.length), sql.slice(to))
    assert.ok(result.text.startsWith('SELECT * FROM t WHERE x IN ( A001 A002 );'))
    const blank = '\n \t'
    assert.equal(prepareSqlFormat(blank, dialect, { from: 0, to: blank.length }).text, blank)
    const commentSql = 'SELECT 1;\n-- unchanged\nselect x from t;'
    const start = commentSql.indexOf('--'), end = commentSql.indexOf('select')
    const comment = prepareSqlFormat(commentSql, dialect, { from: start, to: end })
    assert.ok(comment.insert.endsWith('\n'))
    assert.equal(comment.text.slice(start + comment.insert.length), commentSql.slice(end))
  })
  test(`${dialect}: partial SQL regions and tokens cannot be formatted`, () => {
    for (const sql of ["SELECT 'A001 A002'", 'SELECT /* A001 A002 */ 1', 'SELECT -- A001 A002\n1',
      dialect === 'mysql' ? 'SELECT `A001 A002`' : 'SELECT "A001 A002"']) {
      const from = sql.indexOf('A001')
      assert.throws(() => prepareSqlFormat(sql, dialect, { from, to: from + 9 }), /截断/)
    }
    assert.throws(() => prepareSqlFormat('SELECT abc', dialect, { from: 8, to: 10 }), /词元/)
    assert.throws(() => prepareSqlFormat('SELECT abc', dialect, { from: 0, to: 3 }), /词元/)
    assert.throws(() => prepareSqlFormat("SELECT 'unterminated", dialect), /无法格式化/)
  })
  test(`${dialect}: Host re-computes local replacement and its control effect`, () => {
    const sql = 'SELECT * FROM t WHERE code IN (A001 A002); SELECT 9;'
    const current = { ...emptySharedQuery(), sql, schema: 'app', revision: 9, controller: 'ai' }
    const range = { from: sql.indexOf('A001'), to: sql.indexOf('A002') + 4 }
    const result = prepareSqlFormat(sql, dialect, range)
    assert.equal(validateBrowserFormat(current, { sql: result.text }, dialect, 9, range), 'values')
    assert.throws(() => validateBrowserFormat(current, { sql: result.text }, dialect, 8, range), /变化/)
    assert.throws(() => validateBrowserFormat(current, { sql: result.text }, dialect, undefined, range), /修订/)
    assert.throws(() => validateBrowserFormat(current, { sql: result.text.replace('SELECT 9', 'DELETE FROM t') }, dialect, 9, range), /不一致/)
    assert.throws(() => validateBrowserFormat(current, { sql: result.text, schema: 'other' }, dialect, 9, range), /Schema/)
    assert.throws(() => validateBrowserFormat(current, { sql: result.text }, dialect, 9, { from: 0, to: sql.length + 1 }), /选区/)
    const plain = 'select x from t;'
    const doc = { ...current, sql: plain }
    const formatted = prepareSqlFormat(plain, dialect, { from: 0, to: plain.length })
    assert.equal(validateBrowserFormat(doc, { sql: formatted.text }, dialect, 9, { from: 0, to: plain.length }), 'sql')
  })
}

test('format ranges reject malformed values even for unchanged SQL', () => {
  const current = { ...emptySharedQuery(), sql: 'SELECT 1', revision: 1 }
  for (const range of [null, [], '0,1', { from: -1, to: 2 }, { from: 1, to: 1 }, { from: 2, to: 1 },
    { from: 0.5, to: 1 }, { from: '0', to: 1 }, { from: 0, to: 99 }, { from: 0, to: 1, extra: true }, { from: 0 }]) {
    assert.throws(() => parseSqlFormatRange(range, current.sql.length), /选区/)
    assert.throws(() => validateBrowserFormat(current, { sql: current.sql }, 'mysql', 1, range), /选区/)
  }
})

test('format output refuses length expansion beyond the document limit', () => {
  const raw = 'A001 '.repeat(Math.floor(SQL_FIELD_MAX_LENGTH / 5))
  assert.throws(() => prepareSqlFormat(raw, 'mysql', { from: 0, to: raw.length }), /上限/)
})

for (const reversed of [false, true]) test(`format is one isolated undo/redo step with ${reversed ? 'reverse' : 'forward'} selection`, () => {
  const original = 'SELECT * FROM t WHERE code IN (A001 A002);'
  const from = original.indexOf('A001'), to = from + 9
  let state = EditorState.create({ doc: original, selection: EditorSelection.single(reversed ? to : from, reversed ? from : to), extensions: history() })
  // An earlier user edit must not merge with the formatting transaction.
  state = state.update({ changes: { from: state.doc.length, insert: '\n' } }).state
  const before = state.doc.toString()
  const result = prepareSqlFormat(before, 'mysql', { from, to })
  const transaction = state.update(sqlFormatTransaction(state, result))
  assert.equal(transaction.annotation(sqlFormatEdit), true)
  state = transaction.state
  assert.equal(state.selection.main.anchor, reversed ? from + result.insert.length : from)
  assert.equal(state.selection.main.head, reversed ? from : from + result.insert.length)
  const target = { get state() { return state }, dispatch(transaction) {
    assert.equal(transaction.annotation(sqlFormatEdit), undefined, 'undo/redo must be ordinary user edits')
    assert.equal(hasUserTextChange({ transactions: [transaction] }), true)
    state = transaction.state
  } }
  assert.equal(undo(target), true)
  assert.equal(state.doc.toString(), before)
  assert.equal(redo(target), true)
  assert.equal(state.doc.toString(), result.text)
  assert.equal(undo(target), true)
  assert.equal(undo(target), true)
  assert.equal(state.doc.toString(), original)
})

test('editor captures offsets and direction but refuses stale document/owner and multiple selections', () => {
  let state = EditorState.create({ doc: 'A001 A002', selection: { anchor: 9, head: 0 } })
  let owner = true
  const view = { get state() { return state }, dispatch(spec) { state = state.update(spec).state }, focus() {} }
  const captured = captureSqlEditorFormat(view, () => owner)
  state = state.update({ selection: { anchor: 0 } }).state
  captured.apply(prepareSqlFormat(captured.text, 'mysql', captured.range))
  assert.equal(state.selection.main.anchor, state.doc.length)
  assert.equal(state.selection.main.head, 0)
  assert.throws(() => captured.apply(prepareSqlFormat(captured.text, 'mysql', captured.range)), /变化/)
  owner = false
  assert.throws(() => captureSqlEditorFormat(view, () => owner).apply(prepareSqlFormat(state.doc.toString(), 'mysql')), /变化/)
  state = EditorState.create({ doc: 'A001 A002', selection: EditorSelection.create([EditorSelection.range(0, 4), EditorSelection.range(5, 9)]), extensions: EditorState.allowMultipleSelections.of(true) })
  assert.throws(() => captureSqlEditorFormat(view, () => true), /一个连续选区/)
})
}

// ---- sql-knowledge.test.mjs ----
{
const sql = 'SELECT id FROM orders WHERE id = 1'

test('protected SQL regions and identifier case cannot be changed by annotation', () => {
  for (const [a,b,dialect] of [
    ["SELECT 'A' FROM dual", "SELECT 'a' FROM dual", 'oracle'],
    ["SELECT 'a  b' FROM dual", "SELECT 'a b' FROM dual", 'oracle'],
    ['SELECT "UserName" FROM "Accounts"', 'SELECT "USERNAME" FROM "ACCOUNTS"', 'oracle'],
    ['SELECT * FROM Foo', 'SELECT * FROM foo', 'mysql'],
    ['SELECT /*!40101 SQL_NO_CACHE */ * FROM t', 'SELECT * FROM t', 'mysql'],
    ['SELECT /*+ FULL(t) */ * FROM t', 'SELECT * FROM t', 'oracle'],
    ['SELECT a < = b FROM t', 'SELECT a <= b FROM t', 'mysql'],
    ['SELECT 1', 'SELECT 1 /*', 'mysql'],
  ]) assert.equal(sameSqlExperience(a,b,dialect), false, a)
})

test('comments, case and formatting stay the same SQL experience', () => {
  assert.equal(sameSqlExperience(sql, `-- 按主键\n${sql}`, 'mysql'), true)
  assert.equal(sameSqlExperience(sql, 'select  id  from  orders  where  id = 1', 'mysql'), true)
  assert.equal(sameSqlExperience(`select id\nfrom orders\nwhere id = 1`, sql, 'mysql'), true)
})

test('a changed condition is a different SQL experience', () => {
  assert.equal(sameSqlExperience(sql, 'SELECT id FROM orders WHERE id = 2', 'mysql'), false)
  assert.equal(sameSqlExperience(sql, 'SELECT id FROM customers WHERE id = 1', 'mysql'), false)
  assert.equal(sameSqlExperience(sql, "SELECT id FROM orders WHERE id = '1'", 'mysql'), false)
})

test('SQL provider decodes search without a raw Store dispatcher', async () => {
  let seen
  const result = await sqlKnowledgeProvider('mysql').dispatch({ searchSummaries(...args) { seen = args; return [{ id: 'one' }] } }, 'connection', { action: 'template-search', query: 'orders' })
  assert.deepEqual(result, { items: [{ id: 'one' }] })
  assert.deepEqual(seen, ['orders', 'mysql', 'connection'])
})
}

// ---- sql-receipts.test.mjs ----
{
const empty = { columns: [], rows: [], truncated: false, elapsedMs: 0 }

test('one script preserves all native facts and never summarizes a partial failure as success', async () => {
  const facts = ['succeeded', 'unknown', 'not-run'].map((status, index) => ({ index, sql: `UPDATE t SET n=${index}`, status, ...(index === 0 ? { affectedRows: 1 } : {}) }))
  const output = await runSqlBatch({ steps: createSqlBatch([facts.map(item => item.sql).join(';')]), signal: new AbortController().signal,
    execute: async () => { throw Object.assign(Error('interrupted'), { steps: facts, effect: 'unknown' }) } })
  assert.deepEqual(output.map(item => item.status), ['ok', 'unknown', 'skipped'])
  assert.equal(output[0].result.affectedRows, 1)
  assert.equal(output[1].writeReceipt, 'unknown')
  await assert.rejects(runSqlBatch({ steps: output, signal: new AbortController().signal, execute: async () => assert.fail('must not replay') }), /不能重复提交/)
})

test('a recovered failure with only a successful prefix retains an unknown remainder', async () => {
  const output = await runSqlBatch({ steps: createSqlBatch(['UPDATE t SET n=1; UPDATE t SET n=2']), signal: new AbortController().signal,
    execute: async () => { throw Object.assign(Error('incomplete recovery'), { ...empty, truncated: true, steps: [{ index: 0, sql: 'UPDATE t SET n=1', status: 'succeeded', affectedRows: 1 }] }) } })
  assert.deepEqual(output.map(item => item.status), ['ok', 'unknown'])
})

test('a failure after every statement succeeded must not invent a second result', async () => {
  // 复现 OceanBase MySQL：SELECT 已成功，收尾 commit 抛错；服务端声明所有语句都已有成功回执。
  const output = await runSqlBatch({ steps: createSqlBatch(['SELECT * FROM demo']), signal: new AbortController().signal,
    execute: async () => { throw Object.assign(new Error('commit failed'), { ...empty, effect: 'unknown', statementsComplete: true,
      steps: [{ index: 0, sql: 'SELECT * FROM demo', status: 'succeeded' }], batch: [{ ...empty, columns: ['id'], rows: [['1']] }] }) } })
  assert.deepEqual(output.map(item => item.status), ['ok'])
  assert.deepEqual(output[0].result.rows, [['1']])
  // 收尾失败仍要可见：挂在唯一回执上，而不是再造一条 unknown 结果。
  assert.match(output[0].error, /commit failed/)
})

test('truncated result rows do not imply an unknown execution outcome', async () => {
  const output = await runSqlBatch({ steps: createSqlBatch(['SELECT * FROM t']), signal: new AbortController().signal,
    execute: async () => ({ ...empty, truncated: true, steps: [{ index: 0, sql: 'SELECT * FROM t', status: 'succeeded' }] }) })
  assert.deepEqual(output.map(item => item.status), ['ok'])
})

test('manual, shared and recovered receipts preserve committed rows beyond the preview budget', async () => {
  const steps = [...Array.from({ length: 9 }, (_, index) => ({ index, sql: 'UPDATE demo SET x=' + index, status: 'succeeded', affectedRows: index + 1 })),
    { index: 9, sql: 'UPDATE demo SET x=9', status: 'unknown' }, { index: 10, sql: 'UPDATE demo SET x=10', status: 'not-run' }]
  const result = { ...empty, steps, batch: steps.slice(0, 9).map(item => ({ ...empty, stepIndex: item.index, affectedRows: item.affectedRows })) }
  const preview = clipResultPreview(result)
  const manual = await runSqlBatch({ steps: createSqlBatch(steps.map(item => item.sql)), signal: new AbortController().signal,
    execute: async () => { throw Object.assign(new Error('lost receipt'), preview) } })
  const common = sqlReceiptSteps(preview)
  for (let i = 0; i < steps.length; i++) {
    assert.equal(manual[i].status, common[i].status)
    assert.equal(manual[i].result?.affectedRows, common[i].result?.affectedRows)
  }
  assert.equal(manual[8].result.affectedRows, 9)
  assert.equal(manual[9].result, undefined); assert.equal(manual[10].status, 'skipped')
})

test('indexed previews cannot attach to another committed step after clipping', () => {
  const steps = [{ index: 0, sql: 'UPDATE a', status: 'succeeded', affectedRows: 1 }, { index: 1, sql: 'SELECT b', status: 'succeeded' }]
  const output = sqlReceiptSteps({ steps, batch: [{ ...empty, stepIndex: 1, columns: ['b'], rows: [['only-b']] }] })
  assert.equal(output[0].result.affectedRows, 1); assert.deepEqual(output[0].result.columns, [])
  assert.equal(output[1].result.rows[0][0], 'only-b')
})

test('model output uses the same receipts when successful previews were clipped', () => {
  const steps = [...Array.from({ length: 9 }, (_, index) => ({ index, sql: 'UPDATE demo SET x=' + index, status: 'succeeded', affectedRows: index + 1 })),
    { index: 9, sql: 'UPDATE uncertain', status: 'unknown', message: 'receipt lost' }, { index: 10, sql: 'UPDATE later', status: 'not-run' }]
  const model = sqlModel({ ...empty, steps, batch: steps.slice(0, 8).map(step => ({ ...empty, stepIndex: step.index, affectedRows: step.affectedRows })) }, 'batch', false)
  assert.equal(model.statements.length, 11)
  assert.equal(model.statements[8].affectedRows, 9)
  assert.equal(model.statements[9].status, 'unknown'); assert.equal(model.statements[9].affectedRows, undefined)
  assert.equal(model.statements[10].status, 'not-run')
})
test('receipts preserve committed facts and do not associate a failed step with the last result', () => {
  const result = { ...empty, batch: [{ ...empty, affectedRows: 1, sql: 'INSERT 1' }], steps: [
    { index: 0, sql: 'INSERT 1', status: 'succeeded', affectedRows: 1 },
    { index: 1, sql: 'INSERT 2', status: 'unknown', message: 'receipt lost' },
    { index: 2, sql: 'INSERT 3', status: 'not-run' },
  ] }
  const steps = sqlReceiptSteps(result)
  assert.deepEqual(steps.map(x => x.status), ['ok', 'unknown', 'skipped'])
  assert.equal(steps[0].result.affectedRows, 1); assert.equal(steps[1].result, undefined); assert.equal(steps[2].result, undefined)
  assert.deepEqual(sqlReceiptSteps(clipResultPreview(result)).map(x => x.status), ['ok', 'unknown', 'skipped'])
  assert.deepEqual(sqlReceiptSteps(empty), [])
})
test('missing bounded previews do not erase the matching step or invent a result', () => {
  const result = { ...empty, batch: [], steps: [{ index: 4, sql: 'SELECT 5', status: 'succeeded' }] }
  assert.equal(sqlReceiptSteps(result)[0].index, 4)
  assert.equal(sqlReceiptSteps(result)[0].result, undefined)
})


test('late empty failure event cannot replace the committed batch prefix', () => {
  const result = { ...empty, steps: [{ index: 0, sql: 'INSERT 1', status: 'succeeded' }] }
  const current = { executionId: 'same', result }
  assert.equal(preferLiveGrid(current, { executionId: 'same', result: empty }).result, result)
})
}

// ---- sql-request.test.mjs ----
{
for (const mode of ['lost', 'timeout', 'cancel', 'database-rejection']) test(`actual SELECT never replays after ${mode}`, async () => {
  let dispatched = 0, created = 0, destroyed = 0
  const abort = new AbortController()
  const pool = createReadonlyQueryPool({ size: 1,
    create: async () => { created++; return {
      break: async () => {},
      execute: async () => {
        dispatched++
        if (mode === 'cancel') abort.abort()
        throw Object.assign(new Error(mode), { code: mode === 'lost' ? 'NJS-500' : mode === 'database-rejection' ? 'ORA-00942' : 'ORA-12170' })
      },
    } }, prepare: async () => {}, reset: async () => {}, destroy: async () => { destroyed++ },
  })
  try {
    await assert.rejects(executeSelect({ schema: 'HR', sql: 'SELECT V FROM T' }, { dialect: 'oracle' }, abort.signal,
      { pool, authorized: { kind: 'select', sql: 'SELECT V FROM T' } }))
    assert.equal(dispatched, 1, 'one business request reaches the real driver once')
    assert.equal(created, 1)
    assert.equal(destroyed, mode === 'database-rejection' ? 0 : 1)
    const lease = await pool.acquire('HR')
    await lease.release()
    assert.equal(created, mode === 'database-rejection' ? 1 : 2, 'repair may replace a broken resource')
    assert.equal(dispatched, 1, 'resource repair must not dispatch the original statement again')
  } finally { await pool.close() }
})

for (const [dialect, language, sql] of [
  ['mysql', 'mysql', "select 'a  b' as value /* keep comment */ from `records` where id=1"],
  ['oracle', 'plsql', "select 'a  b' as value /*+ FULL(records) */ from records where id=1"],
]) test(`${dialect} browser format must exactly match the actual dialect and current revision`, () => {
  const current = { ...emptySharedQuery(), sql, schema: 'app', revision: 7, controller: 'ai' }
  const formatted = format(sql, { language })
  validateBrowserFormat(current, { sql: formatted, schema: 'app' }, dialect, 7)
  validateBrowserFormat(current, { sql: formatted }, dialect)
  validateBrowserFormat(current, { sql }, dialect, 7)
  assert.equal(current.controller, 'ai')
  assert.throws(() => validateBrowserFormat(current, { sql: formatted }, dialect, 6), /变化/)
  assert.throws(() => validateBrowserFormat(current, { sql: formatted, schema: 'other' }, dialect), /Schema/)
  assert.throws(() => validateBrowserFormat(current, { sql: formatted.replace('a  b', 'a b') }, dialect), /不一致/)
  assert.throws(() => validateBrowserFormat(current, { sql: formatted + ' -- injected' }, dialect), /不一致/)
  assert.throws(() => validateBrowserFormat(current, { sql: 'x'.repeat(SQL_FIELD_MAX_LENGTH + 1) }, dialect), /上限/)
})
}

// ---- sql-result-shaping.test.mjs ----
{
const step = sql => ({ sql, kind: 'select', status: 'ok' })
const origin = (table, column, schema = 'app') => ({ schema, table, column })

test('manual result budget stops before retaining an oversized row', () => {
  const rows = []
  const next = appendManualRow(rows, 0, Infinity, ['x'.repeat(MANUAL_READ_MAX_BYTES)])
  assert.equal(next.truncated, true)
  assert.deepEqual(rows, [])
})

test('archiving keeps earlier result sets in run order', () => {
  let sets = archiveResultSet([], [step('select 1')], '结果 1', 'a')
  sets = archiveResultSet(sets, [step('select 2')], '结果 2', 'b')
  assert.deepEqual(sets.map(set => set.label), ['结果 1', '结果 2'])
  assert.equal(sets[0].steps[0].sql, 'select 1')
})

test('archiving skips an empty run and caps the kept sets', () => {
  assert.deepEqual(archiveResultSet([], [], '结果 1', 'a'), [])
  let sets = []
  for (let index = 1; index <= 12; index++) sets = archiveResultSet(sets, [step(`select ${index}`)], `结果 ${index}`, String(index), 10)
  assert.equal(sets.length, 10)
  assert.equal(sets[0].label, '结果 3')
  assert.equal(sets.at(-1).label, '结果 12')
})

test('metadata origins decide single-table without parsing the SQL', () => {
  assert.deepEqual(singleTableFromOrigins(2, [origin('t', 'id'), origin('t', 'name')]), { schema: 'app', table: 't' })
  // 计算列的原表为空（mysql2 的 orgTable 缺失）→ 不是单表原始字段。
  assert.equal(singleTableFromOrigins(2, [origin('t', 'id'), null]), undefined)
  // 多表投影 → 拒绝。
  assert.equal(singleTableFromOrigins(2, [origin('t', 'id'), origin('u', 'name')]), undefined)
  // 跨 schema 同名表 → 拒绝。
  assert.equal(singleTableFromOrigins(2, [origin('t', 'id'), origin('t', 'name', 'other')]), undefined)
  // 列数与来源数不一致（预览截断等）→ 拒绝。
  assert.equal(singleTableFromOrigins(3, [origin('t', 'id'), origin('t', 'name')]), undefined)
  assert.equal(singleTableFromOrigins(0, []), undefined)
  assert.equal(singleTableFromOrigins(1, [{ schema: '', table: '', column: 'x' }]), undefined)
})

test('mysql annotation trusts field metadata, so subqueries and comments no longer break it', async () => {
  const sql = 'SELECT `id`, `note` FROM `app`.`t` WHERE `id` IN (SELECT `ref` FROM `other`) /*!40101 LIMIT 10 */'
  const result = { columns: ['id', 'note'], rows: [['1', 'a']], sqlSource: { dialect: 'mysql', columns: [origin('t', 'id'), origin('t', 'note')] } }
  await annotateSqlResult(result, 'mysql', 'app', sql)
  assert.deepEqual(result.sqlSource.singleTable, { schema: 'app', table: 't' })

  const joined = { columns: ['id', 'note'], rows: [['1', 'a']], sqlSource: { dialect: 'mysql', columns: [origin('t', 'id'), origin('u', 'note')] } }
  await annotateSqlResult(joined, 'mysql', 'app', 'SELECT t.id, u.note FROM t JOIN u ON u.id = t.id')
  assert.equal(joined.sqlSource.singleTable, undefined)

  const computed = { columns: ['cnt'], rows: [['3']], sqlSource: { dialect: 'mysql', columns: [null] } }
  await annotateSqlResult(computed, 'mysql', 'app', 'SELECT COUNT(*) AS `cnt` FROM `t`')
  assert.equal(computed.sqlSource.singleTable, undefined)
})

test('annotation never invents a source when the driver reported none', async () => {
  const result = { columns: ['id'], rows: [['1']] }
  await annotateSqlResult(result, 'mysql', 'app', 'SELECT `id` FROM `app`.`t`')
  assert.equal(result.sqlSource, undefined)
})

test('wrapExplainSql adds dialect prefix and skips duplicate explain', () => {
  assert.equal(wrapExplainSql('mysql', 'SELECT 1'), 'EXPLAIN SELECT 1')
  assert.equal(wrapExplainSql('mysql', 'EXPLAIN SELECT 1'), 'EXPLAIN SELECT 1')
  assert.equal(wrapExplainSql('oracle', 'SELECT 1 FROM dual'), 'EXPLAIN PLAN FOR SELECT 1 FROM dual')
  assert.equal(wrapExplainSql('oracle', 'EXPLAIN PLAN FOR SELECT 1 FROM dual'), 'EXPLAIN PLAN FOR SELECT 1 FROM dual')
})

test('unwrapExplainSql strips outer explain for select checks', () => {
  assert.equal(unwrapExplainSql('EXPLAIN SELECT id FROM t'), 'SELECT id FROM t')
  assert.equal(unwrapExplainSql('EXPLAIN PLAN FOR SELECT id FROM t'), 'SELECT id FROM t')
  assert.equal(isExplainSql('  -- c\nEXPLAIN SELECT 1'), true)
})
}
