/**
 * F4-09 · 方案条目字段落地（纯函数）。
 *
 * 方案不限定连接：`applyPlanFields` 只把条目 `fields` 里的业务参数补成派发参数，
 * 行数上限既不能放大也不能静默忽略；Redis 执行 kind 声明必须与实际路由一致。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, connectionOf } from './helpers/ai-tool-harness.mjs'
import { applyPlanFields, describeWorksetTarget, planFieldDefaults } from '../src/host/workset-capabilities.ts'

function serviceOf() {
  return createControlledService({
    connections: [
      connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' }),
      connectionOf({ id: 'sql-b', name: '报表库', generation: 'gen-b' }),
    ],
  })
}

function connectionById(id) {
  const found = serviceOf().service.refs().find(item => item.id === id)
  assert.ok(found !== undefined, `夹具缺少连接 ${id}`)
  return found
}

const plan = { sessionId: 'session-1', revision: 7, fields: { schema: 'shop', limit: 50 } }

test('should fill the plan schema and keep the plan limit on an unspecified db_read', () => {
  const result = applyPlanFields({
    plan,
    tool: 'db_read',
    kind: 'table',
    family: 'sql',
    args: { kind: 'table', name: 'orders' },
    connection: connectionById('sql-a'),
  })

  assert.equal(result.ok, true)
  assert.equal(result.args.limit, 50, '未指定时用方案上限')
  assert.equal(result.args.schema, 'shop', '方案字段补默认库')
  assert.equal(result.schemaFromPlan, true)
  assert.ok(result.notes.some(note => /默认/.test(note)))
})

test('should keep a smaller requested limit unchanged', () => {
  const result = applyPlanFields({
    plan,
    tool: 'db_read',
    kind: 'table',
    family: 'sql',
    args: { kind: 'table', name: 'orders', limit: 10 },
    connection: connectionById('sql-a'),
  })

  assert.equal(result.args.limit, 10)
  assert.equal(result.limitFromPlan, undefined, '没有真的改变生效值时不算「来自方案」')
})

test('should narrow an oversized request to the plan limit and explain it', () => {
  const result = applyPlanFields({
    plan,
    tool: 'db_read',
    kind: 'table',
    family: 'sql',
    args: { kind: 'table', name: 'orders', limit: 500 },
    connection: connectionById('sql-a'),
  })

  assert.equal(result.args.limit, 50)
  assert.ok(result.notes.some(note => /收窄到方案上限 50/.test(note)))
})

test('should not touch the connection of the caller', () => {
  // 方案里没有任何连接信息，落地只改参数：解析到的连接原样返回。
  for (const id of ['sql-a', 'sql-b']) {
    const result = applyPlanFields({
      plan,
      tool: 'db_read',
      kind: 'table',
      family: 'sql',
      args: { kind: 'table', name: 'orders' },
      connection: connectionById(id),
    })
    assert.equal(result.ok, true)
    assert.equal(result.args.connectionId, undefined, '不得替调用方写 connectionId')
  }
})

test('should reject a conflicting publish and never rewrite an explicit schema', () => {
  const planWithPublish = { sessionId: 's', revision: 1, fields: { publish: 'model', schema: 'shop' } }
  const conflict = applyPlanFields({
    plan: planWithPublish,
    tool: 'db_execute',
    kind: 'command',
    family: 'sql',
    args: { command: 'UPDATE orders SET a = 1', publish: 'workbench' },
    connection: connectionById('sql-a'),
  })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.receipt.code, 'TARGET_CONFLICT')

  const explicit = applyPlanFields({
    plan: planWithPublish,
    tool: 'db_execute',
    kind: 'command',
    family: 'sql',
    args: { command: 'UPDATE orders SET a = 1', schema: 'app' },
    connection: connectionById('sql-a'),
  })
  assert.equal(explicit.ok, true)
  assert.equal(explicit.args.schema, 'app', '显式 schema 不被方案默认覆盖')
  assert.equal(explicit.schemaFromPlan, undefined)
})

test('should ignore invalid field values instead of widening any limit', () => {
  assert.deepEqual(planFieldDefaults({ schema: '  ', limit: 0, publish: 'editor', database: 1.5 }), {})
  assert.deepEqual(planFieldDefaults({ schema: ' shop ', limit: 12.9, publish: 'model', database: '2' }), {
    schema: 'shop', publish: 'model', limit: 12, database: '2',
  })
})

test('should only declare the redis execute kind that the router accepts', () => {
  const refs = createControlledService({ connections: [connectionOf({ id: 'redis-a', dialect: 'redis', generation: 'gen-r' })] }).service.refs()

  const description = describeWorksetTarget({ refs: () => refs }, 'redis-a')

  assert.equal(description.ok, true)
  assert.deepEqual(description.kinds.db_execute, ['redis'])
})