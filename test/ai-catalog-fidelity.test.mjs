/**
 * B2 · 目录失真：原始提供方已经给出的信息，不能在同一条链路上被投影丢掉。
 *
 * 三处复现（方案 5.B2）：
 * 1. SQLite 等方言把主键标记放在列的 `key` 上，精简回执只读 `columnKey` → 主键消失。
 * 2. 上层 `primaryKeys` 没有进入 AI 回执 → 非 MySQL 方言拿不到主键。
 * 3. 命落盘快照时网关给出 `stale`，AI 投影丢弃 → 模型把过期快照当实时结果。
 *
 * 另外单独验证 MySQL 的两条能力：`brief=false` 与 `detailScope=definition`。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { OWNER, createRealHost } from './helpers/ai-tool-harness.mjs'
import { connectionInput, temporaryDirectory } from './helpers.mjs'
import { prepareCatalogTool } from '../src/host/sql-catalog-operation.ts'

const workerUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))
const NOW = '2026-12-12T00:00:00.000Z'

/** 用真实 provider 形状（SQLite：列上给 key，上层给 primaryKeys）跑一次目录投影。 */
async function projectSqlite(input) {
  const connection = { id: 'sqlite-1', generation: 'gen-1', name: '本地库', dialect: 'sqlite', database: 'main', environment: 'sit', settings: { username: '' } }
  const catalogResult = {
    columns: [
      { name: 'id', type: 'INTEGER', nullable: false, key: 'PRI' },
      { name: 'note', type: 'TEXT', nullable: true, key: '' },
    ],
    indexes: { status: 'actual', values: [] },
    constraints: { status: 'omitted', values: [] },
    primaryKeys: ['id'],
    collectedAt: NOW,
    source: 'PRAGMA table_info',
  }
  const prepared = prepareCatalogTool(connection, input, undefined)
  const outcome = await prepared.read(async request => request.kind === 'indexes'
    ? { indexes: catalogResult.indexes, collectedAt: NOW, source: 'PRAGMA index_list' }
    : catalogResult, () => {})
  assert.equal(outcome.status, 'succeeded')
  return outcome.value
}

test('B2 SQLite 主键在精简回执里可见：列 key 归一到 columnKey，并保留 primaryKeys', async () => {
  const brief = await projectSqlite({ kind: 'table', schema: 'main', table: 'records' })
  assert.deepEqual(brief.columns.map(column => column.columnKey), ['PRI', ''], 'key 上的主键标记必须出现在回执列里')
  assert.deepEqual(brief.primaryKeys, ['id'], '上层 primaryKeys 必须透传')
  const full = await projectSqlite({ kind: 'table', schema: 'main', table: 'records', brief: false })
  assert.deepEqual(full.primaryKeys, ['id'], '完整结构同样要带 primaryKeys')
  assert.equal(full.stale, undefined, '实时结果不得带 stale')
})

test('B2 落盘快照命中时 AI 回执保留 stale', async t => {
  const directory = temporaryDirectory(t, 'ai-catalog-')
  const oldHome = process.env.DSH_HOME
  const oldAppdata = process.env.APPDATA
  process.env.DSH_HOME = directory
  process.env.APPDATA = join(directory, 'appdata')
  const host = createRealHost({ workerUrl })
  t.after(async () => {
    await host.registration.dispose()
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    if (oldAppdata === undefined) delete process.env.APPDATA
    else process.env.APPDATA = oldAppdata
  })
  const route = host.routes.get('/plugins/database/connections')
  const api = body => new Promise(resolve => {
    const payload = Buffer.from(JSON.stringify(body))
    const response = {
      status: 200, headers: {}, body: '', destroyed: false, writableEnded: false,
      writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers) },
      end(text = '') { this.body += String(text); this.writableEnded = true; resolve(this) },
      once() {}, off() {},
    }
    route.handler({ method: 'POST', url: `/plugins/database/connections?conversationId=${OWNER}`, headers: { 'content-type': 'application/json' }, async *[Symbol.asyncIterator]() { yield payload } }, response)
  })
  const input = connectionInput({ name: '订单库', database: 'app' })
  const first = JSON.parse((await api({ action: 'connect', input })).body)
  const live = await host.invoke('database_catalog', { kind: 'tables', connectionId: first.id, generation: first.generation, schema: 'app' })
  assert.equal(live.ok, undefined)
  assert.equal(live.stale, undefined, '本次真实查询不是快照')

  // 重连换代次：内存缓存按代次失效，落盘快照仍然命中 → 网关会标 stale。
  const reconnected = JSON.parse((await api({ action: 'update', id: first.id, input })).body)
  assert.notEqual(reconnected.generation, first.generation)
  const snapshot = await host.invoke('database_catalog', { kind: 'tables', connectionId: first.id, generation: reconnected.generation, schema: 'app' })
  assert.equal(snapshot.stale, true, '落盘快照必须在 AI 回执里显式标 stale')
  assert.equal(snapshot.source, live.source, '快照与实时结果的提供方字段一致，只有 stale 不同')
  // stale 只是提示：必须同时给一条钉住目标、可执行的显式刷新。
  assert.equal(snapshot.next?.[0]?.args?.refresh, true, 'stale 回执必须给出 refresh 建议')
  assert.equal(snapshot.next?.[0]?.args?.connectionId, first.id)
  assert.equal(snapshot.next?.[0]?.args?.generation, reconnected.generation)
})

