import test from 'node:test'
import assert from 'node:assert/strict'
import { batchNeedsCommit, executeDml, executeSelect, executeSql } from '../../../../src/host/query.mjs'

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

