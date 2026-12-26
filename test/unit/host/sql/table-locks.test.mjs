import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyManualSql, createSqlBatch, formatSqlBatchStatus, resolveRunStatements, resultTabLabel, runSqlBatch, summarizeBatchOutcome, summarizeSqlBatch } from '../../../../src/shared/sql-batch.ts'
import { enumerateStatements, splitStatements, scanRegion, skipRegion } from '../../../../src/shared/sql-lex.ts'
import { splitStatements as hostSplitStatements } from '../../../../src/host/data-sources/sql-policy-common.mjs'
import { identifierChainAt } from '../../../../src/shared/sql-table-ref.ts'
import { MAX_TABLE_LOCKS, requireTableLocks, sanitizeTableLocks, tableLockVerdict } from '../../../../src/shared/sql-locks.ts'
import { validateConnection } from '../../../../src/shared/connection-input.ts'
import { normalizeLegacyStoredSettings } from '../../../../src/host/data-sources/stored-config.ts'
import { connectionInput } from '../../../support/connection.mjs'
import { MAX_TABLE_NOTES, TABLE_NOTE_MAX_CHARS, collectTableNotes, findTableNote, requireTableNotes, sanitizeTableNotes } from '../../../../src/shared/table-notes.ts'
import { TABLE_LOCK_ACTION_OPTIONS, tableLocksForSave, tableLocksFromSettings, tableNotesForSave, tableNotesFromSettings } from '../../../../src/client/workspace/connection/table-rule-form.ts'

