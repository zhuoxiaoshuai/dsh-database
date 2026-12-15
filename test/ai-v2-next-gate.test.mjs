/**
 * F5-03 · next 统一门禁（F6-04.4 修正）。
 *
 * 不针对单个工具写断言，而是遍历 15 个候选工具与全部失败类型：
 * 回执里的每个 next 都必须指向已注册工具、参数结构合法、可原样执行，
 * 且不能换目标、不能放大读取范围，也不能靠「未识别的错误码」蒙混成通过。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { OWNER, createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools, V2_CAPABILITY, V2_TOOL_NAMES, V2_DEDICATED_TOOLS } from '../src/host/ai-tools-v2.ts'
import { aiToolFailure, aiToolResult } from '../src/host/ai-tool-contract.ts'

/** 参数类失败码：next 原样执行不应再触发这些。 */
const PARAM_CODES = new Set([
  'INVALID_ARGUMENTS', 'UNSUPPORTED_KIND', 'MISSING_ARGUMENT', 'MIXED_PARAMS',
  'UNSUPPORTED_DETAIL', 'UNKNOWN_TOPIC', 'TARGET_CONFLICT', 'TARGET_OUT_OF_PLAN', 'TARGET_REQUIRED',
  'TASK_OR_EXECUTION_REQUIRED', 'SCHEMA_REQUIRED', 'INVALID_PAYLOAD', 'VALIDATION_FAILED',
])

/** 可接受的非参数失败：目标/权限/连接类拒绝说明参数结构本身没问题。未登记的码一律算门禁失败。 */
const ACCEPTED_FAILURE_CODES = new Set([
  'NOT_FOUND', 'TARGET_NOT_FOUND', 'TARGET_READONLY', 'ENVIRONMENT_READ_ONLY', 'UNSUPPORTED_SCOPE',
  'CONNECTION_OFFLINE', 'CONNECTION_STALE', 'PLAN_CHANGED', 'POLICY_DENIED', 'APPROVAL_FAILED', 'CANCELLED',
])

/** 建议命中的业务方法：一旦有了派发记录，方法必须在工具的真实调用范围内。 */
const EXPECTED_METHODS = {
  db_list: ['executeCatalogTool'],
  db_describe: ['executeCatalogTool'],
  db_read: ['executeCatalogTool', 'runSharedQuery'],
  db_execute: ['runSharedQuery', 'executeRedisReadTool'],
  kafka_scan: ['executeText'],
  kafka_produce: ['executeText'],
  kafka_tombstone: ['executeText'],
  kafka_create_topic: ['executeText'],
  kafka_set_group_offsets: ['executeText'],
  nacos_config_write: ['sourceNative'],
}

/** 来源默认读取量：未显式请求时它就是「原始范围」。 */
const SOURCE_DEFAULT = { table: 500, topic: 20, command: 500 }

function sourceDefaultOf(kind) {
  return SOURCE_DEFAULT[kind] ?? SOURCE_DEFAULT.table
}

/**
 * 错误恢复类重试的读取上限：由「原始请求 / 来源默认值 / 有效工作集上限」共同决定。
 * 旧实现直接返回 stepArgs.limit，等于拿建议和自己比较，永远通过——那是假绿。
 */
function retryCeiling({ originalArgs = {}, kind, planCap }) {
  const sourceDefault = sourceDefaultOf(kind)
  const requested = typeof originalArgs.limit === 'number' && originalArgs.limit > 0 ? originalArgs.limit : sourceDefault
  return Math.min(requested, hardCeiling({ kind, planCap }))
}

/** 有效硬上限：来源默认值与工作集上限的较小者，正常结果被截断后的扩量也不得越过它。 */
function hardCeiling({ kind, planCap }) {
  const sourceDefault = sourceDefaultOf(kind)
  return Math.min(sourceDefault, planCap ?? sourceDefault)
}

