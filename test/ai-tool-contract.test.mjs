/**
 * 失败分类与 next 定向：结构化信息（errno / SQLSTATE / vendorCode）优先，文案正则只做兜底。
 *
 * 改造前只有文案正则，于是「列名不存在」只能落进笼统的 validation，
 * next 还一律给 database_status —— 与错误本身无关。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { aiToolFailure, aiToolResult } from '../src/host/ai-tool-contract.ts'
import { classifySqlError, guessTableFromSql } from '../src/host/sql-error-taxonomy.ts'

const failure = (error, args = {}) => JSON.parse(aiToolFailure('database_execute_sql', error, args))
const sqlError = (message, extra = {}) => Object.assign(new Error(message), extra)

test('驱动回错误码时执行回执标为「已到库、被库拒绝」', () => {
  const parsed = failure(sqlError("Unknown column 'status'", { errno: 1054 }), {
    schema: 'nl_risk',
    sql: 'select status from nl_risk.apply_record',
  })
  assert.equal(parsed.attempt.sent, true)
  assert.equal(parsed.attempt.layer, 'upstream')
  assert.equal(parsed.attempt.target, 'nl_risk')
  assert.equal(parsed.attempt.bytes, Buffer.byteLength('select status from nl_risk.apply_record'))
  assert.match(parsed.attempt.digest, /^[0-9a-f]{16}$/)
})

test('连接类失败标为「没发出去」，避免调用方盲目重试', () => {
  const parsed = failure(sqlError('连接已断开：socket closed'), { sql: 'select 1' })
  assert.equal(parsed.attempt.sent, false)
  assert.equal(parsed.attempt.layer, 'transport')
})

test('结果未知时标为「已发、结果不确定」，让人先核验', () => {
  const parsed = failure(sqlError('写入结果未知', { effect: 'unknown' }), { sql: 'insert into t values (1)' })
  assert.equal(parsed.attempt.sent, true)
  assert.equal(parsed.attempt.layer, 'transport')
})

test('参数阶段失败标为 prepare，重试原句无意义', () => {
  const parsed = failure(sqlError('not dispatched', { phase: 'check' }), { sql: 'select 1' })
  assert.equal(parsed.attempt.sent, false)
  assert.equal(parsed.attempt.layer, 'prepare')
})

test('拿不到 sql 的失败不带执行回执', () => {
  const parsed = failure(sqlError('连接不存在'))
  assert.equal('attempt' in parsed, false)
})

test('CTE 名不会被当成真实表名指去 catalog', () => {
  assert.equal(guessTableFromSql('WITH x AS (SELECT * FROM base) SELECT * FROM x'), 'base')
  assert.equal(guessTableFromSql('WITH x AS (SELECT 1) SELECT * FROM x'), undefined)
  assert.equal(guessTableFromSql('WITH a AS (SELECT 1), b AS (SELECT 2) SELECT * FROM a'), undefined)
})

test('宿主从 worker 回执还原的真实错误形状仍能判成「已到库」', () => {
  // connection-service 还原后的形状：code/errno/sqlState 都在宿主错误对象上。
  const hostError = Object.assign(new Error("Unknown column 'status' in 'field list'"), {
    code: 'ER_BAD_FIELD_ERROR', errno: 1054, sqlState: '42S22', stage: 'execution', category: 'validation',
  })
  const parsed = failure(hostError, { sql: 'select status from apply_record' })
  assert.equal(parsed.errno, 1054)
  assert.equal(parsed.attempt.sent, true)
  assert.equal(parsed.attempt.layer, 'upstream')
  assert.equal(parsed.next[0].tool, 'database_catalog')
})

test('写操作结果未知（effect=unknown 且带 databaseCode）判为「已发、结果未知」，防重复提交', () => {
  // OceanBase-Oracle 的真实形状：driver 同时给 effect:unknown 与 databaseCode。
  const error = Object.assign(new Error('连接中断，写入结果未知'), {
    effect: 'unknown', phase: 'execute', databaseCode: '63100', category: 'transport-or-interruption',
  })
  const parsed = failure(error, { sql: 'insert into apply_record(seq_no) values (1020067)' })
  assert.equal(parsed.attempt.sent, true)
  assert.equal(parsed.attempt.layer, 'transport')
})

test('SQLSTATE 08006 判为「没发出去」，带上 sqlState 也不能算 upstream', () => {
  const parsed = failure(Object.assign(new Error('Connection reset by peer'), { sqlState: '08006' }), {
    sql: 'update apply_record set state=1',
  })
  assert.equal(parsed.category, 'disconnected')
  assert.equal(parsed.attempt.sent, false)
  assert.equal(parsed.attempt.layer, 'transport')
  assert.equal(parsed.next[0].tool, 'database_status')
})

test('worker 回执与宿主还原都必须保留 errno/sqlState', () => {
  // 这两处任何一处丢掉，只读查询的错误就会退化成「没发出去」。
  const worker = readFileSync(new URL('../src/host/connection-worker.mjs', import.meta.url), 'utf8')
  assert.match(worker, /errno:\s*error\?\.errno/)
  assert.match(worker, /sqlState:\s*error\?\.sqlState/)
  const service = readFileSync(new URL('../src/host/connection-service.ts', import.meta.url), 'utf8')
  const dispatch = readFileSync(new URL('../src/host/worker-request.ts', import.meta.url), 'utf8')
  assert.match(dispatch, /errno:\s*reply\.errno/)
  assert.match(dispatch, /sqlState:\s*reply\.sqlState/)
})

test('家族自回的 ok:false（多语句部分失败）也带执行回执', () => {
  const record = JSON.stringify({ ok: false, error: '第 2 条语句失败', steps: [{ status: 'succeeded' }, { status: 'failed' }] })
  const parsed = JSON.parse(aiToolResult('database_execute_sql', { sql: 'update t set a=1; update t set b=2' }, record))
  assert.equal(parsed.attempt.sent, true)
  assert.equal(parsed.attempt.layer, 'transport')
})

test('SCHEMA_REQUIRED 在派发前被拦下，回执标 validate 而不是「已发」', () => {
  const record = JSON.stringify({ ok: false, code: 'SCHEMA_REQUIRED', error: '请先选择 schema' })
  const parsed = JSON.parse(aiToolResult('database_execute_sql', { sql: 'select * from t' }, record))
  assert.equal(parsed.attempt.sent, false)
  assert.equal(parsed.attempt.layer, 'validate')
})

test('1054 归为缺列，并直接指向表结构', () => {
  const parsed = failure(sqlError("Unknown column 'status' in 'field list'", { errno: 1054 }), {
    schema: 'nl_risk',
    sql: 'select status from nl_risk.apply_record',
  })
  assert.equal(parsed.ok, false)
  assert.equal(parsed.category, 'validation')
  assert.equal(parsed.cause, 'missing-column')
  assert.equal(parsed.retryable, false)
  assert.equal(parsed.errno, 1054)
  assert.equal(parsed.next[0].tool, 'database_catalog')
  assert.equal(parsed.next[0].args.kind, 'table')
  assert.equal(parsed.next[0].args.schema, 'nl_risk')
  assert.equal(parsed.next[0].args.table, 'apply_record')
})

test('1146 归为缺表，指向表清单而不是连接状态', () => {
  const parsed = failure(sqlError("Table 'nl_risk.apply_record' doesn't exist", { errno: 1146 }), {
    schema: 'nl_risk',
    sql: 'select 1 from nl_risk.apply_record',
  })
  assert.equal(parsed.cause, 'missing-table')
  assert.equal(parsed.next[0].tool, 'database_catalog')
  assert.equal(parsed.next[0].args.kind, 'tables')
  assert.equal(parsed.next[0].args.search, 'apply_record')
})

test('1045 归为权限问题，明确说重试无效', () => {
  const parsed = failure(sqlError('Access denied for user', { errno: 1045 }))
  assert.equal(parsed.category, 'permission-denied')
  assert.equal(parsed.retryable, false)
  assert.equal(parsed.next[0].tool, 'database_status')
  assert.match(parsed.next[0].note, /重试同一条一定还是失败/)
})

test('语句超时先回看执行记录，不重放写命令', () => {
  const parsed = failure(sqlError('Query inactivity timeout', { code: 'PROTOCOL_SEQUENCE_TIMEOUT' }), { sql: 'select 1', taskId: 'task-1' })
  assert.equal(parsed.category, 'timeout')
  // 建议是「先回看、不要重放」：信封必须同步标不可重试，否则与 next 自相矛盾。
  assert.equal(parsed.retryable, false)
  assert.equal(parsed.next[0].tool, 'database_history')
  assert.equal(parsed.next[0].args.taskId, 'task-1')
})

test('查询超时按原行数收窄，不放大原请求', () => {
  const timeout = () => sqlError('Query inactivity timeout', { code: 'PROTOCOL_SEQUENCE_TIMEOUT' })
  const narrowed = JSON.parse(aiToolFailure('database_query', timeout(), { sql: 'select 1', limit: 10 }))
  assert.equal(narrowed.next[0].args.limit, 10)
  const capped = JSON.parse(aiToolFailure('database_query', timeout(), { sql: 'select 1' }))
  assert.equal(capped.next[0].args.limit, 200)
  const oversized = JSON.parse(aiToolFailure('database_query', timeout(), { sql: 'select 1', limit: 5000 }))
  assert.equal(oversized.next[0].args.limit, 200)
})

test('SQLSTATE 与 Oracle vendor code 都能识别', () => {
  assert.equal(classifySqlError({ sqlState: '42S02' }).cause, 'missing-table')
  assert.equal(classifySqlError({ sqlState: '42S22' }).cause, 'missing-column')
  assert.equal(classifySqlError({ sqlState: '08006' }).category, 'disconnected')
  assert.equal(classifySqlError({ databaseCode: 'ORA-00942' }).cause, 'missing-table')
  assert.equal(classifySqlError({ databaseCode: 'ORA-01031' }).category, 'permission-denied')
})

test('没有结构化字段时退回文案正则，行为与改造前一致', () => {
  const parsed = failure(sqlError('Unknown column encountered'))
  assert.equal(parsed.category, 'execution-failed')
  // 认不出原因时不要编造定向建议。
  assert.equal(parsed.cause, undefined)
})

test('连接类 code 仍走原有分类', () => {
  const parsed = failure(sqlError('连接已换代', { code: 'connection_stale' }))
  assert.equal(parsed.category, 'connection-changed')
})

test('从 SQL 里抽表名用于定向建议', () => {
  assert.equal(guessTableFromSql('select * from `db`.`tbl`'), 'tbl')
  assert.equal(guessTableFromSql('insert into t values (1)'), 't')
  assert.equal(guessTableFromSql('update `t2` set a=1'), 't2')
  assert.equal(guessTableFromSql('select 1'), undefined)
})

test('既有 ok:false 形状经总闸补齐信封且不丢原始字段', () => {
  const input = JSON.stringify({
    ok: false,
    status: 'failed',
    executionId: 'e1',
    error: 'Duplicate entry',
    phase: 'execute',
    steps: [{ index: 1 }],
    statements: [{ sql: 'insert into t values (1)' }],
  })
  const out = JSON.parse(aiToolResult('database_execute_sql', { sql: 'insert into t values (1)' }, input))
  assert.equal(out.ok, false)
  assert.equal(out.category, 'execution-failed')
  assert.equal(out.code, 'execution-failed')
  assert.equal(out.retryable, false)
  assert.ok(Array.isArray(out.next))
  // 家族自有字段必须原样保留。
  assert.deepEqual(out.steps, [{ index: 1 }])
  assert.deepEqual(out.statements, [{ sql: 'insert into t values (1)' }])
  assert.equal(out.executionId, 'e1')
  assert.equal(out.phase, 'execute')
})

test('软失败补齐字段，且不被误标为截断', () => {
  const input = JSON.stringify({ ok: false, error: '必须提供 schema 后再执行。' })
  const out = JSON.parse(aiToolResult('database_execute_sql', {}, input))
  assert.equal(out.category, 'validation')
  assert.equal(out.code, 'validation')
  assert.ok(Array.isArray(out.next))
  assert.deepEqual(out.resultMeta, { tool: 'database_execute_sql', truncated: false, reasons: [] })
})

test('成功回包不受总闸影响', () => {
  const input = JSON.stringify({ ok: true, columns: ['a'], rows: [[1]] })
  const out = JSON.parse(aiToolResult('database_execute_sql', {}, input))
  assert.equal(out.category, undefined)
  assert.equal(out.message, undefined)
  assert.deepEqual(out.rows, [[1]])
})
