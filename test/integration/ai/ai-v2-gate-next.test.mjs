/**
 * 门禁三 · next 原样调用（永久门禁）。
 *
 * 目标：回执里给出的每一条 next，模型原样照抄都不得失败。逐条校验八件事：
 * 工具存在、参数结构合法（按**注册的 parameters.schema** 校验必填与类型）、必填完整、
 * 目标未变、generation 正确、读取范围不越界、结果未知时不得建议重放写入、可原样再调用。
 *
 * 与 `ai-v2-next-gate.test.mjs` 的分工：那份按业务语义挑错（kind、目标、上限）；
 * 这里额外用**注册 schema** 做结构校验，并把「原样执行」拆成独立断言。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf, createMixedWorksetSurface } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools, V2_TOOL_NAMES, V2_DEDICATED_TOOLS } from '../../../src/host/ai-tools-v2.ts'
import { aiToolFailure, aiToolResult } from '../../../src/host/ai-tool-contract.ts'

/** 参数类失败码：next 原样执行再撞上它们，说明建议本身有结构问题。 */
const PARAM_CODES = new Set([
  'INVALID_ARGUMENTS', 'UNSUPPORTED_KIND', 'MISSING_ARGUMENT', 'MIXED_PARAMS', 'UNSUPPORTED_DETAIL',
  'UNKNOWN_TOPIC', 'TARGET_CONFLICT', 'TARGET_OUT_OF_PLAN', 'TARGET_REQUIRED',
  'TASK_OR_EXECUTION_REQUIRED', 'SCHEMA_REQUIRED', 'INVALID_PAYLOAD', 'VALIDATION_FAILED',
])

/** 允许的非参数失败：说明参数结构没问题，只是目标/权限/连接状态不允许。 */
const ACCEPTED_CODES = new Set([
  'NOT_FOUND', 'TARGET_NOT_FOUND', 'TARGET_READONLY', 'ENVIRONMENT_READ_ONLY', 'UNSUPPORTED_SCOPE',
  'CONNECTION_OFFLINE', 'CONNECTION_STALE', 'PLAN_CHANGED', 'POLICY_DENIED', 'APPROVAL_FAILED', 'CANCELLED',
])

/** 会造成写入的工具：结果未知时一条都不能出现在 next 里。 */
const WRITE_TOOLS = new Set(['db_execute', 'kafka_produce', 'kafka_tombstone', 'kafka_create_topic', 'kafka_set_group_offsets', 'nacos_config_write'])

/** 来源默认读取量：未显式请求时它就是「原始范围」。 */
const SOURCE_DEFAULT = { table: 500, topic: 20, command: 500 }
const sourceDefaultOf = kind => SOURCE_DEFAULT[kind] ?? SOURCE_DEFAULT.table

