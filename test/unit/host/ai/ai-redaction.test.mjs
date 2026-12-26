import { emptyExecutionDocument, updateExecutionDocument, controlExecutionDocument } from '../../../../src/shared/execution-document.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EXECUTION_STATUS_LABELS, executionChain, executionChainNewestFirst, executionConclusion, executionLocalDayLabel, executionOutcomeSummary, executionTitle, groupExecutionsByLocalDay, inferExecutionType, isTerminalStatus, executionInitiator, isDisplayHistoryExecution, historyItemsForConnection, projectResultForAi } from '../../../../src/shared/execution.ts'
import { DATABASE_OPERATIONS } from '../../../../src/shared/database-actions.ts'
import { structureStatusLabel } from '../../../../src/shared/structure-outcome.ts'
import { aiResultMeta, aiResultView } from '../../../../src/host/ai-presentation.ts'
import { isLegacyRedisHistoryExecution } from '../../../../src/client/redis/history.ts'
import { redactQueryResult, selectListSources } from '../../../../src/host/ai-redaction.ts'
import { nativeErrorText } from '../../../../src/host/connect-error.mjs'
import { cardDataOf, cellOf, CARD_ROW_LIMIT, contentTextOf, receiptOf } from '../../../../src/client/ai-result-parse.ts'
import { AI_RESULT_MAX_BYTES } from '../../../../src/shared/limits.ts'

