/**
 * A1 第一批 · v2 只读入口契约（候选注册，不触发正式切换）。
 *
 * 覆盖方案第 3、4、5 节在这一批要求的行为：
 * 1. 显式目标与唯一候选各自只解析一次，省略目标时多候选不猜；
 * 2. describe / read 的 Worker 派发次数与 v1 分离，已在线连接零登录；
 * 3. read 只生成一条只读 SQL，列名按元数据精确匹配；
 * 4. editor 零查询、混参拒绝；
 * 5. 7 个 SQL 方言都能注册并按自身方言生成引用与分页。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools, V2_TOOL_NAMES } from '../src/host/ai-tools-v2.ts'

const COLUMNS = [
  { name: 'id', type: 'bigint', nullable: false, columnKey: 'PRI' },
  { name: 'amount', type: 'decimal(10,2)', nullable: true },
  { name: 'created_at', type: 'datetime', nullable: true },
]

function catalogStub() {
  return {
    columns: COLUMNS,
    // v1 目录建议原样带 table 字段：v2 必须换成 name，否则照抄会变成无效参数。
    next: [{ tool: 'database_catalog', args: { connectionId: 'sql-a', generation: 'gen-a', kind: 'table', schema: 'app', table: 'orders', detailScope: 'definition' }, note: '需要 DDL 细节。' }],
    source: 'stub',
    collectedAt: '2026-12-12T00:00:00.000Z',
    truncated: false,
  }
}

function surfaceOf(options = {}) {
  const control = createControlledService({
    connections: options.connections ?? [connectionOf({ id: 'sql-a', generation: 'gen-a' })],
    catalog: options.catalog ?? (() => catalogStub()),
    queryOutcome: options.queryOutcome,
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })
  const business = () => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
  return { control, surface, business }
}

test('v2 候选注册：9 个公共入口全部走 local 路由，v1 仍在且不重名', () => {
  const { surface } = surfaceOf()
  const names = [...surface.tools.keys()]
  assert.deepEqual([...V2_TOOL_NAMES], ['db_status', 'db_list', 'db_describe', 'db_read', 'db_execute', 'db_editor', 'db_history', 'db_templates', 'db_import'])
  for (const name of V2_TOOL_NAMES) {
    assert.ok(names.includes(name), `${name} 未注册`)
    assert.deepEqual(surface.routes.get(name), { kind: 'local' })
  }
  assert.equal(new Set(names).size, names.length, '不得出现重名工具')
  assert.equal(names.filter(name => !V2_TOOL_NAMES.includes(name)).length, 24, 'v1 的 24 个工具应保持不变')
})

test('db_describe：一次目录派发、零登录，建议已换成 v2 工具与字段', async () => {
  const { control, surface, business } = surfaceOf()
  const receipt = await surface.invoke('db_describe', { kind: 'table', name: 'orders', schema: 'app' })
  assert.equal(receipt.ok, undefined, '成功回执不应带 ok:false')
  assert.equal(receipt.kind, 'table')
  assert.equal(receipt.name, 'orders')
  assert.deepEqual(receipt.target, { connectionId: 'sql-a', generation: 'gen-a', name: '主库', dialect: 'mysql', environment: 'sit', readOnly: false })
  assert.equal(receipt.columns.length, 3)
  assert.deepEqual(business().map(record => record.method), ['executeCatalogTool'])
  assert.deepEqual(business()[0].input, { kind: 'table', schema: 'app', table: 'orders' })
  assert.equal(control.state.logins, 0, '已在线目标不得再登录')
  assert.equal(receipt.next[0].tool, 'db_describe')
  assert.equal(receipt.next[0].args.name, 'orders')
  assert.equal(receipt.next[0].args.table, undefined)
  // v1 的 detailScope 必须转成 v2 的 detail，并真的能照抄执行第二次调用。
  assert.equal(receipt.next[0].args.detail, 'definition')
  assert.equal(receipt.next[0].args.detailScope, undefined)
  const followed = await surface.invoke(receipt.next[0].tool, receipt.next[0].args)
  assert.equal(followed.ok, undefined)
  assert.deepEqual(business()[1].input, { kind: 'table', schema: 'app', table: 'orders', detailScope: 'definition' })
})

test('db_read：列名按元数据精确匹配，只派发一次目录 + 一条只读 SQL', async () => {
  const { surface, business } = surfaceOf()
  const receipt = await surface.invoke('db_read', {
    kind: 'table', name: 'orders', schema: 'app', columns: ['ID', 'amount'], orderBy: [{ column: 'CREATED_AT', direction: 'desc' }], limit: 10,
  })
  assert.equal(receipt.ok, true)
  assert.equal(receipt.kind, 'table')
  assert.equal(receipt.name, 'orders')
  assert.equal(receipt.publish, 'model')
  assert.equal(receipt.target.connectionId, 'sql-a')
  assert.deepEqual(business().map(record => record.method), ['executeCatalogTool', 'runSharedQuery'])
  const query = business()[1]
  assert.equal(query.connectionId, 'sql-a')
  assert.equal(query.generation, 'gen-a')
  assert.equal(query.schema, 'app')
  assert.equal(query.limit, 10)
  assert.equal(query.sql, 'SELECT `id`, `amount`\nFROM `app`.`orders`\nORDER BY `created_at` DESC\nLIMIT 10 OFFSET 0;')
})

test('db_read：列名不存在时本地拒绝，不再派发查询', async () => {
  const { surface, business } = surfaceOf()
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', schema: 'app', columns: ['nope'] })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'UNKNOWN_COLUMNS')
  assert.deepEqual(receipt.unknown, ['nope'])
  assert.ok(receipt.available.includes('id'))
  assert.equal(receipt.next[0].tool, 'db_describe')
  assert.deepEqual(business().map(record => record.method), ['executeCatalogTool'])
})

test('db_read：行数截断时给出可照抄的下一页，且不越单次上限', async () => {
  const { surface } = surfaceOf({
    queryOutcome: (input, executionId) => ({
      executionId,
      status: 'succeeded',
      sql: input.sql,
      tables: [],
      model: { columns: ['id'], rows: [['1']], rowCount: 1, truncated: true, elapsedMs: 1 },
      result: { columns: ['id'], rows: [['1']], truncated: true, elapsedMs: 1 },
    }),
  })
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', schema: 'app', limit: 10 })
  assert.equal(receipt.truncated, true)
  assert.deepEqual(receipt.resultMeta.reasons, ['truncated'])
  assert.equal(receipt.next[0].tool, 'db_read')
  assert.equal(receipt.next[0].args.limit, 20)
  assert.equal(receipt.next[0].args.name, 'orders')
})

test('省略目标：多个在线同族目标返回 AMBIGUOUS_TARGET 且零派发', async () => {
  const { surface, business } = surfaceOf({
    connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' }), connectionOf({ id: 'sql-b', generation: 'gen-b' })],
  })
  const receipt = await surface.invoke('db_list', { kind: 'schema' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'AMBIGUOUS_TARGET')
  assert.equal(receipt.candidateCount, 2)
  assert.deepEqual(receipt.candidates.map(item => item.connectionId).sort(), ['sql-a', 'sql-b'])
  assert.deepEqual(business(), [], '歧义时不得登录或派发')
})

test('显式目标无匹配：TARGET_NOT_FOUND 说明搜索范围', async () => {
  const { surface, business } = surfaceOf()
  const receipt = await surface.invoke('db_list', { kind: 'schema', target: '不存在的库' })
  assert.equal(receipt.code, 'TARGET_NOT_FOUND')
  assert.equal(receipt.searched.target, '不存在的库')
  assert.equal(receipt.searched.targetCount, 1)
  assert.deepEqual(business(), [])
})

test('按名称命中唯一目标：直接走该连接，不猜其它连接', async () => {
  const { surface, business } = surfaceOf()
  const receipt = await surface.invoke('db_list', { kind: 'schema', target: '主库' })
  assert.equal(receipt.ok, undefined)
  assert.equal(receipt.kind, 'schema')
  assert.equal(receipt.target.connectionId, 'sql-a')
  assert.deepEqual(business().map(record => record.method), ['executeCatalogTool'])
})

test('显式代次过期：CONNECTION_STALE 且不派发', async () => {
  const { surface, business } = surfaceOf()
  const receipt = await surface.invoke('db_describe', { kind: 'table', name: 'orders', schema: 'app', connectionId: 'sql-a', generation: 'gen-old' })
  assert.equal(receipt.code, 'CONNECTION_STALE')
  assert.deepEqual(business(), [])
})

test('environment 过滤：范围外目标不算候选，零派发', async () => {
  const { surface, business } = surfaceOf({ connections: [connectionOf({ id: 'sql-a', generation: 'gen-a', environment: 'sit' })] })
  const receipt = await surface.invoke('db_list', { kind: 'schema', environment: 'uat' })
  assert.equal(receipt.code, 'TARGET_NOT_FOUND')
  assert.equal(receipt.searched.environment, 'uat')
  assert.deepEqual(business(), [])
})

test('db_editor：空文档返回 empty，混参拒绝，全程零查询', async () => {
  const { control, surface } = surfaceOf()
  const empty = await surface.invoke('db_editor', { scope: 'current' })
  assert.equal(empty.empty, true)
  assert.equal(empty.target.connectionId, 'sql-a')
  assert.equal(empty.help, 'db_editor 只读工作台文本，不执行查询；要执行请用 db_execute。')

  const mixed = await surface.invoke('db_editor', { scope: 'current', sql: 'SELECT 1' })
  assert.equal(mixed.ok, false)
  assert.equal(mixed.code, 'MIXED_PARAMS')
  assert.deepEqual(mixed.rejected, ['sql'])

  control.state.sharedQueries.set('sql-a', { sql: 'SELECT 1', schema: 'app', revision: 2, controller: 'user' })
  const text = await surface.invoke('db_editor', {})
  assert.equal(text.sql, 'SELECT 1')
  assert.equal(text.controller, 'user')
  assert.deepEqual(control.dispatch.filter(record => record.method !== 'ensureAiConnection'), [], '编辑器读取不得派发任何数据库请求')
})

test('db_status：只读连接引用，不登录、不查业务', async () => {
  const { control, surface } = surfaceOf()
  const receipt = await surface.invoke('db_status', {})
  assert.equal(receipt.ok, true)
  assert.deepEqual(receipt.capabilities.tools, ['db_status', 'db_list', 'db_describe', 'db_read', 'db_execute', 'db_editor', 'db_history', 'db_templates', 'db_import'])
  assert.equal(receipt.targetCount, 1)
  assert.equal(receipt.targets[0].connectionId, 'sql-a')
  assert.equal(receipt.targets[0].aiWritable, true)
  assert.deepEqual(control.dispatch, [])

  const guide = await surface.invoke('db_status', { topic: 'db_read' })
  assert.equal(guide.topic, 'db_read')
  const unknown = await surface.invoke('db_status', { topic: 'nope' })
  assert.equal(unknown.code, 'UNKNOWN_TOPIC')
})

test('db_execute：command 走共享写路径，回执带目标归属且零登录', async () => {
  const { control, surface, business } = surfaceOf()
  const receipt = await surface.invoke('db_execute', { command: 'SELECT COUNT(*) FROM orders', schema: 'app' })
  assert.equal(receipt.ok, true)
  assert.equal(receipt.sql, 'SELECT COUNT(*) FROM orders')
  assert.equal(receipt.connectionId, 'sql-a')
  assert.equal(receipt.target.connectionId, 'sql-a')
  assert.deepEqual(business().map(record => record.method), ['runSharedQuery'])
  const query = business()[0]
  assert.equal(query.sql, 'SELECT COUNT(*) FROM orders')
  assert.equal(query.schema, 'app')
  assert.equal(control.state.logins, 0)
})

test('db_execute：混入 v1 的 sql/action/scope 直接拒绝且零派发', async () => {
  const { surface, business } = surfaceOf()
  const receipt = await surface.invoke('db_execute', { command: 'SELECT 1', sql: 'SELECT 1' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'MIXED_PARAMS')
  assert.deepEqual(receipt.rejected, ['sql'])
  assert.deepEqual(business(), [])
})

test('db_execute：缺列失败给出 db_describe 建议，并保留 attempt 回执', async () => {
  const { surface } = surfaceOf({
    queryOutcome: async () => { throw Object.assign(new Error("Unknown column 'nope' in 'field list'"), { errno: 1054 }) },
  })
  const receipt = await surface.invoke('db_execute', { command: 'SELECT nope FROM orders', schema: 'app' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.cause, 'missing-column')
  assert.equal(receipt.next[0].tool, 'db_describe')
  assert.equal(receipt.next[0].args.name, 'orders')
  assert.equal(receipt.next[0].args.table, undefined)
  assert.equal(receipt.attempt.sent, true)
  assert.equal(receipt.attempt.layer, 'upstream')
  assert.match(receipt.attempt.preview, /SELECT nope FROM orders/)
})

test('db_history：缺参数、无记录、空任务三种回执都不派发', async () => {
  const { control, surface } = surfaceOf()
  const missingArgs = await surface.invoke('db_history', {})
  assert.equal(missingArgs.code, 'TASK_OR_EXECUTION_REQUIRED')
  const missingEntry = await surface.invoke('db_history', { executionId: 'exec-missing' })
  assert.equal(missingEntry.code, 'NOT_FOUND')
  const emptyTask = await surface.invoke('db_history', { taskId: 'task-1' })
  assert.equal(emptyTask.ok, true)
  assert.equal(emptyTask.total, 0)
  assert.deepEqual(control.dispatch, [])
})

test('db_describe：refresh 透传到目录网关，便于 stale 后显式重读', async () => {
  const { surface, business } = surfaceOf()
  await surface.invoke('db_describe', { kind: 'table', name: 'orders', schema: 'app', refresh: true })
  assert.equal(business()[0].input.refresh, true)
})

test('7 个 SQL 方言各自注册并按自身方言生成引用与分页', async () => {
  const expected = {
    mysql: { generated: 'SELECT `id`\nFROM `app`.`orders`\nLIMIT 5 OFFSET 0;', schema: 'app' },
    'oceanbase-mysql': { generated: 'SELECT `id`\nFROM `app`.`orders`\nLIMIT 5 OFFSET 0;', schema: 'app' },
    oracle: { generated: 'SELECT "id"\nFROM "reader"."orders"\nOFFSET 0 ROWS FETCH FIRST 5 ROWS ONLY;', schema: 'reader' },
    'oceanbase-oracle': { generated: 'SELECT "id"\nFROM "app"."orders"\nOFFSET 0 ROWS FETCH FIRST 5 ROWS ONLY;', schema: 'app' },
    sqlite: { generated: 'SELECT "id"\nFROM "main"."orders"\nLIMIT 5 OFFSET 0;', schema: 'main' },
    sqlserver: { generated: 'SELECT [id]\nFROM [dbo].[orders]\nORDER BY (SELECT NULL)\nOFFSET 0 ROWS FETCH NEXT 5 ROWS ONLY;', schema: 'dbo' },
    postgresql: { generated: 'SELECT "id"\nFROM "app"."orders"\nLIMIT 5 OFFSET 0;', schema: 'app' },
  }
  for (const [dialect, want] of Object.entries(expected)) {
    const { surface, business } = surfaceOf({
      connections: [connectionOf({ id: 'sql-a', generation: 'gen-a', dialect })],
    })
    const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', columns: ['id'], limit: 5 })
    assert.equal(receipt.ok, true, `${dialect} 的 read 应成功`)
    assert.equal(receipt.schema, want.schema, `${dialect} 的默认目标不对`)
    const query = business().find(record => record.method === 'runSharedQuery')
    assert.equal(query.sql, want.generated, `${dialect} 生成的语句不对`)
  }
})
