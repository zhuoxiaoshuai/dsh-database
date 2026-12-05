import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { temporaryDirectory } from './helpers.mjs'
import { ExecutionStore } from '../src/host/execution-store.ts'
import { canTransition, clipResultPreview } from '../src/shared/execution.ts'
import { RESULT_PREVIEW_MAX_ROWS } from '../src/shared/limits.ts'

function store(t) {
  const { directory, cleanup } = temporaryDirectory('ai-exec-')
  const executions = new ExecutionStore(directory)
  t.after(async () => { await executions.dispose(); cleanup() })
  return { executions, directory }
}

test('task id is stored and filters execution history', t => {
  const { executions } = store(t)
  const one = executions.create({ conversationId: 'c1', taskId: 'task-20261202-aaaa', callId: 'call-a', operation: 'database_execute_sql', sql: 'SELECT 1', initiator: 'ai' })
  executions.create({ conversationId: 'c1', taskId: 'task-20261202-bbbb', callId: 'call-b', operation: 'database_execute_sql', sql: 'SELECT 2', initiator: 'ai' })
  assert.equal(one.taskId, 'task-20261202-aaaa')
  assert.equal(executions.list('c1', 'task-20261202-aaaa').length, 1)
  assert.equal(executions.list('c1', 'task-20261202-aaaa')[0].executionId, one.executionId)
  assert.equal(executions.list('c1', 'task-20261202-missing').length, 0)
  assert.equal(executions.get(one.executionId).taskId, 'task-20261202-aaaa')
})


test('task id survives a plugin restart', async t => {
  const { directory, cleanup } = temporaryDirectory('ai-exec-')
  const first = new ExecutionStore(directory)
  const record = first.create({ conversationId: 'c1', taskId: 'task-20261202-restart', callId: 'call-restart', operation: 'database_execute_sql', sql: 'SELECT 1', initiator: 'ai' })
  await first.dispose()
  const second = new ExecutionStore(directory)
  t.after(async () => { await second.dispose(); cleanup() })
  assert.equal(second.get(record.executionId)?.taskId, 'task-20261202-restart')
  assert.equal(second.list('c1', 'task-20261202-restart').length, 1)
})

test('execution status machine rejects backward transitions', () => {
  assert.equal(canTransition('preparing', 'checking'), true)
  assert.equal(canTransition('checking', 'running'), true)
  assert.equal(canTransition('succeeded', 'running'), false)
  assert.equal(canTransition('failed', 'preparing'), false)
})

test('result previews clip columns and every row to 64 cells', () => {
  const columns = Array.from({ length: 70 }, (_, index) => `c${index}`)
  const row = Array.from({ length: 70 }, (_, index) => String(index))
  const preview = clipResultPreview({ columns, rows: [row], truncated: false, elapsedMs: 1 })
  assert.equal(preview?.columns.length, 64)
  assert.equal(preview?.rows[0].length, 64)
  assert.equal(preview?.rows[0][63], '63')
  const batched = clipResultPreview({
    columns: ['b'], rows: [['2']], truncated: false, elapsedMs: 2,
    batch: [
      { columns: ['a'], rows: [['1']], truncated: false, elapsedMs: 1, sql: 'SELECT 1' },
      { columns: ['b'], rows: [['2']], truncated: false, elapsedMs: 1, sql: 'SELECT 2' },
    ],
  })
  assert.equal(batched?.batch?.length, 2)
  assert.equal(batched?.batch?.[0].sql, 'SELECT 1')
})

test('result previews survive records missing columns or sqlSource columns', () => {
  // 历史记录里的残缺结果不能让整段历史读取抛错：同函数 273/281/287/290 行都已兜底，这两处必须一致。
  const missingColumns = clipResultPreview({ rows: [['x']], truncated: false, elapsedMs: 1, sqlSource: { dialect: 'mysql', columns: [] } })
  assert.deepEqual(missingColumns?.columns, [])
  const missingSourceColumns = clipResultPreview({ columns: ['a'], rows: [['x']], truncated: false, elapsedMs: 1, sqlSource: { dialect: 'mysql' } })
  assert.deepEqual(missingSourceColumns?.sqlSource?.columns, [])
})