// ---- ai-executions-ui.test.mjs ----
{
test('AI execution labels and terminal states match the plugin UI contract', () => {
  assert.equal(EXECUTION_STATUS_LABELS.running, '执行中')
  assert.equal(EXECUTION_STATUS_LABELS.awaiting_confirmation, '等待确认')
  assert.equal(isTerminalStatus('running'), false)
  assert.equal(isTerminalStatus('unknown'), true)
  assert.equal(structureStatusLabel('partial'), '部分失败')
})

test('execution titles fall back without exposing tool names as the only label', () => {
  assert.equal(executionTitle({ operation: 'database_search_tables', title: '查找 XIE_CHENG 中匹配“travel”的表，定位业务表' }), '查找 XIE_CHENG 中匹配“travel”的表，定位业务表')
  assert.equal(executionTitle({
    operation: 'database_search_tables',
    sql: 'SELECT t.TABLE_NAME AS name FROM information_schema.TABLES t WHERE t.TABLE_SCHEMA=? AND (LOCATE(?,t.TABLE_NAME)>0 OR EXISTS(SELECT 1 FROM information_schema.COLUMNS c WHERE LOCATE(?,c.COLUMN_NAME)>0))\n-- params: ["XIE_CHENG","travel","travel"]',
  }), '查找 XIE_CHENG 中匹配“travel”的表，定位业务表')
  assert.equal(executionTitle({
    operation: 'database_search_tables',
    sql: 'SELECT t.TABLE_NAME AS name FROM information_schema.TABLES t WHERE t.TABLE_SCHEMA=? ORDER BY t.TABLE_NAME\n-- params: ["XIE_CHENG"]',
  }), '查找 XIE_CHENG 中的表，确认有哪些业务表')
  assert.equal(executionTitle({ operation: 'database_search_tables' }), '查找表，定位可用业务表')
  assert.equal(executionTitle({ operation: 'database_describe_table', schema: 'app', tables: ['orders'] }), '查看 app.orders 的结构，确认字段后再写查询')
  assert.equal(executionConclusion({ status: 'failed', message: '语法错误' }), '语法错误')
  assert.equal(executionConclusion({ status: 'succeeded', resultMeta: { columns: ['id'], rowCount: 2, truncated: false, elapsedMs: 1 } }), '返回 2 行')
  assert.equal(executionOutcomeSummary({
    operation: 'database_search_tables', status: 'succeeded', conclusion: '找到 122 个表。',
  }), '查询成功，返回 122 张表，可继续查下一个库。')
  assert.equal(executionOutcomeSummary({
    operation: 'database_search_tables', status: 'succeeded', tables: ['a', 'b'],
  }), '查询成功，返回 2 张表，可继续查下一个库。')
})

test('every database operation has stable title and type metadata', () => {
  const expectedTitles = {
    database_list_connections: '列出已登录连接，为后续查库准备 connectionId',
    database_import_connections: '批量登记数据库连接，供稍后在工作台补密码登录',
    database_list_schemas: '列出数据库，确认可见库和表数量',
    database_search_tables: '查找表，定位可用业务表',
    database_describe_table: '查看表结构，确认字段后再写查询',
    database_query_readonly: '执行只读查询，取得当前数据',
    database_execute_sql: '执行 SQL，取得当前数据',
    database_explain_plan: '查看执行计划，诊断索引与扫描',
    database_search_templates: '检索 SQL 经验，复用已发布的查询写法',
    database_get_template: '读取 SQL 经验原文，仍须通过当前连接策略',
    database_save_template: '保存 SQL 经验到经验库',
    database_read_collab: '读取当前 AI Query，核对用户是否已改写或接管',
    database_status: '查看工作台状态',
    database_catalog: '列出数据库，确认可见库和表数量',
    database_templates: '检索 SQL 经验，复用已发布的查询写法',
    shared_query_write: '执行写 SQL',
    workbench_shared_query: '执行当前 SQL',
    redis_status: '查看 Redis 状态', redis_keys: '扫描 Redis Key', redis_value: '读取 Redis Key', redis_execute: '执行 Redis 命令',
  }
  const expectedTypes = {
    database_list_connections: 'catalog', database_import_connections: 'tool', database_list_schemas: 'catalog',
    database_search_tables: 'catalog', database_describe_table: 'catalog', database_query_readonly: 'query', database_execute_sql: 'query',
    database_explain_plan: 'explain', database_search_templates: 'tool', database_get_template: 'tool',
    database_save_template: 'tool', database_read_collab: 'tool', database_status: 'tool',
    database_catalog: 'catalog', database_templates: 'tool',
    shared_query_write: 'write', workbench_shared_query: 'query',
    redis_status: 'tool', redis_keys: 'catalog', redis_value: 'tool', redis_execute: 'tool',
  }
  assert.deepEqual(Object.keys(expectedTitles), [...DATABASE_OPERATIONS])
  for (const operation of DATABASE_OPERATIONS) {
    assert.equal(executionTitle({ operation }), expectedTitles[operation])
    assert.equal(inferExecutionType(operation), expectedTypes[operation])
  }
  assert.equal(executionTitle({ operation: 'future_operation' }), '数据库操作')
  assert.equal(inferExecutionType('future_operation'), 'tool')
})

test('execution history groups by local calendar day and keeps newest first inside each day', () => {
  const now = new Date('2026-09-17T12:00:00')
  const item = (executionId, createdAt, updatedAt) => ({
    executionId, createdAt, updatedAt, operation: 'database_query_readonly', status: 'succeeded',
    conversationId: 'c', callId: executionId, rootCallId: executionId, tables: [], resultPersisted: false, events: [], revision: 1,
  })
  const groups = groupExecutionsByLocalDay([
    item('a', '2026-09-17T08:00:00.000Z', '2026-09-17T09:00:00.000Z'),
    item('b', '2026-09-17T02:00:00.000Z', '2026-09-17T10:00:00.000Z'),
    item('c', '2026-09-16T10:00:00.000Z', '2026-09-16T11:00:00.000Z'),
  ])
  assert.equal(groups.length, 2)
  assert.equal(executionLocalDayLabel(groups[0].dayKey, now), '今天')
  assert.deepEqual(groups[0].items.map(row => row.executionId), ['b', 'a'])
  assert.equal(executionLocalDayLabel(groups[1].dayKey, now), '昨天')
  assert.deepEqual(groups[1].items.map(row => row.executionId), ['c'])
})

test('one AI round is ordered by createdAt for the same rootCallId', () => {
  const items = [
    { executionId: 'b', rootCallId: 'root', callId: '2', createdAt: '2026-09-17T02:00:00.000Z', operation: 'database_search_tables', status: 'succeeded', conversationId: 'c', tables: [], resultPersisted: false, updatedAt: '', events: [], revision: 1 },
    { executionId: 'a', rootCallId: 'root', callId: '1', createdAt: '2026-09-17T01:00:00.000Z', operation: 'database_list_schemas', status: 'succeeded', conversationId: 'c', tables: [], resultPersisted: false, updatedAt: '', events: [], revision: 1 },
    { executionId: 'c', rootCallId: 'other', callId: '3', createdAt: '2026-09-16T03:00:00.000Z', operation: 'database_query_readonly', status: 'succeeded', conversationId: 'c', tables: [], resultPersisted: false, updatedAt: '', events: [], revision: 1 },
  ]
  const chain = executionChain(items, items[0])
  assert.deepEqual(chain.map(item => item.executionId), ['a', 'b'])
  assert.deepEqual(executionChain(items).map(item => item.executionId), ['a', 'b'])
})

test('execution chain stays on the same rootCallId and does not collapse a whole day', () => {
  const items = [
    { executionId: 'a', callId: 'a', rootCallId: 'a', createdAt: '2026-09-17T01:00:00.000Z', updatedAt: '', operation: 'database_list_schemas', status: 'succeeded', conversationId: 'c', connectionId: 'conn', tables: [], resultPersisted: false, events: [], revision: 1 },
    { executionId: 'b', callId: 'b', rootCallId: 'b', createdAt: '2026-09-17T01:05:00.000Z', updatedAt: '', operation: 'database_search_tables', status: 'succeeded', conversationId: 'c', connectionId: 'conn', tables: [], resultPersisted: false, events: [], revision: 1 },
    { executionId: 'c', callId: 'c', rootCallId: 'c', createdAt: '2026-09-17T01:10:00.000Z', updatedAt: '', operation: 'database_search_tables', status: 'succeeded', conversationId: 'c', connectionId: 'conn', tables: [], resultPersisted: false, events: [], revision: 1 },
  ]
  assert.deepEqual(executionChain(items, items[1]).map(item => item.executionId), ['b'])
})

test('step chain display puts newest execution first without changing executionChain order', () => {
  const chain = [
    { executionId: 'a', createdAt: '2026-09-17T01:00:00.000Z', operation: 'database_list_schemas', status: 'succeeded', conversationId: 'c', callId: 'a', rootCallId: 'a', tables: [], resultPersisted: false, updatedAt: '', events: [], revision: 1 },
    { executionId: 'b', createdAt: '2026-09-17T02:00:00.000Z', operation: 'database_search_tables', status: 'succeeded', conversationId: 'c', callId: 'b', rootCallId: 'b', tables: [], resultPersisted: false, updatedAt: '', events: [], revision: 1 },
  ]
  assert.deepEqual(executionChainNewestFirst(chain).map(item => item.executionId), ['b', 'a'])
})

test('writing sql from execution detail takes user control of shared query', () => {
  const start = emptyExecutionDocument('mysql')
  const next = updateExecutionDocument(start, 'SELECT 1', 'user', start.revision, { schema: 'app' })
  assert.equal(next.controller, 'user')
  assert.equal(next.text, 'SELECT 1')
  assert.throws(() => updateExecutionDocument(next, 'SELECT 2', 'ai', next.revision), /用户已接管/)
})
}