// ---- sql-statement-run.test.mjs ----
{
test('result tabs are numbered in execution order', () => {
  assert.equal(resultTabLabel(0, 1), '结果')
  assert.equal(resultTabLabel(0, 2), '结果1')
  assert.equal(resultTabLabel(1, 2), '结果2')
})

test('runSqlBatch expands a multi-result payload into sequential steps', async () => {
  const steps = createSqlBatch(['SELECT 1; SELECT 2'])
  const result = await runSqlBatch({
    steps,
    signal: new AbortController().signal,
    execute: async () => ({
      columns: ['n'],
      rows: [['2']],
      truncated: false,
      elapsedMs: 3,
      batch: [
        { columns: ['n'], rows: [['1']], truncated: false, elapsedMs: 1, sql: 'SELECT 1' },
        { columns: ['n'], rows: [['2']], truncated: false, elapsedMs: 2, sql: 'SELECT 2' },
      ],
    }),
  })
  assert.equal(result.length, 2)
  assert.equal(result[0].sql, 'SELECT 1')
  assert.deepEqual(result[0].result?.rows, [['1']])
  assert.equal(result[1].sql, 'SELECT 2')
  assert.deepEqual(result[1].result?.rows, [['2']])
})

test('resolveRunStatements uses selection, current statement, or all statements', () => {
  const sql = 'SELECT 1;\nUPDATE t SET x = 1;\nDELETE FROM t WHERE x = 1'
  const all = resolveRunStatements({ sql, dialect: 'mysql', cursor: 0, mode: 'all' })
  assert.equal(all.length, 3)
  const current = resolveRunStatements({ sql, dialect: 'mysql', cursor: sql.indexOf('UPDATE'), mode: 'selection-or-current' })
  assert.equal(current.length, 1)
  assert.match(current[0].sql, /UPDATE t/)
  const selected = resolveRunStatements({ sql, dialect: 'mysql', selection: 'SELECT 1; UPDATE t SET x = 1', mode: 'selection-or-current' })
  assert.equal(selected.length, 2)
})

test('classifyManualSql covers CRUD and rejects DDL', () => {
  assert.equal(classifyManualSql('-- note\nDELETE FROM t'), 'delete')
  assert.equal(classifyManualSql('INSERT INTO t (id) VALUES (1)'), 'insert')
  assert.equal(classifyManualSql('DROP TABLE t'), 'other')
})

test('runSqlBatch commits each statement then stops, keeping earlier successes', async () => {
  const calls = []
  const steps = createSqlBatch(['SELECT 1', 'UPDATE t SET x = 1', 'SELECT 2'])
  const result = await runSqlBatch({
    steps,
    signal: new AbortController().signal,
    execute: async sql => {
      calls.push(sql.trim())
      if (sql.includes('UPDATE')) throw Object.assign(new Error('boom'), { effect: 'none', steps: [
        { index: 0, sql: 'SELECT 1', status: 'succeeded' }, { index: 1, sql: 'UPDATE t SET x = 1', status: 'failed', message: 'boom' }, { index: 2, sql: 'SELECT 2', status: 'not-run' },
      ], batch: [{ columns: ['n'], rows: [['1']], truncated: false, elapsedMs: 4 }] })
      return { columns: ['n'], rows: [['1']], truncated: false, elapsedMs: 4, affectedRows: sql.includes('UPDATE') ? 1 : 0 }
    },
  })
  assert.deepEqual(calls, ['SELECT 1;\nUPDATE t SET x = 1;\nSELECT 2'])
  assert.equal(result[0].status, 'ok')
  assert.equal(result[1].status, 'failed')
  assert.equal(result[2].status, 'skipped')
  const summary = summarizeSqlBatch(result)
  assert.equal(summary.ok, 1)
  assert.equal(summary.failed, 1)
  assert.match(formatSqlBatchStatus(result), /1\/3 成功/)
})

test('runSqlBatch abort after send is unknown; statements not yet sent stay cancelled', async () => {
  const controller = new AbortController()
  const steps = createSqlBatch(['SELECT 1', 'SELECT 2'])
  const result = await runSqlBatch({
    steps,
    signal: controller.signal,
    execute: async () => {
      controller.abort()
      throw Object.assign(new Error('已取消'), { cancelled: true, effect: 'unknown', steps: [
        { index: 0, sql: 'SELECT 1', status: 'unknown', message: '结果未知。' }, { index: 1, sql: 'SELECT 2', status: 'not-run' },
      ] })
    },
  })
  assert.equal(result[0].status, 'unknown')
  assert.equal(result[0].error, '结果未知。')
  assert.equal(result[1].status, 'skipped')
})

test('runSqlBatch keeps a query timeout as failure, not cancel', async () => {
  const steps = createSqlBatch(['SELECT 1'])
  const result = await runSqlBatch({
    steps,
    signal: new AbortController().signal,
    execute: async () => { throw new Error('查询超过 32 秒，已超时；共享连接仍可用。') },
  })
  assert.equal(result[0].status, 'failed')
  assert.match(result[0].error || '', /已超时/)
  assert.equal(/已取消/.test(result[0].error || ''), false)
})

const batchResult = (columns = [], rows = [], extra = {}) => ({ columns, rows, truncated: false, elapsedMs: 1, ...extra })
const batchStep = (index, sql, status, extra = {}) => ({ index, sql, kind: classifyManualSql(sql), status, ...extra })

test('summarizeBatchOutcome focuses the first result and reports every step', () => {
  const steps = [
    batchStep(0, 'UPDATE t SET x = 1', 'ok', { result: batchResult([], [], { affectedRows: 1 }) }),
    batchStep(1, 'SELECT 1', 'ok', { result: batchResult(['n'], [['1']]) }),
  ]
  const outcome = summarizeBatchOutcome(steps)
  assert.equal(outcome.focus, 0)
  assert.equal(outcome.pane, 'result')
  assert.equal(outcome.failed, false)
  assert.equal(outcome.message, '1 · UPDATE · 成功\n\n2 · SELECT · 成功')
  const grid = summarizeBatchOutcome(steps, { hasResult: step => (step.result?.columns.length || 0) > 0 })
  assert.equal(grid.focus, 1)
})

test('summarizeBatchOutcome routes failures to the message pane', () => {
  const steps = [
    batchStep(0, 'SELECT 1', 'ok', { result: batchResult(['n'], [['1']]) }),
    batchStep(1, 'UPDATE t SET x = 1', 'failed', { error: 'boom' }),
    batchStep(2, 'SELECT 2', 'skipped'),
  ]
  const outcome = summarizeBatchOutcome(steps)
  assert.equal(outcome.focus, 1)
  assert.equal(outcome.pane, 'message')
  assert.equal(outcome.failed, true)
  assert.equal(outcome.message, '1 · SELECT · 成功\n\n2 · UPDATE · 失败\nboom\n\n3 · SELECT · 未执行')
})

test('summarizeBatchOutcome keeps cancelled runs on the result pane', () => {
  const outcome = summarizeBatchOutcome([batchStep(0, 'SELECT 1', 'cancelled', { error: '未派发，已取消。' })])
  assert.equal(outcome.focus, 0)
  assert.equal(outcome.pane, 'result')
  assert.equal(outcome.failed, false)
})

test('summarizeBatchOutcome prefers an explicit only index', () => {
  const steps = [
    batchStep(0, 'SELECT 1', 'ok', { result: batchResult(['n'], [['1']]) }),
    batchStep(1, 'UPDATE t SET x = 1', 'failed', { error: 'boom' }),
  ]
  const outcome = summarizeBatchOutcome(steps, { only: 0 })
  assert.equal(outcome.focus, 0)
  assert.equal(outcome.pane, 'message')
})

test('summarizeBatchOutcome handles an empty batch', () => {
  const outcome = summarizeBatchOutcome([])
  assert.equal(outcome.focus, 0)
  assert.equal(outcome.pane, 'result')
  assert.equal(outcome.failed, false)
  assert.equal(outcome.message, '')
})
}

