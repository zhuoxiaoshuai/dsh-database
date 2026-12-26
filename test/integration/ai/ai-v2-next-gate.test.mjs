import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf, OWNER } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools, V2_CAPABILITY, V2_TOOL_NAMES, V2_DEDICATED_TOOLS } from '../../../src/host/ai-tools-v2.ts'
import { nacosWritePlan } from '../../../src/host/data-sources/nacos/ai-plan.ts'
import { aiToolFailure, aiToolResult } from '../../../src/host/ai-tool-contract.ts'
import { Worker } from 'node:worker_threads'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { nacosModule } from '../../../src/host/data-sources/nacos/module.ts'

// ---- ai-v2-nacos-write.test.mjs ----
{
/**
 * Nacos 配置写的动作映射。
 *
 * 服务端只接受 nacos-preview / nacos-write；delete 通过 kind=delete 表达。
 */

function surfaceOf() {
  const control = createControlledService({
    connections: [connectionOf({ id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n' })],
  })
  return { control, surface: createSurface({ service: control.service, extras: [registerV2CandidateTools] }) }
}

const writes = control => control.dispatch.filter(record => record.method === 'sourceNative')

const base = { namespaceId: 'public', group: 'DEFAULT_GROUP', dataId: 'order.yaml', previewToken: 'token-1', expectedMd5: 'md5-1' }

test('should map preview to nacos-preview', () => {
  assert.deepEqual(nacosWritePlan({ ...base, action: 'preview', kind: 'update', edits: [{ oldText: 'a', newText: 'b' }] }).operation, 'nacos-preview')
})

test('should map publish to nacos-write', () => {
  const plan = nacosWritePlan({ ...base, action: 'publish', kind: 'update' })
  assert.equal(plan.operation, 'nacos-write')
  assert.equal(plan.input.kind, 'update')
})

test('should map delete to nacos-write with kind=delete', () => {
  const plan = nacosWritePlan({ ...base, action: 'delete' })
  assert.equal(plan.operation, 'nacos-write')
  assert.equal(plan.input.kind, 'delete')
})

test('should dispatch nacos-write when v2 publishes a previewed config', async () => {
  const { control, surface } = surfaceOf()

  const receipt = await surface.invoke('nacos_config_write', { ...base, action: 'publish', kind: 'update', connectionId: 'nacos-a' })

  assert.notEqual(receipt.ok, false)
  assert.equal(writes(control)[0].action, 'nacos-write')
  assert.equal(writes(control)[0].input.kind, 'update')
})

test('should dispatch nacos-write with kind=delete when v2 deletes a previewed config', async () => {
  const { control, surface } = surfaceOf()

  await surface.invoke('nacos_config_write', { ...base, action: 'delete', connectionId: 'nacos-a' })

  assert.equal(writes(control)[0].action, 'nacos-write')
  assert.equal(writes(control)[0].input.kind, 'delete')
})

test('should reject a publish without a preview token before dispatch', async () => {
  const { control, surface } = surfaceOf()

  const receipt = await surface.invoke('nacos_config_write', { ...base, action: 'publish', kind: 'update', previewToken: undefined, connectionId: 'nacos-a' })

  assert.equal(receipt.ok, false)
  assert.deepEqual(control.dispatch, [])
})

}

// ---- ai-v2-next-executable.test.mjs ----
{
/**
 * next 必须可原样执行。
 *
 * 只断言 JSON 字段不算通过：可重试建议要拿返回值原样再调用一次，
 * 检查第二次实际派发的目标与参数。
 */

function surfaceOf(options = {}) {
  const control = createControlledService({ connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })], ...options })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })
  return { control, surface }
}