test('execution store isolates conversations, keeps call ids, and persists a clipped preview', async t => {
  const { executions, directory } = store(t)
  const a = executions.create({ conversationId: 'c1', callId: 'call-a', rootCallId: 'root-a', operation: 'database_query_readonly', sql: 'SELECT 1', params: ['secret'], initiator: 'ai' })
  executions.create({ conversationId: 'c2', callId: 'call-b', operation: 'database_list_schemas', initiator: 'user' })
  assert.equal(executions.list('c1').length, 1)
  assert.equal(executions.list('c1')[0].callId, 'call-a')
  assert.equal(executions.list('c1')[0].initiator, 'ai')
  assert.equal(Object.hasOwn(executions.list('c1')[0], 'resultPreview'), false)
  // 执行历史仍按会话归属过滤：c2 的主题查询不会出现在 c1 的列表里。
  assert.equal(executions.list('c2').length, 1)
  assert.equal(executions.list('c2')[0].callId, 'call-b')
  executions.complete(a.executionId, 'succeeded', 'ok', { columns: ['note'], rows: [['secret-value']], truncated: false, elapsedMs: 3 })
  const disk = readFileSync(join(directory, 'ai-executions.json'), 'utf8')
  assert.equal(disk.includes('secret-value'), true)
  assert.equal(disk.includes('password'), false)
  assert.equal(disk.includes('protectedPassword'), false)
  const persisted = JSON.parse(disk).records.find(row => row.callId === 'call-a')
  assert.equal(persisted.paramSummary[0].type, 'string')
  assert.equal(persisted.initiator, 'ai')
  const listed = executions.list('c1')[0]
  assert.equal(listed.result, undefined)
  const live = executions.get(a.executionId, true)
  assert.deepEqual(live?.result?.rows[0], ['secret-value'])
  const reloaded = new ExecutionStore(directory)
  t.after(() => reloaded.dispose())
  const restored = reloaded.get(a.executionId, true)
  assert.equal(restored?.resultMeta?.rowCount, 1)
  assert.deepEqual(restored?.result?.rows[0], ['secret-value'])
  assert.equal(restored?.resultMissing, false)
})

test('execution store writes an explicit subject and backfills legacy records', async t => {
  const { executions, directory } = store(t)
  const userRun = executions.create({ conversationId: 'c1', operation: 'workbench_shared_query' })
  const aiRun = executions.create({ conversationId: 'c1', operation: 'database_query_readonly' })
  assert.equal(executions.get(userRun.executionId)?.initiator, 'user')
  assert.equal(executions.get(aiRun.executionId)?.initiator, 'ai')
  // 历史文件缺少主体字段：读取时按操作语义回填，并随下一次落盘写回。
  writeFileSync(join(directory, 'ai-executions.json'), JSON.stringify({
    version: 2,
    records: [{
      executionId: 'legacy-user', conversationId: 'c1', callId: '', rootCallId: '', operation: 'workbench_shared_query',
      status: 'succeeded', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', events: [], revision: 1,
    }],
  }))
  const reloaded = new ExecutionStore(directory)
  t.after(() => reloaded.dispose())
  assert.equal(reloaded.get('legacy-user')?.initiator, 'user')
  const disk = JSON.parse(readFileSync(join(directory, 'ai-executions.json'), 'utf8'))
  assert.equal(disk.records.find(row => row.executionId === 'legacy-user').initiator, 'user')
})

test('execution store keeps query draft sql across reload', async t => {
  const { executions, directory } = store(t)
  const record = executions.create({ conversationId: 'c1', operation: 'database_search_tables', sql: 'SELECT TABLE_NAME FROM information_schema.TABLES' })
  executions.annotate(record.executionId, { draft: { kind: 'query', sql: 'SELECT * FROM `demo`.`users` LIMIT 100' } })
  const reloaded = new ExecutionStore(directory)
  t.after(() => reloaded.dispose())
  const restored = reloaded.get(record.executionId)
  assert.equal(restored?.sql, 'SELECT TABLE_NAME FROM information_schema.TABLES')
  assert.equal(restored?.draft?.kind, 'query')
  assert.match(String(restored?.draft?.sql || ''), /SELECT \*/)
})