// ---- sql-statement-split.test.mjs ----
{
const segmentsOf = (sql, dialect) => enumerateStatements(sql, dialect).map(range => range.sql.trim().replace(/;\s*$/, ''))

test('Host policy statement splitting is the shared implementation', () => {
  assert.equal(hostSplitStatements, splitStatements)
})

test('shared splitStatements keeps Host policy statement boundaries', () => {
  assert.deepEqual(splitStatements(''), [])
  assert.deepEqual(splitStatements('   \n\t '), [])
  assert.deepEqual(splitStatements(' ; ; '), [])
  assert.deepEqual(splitStatements('SELECT 1; SELECT 2;'), ['SELECT 1', 'SELECT 2'])
  assert.deepEqual(splitStatements("SELECT ';' FROM t"), ["SELECT ';' FROM t"])
  assert.deepEqual(splitStatements('SELECT `a;b` FROM t'), ['SELECT `a;b` FROM t'])
  assert.deepEqual(splitStatements('SELECT "a;b" FROM t; SELECT 2'), ['SELECT "a;b" FROM t', 'SELECT 2'])
  assert.deepEqual(splitStatements("SELECT 'a\\';b' FROM t"), ["SELECT 'a\\';b' FROM t"])
  assert.deepEqual(splitStatements('-- only a comment'), [])
  assert.deepEqual(splitStatements('# only a comment'), [])
  assert.deepEqual(splitStatements('/* only */'), [])
  assert.deepEqual(splitStatements('SELECT 1; /* trailing */'), ['SELECT 1'])
  assert.deepEqual(splitStatements('-- note\nSELECT 1'), ['-- note\nSELECT 1'])
  assert.deepEqual(splitStatements("SELECT q'[a;b]' FROM dual"), ["SELECT q'[a;b]' FROM dual"])
})

test('policy splitting matches dialect-aware enumeration per dialect', () => {
  // 有意的行为变化：授权切分已改为方言感知，以下三处原 Host 旧行为的差异随之改变。
  // MySQL 下 "--" 后无空格不是注释：原 1 段，现 2 段。
  const dash = 'SELECT 1--x;SELECT 2'
  assert.deepEqual(splitStatements(dash, 'mysql'), ['SELECT 1--x', 'SELECT 2'], 'MySQL 下 "--x" 不是注释，分号应当切分（有意的行为变化）')
  assert.deepEqual(splitStatements(dash, 'mysql'), segmentsOf(dash, 'mysql'), 'MySQL 下 policy 切分与 enumerateStatements 一致')

  // 双引号里的反斜杠会转义：原 2 段，现 1 段。
  const escaped = 'SELECT "a\\";b" FROM t'
  assert.deepEqual(splitStatements(escaped, 'mysql'), [escaped], '双引号内反斜杠转义，分号不再切分（有意的行为变化）')
  assert.deepEqual(splitStatements(escaped, 'mysql'), segmentsOf(escaped, 'mysql'), 'MySQL 下 policy 切分与 enumerateStatements 一致')

  // Oracle 不支持 "#" 注释：原 1 段，现 2 段。
  const hash = 'SELECT 1 # c;SELECT 2'
  assert.deepEqual(splitStatements(hash, 'oracle'), ['SELECT 1 # c', 'SELECT 2'], 'Oracle 下 "#" 不是注释，分号应当切分（有意的行为变化）')
  assert.deepEqual(splitStatements(hash, 'oracle'), segmentsOf(hash, 'oracle'), 'Oracle 下 policy 切分与 enumerateStatements 一致')

  // MySQL 的 "#" 注释仍然生效，不随方言化改变。
  assert.deepEqual(splitStatements(hash, 'mysql'), ['SELECT 1 # c;SELECT 2'], 'MySQL 下 "#" 仍是注释，分号被吞进注释段')
  assert.deepEqual(splitStatements(hash, 'mysql'), segmentsOf(hash, 'mysql'), 'MySQL 下 policy 切分与 enumerateStatements 一致')
})

// 新方言还需要 `[]` 与 dollar-quote；这两条能力用合成 profile 直接验证扫描器本身。
const sqlServerProfile = { doubleDashNeedsSpace: false, supportsHashComment: false, supportsQQuote: false, identifierQuote: '[]', backslashEscapes: false }
const postgresProfile = { doubleDashNeedsSpace: false, supportsHashComment: false, supportsQQuote: false, supportsDollarQuote: true, identifierQuote: '"', backslashEscapes: false }

test('bracket identifiers hide their separators and escape the right bracket', () => {
  assert.deepEqual(scanRegion('SELECT [a;b] FROM t', 7, sqlServerProfile), { index: 12, kind: 'quotedIdent', closed: true })
  assert.deepEqual(scanRegion('SELECT [a]]b] FROM t', 7, sqlServerProfile), { index: 13, kind: 'quotedIdent', closed: true })
  assert.deepEqual(scanRegion('SELECT [a;b FROM t', 7, sqlServerProfile), { index: 18, kind: 'quotedIdent', closed: false })
  // 未声明 `[]` 的方言不把方括号当定界符，避免误伤数组字面量。
  assert.deepEqual(scanRegion('SELECT [a;b]', 7, { ...sqlServerProfile, identifierQuote: '"' }), { index: 7, kind: null, closed: true })
})

test('dollar quotes swallow separators but bind placeholders stay plain', () => {
  assert.deepEqual(scanRegion('SELECT $$a;b$$', 7, postgresProfile), { index: 14, kind: 'string', closed: true })
  assert.deepEqual(scanRegion('SELECT $tag$a;b$tag$', 7, postgresProfile), { index: 20, kind: 'string', closed: true })
  assert.deepEqual(scanRegion('SELECT $tag$abc', 7, postgresProfile), { index: 15, kind: 'string', closed: false })
  assert.deepEqual(scanRegion('SELECT $1', 7, postgresProfile), { index: 7, kind: null, closed: true })
  // 未声明该能力时 `$$` 也不是字符串定界符。
  assert.deepEqual(scanRegion('SELECT $$a;b$$', 7, { ...postgresProfile, supportsDollarQuote: false }), { index: 7, kind: null, closed: true })
})

test('production profiles keep the existing dialect behavior unchanged', () => {
  // MySQL：`#` 注释、反斜杠转义仍然生效。
  assert.equal(skipRegion('SELECT 1 # c', 9, 'mysql').kind, 'comment')
  assert.equal(skipRegion("SELECT 'a\\'b'", 7, 'mysql').index, 13)
  // Oracle：q-quote 仍然生效，`#` 不是注释。
  assert.equal(skipRegion("SELECT q'[a;b]' FROM dual", 7, 'oracle').kind, 'string')
  assert.equal(skipRegion('SELECT 1 # c', 9, 'oracle').kind, null)
})
}

