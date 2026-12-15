/**
 * P0-1 / P0-2 / P1-3 · 真实宿主接缝：`worksetPlans` + 真实 `databaseWorksetPlanProvider`。
 *
 * 与 `ai-v2-workset-*.test.mjs` 的分工：那两份用 `plans` 替身提供器，只能证明「方案形状可用」；
 * 这里用**真实** provider（读假 ctx 的 `worksetPlans` / `worksetEntries`）走真实注册包装层，
 * 证明生产形状（`{revision, environment:{id}, injectedTools, entries:[{plugin, hint, fields}]}`）
 * 真的能把条目 `fields` 落成默认 schema 与上限——但**不限定连接**。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { OWNER, createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'
import { createV2PlanGuard } from '../src/host/ai-v2-plan.ts'
import { databaseWorksetPlanProvider, databaseWorksetPlanSource } from '../src/host/database-workset-plan.ts'

const business = control => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
const queries = control => business(control).filter(record => record.method === 'runSharedQuery')

/** 假宿主 ctx：只实现两个服务位，读取形状与真实 Workset 一致（返回结构化副本）。 */
function hostContext({ plans, entries }) {
  return {
    get(name, fallback) {
      if (name === 'worksetPlans') {
        if (plans === undefined) return fallback
        return { read: sessionId => (plans[sessionId] === undefined ? undefined : structuredClone(plans[sessionId])) }
      }
      if (name === 'worksetEntries') return entries === undefined ? fallback : entries
      return fallback
    },
  }
}

/** 真实方案数据：生产形状，不是插件内部的 WorksetPlan。 */
function hostPlan({ entries, environmentId = 'local', revision = 4 }) {
  return { revision, environment: { id: environmentId }, injectedTools: ['db_read', 'db_execute'], entries }
}

const dbEntry = (fields) => [
  { plugin: 'dsh-db-suite', hint: '只查询', ...(fields === undefined ? {} : { fields }) },
]