test('generation invalidation does not apply late results to a new generation', async t => {
  const { executions } = store(t)
  const record = executions.create({ conversationId: 'c1', connectionId: 'db1', generation: 'g1', operation: 'database_query_readonly' })
  executions.transition(record.executionId, 'checking')
  executions.transition(record.executionId, 'running')
  executions.event(record.executionId, 'dispatched')
  executions.invalidateGeneration('db1', 'g1', 'reconnect')
  assert.equal(executions.get(record.executionId)?.status, 'unknown')
  executions.complete(record.executionId, 'succeeded', 'late', { columns: ['id'], rows: [['1']], truncated: false, elapsedMs: 1 })
  assert.equal(executions.get(record.executionId)?.status, 'unknown')
  assert.ok(executions.get(record.executionId)?.events.some(event => event.kind === 'late-result'))
})

test('cancelled manual SQL keeps an already received committed prefix after reload', async t => {
  const { executions, directory } = store(t)
  const record = executions.create({ conversationId: 'c1', operation: 'workbench_shared_query', sql: 'INSERT INTO t VALUES (1); UPDATE t SET id=2' })
  executions.transition(record.executionId, 'running')
  executions.cancel(record.executionId, true)
  const partial = { columns: [], rows: [], truncated: false, elapsedMs: 1,
    steps: [{ index: 0, sql: 'INSERT INTO t VALUES (1)', status: 'succeeded', affectedRows: 1 }, { index: 1, sql: 'UPDATE t SET id=2', status: 'unknown' }],
    batch: [{ columns: [], rows: [], truncated: false, elapsedMs: 1, affectedRows: 1, sql: 'INSERT INTO t VALUES (1)', stepIndex: 0 }] }
  executions.complete(record.executionId, 'unknown', '执行已取消。', partial)
  const restored = new ExecutionStore(directory)
  t.after(() => restored.dispose())
  const saved = restored.get(record.executionId, true)
  assert.equal(saved?.status, 'unknown')
  assert.equal(saved?.resultPersisted, true)
  assert.equal(saved?.result?.steps?.[0].status, 'succeeded')
  assert.equal(saved?.result?.steps?.[1].status, 'unknown')
  assert.equal(saved?.result?.batch?.[0].sql, 'INSERT INTO t VALUES (1)')
})

test('store caps conversations and cancel before dispatch is cancelled', async t => {
  const { executions } = store(t)
  for (let i = 0; i < 102; i++) { const row = executions.create({ conversationId: 'c1', operation: 'n' + i }); executions.complete(row.executionId, 'succeeded') }
  assert.equal(executions.list('c1').length, 100)
  const record = executions.create({ conversationId: 'c1', operation: 'active' })
  executions.cancel(record.executionId, false)
  assert.equal(executions.get(record.executionId)?.status, 'cancelled')
})

test('store caps each conversation connection bucket independently', async t => {
  const { executions } = store(t)
  for (let i = 0; i < 102; i++) {
    const row = executions.create({ conversationId: 'c1', connectionId: 'db1', operation: 'db1-' + i }); executions.complete(row.executionId, 'succeeded')
  }
  for (let i = 0; i < 50; i++) {
    const row = executions.create({ conversationId: 'c1', connectionId: 'db2', operation: 'db2-' + i }); executions.complete(row.executionId, 'succeeded')
  }
  const listed = executions.list('c1')
  assert.equal(listed.filter(row => row.connectionId === 'db1').length, 100)
  assert.equal(listed.filter(row => row.connectionId === 'db2').length, 50)
  assert.equal(listed.length, 150)
})

test('store keeps in-flight records when trimming a connection bucket', async t => {
  const { executions } = store(t)
  for (let i = 0; i < 100; i++) {
    const row = executions.create({ conversationId: 'c1', connectionId: 'db1', operation: 'done-' + i })
    executions.complete(row.executionId, 'succeeded', 'ok')
  }
  const active = executions.create({ conversationId: 'c1', connectionId: 'db1', operation: 'still-running' })
  executions.transition(active.executionId, 'running')
  for (let i = 0; i < 5; i++) {
    const row = executions.create({ conversationId: 'c1', connectionId: 'db1', operation: 'new-done-' + i })
    executions.complete(row.executionId, 'succeeded', 'ok')
  }
  assert.ok(executions.get(active.executionId))
  assert.equal(executions.list('c1').filter(row => row.connectionId === 'db1').length, 100)
})

