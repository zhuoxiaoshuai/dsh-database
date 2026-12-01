import test from 'node:test'
import assert from 'node:assert/strict'
import { SchemaCache } from '../src/client/schema/schema-cache.ts'
import { mergeSnapshotConnections } from '../src/client/schema/refresh.ts'

/** 自动刷新不变量：任何自动刷新/重试/补全失败只能附加错误标记，不得清空或重建已加载目录。 */

const mysql = (id, generation = 'g1') => ({ id, generation, dialect: 'mysql', name: id, environment: 'sit', database: 'app', version: '8' })

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(predicate, timeoutMs = 6000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待条件超时')
    await delay(5)
  }
}

function catalogStub({ schemas = ['app'], tables = ['orders', 'users'] } = {}) {
  const calls = []
  const catalog = async (_connection, input) => {
    calls.push({ ...input })
    if (input.kind === 'schemas') return { items: schemas.map(name => ({ name })), collectedAt: '', source: 'test' }
    if (input.kind === 'tables') return { items: tables.map(name => ({ name, kind: 'BASE TABLE' })), more: false, collectedAt: '', source: 'test' }
    return { columns: [{ name: 'id' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  return { calls, catalog }
}

test('should keep rendered schemas and tables when every automatic refresh fails', async () => {
  const requests = []
  const cache = new SchemaCache(async (_connection, input) => {
    requests.push({ ...input })
    if (input.refresh) throw new Error('boom')
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], collectedAt: '', source: 'test' }
    return { items: [{ name: 'orders', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
  }, { emitCoalesceMs: 0 })
  const connection = mysql('keep-all')
  await cache.loadSchemas(connection)
  await cache.loadTables(connection, 'app')
  // 显式刷新失败：只允许附加错误标记。
  await assert.rejects(cache.loadSchemas(connection, { refresh: true }))
  await assert.rejects(cache.loadTables(connection, 'app', { refresh: true }))
  assert.deepEqual(cache.schemasSnapshot(connection), [{ name: 'app' }], '刷新失败不得清空库列表')
  assert.deepEqual(cache.tablesSnapshot(connection, 'app').map(row => row.name), ['orders'], '刷新失败不得清空表列表')
  assert.equal(cache.schemasStatus(connection).status, 'error')
  assert.equal(cache.tablesStatus(connection, 'app').status, 'error')
  const afterFailures = requests.length
  // 之后所有自动入口（挂载/展开/切页签/回到库）都不得再发请求。
  for (let index = 0; index < 5; index += 1) {
    await cache.loadSchemas(connection)
    await cache.loadTables(connection, 'app')
  }
  assert.equal(requests.length, afterFailures, '自动调用不得再产生请求')
  assert.deepEqual(cache.schemasSnapshot(connection), [{ name: 'app' }])
  assert.deepEqual(cache.tablesSnapshot(connection, 'app').map(row => row.name), ['orders'])
  assert.ok(cache.schemasStatus(connection).error)
})

test('should never shrink a complete table list while refreshing page by page', async () => {
  const rows = Array.from({ length: 250 }, (_, index) => ({ name: `t${String(index).padStart(3, '0')}`, kind: 'BASE TABLE' }))
  const cache = new SchemaCache(async (_connection, input) => {
    const offset = Number(input.offset ?? 0)
    return { items: rows.slice(offset, offset + 100), more: offset + 100 < rows.length, collectedAt: '', source: 'test' }
  }, { emitCoalesceMs: 0 })
  const connection = mysql('paging')
  const published = []
  cache.subscribe(() => {
    const value = cache.tablesSnapshot(connection, 'app')
    if (value) published.push(value.length)
  })
  await cache.loadTables(connection, 'app')
  assert.equal(cache.tablesSnapshot(connection, 'app').length, 250)
  published.length = 0
  await cache.loadTables(connection, 'app', { refresh: true })
  assert.equal(cache.tablesSnapshot(connection, 'app').length, 250)
  for (const length of published) assert.ok(length >= 250, `刷新过程中列表被缩短到 ${length}`)
  assert.equal(cache.tablesStatus(connection, 'app').partial, undefined)
})

test('should reject a late snapshot that would adopt the carrier backwards', async () => {
  const { calls, catalog } = catalogStub()
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0 })
  const first = mysql('carrier', 'g1')
  const next = { ...first, generation: 'g2' }
  await cache.loadSchemas(first)
  await cache.loadTables(first, 'app')
  cache.adoptGeneration(first, next)
  assert.deepEqual(cache.schemasSnapshot(next).map(row => row.name), ['app'])
  // 换代后允许各层自动刷新一次，等它落定再记录基线。
  await cache.loadSchemas(next)
  await cache.loadTables(next, 'app')
  await waitFor(() => !cache.schemasStatus(next).refreshing && !cache.tablesStatus(next, 'app').refreshing)
  const before = calls.length
  // 迟到的旧快照（g2 -> g1）：不得反向换代。
  cache.adoptGeneration(next, first)
  assert.deepEqual(cache.schemasSnapshot(next).map(row => row.name), ['app'], '新代次内容必须保留')
  assert.deepEqual(cache.tablesSnapshot(next, 'app').map(row => row.name), ['orders', 'users'])
  assert.equal(cache.schemasStatus(next).status, 'ready')
  // 新代次未被永久拉黑：自动调用直接命中，不发请求。
  await cache.loadSchemas(next)
  await cache.loadTables(next, 'app')
  assert.equal(calls.length, before, '旧快照到达后不得重发目录请求')
})

test('should not re-arm a stale refresh after it already failed', async () => {
  const calls = []
  const catalog = async (_connection, input) => {
    calls.push({ ...input })
    if (input.refresh) throw new Error('boom')
    return { items: [{ name: 'cached', kind: 'BASE TABLE' }], stale: true, collectedAt: '', source: 'cache' }
  }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0 })
  const connection = mysql('stale-once')
  await cache.loadTables(connection, 'app')
  await waitFor(() => cache.tablesStatus(connection, 'app').status === 'error')
  assert.deepEqual(cache.tablesSnapshot(connection, 'app').map(row => row.name), ['cached'])
  const afterFailure = calls.length
  // 静置与反复自动调用：一次都不再请求。
  await delay(60)
  for (let index = 0; index < 5; index += 1) await cache.loadTables(connection, 'app')
  assert.equal(calls.length, afterFailure, 'stale 刷新失败后不得被自动调用重新武装')
  assert.equal(cache.tablesStatus(connection, 'app').error !== undefined, true)
})

test('should issue no catalog request for 60 seconds of idling', async () => {
  let now = 1_000_000
  const { calls, catalog } = catalogStub()
  const cache = new SchemaCache(catalog, { now: () => now, errorBackoffMs: 1000, emitCoalesceMs: 0 })
  const connection = mysql('idle')
  await cache.loadSchemas(connection)
  await cache.loadTables(connection, 'app')
  const baseline = calls.length
  now += 60_000
  await delay(60)
  assert.equal(calls.length, baseline, '静置 60s 不得产生目录请求')
  assert.equal(cache.tablesSnapshot(connection, 'app').length, 2)
})

test('should mark only the stats layer when a stats batch fails, never reload the directory', async () => {
  const { calls, catalog } = catalogStub({ tables: ['orders'] })
  let attempts = 0
  const tableStats = async () => { attempts += 1; throw new Error('SHOW TABLE STATUS denied') }
  const cache = new SchemaCache(catalog, { tableStats, emitCoalesceMs: 0 })
  const connection = mysql('stats-isolated')
  await cache.loadTables(connection, 'app')
  const baseline = calls.length
  cache.loadTableStats(connection, 'app', ['orders'])
  await waitFor(() => cache.statsStatus(connection, 'app', 'orders')?.status === 'error')
  assert.equal(attempts, 3, '统计补全最多尝试 3 次')
  assert.equal(cache.statsStatus(connection, 'app', 'orders').status, 'error')
  assert.equal(cache.tablesStatus(connection, 'app').status, 'ready', '统计失败不得影响表目录状态')
  assert.deepEqual(cache.tablesSnapshot(connection, 'app').map(row => row.name), ['orders'])
  assert.equal(calls.length, baseline, '统计落定不得触发目录重新读取')
  // 图标落定后自动调用（重挂载）依旧零请求。
  await cache.loadTables(connection, 'app')
  assert.equal(calls.length, baseline)
})

test('should defer stats to an idle window and keep the first screen at two statements', async () => {
  const rows = Array.from({ length: 500 }, (_, index) => ({ name: `t${String(index).padStart(3, '0')}`, kind: 'BASE TABLE' }))
  const catalogCalls = []
  const statsBatches = []
  const cache = new SchemaCache(async (_connection, input) => {
    catalogCalls.push(input.kind)
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], collectedAt: '', source: 'test' }
    const offset = Number(input.offset ?? 0)
    return { items: rows.slice(offset, offset + 100), more: offset + 100 < rows.length, collectedAt: '', source: 'test' }
  }, { emitCoalesceMs: 0, tableStats: async (_connection, input) => { statsBatches.push(input.tables.length); return { items: [], source: 'test' } } })
  const connection = mysql('defer-stats')
  // 手动空闲窗口控制器：调用方以裸函数形式传入，箭头函数固定 this。
  const queue = []
  const idle = {
    idle: run => { queue.push(run); return () => { const index = queue.indexOf(run); if (index >= 0) queue.splice(index, 1) } },
    run: () => queue.shift()?.(),
  }
  await cache.loadSchemas(connection)
  let firstPaint = 0
  cache.subscribe(() => { if (!firstPaint && cache.tablesSnapshot(connection, 'app')) firstPaint = catalogCalls.length })
  const loading = cache.loadTables(connection, 'app')
  const cancel = cache.deferTableStats(connection, 'app', rows.map(row => row.name), { idle: idle.idle })
  await loading
  // 表列表到达：首屏只有 1 条 SHOW DATABASES + 1 条 SHOW FULL TABLES 首页，统计一条都不发。
  assert.equal(firstPaint, 2, '首屏语句应为 2 条')
  assert.equal(statsBatches.length, 0, '表列表到达不得立即全量排队统计')
  assert.equal(cache.tablesSnapshot(connection, 'app').length, 500, '表名/类型立即完整渲染')
  // 第一个空闲窗口只补约一屏（24 表），统计泵浦还要先让路给刚结束的前台目录请求。
  idle.run()
  assert.equal(statsBatches.length, 0, '空闲窗口回调本身不得同步发统计')
  await waitFor(() => statsBatches.length >= 6, 15000)
  assert.deepEqual(statsBatches, [24, 96, 96, 96, 96, 92], '首屏 24 + 96×4 + 剩余 92，共 6 批')
  assert.equal(cache.statsStatus(connection, 'app', 't000').status, 'ready', '后台批次最终落定')
  cancel()
})