test('B2 stale 刷新保留分页位置，并与续页建议并存', async () => {
  const connection = { id: 'sql-1', generation: 'gen-1', name: '库', dialect: 'mysql', database: 'app', environment: 'sit', settings: { username: 'reader' } }
  const prepared = prepareCatalogTool(connection, { kind: 'tables', schema: 'app', offset: 100 }, undefined)
  const outcome = await prepared.read(async () => ({
    items: [{ name: 'a' }, { name: 'b' }], more: true, stale: true, source: 'cache', collectedAt: NOW,
  }), () => {})
  const next = outcome.value.next
  assert.equal(next.length, 2, '刷新与续页必须同时给出')
  assert.equal(next[0].args.refresh, true)
  assert.equal(next[0].args.offset, 100, '刷新第二页不能回到第一页')
  assert.equal(next[1].args.offset, 102, '续页按本次实际条数推进')
  assert.equal(next[1].args.refresh, undefined)
})

test('B2 精简回执保留独立 precision/scale/length', async () => {
  const connection = { id: 'oracle-1', generation: 'gen-1', name: 'Oracle 库', dialect: 'oracle', database: 'ORCL', environment: 'sit', settings: { username: 'reader' } }
  const catalogResult = {
    columns: [
      { name: 'AMOUNT', type: 'NUMBER', nullable: true, precision: 10, scale: 2 },
      { name: 'CODE', type: 'CHAR', nullable: true, length: 8 },
    ],
    indexes: { status: 'unavailable', reason: '无权限', values: [] },
    constraints: { status: 'omitted', values: [] },
    collectedAt: NOW,
    source: 'ALL_TAB_COLUMNS',
  }
  const prepared = prepareCatalogTool(connection, { kind: 'table', schema: 'APP', table: 'ORDERS' }, undefined)
  const outcome = await prepared.read(async () => catalogResult, () => {})
  assert.equal(outcome.status, 'succeeded')
  const columns = outcome.value.columns
  assert.equal(columns[0].precision, 10, 'precision 不能只留在省略清单里')
  assert.equal(columns[0].scale, 2)
  assert.equal(columns[1].length, 8, 'length 也必须保留')
  assert.equal((outcome.value.omitted || []).includes('precision'), false)
  assert.equal((outcome.value.omitted || []).includes('length'), false)
})

test('B2 MySQL 完整结构与 definition 读取分别可用', async t => {
  const directory = temporaryDirectory(t, 'ai-catalog-mysql-')
  const oldHome = process.env.DSH_HOME
  const oldAppdata = process.env.APPDATA
  process.env.DSH_HOME = directory
  process.env.APPDATA = join(directory, 'appdata')
  const host = createRealHost({ workerUrl })
  t.after(async () => {
    await host.registration.dispose()
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    if (oldAppdata === undefined) delete process.env.APPDATA
    else process.env.APPDATA = oldAppdata
  })
  const route = host.routes.get('/plugins/database/connections')
  const api = body => new Promise(resolve => {
    const payload = Buffer.from(JSON.stringify(body))
    const response = {
      status: 200, headers: {}, body: '', destroyed: false, writableEnded: false,
      writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers) },
      end(text = '') { this.body += String(text); this.writableEnded = true; resolve(this) },
      once() {}, off() {},
    }
    route.handler({ method: 'POST', url: `/plugins/database/connections?conversationId=${OWNER}`, headers: { 'content-type': 'application/json' }, async *[Symbol.asyncIterator]() { yield payload } }, response)
  })
  const connected = JSON.parse((await api({ action: 'connect', input: connectionInput() })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app', table: 'records', kind: 'table' }
  const brief = await host.invoke('database_catalog', args)
  assert.ok(brief.omitted === undefined || Array.isArray(brief.omitted))
  const full = await host.invoke('database_catalog', { ...args, brief: false })
  assert.deepEqual(full.columns, brief.columns.map(column => ({ ...column })), 'brief=false 与精简回执的列必须一致（本轮驱动只有基础列）')
  const definition = await host.invoke('database_catalog', { ...args, detailScope: 'definition' })
  // 真实 MySQL 的 definition 分支只回 DDL，不带列清单：测试必须核对 definition 本体。
  assert.equal(definition.definition?.status, 'actual')
  assert.match(String(definition.definition?.values?.[0]?.ddl), /CREATE TABLE/)
  assert.equal(Object.hasOwn(definition, 'omitted'), false, '取完整结构时不再列省略项')
})
