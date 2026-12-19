import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { store } from '../../../test/support/execution-store-fixture.mjs'
import { temporaryDirectory } from '../../../test/support/temp-dir.mjs'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { clipResultPreview } from '../../../src/shared/execution.ts'
import { RESULT_PREVIEW_MAX_ROWS } from '../../../src/shared/limits.ts'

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
  for (let i = 0; i < 5; i++) {
    const record = executions.create({ conversationId: 'owner', operation: 'database_query_readonly', documentText: 'x'.repeat(700000) })
    executions.complete(record.executionId, 'succeeded', 'done', { columns: ['x'], rows: [['value']], elapsedMs: 1, truncated: false })
  }
  const before = executions.list('owner').map(record => executions.get(record.executionId, true))
  await executions.retryPersistence()
  assert.deepEqual(executions.list('owner').map(record => executions.get(record.executionId, true)), before)
  assert.equal(before.length, 5)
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

for (const sourceId of ['redis', 'kafka']) test(`${sourceId} live identity does not expand persisted business payload`, async t => {
  const directory = temporaryDirectory(t, `identity-persistence-${sourceId}-`)
  const store = new ExecutionStore(directory)
  t.after(() => store.dispose())
  const identity = { conversationId: 'owner', connectionId: 'connection', sourceId, generation: 'g',
    context: sourceId === 'redis' ? { database: '0' } : {}, queryRevision: 2,
    documentText: 'PRIVATE_BUSINESS_BODY', executedSql: 'PRIVATE_BUSINESS_BODY', initiator: 'user' }
  const record = store.create({ conversationId: 'owner', connectionId: 'connection', generation: 'g', dialect: sourceId,
    operation: `${sourceId}_execute`, documentText: identity.documentText, executedSql: identity.executedSql, identity })
  assert.deepEqual(store.get(record.executionId).identity, identity)
  const disk = readFileSync(join(directory, 'ai-executions.json'), 'utf8')
  assert.equal(disk.includes('PRIVATE_BUSINESS_BODY'), false)
})

test('restart recovery never replays unfinished requests and persists deterministic terminal reasons', t => {
  const directory = temporaryDirectory(t, 'recovery-restart-')
  const executions = new ExecutionStore(directory)
  const pending = executions.create({ conversationId: 'owner', operation: 'queued', generation: 'old' })
  const sent = executions.create({ conversationId: 'owner', operation: 'write', generation: 'old' })
  executions.transition(sent.executionId, 'running'); executions.event(sent.executionId, 'dispatched')
  const restored = new ExecutionStore(directory)
  assert.equal(restored.get(pending.executionId).status, 'cancelled')
  assert.equal(restored.get(sent.executionId).status, 'unknown')
  assert.match(restored.get(sent.executionId).conclusion, /未自动重放/)
  const disk = JSON.parse(readFileSync(join(directory, 'ai-executions.json'), 'utf8'))
  assert.ok(disk.records.every(row => ['cancelled', 'unknown'].includes(row.status)))
})

test('async storage failure keeps the latest snapshot and recovers on its bounded retry', async t => {
  const directory = temporaryDirectory(t, 'storage-retry-'), path = join(directory, 'ai-executions.json')
  const executions = new ExecutionStore(directory, 'async')
  t.after(() => executions.dispose())
  mkdirSync(path)
  const row = executions.create({ conversationId: 'owner', operation: 'query' })
  executions.complete(row.executionId, 'succeeded')
  const deadline = Date.now() + 2000
  while (!executions.storageDegraded && Date.now() < deadline) await new Promise(done => setTimeout(done, 20))
  assert.equal(executions.storageDegraded, true)
  assert.equal(executions.get(row.executionId).status, 'succeeded')
  executions.annotate(row.executionId, { title: 'latest snapshot during retry' })
  rmdirSync(path)
  const retryDeadline = Date.now() + 2500
  while (executions.storageDegraded && Date.now() < retryDeadline) await new Promise(done => setTimeout(done, 30))
  assert.equal(executions.storageDegraded, false)
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).records[0].status, 'succeeded')
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).records[0].title, 'latest snapshot during retry')
})
