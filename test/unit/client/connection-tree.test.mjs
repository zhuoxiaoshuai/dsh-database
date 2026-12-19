import test from 'node:test'
import assert from 'node:assert/strict'
import { SchemaCache } from '../../../src/client/schema/schema-cache.ts'
import { treeFocusKey } from '../../../src/client/tree-focus.ts'
import { connectionEnvironmentTag, connectionTypeTag } from '../../../src/client/workspace/shell/connection-meta.ts'
import { advanceLiveConnections } from '../../../src/client/workspace/shell/connection-tree-model.ts'
import { CONNECTION_GROUPS, connectionGroupOf, groupConnectionTypes, matchesConnectionType } from '../../../src/client/workspace/connection/connection-groups.ts'
import { connectionBridge } from '../../../src/client/connection-bridge.ts'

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
