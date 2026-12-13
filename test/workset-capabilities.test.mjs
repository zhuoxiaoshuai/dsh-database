/**
 * A3 工作集能力（数据库侧）· 第一段：目标列表、目标描述、统一解析。
 *
 * 约束（方案 §6.1）：
 * - 打开目标列表不登录、不加载工作台或执行记录；
 * - 工具与资源种类从注册清单派生，不另维护影子表；
 * - 解析复用方案第 4 节的 `resolveV2Target`，多候选不猜。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, connectionOf } from './helpers/ai-tool-harness.mjs'
import { worksetTargets, describeWorksetTarget, resolveWorksetTarget } from '../src/host/workset-capabilities.ts'
import { DEFAULT_QUERY_ROW_LIMIT, SQL_CATALOG_MAX_OFFSET } from '../src/shared/limits.ts'

function serviceOf(options = {}) {
  const control = createControlledService({
    connections: [
      connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' }),
      connectionOf({ id: 'redis-b', name: '订单缓存', dialect: 'redis', generation: 'gen-b', database: '2' }),
      connectionOf({ id: 'kafka-c', name: '订单消息', dialect: 'kafka', generation: 'gen-c' }),
      connectionOf({ id: 'nacos-d', name: '订单配置', dialect: 'nacos', generation: 'gen-d' }),
    ],
    ...options,
  })
  return control
}

test('should list every local target without login when the workset asks for targets', () => {
  const control = serviceOf()

  const targets = worksetTargets(control.service)

  assert.deepEqual(targets.map(item => item.id), ['sql-a', 'redis-b', 'kafka-c', 'nacos-d'])
  assert.deepEqual(targets.map(item => item.kind), ['database', 'cache', 'messages', 'config'])
  assert.deepEqual(targets.map(item => item.family), ['sql', 'redis', 'kafka', 'nacos'])
  assert.deepEqual(targets.map(item => item.label), ['订单库', '订单缓存', '订单消息', '订单配置'])
  assert.deepEqual(control.dispatch, [], '打开目标列表不得登录或派发业务请求')
})

test('should keep online, generation and read-only facts visible when targets are listed', () => {
  const control = serviceOf()
  const offline = { ...control.connections[0], live: false }
  control.connections[0] = offline
  const readOnly = { ...control.connections[1], environment: 'uat', readOnly: true }
  control.connections[1] = readOnly

  const [sql, redis] = worksetTargets(control.service)

  assert.equal(sql.live, false)
  assert.equal(sql.generation, undefined, '离线目标不暴露旧代次')
  assert.equal(sql.aiWritable, false)
  assert.equal(redis.aiWritable, false, 'UAT 只读连接不可由 AI 写入')
  assert.equal(redis.environment, 'uat')
})

test('should not guess children when no cache reader is provided', () => {
  const control = serviceOf()

  const [sql] = worksetTargets(control.service)

  assert.deepEqual(sql.children, [])
  assert.equal(sql.childrenSource, 'not-loaded')
  assert.deepEqual(control.dispatch, [], '没有缓存读取器时不得为了子项去登录或查目录')
})

test('should use the provided child reader exactly once when targets are listed', () => {
  const control = serviceOf()
  const calls = []

  const targets = worksetTargets(control.service, {
    childrenOf: item => {
      calls.push(item.id)
      return item.family === 'sql' ? [{ id: 'order_db', label: 'order_db', kind: 'schema' }] : []
    },
  })

  assert.deepEqual(calls, ['sql-a', 'redis-b', 'kafka-c', 'nacos-d'])
  assert.deepEqual(targets[0].children, [{ id: 'order_db', label: 'order_db', kind: 'schema' }])
  assert.equal(targets[0].childrenSource, 'cache')
  assert.deepEqual(control.dispatch, [], '子项来自缓存，不应触发登录')
})

test('should describe only the tools that support the target family', () => {
  const control = serviceOf()

  const sql = describeWorksetTarget(control.service, 'sql-a')
  const redis = describeWorksetTarget(control.service, 'redis-b')
  const kafka = describeWorksetTarget(control.service, 'kafka-c')
  const nacos = describeWorksetTarget(control.service, 'nacos-d')

  assert.deepEqual(sql.tools, ['db_status', 'db_list', 'db_describe', 'db_read', 'db_execute', 'db_editor', 'db_history', 'db_templates'])
  assert.deepEqual(redis.tools, ['db_status', 'db_list', 'db_read', 'db_execute', 'db_history', 'db_templates'])
  assert.deepEqual(kafka.tools, ['db_status', 'db_list', 'db_describe', 'db_read', 'db_history', 'db_templates', 'kafka_scan', 'kafka_produce', 'kafka_tombstone', 'kafka_create_topic', 'kafka_set_group_offsets'])
  assert.deepEqual(nacos.tools, ['db_status', 'db_list', 'db_describe', 'db_read', 'db_history', 'nacos_config_write'])
  for (const item of [sql, redis, kafka, nacos]) assert.equal(item.tools.includes('db_import'), false, '导入不按目标核对，不应出现在目标级建议里')
})

test('should derive resource kinds from the same table as dispatch when describing a target', () => {
  const control = serviceOf()

  const sql = describeWorksetTarget(control.service, 'sql-a')
  const kafka = describeWorksetTarget(control.service, 'kafka-c')
  const nacos = describeWorksetTarget(control.service, 'nacos-d')

  assert.deepEqual(sql.kinds.db_list, ['schema', 'table'])
  assert.deepEqual(sql.kinds.db_execute, ['command'])
  assert.deepEqual(kafka.kinds.db_list, ['topic', 'group'])
  assert.deepEqual(kafka.kinds.db_describe, ['topic', 'group'])
  assert.deepEqual(kafka.kinds.db_read, ['topic'])
  assert.deepEqual(nacos.kinds.db_list, ['namespace', 'config', 'config_version', 'service'])
  assert.equal(nacos.kinds.db_execute, undefined, 'Nacos 没有执行入口')
})

test('should publish the shared limits instead of a private copy when describing SQL', () => {
  const control = serviceOf()

  const sql = describeWorksetTarget(control.service, 'sql-a')

  assert.equal(sql.limits.readRows, DEFAULT_QUERY_ROW_LIMIT)
  assert.equal(sql.limits.catalogOffsetMax, SQL_CATALOG_MAX_OFFSET)
  assert.equal(sql.limits.scope, 'sql')
  assert.equal(describeWorksetTarget(control.service, 'redis-b').limits.scope, 'source-adapters')
})

test('should report unsupported capabilities instead of pretending they exist', () => {
  const control = serviceOf()

  const redis = describeWorksetTarget(control.service, 'redis-b')
  const nacos = describeWorksetTarget(control.service, 'nacos-d')

  assert.ok(redis.unsupported.includes('describe-key'), 'Redis 没有独立元数据动作')
  assert.ok(redis.unsupported.includes('select-database'), 'Redis 不支持指定逻辑 DB')
  assert.ok(nacos.unsupported.includes('write-instance'), 'Nacos 不扩展实例写入')
})

test('should reject unknown targets with a structured failure when describing', () => {
  const control = serviceOf()

  const missing = describeWorksetTarget(control.service, 'nope')

  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'TARGET_NOT_FOUND')
  assert.deepEqual(control.dispatch, [])
})

test('should resolve an explicit target once and keep its source when the workset asks', () => {
  const control = serviceOf()

  const resolved = resolveWorksetTarget({ refs: control.service.refs(), family: 'sql', target: '订单库' })

  assert.equal(resolved.ok, true)
  assert.equal(resolved.connection.id, 'sql-a')
  assert.equal(resolved.source, 'explicit')
})

test('should return ambiguity instead of picking the first live target when resolving', () => {
  const control = createControlledService({
    connections: [
      connectionOf({ id: 'sql-a', generation: 'gen-a' }),
      connectionOf({ id: 'sql-b', name: '备用库', generation: 'gen-b' }),
    ],
  })

  const resolved = resolveWorksetTarget({ refs: control.service.refs(), family: 'sql' })

  assert.equal(resolved.ok, false)
  assert.equal(resolved.receipt.code, 'AMBIGUOUS_TARGET')
  assert.equal(resolved.receipt.candidateCount, 2)
})
