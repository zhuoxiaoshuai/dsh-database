/**
 * 低上下文兜底与回执止损（上下文封顶策略 · 批次 B/C）。
 *
 * 覆盖：validation 不再给矛盾的 next；无结果终止语；db_status 无命中一次说清可用环境；
 * db_editor 省略目标时自动选唯一有文本的连接、多条有文本一次列候选；
 * 会话最近目标只影响 suggested 排序；成功回执带最小 reuse 块（回执自足）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { connectionOf, createControlledService, createSurface } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'
import {
  RECENT_TARGET_MAX_SESSIONS,
  RECENT_TARGET_TTL_MS,
  recentTargetOf,
  rememberRecentTarget,
  resetRecentTargetsForTest,
} from '../../../src/host/ai-v2-session-target.ts'

function setup(options = {}) {
  const connections = options.connections ?? [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a' })]
  const control = createControlledService({
    connections,
    catalog: options.catalog,
    queryOutcome: options.queryOutcome,
  })
  for (const [id, query] of options.sharedQueries ?? []) control.state.sharedQueries.set(id, query)
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
  return { control, surface }
}

test.beforeEach(() => { resetRecentTargetsForTest() })
test.after(() => { resetRecentTargetsForTest() })

test('validation 失败不再给指向 db_status 的假 next，只留 help', async () => {
  const { surface } = setup()
  const receipt = await surface.invoke('db_execute', {})
  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'validation')
  assert.deepEqual(receipt.next, [])
  assert.match(receipt.help, /修正参数/)
})

test('fanout 空命中给终止语：complete=true 且不要逐连接重查', async () => {
  const { surface } = setup({
    catalog: () => ({ items: [], more: false, source: 'stub', collectedAt: '2026-12-12T00:00:00.000Z', sql: 'SHOW TABLES' }),
  })
  const receipt = await surface.invoke('db_list', { kind: 'table', target: 'auto', search: 'orders' })
  assert.equal(receipt.ok, true)
  assert.equal(receipt.complete, true)
  assert.deepEqual(receipt.results, [])
  assert.match(receipt.help, /已覆盖全部在线 SQL 目标/)
  assert.match(receipt.help, /不要逐连接重查/)
})

test('db_status 环境过滤无命中：一次给出可用环境并要求直接答复', async () => {
  const connections = [
    connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', environment: 'sit' }),
    connectionOf({ id: 'sql-b', name: '报表库', generation: 'gen-b', environment: 'uat' }),
  ]
  const { surface } = setup({ connections })
  const receipt = await surface.invoke('db_status', { environment: 'pvt' })
  assert.equal(receipt.targetCount, 0)
  assert.deepEqual(receipt.availableEnvironments, ['sit', 'uat'])
  assert.match(receipt.help, /没有 pvt 环境的连接/)
  assert.match(receipt.help, /可用环境：sit、uat/)
  assert.match(receipt.help, /不要继续换条件过滤/)
  assert.ok([...receipt.help].length <= 120)
})

test('db_editor：省略目标时唯一有文本的连接自动选中（零登录、零派发）', async () => {
  const connections = [
    connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a' }),
    connectionOf({ id: 'sql-b', name: '报表库', generation: 'gen-b' }),
  ]
  const { control, surface } = setup({
    connections,
    sharedQueries: [['sql-b', { sql: '  SELECT * FROM orders  ', schema: 'app', revision: 2, controller: 'ai' }]],
  })
  const receipt = await surface.invoke('db_editor', { scope: 'current' })
  assert.equal(receipt.ok, undefined)
  assert.equal(receipt.target.connectionId, 'sql-b')
  assert.equal(receipt.reuse.connectionId, 'sql-b')
  assert.match(receipt.sql, /SELECT \* FROM orders/)
  assert.equal(control.state.logins, 0)
  assert.equal(control.dispatch.length, 0)
})

test('db_editor：多条有文本时一次回执列候选（带片段摘要），回填 connectionId 即可成功', async () => {
  const connections = [
    connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a' }),
    connectionOf({ id: 'sql-b', name: '报表库', generation: 'gen-b' }),
    connectionOf({ id: 'sql-c', name: '风控库', generation: 'gen-c' }),
  ]
  const { control, surface } = setup({
    connections,
    sharedQueries: [
      ['sql-a', { sql: 'SELECT * FROM orders WHERE id = 1', schema: 'app', revision: 1, controller: 'ai' }],
      ['sql-b', { sql: 'SELECT * FROM reports', schema: 'app', revision: 1, controller: 'ai' }],
      ['sql-c', { sql: 'SELECT * FROM risks', schema: 'app', revision: 1, controller: 'ai' }],
    ],
  })
  const ambiguous = await surface.invoke('db_editor', { scope: 'current' })
  assert.equal(ambiguous.code, 'AMBIGUOUS_TARGET')
  assert.equal(ambiguous.candidateCount, 3)
  assert.equal(ambiguous.candidates.length, 3)
  assert.ok(ambiguous.candidates.every(item => typeof item.preview === 'string' && item.preview.length > 0))
  assert.equal(control.state.logins, 0)
  assert.equal(control.dispatch.length, 0)

  const chosen = ambiguous.candidates.find(item => item.connectionId === 'sql-b')
  const receipt = await surface.invoke('db_editor', { scope: 'current', connectionId: chosen.connectionId })
  assert.equal(receipt.target.connectionId, 'sql-b')
  assert.match(receipt.sql, /reports/)
})

test('db_editor：多连接全空时返回 empty + 候选，不再要求逐连接试', async () => {
  const connections = [
    connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a' }),
    connectionOf({ id: 'sql-b', name: '报表库', generation: 'gen-b' }),
  ]
  const { surface } = setup({ connections })
  const receipt = await surface.invoke('db_editor', { scope: 'current' })
  assert.equal(receipt.empty, true)
  assert.equal(receipt.targetCount, 2)
  assert.equal(receipt.candidates.length, 2)
  assert.match(receipt.help, /没有当前语句/)
})

test('会话最近解析目标只影响 suggested 排序；TTL 过期后失效', async () => {
  let clock = 1_000_000
  resetRecentTargetsForTest(() => clock)
  const connections = [
    connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', lastActive: true }),
    connectionOf({ id: 'sql-b', name: '报表库', generation: 'gen-b' }),
  ]
  const { surface } = setup({ connections })

  const first = await surface.invoke('db_list', { kind: 'schema', connectionId: 'sql-b' })
  assert.equal(Array.isArray(first.items), true)
  assert.equal(recentTargetOf('conversation-a'), 'sql-b')

  // 多候选：最近用过的 sql-b 优先于 lastActive 的 sql-a。
  const ambiguous = await surface.invoke('db_list', { kind: 'schema' })
  assert.equal(ambiguous.code, 'AMBIGUOUS_TARGET')
  assert.equal(ambiguous.suggested.connectionId, 'sql-b')
  assert.match(ambiguous.help, /suggested/)

  // TTL 过期：回落到唯一 lastActive 候选。
  clock += RECENT_TARGET_TTL_MS + 1
  const expired = await surface.invoke('db_list', { kind: 'schema' })
  assert.equal(expired.code, 'AMBIGUOUS_TARGET')
  assert.equal(expired.suggested.connectionId, 'sql-a')
})

test('最近目标缓存有容量上限（LRU 淘汰最旧会话）', () => {
  resetRecentTargetsForTest(() => 5_000)
  for (let index = 0; index < RECENT_TARGET_MAX_SESSIONS + 44; index += 1) rememberRecentTarget(`session-${index}`, `conn-${index}`)
  assert.equal(recentTargetOf('session-0'), undefined)
  assert.equal(recentTargetOf(`session-${RECENT_TARGET_MAX_SESSIONS + 43}`), `conn-${RECENT_TARGET_MAX_SESSIONS + 43}`)
})

test('成功回执带最小 reuse 块：只看最后一条回执就能拼下一次调用', async () => {
  const { surface } = setup({
    catalog: () => ({
      items: [{ name: 'orders', columns: [{ name: 'id', type: 'int' }] }],
      more: false,
      source: 'stub',
      collectedAt: '2026-12-12T00:00:00.000Z',
      sql: 'SHOW TABLES',
    }),
  })
  const listed = await surface.invoke('db_list', { kind: 'table' })
  assert.equal(Array.isArray(listed.items), true)
  assert.deepEqual(listed.reuse, { connectionId: 'sql-a', generation: 'gen-a', schema: 'app' })

  const read = await surface.invoke('db_read', { kind: 'table', name: 'orders' })
  assert.equal(read.ok, true)
  assert.equal(read.reuse.connectionId, 'sql-a')
  assert.equal(read.reuse.generation, 'gen-a')
  // 自足：下一次调用所需的目标键都能从本条回执的 reuse 里直接取到。
  assert.equal(typeof read.reuse.connectionId, 'string')
})