// ---- sql-table-ref.test.mjs ----
{
const at = (sql, needle, dialect = 'mysql', occurrence = 0) => {
  let offset = -1
  for (let index = 0; index <= occurrence; index += 1) offset = sql.indexOf(needle, offset + 1)
  return offset < 0 ? -1 : offset + Math.floor(needle.length / 2)
}

test('plain and schema-qualified identifiers resolve to part chains', () => {
  const sql = 'SELECT * FROM app.demo WHERE id = 1'
  assert.deepEqual(identifierChainAt(sql, at(sql, 'demo'), 'mysql'), { parts: ['app', 'demo'], index: 1 })
  assert.deepEqual(identifierChainAt(sql, at(sql, 'app'), 'mysql'), { parts: ['app', 'demo'], index: 0 })
  const single = 'select * from demo'
  assert.deepEqual(identifierChainAt(single, at(single, 'demo'), 'mysql'), { parts: ['demo'], index: 0 })
})

test('identifier at token boundaries still resolves', () => {
  const sql = 'select * from demo;'
  const end = sql.indexOf('demo') + 'demo'.length
  assert.deepEqual(identifierChainAt(sql, end, 'mysql'), { parts: ['demo'], index: 0 })
  assert.deepEqual(identifierChainAt(sql, sql.indexOf('demo'), 'mysql'), { parts: ['demo'], index: 0 })
})

test('quoted identifiers follow each dialect identifier quote', () => {
  const mysql = 'select * from `my table`'
  assert.deepEqual(identifierChainAt(mysql, at(mysql, 'my table'), 'mysql'), { parts: ['my table'], index: 0 })
  const mysqlDotted = 'select * from `my db`.`my table`'
  assert.deepEqual(identifierChainAt(mysqlDotted, at(mysqlDotted, 'my table'), 'mysql'), { parts: ['my db', 'my table'], index: 1 })
  const oracle = 'select * from "APP"."EMP"'
  assert.deepEqual(identifierChainAt(oracle, at(oracle, 'EMP'), 'oracle'), { parts: ['APP', 'EMP'], index: 1 })
  const sqlserver = 'select * from [dbo].[users]'
  assert.deepEqual(identifierChainAt(sqlserver, at(sqlserver, 'users'), 'sqlserver'), { parts: ['dbo', 'users'], index: 1 })
})

test('comments and string literals do not resolve as tables', () => {
  const stringSql = "select 'demo' from demo"
  assert.equal(identifierChainAt(stringSql, at(stringSql, 'demo'), 'mysql'), undefined)
  assert.deepEqual(identifierChainAt(stringSql, at(stringSql, 'demo', 'mysql', 1), 'mysql'), { parts: ['demo'], index: 0 })
  const commentSql = 'select * from demo -- demo\nwhere id = 1'
  assert.equal(identifierChainAt(commentSql, at(commentSql, 'demo', 'mysql', 1), 'mysql'), undefined)
  const blockSql = 'select /* demo */ * from demo'
  assert.equal(identifierChainAt(blockSql, at(blockSql, 'demo'), 'mysql'), undefined)
})

test('column qualifier chains keep cursor index for table fallback', () => {
  const sql = 'select demo.id from demo'
  assert.deepEqual(identifierChainAt(sql, at(sql, 'demo'), 'mysql'), { parts: ['demo', 'id'], index: 0 })
  assert.deepEqual(identifierChainAt(sql, at(sql, 'id'), 'mysql'), { parts: ['demo', 'id'], index: 1 })
})

test('positions on isolated punctuation or whitespace return undefined', () => {
  assert.equal(identifierChainAt(' . ', 1, 'mysql'), undefined)
  assert.equal(identifierChainAt(' . ', 0, 'mysql'), undefined)
  assert.equal(identifierChainAt('', 0, 'mysql'), undefined)
})
}

