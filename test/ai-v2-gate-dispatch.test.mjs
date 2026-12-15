/**
 * 门禁二 · 工作集派发一致性（永久门禁）。
 *
 * 目标：统一混合工作集（SQL/Redis/Kafka/Nacos）下，每条受测调用都要留下完整事实：
 * 原始请求、方案 revision、解析后的 connectionId、实际 generation、默认参数、有效上限、
 * 登录次数、审批次数、文档更新次数、业务派发次数、实际请求参数、最终回执。
 *
 * 全部走真实候选注册 + 受控服务：目标解析、方案收窄、登录、审批、统一回执都是真实现，
 * 只有 ConnectionService 是替身，因此「实际派发参数」是实测而非推断。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { OWNER, createControlledService, createSurface, connectionOf, createMixedWorksetSurface, traceInvocation, mixedWorksetFixture } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'

/** 一次受测调用的期望事实：只写与「是否落到正确目标与参数」有关的字段。 */
const CASES = [
  {
    id: 'D01',
    tool: 'db_read',
    args: { kind: 'table', name: 'orders', target: '订单数据库', environment: 'sit' },
    expect: {
      connectionId: 'sql-a', generation: 'gen-sql-a', effectiveCap: 50, effectiveLimit: 50,
      actual: { method: 'runSharedQuery', schema: 'order_db', limit: 50 },
      logins: 0, approvals: 0, documents: 0, business: 1,
    },
  },
  {
    id: 'D02',
    tool: 'db_read',
    args: { kind: 'table', name: 'orders', target: '订单数据库', environment: 'uat' },
    expect: {
      connectionId: 'sql-b', generation: 'gen-sql-b', effectiveCap: 50, effectiveLimit: 50,
      actual: { method: 'runSharedQuery', schema: 'order_uat', limit: 50 },
      logins: 0, approvals: 0, documents: 0, business: 1,
    },
  },
  {
    id: 'D03',
    tool: 'db_list',
    args: { kind: 'table', target: '订单数据库', environment: 'sit' },
    expect: {
      connectionId: 'sql-a', generation: 'gen-sql-a',
      actual: { method: 'executeCatalogTool', input: { kind: 'tables', schema: 'order_db', offset: 0 } },
      logins: 0, approvals: 0, documents: 0, business: 1,
    },
  },
  {
    id: 'D04',
    tool: 'db_describe',
    args: { kind: 'table', name: 'orders', target: '订单数据库', environment: 'sit' },
    expect: {
      connectionId: 'sql-a', generation: 'gen-sql-a',
      actual: { method: 'executeCatalogTool', input: { kind: 'table', schema: 'order_db', table: 'orders' } },
      logins: 0, approvals: 0, documents: 0, business: 1,
    },
  },
  {
    id: 'D05',
    tool: 'db_read',
    args: { kind: 'key', name: 'order:1' },
    expect: {
      connectionId: 'redis-a', generation: 'gen-redis-a',
      actual: { method: 'executeRedisReadTool', operation: 'redis_value', input: { operation: 'read', key: 'order:1', cursor: '0' } },
      logins: 0, approvals: 0, documents: 0, business: 1,
    },
  },
  {
    id: 'D06',
    tool: 'db_list',
    args: { kind: 'key' },
    expect: {
      connectionId: 'redis-a', generation: 'gen-redis-a',
      actual: { method: 'executeRedisReadTool', operation: 'redis_keys', input: { cursor: '0', match: '*' } },
      logins: 0, approvals: 0, documents: 0, business: 1,
    },
  },
  {
    id: 'D07',
    tool: 'db_read',
    args: { kind: 'topic', name: 'order-events', partition: 0, from: 'BEGINNING' },
    expect: {
      connectionId: 'kafka-a', generation: 'gen-kafka-a', effectiveLimit: 20,
      actual: { method: 'executeText', text: 'PEEK "order-events" PARTITION 0 FROM BEGINNING LIMIT 20' },
      logins: 0, approvals: 0, documents: 1, business: 2,
    },
  },
  {
    id: 'D08',
    tool: 'db_read',
    args: { kind: 'config', name: 'app.yaml' },
    expect: {
      connectionId: 'nacos-a', generation: 'gen-nacos-a',
      actual: { method: 'sourceNative', action: 'nacos-config', input: { namespaceId: 'dev', group: 'ORDER_GROUP', dataId: 'app.yaml' } },
      logins: 0, approvals: 0, documents: 0, business: 1,
    },
  },
  {
    id: 'D09',
    tool: 'db_execute',
    args: { kind: 'redis', command: 'GET order:1', connectionId: 'redis-a' },
    expect: {
      connectionId: 'redis-a', generation: 'gen-redis-a',
      actual: { method: 'executeText', text: 'GET order:1' },
      logins: 0, approvals: 1, documents: 1, business: 2,
    },
  },
  {
    id: 'D10',
    tool: 'kafka_produce',
    args: { topic: 'order-events', value: 'v', connectionId: 'kafka-a' },
    expect: {
      connectionId: 'kafka-a', generation: 'gen-kafka-a',
      actual: { method: 'executeText', text: 'PRODUCE {"topic":"order-events","value":"v"}' },
      logins: 0, approvals: 1, documents: 1, business: 2,
    },
  },
  {
    id: 'D11',
    tool: 'nacos_config_write',
    args: { action: 'preview', kind: 'create', namespaceId: 'public', group: 'G', dataId: 'app', content: 'a=1', connectionId: 'nacos-a' },
    expect: {
      connectionId: 'nacos-a', generation: 'gen-nacos-a',
      actual: { method: 'sourceNative', action: 'nacos-preview', input: { namespaceId: 'public', group: 'G', dataId: 'app', kind: 'create', content: 'a=1' } },
      logins: 0, approvals: 0, documents: 0, business: 1,
    },
  },
]

