import test from 'node:test'
import assert from 'node:assert/strict'
import { OWNER, createControlledService, createSurface, connectionOf } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools, V2_TOOL_NAMES } from '../../../src/host/ai-tools-v2.ts'
import { RECENT_TARGET_MAX_SESSIONS, RECENT_TARGET_TTL_MS, recentTargetOf, rememberRecentTarget, resetRecentTargetsForTest } from '../../../src/host/ai-v2-session-target.ts'

// ---- ai-v2-fanout-benchmark.test.mjs ----
{
/**
 * 工具级基线：用第一轮真实环境的形状（16 目标 / 7 在线 / 9 离线）做合同回放。
 *
 * 这不是模型行为模拟，而是证明「同样的问题，插件层只需要一次调用」：
 * 第一轮里 S2-03 用了 24 次 db_list，S3-05 用了 14 次，S3-01 用了 18 次。
 */

const LIVE = [
  { id: 'mysql-sit', name: 'MySQL · 127.0.0.1:3306', database: '', schemas: { text: ['demo', 'demo_types', 'dsh_ai_smoke'], app: ['demo', 'demo_types'], audit: ['audit_log'] } },
  { id: 'mysql-uat', name: 'MySQL · 127.0.0.1:3306 (uat)', database: '', schemas: { text: ['demo', 'demo_types'] } },
  { id: 'sqlserver', name: 'SQL Server · 127.0.0.1:1433', dialect: 'sqlserver', database: '', schemas: { dbo: ['demo', 'demo_types'], sales: ['orders_history'], hr: ['staff'] } },
  { id: 'postgres', name: 'PostgreSQL · 127.0.0.1:5432', dialect: 'postgresql', database: '', schemas: { public: ['demo', 'demo_types'], reporting: ['daily'] } },
  { id: 'oracle', name: 'Oracle · 127.0.0.1:1521', dialect: 'oracle', database: '', schemas: { TEXT: ['DEMO'], SALES: ['ORDERS_ARCHIVE'] } },
  { id: 'sqlite', name: 'SQLite · database.db', dialect: 'sqlite', database: 'main', schemas: { main: ['demo'] } },
  { id: 'ob', name: 'OceanBase · 127.0.0.1:2881', dialect: 'oceanbase-oracle', database: '', schemas: { TEXT: ['DEMO'], APP: ['ORDERS'] } },
]

const OFFLINE = [
  '192.168.1.19', 'Oracle SIT (离线)', 'Oracle UAT (离线)', 'MySQL 192.168.1.20', 'PostgreSQL 离线',
  'SQL Server 离线', 'OceanBase 1', 'OceanBase 2', 'Nacos 离线',
]

function fixture() {
  const connections = [
    ...LIVE.map(item => connectionOf({
      id: item.id,
      name: item.name,
      ...(item.dialect ? { dialect: item.dialect } : {}),
      database: item.database,
      settings: { username: 'reader' },
    })),
    ...OFFLINE.map((name, index) => connectionOf({
      id: `off-${index}`, name, live: false, generation: undefined, database: '',
    })),
  ]
  const control = createControlledService({
    connections,
    catalog: (input, ctx) => {
      const target = LIVE.find(item => item.id === ctx.connectionId)
      if (!target) return { items: [], more: false }
      if (input.kind === 'schemas') return { items: Object.keys(target.schemas).map(name => ({ name })), more: false }
      if (input.kind === 'tables') {
        const requested = Array.isArray(input.schemas) ? input.schemas : [input.schema]
        const filtered = requested.flatMap(schema => {
          const names = target.schemas[schema] ?? []
          return (input.search ? names.filter(name => String(name).toLowerCase().includes(String(input.search).toLowerCase())) : names)
            .map(name => ({ name, type: 'table', schema }))
        })
        return { items: filtered, more: false }
      }
      return { items: [], more: false }
    },
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
  return { control, surface }
}

test('S2-03 合同：一次 fanout 回答「16 个目标里有没有 orders」', async () => {
  const { control, surface } = fixture()
  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })
  assert.equal(receipt.ok, true)
  assert.equal(receipt.mode, 'fanout')
  assert.equal(receipt.searchedTargets, LIVE.length)
  assert.equal(receipt.skippedTargets, OFFLINE.length)
  assert.equal(receipt.complete, true)
  assert.deepEqual(receipt.results.map(item => `${item.schema}.${item.name}`), ['APP.ORDERS', 'sales.orders_history', 'SALES.ORDERS_ARCHIVE'], 'exact match first, then fuzzy matches across visible schemas')
  assert.equal(receipt.results[0].connectionId, 'ob')
  assert.equal(control.dispatch.filter(item => item.method === 'ensureAiConnection').length, 0, '离线目标零登录')
})

test('S3-05 合同：一次 fanout 找到最接近的 dsh_ai_smoke', async () => {
  const { surface } = fixture()
  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'smoke', target: 'auto' })
  assert.equal(receipt.ok, true)
  assert.deepEqual(receipt.results.map(item => `${item.schema}.${item.name}`), ['text.dsh_ai_smoke'])
})

test('S7-03 合同：没有 prod 也是一次回答，不是逐库试', async () => {
  const { surface } = fixture()
  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'prod.orders', target: 'auto' })
  assert.equal(receipt.ok, true)
  assert.deepEqual(receipt.results, [])
  assert.equal(receipt.complete, true)
})

test('无默认库连接：一次调用自动解析 schema，不出现 SCHEMA_REQUIRED', async () => {
  const { surface } = fixture()
  const single = await surface.invoke('db_list', { kind: 'table', connectionId: 'mysql-uat' })
  assert.notEqual(single.ok, false)
  assert.equal(single.schema, 'text')

  const multi = await surface.invoke('db_list', { kind: 'table', connectionId: 'postgres', search: 'daily' })
  assert.notEqual(multi.ok, false)
  assert.equal(multi.merged, true)
  assert.deepEqual(multi.items.map(item => `${item.schema}.${item.name}`), ['reporting.daily'])
})