// ---- table-locks.test.mjs ----
{
test('should treat missing locks as an empty list when value is undefined or null', () => {
  assert.deepEqual(sanitizeTableLocks(undefined), { ok: true, locks: [] })
  assert.deepEqual(sanitizeTableLocks(null), { ok: true, locks: [] })
})

test('should reject non-array input when locks are not an array', () => {
  for (const value of ['deny', { table: 'users', action: 'deny' }, 1, true]) {
    assert.deepEqual(sanitizeTableLocks(value), { ok: false, error: '数据锁规则必须是数组。' })
  }
})

test('should reject empty table names when table is blank', () => {
  for (const table of ['', '   ', undefined, 1]) {
    assert.deepEqual(sanitizeTableLocks([{ table, action: 'deny' }]), {
      ok: false,
      error: '第 1 条数据锁规则的表名不能为空。',
    })
  }
})

test('should reject long table names when table exceeds 128 characters', () => {
  assert.deepEqual(sanitizeTableLocks([{ table: 'a'.repeat(129), action: 'deny' }]), {
    ok: false,
    error: '第 1 条数据锁规则的表名不能超过 128 个字符。',
  })
  assert.equal(sanitizeTableLocks([{ table: 'a'.repeat(128), action: 'deny' }]).ok, true)
})

test('should reject more locks than the limit when entries exceed 200', () => {
  const locks = Array.from({ length: MAX_TABLE_LOCKS + 1 }, () => ({ table: 'users', action: 'deny' }))
  const result = sanitizeTableLocks(locks)
  assert.equal(result.ok, false)
  assert.match(result.error, new RegExp(String(MAX_TABLE_LOCKS)))
  assert.equal(sanitizeTableLocks(locks.slice(0, MAX_TABLE_LOCKS)).ok, true)
})

test('should reject invalid actions when action is not readonly or deny', () => {
  for (const action of ['read', 'DENY', 'Readonly', '', 1, undefined]) {
    assert.deepEqual(sanitizeTableLocks([{ table: 'users', action }]), {
      ok: false,
      error: '第 1 条数据锁规则的动作必须是 readonly 或 deny。',
    })
  }
})

test('should reject malformed table lock entries when element is not a plain object', () => {
  for (const entry of [null, 'users', 1, [], true]) {
    assert.deepEqual(sanitizeTableLocks([entry]), { ok: false, error: '第 1 条数据锁规则格式无效。' })
  }
})

test('should normalize valid locks and omit schema key when schema is absent', () => {
  const result = sanitizeTableLocks([{ table: ' users ', action: 'deny' }])
  assert.deepEqual(result, { ok: true, locks: [{ table: 'users', action: 'deny' }] })
  assert.equal('schema' in result.locks[0], false)
  assert.deepEqual(sanitizeTableLocks([{ schema: ' app ', table: ' orders ', action: 'readonly' }]), {
    ok: true,
    locks: [{ schema: 'app', table: 'orders', action: 'readonly' }],
  })
})

test('should reject blank schema when schema is explicitly provided', () => {
  for (const schema of ['', '   ']) {
    assert.deepEqual(sanitizeTableLocks([{ schema, table: 'users', action: 'deny' }]), {
      ok: false,
      error: '第 1 条数据锁规则的 Schema 不能为空。',
    })
  }
})

test('should deny both reads and writes when lock action is deny', () => {
  const locks = [{ table: 'users', action: 'deny' }]
  assert.deepEqual(tableLockVerdict(locks, ['users'], 'read'), { denied: true, lock: locks[0], table: 'users' })
  assert.deepEqual(tableLockVerdict(locks, ['users'], 'write'), { denied: true, lock: locks[0], table: 'users' })
})

test('should allow reads and deny writes when lock action is readonly', () => {
  const locks = [{ table: 'users', action: 'readonly' }]
  assert.deepEqual(tableLockVerdict(locks, ['users'], 'read'), { denied: false })
  assert.deepEqual(tableLockVerdict(locks, ['users'], 'write'), { denied: true, lock: locks[0], table: 'users' })
})

test('should match table names case-insensitively when rule and statement differ in case', () => {
  const locks = [{ table: 'USERS', action: 'deny' }]
  assert.equal(tableLockVerdict(locks, ['users'], 'read').denied, true)
  assert.equal(tableLockVerdict(locks, ['Users'], 'write').table, 'Users')
})

test('should prefer schema rule over table-only rule when both match', () => {
  const locks = [
    { table: 'users', action: 'deny' },
    { schema: 'app', table: 'users', action: 'readonly' },
  ]
  // 传 schema 参数时命中 schema 规则，readonly 不挡读。
  assert.deepEqual(tableLockVerdict(locks, ['users'], 'read', 'app'), { denied: false })
  assert.deepEqual(tableLockVerdict(locks, ['users'], 'write', 'app'), {
    denied: true,
    lock: locks[1],
    table: 'users',
  })
  // schema 匹配同样大小写不敏感。
  assert.equal(tableLockVerdict(locks, ['users'], 'write', 'APP').lock, locks[1])
})

test('should prefer deny over readonly when several rules match at the same level', () => {
  const locks = [
    { table: 'users', action: 'readonly' },
    { table: 'users', action: 'deny' },
  ]
  const verdict = tableLockVerdict(locks, ['users'], 'read')
  assert.equal(verdict.denied, true)
  assert.equal(verdict.lock.action, 'deny')
})

test('should allow everything when tables or locks are empty', () => {
  const locks = [{ table: 'users', action: 'deny' }]
  assert.deepEqual(tableLockVerdict(locks, [], 'read'), { denied: false })
  assert.deepEqual(tableLockVerdict(undefined, ['users'], 'write'), { denied: false })
  assert.deepEqual(tableLockVerdict([], ['users'], 'write'), { denied: false })
})

test('should deny when any involved table is locked', () => {
  const locks = [{ table: 'orders', action: 'deny' }]
  assert.deepEqual(tableLockVerdict(locks, ['users', 'orders'], 'read'), {
    denied: true,
    lock: locks[0],
    table: 'orders',
  })
})

test('should distinguish missing locks from an explicit empty array when requiring', () => {
  assert.equal(requireTableLocks(undefined), undefined)
  assert.deepEqual(requireTableLocks([]), [])
  assert.deepEqual(requireTableLocks([{ table: ' users ', action: 'deny' }]), [{ table: 'users', action: 'deny' }])
})

test('should throw a field-level error when requiring invalid locks', () => {
  assert.throws(
    () => requireTableLocks([{ table: 'users', action: 'drop' }]),
    error => error instanceof Error && /动作必须是 readonly 或 deny/.test(error.message),
  )
  assert.throws(
    () => requireTableLocks([{ table: '  ', action: 'deny' }]),
    error => error instanceof Error && /表名不能为空/.test(error.message),
  )
})

test('should reject invalid locks through the connection save validation', () => {
  const input = connectionInput()
  assert.throws(
    () => validateConnection({ ...input, tableLocks: [{ table: 'users', action: 'drop' }] }),
    error => error instanceof Error && /动作必须是 readonly 或 deny/.test(error.message),
  )
  assert.throws(
    () => validateConnection({ ...input, tableLocks: [{ table: '', action: 'deny' }] }),
    error => error instanceof Error && /表名不能为空/.test(error.message),
  )
})

test('should keep valid locks through save validation and stored normalization', () => {
  const input = connectionInput()
  const valid = { schema: ' app ', table: ' users ', action: 'readonly' }
  const saved = validateConnection({ ...input, tableLocks: [valid] })
  assert.deepEqual(saved.tableLocks, [{ schema: 'app', table: 'users', action: 'readonly' }])
  const stored = normalizeLegacyStoredSettings({
    ...input,
    password: '',
    tableLocks: [{ schema: 'app', table: 'users', action: 'readonly' }],
  })
  assert.deepEqual(stored.tableLocks, [{ schema: 'app', table: 'users', action: 'readonly' }])
  assert.equal(stored.password, undefined)
})

test('should omit tableLocks from the saved object when not provided', () => {
  const input = connectionInput()
  assert.equal('tableLocks' in validateConnection(input), false)
  assert.equal('tableLocks' in normalizeLegacyStoredSettings({ ...input, password: '' }), false)
})

test('should degrade damaged stored locks without dropping the connection', () => {
  const input = connectionInput()
  for (const tableLocks of [[{ table: '', action: 'deny' }], [{ table: 'users', action: 'drop' }], 'deny']) {
    const stored = normalizeLegacyStoredSettings({ ...input, password: '', tableLocks })
    assert.equal(stored.tableLocks, undefined)
    assert.equal(stored.host, input.host)
    assert.equal(stored.database, input.database)
  }
})

test('should drop an explicitly empty stored lock list to keep legacy shape', () => {
  const input = connectionInput()
  const stored = normalizeLegacyStoredSettings({ ...input, password: '', tableLocks: [] })
  assert.equal('tableLocks' in stored, false)
})

test('should match schema rules only when the caller supplies a schema', () => {
  const locks = [{ schema: 'app', table: 'users', action: 'deny' }]
  // authorize 输出的表名通常不带 schema，因此仅表名匹配不到 schema 规则。
  assert.deepEqual(tableLockVerdict(locks, ['users'], 'read'), { denied: false })
  // 显式传入 schema 参数后可以命中。
  assert.deepEqual(tableLockVerdict(locks, ['users'], 'read', 'app'), {
    denied: true,
    lock: locks[0],
    table: 'users',
  })
  // 表名本身写成 schema.table 时也能命中。
  assert.deepEqual(tableLockVerdict(locks, ['APP.USERS'], 'read'), {
    denied: true,
    lock: locks[0],
    table: 'APP.USERS',
  })
})
}

