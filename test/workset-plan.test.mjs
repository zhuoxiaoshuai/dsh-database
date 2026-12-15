/**
 * F4-09 · 工作集方案级解析。
 *
 * 方案给出目标范围、上限与默认值；范围外目标必须明确拒绝，
 * 行数上限既不能放大也不能静默忽略，Redis 执行 kind 声明必须与实际路由一致。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, connectionOf } from './helpers/ai-tool-harness.mjs'
import { describeWorksetTarget, resolvePlannedTarget } from '../src/host/workset-capabilities.ts'

function refsOf() {
  return createControlledService({
    connections: [
      connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' }),
      connectionOf({ id: 'sql-b', name: '报表库', generation: 'gen-b' }),
    ],
  }).service.refs()
}

const plan = {
  sessionId: 'session-1',
  revision: 7,
  targets: [{ id: 'sql-a', family: 'sql', schema: 'shop', defaults: { limit: 50 }, limits: { readRows: 200 } }],
  limits: { readRows: 200 },
}

test('should apply the plan limit to an unspecified db_read', () => {
  const result = resolvePlannedTarget({ refs: refsOf(), plan, tool: 'db_read', args: { kind: 'table', name: 'orders' } })

  assert.equal(result.ok, true)
  assert.equal(result.args.limit, 50, '未指定时用方案默认值')
  assert.equal(result.args.connectionId, 'sql-a')
  assert.equal(result.args.schema, 'shop')
  assert.ok(result.notes.some(note => /默认值/.test(note)))
})

test('should keep a smaller requested limit unchanged', () => {
  const result = resolvePlannedTarget({ refs: refsOf(), plan, tool: 'db_read', args: { kind: 'table', name: 'orders', limit: 10 } })

  assert.equal(result.args.limit, 10)
})

test('should narrow an oversized request to the plan cap and explain it', () => {
  const result = resolvePlannedTarget({ refs: refsOf(), plan, tool: 'db_read', args: { kind: 'table', name: 'orders', limit: 500 } })

  assert.equal(result.args.limit, 200)
  assert.ok(result.notes.some(note => /收窄到方案上限 200/.test(note)))
})

test('should reject a target outside the plan before any dispatch', () => {
  const result = resolvePlannedTarget({ refs: refsOf(), plan, tool: 'db_read', args: { kind: 'table', name: 'orders', connectionId: 'sql-b' } })

  assert.equal(result.ok, false)
  assert.equal(result.receipt.code, 'TARGET_OUT_OF_PLAN')
  assert.deepEqual(result.receipt.allowed, ['sql-a'])
})

test('should require connectionId when the plan has several targets', () => {
  const multi = { ...plan, targets: [{ id: 'sql-a', family: 'sql' }, { id: 'sql-b', family: 'sql' }] }

  const result = resolvePlannedTarget({ refs: refsOf(), plan: multi, tool: 'db_read', args: { kind: 'table', name: 'orders' } })

  assert.equal(result.ok, false)
  assert.equal(result.receipt.code, 'TARGET_REQUIRED')
})

test('should only declare the redis execute kind that the router accepts', () => {
  const refs = createControlledService({ connections: [connectionOf({ id: 'redis-a', dialect: 'redis', generation: 'gen-r' })] }).service.refs()

  const description = describeWorksetTarget({ refs: () => refs }, 'redis-a')

  assert.equal(description.ok, true)
  assert.deepEqual(description.kinds.db_execute, ['redis'])
})
