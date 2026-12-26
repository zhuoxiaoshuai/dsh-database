import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf, createMixedWorksetSurface } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools, V2_TOOL_NAMES, V2_DEDICATED_TOOLS } from '../../../src/host/ai-tools-v2.ts'
import { aiToolFailure, aiToolResult } from '../../../src/host/ai-tool-contract.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { nacosModule } from '../../../src/host/data-sources/nacos/module.ts'

// ---- ai-v2-gate-next.test.mjs ----
{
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
  ['db_help', { topic: '__missing__' }],
  ['db_memory', { action: '__missing__' }],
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

/** 收集语料：17 个工具的失败回执 + 失败类型信封 + 返回式部分成功 + 截断成功。 */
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

test('should cover all seventeen tools and the whole failure matrix in the corpus', async () => {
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
}

// ---- ai-v2-gate-registry.test.mjs ----
{
/**
 * 门禁一 · 候选注册一致性（永久门禁）。
 *
 * 目标：v2 候选面只能由 `registerV2CandidateTools` 独自装配出「11 公共 + 6 专属 = 17」，
 * 不得重复注册、不得混入 v1 公共工具，帮助入口与建议引用的工具必须真的注册过。
 *
 * 装配说明：生产里 `registerV2CandidateTools` 内部已经调用 `registerV2DedicatedTools`，
 * 且 extras 的第 6 个参数是 `{ planFor }` 选项对象；再叠加一个 `registerV2DedicatedTools`
 * 会把选项对象当 `planFor` 函数调用并重复注册六个专属入口。门禁因此按生产形态只挂候选注册，
 * 并用注册计数器证明「17 个、每个恰好一次」。
 */

/** v1 公共面与旧专属面的工具名：候选注册面里出现任何一个都算混装。 */
const V1_NAMES = [
  'database_status', 'database_import_connections', 'database_catalog', 'database_history', 'database_templates',
  'database_execute_sql', 'database_editor',
  'kafka_status', 'kafka_topics', 'kafka_peek', 'kafka_groups', 'kafka_produce_batch',
  'redis_status', 'redis_key',
  'nacos_status', 'nacos_namespaces', 'nacos_config', 'nacos_services',
]

const EXPECTED = [...V2_TOOL_NAMES, ...V2_DEDICATED_TOOLS].sort()

function connections() {
  return [
    connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-s' }),
    connectionOf({ id: 'redis-a', name: '缓存', dialect: 'redis', generation: 'gen-r', database: '2' }),
    connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' }),
    connectionOf({ id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n' }),
  ]
}

/** 在真实注册链外包一层计数：记录每一次 register 调用，重复注册会进两次。 */
function registeredSurface() {
  const log = []
  const recorder = (ctx, ...rest) => {
    const wrapped = {
      ...ctx,
      tools: { register: (tool, route) => { log.push({ name: tool.name, route }); ctx.tools.register(tool, route) } },
    }
    registerV2CandidateTools(wrapped, ...rest)
  }
  const control = createControlledService({ connections: connections() })
  const surface = createSurface({ service: control.service, extras: [recorder], v1: false })
  return { control, surface, log }
}

test('should register eleven public and six dedicated tools once each', () => {
  // Arrange / Act
  const { surface, log } = registeredSurface()

  // Assert
  assert.equal(log.length, 17, `注册次数应为 17，实际 ${log.length}：${log.map(item => item.name).join('、')}`)
  assert.equal(V2_TOOL_NAMES.length, 11, '公共入口必须正好十一个')
  assert.equal(V2_DEDICATED_TOOLS.length, 6, '专属入口必须正好六个')
  const names = log.map(item => item.name).sort()
  assert.deepEqual(names, EXPECTED, '注册清单必须精确等于设计清单')
  const duplicates = names.filter((name, index) => index > 0 && names[index - 1] === name)
  assert.deepEqual(duplicates, [], '不允许重复注册')
  assert.equal(surface.tools.size, 17, '注册表里必须恰好十七个工具')
})

test('should not mix any v1 public or legacy exclusive tool into the candidate surface', () => {
  const { surface } = registeredSurface()

  for (const name of V1_NAMES) {
    assert.equal(surface.tools.has(name), false, `${name} 是 v1 工具，不能出现在候选注册面`)
  }
  for (const name of surface.tools.keys()) {
    assert.equal(name.startsWith('database_'), false, `${name} 使用了 v1 的 database_ 前缀`)
  }
})

test('should expose every registered tool with a local route and a typed parameter schema', () => {
  const { surface } = registeredSurface()

  for (const name of EXPECTED) {
    const tool = surface.tools.get(name)
    assert.ok(tool, `${name} 未注册`)
    assert.deepEqual(surface.routes.get(name), { kind: 'local' }, `${name} 必须是 local 路由，否则连接层会自动挑目标`)
    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 0, `${name} 缺少描述`)
    const schema = tool.parameters
    assert.equal(schema?.type, 'object', `${name} 的参数必须是对象`)
    assert.equal(typeof schema.properties, 'object', `${name} 缺少 properties`)
  }
})

test('should make every advertised help topic a real registered tool or workflow', async () => {
  const { surface } = registeredSurface()
  const unknown = await surface.invoke('db_status', { topic: '__missing__' })
  const topics = Array.isArray(unknown.topics) ? unknown.topics : []

  assert.ok(topics.length > 0, '未知 topic 必须回可用清单')
  assert.ok(topics.includes('workflow'), 'workflow 是唯一非工具 topic')
  // workflow 是模型最先读的那一篇：它点名的工具必须都存在。
  const workflow = await surface.invoke('db_status', { topic: 'workflow' })
  assert.equal(workflow.ok, true, `workflow 指南读取失败：${JSON.stringify(workflow)}`)
  const guides = [workflow.guide]
  for (const topic of topics) {
    if (topic === 'workflow') continue
    assert.equal(surface.tools.has(topic), true, `帮助 topic ${topic} 没有对应注册工具`)
    const guide = await surface.invoke('db_status', { topic })
    assert.equal(guide.ok, true, `帮助 topic ${topic} 读取失败：${JSON.stringify(guide)}`)
    assert.equal(typeof guide.guide, 'string')
    guides.push(guide.guide)
  }
  // 指南正文里点名的工具也必须存在：否则模型按说明操作会撞未注册工具。
  const referenced = new Set(guides.flatMap(text => text.match(/db_[a-z_]+/g) ?? []))
  for (const name of referenced) {
    assert.equal(surface.tools.has(name), true, `帮助正文引用了未注册工具 ${name}`)
  }
  assert.ok(referenced.size > 0, '帮助正文至少要引用一个真实工具名')
})

/** 每个工具的必然失败样本：用回执里的 next 证明建议引用的工具都真实存在。 */
const FAILING_SAMPLES = [
  ['db_status', { topic: '__missing__' }],
  ['db_list', { kind: 'table', connectionId: 'missing' }],
  ['db_describe', { kind: 'table', name: 'orders', connectionId: 'missing' }],
  ['db_read', { kind: 'table', name: 'orders', connectionId: 'missing' }],
  ['db_execute', { command: 'SELECT 1', connectionId: 'missing' }],
  ['db_editor', { scope: 'current', connectionId: 'missing' }],
  ['db_history', { executionId: 'missing' }],
  ['db_templates', { action: 'get', id: 'missing' }],
  ['db_import', { connections: 'not-an-array' }],
  ['db_help', { topic: '__missing__' }],
  ['db_memory', { action: '__missing__' }],
  ['kafka_scan', { topic: 't', partitions: [0], connectionId: 'kafka-a' }],
  ['kafka_produce', { topic: 't', connectionId: 'kafka-a' }],
  ['kafka_tombstone', { topic: 't', connectionId: 'kafka-a' }],
  ['kafka_create_topic', { topic: 'dsh-test-x', connectionId: 'kafka-a' }],
  ['kafka_set_group_offsets', { groupId: 'g', topic: 't', expected: { 0: null }, connectionId: 'kafka-a' }],
  ['nacos_config_write', { action: 'publish', kind: 'create', namespaceId: 'public', group: 'G', dataId: 'd', connectionId: 'nacos-a' }],
]

test('should only reference registered tools from every failure receipt next step', async () => {
  const { surface } = registeredSurface()
  const missing = []

  for (const [name, args] of FAILING_SAMPLES) {
    const receipt = await surface.invoke(name, args)
    assert.equal(receipt.ok, false, `${name} 的样本应失败：${JSON.stringify(receipt)}`)
    for (const step of Array.isArray(receipt.next) ? receipt.next : []) {
      if (surface.tools.has(step.tool) !== true) missing.push(`${name} → ${step.tool}`)
    }
  }

  assert.deepEqual(missing, [], '失败建议引用了未注册工具')
})
}

// ---- ai-v2-kafka-association-pagination.test.mjs ----
{
/**
 * Kafka 关联查询分页。
 *
 * 驱动真实返回：{complete:false, nextCursor:'100', scanned:100, failed:0}，没有 truncated。
 * 测试替身必须使用这一结构，不能为了适配实现补字段。
 */

function surfaceOf(textOutcome) {
  const control = createControlledService({
    connections: [connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' })],
    textOutcome,
  })
  return { control, surface: createSurface({ service: control.service, extras: [registerV2CandidateTools] }) }
}

test('should page a topic association query by an advancing nextCursor', async () => {
  const { control, surface } = surfaceOf(() => ({ kind: 'topic-groups', topic: 'order-events', associations: ['billing'], complete: false, nextCursor: '100', scanned: 100, failed: 0 }))

  const receipt = await surface.invoke('db_list', { kind: 'group', topic: 'order-events', cursor: '0', connectionId: 'kafka-a' })

  assert.equal(receipt.hasMore, true, '有推进的 nextCursor 就必须给续页')
  const next = receipt.next[0]
  assert.equal(next.args.kind, 'group')
  assert.equal(next.args.topic, 'order-events')
  assert.equal(next.args.cursor, '100')

  control.dispatch.length = 0
  await surface.invoke(next.tool, next.args)
  assert.equal(control.dispatch[0].text, 'TOPIC_GROUPS "order-events" CURSOR 100', '第二页必须保留原 topic')
})

test('should finish when the driver completes without a cursor', async () => {
  const { surface } = surfaceOf(() => ({ kind: 'topic-groups', topic: 'order-events', associations: [], complete: true, scanned: 10, failed: 0 }))

  const receipt = await surface.invoke('db_list', { kind: 'group', topic: 'order-events', connectionId: 'kafka-a' })

  assert.equal(receipt.hasMore, false)
  assert.equal('next' in receipt, false)
})

test('should keep an incomplete state visible when the driver gives no cursor', async () => {
  const { surface } = surfaceOf(() => ({ kind: 'topic-groups', topic: 'order-events', associations: [], complete: false, scanned: 100, failed: 0 }))

  const receipt = await surface.invoke('db_list', { kind: 'group', topic: 'order-events', connectionId: 'kafka-a' })

  assert.equal(receipt.hasMore, undefined, '三态：不完整但无游标是未知')
  assert.deepEqual(receipt.next, [])
  assert.equal(receipt.continuation, 'incomplete')
  assert.match(String(receipt.help), /没有可用游标/)
})

test('should stop with a stalled cursor when the driver does not advance', async () => {
  const { surface } = surfaceOf(() => ({ kind: 'topic-groups', topic: 'order-events', associations: [], complete: false, nextCursor: '50', scanned: 50, failed: 0 }))

  const receipt = await surface.invoke('db_list', { kind: 'group', topic: 'order-events', cursor: '50', connectionId: 'kafka-a' })

  assert.equal(receipt.hasMore, undefined)
  assert.equal(receipt.continuation, 'stalled')
  assert.match(String(receipt.help), /游标没有推进/)
})

test('should keep per-group failures and warnings from the driver', async () => {
  const { surface } = surfaceOf(() => ({
    kind: 'topic-groups',
    topic: 'order-events',
    associations: ['billing'],
    complete: true,
    nextCursor: undefined,
    scanned: 3,
    failed: 1,
    warning: '消费组 billing 检查失败。',
  }))

  const receipt = await surface.invoke('db_list', { kind: 'group', topic: 'order-events', connectionId: 'kafka-a' })

  assert.equal(receipt.failed, 1)
  assert.equal(receipt.warning, '消费组 billing 检查失败。')
  assert.equal(receipt.hasMore, false)
})

test('should keep result truncation separate from pagination', async () => {
  const { surface } = surfaceOf(() => ({ kind: 'topics', topics: ['a'], complete: true, resultTruncated: true }))

  const receipt = await surface.invoke('db_list', { kind: 'topic', connectionId: 'kafka-a' })

  assert.equal(receipt.truncated, true, '内容裁剪只认 resultTruncated')
  assert.equal(receipt.hasMore, false)
})
}

// ---- ai-v2-login-attribution.test.mjs ----
{
/**
 * 执行入口的登录失败归属。
 *
 * 断言口径：登录阶段失败的 `sent` 必须为 false，`phase=check`、`effect=none`，
 * 且回执带已解析目标；业务派发次数为 0。正常在线执行才允许 `sent=true`。
 */

function surfaceOf(options) {
  const control = createControlledService(options)
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })
  return { control, surface }
}

const business = control => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
const logins = control => control.dispatch.filter(record => record.method === 'ensureAiConnection')

test('should report an undispatched Redis command when the saved password is missing', async () => {
  const { control, surface } = surfaceOf({
    connections: [connectionOf({ id: 'redis-1', name: '缓存', dialect: 'redis', generation: 'gen-r', live: false })],
    loginOutcome: () => { throw Object.assign(new Error('未保存密码，请先在数据库工作台登录。'), { code: 'no-password' }) },
  })

  const receipt = await surface.invoke('db_execute', { kind: 'redis', command: 'GET orders:1', connectionId: 'redis-1' })

  assert.equal(logins(control).length, 1)
  assert.deepEqual(business(control), [], '登录失败时不得派发业务命令')
  assert.equal(receipt.ok, false)
  assert.equal(receipt.attempt.sent, false)
  assert.equal(receipt.attempt.layer, 'validate')
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(receipt.target.connectionId, 'redis-1')
  assert.ok(receipt.next.length > 0)
  assert.equal(receipt.next[0].tool, 'db_status')
})

test('should report an undispatched SQL statement when login times out', async () => {
  const { control, surface } = surfaceOf({
    connections: [connectionOf({ id: 'sql-1', generation: 'gen-s', live: false })],
    loginOutcome: () => { throw Object.assign(new Error('登录超时。'), { code: 'timeout' }) },
  })

  const receipt = await surface.invoke('db_execute', { command: 'SELECT 1', connectionId: 'sql-1' })

  assert.equal(logins(control).length, 1)
  assert.deepEqual(business(control), [], '超时发生在登录阶段，业务语句零派发')
  assert.equal(receipt.attempt.sent, false)
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(receipt.target.connectionId, 'sql-1')
})

test('should report an undispatched statement when the connection disappears after login', async () => {
  const { control, surface } = surfaceOf({
    connections: [connectionOf({ id: 'sql-1', generation: 'gen-s', live: false })],
    // 登录返回成功，但 refs 仍是离线：模拟登录后连接被关闭。
    loginOutcome: () => undefined,
  })

  const receipt = await surface.invoke('db_execute', { command: 'SELECT 1', connectionId: 'sql-1' })

  assert.equal(logins(control).length, 1)
  assert.deepEqual(business(control), [])
  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'connection-missing')
  assert.equal(receipt.retryable, false, '目标仍未就绪时不应提示立即重试')
  assert.match(receipt.next[0].note, /不要立即重试/)
  assert.equal(receipt.attempt.sent, false)
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(receipt.target.connectionId, 'sql-1')
})

test('should classify an unclear login error as connection-missing and not suggest blind retry', async () => {
  const { control, surface } = surfaceOf({
    connections: [connectionOf({ id: 'sql-1', name: 'UAT 库', generation: 'gen-s', live: false })],
    loginOutcome: () => { throw new Error('Connection lost') },
  })

  const receipt = await surface.invoke('db_execute', { command: 'SELECT 1', connectionId: 'sql-1' })

  assert.equal(logins(control).length, 1)
  assert.deepEqual(business(control), [], '登录失败时业务语句零派发')
  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'connection-missing')
  assert.equal(receipt.retryable, false, '登录失败不应提示原地重试')
  assert.equal(receipt.attempt.sent, false)
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(receipt.target.connectionId, 'sql-1')
  assert.equal(receipt.next[0].tool, 'db_status')
  assert.match(receipt.next[0].note, /不要立即重试/)
  assert.match(receipt.help, /未派发/)
})

test('should report zero login and zero dispatch when the login service is unavailable', async () => {
  const control = createControlledService({
    connections: [connectionOf({ id: 'sql-1', generation: 'gen-s', live: false })],
  })
  delete control.service.ensureAiConnection
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })

  const receipt = await surface.invoke('db_execute', { command: 'SELECT 1', connectionId: 'sql-1' })

  assert.deepEqual(control.dispatch, [], '没有登录能力时不得尝试派发')
  assert.equal(receipt.ok, false)
  assert.equal(receipt.attempt.sent, false)
  assert.equal(receipt.target.connectionId, 'sql-1')
})