// ---- table-notes.test.mjs ----
{
test('should treat missing notes as an empty list when value is undefined or null', () => {
  assert.deepEqual(sanitizeTableNotes(undefined), { ok: true, notes: [] })
  assert.deepEqual(sanitizeTableNotes(null), { ok: true, notes: [] })
})

test('should reject non-array input when notes are not an array', () => {
  for (const value of ['释义', { table: 'users', summary: '用户表' }, 1, true]) {
    assert.deepEqual(sanitizeTableNotes(value), { ok: false, error: '表释义必须是数组。' })
  }
})

test('should reject malformed table note entries when element is not a plain object', () => {
  for (const entry of [null, 'users', 1, [], true]) {
    assert.deepEqual(sanitizeTableNotes([entry]), { ok: false, error: '第 1 条表释义格式无效。' })
  }
})

test('should reject empty summaries when summary is missing or whitespace only', () => {
  for (const summary of ['', '   ', undefined, 1]) {
    assert.deepEqual(sanitizeTableNotes([{ table: 'users', summary }]), {
      ok: false,
      error: '第 1 条表释义的释义不能为空。',
    })
  }
})

test('should reject long summaries when summary exceeds 200 characters', () => {
  assert.deepEqual(sanitizeTableNotes([{ table: 'users', summary: 'a'.repeat(TABLE_NOTE_MAX_CHARS + 1) }]), {
    ok: false,
    error: '第 1 条表释义的释义不能超过 200 个字符。',
  })
  assert.equal(sanitizeTableNotes([{ table: 'users', summary: 'a'.repeat(TABLE_NOTE_MAX_CHARS) }]).ok, true)
})

test('should reject more notes than the limit when entries exceed 100', () => {
  const notes = Array.from({ length: MAX_TABLE_NOTES + 1 }, (_, index) => ({
    table: `table_${index}`,
    summary: '释义',
  }))
  const result = sanitizeTableNotes(notes)
  assert.equal(result.ok, false)
  assert.match(result.error, new RegExp(String(MAX_TABLE_NOTES)))
  assert.equal(sanitizeTableNotes(notes.slice(0, MAX_TABLE_NOTES)).ok, true)
})

test('should reject invalid table and schema names when they are blank or too long', () => {
  assert.deepEqual(sanitizeTableNotes([{ table: '', summary: '释义' }]), {
    ok: false,
    error: '第 1 条表释义的表名不能为空。',
  })
  assert.deepEqual(sanitizeTableNotes([{ table: 'a'.repeat(129), summary: '释义' }]), {
    ok: false,
    error: '第 1 条表释义的表名不能超过 128 个字符。',
  })
  assert.deepEqual(sanitizeTableNotes([{ schema: '  ', table: 'users', summary: '释义' }]), {
    ok: false,
    error: '第 1 条表释义的 Schema 不能为空。',
  })
  assert.deepEqual(sanitizeTableNotes([{ schema: 'a'.repeat(129), table: 'users', summary: '释义' }]), {
    ok: false,
    error: '第 1 条表释义的 Schema 不能超过 128 个字符。',
  })
})

test('should normalize valid notes and omit schema key when schema is absent', () => {
  const result = sanitizeTableNotes([{ table: ' users ', summary: ' 用户表 ' }])
  assert.deepEqual(result, { ok: true, notes: [{ table: 'users', summary: '用户表' }] })
  assert.equal('schema' in result.notes[0], false)
  assert.deepEqual(sanitizeTableNotes([{ schema: ' app ', table: ' orders ', summary: '订单表' }]), {
    ok: true,
    notes: [{ schema: 'app', table: 'orders', summary: '订单表' }],
  })
})

test('should find a note case-insensitively when table names differ in case', () => {
  const notes = [{ schema: 'APP', table: 'Users', summary: ' 用户表 ' }]
  assert.equal(findTableNote(notes, 'app', 'users'), '用户表')
  assert.equal(findTableNote(notes, undefined, 'USERS'), undefined)
})

test('should prefer schema note over table-only note when both match', () => {
  const notes = [
    { table: 'users', summary: '通用说明' },
    { schema: 'app', table: 'users', summary: '应用库说明' },
  ]
  assert.equal(findTableNote(notes, 'app', 'users'), '应用库说明')
  assert.equal(findTableNote(notes, 'other', 'users'), '通用说明')
  assert.equal(findTableNote(notes, undefined, 'users'), '通用说明')
})

test('should return undefined when no note matches', () => {
  const notes = [{ table: 'users', summary: '用户表' }]
  assert.equal(findTableNote(notes, undefined, 'orders'), undefined)
  assert.equal(findTableNote(undefined, 'app', 'users'), undefined)
  assert.equal(findTableNote([], 'app', 'users'), undefined)
})

test('should return only matched notes keyed by the caller table names when collecting', () => {
  const notes = [
    { table: 'users', summary: '用户表' },
    { table: 'orders', summary: '订单表' },
  ]
  assert.deepEqual(collectTableNotes(notes, undefined, ['USERS', 'missing']), { USERS: '用户表' })
})

test('should prefer schema notes when collecting with a schema', () => {
  const notes = [
    { table: 'users', summary: '通用说明' },
    { schema: 'app', table: 'users', summary: '应用库说明' },
  ]
  assert.deepEqual(collectTableNotes(notes, 'app', ['users']), { users: '应用库说明' })
  assert.deepEqual(collectTableNotes(notes, 'other', ['users']), { users: '通用说明' })
})

test('should collect at most 50 notes when more tables match', () => {
  const notes = Array.from({ length: 60 }, (_, index) => ({ table: `table_${index}`, summary: `释义 ${index}` }))
  const tables = Array.from({ length: 60 }, (_, index) => `TABLE_${index}`)
  const collected = collectTableNotes(notes, undefined, tables)
  assert.equal(Object.keys(collected).length, 50)
  assert.equal(collected.TABLE_0, '释义 0')
  assert.equal(collected.TABLE_49, '释义 49')
  assert.equal('TABLE_50' in collected, false)
})

test('should distinguish missing notes from an explicit empty array when requiring', () => {
  assert.equal(requireTableNotes(undefined), undefined)
  assert.deepEqual(requireTableNotes([]), [])
  assert.deepEqual(requireTableNotes([{ table: ' users ', summary: ' 用户表 ' }]), [{ table: 'users', summary: '用户表' }])
})

test('should throw a field-level error when requiring invalid notes', () => {
  assert.throws(
    () => requireTableNotes([{ table: '', summary: '用户表' }]),
    error => error instanceof Error && /表名不能为空/.test(error.message),
  )
})

test('should reject invalid notes through the connection save validation', () => {
  const input = connectionInput()
  assert.throws(
    () => validateConnection({ ...input, tableNotes: [{ table: '', summary: '用户表' }] }),
    error => error instanceof Error && /表名不能为空/.test(error.message),
  )
  assert.throws(
    () => validateConnection({ ...input, tableNotes: [{ table: 'users', summary: 'a'.repeat(TABLE_NOTE_MAX_CHARS + 1) }] }),
    error => error instanceof Error && /释义不能超过 200 个字符/.test(error.message),
  )
})

test('should keep valid notes through save validation and stored normalization', () => {
  const input = connectionInput()
  const valid = { schema: ' app ', table: ' orders ', summary: ' 订单表 ' }
  const saved = validateConnection({ ...input, tableNotes: [valid] })
  assert.deepEqual(saved.tableNotes, [{ schema: 'app', table: 'orders', summary: '订单表' }])
  const stored = normalizeLegacyStoredSettings({
    ...input,
    password: '',
    tableNotes: [{ schema: 'app', table: 'orders', summary: '订单表' }],
  })
  assert.deepEqual(stored.tableNotes, [{ schema: 'app', table: 'orders', summary: '订单表' }])
  assert.equal(stored.password, undefined)
})

test('should omit tableNotes from the saved object when not provided', () => {
  const input = connectionInput()
  assert.equal('tableNotes' in validateConnection(input), false)
  assert.equal('tableNotes' in normalizeLegacyStoredSettings({ ...input, password: '' }), false)
})

test('should degrade damaged stored notes without dropping the connection', () => {
  const input = connectionInput()
  const damaged = [
    [{ table: '', summary: '用户表' }],
    [{ table: 'users', summary: '', action: 'x' }],
    [{ table: 'users', summary: 'a'.repeat(TABLE_NOTE_MAX_CHARS + 1) }],
    '用户表',
  ]
  for (const tableNotes of damaged) {
    const stored = normalizeLegacyStoredSettings({ ...input, password: '', tableNotes })
    assert.equal(stored.tableNotes, undefined)
    assert.equal(stored.host, input.host)
    assert.equal(stored.database, input.database)
  }
})

test('should drop an explicitly empty stored note list to keep legacy shape', () => {
  const input = connectionInput()
  const stored = normalizeLegacyStoredSettings({ ...input, password: '', tableNotes: [] })
  assert.equal('tableNotes' in stored, false)
})

test('should return an empty object when nothing matches', () => {
  assert.deepEqual(collectTableNotes([{ table: 'users', summary: '用户表' }], undefined, ['orders']), {})
  assert.deepEqual(collectTableNotes(undefined, 'app', ['users']), {})
  assert.deepEqual(collectTableNotes([], 'app', []), {})
})
}

