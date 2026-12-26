import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { OWNER, createRealHost, createControlledService, createSurface, connectionOf, describeSurface } from '../../support/ai-harness.mjs'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { withEnv } from '../../support/with-env.mjs'
import { prepareCatalogTool } from '../../../src/host/sql-catalog-operation.ts'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { connectionApi } from '../../../src/host/connection-api.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { validateAiImportConnections } from '../../../src/host/ai-tool-shared.ts'
import { readFileSync, existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'

// ---- ai-catalog-fidelity.test.mjs ----
{
/**
 * 目录失真：原始提供方已经给出的信息，不能在同一条链路上被投影丢掉。
 *
 * 三处复现：
 * 1. SQLite 等方言把主键标记放在列的 `key` 上，精简回执只读 `columnKey` → 主键消失。
 * 2. 上层 `primaryKeys` 没有进入 AI 回执 → 非 MySQL 方言拿不到主键。
 * 3. 命落盘快照时网关给出 `stale`，AI 投影丢弃 → 模型把过期快照当实时结果。
 *
 * 另外单独验证 MySQL 的两条能力：`brief=false` 与 `detailScope=definition`。
 */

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

test('SQLite primary keys are visible in the brief receipt: column key normalizes to columnKey and primaryKeys are kept', async () => {
  const brief = await projectSqlite({ kind: 'table', schema: 'main', table: 'records' })
  assert.deepEqual(brief.columns.map(column => column.columnKey), ['PRI', ''], 'key 上的主键标记必须出现在回执列里')
  assert.deepEqual(brief.primaryKeys, ['id'], '上层 primaryKeys 必须透传')
  const full = await projectSqlite({ kind: 'table', schema: 'main', table: 'records', brief: false })
  assert.deepEqual(full.primaryKeys, ['id'], '完整结构同样要带 primaryKeys')
  assert.equal(full.stale, undefined, '实时结果不得带 stale')
})

test('cached snapshot hit keeps stale in the AI receipt', async t => {
  const directory = temporaryDirectory(t, 'ai-catalog-')
  withEnv(t, { DSH_HOME: directory, APPDATA: join(directory, 'appdata') })
  const host = createRealHost({ workerUrl })
  t.after(async () => {
    await host.registration.dispose()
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
  const live = await host.invoke('db_list', { kind: 'table', connectionId: first.id, generation: first.generation, schema: 'app' })
  assert.equal(live.ok, undefined)
  assert.equal(live.stale, undefined, '本次真实查询不是快照')

  // 重连换代次：内存缓存按代次失效，落盘快照仍然命中 → 网关会标 stale。
  const reconnected = JSON.parse((await api({ action: 'update', id: first.id, input })).body)
  assert.notEqual(reconnected.generation, first.generation)
  const snapshot = await host.invoke('db_list', { kind: 'table', connectionId: first.id, generation: reconnected.generation, schema: 'app' })
  assert.equal(snapshot.stale, true, '落盘快照必须在 AI 回执里显式标 stale')
  assert.equal(snapshot.source, live.source, '快照与实时结果的提供方字段一致，只有 stale 不同')
  // stale 只是提示：必须同时给一条钉住目标、可执行的显式刷新。
  assert.equal(snapshot.next?.[0]?.args?.refresh, true, 'stale 回执必须给出 refresh 建议')
  assert.equal(snapshot.next?.[0]?.args?.connectionId, first.id)
  assert.equal(snapshot.next?.[0]?.args?.generation, reconnected.generation)
})

test('stale refresh keeps pagination position alongside the follow-up suggestion', async () => {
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

test('brief receipt keeps independent precision/scale/length', async () => {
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

test('MySQL full structure and definition read work separately', async t => {
  const directory = temporaryDirectory(t, 'ai-catalog-mysql-')
  withEnv(t, { DSH_HOME: directory, APPDATA: join(directory, 'appdata') })
  const host = createRealHost({ workerUrl })
  t.after(async () => {
    await host.registration.dispose()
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
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app', name: 'records', kind: 'table' }
  const brief = await host.invoke('db_describe', args)
  assert.ok(brief.omitted === undefined || Array.isArray(brief.omitted))
  const full = await host.invoke('db_describe', { ...args, detail: 'full' })
  assert.deepEqual(full.columns, brief.columns.map(column => ({ ...column })), 'brief=false 与精简回执的列必须一致（本轮驱动只有基础列）')
  const definition = await host.invoke('db_describe', { ...args, detail: 'definition' })
  // 真实 MySQL 的 definition 分支只回 DDL，不带列清单：测试必须核对 definition 本体。
  assert.equal(definition.definition?.status, 'actual')
  assert.match(String(definition.definition?.values?.[0]?.ddl), /CREATE TABLE/)
  assert.equal(Object.hasOwn(definition, 'omitted'), false, '取完整结构时不再列省略项')
})
}

// ---- ai-connection-tree-query.test.mjs ----
{
/**
 * 连接树的只读查询：文件夹层级 + 连接名分开两个参数。
 *
 * 口径：
 * - `folder` 只匹配文件夹路径（逐段连续、大小写不敏感）；
 * - `query` 只匹配连接名/ID（模糊）；
 * - 结果是扁平连接列表，每条带 folderPath，不单独返回文件夹节点；
 * - 只有 includeFolders 才回整棵树；全程零登录、零派发。
 */

const FOLDERS = [
  { id: 'dev', name: 'dev' },
  { id: 'a', name: 'a', parentId: 'dev' },
  { id: 'b', name: 'b', parentId: 'dev' },
  { id: 'ba', name: 'a', parentId: 'b' },
  { id: 'prod', name: 'prod' },
  { id: 'c', name: 'c', parentId: 'prod' },
]

function connectionsOf() {
  return [
    connectionOf({ id: 'conn-a-1', name: '1', folderId: 'a' }),
    connectionOf({ id: 'conn-a-2', name: '2', folderId: 'a' }),
    connectionOf({ id: 'conn-b-1', name: '1', folderId: 'b' }),
    connectionOf({ id: 'conn-ba-1', name: '1', folderId: 'ba' }),
    connectionOf({ id: 'conn-p-1', name: '1', folderId: 'c' }),
    connectionOf({ id: 'conn-root', name: 'root' }),
  ]
}

function v2Surface({ plans } = {}) {
  const control = createControlledService({ connections: connectionsOf(), folders: FOLDERS })
  const surface = createSurface({
    service: control.service,
    extras: [registerV2CandidateTools],
    ...(plans === undefined ? {} : { plans }),
  })
  return { control, surface }
}

const ids = receipt => receipt.targets.map(item => item.connectionId)
const paths = receipt => receipt.targets.map(item => item.folderPath)

test('should return connections in every child folder when only the parent folder is given', async () => {
  const { control, surface } = v2Surface()

  const receipt = await surface.invoke('db_status', { folder: 'dev', query: '1' })

  assert.equal(receipt.targetCount, 3, JSON.stringify(receipt))
  assert.deepEqual(ids(receipt), ['conn-a-1', 'conn-b-1', 'conn-ba-1'])
  assert.deepEqual(paths(receipt), ['dev/a', 'dev/b', 'dev/b/a'], '每条连接自带完整层级，不单独返回文件夹条目')
  assert.equal('folders' in receipt, false, '默认不返回文件夹树')
  assert.equal(control.state.logins, 0)
  assert.deepEqual(control.dispatch, [])
})

test('should narrow to one child folder when the folder path is deeper', async () => {
  const { surface } = v2Surface()

  const receipt = await surface.invoke('db_status', { folder: 'dev/a', query: '1' })

  assert.equal(receipt.targetCount, 1)
  assert.deepEqual(ids(receipt), ['conn-a-1'])
  assert.deepEqual(paths(receipt), ['dev/a'])
})

test('should require folder segments to be contiguous', async () => {
  const { surface } = v2Surface()

  // dev/b/a 里虽然有 dev 和 a，但中间隔着 b：不能被 dev/a 命中。
  const deep = await surface.invoke('db_status', { folder: 'dev/a', query: '1' })
  assert.deepEqual(ids(deep), ['conn-a-1'])

  // 只给末段 a 时，两个层级的 a 都应命中。
  const leaf = await surface.invoke('db_status', { folder: 'a', query: '1' })
  assert.deepEqual(ids(leaf).sort(), ['conn-a-1', 'conn-ba-1'])
})

test('should match every level when only the connection name is given', async () => {
  const { surface } = v2Surface()

  const receipt = await surface.invoke('db_status', { query: '1' })

  assert.equal(receipt.targetCount, 4)
  assert.deepEqual(ids(receipt).sort(), ['conn-a-1', 'conn-b-1', 'conn-ba-1', 'conn-p-1'])
  assert.deepEqual(paths(receipt).sort(), ['dev/a', 'dev/b', 'dev/b/a', 'prod/c'])
})

test('should match folder paths when the query looks like a library name', async () => {
  const { surface } = v2Surface()

  const receipt = await surface.invoke('db_status', { query: 'a' })

  assert.equal(receipt.targetCount, 3)
  assert.deepEqual(ids(receipt).sort(), ['conn-a-1', 'conn-a-2', 'conn-ba-1'])
  assert.deepEqual(paths(receipt).sort(), ['dev/a', 'dev/a', 'dev/b/a'])
})

test('should list all connections under a folder when no name is given', async () => {
  const { surface } = v2Surface()

  const receipt = await surface.invoke('db_status', { folder: 'dev' })

  assert.equal(receipt.targetCount, 4)
  assert.deepEqual(ids(receipt).sort(), ['conn-a-1', 'conn-a-2', 'conn-b-1', 'conn-ba-1'])
  assert.equal(paths(receipt).every(path => path.startsWith('dev/')), true)
})

test('should ignore case and keep root-level connections without a folder path', async () => {
  const { surface } = v2Surface()

  const upper = await surface.invoke('db_status', { folder: 'DEV', query: '1' })
  assert.equal(upper.targetCount, 3)

  const root = await surface.invoke('db_status', { query: 'root' })
  assert.equal(root.targetCount, 1)
  assert.equal(root.targets[0].connectionId, 'conn-root')
  assert.equal('folderPath' in root.targets[0], false, '根级连接不返回空路径')
})

test('should return folder hints instead of the whole tree when nothing matches', async () => {
  const { surface } = v2Surface()

  const receipt = await surface.invoke('db_status', { folder: 'uat' })

  assert.equal(receipt.targetCount, 0)
  assert.deepEqual(receipt.targets, [])
  assert.deepEqual(receipt.folderHint.slice(0, 3), ['dev', 'dev/a', 'dev/b'])
  assert.equal(receipt.folderHint.length <= 10, true)
})

test('should return the folder tree only when includeFolders is explicit', async () => {
  const { surface } = v2Surface()

  const receipt = await surface.invoke('db_status', { includeFolders: true, folder: 'dev' })

  assert.equal(receipt.folders.length, 6)
  const risk = receipt.folders.find(item => item.id === 'a')
  assert.deepEqual(risk, { id: 'a', name: 'a', parentId: 'dev', path: 'dev/a' })
})

test('should apply the folder filter regardless of the workset plan', async () => {
  // 方案只带 fields：不再限定连接，状态清单必须是本地全部命中项。
  const plan = { sessionId: OWNER, revision: 3, fields: { limit: 50 } }
  const { control, surface } = v2Surface({ plans: { [OWNER]: plan } })

  const receipt = await surface.invoke('db_status', { folder: 'dev', query: '1' })

  assert.equal(receipt.workset, 'active')
  assert.equal(receipt.targetCount, 3, JSON.stringify(receipt))
  assert.deepEqual(ids(receipt), ['conn-a-1', 'conn-b-1', 'conn-ba-1'])
  assert.equal(control.state.logins, 0)
  assert.deepEqual(control.dispatch, [])
})

}

// ---- ai-execution-scope.test.mjs ----
{
/**
 * 执行归属：AI 会话的执行 API 不能列出、读取、取消或等待到另一个会话的执行记录。
 *
 * 行为覆盖用例；行为断言保持不变。
 */

function mockResponse() {
  const res = new EventEmitter()
  res.statusCode = 0
  res.headers = {}
  res.body = ''
  res.destroyed = false
  res.writableEnded = false
  res.headersSent = false
  res.setHeader = () => {}
  res.writeHead = (status, headers = {}) => {
    res.statusCode = status
    res.headers = { ...res.headers, ...headers }
    res.headersSent = true
    return res
  }
  res.end = chunk => {
    if (chunk !== undefined) res.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
    res.writableEnded = true
    res.emit('finish')
  }
  res.destroy = () => { res.destroyed = true; res.emit('close') }
  return res
}

function mockRequest(body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))])
  req.method = 'POST'
  req.url = '/plugins/database/connections'
  req.headers = { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(JSON.stringify(body))) }
  req.socket = {}
  return req
}

async function apiCall(service, executions, owner, body) {
  const res = mockResponse()
  await connectionApi(service, executions, owner, mockRequest(body), res)
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined }
}

test('execution API never lists, reads, cancels, or waits into another conversation', async t => {
  const executions = new ExecutionStore(temporaryDirectory(t, 'execution-api-owner-'))
  const own = executions.create({ conversationId: 'owner-a', connectionId: 'db-a', operation: 'query' })
  executions.complete(own.executionId, 'succeeded', 'ok', { columns: ['note'], rows: [['own']], truncated: false, elapsedMs: 1 })
  const foreign = executions.create({ conversationId: 'owner-b', connectionId: 'db-b', operation: 'query' })
  const service = { storageDegraded: false }
  const listed = await apiCall(service, executions, 'owner-a', { action: 'execution-list' })
  assert.deepEqual(listed.body.items.map(row => row.executionId), [own.executionId])
  assert.equal((await apiCall(service, executions, 'owner-a', { action: 'execution-get', executionId: foreign.executionId })).status, 404)
  assert.equal((await apiCall(service, executions, 'owner-a', { action: 'execution-cancel', executionId: foreign.executionId })).status, 404)
  assert.equal(executions.get(foreign.executionId).status, 'preparing')
  const waited = await apiCall(service, executions, 'owner-a', { action: 'execution-wait', revision: -1 })
  assert.deepEqual(waited.body.items.map(row => row.executionId), [own.executionId])
  await executions.dispose()
})
}

// ---- ai-import-boundary.test.mjs ----
{
/**
 * AI 导入边界：元数据目标、凭据字段与环境标签在导入登记前一律拒绝。
 *
 * 行为覆盖用例；行为断言保持不变。
 */

test('rejects metadata targets, credential fields and environment labels before import', () => {
  const invalid = validateAiImportConnections([
    { name: 'bad', dialect: 'mysql', host: 'metadata.google.internal', port: 3306, database: 'app', username: 'reader' },
    { name: 'creds', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', username: 'reader', password: 'secret' },
    { name: 'labelled', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', username: 'reader', environment: 'sit' },
  ])
  assert.equal(invalid.ok, false)
  assert.equal(invalid.errors.length, 3)
  assert.equal(invalid.errors[0].field, 'host')
  assert.equal(invalid.errors[1].field, 'password')
  // 环境标签是写权限闸门，AI 导入不能自带标签；连接登记后固定 unset。
  assert.equal(invalid.errors[2].field, 'environment')
  const valid = validateAiImportConnections([{ name: 'ok', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', username: 'reader' }])
  assert.equal(valid.ok, true)
})
}