// ---- ai-presentation.test.mjs ----
{
const receipt = value => JSON.stringify(value)

test('aiResultMeta keeps columns, row count and elapsed time from a query', () => {
  const meta = aiResultMeta({}, receipt({
    ok: true,
    status: 'succeeded',
    columns: ['id', 'name'],
    rows: [['1', 'a'], ['2', 'b']],
    rowCount: 2,
    elapsedMs: 12,
    executionId: 'exe_1',
    tables: ['users'],
  }))
  assert.deepEqual(meta, {
    ok: true,
    status: 'succeeded',
    columns: ['id', 'name'],
    rowCount: 2,
    elapsedMs: 12,
    executionId: 'exe_1',
  })
})

test('aiResultMeta marks a redacted result set (rows removed on non-SIT)', () => {
  const meta = aiResultMeta({}, receipt({ ok: true, columns: ['id'], rowCount: 5, elapsedMs: 3 }))
  assert.equal(meta.redacted, true)
  assert.equal(meta.rowCount, 5)
  assert.equal('rows' in meta, false)
})

test('aiResultMeta keeps affected rows for a write', () => {
  const meta = aiResultMeta({}, receipt({ ok: true, status: 'succeeded', affectedRows: 3, elapsedMs: 40 }))
  assert.equal(meta.affectedRows, 3)
  assert.equal(meta.redacted, undefined)
})

test('aiResultMeta carries the failure code without the message body', () => {
  const meta = aiResultMeta({}, receipt({ ok: false, code: 'PARTIAL_EXECUTION', error: 'statement 2 failed', message: 'x'.repeat(400) }))
  assert.equal(meta.ok, false)
  assert.equal(meta.code, 'PARTIAL_EXECUTION')
  assert.equal(meta.error, true)
  assert.equal('message' in meta, false)
})

test('aiResultMeta truncates a very wide table and never returns undefined', () => {
  const columns = Array.from({ length: 200 }, (_, index) => `c${index}`)
  const meta = aiResultMeta({}, receipt({ ok: true, columns, rows: [columns], rowCount: 1 }))
  assert.equal(meta.columns.length, 64)
  assert.deepEqual(aiResultMeta({}, 'not json'), {})
  assert.deepEqual(aiResultMeta({}, '[1,2]'), {})
  assert.deepEqual(aiResultMeta({}, undefined), {})
})

test('aiResultMeta omits ok when the receipt never reported it', () => {
  // 回执没写 ok 不等于失败：只读工具成功时不带 ok，旧实现会填成 ok:false，
  // 让 AI 把成功显示成失败并写进会话日志。缺失、true、false 三态必须分清。
  const meta = aiResultMeta({}, receipt({ columns: ['id'], rows: [['1']], rowCount: 1, elapsedMs: 5 }))
  assert.equal('ok' in meta, false)
  assert.equal(meta.rowCount, 1)
  const view = aiResultView({}, { content: [{ type: 'text', text: 'body' }], isError: false, meta })
  assert.doesNotMatch(view.title, /失败/)
  // 明确的失败仍然必须判失败，不能因为「缺失才不输出」而丢掉失败信号。
  const failed = aiResultMeta({}, receipt({ ok: false, code: 'PARTIAL_EXECUTION' }))
  assert.equal(failed.ok, false)
})

test('aiResultView summarizes a query, a write and a failure', () => {
  const content = [{ type: 'text', text: 'body' }]
  const query = aiResultView({}, { content, isError: false, meta: { ok: true, rowCount: 12, elapsedMs: 480 } })
  assert.equal(query.title, '12 行 · 480ms')
  assert.equal(query.content, content)
  const write = aiResultView({}, { content, isError: false, meta: { ok: true, affectedRows: 3, elapsedMs: 40 } })
  assert.equal(write.title, '影响 3 行 · 40ms')
  const failed = aiResultView({}, { content, isError: true, meta: { ok: false, code: 'PARTIAL_EXECUTION' } })
  assert.equal(failed.title, '失败')
})

test('aiResultView declines when the tool produced no summary fields', () => {
  const content = [{ type: 'text', text: 'body' }]
  assert.equal(aiResultView({}, { content, isError: false }), undefined)
  assert.equal(aiResultView({}, { content, isError: false, meta: {} }), undefined)
})
}

