import test from 'node:test'
import assert from 'node:assert/strict'
import { CatalogOwner } from '../../../src/client/sql/catalog-owner.ts'
import { SchemaCache } from '../../../src/client/schema/schema-cache.ts'
import { refreshCatalogLayer } from '../../../src/client/schema/refresh.ts'
import { buildChartGeometry, linePath, numericColumnIndexes, parseChartNumber, truncateChartLabel, CHART_LABEL_MAX } from '../../../src/client/charts/chart-geometry.ts'
import { connectionEnvironmentTag, connectionTypeTag } from '../../../src/client/workspace/shell/connection-meta.ts'
import { shortVersion } from '../../../src/shared/connection-test-text.ts'
import { createHookRuntime, loadTsxModule } from '../../support/tsx-harness.mjs'
import { treeFocusKey } from '../../../src/client/tree-focus.ts'
import { advanceLiveConnections } from '../../../src/client/workspace/shell/connection-tree-model.ts'
import { CONNECTION_GROUPS, connectionGroupOf, groupConnectionTypes, matchesConnectionType } from '../../../src/client/workspace/connection/connection-groups.ts'
import { connectionBridge } from '../../../src/client/connection-bridge.ts'
import { CSV_ENCODING_OPTIONS, CSV_IMPORT_BATCH_SIZE, CSV_PRECHECK_MAX_ERRORS, autoMapColumns, batchSizeFor, buildCsvImportRows, chunkRows, csvColumnRule, decodeCsvBytes, encodeCsvText, precheckCsvRows, remainingCsvBytes, remainingCsvName, serializeCsv } from '../../../src/client/csv-import.ts'
import { compareDbIntegers, compareDbValues, dbRowClass, nextDbSort, sortDbRows } from '../../../src/client/workspace/parts/layout/db-table.ts'

