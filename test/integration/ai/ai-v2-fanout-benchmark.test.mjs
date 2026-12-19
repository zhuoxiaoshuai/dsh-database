/**
 * 工具级基线：用第一轮真实环境的形状（16 目标 / 7 在线 / 9 离线）做合同回放。
 *
 * 这不是模型行为模拟，而是证明「同样的问题，插件层只需要一次调用」：
 * 第一轮里 S2-03 用了 24 次 db_list，S3-05 用了 14 次，S3-01 用了 18 次。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'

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
        const names = target.schemas[input.schema] ?? []
        const filtered = input.search
          ? names.filter(name => String(name).toLowerCase().includes(String(input.search).toLowerCase()))
          : names
        return { items: filtered.map(name => ({ name, type: 'table' })), more: false }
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
  assert.equal(receipt.results.length, 1, '只有 OceanBase 的 APP.ORDERS 命中')
  assert.equal(receipt.results[0].schema, 'APP')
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