test('should prioritize viewport-visible tables ahead of the deferred queue', async () => {
  const rows = Array.from({ length: 500 }, (_, index) => ({ name: `t${String(index).padStart(3, '0')}`, kind: 'BASE TABLE' }))
  const statsBatches = []
  let catalogCalls = 0
  const cache = new SchemaCache(async (_connection, input) => {
    catalogCalls += 1
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], collectedAt: '', source: 'test' }
    const offset = Number(input.offset ?? 0)
    return { items: rows.slice(offset, offset + 100), more: offset + 100 < rows.length, collectedAt: '', source: 'test' }
  }, { emitCoalesceMs: 0, tableStats: async (_connection, input) => { statsBatches.push([...input.tables]); return { items: [], source: 'test' } } })
  const connection = mysql('viewport-stats')
  await cache.loadTables(connection, 'app')
  const baseline = catalogCalls
  const queue = []
  const idle = {
    idle: run => { queue.push(run); return () => { const index = queue.indexOf(run); if (index >= 0) queue.splice(index, 1) } },
    run: () => queue.shift()?.(),
  }
  const cancel = cache.deferTableStats(connection, 'app', rows.map(row => row.name), { idle: idle.idle })
  // 模拟滚动到第 200 行：进入视口的 30 行逐行上报，缓存合并成一条统计语句。
  const visible = rows.slice(200, 230).map(row => row.name)
  for (const name of visible) cache.prioritizeTableStats(connection, 'app', [name])
  await waitFor(() => statsBatches.length >= 1, 6000)
  assert.deepEqual(statsBatches[0], visible, '第一条统计语句只包含视口内的表')
  await waitFor(() => visible.every(name => cache.statsStatus(connection, 'app', name)?.status === 'ready'))
  // 其余仍按列表序空闲批次补：首批 24，不因为视口优先而增加语句。
  idle.run()
  await waitFor(() => statsBatches.length >= 2, 6000)
  assert.equal(statsBatches[1].length, 24, '空闲首批仍为列表前 24 表')
  await waitFor(() => rows.every(row => cache.statsStatus(connection, 'app', row.name)?.status === 'ready'), 20000)
  assert.equal(catalogCalls, baseline, '视口优先补统计不得触发目录请求')
  const covered = new Set(statsBatches.flat())
  assert.equal(covered.size, 500, '全部表统计只各请求一次')
  const totalRows = statsBatches.reduce((sum, batch) => sum + batch.length, 0)
  assert.equal(totalRows, 500, '视口行已就绪后空闲批次跳过，不重复统计')
  cancel()
})