// ---- table-rule-form.test.mjs ----
{
test('should return undefined when settings have no tableLocks', () => {
  // Arrange
  const settings = {}

  // Act
  const locks = tableLocksFromSettings(settings)

  // Assert
  assert.equal(locks, undefined)
})

test('should return a copy rather than the stored array when tableLocks exist', () => {
  // Arrange
  const stored = [{ table: 'orders', action: 'readonly' }]

  // Act
  const locks = tableLocksFromSettings({ tableLocks: stored })

  // Assert
  assert.deepEqual(locks, stored)
  assert.notEqual(locks, stored)
})

test('should return undefined when settings are missing entirely for tableNotes', () => {
  // Arrange
  const settings = undefined

  // Act
  const notes = tableNotesFromSettings(settings)

  // Assert
  assert.equal(notes, undefined)
})

test('should keep summary and schema when tableNotes are present', () => {
  // Arrange
  const stored = [{ schema: 'app', table: 'orders', summary: '订单主表' }]

  // Act
  const notes = tableNotesFromSettings({ tableNotes: stored })

  // Assert
  assert.deepEqual(notes, stored)
  assert.notEqual(notes, stored)
})

test('should treat undefined as empty list when saving tableLocks', () => {
  // Arrange
  const input = undefined

  // Act
  const result = tableLocksForSave(input)

  // Assert
  assert.deepEqual(result, { ok: true, locks: [] })
})

test('should reject an empty table name when saving tableLocks', () => {
  // Arrange
  const input = [{ table: '', action: 'readonly' }]

  // Act
  const result = tableLocksForSave(input)

  // Assert
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.error, /第 1 条/)
  assert.match(result.error, /表名不能为空/)
})

test('should reject a blank summary when saving tableNotes', () => {
  // Arrange
  const input = [{ table: 'orders', summary: '   ' }]

  // Act
  const result = tableNotesForSave(input)

  // Assert
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.error, /第 1 条/)
  assert.match(result.error, /释义不能为空/)
})

test('should expose both lock actions with readable labels', () => {
  // Arrange
  const values = TABLE_LOCK_ACTION_OPTIONS.map(option => option.value)

  // Act
  const labels = TABLE_LOCK_ACTION_OPTIONS.map(option => option.label)

  // Assert
  assert.deepEqual(values, ['readonly', 'deny'])
  assert.ok(labels.every(label => label.length > 0))
})
}