/** 单个 next 的样本：每个工具至少一条必然失败、但会进入统一回执的调用。 */
const SAMPLES = [
  ['db_status', { topic: '__missing__' }],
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

/** 失败类型 → 抛出式失败信封（覆盖任务书要求的失败矩阵）。第五项是给失败信封的原始文案。 */
const FAILURE_TYPES = [
  ['登录超时', 'db_execute', { command: 'SELECT 1', connectionId: 'sql-a' }, { code: 'timeout', phase: 'check', effect: 'none' }, '连接超时。'],
  ['读取超时', 'db_read', { kind: 'table', name: 'orders', limit: 10, connectionId: 'sql-a' }, { code: 'timeout' }, '查询超时。'],
  ['执行超时', 'db_execute', { command: 'UPDATE orders SET a = 1', connectionId: 'sql-a' }, { code: 'timeout' }, '查询超时。'],
  ['写入超时（含执行记录）', 'db_execute', { command: 'UPDATE orders SET a = 1', connectionId: 'sql-a' }, { code: 'timeout', executionId: 'exec-1' }, '查询超时。'],
  ['写入超时（仅任务号）', 'db_execute', { command: 'UPDATE orders SET a = 1', taskId: 'task-1', connectionId: 'sql-a' }, { code: 'timeout' }, '查询超时。'],
  ['写入结果未知', 'kafka_produce', { topic: 'order-events', value: 'v', connectionId: 'kafka-a' }, { effect: 'unknown' }, '执行失败。'],
  ['审批拒绝', 'db_execute', { command: 'UPDATE orders SET a = 1', connectionId: 'sql-a' }, { code: 'POLICY_DENIED', phase: 'check', effect: 'none' }, '用户拒绝写入，未执行。'],
  ['审批取消', 'db_execute', { command: 'UPDATE orders SET a = 1', connectionId: 'sql-a' }, { code: 'CANCELLED', cancelled: true }, '写入审批已取消，未执行。'],
  ['连接换代', 'db_execute', { command: 'SELECT 1', connectionId: 'sql-a' }, { code: 'CONNECTION_STALE', phase: 'check', effect: 'none' }, '连接已变化。'],
  ['方案换版', 'db_read', { kind: 'table', name: 'orders', connectionId: 'sql-a' }, { code: 'PLAN_CHANGED', phase: 'check', effect: 'none' }, '工作集方案已更新。'],
  ['队列中断', 'db_read', { kind: 'table', name: 'orders', connectionId: 'sql-a' }, { code: 'queue_drained' }, '排队请求已被中断。'],
  ['缺少字段', 'db_execute', { sql: 'select status from orders', connectionId: 'sql-a' }, { errno: 1054 }, 'Unknown column status'],
  ['缺少表', 'db_execute', { sql: 'select 1 from missing_table', connectionId: 'sql-a' }, { errno: 1146 }, 'Table missing_table not found'],
  ['迟到结果', 'kafka_produce', { topic: 'order-events', value: 'v', connectionId: 'kafka-a' }, { lateResult: true }, '执行失败。'],
]

function surfaceOf() {
  const control = createControlledService({
    connections: [
      connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-s', database: 'order_db' }),
      connectionOf({ id: 'redis-a', name: '缓存', dialect: 'redis', generation: 'gen-r', database: '2' }),
      connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' }),
      connectionOf({ id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n' }),
    ],
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
  return { control, surface }
}

/** schema 类型判定：只覆盖注册 schema 里实际出现的形状。 */
function typeMatches(node, value) {
  if (Array.isArray(node.oneOf)) return node.oneOf.some(branch => typeMatches(branch, value))
  switch (node.type) {
    case 'string': return typeof value === 'string'
    case 'integer': return Number.isInteger(value)
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'boolean': return typeof value === 'boolean'
    case 'array': return Array.isArray(value)
    case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value)
    default: return true
  }
}

/** 按注册 schema 校验参数：必填、类型、枚举、未声明字段。 */
function schemaIssues(tool, args) {
  const issues = []
  const schema = tool.parameters ?? {}
  const properties = schema.properties ?? {}
  for (const key of Array.isArray(schema.required) ? schema.required : []) {
    if (args[key] === undefined) issues.push(`缺少必填参数 ${key}`)
  }
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined) { issues.push(`参数 ${key} 是 undefined`); continue }
    const node = properties[key]
    if (node === undefined) { issues.push(`未声明的参数 ${key}`); continue }
    if (!typeMatches(node, value)) issues.push(`参数 ${key} 类型不符`)
    if (Array.isArray(node.enum) && node.enum.includes(value) === false) issues.push(`参数 ${key} 不在枚举内`)
  }
  return issues
}

/** 错误恢复类重试的读取上限：原始请求 / 来源默认值 / 工作集上限三者取最小。 */
function retryCeiling({ originalArgs = {}, kind, planCap }) {
  const sourceDefault = sourceDefaultOf(kind)
  const requested = typeof originalArgs.limit === 'number' && originalArgs.limit > 0 ? originalArgs.limit : sourceDefault
  return Math.min(requested, Math.min(sourceDefault, planCap ?? sourceDefault))
}

/** 收集语料：15 个工具的失败回执 + 失败类型信封 + 返回式部分成功 + 截断成功。 */
async function corpus() {
  const { control, surface } = surfaceOf()
  const entries = []
  for (const [name, args] of SAMPLES) {
    const receipt = await surface.invoke(name, args)
    assert.equal(receipt.ok, false, `${name} 样本应失败：${JSON.stringify(receipt)}`)
    entries.push({ label: name, receipt, originalArgs: args })
  }
  for (const [label, tool, args, facts, message] of FAILURE_TYPES) {
    const receipt = JSON.parse(aiToolFailure(tool, Object.assign(new Error(message), facts), args, { v2Surface: true }))
    assert.equal(receipt.ok, false, `${label} 必须回失败信封`)
    entries.push({ label, receipt, originalArgs: args })
  }
  const partial = JSON.parse(aiToolResult('db_execute', { command: 'UPDATE t SET a = 1; UPDATE t SET b = 2', taskId: 'task-3' }, JSON.stringify({
    ok: false, code: 'PARTIAL_EXECUTION', executionId: 'exec-partial',
    steps: [{ status: 'succeeded' }, { status: 'unknown' }],
  }), { v2Surface: true }))
  entries.push({ label: '部分成功', receipt: partial, originalArgs: { command: 'UPDATE t SET a = 1' } })

  // 截断成功：扩量建议也必须能在原目标上原样执行。
  const truncatedSurface = createMixedWorksetSurface({
    queryOutcome: (input, executionId) => ({
      executionId, status: 'succeeded', sql: input.sql, tables: [],
      model: { columns: ['n'], rows: [['1']], rowCount: 1, truncated: true, elapsedMs: 1 },
      result: { columns: ['n'], rows: [['1']], truncated: true, elapsedMs: 1 },
    }),
  })
  const truncated = await truncatedSurface.surface.invoke('db_read', { kind: 'table', name: 'orders', limit: 30, target: '订单数据库', environment: 'sit' })
  assert.equal(truncated.ok, true, `截断样本必须成功：${JSON.stringify(truncated)}`)
  return { control, surface, entries, truncated, truncatedSurface }
}

/** 逐条 next 的公共检查：注册、结构、目标、generation、上限。 */
function structuralIssues({ surface, receipt, originalArgs, label }) {
  const issues = []
  const assignment = receipt.target ?? {}
  for (const step of Array.isArray(receipt.next) ? receipt.next : []) {
    const tag = `${label} → ${JSON.stringify(step)}`
    const tool = surface.tools.get(step.tool)
    if (tool === undefined) { issues.push(`${tag} 引用了未注册工具`); continue }
    const args = step.args ?? {}
    if (typeof args !== 'object' || args === null || Array.isArray(args)) { issues.push(`${tag} 的 args 不是对象`); continue }
    for (const issue of schemaIssues(tool, args)) issues.push(`${tag} ${issue}`)
    // 目标不变：显式目标必须仍是回执里的那条连接。
    if (assignment.connectionId !== undefined && args.connectionId !== undefined && args.connectionId !== assignment.connectionId) {
      issues.push(`${tag} 换掉了原目标 ${assignment.connectionId}`)
    }
    // generation 正确：只能是与实际代次一致的那一个。
    if (args.generation !== undefined && assignment.generation !== undefined && args.generation !== assignment.generation) {
      issues.push(`${tag} 的 generation 不是实际代次`)
    }
    // 读取范围：错误恢复类建议不得放大。
    if (typeof args.limit === 'number') {
      const ceiling = retryCeiling({ originalArgs, kind: args.kind ?? originalArgs.kind, planCap: receipt.limitCap })
      if (args.limit > ceiling) issues.push(`${tag} 放大了读取范围（>${ceiling}）`)
    }
  }
  return issues
}

test('should validate every next step against the registered parameter schema', async () => {
  const { surface, entries } = await corpus()
  const issues = []
  for (const entry of entries) issues.push(...structuralIssues({ surface, ...entry }))
  assert.deepEqual(issues, [])
})

/** 辅助入口：不带业务目标就能安全调用，不要求钉住 connectionId。 */
const AUXILIARY_TOOLS = new Set(['db_status', 'db_history', 'db_templates', 'db_import'])

test('should keep the next target and generation identical to the receipt assignment', async () => {
  const { entries } = await corpus()
  const mismatched = []
  for (const entry of entries) {
    const assignment = entry.receipt.target ?? {}
    if (assignment.connectionId === undefined) continue
    for (const step of Array.isArray(entry.receipt.next) ? entry.receipt.next : []) {
      // 业务建议必须钉住本次目标：不钉就会被「唯一在线目标」规则带到别的连接。
      if (!AUXILIARY_TOOLS.has(step.tool) && step.args?.connectionId !== assignment.connectionId) {
        mismatched.push(`${entry.label} → ${step.tool} 未钉住目标 ${assignment.connectionId}`)
      }
      // 显式 generation 只能是实际代次。
      if (step.args?.generation !== undefined && step.args.generation !== assignment.generation) {
        mismatched.push(`${entry.label} → ${step.tool} 的 generation 不是实际代次`)
      }
    }
  }
  assert.deepEqual(mismatched, [])
})

test('should never suggest replaying a write when the result is unknown', async () => {
  const { entries } = await corpus()
  const replays = []
  for (const entry of entries) {
    const receipt = entry.receipt
    const unknown = receipt.effect === 'unknown' || receipt.lateResult === true || receipt.executionStatus === 'unknown'
    if (!unknown) continue
    for (const step of Array.isArray(receipt.next) ? receipt.next : []) {
      if (WRITE_TOOLS.has(step.tool)) replays.push(`${entry.label} → ${step.tool}`)
    }
  }
  assert.deepEqual(replays, [], '结果未知时不得建议任何写入入口')
  // 阳性对照：真的存在未知结果样本，否则本断言会永远通过。
  assert.ok(entries.some(entry => entry.receipt.effect === 'unknown' || entry.receipt.lateResult === true), '语料里必须有未知结果样本')
})

test('should execute every next step verbatim without a parameter error on the same target', async () => {
  const { control, surface, entries, truncated, truncatedSurface } = await corpus()
  const failures = []
  const replay = async (tool, args, assignment, label) => {
    const before = control.dispatch.length
    const receipt = await surface.invoke(tool, args)
    const dispatched = control.dispatch.slice(before).filter(record => record.method !== 'ensureAiConnection')
    if (receipt?.ok === false) {
      const code = String(receipt.code ?? '')
      if (PARAM_CODES.has(code)) failures.push(`${label} 原样执行被参数拒绝：${code} ${receipt.error ?? ''}`)
      else if (!ACCEPTED_CODES.has(code)) failures.push(`${label} 出现未识别失败码 ${code}`)
    }
    if (assignment?.connectionId !== undefined) {
      for (const call of dispatched) {
        if (call.connectionId !== undefined && call.connectionId !== assignment.connectionId) failures.push(`${label} 实际派发到了 ${call.connectionId}`)
      }
    }
  }
  for (const entry of entries) {
    for (const step of Array.isArray(entry.receipt.next) ? entry.receipt.next : []) {
      if (surface.tools.has(step.tool) !== true) continue
      await replay(step.tool, step.args ?? {}, entry.receipt.target, `${entry.label} → ${JSON.stringify(step)}`)
    }
  }
  // 截断成功的扩量建议必须能原样再读一次，并真的落在同一条连接上。
  for (const step of Array.isArray(truncated.next) ? truncated.next : []) {
    const before = truncatedSurface.control.dispatch.length
    const receipt = await truncatedSurface.surface.invoke(step.tool, step.args ?? {})
    assert.notEqual(receipt?.ok, false, `扩量建议原样执行失败：${JSON.stringify(receipt)}`)
    const call = truncatedSurface.control.dispatch.slice(before).find(record => record.method === 'runSharedQuery')
    assert.equal(call.connectionId, 'sql-a', '扩量建议必须落在同一条连接')
  }
  assert.deepEqual(failures, [])
})

test('should cover all fifteen tools and the whole failure matrix in the corpus', async () => {
  const { entries } = await corpus()
  const labels = new Set(entries.map(entry => entry.label))
  for (const name of [...V2_TOOL_NAMES, ...V2_DEDICATED_TOOLS]) assert.ok(labels.has(name), `语料缺少工具 ${name}`)
  for (const [label] of FAILURE_TYPES) assert.ok(labels.has(label), `语料缺少失败类型 ${label}`)
  // 阳性对照：语料里必须真的有 history 建议，否则「原样可执行」会退化成只测状态查询。
  const history = entries.flatMap(entry => (Array.isArray(entry.receipt.next) ? entry.receipt.next : []))
    .filter(step => step.tool === 'db_history')
  assert.ok(history.some(step => typeof step.args?.executionId === 'string'), '语料必须覆盖「带执行记录的 history 建议」')
  assert.ok(history.some(step => typeof step.args?.taskId === 'string'), '语料必须覆盖「仅任务号的 history 建议」')
})