test('六条用例的插件层最小调用：五条搜索各 1 次，合计 ≤ 8', async () => {
  const { surface } = fixture()
  const calls = [
    ['S1-03', 'db_list', { kind: 'schema', connectionId: 'mysql-sit' }],
    ['S2-03', 'db_list', { kind: 'table', search: 'orders', target: 'auto' }],
    ['S3-01', 'db_list', { kind: 'table', search: 'order', target: 'auto' }],
    ['S3-05', 'db_list', { kind: 'table', search: 't_ai_smoke', target: 'auto' }],
    ['S7-03', 'db_list', { kind: 'table', search: 'orders', target: 'auto' }],
  ]
  let total = 0
  for (const [label, tool, args] of calls) {
    const receipt = await surface.invoke(tool, args)
    total += 1
    assert.notEqual(receipt.ok, false, `${label} 不应失败：${JSON.stringify(receipt)}`)
  }
  assert.ok(total <= 8, `最小调用合计 ${total} 应 ≤ 8`)
})
}

// ---- ai-v2-fanout-search.test.mjs ----
{
/**
 * 跨连接搜索与自动 schema：六条用例里最大的一块浪费。
 *
 * 真实环境（2026-12-14）：16 个目标、7 在线；找一张 orders 调了 24 次 db_list。
 * 这里用受控目录复刻同样的形状，断言「一次调用完成搜索」且离线目标零登录。
 */

const TABLES = {
  'conn-a': { app: ['demo', 'demo_types'] },
  'conn-b': { text: ['orders'], audit: ['order_log'] },
  'conn-c': { main: [] },
  'conn-single': { only: ['orders'] },
}

function setup(options = {}) {
  const connections = options.connections ?? [
    connectionOf({ id: 'conn-a', name: 'MySQL SIT', database: 'app', settings: { database: 'app' } }),
    connectionOf({ id: 'conn-b', name: 'MySQL SIT 无默认库', database: '', settings: { username: 'reader' } }),
    connectionOf({ id: 'conn-c', name: 'SQLite', dialect: 'sqlite', database: 'main', settings: { database: 'main' } }),
    connectionOf({ id: 'conn-single', name: '唯一库连接', database: '', settings: { username: 'reader' } }),
    connectionOf({ id: 'conn-off-1', name: '离线 MySQL', live: false, generation: undefined, database: '' }),
    connectionOf({ id: 'conn-off-2', name: '离线 Oracle', dialect: 'oracle', live: false, generation: undefined, database: '' }),
  ]
  const control = createControlledService({
    connections,
    catalog: (input, ctx) => {
      if (input.kind === 'schemas') {
        const schemas = Object.keys(TABLES[ctx.connectionId] ?? {})
        return { items: schemas.map(name => ({ name })), more: false }
      }
      if (input.kind === 'tables') {
        const requested = Array.isArray(input.schemas) ? input.schemas : [input.schema]
        const filtered = requested.flatMap(schema => {
          const names = TABLES[ctx.connectionId]?.[schema] ?? []
          return (input.search ? names.filter(name => String(name).toLowerCase().includes(String(input.search).toLowerCase())) : names)
            .map(name => ({ name, type: 'table', schema }))
        })
        return { items: filtered, more: false }
      }
      return { items: [], more: false }
    },
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
  return { control, surface }
}

const logins = control => control.dispatch.filter(item => item.method === 'ensureAiConnection').length
const catalogCalls = control => control.dispatch.filter(item => item.method === 'executeCatalogTool')

test('target=auto：一次调用搜完所有在线目标，离线只记 skipped', async () => {
  const { control, surface } = setup()
  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.mode, 'fanout')
  assert.equal(receipt.searchedTargets, 4)
  assert.deepEqual(receipt.results.map(item => `${item.connectionId}.${item.schema}.${item.name}`).sort(), ['conn-b.text.orders', 'conn-single.only.orders'])
  assert.equal(receipt.skippedTargets, 2)
  assert.deepEqual(receipt.skipped.map(item => item.reason).sort(), ['offline', 'offline'])
  assert.equal(receipt.complete, true)
  assert.equal(logins(control), 0, '离线目标不得触发登录')
})

test('target=auto：查过了没有也是 complete，不报错', async () => {
  const { surface } = setup()
  const receipt = await surface.invoke('db_list', { kind: 'table', search: '不存在的表', target: 'auto' })
  assert.equal(receipt.ok, true)
  assert.deepEqual(receipt.results, [])
  assert.equal(receipt.complete, true)
  assert.equal(receipt.searchedTargets, 4)
})

test('target=auto：缺 search / 带 connectionId / 非 table 都被拒绝', async () => {
  const { surface } = setup()
  const missing = await surface.invoke('db_list', { kind: 'table', target: 'auto' })
  assert.equal(missing.code, 'MISSING_ARGUMENT')

  const conflict = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto', connectionId: 'conn-a' })
  assert.equal(conflict.code, 'INVALID_ARGUMENTS')

  const kind = await surface.invoke('db_list', { kind: 'schema', target: 'auto' })
  assert.equal(kind.code, 'UNSUPPORTED_KIND')
})

test('单连接多 schema + 按名搜索：插件遍历并带 schema 返回', async () => {
  const { control, surface } = setup()
  const receipt = await surface.invoke('db_list', { kind: 'table', connectionId: 'conn-b', search: 'order' })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.merged, true)
  assert.deepEqual(receipt.schemas.sort(), ['audit', 'text'])
  assert.deepEqual(receipt.items.map(item => `${item.schema}.${item.name}`).sort(), ['audit.order_log', 'text.orders'])
})

test('单连接多 schema 且未按名搜索：要求显式 schema，不猜第一个', async () => {
  const { surface } = setup()
  const receipt = await surface.invoke('db_list', { kind: 'table', connectionId: 'conn-b' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'SCHEMA_REQUIRED')
  assert.deepEqual(receipt.schemas.sort(), ['audit', 'text'])
  assert.ok(receipt.next.length > 0, '拒绝也要给可执行的下一步')
})

test('单连接只有唯一 schema：自动选中，不再报 SCHEMA_REQUIRED', async () => {
  const { surface } = setup()
  const receipt = await surface.invoke('db_list', { kind: 'table', connectionId: 'conn-single', search: 'orders' })
  assert.notEqual(receipt.ok, false)
  assert.equal(receipt.schema, 'only')
  assert.deepEqual(receipt.items.map(item => item.name), ['orders'])
})

test('结果超过上限：截断并置 complete:false', async () => {
  const many = Array.from({ length: 60 }, (_, index) => `t_${index}`)
  const connections = [connectionOf({ id: 'conn-many', name: '大库', database: 'app', settings: { database: 'app' } })]
  const control = createControlledService({
    connections,
    catalog: (input) => ({ items: input.kind === 'tables' ? many.map(name => ({ name })) : [{ name: 'app' }], more: false }),
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
  const receipt = await surface.invoke('db_list', { kind: 'table', search: 't_', target: 'auto' })
  assert.equal(receipt.results.length, 50)
  assert.equal(receipt.truncated, true)
  assert.equal(receipt.complete, false)
})

test('多连接多库：一次 auto 覆盖全部范围，分组批量查询不被旧预算提前截断', async () => {
  const connections = Array.from({ length: 12 }, (_, index) => connectionOf({
    id: `conn-${index}`,
    name: `库 ${index}`,
    database: '',
    settings: { username: 'reader' },
  }))
  const schemas = ['s1', 's2', 's3', 's4']
  const control = createControlledService({
    connections,
    catalog: (input) => ({
      items: input.kind === 'schemas' ? schemas.map(name => ({ name })) : [],
      more: false,
    }),
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'x', target: 'auto' })
  assert.equal(receipt.ok, true)
  assert.equal(receipt.complete, true)
  assert.equal(receipt.searchedTargets, 12)
  assert.equal(receipt.searchedSchemas, 48)
  assert.equal(receipt.skipped.some(item => item.reason === 'budget'), false)
  assert.ok(catalogCalls(control).length < 12 * 4 + 12, '批量目录查询应少于逐库查询加 schema 解析')
})
}

// ---- ai-v2-low-context.test.mjs ----
{
/**
 * 低上下文兜底与回执止损（上下文封顶策略 · 批次 B/C）。
 *
 * 覆盖：validation 不再给矛盾的 next；无结果终止语；db_status 无命中一次说清可用环境；
 * db_editor 省略目标时自动选唯一有文本的连接、多条有文本一次列候选；
 * 会话最近目标只影响 suggested 排序；成功回执带最小 reuse 块（回执自足）。
 */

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

test('fanout 空命中：complete=true 并说明已搜索范围', async () => {
  const { surface } = setup({
    catalog: input => input.kind === 'schemas'
      ? { items: [{ name: 'app' }], more: false }
      : { items: [], more: false, source: 'stub', collectedAt: '2026-12-12T00:00:00.000Z', sql: 'SHOW TABLES' },
  })
  const receipt = await surface.invoke('db_list', { kind: 'table', target: 'auto', search: 'orders' })
  assert.equal(receipt.ok, true)
  assert.equal(receipt.complete, true)
  assert.deepEqual(receipt.results, [])
  assert.match(receipt.help, /已搜索 1 个连接、1 个库/)
  assert.match(receipt.help, /已覆盖全部在线 SQL 目标/)
  assert.match(receipt.help, /未命中/)
  assert.doesNotMatch(receipt.help, /不要逐连接重查/)
})

test('db_status 环境过滤无命中：一次给出当前条件与可用环境', async () => {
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
  assert.match(receipt.help, /当前条件未匹配/)
  assert.doesNotMatch(receipt.help, /不要继续换条件过滤/)
  assert.ok([...receipt.help].length <= 120)
})

test('db_status：离线连接暴露 hasPassword，供模型判断能否自动重连', async () => {
  const connections = [
    connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', environment: 'sit' }),
    connectionOf({ id: 'sql-b', name: '报表库', generation: undefined, environment: 'sit', live: false, hasPassword: true }),
    connectionOf({ id: 'sql-c', name: '临时库', generation: undefined, environment: 'sit', live: false, hasPassword: false }),
  ]
  const { surface } = setup({ connections })
  const receipt = await surface.invoke('db_status', { family: 'sql' })
  const byId = new Map(receipt.targets.map(item => [item.connectionId, item]))
  assert.equal(byId.get('sql-b').live, false)
  assert.equal(byId.get('sql-b').hasPassword, true)
  assert.equal(byId.get('sql-c').hasPassword, false)
  assert.equal('generation' in byId.get('sql-b'), false, '离线连接仍不返回 generation')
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
}

// ---- ai-v2-next-contract.test.mjs ----
{
/**
 * next 调用建议：AI 原样调用即可执行。
 *
 * 覆盖目录纠错的字段/schema 转换、v2 工具名、提示文案，以及「建议可以真的跑通」。
 */

function surfaceOf(catalog) {
  const control = createControlledService({
    connections: [connectionOf({ id: 'sql-a', generation: 'gen-a', database: 'app' })],
    catalog,
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })
  const business = () => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
  return { control, surface, business }
}

const V1_NAMES = /database_catalog|database_execute_sql|database_status|database_history/

async function guidance(sql, extra = {}) {
  const ctx = surfaceOf()
  const receipt = await ctx.surface.invoke('db_execute', { command: sql, connectionId: 'sql-a', ...extra })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'USE_CATALOG_TOOL')
  assert.equal(receipt.next.length, 1)
  const next = receipt.next[0]
  assert.ok(V2_TOOL_NAMES.includes(next.tool), `建议必须指向 v2 工具，实际为 ${next.tool}`)
  assert.doesNotMatch(String(receipt.error), V1_NAMES)
  assert.doesNotMatch(String(receipt.help || ''), V1_NAMES)
  assert.doesNotMatch(String(next.note || ''), V1_NAMES)
  assert.deepEqual(ctx.business(), [], '纠错不得派发原始 SQL')
  return { ...ctx, receipt, next }
}

test('SHOW DATABASES → db_list kind=schema', async () => {
  const { surface, business, next } = await guidance('SHOW DATABASES')
  assert.deepEqual(next.args, { connectionId: 'sql-a', generation: 'gen-a', kind: 'schema' })
  await surface.invoke(next.tool, next.args)
  assert.deepEqual(business()[0].input, { kind: 'schemas', offset: 0 })
})

test('SHOW TABLES → db_list kind=table 且 schema 为默认库', async () => {
  const { surface, business, next } = await guidance('SHOW TABLES')
  assert.deepEqual(next.args, { connectionId: 'sql-a', generation: 'gen-a', kind: 'table', schema: 'app' })
  await surface.invoke(next.tool, next.args)
  assert.equal(business()[0].input.kind, 'tables')
  assert.equal(business()[0].input.schema, 'app')
})

test('SHOW TABLES 的显式 FROM 与入参 schema 优先于默认库', async () => {
  const from = await guidance('SHOW TABLES FROM other')
  assert.equal(from.next.args.schema, 'other')
  const declared = await guidance('SHOW TABLES', { schema: 'other2' })
  assert.equal(declared.next.args.schema, 'other2')
})

test('DESC / SHOW COLUMNS 转 db_describe 并带真实表名', async () => {
  const desc = await guidance('DESC orders')
  assert.deepEqual(desc.next.args, { connectionId: 'sql-a', generation: 'gen-a', kind: 'table', schema: 'app', name: 'orders' })
  await desc.surface.invoke(desc.next.tool, desc.next.args)
  assert.deepEqual(desc.business()[0].input, { kind: 'table', schema: 'app', table: 'orders' })

  const qualified = await guidance('DESC other.orders')
  assert.equal(qualified.next.args.schema, 'other')
  assert.equal(qualified.next.args.name, 'orders')

  const columns = await guidance('SHOW COLUMNS FROM orders')
  assert.equal(columns.next.tool, 'db_describe')
  assert.equal(columns.next.args.name, 'orders')

  const full = await guidance('SHOW FULL COLUMNS FROM other.orders')
  assert.equal(full.next.args.schema, 'other')
  assert.equal(full.next.args.name, 'orders')
})

test('系统目录查询无法确定表名时退回列表，不生成缺 name 的 describe', async () => {
  const { next } = await guidance('SELECT * FROM information_schema.columns')
  assert.equal(next.tool, 'db_list')
  assert.equal(next.args.kind, 'table')
  assert.equal(next.args.name, undefined)
})

}

// ---- ai-v2-pagination-semantics.test.mjs ----
{
/**
 * 跨源分页语义：hasMore / truncated / next 三个独立信号。
 *
 * 覆盖 Kafka 名称页与 PEEK、Nacos 四种分页、Redis 游标与不可续读。
 */

function surfaceOf(options = {}) {
  const control = createControlledService({
    connections: options.connections ?? [],
    redisResult: options.redisResult,
    nacosResult: options.nacosResult,
    nacosOutcome: options.nacosOutcome,
    textOutcome: options.textOutcome,
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })
  return { control, surface }
}

const kafka = () => connectionOf({ id: 'kafka-a', generation: 'gen-k', dialect: 'kafka', database: '' })
const nacos = () => connectionOf({ id: 'nacos-a', generation: 'gen-n', dialect: 'nacos', database: '' })
const redis = () => connectionOf({ id: 'redis-a', generation: 'gen-r', dialect: 'redis' })

for (const [label, total, pageNo, pageSize, expectMore] of [
  ['总数 0', 0, 1, 50, false],
  ['刚好一页', 50, 1, 50, false],
  ['多一条', 51, 1, 50, true],
  ['第二页未到尾', 101, 2, 50, true],
  ['末页', 101, 3, 50, false],
]) {
  test(`Nacos 分页：${label}`, async () => {
    const { surface } = surfaceOf({
      connections: [nacos()],
      nacosResult: { items: [], total, pageNo },
    })
    const receipt = await surface.invoke('db_list', { kind: 'config', namespaceId: 'public', pageNo, pageSize })
    assert.equal(receipt.hasMore, expectMore)
    assert.equal(receipt.truncated, false)
    if (expectMore) {
      assert.equal(receipt.next.length, 1)
      assert.equal(receipt.next[0].args.pageNo, pageNo + 1)
      assert.equal(receipt.next[0].args.pageSize, pageSize)
    } else {
      assert.equal(receipt.next, undefined)
    }
  })
}

for (const [label, total] of [['缺失', undefined], ['null', null], ['空串', ''], ['非法值', 'abc']]) {
  test(`Nacos 总数${label}时 hasMore 保持未知`, async () => {
    const { surface } = surfaceOf({ connections: [nacos()], nacosResult: { items: [], total, pageNo: 1 } })
    const receipt = await surface.invoke('db_list', { kind: 'config', namespaceId: 'public', pageNo: 1, pageSize: 50 })
    assert.equal(receipt.hasMore, undefined, '不能把未知总数当成 0')
    assert.equal(receipt.next, undefined)
    assert.equal(receipt.resultMeta.hasMore, undefined)
  })
}

test('Nacos 服务详情：用实例总数与实际集群生成下一页', async () => {
  const { surface, control } = surfaceOf({
    connections: [nacos()],
    nacosOutcome: () => ({ serviceName: 'orders', clusterName: 'C1', instances: { count: 101 } }),
  })
  const receipt = await surface.invoke('db_describe', {
    kind: 'service', name: 'orders', namespaceId: 'public', group: 'DEFAULT_GROUP', pageNo: 2, pageSize: 50,
  })
  assert.equal(receipt.hasMore, true)
  assert.equal(receipt.next[0].tool, 'db_describe')
  assert.equal(receipt.next[0].args.pageNo, 3)
  assert.equal(receipt.next[0].args.clusterName, 'C1', '下一页使用第一次实际选中的集群')
  assert.equal(receipt.next[0].args.name, 'orders')
  assert.equal(control.dispatch.filter(record => record.method === 'sourceNative').length, 1)
})

test('Kafka 名称页：truncated 表示还有后续，不是内容裁剪', async () => {
  const more = surfaceOf({
    connections: [kafka()],
    textOutcome: () => ({ kind: 'topics', topics: ['a'], truncated: true, nextCursor: '1', elapsedMs: 0 }),
  })
  const page = await more.surface.invoke('db_list', { kind: 'topic' })
  assert.equal(page.hasMore, true)
  assert.equal(page.truncated, false)
  assert.equal(page.next[0].args.cursor, '1')

  const ended = surfaceOf({
    connections: [kafka()],
    textOutcome: () => ({ kind: 'topics', topics: ['a'], truncated: false, elapsedMs: 0 }),
  })
  const last = await ended.surface.invoke('db_list', { kind: 'topic' })
  assert.equal(last.hasMore, false)
  assert.equal(last.truncated, false)
  assert.equal(last.next, undefined)

  const clipped = surfaceOf({
    connections: [kafka()],
    textOutcome: () => ({ kind: 'topics', topics: ['a'], truncated: true, resultTruncated: true, nextCursor: '1', elapsedMs: 0 }),
  })
  const cut = await clipped.surface.invoke('db_list', { kind: 'topic' })
  assert.equal(cut.hasMore, true)
  assert.equal(cut.truncated, true, '真实内容裁剪必须保留')
})

test('Kafka PEEK：完成、可续读、不可判断三种情况', async () => {
  const done = surfaceOf({
    connections: [kafka()],
    textOutcome: () => ({ kind: 'peek', messages: [{ offset: '99' }], complete: true, elapsedMs: 1 }),
  })
  const finished = await done.surface.invoke('db_read', { kind: 'topic', name: 't', partition: 0, from: 'LATEST' })
  assert.equal(finished.hasMore, false)
  assert.equal(finished.next, undefined)

  const more = surfaceOf({
    connections: [kafka()],
    textOutcome: () => ({ kind: 'peek', messages: [{ offset: '9' }], complete: false, elapsedMs: 1 }),
  })
  const continued = await more.surface.invoke('db_read', { kind: 'topic', name: 't', partition: 0, from: 'OFFSET', offset: '9' })
  assert.equal(continued.hasMore, true)
  assert.equal(continued.next[0].args.offset, '10')

  const empty = surfaceOf({
    connections: [kafka()],
    textOutcome: () => ({ kind: 'peek', messages: [], complete: false, reason: 'deadline', elapsedMs: 1 }),
  })
  const unknown = await empty.surface.invoke('db_read', { kind: 'topic', name: 't', partition: 0, from: 'LATEST' })
  assert.equal(unknown.hasMore, undefined, '没有消息且未完成时不能推断已读完')
  assert.equal(unknown.next, undefined)
  assert.equal(unknown.continuation, 'unavailable')
})

test('Redis：不可续读时给空 next，阻止通用层猜测', async () => {
  const { surface } = surfaceOf({
    connections: [redis()],
    redisResult: { key: 'q', keyType: 'set', ttl: -1, more: true, cursor: '0', rows: [] },
  })
  const receipt = await surface.invoke('db_read', { kind: 'key', name: 'q' })
  assert.equal(receipt.hasMore, true)
  assert.equal(receipt.truncated, false)
  assert.deepEqual(receipt.next, [])
  assert.equal(receipt.continuation, 'unavailable')
})
}

// ---- ai-v2-fanout-failure.test.mjs ----
{
function deferred() {
  let resolve
  const promise = new Promise(ok => { resolve = ok })
  return { promise, resolve }
}

function surfaceFor(connections, catalog, options = {}) {
  const control = createControlledService({ connections, catalog })
  const surface = createSurface({
    service: control.service,
    extras: [registerV2CandidateTools],
    v1: false,
    ...(options.plans === undefined ? {} : { plans: options.plans }),
  })
  return { control, surface }
}

const defaultConnection = (overrides = {}) => connectionOf({
  id: 'conn-a',
  name: '订单库',
  database: 'app',
  settings: { database: 'app' },
  ...overrides,
})

test('target=auto：单库目录失败或抛异常时保留已完成命中并逐库定位', async () => {
  const connections = [
    defaultConnection({ id: 'conn-a', name: 'A 库' }),
    defaultConnection({ id: 'conn-b', name: 'B 库', database: 'text', settings: { database: 'text' } }),
    defaultConnection({ id: 'conn-c', name: 'C 库', database: 'main', settings: { database: 'main' } }),
  ]
  const { surface } = surfaceFor(connections, (input, ctx) => {
    if (input.kind === 'schemas') {
      const schema = ctx.connectionId === 'conn-a' ? 'app' : ctx.connectionId === 'conn-b' ? 'text' : 'main'
      return { items: [{ name: schema }], more: false }
    }
    if (input.kind !== 'tables') return { items: [], more: false }
    if (ctx.connectionId === 'conn-a') return { items: [{ name: 'orders', type: 'table' }], more: false }
    if (ctx.connectionId === 'conn-b') return { ok: false, category: 'execution-failed', code: 'CATALOG_TIMEOUT', reason: 'B 库目录超时' }
    throw new Error('C 库目录异常')
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.complete, false)
  assert.deepEqual(receipt.results.map(item => `${item.connectionId}.${item.schema}.${item.name}`), ['conn-a.app.orders'])
  assert.equal(receipt.failed.length, 2)
  const failedB = receipt.failed.find(item => item.connectionId === 'conn-b')
  assert.deepEqual({ schema: failedB?.schema, code: failedB?.code }, { schema: 'text', code: 'CATALOG_TIMEOUT' })
  assert.match(String(failedB?.error), /B 库目录超时/)
  const failedC = receipt.failed.find(item => item.connectionId === 'conn-c')
  assert.equal(failedC?.schema, 'main')
  assert.match(String(failedC?.error), /C 库目录异常/)
  assert.match(receipt.help, /failed/)
})

test('多库显式合并：后续库 ok:false 或抛异常时保留已完成命中并逐库定位', async () => {
  const connections = [connectionOf({ id: 'conn-multi', name: '多库连接', database: '', settings: { username: 'reader' } })]
  const tableSchemas = []
  const { surface } = surfaceFor(connections, (input, ctx) => {
    if (input.kind === 'schemas') return { items: [{ name: 's1' }, { name: 's2' }, { name: 's3' }], more: false }
    if (input.kind === 'tables') {
      if (Array.isArray(input.schemas)) return { batchUnsupported: true }
      tableSchemas.push(`${ctx.connectionId}:${input.schema}`)
      if (input.schema === 's1') return { items: [{ name: 'orders', type: 'table' }], more: false }
      if (input.schema === 's2') return { ok: false, category: 'execution-failed', code: 'CATALOG_DENIED', reason: '无权读取 s2' }
      throw new Error('s3 目录异常')
    }
    return { items: [], more: false }
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', connectionId: 'conn-multi', search: 'ord' })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.merged, true)
  assert.deepEqual(receipt.items.map(item => `${item.schema}.${item.name}`), ['s1.orders'])
  assert.equal(receipt.complete, false)
  assert.equal(receipt.failed.length, 2, '两个失败库都要分别定位')
  const failedS2 = receipt.failed.find(item => item.schema === 's2')
  assert.equal(failedS2?.code, 'CATALOG_DENIED')
  assert.match(String(failedS2?.error), /无权读取 s2/)
  const failedS3 = receipt.failed.find(item => item.schema === 's3')
  assert.match(String(failedS3?.error), /s3 目录异常/)
  assert.deepEqual(tableSchemas, ['conn-multi:s1', 'conn-multi:s2', 'conn-multi:s3'], '失败后继续搜索后续库')
  assert.match(receipt.help, /failed/)
})

test('同库跨页搜索：后续页 ok:false 保留第一页命中并标明缺页', async () => {
  const offsets = []
  const { surface } = surfaceFor([defaultConnection()], (input) => {
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false }
    if (input.kind !== 'tables') return { items: [], more: false }
    offsets.push(input.offset)
    if (input.offset === 0) return { items: [{ name: 'orders' }], more: true }
    return { ok: false, category: 'execution-failed', code: 'CATALOG_TIMEOUT', reason: '第二页读取超时' }
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.complete, false)
  assert.deepEqual(receipt.results.map(item => item.name), ['orders'])
  assert.deepEqual(offsets, [0, 1], '第二页按原始页条数推进偏移')
  assert.equal(receipt.failed.length, 1)
  assert.deepEqual({ schema: receipt.failed[0].schema, code: receipt.failed[0].code }, { schema: 'app', code: 'CATALOG_TIMEOUT' })
  assert.match(String(receipt.failed[0].error), /第二页读取超时/)
  assert.match(receipt.help, /已拿到|已保留|failed/)
})

test('同库跨页搜索：游标不前进时停止并报告未完成', async () => {
  const offsets = []
  const { surface } = surfaceFor([defaultConnection()], (input) => {
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false }
    if (input.kind !== 'tables') return { items: [], more: false }
    offsets.push(input.offset)
    if (input.offset === 0) return { items: [{ name: 'orders' }], more: true }
    return { items: [], more: true }
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.complete, false)
  assert.deepEqual(offsets, [0, 1], '空页且 more 时不再生成同 offset 续页')
  assert.deepEqual(receipt.results.map(item => item.name), ['orders'])
  assert.equal(receipt.failed[0]?.code, 'CATALOG_INCOMPLETE')
  assert.match(String(receipt.failed[0]?.error), /未前进|不完整/)
})

test('库清单：第一页全是系统库且 more 时继续翻页并按原始条数推进', async () => {
  const schemaOffsets = []
  const tableSchemas = []
  const connection = connectionOf({ id: 'conn-sys', name: '无默认库连接', database: '', settings: { username: 'reader' } })
  const { surface } = surfaceFor([connection], (input) => {
    if (input.kind === 'schemas') {
      schemaOffsets.push(input.offset)
      if (input.offset === 0) return { items: [{ name: 'mysql' }, { name: 'performance_schema' }], more: true }
      if (input.offset === 2) return { items: [{ name: 'app' }], more: false }
      return { items: [], more: false }
    }
    if (input.kind === 'tables') {
      const requested = Array.isArray(input.schemas) ? input.schemas : [input.schema]
      for (const schema of requested) tableSchemas.push(schema)
      return { items: requested.includes('app') ? [{ schema: 'app', name: 'orders', type: 'table' }] : [], more: false }
    }
    return { items: [], more: false }
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.complete, true)
  assert.deepEqual(schemaOffsets, [0, 2], '按原始两条记录推进，不按过滤后的 0 条停滞')
  assert.deepEqual(tableSchemas, ['app'], '系统库被过滤，只搜索可见库')
  assert.deepEqual(receipt.results.map(item => `${item.connectionId}.${item.schema}.${item.name}`), ['conn-sys.app.orders'])
})

test('表清单：跨页按原始页偏移推进并去重', async () => {
  const tableOffsets = []
  const { surface } = surfaceFor([defaultConnection()], (input) => {
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false }
    if (input.kind !== 'tables') return { items: [], more: false }
    tableOffsets.push(input.offset)
    if (input.offset === 0) return { items: [{ name: 'orders' }, { name: 'orders' }], more: true }
    if (input.offset === 2) return { items: [{ name: 'orders' }, { name: 'orders_archive' }], more: false }
    return { items: [], more: false }
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.complete, true)
  assert.deepEqual(tableOffsets, [0, 2])
  assert.deepEqual(receipt.results.map(item => item.name), ['orders', 'orders_archive'], '跨页重复项只保留一次')
})

test('库清单过期快照：不当作完整覆盖，零命中也不宣称已查完', async () => {
  const connection = connectionOf({ id: 'conn-stale', name: '过期连接', database: '', settings: { username: 'reader' } })
  const { surface } = surfaceFor([connection], (input) => {
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false, stale: true }
    if (input.kind === 'tables') return { items: [], more: false }
    return { items: [], more: false }
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.stale, true)
  assert.equal(receipt.complete, false)
  assert.deepEqual(receipt.results, [])
  assert.match(receipt.help, /过期|refresh|刷新/)
  assert.doesNotMatch(receipt.help, /已覆盖全部在线 SQL 目标/)
})

test('库清单过期快照：唯一可见库不能自动选中，必须要求显式 schema 或刷新', async () => {
  const connection = connectionOf({ id: 'conn-stale', name: '过期连接', database: '', settings: { username: 'reader' } })
  const { surface } = surfaceFor([connection], (input) => {
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false, stale: true }
    return { items: [], more: false }
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', connectionId: 'conn-stale' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'SCHEMA_REQUIRED')
  assert.equal(receipt.schema, undefined, '过期快照不能证明只有一个库')
  assert.deepEqual(receipt.schemas, ['app'])
  assert.equal(receipt.stale, true)
  assert.match(receipt.help, /过期|refresh|刷新/)
})

test('超过 20 个库不再跳过整条连接，按组覆盖并保留末库精确命中', async () => {
  const connection = connectionOf({ id: 'conn-huge', name: '超大连接', database: '', settings: { username: 'reader' } })
  const tableSchemas = []
  const { surface } = surfaceFor([connection], (input) => {
    if (input.kind === 'schemas') return { items: Array.from({ length: 21 }, (_, index) => ({ name: `s${index}` })), more: false }
    if (input.kind === 'tables') {
      const requested = Array.isArray(input.schemas) ? input.schemas : [input.schema]
      tableSchemas.push(...requested)
      return { items: requested.includes('s20') ? [{ schema: 's20', name: 'orders', type: 'table' }] : [], more: false }
    }
    return { items: [], more: false }
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.complete, true)
  assert.equal(receipt.searchedSchemas, 21)
  assert.equal(receipt.skipped.some(item => item.reason === 'too-many-schemas'), false)
  assert.deepEqual(receipt.results.map(item => `${item.schema}.${item.name}`), ['s20.orders'])
  assert.ok(tableSchemas.includes('s20'), '第 21 个业务库必须被搜索')
  assert.ok(tableSchemas.length > 20, '全部业务库都已覆盖')
})

test('fanout 零命中：离线目标未查时说明无法确认，不写成已覆盖全部', async () => {
  const connections = [
    defaultConnection({ id: 'conn-a', name: 'A 库' }),
    connectionOf({ id: 'conn-off', name: '离线库', live: false, generation: undefined, database: '' }),
  ]
  const { surface } = surfaceFor(connections, (input) => {
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false }
    return { items: [], more: false }
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })

  assert.equal(receipt.ok, true)
  assert.deepEqual(receipt.results, [])
  assert.match(receipt.help, /离线目标未查/)
  assert.match(receipt.help, /无法确认是否有匹配/)
  assert.doesNotMatch(receipt.help, /已覆盖全部在线 SQL 目标/)
})

test('单库零命中：只说明当前库结果，不推断未查询范围', async () => {
  const { surface } = surfaceFor([defaultConnection()], (input) => {
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false }
    return { items: [], more: false }
  })
  const receipt = await surface.invoke('db_list', { kind: 'table', connectionId: 'conn-a', search: 'missing' })
  assert.notEqual(receipt.ok, false)
  assert.deepEqual(receipt.items, [])
  assert.match(receipt.help, /仅代表当前已查询库/)
  assert.doesNotMatch(receipt.help, /不存在/)
})

test('db_status 环境无命中：只说明已列入范围，不鼓励写成不存在', async () => {
  const connections = [
    defaultConnection({ id: 'sql-a', name: '订单库', environment: 'sit', generation: 'gen-a' }),
    defaultConnection({ id: 'sql-b', name: '报表库', environment: 'uat', generation: 'gen-b' }),
  ]
  const { surface } = surfaceFor(connections, () => ({ items: [], more: false }))
  const receipt = await surface.invoke('db_status', { environment: 'pvt' })
  assert.equal(receipt.targetCount, 0)
  assert.deepEqual(receipt.availableEnvironments, ['sit', 'uat'])
  assert.match(receipt.help, /仅代表当前已列入范围/)
  assert.match(receipt.help, /不能据此断言/)
  assert.doesNotMatch(receipt.help, /直接答复用户不存在|直接告诉用户不存在/)
  assert.ok([...receipt.help].length <= 120)
})

test('target=auto：目录查询等待期间方案换版，旧结果不返回', async () => {
  const entered = deferred()
  const gate = deferred()
  const plan = { sessionId: OWNER, revision: 3, fields: { limit: 200 } }
  const { surface } = surfaceFor([defaultConnection()], async (input) => {
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false }
    if (input.kind !== 'tables') return { items: [], more: false }
    entered.resolve()
    await gate.promise
    return { items: [{ name: 'orders' }], more: false }
  }, { plans: { [OWNER]: plan } })

  const pending = surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })
  await entered.promise
  plan.revision += 1
  gate.resolve()
  const receipt = await pending

  assert.equal(receipt.code, 'PLAN_CHANGED')
  assert.equal(receipt.results, undefined, '失效结果不能作为当前有效证据返回')
  assert.equal(receipt.ok, false)
})

test('target=auto：库清单等待期间方案换版，不继续派发表搜索', async () => {
  const entered = deferred()
  const gate = deferred()
  const plan = { sessionId: OWNER, revision: 3, fields: { limit: 200 } }
  const connection = connectionOf({ id: 'conn-a', name: '订单库', database: '', settings: { username: 'reader' } })
  const tableSchemas = []
  const { surface } = surfaceFor([connection], async (input) => {
    if (input.kind === 'schemas') {
      entered.resolve()
      await gate.promise
      return { items: [{ name: 'app' }], more: false }
    }
    tableSchemas.push(input.schema)
    return { items: [], more: false }
  }, { plans: { [OWNER]: plan } })

  const pending = surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })
  await entered.promise
  plan.revision += 1
  gate.resolve()
  const receipt = await pending

  assert.equal(receipt.code, 'PLAN_CHANGED')
  assert.deepEqual(tableSchemas, [], '方案换版后不再派发后续表搜索')
})

test('多库显式合并：库内查询等待期间方案换版，丢弃已完成结果', async () => {
  const entered = deferred()
  const gate = deferred()
  const plan = { sessionId: OWNER, revision: 3, fields: { limit: 200 } }
  const connection = connectionOf({ id: 'conn-multi', name: '多库连接', database: '', settings: { username: 'reader' } })
  const { surface } = surfaceFor([connection], async (input) => {
    if (input.kind === 'schemas') return { items: [{ name: 's1' }, { name: 's2' }], more: false }
    if (input.kind === 'tables' && Array.isArray(input.schemas)) return { batchUnsupported: true }
    if (input.kind === 'tables' && input.schema === 's1') {
      entered.resolve()
      await gate.promise
      return { items: [{ name: 'orders' }], more: false }
    }
    return { items: [], more: false }
  }, { plans: { [OWNER]: plan } })

  const pending = surface.invoke('db_list', { kind: 'table', connectionId: 'conn-multi', search: 'ord' })
  await entered.promise
  plan.revision += 1
  gate.resolve()
  const receipt = await pending

  assert.equal(receipt.code, 'PLAN_CHANGED')
  assert.equal(receipt.items, undefined, '换版后不得返回已完成页的旧结果')
  assert.equal(receipt.ok, false)
})

test('target=auto：目录等待期间连接换代，旧代结果不挂到新连接', async () => {
  const entered = deferred()
  const gate = deferred()
  const { control, surface } = surfaceFor([defaultConnection({ generation: 'gen-1' })], async (input) => {
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false }
    if (input.kind !== 'tables') return { items: [], more: false }
    entered.resolve()
    await gate.promise
    return { items: [{ name: 'orders' }], more: false }
  })

  const pending = surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })
  await entered.promise
  control.connections[0].generation = 'gen-2'
  gate.resolve()
  const receipt = await pending

  assert.equal(receipt.code, 'CONNECTION_STALE')
  assert.equal(receipt.results, undefined)
  assert.equal(receipt.ok, false)
})

test('target=auto：目录等待期间用户取消，不返回旧结果', async () => {
  const entered = deferred()
  const gate = deferred()
  const controller = new AbortController()
  const { surface } = surfaceFor([defaultConnection()], async (input) => {
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false }
    if (input.kind !== 'tables') return { items: [], more: false }
    entered.resolve()
    await gate.promise
    return { items: [{ name: 'orders' }], more: false }
  })

  const pending = surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' }, { signal: controller.signal })
  await entered.promise
  controller.abort()
  gate.resolve()
  const receipt = await pending

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'CANCELLED')
  assert.equal(receipt.results, undefined)
})

