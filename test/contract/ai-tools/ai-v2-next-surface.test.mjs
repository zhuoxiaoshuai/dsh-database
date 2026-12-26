import test from 'node:test'
import assert from 'node:assert/strict'
import { aiToolRegistration } from '../../../src/host/ai-tool-registration.ts'
import { registerV2CandidateTools, V2_TOOL_NAMES, V2_DEDICATED_TOOLS } from '../../../src/host/ai-tools-v2.ts'
import { aiToolFailure } from '../../../src/host/ai-tool-contract.ts'
import { executionStop, classifyOperationFailure } from '../../../src/shared/execution.ts'
import { ServiceError, CONNECTION_ERROR_CODES } from '../../../src/shared/connection-errors.ts'
import { cancelledError } from '../../../src/host/query-pool.mjs'

// ---- ai-tool-credential-boundary.test.mjs ----
{
// 凭据参数黑名单：密码、CA 私钥材料与「复用已保存密码」开关都不得出现在工具 schema。
const FORBIDDEN_PARAMS = ['password', 'caPem', 'rememberPassword', 'useSavedPassword']
const TOOL_PREFIX = /^(?:db_|kafka_|nacos_)/
const FAMILY_STATUS_TOOLS = ['db_status']

/** 递归扫描 JSON Schema 的所有 properties，返回命中凭据字段的路径。 */
function credentialParamPaths(node, path, found = []) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return found
  const properties = node.properties
  if (properties && typeof properties === 'object' && !Array.isArray(properties)) {
    for (const [key, child] of Object.entries(properties)) {
      const childPath = `${path}.${key}`
      if (FORBIDDEN_PARAMS.includes(key)) found.push(childPath)
      credentialParamPaths(child, childPath, found)
    }
  }
  for (const key of ['items', 'oneOf']) {
    const child = node[key]
    if (Array.isArray(child)) child.forEach((entry, index) => credentialParamPaths(entry, `${path}.${key}[${index}]`, found))
    else credentialParamPaths(child, `${path}.${key}`, found)
  }
  if (node.additionalProperties && typeof node.additionalProperties === 'object') {
    credentialParamPaths(node.additionalProperties, `${path}.additionalProperties`, found)
  }
  return found
}

/** 复刻 Host 注册路径：同一 key 只注册一次，其余按真实注册函数产出运行时 schema。 */
function registerAllAiTools() {
  const tools = new Map()
  const service = { refs: () => [], list: () => [], snapshot: () => ({ connections: [] }) }
  const wrap = aiToolRegistration(tool => tools.set(tool.name, tool), service, () => true)
  const ctx = {
    tools: { register: (tool, route) => wrap(tool, route) },
    writeApproval: () => undefined,
  }
  registerV2CandidateTools(ctx, service, { storageDegraded: false }, () => true, () => [])
  return tools
}

test('schema auditor detects credential parameters instead of passing vacuously', () => {
  assert.deepEqual(credentialParamPaths({ properties: { password: { type: 'string' } } }, 'parameters'), ['parameters.password'])
  assert.deepEqual(credentialParamPaths({ properties: { connections: { items: { properties: { caPem: { type: 'string' } } } } } }, 'parameters'), ['parameters.connections.items.caPem'])
  assert.deepEqual(credentialParamPaths({ properties: { host: { type: 'string' } } }, 'parameters'), [])
})

test('registered AI tools never expose password, CA or saved-password parameters', () => {
  const tools = registerAllAiTools()
  const names = [...tools.keys()].filter(name => TOOL_PREFIX.test(name))
  assert.ok(names.length > 0, '运行时注册结果为空，断言将失去意义')
  for (const statusTool of FAMILY_STATUS_TOOLS) assert.ok(tools.has(statusTool), `缺少 ${statusTool}，无法覆盖该家族的 schema`)
  for (const name of [...V2_TOOL_NAMES, ...V2_DEDICATED_TOOLS]) assert.ok(tools.has(name), `缺少 ${name}`)
  const violations = names.flatMap(name => credentialParamPaths(tools.get(name).parameters, `${name}.parameters`))
  assert.deepEqual(violations, [], `AI 工具参数不得包含凭据字段：${violations.join(', ')}`)
})
}