test('execution store clips preview to the unified row cap and drops oldest previews to keep the file budget', async t => {
  const { executions, directory } = store(t)
  const fat = executions.create({ conversationId: 'c1', operation: 'fat', initiator: 'user' })
  executions.complete(fat.executionId, 'succeeded', 'ok', {
    columns: ['note'],
    rows: Array.from({ length: RESULT_PREVIEW_MAX_ROWS * 2 }, (_, i) => [`row-${i}-${'x'.repeat(80)}`]),
    truncated: false,
    elapsedMs: 1,
  })
  const preview = executions.get(fat.executionId, true)?.result
  // 预览行数上限与单次查询上限统一（500），不再单独保留 100 行。
  assert.equal(preview?.rows.length, RESULT_PREVIEW_MAX_ROWS)
  for (let i = 0; i < 40; i++) {
    const rec = executions.create({ conversationId: 'c1', operation: 'bulk-' + i, initiator: 'ai' })
    executions.complete(rec.executionId, 'succeeded', 'ok', {
      columns: ['blob'],
      rows: Array.from({ length: 100 }, () => ['y'.repeat(400)]),
      truncated: false,
      elapsedMs: 1,
    })
  }
  const disk = readFileSync(join(directory, 'ai-executions.json'), 'utf8')
  assert.ok(Buffer.byteLength(disk) <= 2 * 1024 * 1024)
  assert.equal(disk.includes('password'), false)
})

test('execution store persists title reason conclusion and failed conclusions', async t => {
  const { executions, directory } = store(t)
  const ok = executions.create({
    conversationId: 'c1', operation: 'database_search_tables', title: '查找 app 中的表', reason: '为定位匹配的业务表。', initiator: 'ai',
  })
  executions.complete(ok.executionId, 'succeeded', undefined, undefined, '找到 12 个表。')
  const fail = executions.create({ conversationId: 'c1', operation: 'database_query_readonly', title: '执行只读查询' })
  executions.complete(fail.executionId, 'failed', '语法错误')
  const disk = JSON.parse(readFileSync(join(directory, 'ai-executions.json'), 'utf8'))
  const savedOk = disk.records.find(row => row.executionId === ok.executionId)
  assert.equal(savedOk.title, '查找 app 中的表')
  assert.equal(savedOk.reason, '为定位匹配的业务表。')
  assert.equal(savedOk.conclusion, '找到 12 个表。')
  const reloaded = new ExecutionStore(directory)
  t.after(() => reloaded.dispose())
  assert.equal(reloaded.get(ok.executionId)?.conclusion, '找到 12 个表。')
  assert.equal(reloaded.get(fail.executionId)?.conclusion, '语法错误')
})

test('async persist defers disk writes and converges on dispose', async t => {
  const { directory, cleanup } = temporaryDirectory('ai-exec-async-')
  const executions = new ExecutionStore(directory, 'async')
  t.after(async () => { await executions.dispose(); cleanup() })
  const record = executions.create({ conversationId: 'c1', operation: 'async-test', initiator: 'ai' })
  executions.complete(record.executionId, 'succeeded', 'ok', { columns: ['a'], rows: [['1']], truncated: false, elapsedMs: 1 })
  // 异步模式：内存立即可见
  assert.equal(executions.get(record.executionId)?.status, 'succeeded')
  const file = join(directory, 'ai-executions.json')
  // dispose 后写链收敛：磁盘即最新（无论写盘发生在 create 后还是 complete 后，最终都是 complete 态）
  await executions.dispose()
  const disk = JSON.parse(readFileSync(file, 'utf8'))
  const saved = disk.records.find(row => row.executionId === record.executionId)
  assert.ok(saved)
  assert.equal(saved.status, 'succeeded')
  assert.equal(saved.conclusion, '返回 1 行')
  // 高频写合并：同刻多次修改只落盘最终状态（这里复用已收敛的文件再验证一次内容正确性）
  const reloaded = new ExecutionStore(directory, 'async')
  t.after(() => reloaded.dispose())
  assert.deepEqual(reloaded.get(record.executionId, true)?.result?.rows[0], ['1'])
})

test('wait reports a gap after workbench events fall out of the log window', async t => {
  const { executions } = store(t)
  executions.emitWorkbench('c1', { type: 'QUERY_CHANGED', connectionId: 'a', sql: 'SELECT 1', queryRevision: 1 })
  const first = await executions.wait('c1', 0, 1)
  assert.equal(first.gap, false)
  const seen = first.revision
  for (let i = 0; i < 90; i++) executions.emitWorkbench('c1', { type: 'EXECUTION_FINISHED', connectionId: 'x', executionId: `e${i}` })
  const page = await executions.wait('c1', seen, 1)
  assert.equal(page.gap, true)
})