function fixtureSurface() {
  const approvals = []
  const built = createMixedWorksetSurface({ approvals: () => async request => { approvals.push(request) } })
  return { ...built, approvals }
}

/** 逐字段核对：期望值是「实际字段的子集」，避免把无关字段（如 offset 的包装）当契约。 */
function assertSubset(actual, expected, label) {
  for (const [key, value] of Object.entries(expected)) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      assertSubset(actual?.[key], value, `${label}.${key}`)
      continue
    }
    assert.deepEqual(actual?.[key], value, `${label}.${key} 与期望不符`)
  }
}

test('should dispatch every workset case to the resolved target with plan defaults applied', async () => {
  for (const row of CASES) {
    // Arrange
    const { control, surface, plan, approvals } = fixtureSurface()
    const revision = plan.revision

    // Act
    const trace = await traceInvocation({ surface, control, plan, tool: row.tool, args: row.args, approvals })

    // Assert：原始请求与方案快照必须原样留痕。
    assert.deepEqual(trace.request, { tool: row.tool, args: row.args }, `${row.id} 原始请求未留痕`)
    assert.equal(trace.revision, revision, `${row.id} 记录的不是当前方案 revision`)
    assert.equal(trace.connectionId, row.expect.connectionId, `${row.id} 解析到了错误的目标`)
    assert.equal(trace.generation, row.expect.generation, `${row.id} 使用的不是实际 generation`)
    assertSubset(trace.actual, row.expect.actual, `${row.id} 实际请求参数`)
    assert.equal(trace.logins, row.expect.logins, `${row.id} 登录次数`)
    assert.equal(trace.approvals, row.expect.approvals, `${row.id} 审批次数`)
    assert.equal(trace.documentUpdates, row.expect.documents, `${row.id} 文档更新次数`)
    assert.equal(trace.businessCount, row.expect.business, `${row.id} 业务派发次数`)
    assert.notEqual(trace.receipt.ok, false, `${row.id} 回执失败：${JSON.stringify(trace.receipt)}`)
    // 有效上限必须存在且不越过来源上限，且所有派发都落在同一目标上。
    if (row.expect.effectiveCap !== undefined) assert.equal(trace.effectiveCap, row.expect.effectiveCap, `${row.id} 有效上限`)
    if (row.expect.effectiveLimit !== undefined) assert.equal(trace.effectiveLimit, row.expect.effectiveLimit, `${row.id} 有效行数`)
    for (const call of trace.dispatched) {
      if (call.connectionId !== undefined) assert.equal(call.connectionId, row.expect.connectionId, `${row.id} 有派发落到别的连接`)
    }
  }
})

