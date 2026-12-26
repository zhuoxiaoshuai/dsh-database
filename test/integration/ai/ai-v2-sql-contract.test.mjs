import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { createSurface, connectionOf, createControlledService, describeSurface } from '../../support/ai-harness.mjs'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { registerV2CandidateTools, V2_TOOL_NAMES } from '../../../src/host/ai-tools-v2.ts'

// ---- ai-v2-partial-history.test.mjs ----
{
/**
 * 部分执行失败回看：建议必须能取得真实执行记录的步骤状态。
 *
 * 使用真实 ConnectionService + 受控 Worker（FIXTURE_PROGRESS：首条成功、第二条结果未知），
 * 候选工具与 ConnectionService 共享同一个 ExecutionStore。
 */

test('部分执行后 db_history 能取到真实步骤与未知状态', async t => {
  const directory = temporaryDirectory(t, 'f3-partial-')
  const marker = join(directory, 'sent.jsonl')
  const store = new ExecutionStore(directory)
  let worker
  const service = new ConnectionService(() => true, directory, undefined, undefined, store, undefined, () => {
    worker = new Worker(new URL('../../fixtures/sql-operation-worker.mjs', import.meta.url), { workerData: { marker } })
    return worker
  })
  t.after(async () => { await service.dispose(); await store.dispose() })

  const connection = await service.open(connectionInput({ dialect: 'mysql' }), false)
  const surface = createSurface({ service, executions: store, extras: [registerV2CandidateTools] })
  const document = service.getExecutionDocument(connection.id)
  service.controlExecutionDocument(connection.id, 'ai', undefined, connection.generation, document.revision)

  const receipt = await surface.invoke('db_execute', {
    command: 'UPDATE records SET id=2; UPDATE records SET id=3 /* FIXTURE_PROGRESS */',
    schema: 'app',
    connectionId: connection.id,
    generation: connection.generation,
  })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'PARTIAL_EXECUTION')
  assert.ok(receipt.executionId, '部分执行必须有执行记录')
  assert.deepEqual(receipt.steps.map(step => step.status), ['succeeded', 'unknown'])

  const next = receipt.next[0]
  assert.equal(next.tool, 'db_history')
  assert.equal(next.args.executionId, receipt.executionId)
  assert.equal(next.args.includeResult, true, '不带结果就取不到步骤状态')

  const sentBefore = readSent(marker)
  const followed = await surface.invoke(next.tool, next.args)
  assert.equal(followed.ok, true)
  assert.equal(followed.entry.executionId, receipt.executionId)
  assert.deepEqual(followed.entry.result.steps.map(step => step.status), ['succeeded', 'unknown'])
  assert.equal(readSent(marker).length, sentBefore.length, '回看历史不得再次派发业务请求')
  assert.equal(sentBefore.filter(line => line.action === 'query').length, 1)
})

function readSent(marker) {
  if (!existsSync(marker)) return []
  return readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
}
}