test('should keep every validated argument when a read is retryable', async () => {
  const { control, surface } = surfaceOf({
    catalog: () => { throw Object.assign(new Error('排队请求已中断，请重试。'), { code: 'queue_drained' }) },
  })

  const receipt = await surface.invoke('db_describe', { kind: 'table', name: 'orders', schema: 'shop', connectionId: 'sql-a' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'retryable')
  const next = receipt.next[0]
  assert.equal(next.tool, 'db_describe')
  assert.equal(next.args.kind, 'table')
  assert.equal(next.args.name, 'orders')
  assert.equal(next.args.schema, 'shop')
  assert.equal(next.args.connectionId, 'sql-a')

  // 原样二次调用：必须真正到达同一目标与同一参数。
  control.dispatch.length = 0
  await surface.invoke(next.tool, next.args)
  const call = control.dispatch.find(record => record.method === 'executeCatalogTool')
  assert.ok(call, '第二次调用必须实际派发')
  assert.equal(call.connectionId, 'sql-a')
  assert.equal(call.input.kind, 'table')
  assert.equal(call.input.table, 'orders')
  assert.equal(call.input.schema, 'shop')
})

test('should not add limit to tools that do not accept it when a query times out', async () => {
  const { surface } = surfaceOf({
    catalog: () => { throw Object.assign(new Error('查询超时。'), { code: 'timeout' }) },
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', connectionId: 'sql-a' })

  const next = receipt.next[0]
  assert.equal(next.tool, 'db_list')
  assert.equal('limit' in next.args, false, 'db_list 不接受 limit，建议里不能出现')
})

test('should narrow to the original limit instead of widening it when db_read times out', async () => {
  const { surface } = surfaceOf({
    queryOutcome: () => { throw Object.assign(new Error('查询超时。'), { code: 'timeout' }) },
  })

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', connectionId: 'sql-a', limit: 10 })

  const next = receipt.next[0]
  assert.equal(next.tool, 'db_read')
  assert.equal(next.args.limit, 10, '超时不得把 10 行扩大成 200 行')
})

test('should treat a discarded late result as unknown outcome instead of retryable', () => {
  const envelope = JSON.parse(aiToolFailure('database_query', Object.assign(new Error('资源已变化，已丢弃迟到结果。'), {
    code: 'resource_epoch',
    lateResult: true,
  })))

  assert.equal(envelope.category, 'unknown-outcome')
  assert.equal(envelope.retryable, false)
  // 没有 executionId/taskId 就无法定位执行记录，一律不给可执行建议（旧契约给 status 属于假建议）。
  assert.deepEqual(envelope.next, [], '缺少执行标识时不得生成任何可执行建议')
  assert.match(String(envelope.help), /无法定位本次执行记录/)
})

test('should read the second database name from SHOW COLUMNS when suggesting the catalog call', async () => {
  const { surface } = surfaceOf()

  const receipt = await surface.invoke('db_execute', { command: 'SHOW COLUMNS FROM orders FROM other_db', connectionId: 'sql-a' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'USE_CATALOG_TOOL')
  assert.equal(receipt.next[0].args.schema, 'other_db')
  assert.equal(receipt.next[0].args.name, 'orders')
})
}

// ---- ai-v2-next-gate.test.mjs ----
{
/**
 * next 统一门禁。
 *
 * 不针对单个工具写断言，而是遍历 17 个候选工具与全部失败类型：
 * 回执里的每个 next 都必须指向已注册工具、参数结构合法、可原样执行，
 * 且不能换目标、不能放大读取范围，也不能靠「未识别的错误码」蒙混成通过。
 */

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
  ['db_help', { topic: 'no-such-topic' }],
  ['db_memory', { action: 'remember', key: '', text: '' }],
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
 * 补齐失败类型。每一类都必须进入统一信封，且 next 仍然满足同一套门禁。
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
}

// ---- ai-v2-plan-guard.test.mjs ----
{
/**
 * 工作集版本复核贯穿全部异步执行链。
 *
 * 与 `ai-v2-workset-dispatch.test.mjs` 的分工：那份文件锁定「方案如何收窄目标与上限」，
 * 这里只锁定「等待期间方案变化后还派不派」。单独成文是因为每个用例都要精确挂起一条链路
 * （登录 / 目录 / 审批 / 业务排队），与上限矩阵的断言口径完全不同。
 *
 * 挂起一律使用可控 Promise：先等 `entered`，再改方案，最后 `gate.resolve()`，
 * 禁止用 `setTimeout` 猜时机。SQL 的「真正派发前」复核必须穿过真实
 * ConnectionService + TextOperationRunner + Worker，因此那几条用例走真实链路，
 * 用 Worker 打点文件统计驱动实际收到的请求。
 */

function deferred() {
  let resolve
  let reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

/** 业务派发计数：登录是等待动作，不是业务派发。 */
const business = control => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
const times = (control, method) => business(control).filter(record => record.method === method).length

function sqlPlan(overrides = {}) {
  return {
    sessionId: OWNER,
    revision: 3,
    fields: { schema: 'shop', limit: 200 },
    ...overrides,
  }
}

/** 受控服务的注册面：目标解析、登录、方案收窄、统一失败信封都是真实现。 */
function controlledSurface({ plan, connections, catalog, approvals } = {}) {
  const control = createControlledService({ connections, catalog })
  const plans = plan === undefined ? undefined : { [OWNER]: plan }
  const surface = createSurface({
    service: control.service,
    extras: [registerV2CandidateTools],
    v1: false,
    ...(plans === undefined ? {} : { plans }),
    ...(approvals === undefined ? {} : { approvals }),
  })
  return { control, surface, plans }
}

/* ------------------------------------------------------------------ *
 * 真实链路：ConnectionService + TextOperationRunner + 受控 Worker
 * ------------------------------------------------------------------ */

const workerUrl = new URL('../../fixtures/sql-operation-worker.mjs', import.meta.url)

/**
 * 真实链路夹具：临时目录、打点文件、真实执行记录与真实连接。
 * 方案的 target id 必须是真实连接 id，所以方案由 `planFor(connection)` 在连接建立后生成。
 */
async function realChain(t, { planFor, approvals } = {}) {
  const directory = temporaryDirectory(t, 'plan-guard-')
  const marker = join(directory, 'sent.jsonl')
  const store = new ExecutionStore(directory)
  const workers = []
  const service = new ConnectionService(() => true, directory, undefined, undefined, store, undefined, () => {
    const worker = new Worker(workerUrl, { workerData: { marker } })
    workers.push(worker)
    return worker
  })
  t.after(async () => { await service.dispose(); await store.dispose() })
  const connection = await service.open(connectionInput({ dialect: 'mysql' }), false)
  const document = service.getExecutionDocument(connection.id)
  service.controlExecutionDocument(connection.id, 'ai', undefined, connection.generation, document.revision)
  const plan = planFor === undefined ? undefined : planFor(connection)
  const surface = createSurface({
    service,
    executions: store,
    extras: [registerV2CandidateTools],
    approvals,
    ...(plan === undefined ? {} : { plans: { [OWNER]: plan } }),
  })
  return { service, store, marker, connection, surface, plan, workers }
}

/** 真实连接上的方案：只有版本与业务字段默认值，连接由调用参数决定。 */
function realPlan(connection, overrides = {}) {
  return {
    sessionId: OWNER,
    revision: 3,
    fields: { schema: 'app', limit: 200 },
    ...overrides,
  }
}

/** Worker 实际收到的业务请求（连接握手不计入打点）。 */
function sent(file) {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
}
const workerQueries = file => sent(file).filter(record => record.action === 'query' || record.action === 'manual-query')

/* ------------------------------------------------------------------ *
 * 等待期间方案复核
 * ------------------------------------------------------------------ */

test('should read metadata once and skip the main query when the plan changes during the catalog read', async () => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const plan = sqlPlan()
  const { control, surface } = controlledSurface({
    plan,
    connections: [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' })],
    catalog: async () => {
      entered.resolve()
      await gate.promise
      return { columns: [{ name: 'id' }, { name: 'amount' }] }
    },
  })

  // Act
  const pending = surface.invoke('db_read', { kind: 'table', name: 'orders', columns: ['id'] })
  await entered.promise
  plan.revision += 1
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(times(control, 'executeCatalogTool'), 1, '元数据只读一次')
  assert.equal(times(control, 'runSharedQuery'), 0, '主查询不得派发')
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(receipt.expectedRevision, 3)
  assert.equal(receipt.currentRevision, 4)
  assert.equal(receipt.metadataRead, true, '回执必须说明元数据已读')
  assert.match(String(receipt.message), /主查询未执行/)
})

test('should stop the real Nacos commit when the plan changes while the baseline is read', async () => {
  // Arrange：真实 NacosService（读基线 → 校验版本 → 预览令牌 → 提交），只把底层 HTTP 换成受控 dispatch。
  const entered = deferred()
  const gate = deferred()
  const plan = { sessionId: OWNER, revision: 3, targets: [{ id: 'nacos-a', name: '配置', family: 'nacos' }], limits: { readRows: 50 } }
  const control = createControlledService({
    connections: [connectionOf({ id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n' })],
  })
  const executions = new ExecutionStore(undefined, 'async')
  const port = nacosModule.native({ executions })
  const writes = []
  let reads = 0
  const dispatch = async (action, body, _signal, hooks) => {
    hooks?.onDispatched?.()
    if (action === 'nacos-config') {
      reads += 1
      // 只在发布时的那次基线读取上挂起：审批已通过，真正提交还没发生。
      if (reads === 2) { entered.resolve(); await gate.promise }
      throw Object.assign(new Error('配置不存在。'), { category: 'not-found' })
    }
    if (action === 'nacos-write') { writes.push(body); return { ok: true } }
    return { ok: true }
  }
  const service = {
    ...control.service,
    sourceNative: request => port.request({
      ...request,
      connection: control.connections.find(item => item.id === request.connectionId),
      // 与 connection-service.sourceNative 同一组合方式：连接复核之外再叠加方案复核。
      validate: () => { request.validateExtra?.() },
      readDocument: () => ({ text: '', controller: 'ai', revision: 1 }),
      dispatch,
    }),
  }
  const surface = createSurface({ service, executions, extras: [registerV2CandidateTools], v1: false, plans: { [OWNER]: plan } })
  const target = { namespaceId: 'public', group: 'DEFAULT_GROUP', dataId: 'app.yaml', connectionId: 'nacos-a' }
  const preview = await surface.invoke('nacos_config_write', { ...target, action: 'preview', kind: 'create', type: 'properties', content: 'a=1' })
  assert.equal(typeof preview.previewToken, 'string', JSON.stringify(preview))

  // Act
  const pending = surface.invoke('nacos_config_write', { ...target, action: 'publish', kind: 'create', type: 'properties', content: 'a=1', previewToken: preview.previewToken })
  await entered.promise
  plan.revision += 1
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(reads, 2, '基线已经读过一次')
  assert.equal(writes.length, 0, '提交前的复核拦住了真实写入')
  await executions.dispose()
})

test('should report a stale connection instead of reusing the old generation when the link reconnects while waiting', async () => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const plan = sqlPlan()
  const { control, surface } = controlledSurface({
    plan,
    connections: [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' })],
    catalog: async () => {
      entered.resolve()
      await gate.promise
      return { columns: [{ name: 'id' }] }
    },
  })

  // Act
  const pending = surface.invoke('db_read', { kind: 'table', name: 'orders', columns: ['id'] })
  await entered.promise
  control.connections[0].generation = 'gen-b'
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'CONNECTION_STALE', JSON.stringify(receipt))
  assert.equal(times(control, 'runSharedQuery'), 0, '不得用旧代次派发')
})

test('should run the write exactly once when the plan is unchanged during approval', async t => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const chain = await realChain(t, {
    planFor: realPlan,
    approvals: () => async () => { entered.resolve(); await gate.promise },
  })

  // Act
  const pending = chain.surface.invoke('db_execute', {
    kind: 'command',
    command: "UPDATE records SET note='x' WHERE id=1",
    schema: 'app',
    connectionId: chain.connection.id,
    generation: chain.connection.generation,
  })
  await entered.promise
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.equal(workerQueries(chain.marker).length, 1, '审批通过后正常写入一次')
})

test('should keep the original execution semantics when no workset plan is provided', async () => {
  // Arrange
  const { control, surface } = controlledSurface({
    connections: [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' })],
  })

  // Act
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', limit: 10, connectionId: 'sql-a' })

  // Assert
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.equal(times(control, 'runSharedQuery'), 1, '无方案时照原语义派发一次')
  assert.equal(receipt.applied, undefined, '无方案不得追加工作集字段')
})
}

// ---- ai-v2-receipt-boundary.test.mjs ----
{
/**
 * 执行回执的两个边界。
 *
 * 1) 明确的 phase=check 优先于驱动错误码：登录失败带 errno 也不能报 sent=true。
 * 2) 自动登录后的业务异常要保留登录后取得的新 generation，不能被外层旧目标覆盖。
 */

test('should keep sent false when a login failure carries a driver errno', () => {
  const error = Object.assign(new Error('Access denied for user.'), {
    errno: 1045,
    code: 'no-password',
    phase: 'check',
    effect: 'none',
  })

  const receipt = JSON.parse(aiToolFailure('db_execute', error, { kind: 'command', command: 'SELECT 1', connectionId: 'sql-a' }))

  assert.equal(receipt.attempt.sent, false)
  assert.equal(receipt.attempt.layer, 'prepare')
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
})

test('should keep the post-login generation when the statement fails after auto-login', async () => {
  const control = createControlledService({
    connections: [connectionOf({ id: 'sql-a', generation: 'gen-old', live: false })],
    loginOutcome: () => {
      control.connections[0] = { ...control.connections[0], live: true, generation: 'gen-new' }
    },
    queryOutcome: () => { throw Object.assign(new Error("Unknown column 'nope'"), { errno: 1054 }) },
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })

  const receipt = await surface.invoke('db_execute', { command: 'SELECT nope FROM orders', connectionId: 'sql-a' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.generation, 'gen-new', '回执必须使用登录后取得的新代次')
  assert.equal(receipt.next[0].args.generation, 'gen-new', 'next 也必须固定新代次')
})
}

// ---- ai-v2-redis-pagination.test.mjs ----
{
/**
 * Redis 游标与预检分流。
 *
 * Redis 的 SCAN 游标是字符串，集群形态为 `0:123`/`1:0`；
 * 预检不得把它交给 Kafka 的十进制规则，第二页要保留连接、逻辑 DB 与匹配模式。
 */

function surfaceOf(options = {}) {
  const control = createControlledService({
    connections: [connectionOf({ id: 'redis-a', name: '缓存', dialect: 'redis', generation: 'gen-r', database: '2' })],
    ...options,
  })
  return { control, surface: createSurface({ service: control.service, extras: [registerV2CandidateTools] }) }
}

const scans = control => control.dispatch.filter(record => record.method === 'executeRedisReadTool')

for (const cursor of ['100', '1000001', '0:123', '1:0']) {
  test(`should accept the Redis SCAN cursor ${cursor} without a Kafka rule`, async () => {
    const { control, surface } = surfaceOf({ redisResult: { keys: ['k1'], cursor: '0', complete: true } })

    const receipt = await surface.invoke('db_list', { kind: 'key', search: 'order:*', cursor, connectionId: 'redis-a' })

    const call = scans(control)[0]
    assert.ok(call, '合法游标必须实际派发')
    assert.equal(call.input.cursor, cursor, '游标必须保持字符串原值')
    assert.equal(receipt.ok, undefined, '列表回执不是失败信封')
  })
}

test('should keep connection, logical database and match pattern on the next page', async () => {
  const { surface } = surfaceOf({ redisResult: { keys: [], cursor: '17', complete: false } })

  const receipt = await surface.invoke('db_list', { kind: 'key', search: 'order:*', connectionId: 'redis-a' })

  assert.equal(receipt.hasMore, true)
  const next = receipt.next[0]
  assert.equal(next.tool, 'db_list')
  assert.equal(next.args.kind, 'key')
  assert.equal(next.args.cursor, '17')
  assert.equal(next.args.connectionId, 'redis-a')
  assert.equal(next.args.database, '2')
  assert.equal(next.args.search, 'order:*')
})

test('should stop when the Redis cursor returns to zero', async () => {
  const { surface } = surfaceOf({ redisResult: { keys: ['k1'], cursor: '0', complete: true } })

  const receipt = await surface.invoke('db_list', { kind: 'key', connectionId: 'redis-a' })

  assert.equal(receipt.hasMore, false)
  assert.equal('next' in receipt, false, '游标归零后不得继续给续页')
})

test('should keep rejecting illegal Kafka cursors with zero dispatch', async () => {
  const control = createControlledService({
    connections: [connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' })],
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })

  const receipt = await surface.invoke('db_list', { kind: 'topic', cursor: 'abc', connectionId: 'kafka-a' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(control.dispatch, [])
})

test('should reject a non-string Redis cursor before dispatch when listing keys', async () => {
  const { control, surface } = surfaceOf()

  const receipt = await surface.invoke('db_list', { kind: 'key', cursor: 12, connectionId: 'redis-a' })

  assert.equal(receipt.ok, false)
  // 宿主按 schema 先拒绝；工具内的字符串校验只兜底 local 直调。
  assert.equal(receipt.code, 'validation')
  assert.deepEqual(control.dispatch, [])
})

test('should keep Redis read offset zero and cluster cursor untouched', async () => {
  const { control, surface } = surfaceOf({
    redisResult: { key: 'q', keyType: 'list', ttl: -1, more: false, rows: [] },
  })

  const receipt = await surface.invoke('db_read', { kind: 'key', name: 'q', cursor: '0:123', offset: 0, connectionId: 'redis-a' })

  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  const call = scans(control)[0]
  assert.equal(call.input.key, 'q')
  assert.equal(call.input.cursor, '0:123')
  assert.equal(call.input.offset, 0)
})

for (const [label, cursor, expected] of [['missing', undefined, '0'], ['blank', '   ', '0'], ['padded', ' 17 ', '17']]) {
  test(`should keep the Redis read cursor default and whitespace semantics (${label})`, async () => {
    const { control, surface } = surfaceOf({
      redisResult: { key: 'q', keyType: 'string', ttl: -1, more: false, rows: [] },
    })

    const receipt = await surface.invoke('db_read', {
      kind: 'key', name: 'q', ...(cursor === undefined ? {} : { cursor }), connectionId: 'redis-a',
    })

    assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
    assert.equal(scans(control)[0].input.cursor, expected)
  })
}

test('should reject a non-string Redis cursor before dispatch when reading a key', async () => {
  const { control, surface } = surfaceOf({
    redisResult: { key: 'q', keyType: 'string', ttl: -1, more: false, rows: [] },
  })

  const receipt = await surface.invoke('db_read', { kind: 'key', name: 'q', cursor: 12, connectionId: 'redis-a' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'validation')
  assert.deepEqual(control.dispatch, [])
})
}