test('should keep a retryable stats error marker and retry only that table', async () => {
  let fail = true
  let catalogCalls = 0
  const attempts = []
  const cache = new SchemaCache(async (_connection, input) => {
    catalogCalls += 1
    return { items: [{ name: 'orders', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
  }, {
    emitCoalesceMs: 0,
    tableStats: async (_connection, input) => {
      attempts.push([...input.tables])
      if (fail) throw new Error('SHOW TABLE STATUS denied')
      return { items: [{ name: 'orders', estimatedRows: 42, dataSize: 4096, indexSize: 1024, collectedAt: '' }], source: 'test' }
    },
  })
  const connection = mysql('stats-marker')
  await cache.loadTables(connection, 'app')
  const baseline = catalogCalls
  cache.loadTableStats(connection, 'app', ['orders'])
  await waitFor(() => cache.statsStatus(connection, 'app', 'orders')?.status === 'error')
  assert.equal(attempts.length, 3, '统计最多尝试 3 次')
  assert.equal(cache.statsStatus(connection, 'app', 'orders').error, 'SHOW TABLE STATUS denied', '失败保留错误态供图标展示')
  assert.equal(catalogCalls, baseline, '统计失败不得触发目录重读')
  // 点错误图标：只重试这一张表，并绕过 8s 退避。
  fail = false
  cache.loadTableStats(connection, 'app', ['orders'], { priority: true, force: true })
  await waitFor(() => cache.statsStatus(connection, 'app', 'orders')?.status === 'ready')
  assert.equal(cache.statsSnapshot(connection, 'app', 'orders').estimatedRows, 42)
  assert.equal(catalogCalls, baseline, '统计重试同样不得触碰目录')
})

test('should ignore an empty connection snapshot once and adopt it after two consecutive empties', () => {
  const connection = mysql('empty-snapshot')
  const once = mergeSnapshotConnections([connection], [], 0)
  assert.deepEqual(once.connections, [connection], '一次空快照不得清空连接树')
  assert.equal(once.emptyStreak, 1)
  const twice = mergeSnapshotConnections(once.connections, [], once.emptyStreak)
  assert.deepEqual(twice.connections, [], '连续两次空快照才采纳')
  assert.equal(twice.emptyStreak, 2)
  const recovered = mergeSnapshotConnections([connection], [connection], 1)
  assert.deepEqual(recovered.connections, [connection])
  assert.equal(recovered.emptyStreak, 0)
})