// ---- ai-query-sync.test.mjs ----
{
test('verify-like executions are not display history', () => {
  assert.equal(inferExecutionType('database_query_readonly', 'verify'), 'verify')
  assert.equal(inferExecutionType('database_execute_sql', 'verify'), 'verify')
  assert.equal(inferExecutionType('database_execute_sql'), 'query')
  assert.equal(isDisplayHistoryExecution({ type: 'verify', operation: 'database_query_readonly', status: 'succeeded' }), false)
  assert.equal(isDisplayHistoryExecution({ type: 'query', operation: 'database_query_readonly', status: 'succeeded' }), true)
})

test('Redis history lists AI ops only', () => {
  assert.equal(isLegacyRedisHistoryExecution({ operation: 'redis_execute', initiator: 'ai' }), true)
  assert.equal(isLegacyRedisHistoryExecution({ operation: 'redis_keys', initiator: 'ai' }), true)
  assert.equal(isLegacyRedisHistoryExecution({ operation: 'redis_value', initiator: 'ai' }), true)
  assert.equal(isLegacyRedisHistoryExecution({ operation: 'redis_execute' }), false)
  assert.equal(isLegacyRedisHistoryExecution({ operation: 'redis_execute', initiator: 'user' }), false)
  assert.equal(isLegacyRedisHistoryExecution({ operation: 'redis_keys', initiator: 'user' }), false)
  assert.equal(isLegacyRedisHistoryExecution({ operation: 'redis_value', initiator: 'user' }), false)
  assert.equal(isLegacyRedisHistoryExecution({ operation: 'redis_status', initiator: 'ai' }), false)
  const sql = { connectionId: 'sql', operation: 'database_execute_sql', type: 'query', status: 'succeeded' }
  const scan = { connectionId: 'redis', operation: 'redis_keys', initiator: 'user', type: 'tool', status: 'succeeded' }
  const command = { connectionId: 'redis', operation: 'redis_execute', initiator: 'user', type: 'tool', status: 'succeeded' }
  const aiCommand = { connectionId: 'redis', operation: 'redis_execute', initiator: 'ai', type: 'tool', status: 'succeeded' }
  const aiRead = { connectionId: 'redis', operation: 'redis_value', initiator: 'ai', type: 'tool', status: 'succeeded' }
  assert.deepEqual(historyItemsForConnection([sql, scan, command, aiCommand, aiRead], 'redis', isLegacyRedisHistoryExecution).map(item => item.operation), ['redis_execute', 'redis_value'])
  assert.deepEqual(historyItemsForConnection([sql, scan, command, aiCommand, aiRead], 'sql').map(item => item.operation), ['database_execute_sql'])
})

test('AI execution history excludes user-initiated records', () => {
  const aiRun = { connectionId: 'sql', operation: 'database_execute_sql', initiator: 'ai', type: 'query', status: 'succeeded' }
  const userRun = { connectionId: 'sql', operation: 'workbench_shared_query', initiator: 'user', type: 'query', status: 'succeeded' }
  const legacyUser = { connectionId: 'sql', operation: 'workbench_shared_query', type: 'query', status: 'succeeded' }
  const legacyAi = { connectionId: 'sql', operation: 'database_query_readonly', type: 'query', status: 'succeeded' }
  const invalid = { connectionId: 'sql', operation: 'database_query_readonly', initiator: 'system', type: 'query', status: 'succeeded' }
  const items = [aiRun, userRun, legacyUser, legacyAi, invalid]
  assert.deepEqual(historyItemsForConnection(items, 'sql', undefined, 'ai').map(item => item.operation), ['database_execute_sql', 'database_query_readonly', 'database_query_readonly'])
  assert.deepEqual(historyItemsForConnection(items, 'sql', undefined, 'user').map(item => item.operation), ['workbench_shared_query', 'workbench_shared_query'])
  assert.equal(historyItemsForConnection(items, 'sql').length, 5)
  assert.equal(historyItemsForConnection([], 'sql', undefined, 'ai').length, 0)
  assert.equal(executionInitiator(userRun), 'user')
  assert.equal(executionInitiator(legacyUser), 'user')
  assert.equal(executionInitiator(legacyAi), 'ai')
  assert.equal(executionInitiator(invalid), 'ai')
})

test('explicit takeover changes controller without requiring a SQL edit', () => {
  const next = controlExecutionDocument(emptyExecutionDocument('mysql'), 'user')
  assert.equal(next.controller, 'user')
  assert.equal(next.controllerReason, 'user-takeover')
  assert.equal(next.revision, 2)
})
}