function surfaceOf(options = {}) {
  const control = createControlledService({
    connections: [
      connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-s', database: 'order_db' }),
      connectionOf({ id: 'redis-a', name: '缓存', dialect: 'redis', generation: 'gen-r', database: '2' }),
      connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' }),
      connectionOf({ id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n' }),
    ],
    ...options,
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false, ...(options.surface ?? {}) })
  return { control, surface }
}

/** 每个工具至少一个必然失败、但能进入统一回执的样本。 */
const SAMPLES = [
  ['db_status', { topic: 'no-such-topic' }],
  ['db_list', { kind: 'table', connectionId: 'missing' }],
  ['db_describe', { kind: 'table', name: 'orders', connectionId: 'missing' }],
  ['db_read', { kind: 'table', name: 'orders', connectionId: 'missing' }],
  ['db_execute', { command: 'SELECT 1', connectionId: 'missing' }],
  ['db_editor', { scope: 'current', connectionId: 'missing' }],
  ['db_history', { executionId: 'missing' }],
  ['db_templates', { action: 'get', id: 'missing' }],
  ['db_import', { connections: 'not-an-array' }],
  ['kafka_scan', { topic: 't', partitions: [0], connectionId: 'kafka-a' }],
  ['kafka_produce', { topic: 't', connectionId: 'kafka-a' }],
  ['kafka_tombstone', { topic: 't', connectionId: 'kafka-a' }],
  ['kafka_create_topic', { topic: 'dsh-test-x', connectionId: 'kafka-a' }],
  ['kafka_set_group_offsets', { groupId: 'g', topic: 't', expected: { 0: null }, connectionId: 'kafka-a' }],
  ['nacos_config_write', { action: 'publish', kind: 'create', namespaceId: 'public', group: 'G', dataId: 'd', connectionId: 'nacos-a' }],
]

/** 该工具声明的 kind 集合；未声明 kind 的工具返回 undefined。 */
function declaredKinds(tool) {
  const kinds = V2_CAPABILITY.kinds[tool]
  return Array.isArray(kinds) ? kinds : undefined
}

/**
 * 单个失败回执的门禁：注册、参数结构、kind、目标、读取范围、原样执行、业务方法、未识别错误码。
 * 返回问题列表，由调用方统一断言，避免第一条失败就吞掉其余样本的证据。
 */
async function gateFailures({ surface, control, receipt, originalArgs = {}, label }) {
  const failures = []
  const next = Array.isArray(receipt.next) ? receipt.next : []
  const receiptTarget = receipt.target?.connectionId
  for (const step of next) {
    const stepLabel = `${label} → ${JSON.stringify(step)}`
    // 1. 工具必须真实注册。
    if (surface.tools.has(step.tool) !== true) { failures.push(`${stepLabel} 引用了未注册工具`); continue }
    // 2. 参数必须是对象。
    const stepArgs = step.args ?? {}
    if (typeof stepArgs !== 'object' || stepArgs === null || Array.isArray(stepArgs)) { failures.push(`${stepLabel} 的 args 非法`); continue }
    // 3. kind 必须在该工具声明范围内。
    if (typeof stepArgs.kind === 'string') {
      const kinds = declaredKinds(step.tool)
      if (!(kinds === undefined || kinds.includes(stepArgs.kind))) failures.push(`${stepLabel} 的 kind 不在声明集合内`)
    }
    // 4. 不能把目标换到另一条连接。
    if (receiptTarget !== undefined && stepArgs.connectionId !== undefined && stepArgs.connectionId !== receiptTarget) {
      failures.push(`${stepLabel} 换掉了原目标 ${receiptTarget}`)
    }
    // 5. 错误恢复类重试不得放大读取范围（ceiling 由原始请求/来源默认值/方案上限算出）。
    if (typeof stepArgs.limit === 'number') {
      const ceiling = retryCeiling({ originalArgs, kind: stepArgs.kind ?? originalArgs.kind, planCap: receipt.limitCap })
      if (stepArgs.limit > ceiling) failures.push(`${stepLabel} 放大了读取范围（>${ceiling}）`)
    }
    // 6. 原样执行：允许目标/权限/离线类失败，但不允许参数结构被拒，也不允许未识别错误码蒙混。
    const before = control.dispatch.length
    const replay = await surface.invoke(step.tool, stepArgs)
    const dispatched = control.dispatch.slice(before).filter(record => record.method !== 'ensureAiConnection')
    // 7. 建议实际命中的业务方法必须与该工具的真实调用链一致。
    const expected = EXPECTED_METHODS[step.tool]
    if (expected !== undefined) {
      for (const call of dispatched) {
        if (!expected.includes(call.method)) failures.push(`${stepLabel} 命中了非预期业务方法 ${call.method}`)
      }
    }
    // 8. 实际派发的连接必须仍是回执里的目标。
    if (receiptTarget !== undefined) {
      for (const call of dispatched) {
        if (call.connectionId !== undefined && call.connectionId !== receiptTarget) failures.push(`${stepLabel} 实际派发到了 ${call.connectionId}`)
      }
    }
    if (replay && replay.ok === false) {
      const code = String(replay.code ?? '')
      if (PARAM_CODES.has(code)) failures.push(`${stepLabel} 原样执行仍被参数拒绝：${code} ${replay.error ?? ''}`)
      else if (!ACCEPTED_FAILURE_CODES.has(code)) failures.push(`${stepLabel} 出现未识别的失败码 ${code}：不能当作通过`)
    }
  }
  return failures
}

test('should cover every registered candidate tool with a failing sample', () => {
  assert.deepEqual(SAMPLES.map(([name]) => name).sort(), [...V2_TOOL_NAMES, ...V2_DEDICATED_TOOLS].sort())
})

test('should only advertise help topics that exist in the registered surface', async () => {
  const { surface } = surfaceOf()
  const unknown = await surface.invoke('db_status', { topic: '__missing__' })
  const topics = Array.isArray(unknown.topics) ? unknown.topics : []
  assert.ok(topics.length > 0, '未知 topic 必须回可用的 topic 清单')

  for (const topic of topics) {
    if (topic === 'workflow') continue
    assert.equal(surface.tools.has(topic), true, `帮助 topic ${topic} 没有对应注册工具`)
    const guide = await surface.invoke('db_status', { topic })
    assert.equal(guide.ok, true, `帮助 topic ${topic} 无法读取`)
    assert.equal(typeof guide.guide, 'string')
  }
})

test('should only emit executable, in-scope next steps from every failure receipt', async () => {
  const { control, surface } = surfaceOf()
  const failures = []

  for (const [name, args] of SAMPLES) {
    const receipt = await surface.invoke(name, args)
    assert.equal(receipt.ok, false, `${name} 的样本应失败：${JSON.stringify(receipt)}`)
    failures.push(...await gateFailures({ surface, control, receipt, originalArgs: args, label: name }))
  }

  assert.deepEqual(failures, [])
})

/**
 * F6-04.4：补齐失败类型。每一类都必须进入统一信封，且 next 仍然满足同一套门禁。
 */
const FAILURE_TYPES = [
  ['登录超时', 'db_execute', { command: 'SELECT 1', connectionId: 'sql-a' }, { code: 'timeout', phase: 'check', effect: 'none' }],
  ['读取超时', 'db_read', { kind: 'table', name: 'orders', limit: 10, connectionId: 'sql-a' }, { code: 'timeout' }],
  ['执行超时', 'db_execute', { command: 'UPDATE orders SET a = 1', taskId: 'task-1', connectionId: 'sql-a' }, { code: 'timeout' }],
  ['写入结果未知', 'kafka_produce', { topic: 'orders', value: 'v', connectionId: 'kafka-a' }, { effect: 'unknown' }],
  ['审批拒绝', 'db_execute', { command: 'UPDATE orders SET a = 1', connectionId: 'sql-a' }, { code: 'POLICY_DENIED', phase: 'check', effect: 'none' }],
  ['审批取消', 'db_execute', { command: 'UPDATE orders SET a = 1', connectionId: 'sql-a' }, { code: 'CANCELLED', cancelled: true }],
  ['连接换代', 'db_execute', { command: 'SELECT 1', connectionId: 'sql-a' }, { code: 'CONNECTION_STALE', phase: 'check', effect: 'none' }],
  ['方案换版', 'db_read', { kind: 'table', name: 'orders', connectionId: 'sql-a' }, { code: 'PLAN_CHANGED', phase: 'check', effect: 'none' }],
  ['队列中断', 'db_read', { kind: 'table', name: 'orders', connectionId: 'sql-a' }, { code: 'queue_drained' }],
  ['缺少字段', 'db_execute', { sql: 'select status from orders', connectionId: 'sql-a' }, { errno: 1054 }],
  ['缺少表', 'db_execute', { sql: 'select 1 from missing_table', connectionId: 'sql-a' }, { errno: 1146 }],
  ['来源不支持', 'db_read', { kind: 'table', name: 'orders', partition: 0, connectionId: 'sql-a' }, { message: 'kind=table 不接受跨源参数。' }],
]

test('should keep every failure type inside the same executable-next gate', async () => {
  const { control, surface } = surfaceOf()
  const failures = []

  for (const [type, tool, args, facts] of FAILURE_TYPES) {
    const receipt = facts.message
      ? await surface.invoke(tool, { ...args, partition: 0 })
      : JSON.parse(aiToolFailure(tool, Object.assign(new Error(facts.message ?? '执行失败。'), facts), args, { v2Surface: true }))
    assert.equal(receipt.ok, false, `${type} 必须回失败信封`)
    failures.push(...await gateFailures({ surface, control, receipt, originalArgs: args, label: type }))
  }

  // 部分成功是返回式失败：家族已给出合法 next 时必须保留。
  const partial = JSON.parse(aiToolResult('db_execute', { command: 'UPDATE t SET a = 1; UPDATE t SET b = 2', taskId: 'task-3' }, JSON.stringify({
    ok: false,
    code: 'PARTIAL_EXECUTION',
    executionId: 'exec-partial',
    steps: [{ status: 'succeeded' }, { status: 'unknown' }],
  }), { v2Surface: true }))
  failures.push(...await gateFailures({ surface, control, receipt: partial, originalArgs: { command: 'UPDATE t SET a = 1' }, label: '部分成功' }))

  assert.deepEqual(failures, [])
})

test('should allow widening a truncated read only up to the effective hard cap', async () => {
  const truncated = input => ({
    executionId: 'exec-truncated',
    status: 'succeeded',
    sql: input.sql,
    tables: [],
    model: { columns: ['n'], rows: [['1']], rowCount: 1, truncated: true, elapsedMs: 1 },
    result: { columns: ['n'], rows: [['1']], truncated: true, elapsedMs: 1 },
  })
  const plan = {
    sessionId: OWNER,
    revision: 2,
    fields: { schema: 'orders', limit: 50 },
  }
  const { control, surface } = surfaceOf({
    queryOutcome: truncated,
    surface: { plans: { [OWNER]: plan } },
  })

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', limit: 30, connectionId: 'sql-a' })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.truncated, true)
  const grow = receipt.next[0]
  assert.equal(grow.tool, 'db_read')
  assert.ok(grow.args.limit > 30, '结果被截断后允许扩大读取量')
  const cap = hardCeiling({ kind: 'table', planCap: 50 })
  assert.ok(grow.args.limit <= cap, `扩量建议不得超过有效硬上限 ${cap}，实际 ${grow.args.limit}`)
  // 扩量建议必须仍然钉住本次目标，并真的能派发到同一条连接。
  assert.equal(grow.args.connectionId, 'sql-a')
  const before = control.dispatch.length
  await surface.invoke(grow.tool, grow.args)
  const call = control.dispatch.slice(before).find(record => record.method === 'runSharedQuery')
  assert.equal(call.connectionId, 'sql-a')
})
