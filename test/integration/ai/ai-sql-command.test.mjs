import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { connectionOf, createControlledService, createSurface } from '../../support/ai-harness.mjs'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { readEditorCurrent, readEditorTabs, runSqlCommand } from '../../../src/host/ai-tool-shared.ts'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'
import { writeDenied } from '../../../src/host/write-approval.ts'
import { createConnectionMetadata } from '../../../src/host/ai-connection-metadata.ts'

// ---- ai-sql-command.test.mjs ----
{
/**
 * 行为保持重构：执行写路径与编辑器读取已抽成可独立调用的处理函数。
 *
 * 这一层是后续 v2 的 db_execute / db_editor 的复用入口，所以必须证明：
 * 1. 不经过任何工具包装层也能直接调用，行为与 v1 工具一致；
 * 2. 一次调用只解析目标一次、只派发一次，登录仍由路由层负责（这里零登录）；
 * 3. 编辑器读取零数据库请求，空文档明确返回 empty。
 */

function deps(overrides = {}) {
  const executions = new ExecutionStore(mkdtempSync(join(tmpdir(), 'ai-sql-command-')), 'sync')
  const control = createControlledService({ connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })], ...overrides })
  return {
    control,
    deps: {
      context: {},
      service: control.service,
      executions,
      validOwner: id => id === 'owner',
      redactionRules: () => [],
    },
  }
}

const execution = (extra = {}) => ({
  agent: { session: { id: extra.owner ?? 'owner' } },
  callId: extra.callId ?? 'call-1',
  rootCallId: extra.rootCallId ?? 'root-1',
  signal: extra.signal ?? new AbortController().signal,
})

const businessDispatch = records => records.filter(record => record.method !== 'ensureAiConnection')

test('R1 runSqlCommand 可独立调用：一次解析、一次派发、零登录', async () => {
  const { control, deps: d } = deps()
  const receipt = JSON.parse(await runSqlCommand(d, execution(), { sql: 'SELECT id FROM records' }))
  assert.equal(receipt.status, 'succeeded')
  assert.equal(receipt.executed, true)
  assert.equal(receipt.connectionId, 'sql-a')
  assert.equal(receipt.resolvedSchema, 'app')
  assert.equal(receipt.schemaSource, 'connection-default')
  assert.equal(receipt.initiator, 'ai')
  assert.deepEqual(businessDispatch(control.dispatch).map(record => record.method), ['runSharedQuery'], '只应派发一次执行')
  assert.equal(control.dispatch.some(record => record.method === 'ensureAiConnection'), false, '登录仍由路由层负责，处理函数自己不登录')
})

test('R1 runSqlCommand 保留目录纠正与显式 schema 语义', async () => {
  const { control, deps: d } = deps()
  const listed = JSON.parse(await runSqlCommand(d, execution(), { sql: 'SHOW TABLES' }))
  assert.equal(listed.code, 'USE_CATALOG_TOOL')
  assert.equal(listed.next[0].args.connectionId, 'sql-a')
  assert.deepEqual(businessDispatch(control.dispatch), [])

  const explicit = JSON.parse(await runSqlCommand(d, execution(), { sql: 'SELECT 1', schema: 'other' }))
  assert.equal(explicit.schemaSource, 'explicit')
  assert.equal(explicit.resolvedSchema, 'other')
})

test('R1 readEditorTabs 直接调用零派发', async () => {
  const { control, deps: d } = deps()
  const receipt = JSON.parse(await readEditorTabs(d, execution()))
  assert.ok(Array.isArray(receipt.items))
  assert.ok(receipt.executionId)
  assert.deepEqual(control.dispatch, [], '读页签不得登录或派发查询')
})

test('R1 readEditorCurrent 直接调用：有语句返回文本，空文档返回 empty', async () => {
  const { control, deps: d } = deps()
  const empty = JSON.parse(await readEditorCurrent(d, {}))
  assert.equal(empty.empty, true)
  assert.equal(empty.connectionId, 'sql-a')
  assert.equal(empty.sql, undefined)
  assert.deepEqual(control.dispatch, [])

  control.state.sharedQueries.set('sql-a', { sql: 'SELECT 1', schema: 'app', revision: 3, controller: 'user' })
  const text = JSON.parse(await readEditorCurrent(d, {}))
  assert.equal(text.sql, 'SELECT 1')
  assert.equal(text.controller, 'user')
  assert.equal(text.revision, 3)
  assert.deepEqual(control.dispatch, [], '读当前语句不得派发查询')
})