// ---- ai-redaction.test.mjs ----
{
test('default allow returns cell values when columns are reliable', () => {
  const out = redactQueryResult({
    sql: 'SELECT note FROM records', tables: ['records'], schema: 'app', connectionId: 'c1',
    columns: ['note'], rows: [['secret']], truncated: false, elapsedMs: 4, executionId: 'e1',
  })
  assert.equal(out.ok, true)
  assert.equal(out.rowCount, 1)
  assert.deepEqual(out.rows[0], ['secret'])
  assert.deepEqual(out.redaction, ['allow'])
})

test('allow mask omit apply per column and join sources omit unreliable sql', () => {
  const allowed = redactQueryResult({
    sql: 'SELECT id, note, extra FROM records', tables: ['records'], schema: 'app', connectionId: 'c1',
    columns: ['id', 'note', 'extra'], rows: [['1', 'secret', 'x']], truncated: false, elapsedMs: 1, executionId: 'e1',
    rules: [
      { column: 'id', action: 'allow' },
      { column: 'note', action: 'mask' },
    ],
  })
  assert.deepEqual(allowed.rows[0][0], '1')
  assert.equal(allowed.rows[0][1].masked, true)
  assert.equal(allowed.rows[0][2], 'x')
  assert.deepEqual(selectListSources('SELECT a.id FROM records a JOIN other b ON a.id=b.id', 1), [['a', 'id']])
  const joined = redactQueryResult({
    sql: 'SELECT a.id FROM records a JOIN other b ON a.id=b.id', tables: ['records', 'other'],
    columns: ['id'], rows: [['1']], truncated: false, elapsedMs: 1, executionId: 'e2',
    rules: [{ column: 'id', action: 'allow' }],
  })
  assert.deepEqual(joined.redaction, ['allow'])
  assert.deepEqual(joined.rows, [['1']])
  const expr = redactQueryResult({
    sql: 'SELECT COUNT(id) FROM records', tables: ['records'],
    columns: ['COUNT(id)'], rows: [['2']], truncated: false, elapsedMs: 1, executionId: 'e3',
    rules: [{ column: 'COUNT(id)', action: 'allow' }],
  })
  assert.deepEqual(expr.redaction, ['allow'])
  assert.deepEqual(expr.rows, [['2']])
})

test('tool errors pass secrets through unchanged', () => {
  const text = 'failed password=hunter2 connectString=(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=db)(PORT=1521)))'
  assert.equal(nativeErrorText(text), text)
})

test('credential text in an error stays unchanged', () => {
  assert.equal(nativeErrorText('pwd: one passwd=two password=hunter2'), 'pwd: one passwd=two password=hunter2')
  assert.equal(nativeErrorText('protectedPassword=sealed, after'), 'protectedPassword=sealed, after')
  const descriptor = 'connectString=(DESCRIPTION=(ADDRESS=(HOST=private-db)(PORT=1521)))'
  assert.equal(nativeErrorText(descriptor), descriptor)
})

test('native error text does not truncate or redact', () => {
  const text = `protectedPassword=${'s'.repeat(500)},after`
  assert.equal(nativeErrorText(text), text)
})

test('aliases cannot bypass source column redaction',()=>{
  for(const sql of ['SELECT note AS public FROM records','SELECT note public FROM records']) {
    const result=redactQueryResult({sql,tables:['records'],columns:['public'],rows:[['secret']],truncated:false,elapsedMs:1,executionId:'e',rules:[{column:'note',action:'mask'}]})
    assert.deepEqual(result.redaction,['mask'])
    assert.equal(JSON.stringify(result).includes('secret'),false)
  }
})

test('aggregates, aliases, joins and subqueries return rows with source-column rules applied', () => {
  const counted = redactQueryResult({
    sql: 'SELECT COUNT(*) AS total FROM records', tables: ['records'],
    columns: ['total'], rows: [['42']], truncated: false, elapsedMs: 1, executionId: 'e1',
  })
  assert.deepEqual(counted.redaction, ['allow'])
  assert.deepEqual(counted.rows, [['42']])

  const joined = redactQueryResult({
    sql: 'SELECT r.id, u.note AS public_note FROM records r JOIN users u ON r.id = u.record_id',
    tables: ['records', 'users'], schema: 'app', connectionId: 'c1',
    columns: ['id', 'public_note'], rows: [['1', 'secret']], truncated: false, elapsedMs: 1, executionId: 'e2',
    rules: [{ column: 'note', action: 'mask' }],
  })
  assert.deepEqual(joined.redaction, ['allow', 'mask'])
  assert.equal(joined.rows[0][0], '1')
  assert.equal(joined.rows[0][1].masked, true)
  assert.equal(JSON.stringify(joined).includes('secret'), false)

  const sub = redactQueryResult({
    sql: 'SELECT r.id, r.note FROM records r WHERE r.id IN (SELECT l.record_id FROM links l)',
    tables: ['records', 'links'], columns: ['id', 'note'], rows: [['1', 'secret']], truncated: false, elapsedMs: 1, executionId: 'e3',
    rules: [{ column: 'note', action: 'mask' }],
  })
  assert.deepEqual(sub.redaction, ['allow', 'mask'])
  assert.equal(JSON.stringify(sub).includes('secret'), false)

  // 派生表用别名藏源列：整句标识符参与判定，仍命中 note。
  const derived = redactQueryResult({
    sql: 'SELECT x FROM (SELECT note AS x FROM records) t',
    tables: ['records'], columns: ['x'], rows: [['secret']], truncated: false, elapsedMs: 1, executionId: 'e4',
    rules: [{ column: 'note', action: 'mask' }],
  })
  assert.deepEqual(derived.redaction, ['mask'])
  assert.equal(JSON.stringify(derived).includes('secret'), false)
})

test('SELECT * keeps name-based rules and credential floor', () => {
  const star = redactQueryResult({
    sql: 'SELECT * FROM records', tables: ['records'],
    columns: ['id', 'note', 'password'], rows: [['1', 'secret', 'hunter2']], truncated: false, elapsedMs: 1, executionId: 'e1',
    rules: [{ column: 'note', action: 'mask' }],
  })
  assert.deepEqual(star.redaction, ['allow', 'mask', 'mask'])
  assert.equal(JSON.stringify(star).includes('secret'), false)
  assert.equal(JSON.stringify(star).includes('hunter2'), false)
})

test('unmappable shapes stay fail-closed with omit', () => {
  const union = redactQueryResult({
    sql: 'SELECT note AS v FROM records UNION SELECT note FROM archive', tables: ['records', 'archive'],
    columns: ['v'], rows: [['secret']], truncated: false, elapsedMs: 1, executionId: 'e1',
    rules: [{ column: 'note', action: 'mask' }],
  })
  assert.deepEqual(union.redaction, ['omit'])
  assert.equal(union.rows, undefined)

  const mixed = redactQueryResult({
    sql: 'SELECT id, * FROM records', tables: ['records'],
    columns: ['id', 'note'], rows: [['1', 'secret']], truncated: false, elapsedMs: 1, executionId: 'e2',
  })
  assert.deepEqual(mixed.redaction, ['omit', 'omit'])
  assert.equal(mixed.rows, undefined)
})

test('credential floor catches sensitive source columns behind aliases or expressions', () => {
  for (const [sql, columns] of [
    ['SELECT password AS x FROM users', ['x']],
    ['SELECT COUNT(password) AS n FROM users', ['n']],
  ]) {
    const out = redactQueryResult({
      sql, tables: ['users'], columns, rows: [['hunter2']], truncated: false, elapsedMs: 1, executionId: 'e',
      rules: [{ column: columns[0], action: 'allow' }],
    })
    assert.deepEqual(out.redaction, ['mask'], sql)
    assert.equal(JSON.stringify(out).includes('hunter2'), false)
  }
})

test('cell-value floor masks Bearer and credential-bearing values in generic columns', () => {
  const base = {
    sql: 'SELECT password, note FROM users', tables: ['users'],
    columns: ['password', 'note'], rows: [['hunter2', 'Bearer abc.def.ghi']],
    truncated: false, elapsedMs: 1, executionId: 'e1',
  }
  const redacted = redactQueryResult(base)
  assert.deepEqual(redacted.redaction, ['mask', 'mask'])
  assert.equal(JSON.stringify(redacted).includes('hunter2'), false)
  assert.equal(JSON.stringify(redacted).includes('abc.def.ghi'), false)

  // 普通列里的非凭据原值原样保留。
  const ordinary = redactQueryResult({ ...base, sql: 'SELECT note FROM users', columns: ['note'], rows: [['secret']] })
  assert.deepEqual(ordinary.rows, [['secret']])

  // 显式 allow 不能绕过凭据 floor。
  const allowed = redactQueryResult({ ...base, rules: [{ column: 'password', action: 'allow' }] })
  assert.equal(allowed.redaction[0], 'mask')

  // 通用列内的 Bearer 值同样触发单元格 floor（与列名无关）。
  const bearer = redactQueryResult({
    sql: 'SELECT note FROM users', tables: ['users'], columns: ['note'], rows: [['Bearer abc.def.ghi']],
    rules: [{ column: 'note', action: 'allow' }],
  })
  assert.deepEqual(bearer.redaction, ['mask'])
  assert.equal(JSON.stringify(bearer).includes('abc.def.ghi'), false)
})

test('schema+table+column rules outrank table and column-only rules regardless of order', () => {
  const base = {
    sql: 'SELECT amount FROM orders', tables: ['orders'], schema: 'shop', connectionId: 'c1',
    columns: ['amount'], rows: [['100']], truncated: false, elapsedMs: 1, executionId: 'e1',
  }
  const columnFirst = redactQueryResult({ ...base, rules: [
    { column: 'amount', action: 'allow' },
    { table: 'orders', column: 'amount', action: 'omit' },
    { schema: 'shop', table: 'orders', column: 'amount', action: 'mask' },
  ] })
  assert.deepEqual(columnFirst.redaction, ['mask'])
  assert.deepEqual(columnFirst.rows[0][0], { masked: true, type: 'string', length: 3, empty: false })

  const specificFirst = redactQueryResult({ ...base, rules: [
    { schema: 'shop', table: 'orders', column: 'amount', action: 'mask' },
    { table: 'orders', column: 'amount', action: 'omit' },
    { column: 'amount', action: 'allow' },
  ] })
  assert.deepEqual(specificFirst.redaction, ['mask'])

  // table+column 高于 column-only。
  const tableOverColumn = redactQueryResult({ ...base, rules: [
    { column: 'amount', action: 'allow' },
    { table: 'orders', column: 'amount', action: 'omit' },
  ] })
  assert.deepEqual(tableOverColumn.redaction, ['omit'])
  assert.equal(tableOverColumn.rows, undefined)
})

test('equal priority keeps the first declared rule', () => {
  const base = {
    sql: 'SELECT amount FROM orders', tables: ['orders'], schema: 'shop', connectionId: 'c1',
    columns: ['amount'], rows: [['100']], truncated: false, elapsedMs: 1, executionId: 'e1',
  }
  const maskFirst = redactQueryResult({ ...base, rules: [
    { table: 'orders', column: 'amount', action: 'mask' },
    { table: 'orders', column: 'amount', action: 'allow' },
  ] })
  assert.deepEqual(maskFirst.redaction, ['mask'])
  const allowFirst = redactQueryResult({ ...base, rules: [
    { table: 'orders', column: 'amount', action: 'allow' },
    { table: 'orders', column: 'amount', action: 'mask' },
  ] })
  assert.deepEqual(allowFirst.redaction, ['allow'])
  assert.deepEqual(allowFirst.rows, [['100']])
})

test('explicit allow cannot bypass the built-in credential floor', () => {
  const out = redactQueryResult({
    sql: 'SELECT password FROM users', tables: ['users'], schema: 'app', connectionId: 'c1',
    columns: ['password'], rows: [['hunter2']], truncated: false, elapsedMs: 1, executionId: 'e1',
    rules: [{ schema: 'app', table: 'users', column: 'password', action: 'allow' }],
  })
  assert.deepEqual(out.redaction, ['mask'])
  assert.equal(JSON.stringify(out).includes('hunter2'), false)
})

test('should match schema and table ignoring case when rule identifiers differ from the query', () => {
  const base = {
    sql: 'SELECT amount FROM ORDERS', tables: ['ORDERS'], schema: 'SALES', connectionId: 'Conn-1',
    columns: ['amount'], rows: [['100']], truncated: false, elapsedMs: 1, executionId: 'e1',
  }
  // 规则小写（含空白）匹配大写输入。
  const ruleLower = redactQueryResult({ ...base, rules: [
    { connectionId: 'Conn-1', schema: ' sales ', table: ' orders ', column: 'amount', action: 'mask' },
  ] })
  assert.deepEqual(ruleLower.redaction, ['mask'])
  // 规则大写匹配小写输入（反向）。
  const ruleUpper = redactQueryResult({
    ...base, sql: 'SELECT amount FROM orders', tables: ['orders'], schema: 'sales',
    rules: [{ connectionId: 'Conn-1', schema: 'SALES', table: 'ORDERS', column: 'amount', action: 'mask' }],
  })
  assert.deepEqual(ruleUpper.redaction, ['mask'])
})

test('should keep connectionId matching case-sensitive when schema and table ignore case', () => {
  const out = redactQueryResult({
    sql: 'SELECT amount FROM orders', tables: ['orders'], schema: 'sales', connectionId: 'Conn-1',
    columns: ['amount'], rows: [['100']], truncated: false, elapsedMs: 1, executionId: 'e1',
    rules: [{ connectionId: 'conn-1', schema: 'SALES', table: 'ORDERS', column: 'amount', action: 'mask' }],
  })
  assert.deepEqual(out.redaction, ['allow'])
  assert.deepEqual(out.rows, [['100']])
})

test('should keep deterministic priority when rule identifiers use different case', () => {
  const base = {
    sql: 'SELECT amount FROM ORDERS', tables: ['ORDERS'], schema: 'SALES', connectionId: 'c1',
    columns: ['amount'], rows: [['100']], truncated: false, elapsedMs: 1, executionId: 'e1',
  }
  const maskWins = redactQueryResult({ ...base, rules: [
    { column: 'amount', action: 'allow' },
    { schema: 'sales', table: 'orders', column: 'amount', action: 'mask' },
  ] })
  assert.deepEqual(maskWins.redaction, ['mask'])
  const allowWins = redactQueryResult({ ...base, rules: [
    { schema: 'sales', table: 'orders', column: 'amount', action: 'allow' },
    { table: 'ORDERS', column: 'amount', action: 'mask' },
  ] })
  assert.deepEqual(allowWins.redaction, ['allow'])
})

test('SQL text runner returns authorized table provenance to non-SIT model projection', async()=>{
  const {TextOperationRunner}=await import('../../../../src/host/text-operation-runner.ts')
  const {redactQueryResult}=await import('../../../../src/host/ai-redaction.ts')
  const runner=new TextOperationRunner({valid:()=>true,connection:()=>({id:'c',generation:'g',name:'fixture',dialect:'mysql',environment:'uat',database:'app'}),document:()=>{throw Error('not requested')},acquireRun:()=> 'lease',releaseRun:()=>{},send:async()=>({columns:['note'],rows:[['allowed']],truncated:false,elapsedMs:1})})
  const outcome=await runner.run({ owner: 'owner', connectionId: 'c', generation: 'g', text: 'SELECT note FROM records', initiator: 'ai', context: {schema:'app'}, options: {sql:{sourceKind:'sql',entry:'shared-query'}} })
  assert.deepEqual(outcome.tables,['records'])
  assert.deepEqual(redactQueryResult({sql:outcome.sql,tables:outcome.tables,...outcome.result,executionId:'e'}).rows,[['allowed']])
})
}