test('should keep sent true only after the statement actually reaches the data source', async () => {
  const { control, surface } = surfaceOf({
    connections: [connectionOf({ id: 'sql-1', generation: 'gen-s' })],
  })

  const receipt = await surface.invoke('db_execute', { command: 'SELECT 1', connectionId: 'sql-1' })

  assert.equal(receipt.ok, true)
  assert.deepEqual(logins(control), [], '在线连接不需要重复登录')
  assert.equal(business(control).length, 1, JSON.stringify(business(control).map(record => record.method)))
  assert.equal(receipt.attempt.sent, true)
})
}

// ---- ai-v2-nacos-service.test.mjs ----
{
/**
 * 真实 NacosService 的写入链路。
 *
 * 与 `ai-v2-nacos-write.test.mjs` 的区别：那份只验证 v1/v2 映射一致；
 * 这里装配真实 `nacosModule.native`（内部就是 `NacosService`），
 * 只把最底层的 HTTP 请求换成受控 dispatch，因此 action、版本校验、
 * 预览令牌消费与审批都在真实实现里跑一遍。
 */

/** 受控 Nacos 配置态：只模拟「读基线 / 写配置」两个底层动作。 */
function nacosSurface({ environment = 'sit', readOnly = false, approvals } = {}) {
  const control = createControlledService({
    connections: [connectionOf({
      id: 'nacos-a', name: '配置中心', dialect: 'nacos', generation: 'gen-n',
      environment, readOnly,
      settings: { environment, ...(readOnly ? { readOnly: true } : {}) },
    })],
  })
  const executions = new ExecutionStore(undefined, 'async')
  const port = nacosModule.native({ executions })
  const sent = []
  let config
  let writes = 0
  const dispatch = async (action, body, _signal, hooks) => {
    sent.push({ action, body })
    hooks?.onDispatched?.()
    if (action === 'nacos-config') {
      if (config === undefined) throw Object.assign(new Error('配置不存在。'), { category: 'not-found' })
      return { content: config.content, md5: config.md5, type: config.type }
    }
    if (action === 'nacos-write') {
      writes += 1
      config = { content: String(body.content ?? ''), md5: `md5-${writes + 1}`, type: body.type || 'text' }
      return { ok: true }
    }
    return { ok: true }
  }
  const service = {
    ...control.service,
    // 真实模块装配：NacosService 内部完成 action 校验、版本冲突、预览令牌与审批后写入。
    sourceNative: request => {
      const connection = control.connections.find(item => item.id === request.connectionId)
      return port.request({
        ...request,
        connection,
        validate: () => {},
        readDocument: () => ({ text: '', controller: 'ai', revision: 1 }),
        dispatch,
      })
    },
  }
  const surface = createSurface({
    service,
    executions,
    extras: [registerV2CandidateTools],
    v1: false,
    ...(approvals === undefined ? {} : { approvals }),
  })
  return {
    control, sent, surface,
    setConfig: value => { config = value },
    configOf: () => config,
    writes: () => sent.filter(record => record.action === 'nacos-write'),
  }
}

const target = { namespaceId: 'public', group: 'DEFAULT_GROUP', dataId: 'app.yaml', connectionId: 'nacos-a' }

test('should write once through the real service for preview create then publish', async () => {
  const { surface, sent, writes, configOf } = nacosSurface()

  const preview = await surface.invoke('nacos_config_write', { ...target, action: 'preview', kind: 'create', type: 'properties', content: 'a=1' })
  assert.equal(preview.ok, undefined, JSON.stringify(preview))
  assert.equal(typeof preview.previewToken, 'string')

  const published = await surface.invoke('nacos_config_write', { ...target, action: 'publish', kind: 'create', type: 'properties', content: 'a=1', previewToken: preview.previewToken })

  assert.equal(published.ok !== false, true, JSON.stringify(published))
  assert.equal(writes().length, 1, '只允许一次真实写入')
  assert.equal(writes()[0].body.kind, 'create')
  assert.equal(writes()[0].body.content, 'a=1')
  assert.equal(sent.some(record => record.action === 'nacos-publish' || record.action === 'nacos-delete'), false, '不能出现不存在的内部动作名')
  assert.equal(configOf().content, 'a=1')
})

test('should apply edits and write once when updating a matching version', async () => {
  const { surface, writes, configOf, setConfig } = nacosSurface()
  setConfig({ content: 'a=1', md5: 'md5-v1', type: 'properties' })
  const edits = [{ oldText: 'a=1', newText: 'a=2' }]

  const preview = await surface.invoke('nacos_config_write', { ...target, action: 'preview', kind: 'update', expectedMd5: 'md5-v1', edits })
  assert.equal(preview.ok, undefined, JSON.stringify(preview))

  const published = await surface.invoke('nacos_config_write', { ...target, action: 'publish', kind: 'update', expectedMd5: 'md5-v1', edits, previewToken: preview.previewToken })

  assert.equal(published.ok !== false, true, JSON.stringify(published))
  assert.equal(writes().length, 1)
  assert.equal(writes()[0].body.kind, 'update')
  assert.equal(writes()[0].body.content, 'a=2', '写入的是应用 edits 后的正文')
  assert.equal(configOf().content, 'a=2')
})

test('should dispatch kind=delete for a previewed delete', async () => {
  const { surface, writes, setConfig } = nacosSurface()
  setConfig({ content: 'a=1', md5: 'md5-v1', type: 'properties' })

  const preview = await surface.invoke('nacos_config_write', { ...target, action: 'preview', kind: 'delete', expectedMd5: 'md5-v1' })
  assert.equal(preview.ok, undefined, JSON.stringify(preview))

  const published = await surface.invoke('nacos_config_write', { ...target, action: 'delete', expectedMd5: 'md5-v1', previewToken: preview.previewToken })

  assert.equal(published.ok !== false, true, JSON.stringify(published))
  assert.equal(writes().length, 1)
  assert.equal(writes()[0].body.kind, 'delete')
  assert.equal(writes()[0].body.content, '')
})

test('should refuse a publish when the baseline md5 changed after preview', async () => {
  const { surface, writes, setConfig } = nacosSurface()
  setConfig({ content: 'a=1', md5: 'md5-v1', type: 'properties' })
  const edits = [{ oldText: 'a=1', newText: 'a=2' }]

  const preview = await surface.invoke('nacos_config_write', { ...target, action: 'preview', kind: 'update', expectedMd5: 'md5-v1', edits })
  // 预览之后其他客户端改了配置：真实服务必须重读并拒绝旧预览。
  setConfig({ content: 'a=9', md5: 'md5-v9', type: 'properties' })

  const published = await surface.invoke('nacos_config_write', { ...target, action: 'publish', kind: 'update', expectedMd5: 'md5-v1', edits, previewToken: preview.previewToken })

  assert.equal(published.ok, false)
  assert.equal(writes().length, 0)
})

test('should refuse a publish with an invalid preview token', async () => {
  const { surface, writes, setConfig } = nacosSurface()
  setConfig({ content: 'a=1', md5: 'md5-v1', type: 'properties' })

  const published = await surface.invoke('nacos_config_write', { ...target, action: 'publish', kind: 'update', expectedMd5: 'md5-v1', edits: [{ oldText: 'a=1', newText: 'a=2' }], previewToken: 'bad.token' })

  assert.equal(published.ok, false)
  assert.equal(writes().length, 0)
})

test('should not write anything when the user rejects the approval', async () => {
  const { surface, sent, writes, setConfig } = nacosSurface({
    approvals: () => async () => { throw new Error('用户拒绝写入。') },
  })
  setConfig({ content: 'a=1', md5: 'md5-v1', type: 'properties' })
  const edits = [{ oldText: 'a=1', newText: 'a=2' }]

  const preview = await surface.invoke('nacos_config_write', { ...target, action: 'preview', kind: 'update', expectedMd5: 'md5-v1', edits })
  assert.equal(preview.ok, undefined, JSON.stringify(preview))
  const before = sent.length

  const published = await surface.invoke('nacos_config_write', { ...target, action: 'publish', kind: 'update', expectedMd5: 'md5-v1', edits, previewToken: preview.previewToken })

  assert.equal(published.ok, false)
  assert.equal(writes().length, 0)
  assert.equal(sent.length, before, '审批拒绝后不得再下发任何 Nacos 请求')
})

test('should refuse to write on a read-only connection', async () => {
  const { surface, writes, setConfig } = nacosSurface({ readOnly: true })
  setConfig({ content: 'a=1', md5: 'md5-v1', type: 'properties' })
  const edits = [{ oldText: 'a=1', newText: 'a=2' }]

  const preview = await surface.invoke('nacos_config_write', { ...target, action: 'preview', kind: 'update', expectedMd5: 'md5-v1', edits })
  assert.equal(preview.ok, undefined, JSON.stringify(preview))

  const published = await surface.invoke('nacos_config_write', { ...target, action: 'publish', kind: 'update', expectedMd5: 'md5-v1', edits, previewToken: preview.previewToken })

  assert.equal(published.ok, false)
  assert.equal(writes().length, 0)
})

test('should refuse to write outside SIT even with a valid preview', async () => {
  const { surface, writes, setConfig } = nacosSurface({ environment: 'uat' })
  setConfig({ content: 'a=1', md5: 'md5-v1', type: 'properties' })
  const edits = [{ oldText: 'a=1', newText: 'a=2' }]

  // UAT 的预览与写入都由真实服务在环境分级处拒绝：这里直接验证发布请求不会落到底层写入。
  const published = await surface.invoke('nacos_config_write', { ...target, action: 'publish', kind: 'update', expectedMd5: 'md5-v1', edits, previewToken: 'preview.token' })

  assert.equal(published.ok, false)
  assert.equal(writes().length, 0)
})
}