test('R1 多候选连接时处理函数自己不做默认选择', async () => {
  const executions = new ExecutionStore(mkdtempSync(join(tmpdir(), 'ai-sql-command-multi-')), 'sync')
  const control = createControlledService({
    connections: [connectionOf({ id: 'sql-a' }), connectionOf({ id: 'sql-b', generation: 'gen-b' })],
  })
  const d = { context: {}, service: control.service, executions, validOwner: id => id === 'owner', redactionRules: () => [] }
  const receipt = JSON.parse(await runSqlCommand(d, execution(), { sql: 'SELECT 1' }))
  assert.equal(receipt.ok, false)
  assert.equal(receipt.connections.length, 2)
  assert.deepEqual(control.dispatch, [], '歧义时不得派发，也不得默选')
})
}

// ---- ai-v2-approval-race.test.mjs ----
{
/**
 * 审批等待期间的状态变化。
 *
 * 审批是可等待的 Promise：等待中接管、改文本、切 DB、重连、取消或审批故障，
 * 都必须零文档更新、零命令派发，并给出与真实阶段一致的 attempt。
 */

function controlled() {
  let resolve
  let reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

function surfaceOf(options = {}) {
  const control = createControlledService({
    connections: [connectionOf({ id: 'redis-a', generation: 'gen-r', dialect: 'redis' })],
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], approvals: options.approvals })
  const business = () => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
  return { control, surface, business }
}

/** 启动一次 SET，进入审批后执行 mutate，再放行审批并返回回执。 */
async function duringApproval(options = {}) {
  const entered = controlled()
  const gate = controlled()
  const controller = new AbortController()
  const { control, surface, business } = surfaceOf({
    approvals: () => async () => {
      entered.resolve()
      await gate.promise
      if (options.rejectWith) throw options.rejectWith
    },
  })
  const document = { text: '', controller: 'ai', revision: 1, context: { database: 0 }, sourceId: 'redis' }
  control.state.documents.set('redis-a', document)
  const pending = surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: 'redis-a' }, { signal: controller.signal })
  await entered.promise
  await options.mutate?.({ control, document, controller })
  if (options.gateError) gate.reject(options.gateError)
  else gate.resolve()
  const receipt = await pending
  const updates = business().filter(record => record.method === 'updateExecutionDocument').length
  const dispatched = business().filter(record => record.method === 'executeText').length
  return { receipt, updates, dispatched, control, business }
}

test('正常批准：一次文档更新、一次执行', async () => {
  const { receipt, updates, dispatched } = await duringApproval()
  assert.equal(receipt.ok, true)
  assert.equal(updates, 1)
  assert.equal(dispatched, 1)
})