// ---- ai-result-parse.test.mjs ----
{
const block = (value, extra = {}) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], ...extra })

test('cardDataOf rebuilds a Result from the model-visible receipt', () => {
  const data = cardDataOf({
    phase: 'result',
    args: { sql: 'select id, name from users\n  where 1=1' },
    meta: { ok: true, rowCount: 2, elapsedMs: 480 },
    ...block({ ok: true, columns: ['id', 'name'], rows: [['1', 'a'], ['2', 'b']], rowCount: 2, elapsedMs: 480 }),
  })
  assert.deepEqual(data.result.columns, ['id', 'name'])
  assert.deepEqual(data.result.rows, [['1', 'a'], ['2', 'b']])
  assert.equal(data.result.truncated, false)
  assert.equal(data.summary.rowCount, 2)
  assert.equal(data.summary.elapsedMs, 480)
  assert.equal(data.summary.shown, 2)
  // SQL 摘要只取首行，卡片头部不撑开。
  assert.equal(data.summary.sql, 'select id, name from users')
})

test('cardDataOf marks a redacted result and drops the rows', () => {
  const data = cardDataOf({ phase: 'result', meta: { ok: true, rowCount: 5, columns: ['id'] }, ...block({ ok: true, columns: ['id'], rowCount: 5 }) })
  assert.equal(data.summary.redacted, true)
  assert.equal(data.result.rows.length, 0)
  assert.match(data.result.message, /脱敏/)
})

