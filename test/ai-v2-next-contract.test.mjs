/**
 * F3-03 · next 调用建议：AI 原样调用即可执行。
 *
 * 覆盖目录纠错的字段/schema 转换、v2 工具名、提示文案，以及「建议可以真的跑通」。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools, V2_TOOL_NAMES } from '../src/host/ai-tools-v2.ts'

function surfaceOf(catalog) {
  const control = createControlledService({
    connections: [connectionOf({ id: 'sql-a', generation: 'gen-a', database: 'app' })],
    catalog,
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })
  const business = () => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
  return { control, surface, business }
}

const V1_NAMES = /database_catalog|database_execute_sql|database_status|database_history/

async function guidance(sql, extra = {}) {
  const ctx = surfaceOf()
  const receipt = await ctx.surface.invoke('db_execute', { command: sql, connectionId: 'sql-a', ...extra })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'USE_CATALOG_TOOL')
  assert.equal(receipt.next.length, 1)
  const next = receipt.next[0]
  assert.ok(V2_TOOL_NAMES.includes(next.tool), `建议必须指向 v2 工具，实际为 ${next.tool}`)
  assert.doesNotMatch(String(receipt.error), V1_NAMES)
  assert.doesNotMatch(String(receipt.help || ''), V1_NAMES)
  assert.doesNotMatch(String(next.note || ''), V1_NAMES)
  assert.deepEqual(ctx.business(), [], '纠错不得派发原始 SQL')
  return { ...ctx, receipt, next }
}

test('F3-03 SHOW DATABASES → db_list kind=schema', async () => {
  const { surface, business, next } = await guidance('SHOW DATABASES')
  assert.deepEqual(next.args, { connectionId: 'sql-a', generation: 'gen-a', kind: 'schema' })
  await surface.invoke(next.tool, next.args)
  assert.deepEqual(business()[0].input, { kind: 'schemas', offset: 0 })
})

test('F3-03 SHOW TABLES → db_list kind=table 且 schema 为默认库', async () => {
  const { surface, business, next } = await guidance('SHOW TABLES')
  assert.deepEqual(next.args, { connectionId: 'sql-a', generation: 'gen-a', kind: 'table', schema: 'app' })
  await surface.invoke(next.tool, next.args)
  assert.equal(business()[0].input.kind, 'tables')
  assert.equal(business()[0].input.schema, 'app')
})

test('F3-03 SHOW TABLES 的显式 FROM 与入参 schema 优先于默认库', async () => {
  const from = await guidance('SHOW TABLES FROM other')
  assert.equal(from.next.args.schema, 'other')
  const declared = await guidance('SHOW TABLES', { schema: 'other2' })
  assert.equal(declared.next.args.schema, 'other2')
})

test('F3-03 DESC / SHOW COLUMNS 转 db_describe 并带真实表名', async () => {
  const desc = await guidance('DESC orders')
  assert.deepEqual(desc.next.args, { connectionId: 'sql-a', generation: 'gen-a', kind: 'table', schema: 'app', name: 'orders' })
  await desc.surface.invoke(desc.next.tool, desc.next.args)
  assert.deepEqual(desc.business()[0].input, { kind: 'table', schema: 'app', table: 'orders' })

  const qualified = await guidance('DESC other.orders')
  assert.equal(qualified.next.args.schema, 'other')
  assert.equal(qualified.next.args.name, 'orders')

  const columns = await guidance('SHOW COLUMNS FROM orders')
  assert.equal(columns.next.tool, 'db_describe')
  assert.equal(columns.next.args.name, 'orders')

  const full = await guidance('SHOW FULL COLUMNS FROM other.orders')
  assert.equal(full.next.args.schema, 'other')
  assert.equal(full.next.args.name, 'orders')
})

test('F3-03 系统目录查询无法确定表名时退回列表，不生成缺 name 的 describe', async () => {
  const { next } = await guidance('SELECT * FROM information_schema.columns')
  assert.equal(next.tool, 'db_list')
  assert.equal(next.args.kind, 'table')
  assert.equal(next.args.name, undefined)
})

test('F3-03 brief=false 转为 detail=full 的目录建议', async () => {
  const { surface, business } = surfaceOf(input => ({
    columns: [],
    next: [{ tool: 'database_catalog', args: { connectionId: 'sql-a', generation: 'gen-a', kind: 'table', schema: 'app', table: 'orders', brief: false }, note: '完整列字段。' }],
    source: 'stub', collectedAt: '2026-12-12T00:00:00.000Z', truncated: false,
  }))
  const receipt = await surface.invoke('db_describe', { kind: 'table', name: 'orders', schema: 'app' })
  const next = receipt.next[0]
  assert.equal(next.tool, 'db_describe')
  assert.equal(next.args.detail, 'full')
  assert.equal(next.args.brief, undefined)
  await surface.invoke(next.tool, next.args)
  assert.deepEqual(business()[1].input, { kind: 'table', schema: 'app', table: 'orders', brief: false })
})

test('F3-03 建议参数只保留目标工具声明的字段', async () => {
  const { surface } = surfaceOf(input => ({
    columns: [],
    next: [{ tool: 'database_catalog', args: { connectionId: 'sql-a', generation: 'gen-a', kind: 'table', schema: 'app', table: 'orders', screen: 'x' }, note: '' }],
    source: 'stub', collectedAt: '2026-12-12T00:00:00.000Z', truncated: false,
  }))
  const receipt = await surface.invoke('db_describe', { kind: 'table', name: 'orders', schema: 'app' })
  assert.equal(receipt.next[0].args.screen, undefined)
  assert.equal(receipt.next[0].args.name, 'orders')
})
