import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf, describeSurface } from '../../support/ai-harness.mjs'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { withEnv } from '../../support/with-env.mjs'
import { registerV2CandidateTools, V2_TOOL_NAMES, V2_DEDICATED_TOOLS } from '../../../src/host/ai-tools-v2.ts'

// ---- ai-v2-candidate-assembly.test.mjs ----
{
/**
 * v2 候选独立装配。
 *
 * v1 与 v2 不能混装：候选注册面必须精确等于 11 个公共 + 6 个专属，
 * 不能出现旧公共工具或 `kafka_produce_batch`；17 个工具各至少一次有效调用。
 */

function surfaceOf() {
  const control = createControlledService({
    connections: [
      connectionOf({ id: 'sql-a', generation: 'gen-s' }),
      connectionOf({ id: 'redis-a', name: '缓存', dialect: 'redis', generation: 'gen-r', database: '2' }),
      connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' }),
      connectionOf({ id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n' }),
    ],
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
  return { control, surface }
}

const calls = control => control.dispatch.filter(record => record.method !== 'ensureAiConnection')

test('should register exactly seventeen candidate tools without any v1 leftovers', () => {
  const { surface } = surfaceOf()
  const described = describeSurface(surface)
  const names = described.tools.map(tool => tool.name).sort()

  assert.deepEqual(names, [...V2_TOOL_NAMES, ...V2_DEDICATED_TOOLS].sort())
  assert.equal(described.tools.length, 17)
  assert.equal(names.includes('kafka_produce_batch'), false)
  assert.equal(names.some(name => name.startsWith('database_')), false)
  assert.equal(described.duplicateNames, 0)
})

test('should route every candidate tool locally so the layer cannot auto-pick a target', () => {
  const { surface } = surfaceOf()

  for (const name of [...V2_TOOL_NAMES, ...V2_DEDICATED_TOOLS]) {
    assert.deepEqual(surface.routes.get(name), { kind: 'local' }, `${name} 必须是 local 路由`)
  }
})

test('should execute every candidate tool at least once', async t => {
  const directory = temporaryDirectory(t, 'ai-v2-candidate-')
  withEnv(t, { DSH_HOME: directory })
  const { control, surface } = surfaceOf()
  // 先落一条真实执行记录，供 db_history 回看。
  const record = surface.executions.create({ conversationId: 'conversation-a', operation: 'db_read', initiator: 'ai', type: 'tool', title: '冒烟', historyVisible: true })
  surface.executions.complete(record.executionId, 'succeeded', 'ok')
  const callsToMake = [
    ['db_status', {}],
    ['db_list', { kind: 'table', connectionId: 'sql-a' }],
    ['db_describe', { kind: 'table', name: 'orders', connectionId: 'sql-a' }],
    ['db_read', { kind: 'table', name: 'orders', connectionId: 'sql-a' }],
    ['db_execute', { command: 'SELECT 1', connectionId: 'sql-a' }],
    ['db_editor', { scope: 'current', connectionId: 'sql-a' }],
    ['db_history', { executionId: record.executionId }],
    ['db_templates', { action: 'libraries' }],
    ['db_import', { connections: [{ name: 'x', dialect: 'mysql', host: 'db.example', port: 3306, username: 'u' }] }],
    ['db_help', {}],
    ['db_memory', { action: 'list' }],
    ['kafka_scan', { topic: 't', partitions: [0], offsets: { 0: '0' }, connectionId: 'kafka-a' }],
    ['kafka_produce', { topic: 't', value: 'v', connectionId: 'kafka-a' }],
    ['kafka_tombstone', { topic: 't', key: 'k', connectionId: 'kafka-a' }],
    ['kafka_create_topic', { topic: 'dsh-test-x', partitions: 1, replicationFactor: 1, cleanupPolicy: 'delete', connectionId: 'kafka-a' }],
    ['kafka_set_group_offsets', { groupId: 'g', topic: 't', expected: { 0: null }, offsets: { 0: '1' }, connectionId: 'kafka-a' }],
    ['nacos_config_write', { action: 'preview', kind: 'update', namespaceId: 'public', group: 'G', dataId: 'd', edits: [{ oldText: 'a', newText: 'b' }], expectedMd5: 'm', connectionId: 'nacos-a' }],
  ]

  for (const [name, args] of callsToMake) {
    const receipt = await surface.invoke(name, args)
    assert.notEqual(receipt.ok, false, `${name} 应能有效调用：${JSON.stringify(receipt)}`)
  }
  assert.ok(calls(control).length > 0)
})

test('should merge single and batch produce behind one tool with strict either-or', async () => {
  const { control, surface } = surfaceOf()

  const single = await surface.invoke('kafka_produce', { topic: 't', value: 'v', connectionId: 'kafka-a' })
  assert.notEqual(single.ok, false)
  const afterSingle = calls(control).filter(record => record.method === 'executeText').length
  assert.equal(afterSingle, 1)
  assert.match(calls(control).find(record => record.method === 'executeText').text, /PRODUCE/i)

  const batch = await surface.invoke('kafka_produce', { topic: 't', messages: [{ value: 'a' }, { value: 'b' }], connectionId: 'kafka-a' })
  assert.notEqual(batch.ok, false)
  assert.equal(calls(control).filter(record => record.method === 'executeText').length, 2)

  for (const invalid of [
    { topic: 't', connectionId: 'kafka-a' },
    { topic: 't', value: 'v', messages: [{ value: 'a' }], connectionId: 'kafka-a' },
    { topic: 't', messages: Array.from({ length: 11 }, () => ({ value: 'a' })), connectionId: 'kafka-a' },
  ]) {
    const before = calls(control).length
    const receipt = await surface.invoke('kafka_produce', invalid)
    assert.equal(receipt.ok, false)
    assert.equal(calls(control).length, before, '非法参数不得派发')
  }
})

test('should require an explicit target for exclusive writes and stay zero-dispatch', async () => {
  const { control, surface } = surfaceOf()

  const receipt = await surface.invoke('kafka_produce', { topic: 't', value: 'v' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'TARGET_REQUIRED')
  assert.deepEqual(control.dispatch, [], '缺目标时不得登录或派发')
  assert.equal(receipt.candidates.length >= 1, true)
})
}

// ---- ai-v2-condition-args.test.mjs ----
{
/**
 * 条件参数组合与名称映射的登录前校验。
 *
 * 所有拒绝都必须发生在派发之前：登录 0 次、业务派发 0 次。
 */

function surfaceOf(dialect, { live = false } = {}) {
  const control = createControlledService({
    connections: [connectionOf({ id: 'source-a', name: '来源', dialect, generation: 'gen-a', live })],
  })
  return { control, surface: createSurface({ service: control.service, extras: [registerV2CandidateTools] }) }
}

const business = control => control.dispatch.filter(record => record.method !== 'ensureAiConnection')

test('should reject a timestamp that only time_offsets accepts when detail is summary', async () => {
  const { control, surface } = surfaceOf('kafka')

  const receipt = await surface.invoke('db_describe', { kind: 'topic', name: 'order-events', detail: 'summary', timestamp: 1000 })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(receipt.rejected, ['timestamp'])
  assert.deepEqual(control.dispatch, [])
})

test('should reject a topic that only lag accepts when group detail is summary', async () => {
  const { control, surface } = surfaceOf('kafka')

  const receipt = await surface.invoke('db_describe', { kind: 'group', name: 'billing', detail: 'summary', topic: 'order-events' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(receipt.rejected, ['topic'])
  assert.deepEqual(control.dispatch, [])
})

test('should require timestamp before login when detail is time_offsets', async () => {
  const { control, surface } = surfaceOf('kafka')

  const receipt = await surface.invoke('db_describe', { kind: 'topic', name: 'order-events', detail: 'time_offsets' })

  assert.equal(receipt.code, 'MISSING_ARGUMENT')
  assert.deepEqual(receipt.missing, ['timestamp'])
  assert.deepEqual(control.dispatch, [])
})

test('should require topic before login when group detail is lag', async () => {
  const { control, surface } = surfaceOf('kafka')

  const receipt = await surface.invoke('db_describe', { kind: 'group', name: 'billing', detail: 'lag' })

  assert.equal(receipt.code, 'MISSING_ARGUMENT')
  assert.deepEqual(receipt.missing, ['topic'])
  assert.deepEqual(control.dispatch, [])
})

test('should reject an overlong config name before login when it maps to dataId', async () => {
  const { control, surface } = surfaceOf('nacos')

  const receipt = await surface.invoke('db_describe', { kind: 'config', name: 'a'.repeat(257), namespaceId: 'public', group: 'DEFAULT_GROUP' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.equal(receipt.maxLength, 256)
  assert.deepEqual(control.dispatch, [])
})

test('should reject an illegal service name before login when it maps to serviceName', async () => {
  const { control, surface } = surfaceOf('nacos')

  const receipt = await surface.invoke('db_describe', { kind: 'service', name: 'order service', namespaceId: 'public', group: 'DEFAULT_GROUP' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(receipt.rejected, ['name'])
  assert.deepEqual(control.dispatch, [])
})

test('should apply the same config name rule when listing by dataId', async () => {
  const { control, surface } = surfaceOf('nacos')

  const receipt = await surface.invoke('db_list', { kind: 'config', namespaceId: 'public', group: 'DEFAULT_GROUP', dataId: 'a'.repeat(257) })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(control.dispatch, [])
})

test('should keep accepting a legal config name before dispatch', async () => {
  const { control, surface } = surfaceOf('nacos', { live: true })

  const receipt = await surface.invoke('db_describe', { kind: 'config', name: 'order-service.yaml', namespaceId: 'public', group: 'DEFAULT_GROUP' })

  assert.notEqual(receipt.ok, false)
  assert.equal(business(control).length, 1)
})
}

// ---- ai-v2-dedicated-login.test.mjs ----
{
/**
 * 六个专属入口的按需登录与目标约束。
 *
 * 矩阵：在线 0/1、离线自动登录 1/1、缺目标 0/0、登录失败 1/0、登录后不存在 1/0、旧 generation 0/0。
 */

/** 每个专属入口的一次合法调用；写入入口会带 connectionId。 */
const ENTRIES = [
  ['kafka_scan', { topic: 't', partitions: [0], offsets: { 0: '0' }, connectionId: 'kafka-a' }, false, 'executeText'],
  ['kafka_produce', { topic: 't', value: 'v', connectionId: 'kafka-a' }, true, 'executeText'],
  ['kafka_tombstone', { topic: 't', key: 'k', connectionId: 'kafka-a' }, true, 'executeText'],
  ['kafka_create_topic', { topic: 'dsh-test-x', partitions: 1, replicationFactor: 1, cleanupPolicy: 'delete', connectionId: 'kafka-a' }, true, 'executeText'],
  ['kafka_set_group_offsets', { groupId: 'g', topic: 't', expected: { 0: null }, offsets: { 0: '1' }, connectionId: 'kafka-a' }, true, 'executeText'],
  ['nacos_config_write', { action: 'preview', kind: 'create', namespaceId: 'public', group: 'G', dataId: 'd', content: 'x', connectionId: 'nacos-a' }, true, 'sourceNative'],
]

function setup({ live = true } = {}) {
  const control = createControlledService({
    connections: [
      connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k', live }),
      connectionOf({ id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n', live }),
    ],
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
  const calls = method => control.dispatch.filter(record => record.method === method).length
  return { control, surface, calls }
}

test('should not log in again when every exclusive entry has an online target', async () => {
  for (const [name, args, , method] of ENTRIES) {
    const { control, surface, calls } = setup()
    const receipt = await surface.invoke(name, args)

    assert.notEqual(receipt.ok, false, `${name} 应能执行：${JSON.stringify(receipt)}`)
    assert.equal(control.state.logins, 0, `${name} 在线目标不应重复登录`)
    assert.equal(calls(method), 1, `${name} 应派发一次`)
  }
})

test('should log in once and dispatch when an offline exclusive target can auto-login', async () => {
  for (const [name, args, , method] of ENTRIES) {
    const { control, surface, calls } = setup({ live: false })
    control.state.loginOutcome = () => {
      control.connections[0] = { ...control.connections[0], live: true, generation: 'gen-new' }
      control.connections[1] = { ...control.connections[1], live: true, generation: 'gen-new' }
    }
    const receipt = await surface.invoke(name, args)

    assert.notEqual(receipt.ok, false, `${name} 登录后应能执行：${JSON.stringify(receipt)}`)
    assert.equal(control.state.logins, 1, `${name} 应登录一次`)
    assert.equal(calls(method), 1, `${name} 登录后应派发一次`)
  }
})

test('should stay zero-dispatch when an exclusive write has no explicit target', async () => {
  for (const [name, args, write] of ENTRIES) {
    if (!write) continue
    const { control, surface } = setup()
    const { connectionId: _ignored, ...withoutTarget } = args

    const receipt = await surface.invoke(name, withoutTarget)

    assert.equal(receipt.ok, false, `${name} 缺目标应拒绝`)
    assert.equal(receipt.code, 'TARGET_REQUIRED')
    assert.deepEqual(control.dispatch, [], `${name} 缺目标不得登录或派发`)
  }
})

test('should keep login failure zero-dispatch for every exclusive entry', async () => {
  for (const [name, args, , method] of ENTRIES) {
    const { control, surface, calls } = setup({ live: false })
    control.state.loginOutcome = () => { throw Object.assign(new Error('未保存密码。'), { code: 'no-password' }) }

    const receipt = await surface.invoke(name, args)

    assert.equal(receipt.ok, false, `${name} 登录失败应回执失败`)
    assert.equal(control.state.logins, 1)
    assert.equal(calls(method), 0, `${name} 登录失败不得派发`)
  }
})

test('should keep zero-dispatch when the connection disappears after login', async () => {
  for (const [name, args, , method] of ENTRIES) {
    const { control, surface, calls } = setup({ live: false })
    control.state.loginOutcome = () => undefined

    const receipt = await surface.invoke(name, args)

    assert.equal(receipt.ok, false, `${name} 登录后离线应回执失败`)
    assert.equal(receipt.attempt?.sent ?? false, false, `${name} 未派发时不得报 sent=true`)
    assert.equal(calls(method), 0)
  }
})

test('should reject a stale generation before login for every exclusive entry', async () => {
  for (const [name, args] of ENTRIES) {
    const { control, surface } = setup()
    const receipt = await surface.invoke(name, { ...args, generation: 'old-gen' })

    assert.equal(receipt.ok, false, `${name} 旧代次应拒绝`)
    assert.deepEqual(control.dispatch, [], `${name} 旧代次不得登录或派发`)
  }
})

test('should reject batch produce top-level key, headers or partition', async () => {
  const { control, surface } = setup()

  for (const extra of [{ key: 'k' }, { headers: { h: '1' } }, { partition: 0 }]) {
    const receipt = await surface.invoke('kafka_produce', { topic: 't', messages: [{ value: 'a' }], connectionId: 'kafka-a', ...extra })
    assert.equal(receipt.ok, false, `messages 批量不接受 ${Object.keys(extra)[0]}`)
    assert.deepEqual(control.dispatch, [])
  }
})

test('should register the same six exclusive names as the capability list', () => {
  const { surface } = setup()

  for (const name of V2_DEDICATED_TOOLS) assert.ok(surface.tools.has(name), `缺少专属入口 ${name}`)
})
}

// ---- ai-v2-dedicated-precheck.test.mjs ----
{
/**
 * 专属工具的登录前校验与异常归属（矩阵）。
 *
 * 每次断言四项计数：登录次数、文档更新次数、业务派发次数（Kafka=executeText，Nacos=sourceNative）。
 * Nacos 的基线读取与最终写入按 action 分开统计，不混为同一种业务次数。
 */

const KAFKA_CONNECTION = { id: 'kafka-a', name: '订单消息', dialect: 'kafka', generation: 'gen-k' }
const NACOS_CONNECTION = { id: 'nacos-a', name: '订单配置', dialect: 'nacos', generation: 'gen-n' }

const PRODUCE = { topic: 'orders', value: 'v', connectionId: 'kafka-a' }
const CREATE_TOPIC = { topic: 'dsh-test-orders', partitions: 2, replicationFactor: 1, cleanupPolicy: 'delete', connectionId: 'kafka-a' }
const SET_OFFSETS = { groupId: 'g1', topic: 'orders', expected: { 0: null }, offsets: { 0: '10' }, connectionId: 'kafka-a' }
const NACOS_BASE = { namespaceId: 'dev', group: 'ORDER_GROUP', dataId: 'order.yaml', connectionId: 'nacos-a' }
const NACOS_PUBLISH = { ...NACOS_BASE, action: 'publish', kind: 'update', previewToken: 'token-1' }
const NACOS_DELETE = { ...NACOS_BASE, action: 'delete', previewToken: 'token-1', expectedMd5: 'md5-1' }
const NACOS_PREVIEW = { ...NACOS_BASE, action: 'preview', kind: 'update', edits: [{ oldText: 'a', newText: 'b' }] }

function setup({ live = true, overrides = {}, loginOutcome } = {}) {
  const control = createControlledService({
    connections: [
      connectionOf({ ...KAFKA_CONNECTION, live, ...overrides }),
      connectionOf({ ...NACOS_CONNECTION, live, ...overrides }),
    ],
    ...(loginOutcome === undefined ? {} : { loginOutcome }),
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
  /** 四项计数：登录、文档更新、Kafka 业务派发、Nacos 业务派发（按 action 分开）。 */
  const counts = () => {
    const records = control.dispatch
    const native = records.filter(record => record.method === 'sourceNative')
    return {
      logins: records.filter(record => record.method === 'ensureAiConnection').length,
      documents: records.filter(record => record.method === 'updateExecutionDocument').length,
      kafkaDispatches: records.filter(record => record.method === 'executeText').length,
      nacosWrites: native.filter(record => record.action === 'nacos-write').length,
      nacosBaselineReads: native.filter(record => record.action === 'nacos-config').length,
      nacosPreviews: native.filter(record => record.action === 'nacos-preview').length,
    }
  }
  return { control, surface, counts }
}

/** 登录前的参数/限制拒绝：三项计数必须全零，回执必须钉住已解析目标。 */
function assertRejectedBeforeLogin(receipt, counts, expectedCode) {
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, expectedCode, JSON.stringify(receipt))
  assert.equal(receipt.phase, 'check', '登录前拒绝必须标注 phase=check')
  assert.equal(receipt.effect, 'none', '登录前拒绝没有产生任何写入')
  assert.ok(receipt.target?.connectionId, `回执必须保留已解析目标：${JSON.stringify(receipt)}`)
  const actual = counts()
  assert.equal(actual.logins, 0, '参数/限制非法时不得先登录')
  assert.equal(actual.documents, 0)
  assert.equal(actual.kafkaDispatches, 0)
  assert.equal(actual.nacosWrites + actual.nacosPreviews, 0)
}

test('should reject an illegal partition count before login', async () => {
  const { surface, counts } = setup()

  const receipt = await surface.invoke('kafka_create_topic', { ...CREATE_TOPIC, partitions: 0 })

  assertRejectedBeforeLogin(receipt, counts, 'INVALID_ARGUMENTS')
  assert.match(String(receipt.error), /分区数/)
  assert.equal(receipt.target.connectionId, 'kafka-a')
})

test('should reject an illegal batch message before login', async () => {
  const tooMany = setup()
  const many = await tooMany.surface.invoke('kafka_produce', { topic: 'orders', messages: Array.from({ length: 11 }, () => ({ value: 'x' })), connectionId: 'kafka-a' })
  assert.equal(many.ok, false, '超过 10 条的批量必须拒绝')
  assert.deepEqual(tooMany.counts().logins, 0)

  const badPayload = setup()
  const bad = await badPayload.surface.invoke('kafka_produce', { topic: 'orders', messages: [{ value: null }], connectionId: 'kafka-a' })
  assertRejectedBeforeLogin(bad, badPayload.counts, 'INVALID_ARGUMENTS')
  assert.match(String(bad.error), /Value/)
})

test('should reject illegal group offsets before login', async () => {
  const { surface, counts } = setup()

  const receipt = await surface.invoke('kafka_set_group_offsets', { ...SET_OFFSETS, offsets: { 0: 'not-a-number' } })

  assertRejectedBeforeLogin(receipt, counts, 'INVALID_ARGUMENTS')
  assert.match(String(receipt.error), /Offset/)
})

test('should reject a Kafka write on a read-only connection before login', async () => {
  const { surface, counts } = setup({ overrides: { readOnly: true } })

  const receipt = await surface.invoke('kafka_produce', PRODUCE)

  assertRejectedBeforeLogin(receipt, counts, 'TARGET_READONLY')
  assert.equal(receipt.category, 'permission-denied')
  assert.equal(receipt.retryable, false)
})

test('should reject a Kafka write outside SIT before login', async () => {
  const { surface, counts } = setup({ overrides: { environment: 'uat' } })

  const receipt = await surface.invoke('kafka_set_group_offsets', SET_OFFSETS)

  assertRejectedBeforeLogin(receipt, counts, 'ENVIRONMENT_READ_ONLY')
  assert.equal(receipt.target.environment, 'uat')
})

test('should keep the resolved target when a Kafka login fails', async () => {
  const { surface, counts } = setup({
    live: false,
    loginOutcome: () => { throw Object.assign(new Error('未保存密码，请先在数据库工作台输入密码登录。'), { code: 'no-password' }) },
  })

  const receipt = await surface.invoke('kafka_produce', PRODUCE)

  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'no-password', '真实错误分类必须保留')
  assert.match(String(receipt.error), /未保存密码/)
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.deepEqual(receipt.target, {
    connectionId: 'kafka-a', generation: 'gen-k', name: '订单消息', dialect: 'kafka', environment: 'sit', readOnly: false,
  })
  const actual = counts()
  assert.equal(actual.logins, 1, '离线目标必须先尝试登录')
  assert.equal(actual.documents, 0)
  assert.equal(actual.kafkaDispatches, 0)
})

test('should reject Nacos writes without the required locating fields before login', async () => {
  const emptyGroup = setup()
  const blank = await emptyGroup.surface.invoke('nacos_config_write', { ...NACOS_PUBLISH, group: '' })
  assertRejectedBeforeLogin(blank, emptyGroup.counts, 'INVALID_ARGUMENTS')
  assert.match(String(blank.error), /group/)

  // 缺字段由宿主参数校验先拒：同样不得登录，也不得派发。
  const missing = setup()
  const absent = await missing.surface.invoke('nacos_config_write', { namespaceId: 'dev', group: 'ORDER_GROUP', action: 'publish', kind: 'update', previewToken: 'token-1', connectionId: 'nacos-a' })
  assert.equal(absent.ok, false)
  assert.equal(missing.counts().logins, 0)
  assert.equal(missing.counts().nacosWrites, 0)
})

test('should reject an illegal Nacos config name before login', async () => {
  const control = setup()
  const withControl = await control.surface.invoke('nacos_config_write', { ...NACOS_PUBLISH, dataId: 'bad\u0001name' })
  assertRejectedBeforeLogin(withControl, control.counts, 'INVALID_ARGUMENTS')
  assert.match(String(withControl.error), /控制字符/)

  const tooLong = setup()
  const long = await tooLong.surface.invoke('nacos_config_write', { ...NACOS_PUBLISH, dataId: 'd'.repeat(257) })
  assertRejectedBeforeLogin(long, tooLong.counts, 'INVALID_ARGUMENTS')
  assert.match(String(long.error), /256/)
})

test('should reject a Nacos delete without the required version parameters before login', async () => {
  const { surface, counts } = setup()

  const receipt = await surface.invoke('nacos_config_write', { ...NACOS_BASE, action: 'delete', previewToken: 'token-1' })

  assert.equal(receipt.ok, false)
  assert.match(String(receipt.error), /expectedMd5/)
  const actual = counts()
  assert.equal(actual.logins, 0)
  assert.equal(actual.documents, 0)
  assert.equal(actual.nacosWrites, 0)
})

test('should reject a Nacos write outside SIT before login', async () => {
  const { surface, counts } = setup({ overrides: { environment: 'pvt' } })

  const receipt = await surface.invoke('nacos_config_write', NACOS_PUBLISH)

  assertRejectedBeforeLogin(receipt, counts, 'ENVIRONMENT_READ_ONLY')
  assert.equal(receipt.target.environment, 'pvt')
})

test('should keep the resolved target when a Nacos login fails', async () => {
  const { surface, counts } = setup({
    live: false,
    loginOutcome: () => { throw Object.assign(new Error('未保存密码，请先在数据库工作台输入密码登录。'), { code: 'no-password' }) },
  })

  const receipt = await surface.invoke('nacos_config_write', NACOS_PUBLISH)

  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'no-password')
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(receipt.target.connectionId, 'nacos-a')
  assert.equal(receipt.target.dialect, 'nacos')
  const actual = counts()
  assert.equal(actual.logins, 1)
  assert.equal(actual.documents, 0)
  assert.equal(actual.nacosWrites, 0)
})

test('should dispatch exactly one logical operation for an online exclusive call', async () => {
  const { surface, counts } = setup()

  const receipt = await surface.invoke('kafka_produce', PRODUCE)

  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  const actual = counts()
  assert.equal(actual.logins, 0, '在线目标不重复登录')
  assert.equal(actual.kafkaDispatches, 1)
  // 成功回执同样保留实际目标。
  assert.equal(receipt.target.connectionId, 'kafka-a')
})

test('should log in once and dispatch once for an offline exclusive call', async () => {
  const { control, surface, counts } = setup({ live: false })
  control.state.loginOutcome = () => {
    control.connections[0] = { ...control.connections[0], live: true, generation: 'gen-new' }
    control.connections[1] = { ...control.connections[1], live: true, generation: 'gen-new' }
  }

  const receipt = await surface.invoke('kafka_produce', PRODUCE)

  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  const actual = counts()
  assert.equal(actual.logins, 1)
  assert.equal(actual.kafkaDispatches, 1)
  assert.equal(receipt.target.generation, 'gen-new', '回执必须使用登录后的真实代次')
})

test('should attribute a post-login business failure to the actual generation', async () => {
  const { control, surface, counts } = setup({ live: false })
  control.state.loginOutcome = () => {
    control.connections[0] = { ...control.connections[0], live: true, generation: 'gen-new' }
  }
  control.state.textOutcome = () => { throw new Error('发布失败。') }

  const receipt = await surface.invoke('kafka_produce', PRODUCE)

  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'kafka-a')
  assert.equal(receipt.target.generation, 'gen-new', '业务失败不得回落到登录前的旧代次')
  assert.equal(counts().kafkaDispatches, 1)
})

test('should count a Nacos preview separately from a real write', async () => {
  const preview = setup()
  const previewReceipt = await preview.surface.invoke('nacos_config_write', NACOS_PREVIEW)
  assert.notEqual(previewReceipt.ok, false, JSON.stringify(previewReceipt))
  const previewCounts = preview.counts()
  assert.equal(previewCounts.nacosPreviews, 1, 'preview 只生成差异')
  assert.equal(previewCounts.nacosWrites, 0, 'preview 不得产生写入派发')

  const publish = setup()
  await publish.surface.invoke('nacos_config_write', NACOS_PUBLISH)
  const publishCounts = publish.counts()
  assert.equal(publishCounts.nacosWrites, 1, 'publish 是唯一一次最终写入')
  assert.equal(publishCounts.nacosPreviews, 0)
})
}