// ---- ai-v2-prompt-budget.test.mjs ----
{
/**
 * v2 常驻提示词预算门禁（上下文封顶策略 · 批次 A）。
 *
 * 只允许比基线更小：任何新增描述都必须同时删掉等量文字。
 * 另锁三类上限：顶层描述 ≤ 120 字符、单参数描述 ≤ 80 字符、按需指南 ≤ 200 字符。
 */

const BUDGET = JSON.parse(readFileSync(new URL('../../fixtures/ai-tool-baseline.v2.json', import.meta.url), 'utf8'))
const V1_TOOL_NAMES = /database_catalog|database_execute_sql|database_status|database_history|database_templates|database_import_connections/
const MAX_DESCRIPTION_CHARS = 120
const MAX_PARAM_DESCRIPTION_CHARS = 80
const MAX_GUIDE_CHARS = 200

function v2Surface() {
  const control = createControlledService({ connections: [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a' })] })
  return createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
}

test('v2 常驻面只允许比基线更小（逐工具与总量）', () => {
  const described = describeSurface(v2Surface())
  assert.equal(described.toolCount, BUDGET.toolCount)
  assert.deepEqual(described.tools.map(tool => tool.name), BUDGET.tools.map(tool => tool.name), '工具名集合与基线一致')

  const descriptionBytes = described.tools.reduce((sum, tool) => sum + tool.descriptionBytes, 0)
  const schemaBytes = described.tools.reduce((sum, tool) => sum + tool.schemaBytes, 0)
  assert.ok(descriptionBytes <= BUDGET.descriptionBytes, `顶层描述总字节 ${descriptionBytes} 超过基线 ${BUDGET.descriptionBytes}`)
  assert.ok(schemaBytes <= BUDGET.schemaBytes, `常驻 schema 总字节 ${schemaBytes} 超过基线 ${BUDGET.schemaBytes}`)

  for (const [index, tool] of described.tools.entries()) {
    const cap = BUDGET.tools[index]
    assert.ok(tool.descriptionBytes <= cap.descriptionBytes, `${tool.name} 顶层描述 ${tool.descriptionBytes} 字节超过基线 ${cap.descriptionBytes}`)
    assert.ok(tool.schemaBytes <= cap.schemaBytes, `${tool.name} schema ${tool.schemaBytes} 字节超过基线 ${cap.schemaBytes}`)
  }
})

test('v2 描述与参数文案不超过字符上限，且不出现 v1 工具名', () => {
  const surface = v2Surface()
  const described = describeSurface(surface)
  for (const tool of described.tools) {
    assert.ok([...tool.description].length <= MAX_DESCRIPTION_CHARS, `${tool.name} 顶层描述 ${[...tool.description].length} 字符 > ${MAX_DESCRIPTION_CHARS}`)
    assert.doesNotMatch(tool.description, V1_TOOL_NAMES, `${tool.name} 描述里出现 v1 工具名`)
    const properties = surface.tools.get(tool.name).parameters?.properties ?? {}
    for (const [key, node] of Object.entries(properties)) {
      const text = typeof node?.description === 'string' ? node.description : ''
      assert.ok([...text].length <= MAX_PARAM_DESCRIPTION_CHARS, `${tool.name}.${key} 参数描述 ${[...text].length} 字符 > ${MAX_PARAM_DESCRIPTION_CHARS}`)
      assert.doesNotMatch(text, V1_TOOL_NAMES, `${tool.name}.${key} 参数描述里出现 v1 工具名`)
    }
  }
})

test('共享目标字段只保留一份描述（避免同义文案在多个工具里各自膨胀）', () => {
  const surface = v2Surface()
  for (const key of ['connectionId', 'generation', 'environment']) {
    const texts = new Set()
    for (const tool of surface.tools.values()) {
      const text = tool.parameters?.properties?.[key]?.description
      if (typeof text === 'string' && text) texts.add(text)
    }
    assert.equal(texts.size, 1, `${key} 在各工具中的描述必须一致：${[...texts].join(' | ')}`)
  }
})

test('按需指南每条 ≤200 字符，且 workflow 不再引导无条件先调 db_status', async () => {
  const surface = v2Surface()
  const unknown = await surface.invoke('db_status', { topic: '__missing__' })
  const topics = Array.isArray(unknown.topics) ? unknown.topics : []
  assert.ok(topics.includes('workflow'), 'workflow 必须存在')
  for (const topic of topics) {
    const receipt = await surface.invoke('db_status', { topic })
    assert.equal(receipt.ok, true, `${topic} 指南读取失败`)
    assert.ok([...receipt.guide].length <= MAX_GUIDE_CHARS, `${topic} 指南 ${[...receipt.guide].length} 字符 > ${MAX_GUIDE_CHARS}`)
    assert.doesNotMatch(receipt.guide, V1_TOOL_NAMES, `${topic} 指南里出现 v1 工具名`)
    if (topic === 'workflow') {
      assert.match(receipt.guide, /目标明确直接调工具/, 'workflow 指南应先鼓励直接调工具')
      assert.doesNotMatch(receipt.guide, /不确定.*就调 db_status/, '不再引导无条件先调 db_status')
    }
  }
})
}

// ---- ai-v2-receipt-budget.test.mjs ----
{
/**
 * v2 回执字节预算门禁（上下文封顶策略 · 批次 B）。
 *
 * 代表场景按固定上限卡住：单条回执不能无限撑大模型上下文；
 * help / next.note 单条 ≤ 120 字符，避免文案本身成为新的上下文负担。
 */

const LIMITS = {
  failure: 1536,
  status: 4096,
  list: 12288,
  describe: 12288,
  fanout: 12288,
  ambiguous: 4096,
  text: 120,
}

function surfaceOf(options = {}) {
  const control = createControlledService({
    connections: options.connections ?? [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a' })],
    catalog: options.catalog,
    queryOutcome: options.queryOutcome,
  })
  return createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
}

const bytesOf = receipt => Buffer.byteLength(JSON.stringify(receipt), 'utf8')

function assertTexts(receipt, label) {
  const visit = value => {
    if (Array.isArray(value)) { value.forEach(visit); return }
    if (!value || typeof value !== 'object') return
    for (const [key, child] of Object.entries(value)) {
      if ((key === 'help' || key === 'note') && typeof child === 'string') {
        assert.ok([...child].length <= LIMITS.text, `${label}.${key} 文案 ${[...child].length} 字符 > ${LIMITS.text}：${child}`)
      }
      visit(child)
    }
  }
  visit(receipt)
}

test('失败信封 ≤1.5 KB（参数校验、未知类型、执行失败、目标不存在）', async () => {
  const surface = surfaceOf({ queryOutcome: () => { throw Object.assign(new Error('Table orders does not exist'), { code: 'ER_NO_SUCH_TABLE' }) } })
  const receipts = [
    await surface.invoke('db_execute', {}),
    await surface.invoke('db_read', { kind: 'nope' }),
    await surface.invoke('db_execute', { kind: 'command', command: 'SELECT * FROM nope' }),
    await surface.invoke('db_list', { kind: 'table', connectionId: 'missing-id' }),
  ]
  for (const receipt of receipts) {
    assert.equal(receipt.ok, false)
    assert.ok(bytesOf(receipt) <= LIMITS.failure, `失败信封 ${bytesOf(receipt)} 字节 > ${LIMITS.failure}（${receipt.code}）`)
    assertTexts(receipt, receipt.code)
  }
})

test('db_status 默认（16 个连接）≤4 KB', async () => {
  const connections = Array.from({ length: 16 }, (_, index) => connectionOf({
    id: `sql-${index}`,
    name: `业务库-${index}`,
    generation: `gen-${index}`,
    environment: ['sit', 'uat', 'pvt'][index % 3],
    family: index % 4 === 3 ? 'redis' : 'sql',
    dialect: index % 4 === 3 ? 'redis' : 'mysql',
    live: index % 5 !== 0,
    lastActive: index === 3,
  }))
  const receipt = await surfaceOf({ connections }).invoke('db_status', {})
  assert.equal(receipt.targets.length, 16)
  assert.ok(bytesOf(receipt) <= LIMITS.status, `db_status ${bytesOf(receipt)} 字节 > ${LIMITS.status}`)
  assertTexts(receipt, 'db_status')
})

test('db_list 默认页、db_describe 宽表 ≤12 KB', async () => {
  const listCatalog = () => ({
    items: Array.from({ length: 100 }, (_, index) => ({ name: `biz_table_${String(index).padStart(3, '0')}_with_long_suffix` })),
    more: true,
    source: 'stub',
    collectedAt: '2026-12-12T00:00:00.000Z',
    sql: 'SHOW TABLES',
  })
  const listReceipt = await surfaceOf({ catalog: listCatalog }).invoke('db_list', { kind: 'table' })
  assert.ok(bytesOf(listReceipt) <= LIMITS.list, `db_list ${bytesOf(listReceipt)} 字节 > ${LIMITS.list}`)

  const columns = Array.from({ length: 40 }, (_, index) => ({
    name: `column_${String(index).padStart(2, '0')}_name`,
    type: 'varchar(255)',
    nullable: true,
    comment: '字段说明'.repeat(3),
  }))
  const describeCatalog = () => ({
    items: [{ name: 'orders', columns }],
    more: false,
    source: 'stub',
    collectedAt: '2026-12-12T00:00:00.000Z',
    sql: 'SHOW TABLES',
  })
  const describeReceipt = await surfaceOf({ catalog: describeCatalog }).invoke('db_describe', { kind: 'table', name: 'orders' })
  assert.ok(bytesOf(describeReceipt) <= LIMITS.describe, `db_describe ${bytesOf(describeReceipt)} 字节 > ${LIMITS.describe}`)
})

test('fanout 空命中与 50 命中 ≤12 KB', async () => {
  const empty = await surfaceOf({
    catalog: input => input.kind === 'schemas'
      ? { items: [{ name: 'app' }], more: false }
      : { items: [], more: false, source: 'stub', collectedAt: '2026-12-12T00:00:00.000Z', sql: 'SHOW TABLES' },
  })
    .invoke('db_list', { kind: 'table', target: 'auto', search: 'orders' })
  assert.equal(empty.ok, true)
  assert.equal(empty.complete, true)
  assert.ok(bytesOf(empty) <= LIMITS.fanout, `fanout 空命中 ${bytesOf(empty)} 字节 > ${LIMITS.fanout}`)
  assertTexts(empty, 'fanout-empty')

  const many = input => ({
    items: input.kind === 'schemas'
      ? [{ name: 'app' }]
      : Array.from({ length: 60 }, (_, index) => ({ name: `orders_${String(index).padStart(2, '0')}_very_long_table_name_suffix` })),
    more: false,
    source: 'stub',
    collectedAt: '2026-12-12T00:00:00.000Z',
    sql: 'SHOW TABLES',
  })
  const connections = Array.from({ length: 8 }, (_, index) => connectionOf({ id: `sql-${index}`, name: `业务库-${index}`, generation: `gen-${index}`, environment: 'sit' }))
  const full = await surfaceOf({ connections, catalog: many }).invoke('db_list', { kind: 'table', target: 'auto', search: 'orders' })
  assert.equal(full.results.length, 50)
  assert.equal(full.truncated, true)
  assert.ok(bytesOf(full) <= LIMITS.fanout, `fanout 50 命中 ${bytesOf(full)} 字节 > ${LIMITS.fanout}`)
  assertTexts(full, 'fanout-full')
})

test('10 候选 AMBIGUOUS_TARGET ≤4 KB，且带 suggested 时 help 指向它', async () => {
  const connections = Array.from({ length: 12 }, (_, index) => connectionOf({ id: `sql-${index}`, name: `业务库-${index}`, generation: `gen-${index}`, environment: 'sit', lastActive: index === 3 }))
  const receipt = await surfaceOf({ connections }).invoke('db_list', { kind: 'table' })
  assert.equal(receipt.code, 'AMBIGUOUS_TARGET')
  assert.ok(bytesOf(receipt) <= LIMITS.ambiguous, `AMBIGUOUS ${bytesOf(receipt)} 字节 > ${LIMITS.ambiguous}`)
  assert.equal(receipt.suggested?.connectionId, 'sql-3')
  assert.match(receipt.help, /suggested/)
  assert.match(receipt.help, /target:"auto"\+search/)
  assertTexts(receipt, 'ambiguous')
})
}

// ---- ai-v2-sql-contract.test.mjs ----
{
/**
 * v2 只读入口契约（候选注册，不触发正式切换）。
 *
 * 覆盖本批要求的行为：
 * 1. 显式目标与唯一候选各自只解析一次，省略目标时多候选不猜；
 * 2. describe / read 的 Worker 派发次数与 v1 分离，已在线连接零登录；
 * 3. read 只生成一条只读 SQL，列名按元数据精确匹配；
 * 4. editor 零查询、混参拒绝；
 * 5. 7 个 SQL 方言都能注册并按自身方言生成引用与分页。
 */

const COLUMNS = [
  { name: 'id', type: 'bigint', nullable: false, columnKey: 'PRI' },
  { name: 'amount', type: 'decimal(10,2)', nullable: true },
  { name: 'created_at', type: 'datetime', nullable: true },
]

function catalogStub() {
  return {
    columns: COLUMNS,
    // 目录层直接返回 v2 工具名与参数（name/detail），v2 不再做旧名重写。
    next: [{ tool: 'db_describe', args: { connectionId: 'sql-a', generation: 'gen-a', kind: 'table', schema: 'app', name: 'orders', detail: 'definition' }, note: '需要 DDL 细节。' }],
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

test('v2 唯一工具面：11 个公共入口全部走 local 路由，专属入口不重名', () => {
  const { surface } = surfaceOf()
  const names = [...surface.tools.keys()]
  assert.deepEqual([...V2_TOOL_NAMES], ['db_status', 'db_list', 'db_describe', 'db_read', 'db_execute', 'db_editor', 'db_history', 'db_templates', 'db_import', 'db_help', 'db_memory'])
  for (const name of V2_TOOL_NAMES) {
    assert.ok(names.includes(name), `${name} 未注册`)
    assert.deepEqual(surface.routes.get(name), { kind: 'local' })
  }
  assert.equal(new Set(names).size, names.length, '不得出现重名工具')
  assert.equal(names.length, 17, '只注册 v2 的 11 个公共入口与 6 个专属入口')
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
  assert.match(receipt.help, /文件夹名用 db_status 的 folder 查/)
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
  assert.deepEqual(receipt.capabilities.tools, ['db_status', 'db_list', 'db_describe', 'db_read', 'db_execute', 'db_editor', 'db_history', 'db_templates', 'db_import', 'db_help', 'db_memory'])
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
}

// ---- ai-v2-target-attribution.test.mjs ----
{
/**
 * 执行目标归属：解析出目标之后的任何异常都必须能追溯。
 *
 * 覆盖：SQL 目录/元数据/执行、三源适配器、按需登录、冻结异常对象。
 * 同时验证「首次自动选中 A → 元数据失败 → B 上线 → 照抄 next 仍派发 A」，
 * 以及 A 换代/被删除时旧建议不会落到 B。
 */

function surfaceOf(options = {}) {
  const control = createControlledService({
    connections: options.connections ?? [connectionOf({ id: 'sql-a', generation: 'gen-a' })],
    catalog: options.catalog,
    queryOutcome: options.queryOutcome,
    textOutcome: options.textOutcome,
    nacosOutcome: options.nacosOutcome,
    loginOutcome: options.loginOutcome,
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })
  const business = () => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
  return { control, surface, business }
}

const sqlConnection = (overrides = {}) => connectionOf({ id: 'sql-a', generation: 'gen-a', ...overrides })
const redisConnection = (overrides = {}) => connectionOf({ id: 'redis-a', generation: 'gen-r', dialect: 'redis', ...overrides })
const kafkaConnection = (overrides = {}) => connectionOf({ id: 'kafka-a', generation: 'gen-k', dialect: 'kafka', database: '', ...overrides })
const nacosConnection = (overrides = {}) => connectionOf({ id: 'nacos-a', generation: 'gen-n', dialect: 'nacos', database: '', ...overrides })

const missingTable = async () => { throw Object.assign(new Error("Table 'app.nope' doesn't exist"), { errno: 1146 }) }

test('不指定 columns 缺表：target 与 next 都指向实际连接', async () => {
  const { surface } = surfaceOf({ queryOutcome: missingTable })
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'nope', schema: 'app' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.cause, 'missing-table')
  assert.equal(receipt.target.connectionId, 'sql-a')
  assert.equal(receipt.target.generation, 'gen-a')
  assert.equal(receipt.next[0].args.connectionId, 'sql-a')
  assert.equal(receipt.next[0].args.generation, 'gen-a')
})

test('指定 columns 元数据缺表：不派发正式 SELECT，目标保留', async () => {
  const { surface, business } = surfaceOf({
    catalog: () => { throw new Error('元数据不可用。') },
  })
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'nope', schema: 'app', columns: ['id'] })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'sql-a')
  assert.equal(receipt.next[0].tool, 'db_status')
  assert.equal(receipt.next[0].args.target, 'sql-a')
  assert.deepEqual(business().map(record => record.method), ['executeCatalogTool'])
})

test('指定 orderBy 元数据失败：不派发正式 SELECT', async () => {
  const { surface, business } = surfaceOf({
    catalog: () => { throw new Error('元数据不可用。') },
  })
  const receipt = await surface.invoke('db_read', {
    kind: 'table', name: 'orders', schema: 'app', orderBy: [{ column: 'id', direction: 'asc' }],
  })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'sql-a')
  assert.equal(business().filter(record => record.method === 'runSharedQuery').length, 0)
})

test('db_describe 目录异常：保留连接与代次', async () => {
  const { surface } = surfaceOf({ catalog: () => { throw new Error('目录不可用。') } })
  const receipt = await surface.invoke('db_describe', { kind: 'table', name: 'orders', schema: 'app' })
  assert.equal(receipt.ok, false)
  assert.deepEqual(
    { connectionId: receipt.target.connectionId, generation: receipt.target.generation },
    { connectionId: 'sql-a', generation: 'gen-a' },
  )
})

test('db_list 目录异常：保留实际目标', async () => {
  const { surface } = surfaceOf({ catalog: () => { throw new Error('目录不可用。') } })
  const receipt = await surface.invoke('db_list', { kind: 'schema' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'sql-a')
})

test('Redis 执行异常：target 与 attempt 目标一致', async () => {
  const { surface } = surfaceOf({
    connections: [redisConnection()],
    textOutcome: () => { throw new Error('redis boom') },
  })
  const receipt = await surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: 'redis-a' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'redis-a')
  assert.equal(receipt.attempt.target, 'redis-a')
  assert.equal(receipt.attempt.sent, true, '错误来自执行阶段，命令确实发过')
})

test('Kafka 读取异常：保留实际连接', async () => {
  const { surface } = surfaceOf({
    connections: [kafkaConnection()],
    textOutcome: () => { throw new Error('kafka boom') },
  })
  const receipt = await surface.invoke('db_list', { kind: 'topic' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'kafka-a')
})

test('Nacos 读取异常：保留实际连接', async () => {
  const { surface } = surfaceOf({
    connections: [nacosConnection()],
    nacosOutcome: () => { throw new Error('nacos boom') },
  })
  const receipt = await surface.invoke('db_list', { kind: 'namespace' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'nacos-a')
})

test('登录失败：保留已选目标，不切换连接', async () => {
  const { control, surface, business } = surfaceOf({
    connections: [sqlConnection({ live: false, generation: undefined })],
    loginOutcome: () => { throw new Error('登录被拒绝。') },
  })
  const receipt = await surface.invoke('db_list', { kind: 'schema' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'sql-a')
  assert.equal(receipt.target.name, '主库')
  assert.equal(control.state.logins, 1)
  assert.deepEqual(business(), [])
})

test('登录失败：跨源入口同样保留已选目标，不切换连接', async () => {
  const { control, surface, business } = surfaceOf({
    connections: [kafkaConnection({ live: false, generation: undefined })],
    loginOutcome: () => { throw new Error('登录被拒绝。') },
  })
  const receipt = await surface.invoke('db_list', { kind: 'topic' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'kafka-a')
  assert.equal(receipt.target.name, '主库')
  assert.equal(control.state.logins, 1)
  assert.deepEqual(business(), [])
})

test('冻结的异常对象：不产生二次异常且保留结构化字段', async () => {
  const { surface } = surfaceOf({
    queryOutcome: async () => {
      throw Object.freeze(Object.assign(new Error("Table 'app.nope' doesn't exist"), { errno: 1146 }))
    },
  })
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'nope', schema: 'app' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.errno, 1146)
  assert.equal(receipt.cause, 'missing-table')
  assert.equal(receipt.target.connectionId, 'sql-a')
  assert.equal(receipt.next[0].args.connectionId, 'sql-a')
})

test('自动选中 A 失败后 B 上线：照抄 next 仍派发 A', async () => {
  const { control, surface, business } = surfaceOf({ queryOutcome: missingTable })
  const first = await surface.invoke('db_read', { kind: 'table', name: 'nope', schema: 'app' })
  assert.equal(first.next[0].tool, 'db_list')
  control.connections.push(connectionOf({ id: 'sql-b', generation: 'gen-b', lastActive: true }))
  await surface.invoke(first.next[0].tool, first.next[0].args)
  const catalog = business().filter(record => record.method === 'executeCatalogTool')
  assert.deepEqual(catalog.map(record => record.connectionId), ['sql-a'])
})

test('A 换代或删除时旧建议不会落到 B', async () => {
  const { control, surface, business } = surfaceOf({ queryOutcome: missingTable })
  const first = await surface.invoke('db_read', { kind: 'table', name: 'nope', schema: 'app' })
  const next = first.next[0]

  control.connections[0].generation = 'gen-new'
  const stale = await surface.invoke(next.tool, next.args)
  assert.equal(stale.code, 'CONNECTION_STALE')
  assert.deepEqual(business().filter(record => record.method === 'executeCatalogTool'), [])

  control.connections.splice(0, 1)
  control.connections.push(connectionOf({ id: 'sql-b', generation: 'gen-b', lastActive: true }))
  const removed = await surface.invoke(next.tool, next.args)
  assert.equal(removed.code, 'TARGET_NOT_FOUND')
  assert.deepEqual(business().filter(record => record.method === 'executeCatalogTool'), [])
})
}