test('等待期间用户接管：零更新零派发', async () => {
  const { receipt, updates, dispatched } = await duringApproval({
    mutate: ({ document }) => { document.controller = 'user' },
  })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'DOCUMENT_TAKEOVER')
  assert.equal(receipt.attempt?.sent, false)
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('等待期间修改文本：revision 变化即停止', async () => {
  const { receipt, updates, dispatched } = await duringApproval({
    mutate: ({ document }) => { document.text = 'SELECT 1'; document.revision = 2 },
  })
  assert.equal(receipt.code, 'DOCUMENT_CHANGED')
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('接管后又交回 AI：revision 已变仍停止', async () => {
  const { receipt, updates, dispatched } = await duringApproval({
    mutate: ({ document }) => { document.controller = 'user'; document.revision = 2; document.controller = 'ai' },
  })
  assert.equal(receipt.code, 'DOCUMENT_CHANGED')
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('等待期间切换逻辑 DB：按范围变化拒绝', async () => {
  const { receipt, updates, dispatched } = await duringApproval({
    // 单独变更 DB 范围，避免 revision 校验先命中；真实实现中切库也会推进 revision。
    mutate: ({ document }) => { document.context = { database: 1 } },
  })
  assert.equal(receipt.code, 'DOCUMENT_CHANGED')
  assert.equal(receipt.currentDatabase, 1)
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('等待期间连接换代：CONNECTION_STALE 且零派发', async () => {
  const { receipt, updates, dispatched } = await duringApproval({
    mutate: ({ control }) => { control.connections[0].generation = 'gen-new' },
  })
  assert.equal(receipt.code, 'CONNECTION_STALE')
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('等待期间取消：CANCELLED 且零更新零派发', async () => {
  const { receipt, updates, dispatched } = await duringApproval({
    mutate: ({ controller }) => { controller.abort() },
  })
  assert.equal(receipt.code, 'CANCELLED')
  assert.equal(receipt.attempt?.sent, false)
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('用户拒绝审批：POLICY_DENIED 且零更新零派发', async () => {
  const { receipt, updates, dispatched } = await duringApproval({
    rejectWith: writeDenied('用户拒绝写入，未执行。'),
  })
  assert.equal(receipt.code, 'POLICY_DENIED')
  assert.equal(receipt.attempt?.sent, false)
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('审批服务异常：不得误报为用户取消', async () => {
  const { receipt, updates, dispatched } = await duringApproval({
    gateError: new Error('审批服务不可用。'),
  })
  assert.equal(receipt.code, 'APPROVAL_FAILED')
  assert.notEqual(receipt.category, 'cancelled')
  assert.equal(receipt.attempt?.sent, false)
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})
}

// ---- ai-v2-arg-validation.test.mjs ----
{
/**
 * 登录前参数校验收敛。
 *
 * 每个非法案例都用离线目标：断言零登录、零业务派发。
 * 同时补合法边界与正常请求，避免「全部拒绝」也能过测试。
 */

function surfaceOf(options = {}) {
  const control = createControlledService({
    connections: options.connections ?? [],
    textOutcome: options.textOutcome,
    redisResult: options.redisResult,
    nacosResult: options.nacosResult,
    queryOutcome: options.queryOutcome,
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })
  const business = () => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
  return { control, surface, business }
}

const offline = {
  sql: () => connectionOf({ id: 'sql-off', generation: undefined, live: false }),
  redis: () => connectionOf({ id: 'redis-off', generation: undefined, live: false, dialect: 'redis' }),
  kafka: () => connectionOf({ id: 'kafka-off', generation: undefined, live: false, dialect: 'kafka', database: '' }),
  nacos: () => connectionOf({ id: 'nacos-off', generation: undefined, live: false, dialect: 'nacos', database: '' }),
}

const INVALID = [
  ['SQL limit 0', 'sql', 'db_execute', { command: 'SELECT 1', limit: 0 }],
  ['SQL limit 501', 'sql', 'db_execute', { command: 'SELECT 1', limit: 501 }],
  ['SQL expect 形状非法', 'sql', 'db_execute', { command: 'SELECT 1', expect: ['rowCount'] }],
  ['SQL columns 重复', 'sql', 'db_read', { kind: 'table', name: 'orders', schema: 'app', columns: ['id', 'ID'] }],
  ['SQL orderBy 两项', 'sql', 'db_read', { kind: 'table', name: 'orders', schema: 'app', orderBy: [{ column: 'id', direction: 'asc' }, { column: 'id', direction: 'desc' }] }],
  ['SQL detail 跨源', 'sql', 'db_describe', { kind: 'table', name: 'orders', schema: 'app', detail: 'lag' }],
  ['SQL read offset', 'sql', 'db_read', { kind: 'table', name: 'orders', schema: 'app', offset: 1 }],
  ['Redis Key 为空', 'redis', 'db_read', { kind: 'key', name: '' }],
  ['Redis offset 超上限', 'redis', 'db_read', { kind: 'key', name: 'q', offset: 1000001 }],
  ['Kafka partition 超上限', 'kafka', 'db_read', { kind: 'topic', name: 't', partition: 100001, from: 'LATEST' }],
  ['Kafka limit 超上限', 'kafka', 'db_read', { kind: 'topic', name: 't', partition: 0, from: 'LATEST', limit: 201 }],
  ['Kafka LATEST 带 offset', 'kafka', 'db_read', { kind: 'topic', name: 't', partition: 0, from: 'LATEST', offset: '9' }],
  ['Kafka offset 前导零', 'kafka', 'db_read', { kind: 'topic', name: 't', partition: 0, from: 'OFFSET', offset: '09' }],
  ['Kafka offset 超出范围', 'kafka', 'db_read', { kind: 'topic', name: 't', partition: 0, from: 'OFFSET', offset: '9223372036854775808' }],
  ['Kafka cursor 非法', 'kafka', 'db_list', { kind: 'topic', cursor: 'abc' }],
  ['Kafka timestamp 超上限', 'kafka', 'db_describe', { kind: 'topic', name: 't', detail: 'time_offsets', timestamp: 8640000000000001 }],
  ['Nacos pageNo 0', 'nacos', 'db_list', { kind: 'config', namespaceId: 'public', pageNo: 0 }],
  ['Nacos pageNo 超上限', 'nacos', 'db_list', { kind: 'config', namespaceId: 'public', pageNo: 100001 }],
  ['Nacos pageSize 0', 'nacos', 'db_list', { kind: 'config', namespaceId: 'public', pageSize: 0 }],
  ['Nacos pageSize 超上限', 'nacos', 'db_list', { kind: 'config', namespaceId: 'public', pageSize: 101 }],
  ['Nacos namespace 控制字符', 'nacos', 'db_list', { kind: 'config', namespaceId: 'bad\u0001' }],
  ['Nacos group 超长', 'nacos', 'db_list', { kind: 'config', namespaceId: 'public', group: 'g'.repeat(257) }],
  ['Nacos historyId 缺失', 'nacos', 'db_read', { kind: 'config_version', namespaceId: 'public', group: 'DEFAULT_GROUP', name: 'a.yaml' }],
  ['Nacos 列表 namespaceId 缺失', 'nacos', 'db_list', { kind: 'config' }],
  ['Nacos 读取 namespaceId 缺失', 'nacos', 'db_read', { kind: 'config', name: 'a.yaml', group: 'G' }],
  ['Nacos 详情 namespaceId 缺失', 'nacos', 'db_describe', { kind: 'config', name: 'a.yaml', group: 'G' }],
]

for (const [label, source, tool, args] of INVALID) {
  test(`登录前拒绝：${label}`, async () => {
    const { control, surface, business } = surfaceOf({ connections: [offline[source]()] })
    const receipt = await surface.invoke(tool, args)
    assert.equal(receipt.ok, false, `${label} 应失败`)
    assert.ok(['INVALID_ARGUMENTS', 'MISSING_ARGUMENT', 'UNSUPPORTED_DETAIL'].includes(receipt.code), `${label} 失败码为 ${receipt.code}`)
    assert.equal(control.state.logins, 0, `${label} 不得先登录`)
    assert.deepEqual(business(), [], `${label} 不得派发业务请求`)
  })
}

test('合法边界值仍然放行（在线目标一次派发）', async () => {
  const redis = surfaceOf({
    connections: [connectionOf({ id: 'redis-a', generation: 'gen-r', dialect: 'redis' })],
    redisResult: { key: 'q', keyType: 'list', ttl: -1, more: false, rows: [] },
  })
  const redisReceipt = await redis.surface.invoke('db_read', { kind: 'key', name: 'q', offset: 1000000 })
  assert.equal(redisReceipt.ok, undefined)
  assert.equal(redis.business()[0].input.offset, 1000000)

  const kafka = surfaceOf({
    connections: [connectionOf({ id: 'kafka-a', generation: 'gen-k', dialect: 'kafka', database: '' })],
    textOutcome: () => ({ kind: 'peek', topic: 't', partition: 100000, messages: [], complete: true, elapsedMs: 1 }),
  })
  const kafkaReceipt = await kafka.surface.invoke('db_read', { kind: 'topic', name: 't', partition: 100000, from: 'OFFSET', offset: '9', limit: 200 })
  assert.equal(kafkaReceipt.ok, undefined)
  assert.match(String(kafka.business()[1].text), /PARTITION 100000 FROM OFFSET 9 LIMIT 200/)

  const nacos = surfaceOf({
    connections: [connectionOf({ id: 'nacos-a', generation: 'gen-n', dialect: 'nacos', database: '' })],
    nacosResult: { items: [], total: 0, pageNo: 100000 },
  })
  const nacosReceipt = await nacos.surface.invoke('db_list', { kind: 'config', namespaceId: 'public', pageNo: 100000, pageSize: 100 })
  assert.equal(nacosReceipt.ok, undefined)
  assert.equal(nacosReceipt.hasMore, false)

  const sql = surfaceOf({
    connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })],
    queryOutcome: (input, executionId) => ({
      executionId,
      status: 'succeeded',
      sql: input.sql,
      tables: [],
      model: { columns: ['n'], rows: [['1']], rowCount: 1, truncated: false, elapsedMs: 1 },
      result: { columns: ['n'], rows: [['1']], truncated: false, elapsedMs: 1 },
    }),
  })
  const sqlReceipt = await sql.surface.invoke('db_execute', { command: 'SELECT 1', connectionId: 'sql-a', limit: 500, expect: { rowCount: 1 } })
  assert.equal(sqlReceipt.ok, true)
  assert.equal(sql.business().filter(record => record.method === 'runSharedQuery').length, 1)
})

test('离线目标的合法请求最多一次按需登录', async () => {
  const { control, surface, business } = surfaceOf({ connections: [offline.sql()] })
  const receipt = await surface.invoke('db_execute', { command: 'SELECT 1', connectionId: 'sql-off' })
  assert.equal(receipt.ok, false)
  assert.equal(control.state.logins, 1, '合法请求才允许尝试登录')
  assert.equal(business().filter(record => record.method === 'runSharedQuery').length, 0)
})

test('离线 Kafka 合法请求按需登录一次并派发一次', async () => {
  const control = createControlledService({
    connections: [offline.kafka()],
    textOutcome: () => ({ kind: 'peek', messages: [], complete: true, elapsedMs: 1 }),
    loginOutcome: async () => {
      control.connections[0].live = true
      control.connections[0].generation = 'gen-k'
    },
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })
  const business = () => control.dispatch.filter(record => record.method !== 'ensureAiConnection')

  const receipt = await surface.invoke('db_read', { kind: 'topic', name: 't', partition: 0, from: 'LATEST', connectionId: 'kafka-off' })

  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(control.state.logins, 1)
  assert.equal(business().filter(record => record.method === 'executeText').length, 1)
})
}

// ---- ai-v2-connection-metadata.test.mjs ----
{
/**
 * 连接元数据：schema 解析优先级与缓存。
 *
 * 目标是证明「插件能自己补的信息不再让模型补」：
 * - 显式 schema / 连接默认 / 唯一 schema 三种情况都不应触发 SCHEMA_REQUIRED；
 * - 多 schema 时不允许猜第一个；
 * - 目录缓存按 generation 失效，refresh 能绕过。
 */

const CTX = { session: 'conversation-a', callId: 'call-1', rootCallId: 'root-1' }

function setup(options = {}) {
  const control = createControlledService({
    connections: options.connections ?? [connectionOf({ database: '', settings: { username: 'reader' } })],
    catalog: options.catalog,
  })
  const metadata = createConnectionMetadata(control.service, options.ttlMs)
  const view = control.service.list()[0]
  const ref = control.service.refs()[0]
  return { control, metadata, view, ref }
}

const catalogs = (map) => (input, ctx) => ({ items: (map[ctx.connectionId] ?? []).map(name => ({ name })), more: false })

test('显式 schema 直接生效，不读目录', async () => {
  const { control, metadata, view, ref } = setup({ catalog: catalogs({}) })
  const resolved = await metadata.resolve(view, ref, CTX, 'app')
  assert.equal(resolved.schema, 'app')
  assert.equal(resolved.source, 'explicit')
  assert.equal(control.dispatch.filter(item => item.method === 'executeCatalogTool').length, 0)
})

test('连接未显式给 schema 时用连接设置/方言默认', async () => {
  const mysql = setup({ connections: [connectionOf({ database: 'app', settings: { database: 'app' } })] })
  const resolved = await mysql.metadata.resolve(mysql.view, mysql.ref, CTX)
  assert.equal(resolved.schema, 'app')
  assert.equal(resolved.source, 'connection')
  assert.equal(mysql.control.dispatch.filter(item => item.method === 'executeCatalogTool').length, 0)
})

test('无默认库但只有一个可见 schema：自动选中', async () => {
  const { metadata, view, ref } = setup({ catalog: catalogs({ 'conn-1': ['text'] }) })
  const resolved = await metadata.resolve(view, ref, CTX)
  assert.equal(resolved.schema, 'text')
  assert.equal(resolved.source, 'single')
  assert.deepEqual(resolved.schemas, ['text'])
})

test('多个可见 schema：不猜第一个，交给调用方遍历', async () => {
  const { metadata, view, ref } = setup({ catalog: catalogs({ 'conn-1': ['text', 'app', 'audit'] }) })
  const resolved = await metadata.resolve(view, ref, CTX)
  assert.equal(resolved.schema, '')
  assert.equal(resolved.source, 'none')
  assert.deepEqual(resolved.schemas, ['text', 'app', 'audit'])
})

test('系统 schema 不参与批量搜索（MySQL 无权读 performance_schema）', async () => {
  const { metadata, view, ref } = setup({ catalog: catalogs({ 'conn-1': ['information_schema', 'mysql', 'performance_schema', 'sys', 'text', 'app'] }) })
  const resolved = await metadata.resolve(view, ref, CTX)
  assert.equal(resolved.schema, '')
  assert.deepEqual(resolved.schemas, ['text', 'app'])
})

test('目录结果按 connectionId + generation 缓存，refresh 绕过', async () => {
  const { control, metadata, view, ref } = setup({ catalog: catalogs({ 'conn-1': ['text'] }) })
  const catalogCalls = () => control.dispatch.filter(item => item.method === 'executeCatalogTool').length

  await metadata.resolve(view, ref, CTX)
  await metadata.resolve(view, ref, CTX)
  assert.equal(catalogCalls(), 1, '第二次应命中缓存')

  await metadata.resolve(view, ref, CTX, undefined, { refresh: true })
  assert.equal(catalogCalls(), 2, 'refresh 应重新读目录')
})

test('主动刷新失败后旧缓存失效，下一次普通读取重新请求目录', async () => {
  let calls = 0
  const { metadata, view, ref } = setup({
    catalog: () => {
      calls += 1
      if (calls === 1) return { items: [{ name: 'app' }], more: false }
      if (calls === 2) return { ok: false, code: 'CATALOG_TIMEOUT', reason: '主动刷新失败' }
      return { items: [{ name: 'app' }, { name: 'report' }], more: false }
    },
  })

  const first = await metadata.resolve(view, ref, CTX)
  assert.equal(first.schema, 'app')
  assert.equal(first.source, 'single')

  const refreshed = await metadata.resolve(view, ref, CTX, undefined, { refresh: true })
  assert.equal(refreshed.error, '主动刷新失败')
  assert.equal(refreshed.schema, '')

  const again = await metadata.resolve(view, ref, CTX)
  assert.equal(calls, 3, '刷新失败后旧缓存不能继续命中')
  assert.deepEqual(again.schemas, ['app', 'report'])
  assert.equal(again.source, 'none')
})

test('代次变化后缓存失效', async () => {
  const { control, metadata, view } = setup({ catalog: catalogs({ 'conn-1': ['text'] }) })
  await metadata.resolve(view, control.service.refs()[0], CTX)
  const next = control.service.refs()[0]
  const newer = { ...next, generation: 'gen-2' }
  await metadata.resolve(view, newer, CTX)
  assert.equal(control.dispatch.filter(item => item.method === 'executeCatalogTool').length, 2)
})

test('目录读取失败：返回 error，不给 schema', async () => {
  const { metadata, view, ref } = setup({ catalog: () => { throw new Error('目录服务不可用') } })
  const resolved = await metadata.resolve(view, ref, CTX)
  assert.equal(resolved.schema, '')
  assert.equal(resolved.source, 'none')
  assert.match(String(resolved.error), /目录服务不可用/)
})

test('TTL 到期后重新读目录', async () => {
  const { control, metadata, view, ref } = setup({ catalog: catalogs({ 'conn-1': ['text'] }), ttlMs: 5 })
  await metadata.resolve(view, ref, CTX)
  await new Promise(resolve => setTimeout(resolve, 12))
  await metadata.resolve(view, ref, CTX)
  assert.equal(control.dispatch.filter(item => item.method === 'executeCatalogTool').length, 2)
})
}