test('target=auto：并行搜索中先完成的连接换代时，不返回旧连接命中', async () => {
  const aDone = deferred()
  const bStarted = deferred()
  const bGate = deferred()
  const connections = [
    defaultConnection({ id: 'conn-a', name: 'A 库', generation: 'gen-a' }),
    defaultConnection({ id: 'conn-b', name: 'B 库', generation: 'gen-b' }),
  ]
  const { control, surface } = surfaceFor(connections, async (input, ctx) => {
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false }
    if (input.kind !== 'tables') return { items: [], more: false }
    if (ctx.connectionId === 'conn-a') {
      aDone.resolve()
      return { items: [{ name: 'orders' }], more: false }
    }
    if (ctx.connectionId === 'conn-b') {
      bStarted.resolve()
      await bGate.promise
      return { items: [{ name: 'b_orders' }], more: false }
    }
    return { items: [], more: false }
  })

  const pending = surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })
  await Promise.all([aDone.promise, bStarted.promise])
  control.connections[0].generation = 'gen-a2'
  bGate.resolve()
  const receipt = await pending

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'CONNECTION_STALE')
  assert.equal(receipt.results, undefined, '旧连接命中不得作为当前有效结果返回')
})

test('target=auto 全部离线：说明当前没有可搜索的在线 SQL 连接', async () => {
  const connections = [
    defaultConnection({ id: 'off-a', name: '离线 A', live: false, generation: undefined, database: '' }),
    defaultConnection({ id: 'off-b', name: '离线 B', live: false, generation: undefined, database: '' }),
  ]
  const { surface } = surfaceFor(connections, () => ({ items: [], more: false }))

  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.complete, false)
  assert.equal(receipt.searchedTargets, 0)
  assert.deepEqual(receipt.results, [])
  assert.equal(receipt.skipped.filter(item => item.reason === 'offline').length, 2)
  assert.match(receipt.help, /没有可搜索的在线 SQL 连接/)
  assert.doesNotMatch(receipt.help, /没有匹配的表/)
})