test('unknown terminal remains pending until lifecycle settlement and accepts late facts', async t => {
  const { executions } = store(t)
  const record = executions.create({ conversationId: 'owner', operation: 'knowledge_sql_execute' })
  const controller = new AbortController()
  executions.attachAbort(record.executionId, controller)
  executions.transition(record.executionId, 'checking'); executions.transition(record.executionId, 'running')
  executions.cancel(record.executionId, true)
  assert.equal(executions.get(record.executionId, true).receiptPending, true)
  executions.complete(record.executionId, 'unknown', 'late', { columns: [], rows: [], truncated: false, elapsedMs: 1, steps: [{index:0,sql:'SELECT 1',status:'succeeded'},{index:1,sql:'SELECT 2',status:'unknown'}] })
  assert.equal(executions.get(record.executionId, true).result.steps.length, 2)
  executions.releaseAbort(record.executionId, controller)
  assert.equal(executions.get(record.executionId, true).receiptPending, false)
  assert.equal(executions.get(record.executionId).status, 'unknown')
})
test('disk serialization budget and persistence retry do not evict live facts', async t => {
  const { executions } = store(t)
  for (let i=0;i<5;i++) {
    const record=executions.create({conversationId:'owner',operation:'database_query_readonly', documentText:'x'.repeat(700000)})
    executions.complete(record.executionId,'succeeded','done',{columns:['x'],rows:[['value']],elapsedMs:1,truncated:false})
  }
  const before=executions.list('owner').map(record=>executions.get(record.executionId,true))
  await executions.retryPersistence()
  assert.deepEqual(executions.list('owner').map(record=>executions.get(record.executionId,true)),before)
  assert.equal(before.length,5)
})

test('large preview budget is trimmed in one serialization pass instead of one pass per dropped preview', async t => {
  const { directory, cleanup } = temporaryDirectory('ai-exec-big-')
  // 2000 条终态记录、合计约 2.4MB 预览：复现评审里 annotate 触发秒级阻塞的规模。
  const rows = Array.from({ length: 10 }, () => ['x'.repeat(30), 'y'.repeat(30), 'z'.repeat(30), 'w'.repeat(30)])
  const records = Array.from({ length: 2000 }, (_, index) => {
    const updatedAt = new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString()
    return {
      executionId: `e${index}`, conversationId: `c${index % 20}`, callId: '', rootCallId: '', connectionId: 'db1', generation: 'g1',
      operation: 'database_query_readonly', status: 'succeeded', createdAt: updatedAt, updatedAt, events: [], revision: 1,
      initiator: 'ai', historyVisible: false,
      resultPreview: { columns: ['a', 'b', 'c', 'd'], rows, truncated: false, elapsedMs: 1 },
      resultMeta: { columns: ['a', 'b', 'c', 'd'], rowCount: rows.length, truncated: false, elapsedMs: 1 },
    }
  })
  writeFileSync(join(directory, 'ai-executions.json'), JSON.stringify({ version: 2, records }))
  const executions = new ExecutionStore(directory)
  t.after(async () => { await executions.dispose(); cleanup() })
  assert.equal(executions.list('c0').length, 100)

  // 整表序列化次数是复杂度指标：旧实现每丢一条预览就重跑一次。
  let wholeDocumentPasses = 0
  const original = JSON.stringify
  JSON.stringify = function (value, ...rest) {
    if (value && typeof value === 'object' && Array.isArray(value.records) && value.records.length > 1) wholeDocumentPasses += 1
    return original.call(this, value, ...rest)
  }
  const started = performance.now()
  try {
    executions.annotate('e0', { verdict: 'pass', checks: [] })
  } finally {
    JSON.stringify = original
  }
  const elapsed = performance.now() - started

  assert.equal(wholeDocumentPasses, 0, '预算裁剪不得整表重复序列化')
  assert.ok(elapsed < 1000, `2000 条 / 2.4MB 时 annotate 仍耗时 ${elapsed.toFixed(1)}ms，已进入秒级`)
  const disk = readFileSync(join(directory, 'ai-executions.json'), 'utf8')
  assert.ok(Buffer.byteLength(disk) <= 2 * 1024 * 1024, '落盘必须回到 2MB 预算内')
  // 落盘裁剪只影响磁盘，内存事实（含预览）不能被驱逐。
  assert.equal(executions.get('e0', true)?.result?.rows.length, rows.length)
})