test('should report the applied limit only where the source actually limits rows', async () => {
  const { control, surface, plan, approvals } = fixtureSurface()

  const sql = await traceInvocation({ surface, control, plan, tool: 'db_read', args: { kind: 'table', name: 'orders', target: '订单数据库', environment: 'sit' }, approvals })
  const redis = await traceInvocation({ surface, control, plan, tool: 'db_read', args: { kind: 'key', name: 'order:1' }, approvals })
  const kafka = await traceInvocation({ surface, control, plan, tool: 'db_read', args: { kind: 'topic', name: 'order-events', partition: 0, from: 'BEGINNING' }, approvals })
  const nacos = await traceInvocation({ surface, control, plan, tool: 'db_read', args: { kind: 'config', name: 'app.yaml' }, approvals })

  assert.deepEqual(sql.receipt.applied, { requestedLimit: null, effectiveLimit: 50, limitCap: 50, reason: 'WORKSET_LIMIT' })
  assert.equal(redis.receipt.applied, undefined, 'Redis 没有 limit 语义，不得回 applied')
  assert.equal(nacos.receipt.applied, undefined, 'Nacos 没有 limit 语义，不得回 applied')
  // F7-06：Kafka 仍沿用来源分页语义（complete/hasMore/next），但必须声明实际条数与上限。
  assert.deepEqual(kafka.receipt.applied, { requestedLimit: null, effectiveLimit: 20, limitCap: 50, reason: 'WORKSET_LIMIT' })
  assert.equal(kafka.effectiveLimit, 20, 'Kafka 的实际条数只能从 PEEK 文本核对')
})

test('should keep independent dispatch semantics when no workset plan exists', async () => {
  // Arrange：同样的连接表，但不挂方案提供器。
  const fixture = mixedWorksetFixture()
  const control = createControlledService({ connections: fixture.connections })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })

  // Act
  const trace = await traceInvocation({ surface, control, tool: 'db_read', args: { kind: 'table', name: 'orders', connectionId: 'sql-a' } })

  // Assert
  assert.equal(trace.revision, undefined, '无方案时不得记录 revision')
  assert.equal(trace.connectionId, 'sql-a')
  assert.equal(trace.receipt.applied, undefined, '无方案不得追加工作集字段')
  assert.equal(trace.actual.schema, 'order_db', '无方案时 schema 回到连接默认库')
  assert.equal(trace.actual.limit, 500, '无方案时用来源默认值')
  assert.equal(trace.businessCount, 1)
  assert.equal(trace.logins, 0)
})

test('should keep the plan from restricting the source family', async () => {
  // Arrange：方案条目只有一个 fields 记录，本地同时有 SQL 与 Redis 连接。
  const { control, surface, plan, approvals } = fixtureSurface()

  // Act：请求 Redis Key（方案字段是为 SQL/Nacos 写的）
  const trace = await traceInvocation({ surface, control, plan, tool: 'db_read', args: { kind: 'key', name: 'order:1' }, approvals })

  // Assert：方案不限定连接与来源，Redis 读取照常派发。
  assert.notEqual(trace.receipt.ok, false, JSON.stringify(trace.receipt))
  assert.equal(trace.connectionId, 'redis-a')
  assert.equal(trace.businessCount, 1)
})