test('target=auto 环境筛选为空：说明筛选范围没有可搜索的在线连接', async () => {
  const connections = [
    defaultConnection({ id: 'sit-a', name: 'SIT 库', environment: 'sit', generation: 'gen-a' }),
    defaultConnection({ id: 'uat-a', name: 'UAT 库', environment: 'uat', generation: 'gen-b' }),
  ]
  const { surface } = surfaceFor(connections, () => ({ items: [], more: false }))

  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto', environment: 'pvt' })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.complete, false)
  assert.equal(receipt.searchedTargets, 0)
  assert.deepEqual(receipt.results, [])
  assert.match(receipt.help, /没有可搜索的在线 SQL 连接/)
  assert.match(receipt.help, /environment=pvt/)
  assert.match(receipt.help, /sit、uat/)
  assert.doesNotMatch(receipt.help, /没有匹配的表/)
})

test('target=auto 在线但无可见库：说明未列出可访问的业务库', async () => {
  const connection = connectionOf({ id: 'conn-empty', name: '空库连接', database: '', settings: { username: 'reader' } })
  const { surface } = surfaceFor([connection], (input) => {
    if (input.kind === 'schemas') return { items: [], more: false }
    return { items: [], more: false }
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.complete, false)
  assert.deepEqual(receipt.results, [])
  assert.ok(receipt.skipped.some(item => item.reason === 'no-schema'))
  assert.match(receipt.help, /未列出可访问的业务库/)
  assert.doesNotMatch(receipt.help, /没有匹配的表|已覆盖全部在线 SQL 目标/)
})

test('target=auto 全部查询失败：报告搜索失败且不声称没有匹配表', async () => {
  const { surface } = surfaceFor([defaultConnection()], (input) => {
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false }
    if (input.kind === 'tables') return { ok: false, code: 'CATALOG_TIMEOUT', reason: '目录服务超时' }
    return { items: [], more: false }
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.complete, false)
  assert.deepEqual(receipt.results, [])
  assert.equal(receipt.failed.length, 1)
  assert.equal(receipt.failed[0].code, 'CATALOG_TIMEOUT')
  assert.match(receipt.help, /搜索失败/)
  assert.match(receipt.help, /无法确认是否存在匹配表/)
  assert.doesNotMatch(receipt.help, /没有匹配的表/)
})

test('db_list(kind=schema, refresh=true) 失效 AI 库清单缓存，再次搜索使用最新范围', async () => {
  let schemas = ['app']
  let schemaReads = 0
  const connection = connectionOf({ id: 'conn-refresh', name: '刷新连接', database: '', settings: { username: 'reader' } })
  const { surface } = surfaceFor([connection], (input) => {
    if (input.kind === 'schemas') {
      schemaReads += 1
      return { items: schemas.map(name => ({ name })), more: false }
    }
    if (input.kind === 'tables') {
      const requested = Array.isArray(input.schemas) ? input.schemas : [input.schema]
      return {
        items: requested.flatMap(schema => schema === 'app'
          ? [{ schema: 'app', name: 'orders' }]
          : schema === 'report' ? [{ schema: 'report', name: 'report_orders' }] : []),
        more: false,
      }
    }
    return { items: [], more: false }
  })

  const first = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })
  assert.equal(first.complete, true)
  assert.deepEqual(first.results.map(item => `${item.schema}.${item.name}`), ['app.orders'])
  assert.equal(schemaReads, 1)

  schemas = ['app', 'report']
  const listed = await surface.invoke('db_list', { connectionId: 'conn-refresh', kind: 'schema', refresh: true })
  assert.deepEqual(listed.items.map(item => item.name), ['app', 'report'])
  assert.equal(schemaReads, 2)

  const second = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })
  assert.equal(second.complete, true)
  assert.equal(schemaReads, 3, '显式刷新库清单后，后续搜索必须重新枚举库范围')
  assert.equal(second.searchedSchemas, 2)
  assert.deepEqual(second.results.map(item => `${item.schema}.${item.name}`), ['app.orders', 'report.report_orders'])
})
}