// ---- catalog-refresh.test.mjs ----
{
const connection = (id = 'c1', generation = 'g1') => ({ id, generation, dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: true })

test('workspace catalog transport survives pane remounts and keeps loaded data across carrier generations', async () => {
  const owner = new CatalogOwner(), row = { id: 'same', generation: 'g1', dialect: 'mysql', live: true }
  const calls = []
  const host = { catalog: async () => { calls.push('call'); return { items: [{ name: 'x' }] } } }
  const cache = owner.get(host, [row], () => {})
  assert.equal(owner.get(host, [row], () => {}), cache)
  await cache.loadSchemas(row)
  assert.equal(calls.length, 1)
  let invalidations = 0, adoptions = 0
  const invalidate = cache.invalidateConnection.bind(cache)
  cache.invalidateConnection = connection => { invalidations++; invalidate(connection) }
  const adopt = cache.adoptGeneration.bind(cache)
  cache.adoptGeneration = (from, to) => { adoptions++; adopt(from, to) }
  owner.sync([{ ...row }]); assert.equal(invalidations, 0); assert.equal(adoptions, 0)
  // 载体换代不是新连接：搬代次保留已加载内容，而不是整棵树清空重拉。
  owner.sync([{ ...row, generation: 'g2' }])
  assert.equal(adoptions, 1); assert.equal(invalidations, 0)
  assert.deepEqual(cache.schemasSnapshot({ ...row, generation: 'g2' })?.map(item => item.name), ['x'])
  assert.equal(cache.schemasStatus({ ...row, generation: 'g2' })?.refreshing, undefined)
  owner.sync([{ ...row, generation: 'g2' }]); assert.equal(adoptions, 1)
  // 连接被移除才允许丢弃目录。
  owner.sync([]); assert.equal(invalidations, 1)
  owner.sync([]); assert.equal(invalidations, 1)
  owner.dispose()
})

test('改库后旧目录被丢弃，新代次按新库重新读取', async () => {
  const owner = new CatalogOwner()
  const before = { id: 'c1', generation: 'g1', dialect: 'sqlserver', live: true, database: 'master', settings: { dialect: 'sqlserver', host: '127.0.0.1', port: 1433, username: 'text', database: 'master' } }
  const calls = []
  const host = { catalog: async connection => { calls.push(connection.settings.database); return { items: [{ name: connection.settings.database }] } } }
  const cache = owner.get(host, [before], () => {})
  await cache.loadSchemas(before)
  assert.deepEqual(cache.schemasSnapshot(before)?.map(item => item.name), ['master'])
  let invalidations = 0, adoptions = 0
  const invalidate = cache.invalidateConnection.bind(cache)
  cache.invalidateConnection = connection => { invalidations++; invalidate(connection) }
  const adopt = cache.adoptGeneration.bind(cache)
  cache.adoptGeneration = (from, to) => { adoptions++; adopt(from, to) }
  // 同一连接改了 database 再重连：目标变了，不能把旧库目录搬到新代次。
  const after = { ...before, generation: 'g2', database: 'text', settings: { ...before.settings, database: 'text' } }
  owner.sync([after])
  assert.equal(invalidations, 1); assert.equal(adoptions, 0)
  assert.equal(cache.schemasSnapshot(after), undefined)
  await cache.loadSchemas(after)
  assert.deepEqual(cache.schemasSnapshot(after)?.map(item => item.name), ['text'])
  assert.deepEqual(calls, ['master', 'text'])
  owner.dispose()
})

test('a server-marked stale table list surfaces stale without issuing another request', async () => {
  const calls = []
  const cache = new SchemaCache(async (_connection, input) => {
    calls.push(input)
    if (!input.refresh) return { items: [{ name: 'cached', kind: 'BASE TABLE' }], more: false, stale: true, collectedAt: '', source: 'cache' }
    return { items: [{ name: 'fresh', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'show' }
  })
  const c = connection('stale-surface')
  await cache.loadTables(c, 'app')
  assert.equal(calls.length, 1, '落盘快照只渲染，不自动重读')
  assert.equal(cache.tablesStatus(c, 'app')?.stale, true, '服务端 stale 必须让 UI 看到“可能过期”')
  await cache.loadTables(c, 'app')
  assert.equal(calls.length, 1, '自动调用仍不复读')
  await cache.loadTables(c, 'app', { refresh: true })
  assert.equal(cache.tablesStatus(c, 'app')?.stale, undefined, '显式刷新成功后清除过期标记')
  assert.deepEqual(cache.tablesSnapshot(c, 'app')?.map(row => row.name), ['fresh'])
  cache.cancelPending()
})

test('stale schema lists surface the snapshot state the same way', async () => {
  const cache = new SchemaCache(async (_connection, input) => {
    if (!input.refresh) return { items: [{ name: 'app' }], more: false, stale: true, collectedAt: '', source: 'cache' }
    return { items: [{ name: 'app' }, { name: 'hr' }], more: false, collectedAt: '', source: 'show' }
  })
  const c = connection('stale-schemas-surface')
  await cache.loadSchemas(c)
  assert.equal(cache.schemasStatus(c)?.stale, true)
  await cache.loadSchemas(c, { refresh: true })
  assert.equal(cache.schemasStatus(c)?.stale, undefined)
  assert.equal(cache.schemasSnapshot(c)?.length, 2)
  cache.cancelPending()
})

test('loadedSchemas only reports schemas that already have content for this generation', async () => {
  const cache = new SchemaCache(async (_connection, input) => ({
    items: input.kind === 'tables' ? [{ name: 'orders', kind: 'BASE TABLE' }] : [{ name: 'app' }],
    more: false, collectedAt: '', source: 'test',
  }))
  const first = connection('loaded')
  const next = { ...first, generation: 'g2' }
  await cache.loadTables(first, 'app')
  assert.deepEqual(cache.loadedSchemas(first), ['app'])
  assert.deepEqual(cache.loadedSchemas(next), [], '换代内容属于新代次前不冒领')
  cache.cancelPending()
})

test('cascade:false keeps a connection refresh to the schema list', async () => {
  const calls = []
  const cache = new SchemaCache(async (_connection, input) => {
    calls.push(input.kind)
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false, collectedAt: '', source: 'test' }
    return { items: [{ name: 'orders', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
  })
  const c = connection('no-cascade')
  await cache.loadSchemas(c)
  await cache.loadTables(c, 'app')
  calls.length = 0
  await refreshCatalogLayer(cache, c, { layer: 'connection' }, undefined, { cascade: false })
  assert.deepEqual(calls, ['schemas'])
  cache.cancelPending()
})

test('cancelling a schema refresh restores the prior ready snapshot', async () => {
  const pending = []
  const cache = new SchemaCache(async (_connection, input) => {
    if (input.refresh) return await new Promise(resolve => pending.push(resolve))
    return { items: [{ name: 'kept' }], more: false }
  }, { emitCoalesceMs: 0 })
  const conn = { id: 'refresh-cancel', generation: 'g', dialect: 'mysql' }
  await cache.loadSchemas(conn)
  const refresh = cache.loadSchemas(conn, { refresh: true })
  const rejected = assert.rejects(refresh, { name: 'AbortError' })
  assert.equal(pending.length, 1)
  cache.cancelPending()
  await rejected
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cache.schemasStatus(conn).status, 'ready')
  assert.deepEqual(cache.schemasSnapshot(conn), [{ name: 'kept' }])
})
}

// ---- chart-geometry.test.mjs ----
{
const BASE = { width: 400, height: 200, padding: 50 }

test('should map values to the 0-based plot scale when drawing a line', () => {
  // Arrange
  const input = { kind: 'line', columns: ['x', 'v'], rows: [['a', '0'], ['b', '100']], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.deepEqual(geometry.plot, { x: 50, y: 50, width: 300, height: 100 })
  assert.equal(geometry.min, 0)
  assert.equal(geometry.max, 100)
  assert.equal(geometry.ticks.length, 5)
  assert.equal(geometry.ticks[0].value, 0)
  assert.equal(geometry.ticks[0].y, 150)
  assert.equal(geometry.ticks[4].value, 100)
  assert.equal(geometry.ticks[4].y, 50)
  assert.equal(geometry.zeroY, 150)
  assert.equal(geometry.points.length, 2)
  assert.equal(geometry.points[0].y, 150)
  assert.equal(geometry.points[1].y, 50)
})

test('should keep 0 inside the scale when values are negative and positive', () => {
  // Arrange
  const input = { kind: 'line', columns: ['x', 'v'], rows: [['a', '-50'], ['b', '100']], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  const zeroTick = geometry.ticks.find(tick => tick.value === 0)
  assert.ok(zeroTick)
  assert.ok(zeroTick.y > geometry.plot.y)
  assert.ok(zeroTick.y < geometry.plot.y + geometry.plot.height)
  assert.equal(geometry.points[0].value, -50)
  assert.ok(geometry.points[0].y > zeroTick.y)
})

test('should put the 0 baseline on top when every value is negative', () => {
  // Arrange
  const input = { kind: 'bar', columns: ['x', 'v'], rows: [['a', '-20'], ['b', '-5']], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.equal(geometry.max, 0)
  assert.equal(geometry.zeroY, geometry.plot.y)
  const zeroTick = geometry.ticks.find(tick => tick.value === 0)
  assert.ok(zeroTick)
  assert.equal(zeroTick.y, geometry.plot.y)
  assert.ok(geometry.bars.every(bar => bar.y === geometry.zeroY && bar.height > 0))
})

test('should center a single point when only one row is numeric', () => {
  // Arrange
  const input = { kind: 'line', columns: ['x', 'v'], rows: [['only', '7']], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.equal(geometry.points.length, 1)
  assert.equal(geometry.points[0].x, 200)
  assert.ok(geometry.points[0].y > geometry.plot.y && geometry.points[0].y < 150)
})

test('should emit one legend item and two series when multiple Y columns are selected', () => {
  // Arrange
  const input = { kind: 'line', columns: ['x', 'alpha', 'beta'], rows: [['r1', 1, 2], ['r2', 3, 4]], x: 0, y: [1, 2], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.deepEqual(geometry.legend, [
    { seriesIndex: 0, name: 'alpha' },
    { seriesIndex: 1, name: 'beta' },
  ])
  assert.equal(geometry.points.length, 4)
  assert.equal(geometry.points.filter(point => point.seriesIndex === 0).length, 2)
  assert.equal(geometry.points.filter(point => point.seriesIndex === 1).length, 2)
})

test('should filter non-positive values when drawing a pie chart', () => {
  // Arrange
  const input = { kind: 'pie', columns: ['x', 'v'], rows: [['a', -1], ['b', 0], ['c', 10], ['d', 30]], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.equal(geometry.empty, false)
  assert.equal(geometry.slices.length, 2)
  assert.equal(geometry.slices[0].ratio, 0.25)
  assert.equal(geometry.slices[1].ratio, 0.75)
  assert.equal(geometry.slices[0].startAngle, -Math.PI / 2)
  assert.equal(geometry.slices[0].endAngle, geometry.slices[1].startAngle)
  assert.ok(Math.abs(geometry.slices[1].endAngle - (Math.PI * 3) / 2) < 1e-9)
})

test('should return an empty pie when no positive value exists', () => {
  // Arrange
  const input = { kind: 'pie', columns: ['x', 'v'], rows: [['a', -1], ['b', '0'], ['c', '']], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.equal(geometry.empty, true)
  assert.deepEqual(geometry.slices, [])
  assert.deepEqual(geometry.legend, [])
})

test('should truncate the displayed label but keep the full label', () => {
  // Arrange
  const fullLabel = 'a-very-long-category-name-beyond-limit'
  const input = { kind: 'line', columns: ['x', 'v'], rows: [[fullLabel, '1']], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.equal(geometry.points[0].fullLabel, fullLabel)
  assert.equal(geometry.points[0].label, `${fullLabel.slice(0, CHART_LABEL_MAX)}…`)
  assert.equal(geometry.points[0].label.length, CHART_LABEL_MAX + 1)
  assert.equal(geometry.categories[0].fullLabel, fullLabel)
  assert.equal(truncateChartLabel(fullLabel), geometry.points[0].label)
  assert.equal(truncateChartLabel('short'), 'short')
})

test('should return an empty series when every Y value is non-numeric', () => {
  // Arrange
  const input = { kind: 'bar', columns: ['x', 'v'], rows: [['a', 'foo'], ['b', ''], ['c', null]], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.equal(geometry.empty, true)
  assert.deepEqual(geometry.points, [])
  assert.deepEqual(geometry.bars, [])
  assert.equal(numericColumnIndexes(['x', 'v'], [['a', 'foo'], ['b', '']]).length, 0)
})

test('should keep negative bars anchored on the zero baseline', () => {
  // Arrange
  const input = { kind: 'bar', columns: ['x', 'v'], rows: [['a', '-10'], ['b', '20']], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.equal(geometry.bars.length, 2)
  // 负值柱子从 0 基准向下生长；正值柱子顶端在数值处、底部贴 0 基准。
  assert.equal(geometry.bars[0].y, geometry.zeroY)
  assert.ok(geometry.bars[1].y < geometry.zeroY)
  assert.equal(geometry.bars[1].y + geometry.bars[1].height, geometry.zeroY)
  assert.ok(geometry.bars[0].height > 0)
  assert.ok(geometry.bars[1].height > 0)
})

test('should normalize empty and non-numeric cells when parsing numbers', () => {
  // Act / Assert
  assert.equal(parseChartNumber(''), null)
  assert.equal(parseChartNumber(null), null)
  assert.equal(parseChartNumber(undefined), null)
  assert.equal(parseChartNumber('abc'), null)
  assert.equal(parseChartNumber(Number.NaN), null)
  assert.equal(parseChartNumber('0'), 0)
  assert.equal(parseChartNumber('-3.5'), -3.5)
  assert.equal(parseChartNumber(42), 42)
})

test('should start the line path with move and continue with line segments', () => {
  assert.equal(linePath([
    { x: 0, y: 10 },
    { x: 20, y: 0 },
    { x: 40, y: 30 },
  ]), 'M 0 10 L 20 0 L 40 30')
  assert.equal(linePath([]), '')
})
}

// ---- connection-preview.test.mjs ----
{
const runtime = createHookRuntime()
const { connectionPreviewRows } = await loadTsxModule(
  new URL('../../../src/client/workspace/parts/controls/connection-preview.tsx', import.meta.url),
  runtime,
  {
    overrides: {
      '../../shell/connection-meta.ts': { connectionEnvironmentTag, connectionTypeTag },
      '../../../../shared/connection-test-text.ts': { shortVersion },
      '../theme/use-workbench-theme.ts': { useWorkbenchTheme: () => ({ attributes: {}, style: {} }) },
      'react-dom': { createPortal: () => null },
    },
  },
)

test('kafka brokers render as one address row and suppress host/port rows', () => {
  const rows = connectionPreviewRows({
    dialect: 'kafka',
    name: 'events',
    settings: { brokers: ['b1.example:9092', '', 'b2.example:9092'], host: 'ignored', port: 9092 },
  })
  assert.deepEqual(rows, [{ label: '地址', value: 'b1.example:9092, b2.example:9092' }])
})

test('oracle database field is labelled service name and other fields keep order', () => {
  const rows = connectionPreviewRows({
    dialect: 'oceanbase-oracle',
    name: 'oracle',
    version: '19.21.0.0.0',
    settings: { host: 'ora.example', port: 1521, username: 'scott', database: 'ORCLPDB1', tenant: 'acme', cluster: 'c1', instanceName: 'inst', namespace: 'ns' },
  })
  assert.deepEqual(rows, [
    { label: '地址', value: 'ora.example' },
    { label: '端口', value: '1521' },
    { label: '用户名', value: 'scott' },
    { label: '服务名', value: 'ORCLPDB1' },
    { label: '租户', value: 'acme' },
    { label: '集群', value: 'c1' },
    { label: '实例', value: 'inst' },
    { label: '命名空间', value: 'ns' },
    { label: '版本', value: '19.21.0.0.0' },
  ])
})

test('empty values are omitted and credentials never enter preview rows', () => {
  const rows = connectionPreviewRows({
    dialect: 'mysql',
    name: 'main',
    settings: {
      host: 'db.example',
      port: 3306,
      username: 'reader',
      database: 'app',
      password: 'plain-secret',
      protectedPassword: 'encrypted-secret',
      certificate: 'certificate-secret',
      ca: 'ca-secret',
    },
  })
  const text = JSON.stringify(rows)
  assert.deepEqual(rows.map(row => row.label), ['地址', '端口', '用户名', '数据库'])
  assert.doesNotMatch(text, /secret/)
})
}

// ---- connection-tree.test.mjs ----
{
const rows = [
  { id: 'mysql', family: 'sql', name: 'MySQL' },
  { id: 'oracle', family: 'sql', name: 'Oracle' },
  { id: 'redis', family: 'redis', name: 'Redis' },
  { id: 'kafka', family: 'kafka', name: 'Kafka' },
  { id: 'nacos', family: 'nacos', name: 'Nacos' },
]
const byId = Object.fromEntries(rows.map(row => [row.id, row]))
const base = { mode: 'host', connections: [], tables: () => [], execute: async () => ({}) }

test('tables cache reuses catalog after the first load', async () => {
  let tableCalls = 0
  const catalog = async (_connection, input) => {
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false, collectedAt: '', source: 'test' }
    if (input.kind === 'tables') {
      tableCalls += 1
      return { items: [{ name: 'orders', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
    }
    throw new Error(`unexpected ${input.kind}`)
  }
  const cache = new SchemaCache(catalog)
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: '订单库', environment: 'sit', database: 'app', version: '8', live: true }
  await cache.loadSchemas(connection)
  await cache.loadTables(connection, 'app')
  await cache.loadTables(connection, 'app')
  assert.equal(tableCalls, 1)
  assert.equal(cache.tablesSnapshot(connection, 'app')?.[0]?.name, 'orders')
})

test('switching schema focus keys do not keep the previous table', () => {
  assert.equal(treeFocusKey({ kind: 'table', schema: 'old', table: 'users', objectKind: 'table' }), 'table:old:users')
  assert.equal(treeFocusKey({ kind: 'schema', schema: 'new' }), 'schema:new')
})

test('connection name annotates environment with a short code and defaults unset values', () => {
  const codes = [['sit', 'SIT'], ['uat', 'UAT'], ['pvt', 'PVT'], ['unset', '未设置'], ['dev', 'SIT'], ['staging', 'UAT'], ['', '未设置']]
  for (const [environment, code] of codes) {
    const tag = connectionEnvironmentTag({ environment })
    assert.equal(tag.code, code, `环境 ${environment} 短码异常`)
    assert.ok(tag.label.length > 0)
  }
  // 环境与方言互不影响：同一行同时给出类型名和环境角标。
  assert.equal(connectionEnvironmentTag({ environment: 'pvt' }).kind, 'pvt')
  assert.equal(connectionTypeTag({ dialect: 'mysql' }).code, 'MySQL')
})

test('a connection expands its first level only after going live', () => {
  const [offline, live] = [{ id: 'a', live: false }, { id: 'a', live: true }]
  let step = advanceLiveConnections(new Set(), [offline])
  assert.deepEqual(step.newlyLive, [])
  step = advanceLiveConnections(step.nextLive, [live])
  assert.deepEqual(step.newlyLive, ['a'])
  // 用户手动折叠后仍是同一在线会话，后续快照更新不能再触发自动展开。
  step = advanceLiveConnections(step.nextLive, [live])
  assert.deepEqual(step.newlyLive, [])
  // 自动恢复保留上次在线标记，恢复完成不重复展开。
  step = advanceLiveConnections(step.nextLive, [{ id: 'a', live: false, lifecycle: { kind: 'recover', status: 'running' } }])
  assert.deepEqual([...step.nextLive], ['a'])
  step = advanceLiveConnections(step.nextLive, [live])
  assert.deepEqual(step.newlyLive, [])
  // 真正断开后重连，重新视为首次上线。
  step = advanceLiveConnections(step.nextLive, [{ id: 'a', live: false }])
  assert.deepEqual([...step.nextLive], [])
  step = advanceLiveConnections(step.nextLive, [live])
  assert.deepEqual(step.newlyLive, ['a'])
  // 挂载时已在线：previousLive 初始化已包含，不算新上线。
  assert.deepEqual(advanceLiveConnections(new Set(['b']), [{ id: 'b', live: true }]).newlyLive, [])
})

test('the connection row shows a short type code without host, port or database', () => {
  const base = { generation: 'g1', live: true, name: 'x', environment: 'sit', version: '1.0' }
  const cases = [
    ['mysql', 'MySQL'], ['postgresql', 'PG'], ['sqlite', 'SQLite'], ['sqlserver', 'MSSQL'], ['oracle', 'Oracle'],
    ['oceanbase-mysql', 'OceanBase'], ['oceanbase-oracle', 'OceanBase'], ['redis', 'Redis'], ['kafka', 'Kafka'], ['nacos', 'Nacos'],
  ]
  for (const [dialect, code] of cases) {
    const tag = connectionTypeTag({ ...base, dialect })
    assert.equal(tag.code, code)
    // 行内类型短码十个字以内，完整类型名只进 title / 无障碍。
    assert.ok(tag.code.length <= 10, `${dialect} 行内类型短码超长：${tag.code}`)
    assert.ok(tag.label.length > 0)
    assert.doesNotMatch(tag.code, /\d/)
  }
  // PostgreSQL 用 PG，避免和 logo、名称重复；地址与库名不进树。
  assert.equal(connectionTypeTag({ ...base, dialect: 'postgresql' }).code, 'PG')
  assert.equal(connectionTypeTag({ ...base, dialect: 'sqlserver' }).code, 'MSSQL')
})

test('connection types follow the datasource family grouping', () => {
  assert.equal(connectionGroupOf('sql'), 'structured')
  assert.equal(connectionGroupOf('redis'), 'unstructured')
  assert.equal(connectionGroupOf('kafka'), 'middleware')
  assert.equal(connectionGroupOf('nacos'), 'middleware')
  assert.deepEqual(CONNECTION_GROUPS.map(group => group.title), ['结构化', '非结构化', '中间件'])
})

test('grouping keeps datasource order and omits empty groups', () => {
  const groups = groupConnectionTypes(['mysql', 'oracle', 'redis', 'kafka', 'nacos'], id => byId[id].family)
  assert.deepEqual(groups.map(group => group.title), ['结构化', '非结构化', '中间件'])
  assert.deepEqual(groups[0].dialects, ['mysql', 'oracle'])
  assert.deepEqual(groups[1].dialects, ['redis'])
  assert.deepEqual(groups[2].dialects, ['kafka', 'nacos'])
  assert.deepEqual(groupConnectionTypes(['mysql', 'redis'], id => byId[id].family).map(group => group.id), ['structured', 'unstructured'])
})

test('search matches the display name and dialect id case-insensitively', () => {
  assert.equal(matchesConnectionType('', 'MySQL', 'mysql'), true)
  assert.equal(matchesConnectionType('  mysql  ', 'MySQL', 'mysql'), true)
  assert.equal(matchesConnectionType('RED', 'Redis', 'redis'), true)
  assert.equal(matchesConnectionType('oracle', 'OceanBase Oracle', 'oceanbase-oracle'), true)
  assert.equal(matchesConnectionType('postgres', 'MySQL', 'mysql'), false)
  const filtered = groupConnectionTypes(['mysql', 'oracle', 'redis'], id => byId[id].family,
    id => matchesConnectionType('red', byId[id].name, id))
  assert.deepEqual(filtered.map(group => group.id), ['unstructured'])
  assert.deepEqual(filtered[0].dialects, ['redis'])
})

test('lost or malformed acceptance receipts reconcile through the operation ID', async t => {
  const previous = globalThis.fetch; t.after(() => { globalThis.fetch = previous })
  for (const failure of ['lost', 'malformed']) {
    let posts = 0, gets = 0
    globalThis.fetch = async (_url, options) => {
      if (options.method === 'POST') { posts++; if (failure === 'lost') throw new TypeError('network'); return new Response('{}', { status: 202 }) }
      gets++; return Response.json({ revision: 7, structureRevision: 3, connections: [{ id: 'accepted', lifecycle: { operationId: 'nonce' } }] })
    }
    const receipt = await connectionBridge('owner', base).startConnection({}, 'nonce')
    assert.deepEqual(receipt, { connectionId: 'accepted', operationId: 'nonce', revision: 7, structureRevision: 3 })
    assert.deepEqual([posts, gets], [1, 1])
  }
})

test('unknown acceptance survives a failed reconciliation, while definite rejection does not poll', async t => {
  const previous = globalThis.fetch; t.after(() => { globalThis.fetch = previous })
  globalThis.fetch = async () => { throw new TypeError('network') }
  await assert.rejects(connectionBridge('owner', base).startConnection({}, 'nonce'), error => error.acceptanceUnknown === true)
  let requests = 0
  globalThis.fetch = async () => { requests++; return Response.json({ error: 'connection busy', code: 'connection_busy' }, { status: 409 }) }
  await assert.rejects(connectionBridge('owner', base).startConnection({}, 'nonce'), error => !error.acceptanceUnknown && error.code === 'connection_busy')
  assert.equal(requests, 1)
})

test('a settled acceptance receipt carries the connection inline and skips reconciliation', async t => {
  const previous = globalThis.fetch; t.after(() => { globalThis.fetch = previous })
  let posts = 0, gets = 0
  globalThis.fetch = async (_url, options) => {
    if (options.method === 'POST') { posts++; return Response.json({ connectionId: 'fresh', operationId: 'nonce', connection: { id: 'fresh', live: true, health: 'ready' } }, { status: 202 }) }
    gets++; return Response.json({ connections: [] })
  }
  const receipt = await connectionBridge('owner', base).startConnection({}, 'nonce')
  assert.equal(receipt.connection?.live, true)
  assert.deepEqual([posts, gets], [1, 0])
})

test('a definite failure inside the wait window passes through without reconciliation', async t => {
  const previous = globalThis.fetch; t.after(() => { globalThis.fetch = previous })
  let posts = 0, gets = 0
  globalThis.fetch = async (_url, options) => {
    if (options.method === 'POST') { posts++; return Response.json({ connectionId: 'fresh', operationId: 'nonce', failure: '拒绝访问，用户密码错误' }, { status: 202 }) }
    gets++; return Response.json({ connections: [] })
  }
  const receipt = await connectionBridge('owner', base).startConnection({}, 'nonce')
  assert.equal(receipt.failure, '拒绝访问，用户密码错误')
  assert.deepEqual([posts, gets], [1, 0])
})
}

// ---- csv-import.test.mjs ----
{
const columns = [
  { name: 'id', required: true },
  { name: 'name', required: true },
  { name: 'note' },
  { name: 'created_at', allowed: false },
]

test('auto-maps headers by trimmed, case-insensitive name and leaves unknown headers unmapped', () => {
  assert.deepEqual(autoMapColumns([' ID ', 'Name', 'extra'], columns), ['id', 'name', null])
})

test('distinguishes exact case-sensitive headers and requires a choice for an ambiguous fallback', () => {
  const targets = [{ name: 'id' }, { name: 'Name' }, { name: 'name' }]
  const header = ['id', 'Name', 'name', ' NAME ']
  const csv = { header, rows: [['1', 'upper', 'lower', 'ignored']] }
  const mapping = autoMapColumns(header, targets)
  assert.deepEqual(mapping, ['id', 'Name', 'name', undefined])
  assert.match(buildCsvImportRows(csv, mapping, targets, { emptyAsNull: true }).error, /请选择.*NAME/)
  mapping[3] = null
  assert.deepEqual(buildCsvImportRows(csv, mapping, targets, { emptyAsNull: true }).rows, [
    { id: '1', Name: 'upper', name: 'lower' },
  ])
  assert.deepEqual(autoMapColumns(['name', 'NAME'], targets.with(1, { name: 'Name', allowed: false })), ['name', undefined])
  assert.match(buildCsvImportRows({ header: ['Name', 'Name'], rows: [] }, ['Name', null], targets, { emptyAsNull: true }).error, /表头重复/)
})

test('rejects duplicate targets, missing required columns and unknown or disallowed targets', () => {
  const base = { header: ['id', 'name'], rows: [['1', 'Ada']] }
  assert.match(buildCsvImportRows(base, ['id', 'id'], columns, { emptyAsNull: true }).error, /重复/)
  assert.match(buildCsvImportRows(base, ['id', null], columns, { emptyAsNull: true }).error, /必填列：name/)
  assert.match(buildCsvImportRows(base, ['id', 'missing'], columns, { emptyAsNull: true }).error, /不存在|不可写/)
  assert.match(buildCsvImportRows(base, ['id', 'created_at'], columns, { emptyAsNull: true }).error, /不可写/)
  assert.match(buildCsvImportRows({ header: ['note'], rows: [['x']] }, [null], [{ name: 'note' }], { emptyAsNull: true }).error, /至少映射/)
})

test('converts empty cells to NULL by default and can keep them as empty strings', () => {
  const table = { header: ['id', 'name', 'note'], rows: [['1', 'Ada', '']] }
  const asNull = buildCsvImportRows(table, ['id', 'name', 'note'], columns, { emptyAsNull: true })
  assert.deepEqual(asNull.rows, [{ id: '1', name: 'Ada', note: null }])
  const asEmpty = buildCsvImportRows(table, ['id', 'name', 'note'], columns, { emptyAsNull: false })
  assert.deepEqual(asEmpty.rows, [{ id: '1', name: 'Ada', note: '' }])
})

test('reports the row number for a width mismatch and for an empty required cell', () => {
  const width = buildCsvImportRows({ header: ['id', 'name'], rows: [['1', 'Ada'], ['2']] }, ['id', 'name'], columns, { emptyAsNull: true })
  assert.match(width.error, /第 3 行/)
  const empty = buildCsvImportRows({ header: ['id', 'name'], rows: [['1', '']] }, ['id', 'name'], columns, { emptyAsNull: true })
  assert.match(empty.error, /第 2 行.*name.*为空/)
})

test('chunks rows into 100-row batches and keeps the remainder', () => {
  const rows = Array.from({ length: 250 }, (_, index) => ({ id: String(index) }))
  assert.deepEqual(chunkRows(rows).map(batch => batch.length), [100, 100, 50])
  assert.equal(CSV_IMPORT_BATCH_SIZE, 100)
})

test('shrinks the batch when one statement would exceed the dialect parameter limit', () => {
  assert.equal(batchSizeFor(30, 2000), 66)
  assert.equal(batchSizeFor(50, 2000), 40)
  assert.equal(batchSizeFor(1, 2000), 100)
  assert.equal(batchSizeFor(0, 2000), 100)
  assert.equal(batchSizeFor(300, 2000), 6)
})

test('decodes BOM UTF-16, falls back to GB18030 and rejects a mismatched manual encoding', () => {
  assert.deepEqual(decodeCsvBytes(Uint8Array.from([0xEF, 0xBB, 0xBF, 0x61, 0x2C, 0x62, 0x0A, 0x31, 0x2C, 0x32]), 'auto'), { text: 'a,b\n1,2', encoding: 'utf-8' })
  const text = 'a,b\n1,2\n'
  const utf16 = Uint8Array.from([0xFF, 0xFE, ...Array.from(text, char => [char.charCodeAt(0) & 0xFF, char.charCodeAt(0) >> 8]).flat()])
  assert.deepEqual(decodeCsvBytes(utf16, 'auto'), { text, encoding: 'utf-16le' })
  assert.deepEqual(decodeCsvBytes(encodeCsvText(text, 'utf-16be'), 'auto'), { text, encoding: 'utf-16be' })
  const gb = Uint8Array.from([0xB1, 0xE0, 0xBA, 0xC5, 0x2C, 0xC3, 0xFB, 0xB3, 0xC6, 0x0D, 0x0A, 0x31, 0x2C, 0xBC, 0xD7, 0x0D, 0x0A])
  assert.deepEqual(decodeCsvBytes(gb, 'auto'), { text: '编号,名称\r\n1,甲\r\n', encoding: 'gb18030' })
  assert.throws(() => decodeCsvBytes(gb, 'utf-8'), /无法解码/)
  assert.deepEqual(CSV_ENCODING_OPTIONS.map(option => option.value), ['auto', 'utf-8', 'gb18030', 'utf-16le', 'utf-16be'])
})

test('serializes quoted CSV and re-encodes remaining rows in the original encoding', () => {
  assert.equal(serializeCsv(['a', 'b'], [['x,y', 'say "hi"'], ['line\nbreak', '']], ','), 'a,b\r\n"x,y","say ""hi"""\r\n"line\nbreak",\r\n')
  const table = { header: ['编号', '名称'], rows: [['1', '甲'], ['2', '乙,丙']], delimiter: ',' }
  assert.equal(decodeCsvBytes(remainingCsvBytes(table, 1, 'gb18030'), 'gb18030').text, '编号,名称\r\n2,"乙,丙"\r\n')
  assert.equal(decodeCsvBytes(remainingCsvBytes(table, 2, 'utf-16le'), 'auto').text, '编号,名称\r\n')
  assert.equal(remainingCsvName('orders.CSV'), 'orders-remaining.csv')
  assert.equal(remainingCsvName(''), 'import-remaining.csv')
  assert.throws(() => encodeCsvText('a😀', 'gb18030'), /GB18030 无法表示/)
})

test('derives conservative precheck rules from column type names', () => {
  assert.deepEqual(csvColumnRule('BIGINT UNSIGNED'), { kind: 'integer' })
  assert.deepEqual(csvColumnRule('NUMBER(12,2)'), { kind: 'decimal' })
  assert.deepEqual(csvColumnRule('decimal(10,2)'), { kind: 'decimal' })
  assert.deepEqual(csvColumnRule('DATE'), { kind: 'date' })
  assert.deepEqual(csvColumnRule('TIMESTAMP WITH TIME ZONE'), { kind: 'datetime' })
  assert.deepEqual(csvColumnRule('character varying(32)'), { kind: 'text', maxLength: 32 })
  assert.deepEqual(csvColumnRule('VARCHAR2(16 CHAR)'), { kind: 'text', maxLength: 16 })
  assert.deepEqual(csvColumnRule('NVARCHAR2(20)'), { kind: 'text', maxLength: 20 })
  assert.deepEqual(csvColumnRule('text'), { kind: 'text' })
})

test('prechecks required, numeric, date and length rules without blocking clean rows', () => {
  const precheckColumns = [
    { name: 'order_id', required: true, type: 'bigint' },
    { name: 'amount', type: 'numeric(10,2)' },
    { name: 'status', type: 'varchar(8)' },
    { name: 'created_at', type: 'datetime' },
    { name: 'note', type: 'text' },
  ]
  const header = ['order_id', 'amount', 'status', 'created_at', 'note']
  const clean = precheckCsvRows({ header, rows: [['1', '12.50', 'PAID', '2026-02-28 10:00:00', 'ok'], ['2', '', '', '2026-03-01', '']] }, header, precheckColumns, { emptyAsNull: true })
  assert.deepEqual(clean, { errors: [], totalErrors: 0, rowCount: 2 })
  const bad = { header, rows: [
    ['', '12,500', 'TOO_LONG_VALUE', '2026-13-01', 'ok'],
    ['3', 'abc', 'PAID', '2026-02-30', 'ok'],
    ['x', '1e3', 'PAID', '2026/03/04 25:00:00', 'ok'],
    ['4', '5', 'PAID', '2026-03-04 23:59:59', 'ok', 'extra'],
  ] }
  const result = precheckCsvRows(bad, header, precheckColumns, { emptyAsNull: true })
  assert.equal(result.totalErrors, 9)
  assert.deepEqual(result.errors.map(item => [item.row, item.column, item.message]), [
    [2, 'order_id', '必填值为空'],
    [2, 'amount', '不是有效数值（"12,500"）'],
    [2, 'status', '长度超过 8（"TOO_LONG_VALUE"）'],
    [2, 'created_at', '不是有效日期时间（"2026-13-01"）'],
    [3, 'amount', '不是有效数值（"abc"）'],
    [3, 'created_at', '不是有效日期时间（"2026-02-30"）'],
    [4, 'order_id', '不是有效整数（"x"）'],
    [4, 'created_at', '不是有效日期时间（"2026/03/04 25:00…"）'],
    [5, '', '有 6 个值，表头是 5 列'],
  ])
})

test('precheck reports structural mapping errors before per-row checks and caps listed errors at 100', () => {
  const columns = [{ name: 'id', required: true, type: 'int' }, { name: 'id2' }]
  assert.match(precheckCsvRows({ header: ['id'], rows: [] }, [], columns, { emptyAsNull: true }).errors[0].message, /列数不一致/)
  assert.match(precheckCsvRows({ header: ['id', 'id2'], rows: [] }, ['id', undefined], columns, { emptyAsNull: true }).errors[0].message, /请选择/)
  assert.match(precheckCsvRows({ header: ['id', 'id2'], rows: [] }, ['id', 'id'], columns, { emptyAsNull: true }).errors[0].message, /映射重复/)
  assert.match(precheckCsvRows({ header: ['id2'], rows: [] }, [null], columns, { emptyAsNull: true }).errors[0].message, /缺少必填列：id/)
  assert.match(precheckCsvRows({ header: ['id', 'id'], rows: [] }, ['id', null], columns, { emptyAsNull: true }).errors[0].message, /表头重复/)
  const rows = Array.from({ length: 130 }, () => ['bad', 'ok'])
  const capped = precheckCsvRows({ header: ['id', 'id2'], rows }, ['id', 'id2'], columns, { emptyAsNull: true })
  assert.equal(capped.totalErrors, 130)
  assert.equal(capped.errors.length, CSV_PRECHECK_MAX_ERRORS)
})
}

// ---- db-table.test.mjs ----
{
test('sorting cycles asc, desc and original order per column', () => {
  assert.deepEqual(nextDbSort(undefined, undefined, 'v'), { key: 'v', order: 'asc' })
  assert.deepEqual(nextDbSort('v', 'asc', 'v'), { key: 'v', order: 'desc' })
  assert.deepEqual(nextDbSort('v', 'desc', 'v'), {})
})

test('numeric strings compare numerically instead of lexicographically', () => {
  assert.ok(compareDbValues('10', '2') > 0)
  assert.ok(compareDbValues('2', '10') < 0)
  assert.equal(compareDbValues('abc', 'abc'), 0)
  assert.ok(compareDbIntegers('9', '10') < 0)
  assert.ok(compareDbIntegers('10', '9') > 0)
})

test('null values sort last regardless of direction', () => {
  const rows = [{ v: 'b' }, { v: null }, { v: 'a' }]
  const value = (row, key) => row[key]
  assert.deepEqual(sortDbRows(rows, 'v', 'asc', value).map(row => row.v), ['a', 'b', null])
  assert.deepEqual(sortDbRows(rows, 'v', 'desc', value).map(row => row.v), ['b', 'a', null])
})

test('row class reflects active selection', () => {
  assert.equal(dbRowClass(true), 'is-active')
  assert.equal(dbRowClass(false), '')
})
}