// ---- ai-v2-next-surface.test.mjs ----
{
/**
 * 失败回执的 next 与当前注册面一致。
 *
 * v2 专属工具失败时不能再建议 kafka_status/nacos_status；limit 只对真正接受它的 tool+kind 收窄，
 * 且不放大源端默认范围；写操作超时先回看执行记录。
 */

const timeout = () => Object.assign(new Error('查询超时。'), { code: 'timeout' })
const offline = () => Object.assign(new Error('目标未登录。'), { code: 'offline' })
const failure = (tool, args) => JSON.parse(aiToolFailure(tool, timeout(), args))
const offlineFailure = tool => JSON.parse(aiToolFailure(tool, offline(), {}))

test('should point every v2 failure guide to db_status', () => {
  for (const tool of ['kafka_produce', 'nacos_config_write', 'kafka_scan', 'db_read']) {
    const receipt = offlineFailure(tool)
    assert.equal(receipt.next[0].tool, 'db_status', `${tool} 不得建议已退场的状态入口`)
  }
})

test('should not add a limit to a redis key read in the failure-receipt advice', () => {
  const receipt = failure('db_read', { kind: 'key', name: 'order:1' })

  assert.equal('limit' in receipt.next[0].args, false)
})

test('should not widen the Kafka default when no limit was given', () => {
  const receipt = failure('db_read', { kind: 'topic', name: 'orders' })

  assert.equal('limit' in receipt.next[0].args, false, 'Kafka 默认 20 条，追加 200 等于放大')
})

test('should add a narrowed limit for a SQL table read', () => {
  const receipt = failure('db_read', { kind: 'table', name: 'orders' })

  assert.equal(receipt.next[0].args.limit, 200)
})

test('should keep a smaller requested limit for Kafka', () => {
  const receipt = failure('db_read', { kind: 'topic', name: 'orders', limit: 10 })

  assert.equal(receipt.next[0].args.limit, 10)
})

test('should guide a timed-out execution to history instead of replaying', () => {
  const receipt = failure('db_execute', { command: 'UPDATE orders SET a = 1', taskId: 'task-1' })

  assert.equal(receipt.next[0].tool, 'db_history')
  assert.equal(receipt.next[0].args.taskId, 'task-1')
  assert.equal(receipt.next[0].args.includeResult, true)
})

test('should not suggest a limit for a redis execute timeout', () => {
  const receipt = failure('db_execute', { kind: 'redis', command: 'GET a' })

  // Redis 执行入口没有 executionId/taskId 时不能生成不含标识的 history 建议。
  assert.deepEqual(receipt.next, [], '缺少执行标识的写入口超时不再给可执行建议')
  assert.equal(receipt.retryable, false, '写入口超时不得标记为可重试')
  assert.match(String(receipt.help), /无法定位本次执行记录/)
})
}

// ---- error-code-classification.test.mjs ----
{
test('cancelledError carries a structured code', () => {
  const error = cancelledError()
  assert.equal(error.code, CONNECTION_ERROR_CODES.cancelled)
  assert.equal(error.cancelled, true)
})

test('executionStop prefers code over message wording', () => {
  // 消息不含「取消」，但 code 标明取消：仍按取消处理。
  assert.equal(executionStop({ aborted: false, dispatched: false, message: '操作中止', code: CONNECTION_ERROR_CODES.cancelled }).status, 'cancelled')
  assert.equal(executionStop({ aborted: false, dispatched: true, message: '操作中止', code: CONNECTION_ERROR_CODES.cancelled }).status, 'unknown')
  // 无 code 时正则兜底（历史持久化消息）。
  assert.equal(executionStop({ aborted: false, dispatched: false, message: '已取消。' }).status, 'cancelled')
  assert.equal(executionStop({ aborted: false, dispatched: false, message: '维护超时', code: CONNECTION_ERROR_CODES.timeout }).status, 'failed')
})

test('classifyOperationFailure maps structured codes to the ladder', () => {
  const timeout = classifyOperationFailure(new ServiceError('数据库响应过慢', CONNECTION_ERROR_CODES.timeout), { aborted: false, dispatched: true })
  assert.equal(timeout.status, 'unknown'); assert.equal(timeout.event, 'timeout')
  const closed = classifyOperationFailure(new ServiceError('载体已回收', CONNECTION_ERROR_CODES.closed), { aborted: false, dispatched: true })
  assert.equal(closed.status, 'unknown'); assert.equal(closed.event, 'disconnect')
  const carrier = classifyOperationFailure(new ServiceError('载体已回收', CONNECTION_ERROR_CODES.carrierDropped), { aborted: false, dispatched: true })
  assert.equal(carrier.event, 'disconnect')
})

test('aiToolFailure reads code before guessing from text', () => {
  const busy = JSON.parse(aiToolFailure('database_execute_sql', Object.assign(new Error('稍后再试'), { code: CONNECTION_ERROR_CODES.busy })))
  assert.equal(busy.category, 'busy')
  assert.equal(busy.retryable, true)
  const stale = JSON.parse(aiToolFailure('database_execute_sql', Object.assign(new Error('请刷新'), { code: CONNECTION_ERROR_CODES.stale })))
  assert.equal(stale.category, 'connection-changed')
})
}