test('cardDataOf caps rendered rows and reports truncation', () => {
  const rows = Array.from({ length: CARD_ROW_LIMIT + 50 }, (_, index) => [String(index)])
  const data = cardDataOf({ phase: 'result', meta: { ok: true, rowCount: rows.length, truncated: true }, ...block({ ok: true, columns: ['n'], rows, rowCount: rows.length, truncated: true }) })
  assert.equal(data.result.rows.length, CARD_ROW_LIMIT)
  assert.equal(data.summary.shown, CARD_ROW_LIMIT)
  assert.equal(data.summary.truncated, true)
})

test('cardDataOf returns a summary-only card when there is no result set', () => {
  const data = cardDataOf({ phase: 'result', meta: { ok: true, affectedRows: 3, elapsedMs: 40 }, ...block({ ok: true, affectedRows: 3, elapsedMs: 40 }) })
  assert.equal(data.result, undefined)
  assert.equal(data.summary.rowCount, 0)
  assert.equal(data.summary.elapsedMs, 40)
})

test('cardDataOf takes the first result set from a multi-statement receipt', () => {
  const data = cardDataOf({
    phase: 'result',
    meta: { ok: true, rowCount: 1 },
    ...block({ ok: true, statements: ['select 1', 'select 2'], steps: [{ index: 0, sql: 'select 1', status: 'succeeded', columns: ['a'], rows: [['1']] }] }),
  })
  assert.deepEqual(data.result.columns, ['a'])
  assert.equal(data.summary.statements, 2)
})

