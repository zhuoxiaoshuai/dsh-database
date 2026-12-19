/**
 * 跨连接搜索与自动 schema：六条用例里最大的一块浪费。
 *
 * 真实环境（2026-12-14）：16 个目标、7 在线；找一张 orders 调了 24 次 db_list。
 * 这里用受控目录复刻同样的形状，断言「一次调用完成搜索」且离线目标零登录。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'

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
        const names = TABLES[ctx.connectionId]?.[input.schema] ?? []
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

test('目录预算用尽：后续目标标 budget，complete:false', async () => {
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
  assert.equal(receipt.complete, false)
  assert.ok(receipt.skipped.some(item => item.reason === 'budget'), `实际 skipped=${JSON.stringify(receipt.skipped)}`)
  assert.ok(catalogCalls(control).length <= 40 + 12, '表搜索的目录调用不应超过预算 + schema 解析')
})