function surfaceOf({ plan, connections } = {}) {
  const control = createControlledService({
    connections: connections ?? [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' })],
  })
  const entries = { register: () => () => {} }
  const plans = plan === undefined ? undefined : { [OWNER]: plan }
  const ctx = hostContext({ plans, entries })
  const planSource = databaseWorksetPlanSource(ctx)
  const provider = databaseWorksetPlanProvider(ctx)
  const surface = createSurface({
    service: control.service,
    extras: [registerV2CandidateTools],
    v1: false,
    planFor: provider,
    planSource,
  })
  return { control, surface, planSource, entries }
}

test('should take the read limit and default schema from the plan fields', async () => {
  // Arrange：真实方案只给了 fields，默认 schema 与上限都来自业务字段。
  const { control, surface } = surfaceOf({ plan: hostPlan({ entries: dbEntry({ schema: 'shop', limit: 100 }) }) })

  // Act
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders' })

  // Assert
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.equal(queries(control).length, 1)
  assert.equal(queries(control)[0].schema, 'shop', '派发必须带上方案字段默认 schema')
  assert.equal(queries(control)[0].limit, 100, '派发上限必须来自 fields.limit')
  assert.equal(receipt.defaultsSource, 'workset')
})

test('should let an explicit schema win over the plan default', async () => {
  const { control, surface } = surfaceOf({ plan: hostPlan({ entries: dbEntry({ schema: 'shop' }) }) })

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', schema: 'app' })

  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.equal(queries(control)[0].schema, 'app')
  assert.equal(receipt.defaultsSource, 'none', '显式给值时没有用到默认值')
})

test('should allow db_execute to inherit the plan default schema', async () => {
  // Arrange：方案字段给了默认库，执行入口可以省略 schema。
  const { control, surface } = surfaceOf({ plan: hostPlan({ entries: dbEntry({ schema: 'shop' }) }) })

  // Act
  const receipt = await surface.invoke('db_execute', { kind: 'command', command: 'UPDATE orders SET status = 1', connectionId: 'sql-a' })

  // Assert
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.equal(queries(control).length, 1, '写入口必须真的派发一次')
  assert.equal(queries(control)[0].schema, 'shop', '方案字段默认库必须落到执行参数')
  assert.match(String(queries(control)[0].sql), /UPDATE orders SET status = 1/)
})

test('should not restrict connections to anything named in the plan', async () => {
  // Arrange：方案条目里没有任何连接信息，本地却有两个 SQL 连接。
  const { control, surface } = surfaceOf({
    plan: hostPlan({ entries: dbEntry({ schema: 'shop' }) }),
    connections: [
      connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' }),
      connectionOf({ id: 'sql-b', name: '报表库', generation: 'gen-b', database: 'report_db' }),
    ],
  })

  // Act：指向第二个连接
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', connectionId: 'sql-b' })

  // Assert：方案不参与连接选择
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.equal(queries(control).length, 1)
  assert.equal(queries(control)[0].connectionId, 'sql-b')
})

test('should run without a plan when only worksetEntries exists', async () => {
  // Arrange：旧版 Workset 只有 entries，没有 worksetPlans。
  const { control, surface, planSource } = surfaceOf()

  // Act
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', connectionId: 'sql-a' })
  const status = await surface.invoke('db_status', {})

  // Assert：不抛错、按无方案运行、零额外派发
  assert.equal(planSource, 'entries-only')
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.equal(queries(control).length, 1)
  assert.equal(status.workset, 'entries-only')
  assert.match(String(status.worksetNotice), /工作集已安装但当前版本不提供方案读取/)
})

test('should report plan fields in db_status without narrowing the connection list', async () => {
  const { surface } = surfaceOf({
    plan: hostPlan({ entries: dbEntry({ schema: 'shop', limit: 100 }) }),
    connections: [
      connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' }),
      connectionOf({ id: 'sql-b', name: '报表库', generation: 'gen-b', database: 'report_db' }),
    ],
  })

  const status = await surface.invoke('db_status', {})

  assert.equal(status.workset, 'active')
  const ids = (status.targets ?? status.entries ?? []).map(item => item.connectionId ?? item.id)
  assert.deepEqual(ids.sort(), ['sql-a', 'sql-b'], '方案不再筛掉方案外连接')
  const sqlA = (status.targets ?? status.entries ?? []).find(item => (item.connectionId ?? item.id) === 'sql-a')
  assert.equal(sqlA.planDefaults.schema, 'shop')
  assert.equal(sqlA.planDefaults.limit, 100)
})

test('should refuse a plan whose environment is not local with a structured receipt', async () => {
  // Arrange：方案环境不是本机。
  const { control, surface } = surfaceOf({ plan: hostPlan({ entries: dbEntry({ schema: 'shop' }), environmentId: 'staging' }) })

  // Act
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders' })

  // Assert：可归类、派发前、零发射，且不再自指 db_status
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, 'WORKSET_PLAN_UNAVAILABLE')
  assert.equal(receipt.category, 'permission-denied')
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(receipt.retryable, false)
  assert.deepEqual(receipt.next, [])
  assert.equal(business(control).length, 0, '零派发')
})

test('should turn a plan provider error in the guard into a structured receipt', () => {
  // Arrange：提供器在等待（登录/审批）后复核时抛方案错误。
  const guard = createV2PlanGuard({
    plan: { sessionId: OWNER, revision: 9 },
    connectionId: 'sql-a',
    current() { throw Object.assign(new Error('当前工作集方案不允许在本机派发数据库工具。'), { code: 'WORKSET_PLAN_UNAVAILABLE' }) },
    refs: () => [connectionOf({ id: 'sql-a', generation: 'gen-a' })],
  })

  // Act
  const receipt = guard.check()

  // Assert：裸 Error 不得逃逸成 execution-failed
  assert.equal(receipt.code, 'WORKSET_PLAN_UNAVAILABLE')
  assert.equal(receipt.category, 'permission-denied')
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.deepEqual(receipt.next, [])
  assert.throws(() => guard.assertCurrent(), error => error.code === 'WORKSET_PLAN_UNAVAILABLE' && error.effect === 'none')
})