test('cardDataOf declines when the node carries no receipt and no meta', () => {
  assert.equal(cardDataOf({ phase: 'preparing' }), undefined)
  assert.equal(cardDataOf(null), undefined)
  assert.equal(cardDataOf({ content: [{ type: 'text', text: 'plain text, not json' }] }), undefined)
})

test('cellOf normalizes every value the grid may receive', () => {
  assert.equal(cellOf(null), null)
  assert.equal(cellOf(undefined), null)
  assert.equal(cellOf('a'), 'a')
  assert.equal(cellOf(42), '42')
  assert.equal(cellOf(false), 'false')
  // 非 SIT 的脱敏单元格是对象：直接交给 DataGrid 会在 value.replace 处崩。
  assert.equal(cellOf({ masked: true, type: 'string', length: 12 }), '⟨已脱敏 string 12 字符⟩')
  assert.equal(cellOf({ masked: true }), '⟨已脱敏⟩')
  assert.equal(cellOf({ a: 1 }), '{"a":1}')
})

test('contentTextOf and receiptOf tolerate the shapes a replay may carry', () => {
  assert.equal(contentTextOf({ result: { content: [{ type: 'text', text: 'nested' }] } }), 'nested')
  assert.equal(contentTextOf({ text: 'plain' }), 'plain')
  assert.equal(receiptOf({ content: [{ type: 'text', text: '{"ok":true}' }] }).ok, true)
  assert.equal(receiptOf({ content: [{ type: 'text', text: 'not json' }] }), undefined)
})
}

// ---- ai-result-projection.test.mjs ----
{
const bytes = value => new TextEncoder().encode(value).length

function result(rows, extra = {}) {
  return {
    columns: ['id', 'payload'],
    rows,
    truncated: false,
    elapsedMs: 3,
    ...extra,
  }
}

test('AI receipt keeps one row array and respects the aggregate byte budget', () => {
  const long = 'x'.repeat(200)
  const batch = Array.from({ length: 8 }, (_, index) => result(
    Array.from({ length: 500 }, (_, row) => [String(row), `${index}-${long}`]),
    { sql: `select ${index}`, stepIndex: index },
  ))
  const receipt = result(batch[0].rows, {
    batch,
    steps: batch.map((_, index) => ({ index, sql: `select ${index}`, status: 'succeeded' })),
  })

  const model = projectResultForAi(receipt, 'exec-1', false, AI_RESULT_MAX_BYTES)
  const body = JSON.stringify(model)
  assert.ok(bytes(body) <= AI_RESULT_MAX_BYTES, `回执 ${bytes(body)} 字节超过预算`)
  assert.equal(model.resultBudget.truncated, true)
  assert.ok(model.rows.length < 8 * 500, '行数组没有按总预算裁剪')
  for (const statement of model.statements || []) {
    assert.equal('rows' in statement, false, 'statements 仍带 rows')
  }
  for (const step of model.steps || []) {
    assert.equal('result' in step, false, 'steps 仍带 result')
    assert.equal('rows' in step, false, 'steps 仍带 rows')
  }
})

test('small AI receipt keeps rows and reports its size', () => {
  const model = projectResultForAi(result([['1', 'a'], ['2', 'b']]), 'exec-2', true)
  assert.deepEqual(model.rows, [['1', 'a'], ['2', 'b']])
  assert.equal(model.rowCount, 2)
  assert.equal(model.controlLost, true)
  assert.equal(model.resultBudget.truncated, false)
  assert.ok(model.resultBudget.bytes <= AI_RESULT_MAX_BYTES)
})
}
