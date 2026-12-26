import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mapNavicatGroups, mapNavicatQueries, mapNavicatRows, NAVICAT_QUERY_LIMIT, normalizeNavicatScan } from '../../../src/shared/navicat.ts'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { readNavicatQueryRows } from '../../../src/host/navicat-scan.ts'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { Worker } from 'node:worker_threads'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'
import { workbenchEditorViews } from '../../../src/host/workbench-editors.ts'
import { publicConnection, SavedDatabaseConnections } from '../../../src/host/saved-connections.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { legacySharedQueryDocument, sanitizeConnectionWorkbench } from '../../../src/shared/workbench.ts'

// ---- navicat-import.test.mjs ----
{
test('should 映射 MySQL 主机端口与账号 when 注册表行有效', () => {
  const { items, skipped } = mapNavicatRows([{
    product: 'mysql', name: '本地', host: '127.0.0.1', port: 3306, username: 'root', database: '',
  }])
  assert.deepEqual(skipped, [])
  assert.deepEqual(items, [{
    name: '本地', dialect: 'mysql', host: '127.0.0.1', port: 3306, username: 'root', database: '', sourceKey: 'mysql:name:本地',
  }])
})

test('should 优先 Service Name 再退 SID when 映射 Oracle', () => {
  const service = mapNavicatRows([{ product: 'oracle', name: 'svc', host: '10.0.0.1', port: 1521, username: 'app', serviceName: 'ORCLPDB1', sid: 'ORCL' }])
  assert.equal(service.items[0].database, 'ORCLPDB1')
  assert.equal(service.items[0].oracleMode, 'service')
  const sid = mapNavicatRows([{ product: 'oracle', name: 'sid', host: '10.0.0.1', port: 1521, username: 'app', sid: 'ORCL' }])
  assert.equal(sid.items[0].database, 'ORCL')
  assert.equal(sid.items[0].oracleMode, 'sid')
})

test('should 跳过主机为空或端口非法的行 when 扫描结果不完整', () => {
  const { items, skipped } = mapNavicatRows([
    { product: 'mysql', name: '无主机', host: '  ', port: 3306, username: 'root' },
    { product: 'mysql', name: '坏端口', host: 'db.local', port: 'abc', username: 'root' },
    { product: 'mysql', name: '越界端口', host: 'db.local', port: 70000, username: 'root' },
    { product: 'mysql', name: '正常', host: 'db.local', port: '3306', username: 'root' },
  ])
  assert.deepEqual(items.map(item => item.name), ['正常'])
  assert.deepEqual(skipped.map(item => item.name), ['无主机', '坏端口', '越界端口'])
  assert.ok(skipped.every(item => item.reason === 'invalid'))
})

test('should 标记不支持的数据源 when 产品键不在映射表', () => {
  const { items, skipped } = mapNavicatRows([{ product: 'postgres', name: 'pg', host: 'db.local', port: 5432, username: 'app' }])
  assert.deepEqual(items, [])
  assert.deepEqual(skipped, [{ name: 'pg', reason: 'unsupported', message: '插件不支持这个 Navicat 连接类型。' }])
})

test('should 按方言主机端口账号库名去重 when 出现重复连接', () => {
  const { items, skipped } = mapNavicatRows([
    { product: 'mysql', name: 'A', host: 'DB.local', port: 3306, username: 'root', database: 'app' },
    { product: 'mysql', name: 'B', host: 'db.local', port: '3306', username: 'root', database: 'app' },
  ])
  assert.deepEqual(items.map(item => item.name), ['A'])
  assert.equal(skipped[0].name, 'B')
  assert.equal(skipped[0].message, '与本次扫描到的另一条连接重复。')
})

test('should 不向候选项透出任何凭据 when 原始行夹带密码字段', () => {
  const secret = 'A26C4BB8258A'
  const { items } = mapNavicatRows([{
    product: 'mysql', name: '凭据', host: 'db.local', port: 3306, username: 'root', Pwd: secret, password: secret, SSH_Password: secret,
  }])
  assert.equal(items.length, 1)
  assert.ok(!JSON.stringify(items).includes(secret))
  assert.ok(!('password' in items[0]))
})

test('should 截断超长名称 when 名称超过 80 字符', () => {
  const { items } = mapNavicatRows([{ product: 'mysql', name: '长'.repeat(120), host: 'db.local', port: 3306, username: 'root' }])
  assert.equal(items[0].name.length, 80)
})

test('should 返回空结果 when 扫描值不是数组', () => {
  for (const value of [undefined, null, '', {}, 42]) assert.deepEqual(mapNavicatRows(value), { items: [], skipped: [] })
})

test('should 去除 BOM 并映射连接坐标 when 查询文件有效', () => {
  const { queries, skipped } = mapNavicatQueries([{
    connectionName: '本地', dialect: 'mysql', schema: 'app', name: '订单汇总',
    sql: '\uFEFFselect id from orders', host: '127.0.0.1', port: 3306, username: 'root',
  }])
  assert.deepEqual(skipped, [])
  assert.deepEqual(queries, [{
    connectionName: '本地', dialect: 'mysql', schema: 'app', name: '订单汇总',
    sql: 'select id from orders', host: '127.0.0.1', port: 3306, username: 'root',
  }])
})

test('should 跳过空内容与超长查询 when 查询文件不合法', () => {
  const { queries, skipped } = mapNavicatQueries([
    { connectionName: 'a', dialect: 'mysql', name: '空', sql: '   ' },
    { connectionName: 'a', dialect: 'mysql', name: '超长', sql: 'x'.repeat(32769) },
    { connectionName: 'a', dialect: 'sqlite', name: '不支持', sql: 'select 1' },
  ])
  assert.deepEqual(queries, [])
  assert.deepEqual(skipped.map(item => item.name), ['空', '超长', '不支持'])
})

test('should 按连接库名与正文去重并限制条数 when 查询重复', () => {
  const duplicate = { connectionName: 'a', dialect: 'mysql', schema: 'app', name: 'q', sql: 'select 1' }
  const { queries, skipped } = mapNavicatQueries([duplicate, { ...duplicate }])
  assert.equal(queries.length, 1)
  assert.equal(skipped.length, 1)
  const many = Array.from({ length: NAVICAT_QUERY_LIMIT + 2 }, (_, index) => ({
    connectionName: 'a', dialect: 'mysql', schema: 'app', name: `q${index}`, sql: `select ${index}`,
  }))
  const capped = mapNavicatQueries(many)
  assert.equal(capped.queries.length, NAVICAT_QUERY_LIMIT)
  assert.equal(capped.skipped.length, 2)
})

test('should 按 UTF-8 字节限制单条查询 when 中文或 emoji 接近边界', () => {
  const { queries, skipped } = mapNavicatQueries([
    { connectionName: 'a', dialect: 'mysql', name: '中文边界', sql: '中'.repeat(10922) },
    { connectionName: 'a', dialect: 'mysql', name: '中文超限', sql: '中'.repeat(10923) },
    { connectionName: 'a', dialect: 'mysql', name: 'emoji 边界', sql: '😀'.repeat(8192) },
    { connectionName: 'a', dialect: 'mysql', name: 'emoji 超限', sql: '😀'.repeat(8193) },
    { connectionName: 'a', dialect: 'mysql', name: 'ASCII 边界', sql: 'x'.repeat(32768) },
  ])
  assert.deepEqual(queries.map(item => item.name), ['中文边界', 'emoji 边界', 'ASCII 边界'])
  assert.deepEqual(skipped.map(item => item.name), ['中文超限', 'emoji 超限'])
  assert.ok(skipped.every(item => /32 KB/.test(item.message)))
})

test('should 按 UTF-8 字节限制查询总量 when 多条多字节查询接近 256 KiB', () => {
  const sql = `${'中'.repeat(10922)}xx`
  assert.equal(Buffer.byteLength(sql, 'utf8'), 32768)
  const rows = Array.from({ length: 8 }, (_, index) => ({
    connectionName: 'a', dialect: 'mysql', name: `边界 ${index}`, sql,
  }))
  rows.push({ connectionName: 'a', dialect: 'mysql', name: '超出一字节', sql: 'x' })
  const { queries, skipped } = mapNavicatQueries(rows)
  assert.equal(queries.length, 8)
  assert.deepEqual(skipped.map(item => item.name), ['超出一字节'])
  assert.match(skipped[0].message, /总量超过上限/)
})

test('should 还原分组路径 when 读取 vgroup.json', () => {
  const { groups, members } = mapNavicatGroups({
    vgroups: [
      { vgroup_name: '本地', items: [{ name: '本地', type: 'CONNECTION', server_type: 'MYSQL' }] },
      { vgroup_name: '其它', items: [
        { name: '192.168.1.19', type: 'CONNECTION', server_type: 'MYSQL' },
        { name: 'langchain', type: 'CONNECTION', server_type: 'PGSQL' },
      ] },
      { vgroup_name: '空的', items: [] },
    ],
  })
  assert.deepEqual(groups.map(group => group.path), ['本地', '其它'])
  assert.deepEqual(members.map(member => `${member.dialect}:${member.connectionName}`), ['mysql:本地', 'mysql:192.168.1.19'])
})

test('should 还原嵌套分组 when vgroup 内引用子组', () => {
  const { groups } = mapNavicatGroups({
    vgroups: [
      { vgroup_name: '父', items: [{ name: '子', type: 'VGROUP' }] },
      { vgroup_name: '子', items: [{ name: 'conn', type: 'CONNECTION', server_type: 'ORACLE' }] },
    ],
  })
  assert.deepEqual(groups.map(group => group.path), ['父', '父/子'])
  assert.equal(groups[1].parentKey, 'group:父')
})

test('should 读取 Oracle 服务名 when Navicat 存在 InitialDatabase 或 TNS', () => {
  const { items } = mapNavicatRows([
    { product: 'oracle', name: 'ora1', host: '10.0.0.1', port: 1521, username: 'scott', initialDatabase: 'ORCLPDB1', oraServiceNameType: 'Snservicename' },
    { product: 'oracle', name: 'ora2', host: '10.0.0.2', port: 1521, username: 'scott', sid: 'ORCL', oraServiceNameType: 'Snsid' },
    { product: 'oracle', name: 'ora3', host: '10.0.0.3', port: 1521, username: 'scott', database: '//10.0.0.3:1521/EASY' },
  ])
  assert.deepEqual(items.map(item => item.database), ['ORCLPDB1', 'ORCL', 'EASY'])
  assert.deepEqual(items.map(item => item.oracleMode), ['service', 'sid', 'service'])
})

test('should 按分组创建文件夹并落位 when 导入连接', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'navicat-folder-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const base = { name: 'navicat-conn', dialect: 'mysql', host: 'db.test', port: 3306, username: 'root', database: '', sourceKey: 'mysql:100', environment: 'unset', groupPath: '其它/子组' }
  const first = await service.syncNavicat([base])
  assert.equal(first.foldersCreated, 2)
  const snapshot = service.snapshot()
  assert.deepEqual(snapshot.folders.map(folder => folder.name), ['其它', '子组'])
  const parent = snapshot.folders.find(folder => folder.name === '其它')
  const child = snapshot.folders.find(folder => folder.name === '子组')
  assert.equal(child.parentId, parent.id)
  assert.equal(snapshot.connections[0].folderId, child.id)
  const again = await service.syncNavicat([base])
  assert.equal(again.foldersCreated, 0)
  assert.equal(again.unchanged, 1)
})

test('should 新增版本 when 重复导入的查询内容变化', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'navicat-query-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const [connection] = (await service.syncNavicat([{
    name: 'navicat-conn', dialect: 'mysql', host: 'db.test', port: 3306, username: 'root', database: '', sourceKey: 'mysql:100',
  }])).created
  const item = {
    connectionName: 'navicat-conn', dialect: 'mysql', host: 'db.test', port: 3306, username: 'root',
    schema: 'app', name: '查询A', sql: 'select id from t', sourceKey: 'mysql:100|app/查询A.sql',
  }
  const first = await service.importQueries([item])
  assert.deepEqual(first.skipped, [])
  assert.equal(first.imported.length, 1)
  assert.equal(first.imported[0].name, '查询A')
  assert.equal(first.imported[0].merged, false)
  assert.equal(first.imported[0].version, 1)
  const list = await service.handleTemplate({ connectionId: connection.id, action: 'template-search', query: '查询A' })
  assert.equal(list.items.length, 1)
  assert.equal(list.items[0].schema, 'app')
  // 内容未变：不改版本。
  const same = await service.importQueries([item])
  assert.deepEqual(same.imported, [])
  assert.equal(same.unchanged.length, 1)
  // 内容变化：新增版本，旧版本保留。
  const changed = await service.importQueries([{ ...item, sql: 'select id, name from t' }])
  assert.equal(changed.imported.length, 1)
  assert.equal(changed.imported[0].version, 2)
  const after = await service.handleTemplate({ connectionId: connection.id, action: 'template-search', query: '查询A' })
  assert.equal(after.items[0].version, 2)
})

test('should 原地更新连接 when 重复导入且配置变化', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'navicat-sync-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const base = { name: 'navicat-conn', dialect: 'mysql', host: 'db.test', port: 3306, username: 'root', database: '', sourceKey: 'mysql:100', environment: 'unset' }
  const first = await service.syncNavicat([base])
  assert.equal(first.created.length, 1)
  const id = first.created[0].id
  const again = await service.syncNavicat([base])
  assert.equal(again.created.length, 0)
  assert.equal(again.unchanged, 1)
  const moved = await service.syncNavicat([{ ...base, host: 'db2.test', name: 'navicat-2' }])
  assert.equal(moved.updated.length, 1)
  const row = service.snapshot().connections.find(item => item.id === id)
  assert.equal(row.settings.host, 'db2.test')
  assert.equal(row.name, 'navicat-2')
  assert.equal(row.hasPassword, false)
})

test('should 标记冲突 when 插件内已手改过连接', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'navicat-conflict-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const base = { name: 'navicat-conn', dialect: 'mysql', host: 'db.test', port: 3306, username: 'root', database: '', sourceKey: 'mysql:100', environment: 'unset' }
  await service.syncNavicat([base])
  // 把上次导入指纹改成过期值，模拟插件内已另有改动。
  const mappingPath = join(directory, 'navicat-sources.json')
  const mapping = JSON.parse(readFileSync(mappingPath, 'utf8'))
  mapping.connections['mysql:100'].fingerprint = 'stale'
  writeFileSync(mappingPath, JSON.stringify(mapping))
  const moved = await service.syncNavicat([{ ...base, host: 'db2.test' }])
  assert.equal(moved.updated.length, 0)
  assert.equal(moved.skipped[0].reason, 'conflict')
})

test('should 不中断其余连接 when 单条配置无效', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'navicat-invalid-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const result = await service.syncNavicat([
    { name: '可用', dialect: 'mysql', host: 'db.test', port: 3306, username: 'root', database: '', sourceKey: 'mysql:1', environment: 'unset' },
    { name: '坏 Oracle', dialect: 'oracle', host: 'ora.test', port: 1521, username: 'app', database: '', sourceKey: 'oracle:2', environment: 'unset' },
  ])
  assert.equal(result.created.length, 1)
  assert.equal(result.created[0].name, '可用')
  assert.equal(result.skipped.length, 1)
  assert.match(result.skipped[0].message, /Service Name 或 SID/)
})

test('should 跳过查询 when 对应连接不存在', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'navicat-query-miss-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const result = await service.importQueries([{
    connectionName: '不存在', dialect: 'mysql', host: 'missing.test', port: 3306, username: 'root', name: 'q', sql: 'select 1',
  }])
  assert.deepEqual(result.imported, [])
  assert.match(result.skipped[0].message, /未找到/)
})

test('should 兼容旧宿主 when 扫描结果缺少查询字段', () => {
  const value = normalizeNavicatScan({ platform: 'win32', supported: true, items: [], skipped: [], message: '旧回执' })
  assert.deepEqual(value.queries, [])
  assert.deepEqual(value.querySkipped, [])
  assert.equal(value.message, '旧回执')
  const broken = normalizeNavicatScan({ items: 'not-array', queries: null })
  assert.deepEqual(broken.items, [])
  assert.deepEqual(broken.queries, [])
  assert.equal(broken.supported, false)
})

test('should 读取查询文件并带上连接坐标 when 扫描到 sql 文件', t => {
  const directory = mkdtempSync(join(tmpdir(), 'navicat-query-file-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'orders.sql')
  writeFileSync(file, 'select id from orders')
  const connections = [{ name: 'a', dialect: 'mysql', host: 'db.test', port: 3306, username: 'root', database: '' }]
  const hit = readNavicatQueryRows([{ dialect: 'mysql', connectionName: 'a', schema: 'app', name: 'orders', path: file }], connections)
  assert.equal(hit.rows.length, 1)
  assert.equal(hit.rows[0].sql, 'select id from orders')
  assert.equal(hit.rows[0].host, 'db.test')
  assert.equal(hit.rows[0].port, 3306)
  const miss = readNavicatQueryRows([{ dialect: 'mysql', connectionName: 'b', name: 'orders', path: file }], connections)
  assert.deepEqual(miss.rows, [])
  assert.match(miss.skipped[0].message, /未在 Navicat 当前连接/)
})
}

// ---- shared-query-document-source.test.mjs ----
{
async function fixture(t) {
  const directory = temporaryDirectory(t, 'shared-query-doc-')
  const marker = join(directory, 'dispatch.jsonl')
  const executions = new ExecutionStore(directory)
  let worker
  const service = new ConnectionService(() => true, directory, undefined, undefined, executions, undefined,
    () => { worker = new Worker(new URL('../../fixtures/sql-operation-worker.mjs', import.meta.url), { workerData: { marker } }); return worker })
  t.after(async () => { await service.dispose(); await executions.dispose() })
  const connection = await service.open(connectionInput(), false)
  return { service, executions, directory, connection, worker: () => worker }
}

const toolExecution = owner => ({ callId: 'call-1', rootCallId: 'root-1', agent: { session: { id: owner } }, signal: new AbortController().signal })

/** 直接种一条执行记录：只用来刻画 lastRun 的匹配/可见性规则，生产侧仍从执行记录现算。 */
function seedQueryRun(f, owner, document, patch = {}) {
  const record = f.executions.create({
    conversationId: owner,
    callId: 'seed-call-1',
    rootCallId: 'seed-root-1',
    connectionId: f.connection.id,
    generation: f.connection.generation,
    schema: document.context.schema || '',
    operation: 'database_execute_sql',
    sql: document.text,
    documentText: document.text,
    queryRevision: document.revision,
    type: 'query',
    ...patch,
  })
  f.executions.complete(record.executionId, 'succeeded', undefined, { columns: ['id'], rows: [['1']], truncated: false, elapsedMs: 3 })
  return f.executions.get(record.executionId, true)
}

test('已修复：lastRun 现在来自执行记录，getSharedQuery、公共投影与编辑器视图完全同源', async t => {
  const f = await fixture(t)
  f.service.updateSharedQuery(f.connection.id, { sql: 'SELECT id FROM records', schema: 'app' }, 'system',
    f.service.getExecutionDocument(f.connection.id).revision)
  await f.service.runSharedQuery({ connectionId: f.connection.id, generation: f.connection.generation, schema: 'app',
    sql: 'SELECT id FROM records', revision: f.service.getSharedQuery(f.connection.id).revision, initiator: 'ai', purpose: 'result' })
  const document = f.service.getExecutionDocument(f.connection.id)
  assert.equal(document.text, 'SELECT id FROM records')
  const query = f.service.getSharedQuery(f.connection.id)
  assert.equal(query.lastRun?.rowCount, 1, 'getSharedQuery 的 lastRun 由执行记录算出')
  const snapshot = f.service.snapshot()
  const workbench = snapshot.connections.find(item => item.id === f.connection.id)?.workbench
  assert.equal(workbench?.aiDocument?.text, document.text, 'aiDocument 是权威文档')
  assert.deepEqual(workbench?.sharedQuery?.lastRun, query.lastRun, '已修复，lastRun 现在来自执行记录：公共投影的 lastRun 与 getSharedQuery 同源')
  const view = workbenchEditorViews(snapshot).find(item => item.connectionId === f.connection.id)
  assert.deepEqual(view?.lastRun, query.lastRun, '已修复，lastRun 现在来自执行记录：编辑器视图的 lastRun 与 getSharedQuery 完全一致')
  for (const field of ['columns', 'rowCount', 'elapsedMs', 'message', 'at']) {
    assert.deepEqual(view?.lastRun?.[field], query.lastRun?.[field], `已修复，lastRun 现在来自执行记录：lastRun.${field} 与 getSharedQuery 完全一致`)
  }
  assert.equal(view?.aiQuery?.sql, document.text)
  const tools = new Map()
  registerV2CandidateTools({ tools: { register(tool) { tools.set(tool.name, tool) } } }, f.service, f.executions, () => true)
  const collab = JSON.parse(await tools.get('db_editor').execute({ scope: 'tabs' }, toolExecution('owner')))
  // 工具输出是 JSON 文本，undefined 字段不出现；比较 JSON 规范化后的同源值。
  const json = value => JSON.parse(JSON.stringify(value))
  assert.deepEqual(json(collab.items.find(item => item.connectionId === f.connection.id)?.lastRun), json(query.lastRun),
    '已修复，lastRun 现在来自执行记录：execute_sql scope=tabs 的编辑器视图同源')
})

test('已修复：无执行记录时 lastRun 仍为 undefined，不出现空对象', async t => {
  const f = await fixture(t)
  f.service.updateSharedQuery(f.connection.id, { sql: 'SELECT id FROM records', schema: 'app' }, 'system',
    f.service.getExecutionDocument(f.connection.id).revision)
  const query = f.service.getSharedQuery(f.connection.id)
  assert.equal(query.lastRun, undefined, '没有执行记录时 getSharedQuery 没有 lastRun')
  assert.equal(query.lastExecutionId, undefined)
  const snapshot = f.service.snapshot()
  const workbench = snapshot.connections.find(item => item.id === f.connection.id)?.workbench
  assert.equal(Object.hasOwn(workbench?.sharedQuery || {}, 'lastRun'), false, '无执行记录时公共投影不含 lastRun 字段（字段不存在，不是 undefined 值）')
  const view = workbenchEditorViews(snapshot).find(item => item.connectionId === f.connection.id)
  assert.deepEqual(view?.lastRun, undefined, '已修复，lastRun 现在来自执行记录：没有执行记录时编辑器视图的 lastRun 仍是 undefined，不许出现空对象')
  assert.deepEqual(view?.lastRun, query.lastRun, '已修复，lastRun 现在来自执行记录：与 getSharedQuery 一致')
})

test('已修复：lastRun 的用户可见性规则与 getSharedQuery 一致（用户接管后 AI 记录不算）', async t => {
  const f = await fixture(t)
  const id = f.connection.id
  const viewOf = () => workbenchEditorViews(f.service.snapshot()).find(item => item.connectionId === id)
  f.service.updateSharedQuery(id, { sql: 'SELECT id FROM records', schema: 'app' }, 'system',
    f.service.getExecutionDocument(id).revision)
  await f.service.runSharedQuery({ connectionId: id, generation: f.connection.generation, schema: 'app',
    sql: 'SELECT id FROM records', revision: f.service.getSharedQuery(id).revision, initiator: 'ai', purpose: 'result' })
  const aiRun = f.service.getSharedQuery(id)
  assert.equal(aiRun.lastRun?.rowCount, 1, 'AI 执行产生 lastRun')
  assert.deepEqual(viewOf()?.lastRun, aiRun.lastRun, '已修复，lastRun 现在来自执行记录：AI 执行后编辑器视图同源')
  f.service.controlExecutionDocument(id, 'user', 'user-takeover', undefined, aiRun.revision)
  const document = f.service.getExecutionDocument(id)
  assert.equal(document.controller, 'user')
  // 一条 revision/text/schema 都匹配、只有 initiator=ai 的记录：用户接管后不得计入 lastRun。
  const hidden = seedQueryRun(f, 'owner', document, { initiator: 'ai' })
  const taken = f.service.getSharedQuery(id)
  assert.equal(taken.lastRun, undefined, "initiator='ai' 且 controller='user' 的执行记录不算 lastRun")
  assert.deepEqual(viewOf()?.lastRun, taken.lastRun, '已修复，lastRun 现在来自执行记录：可见性规则与 getSharedQuery 一致')
  // 用户自己的执行仍计入，且结果摘要同源。
  const visible = seedQueryRun(f, 'owner', document, { initiator: 'user', callId: 'seed-user' })
  const userRun = f.service.getSharedQuery(id)
  assert.equal(userRun.lastRun?.executionId, visible.executionId, "initiator='user' 的执行记录计入 lastRun")
  assert.equal(userRun.lastRun?.executionId !== hidden.executionId, true, '计入的是用户执行记录')
  assert.deepEqual(userRun.lastRun?.columns, ['id'])
  assert.equal(userRun.lastRun?.elapsedMs, 3)
  assert.deepEqual(viewOf()?.lastRun, userRun.lastRun, '已修复，lastRun 现在来自执行记录：编辑器视图与 getSharedQuery 完全一致')
})

test('刻画：旧持久化 sharedQuery.lastRun 在迁移为 aiDocument 时丢弃，编辑器视图取不到', async t => {
  const directory = temporaryDirectory(t, 'shared-query-doc-legacy-')
  const id = 'legacy-conn'
  new SavedDatabaseConnections(directory).save({
    connections: [{ id, settings: connectionInput() }],
  })
  mkdirSync(join(directory, 'conversation-workbenches'), { recursive: true })
  writeFileSync(join(directory, 'conversation-workbenches', 'legacy.json'), JSON.stringify({ version: 2, workbenches: { [id]: { sharedQuery: {
    sql: 'SELECT 1', schema: 'app', controller: 'ai', revision: 7,
    lastRun: { columns: ['id'], rowCount: 1, truncated: false, elapsedMs: 3, at: '2026-10-26' },
  } } } }))
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const snapshot = service.snapshot()
  const workbench = snapshot.connections.find(item => item.id === id)?.workbench
  assert.equal(workbench?.aiDocument?.text, 'SELECT 1', '旧 SharedQuery 迁移为 aiDocument')
  assert.equal(workbench?.aiDocument?.revision, 7)
  assert.equal(Object.hasOwn(workbench?.sharedQuery || {}, 'lastRun'), false, '迁移丢弃的旧 lastRun 不回流：无执行记录时公共投影不含 lastRun 字段')
  const view = workbenchEditorViews(snapshot).find(item => item.connectionId === id)
  assert.equal(view?.lastRun, undefined, '已修复，lastRun 现在来自执行记录：旧 lastRun 随迁移丢弃，没有执行记录时编辑器视图仍取不到')
  assert.deepEqual(view?.aiQuery, { sql: 'SELECT 1', controller: 'ai', revision: 7 })
})

test('刻画：db_editor 与编辑器视图的 controller/revision 与执行文档一致', async t => {
  const f = await fixture(t)
  f.service.updateSharedQuery(f.connection.id, { sql: 'SELECT 2', schema: 'app' }, 'user',
    f.service.getExecutionDocument(f.connection.id).revision)
  const document = f.service.getExecutionDocument(f.connection.id)
  assert.equal(document.controller, 'user')
  const tools = new Map()
  registerV2CandidateTools({ tools: { register(tool) { tools.set(tool.name, tool) } } }, f.service, f.executions, () => true)
  const current = JSON.parse(await tools.get('db_editor').execute({ connectionId: f.connection.id }, toolExecution('owner')))
  assert.equal(current.controller, document.controller)
  assert.equal(current.revision, document.revision)
  const view = workbenchEditorViews(f.service.snapshot()).find(item => item.connectionId === f.connection.id)
  assert.deepEqual(view.aiQuery, { sql: document.text, controller: document.controller, revision: document.revision })
  assert.equal(view.schema, 'app')
})

test('刻画：非 SQL 文档不进入编辑器视图的 aiQuery', () => {
  const views = workbenchEditorViews({ connections: [{ id: 'r1', name: 'cache', dialect: 'redis', environment: 'sit', database: '0', version: '', live: true,
    workbench: { aiDocument: { sourceId: 'redis', text: 'GET k', context: { database: '0' }, revision: 2, controller: 'ai' } } }], passwordStorage: false })
  assert.deepEqual(views, [], 'redis 文档没有 aiQuery，也不进编辑器视图')
})

test('刻画：公共投影的 schema 与文档 context.schema 一致（含空串）', () => {
  const row = { id: 'c1', settings: connectionInput(), desiredState: 'offline' }
  for (const context of [{ schema: 'app' }, { schema: '' }, {}]) {
    const projected = publicConnection(row, undefined, { aiDocument: { sourceId: 'mysql', text: 'SELECT 1', context, revision: 1, controller: 'ai' } })
    assert.equal(projected.workbench?.sharedQuery?.schema, context.schema || '')
    assert.equal(projected.workbench?.sharedQuery?.schema || '', projected.workbench?.aiDocument?.context.schema || '')
  }
})
}

// ---- shared-query-migration.test.mjs ----
{
/**
 * 架构 7 Phase 1：封死三代共享模型的迁移完整性。
 * 内部真相已是 aiDocument；本测试证明三种存量形态（仅 sharedQuery / 仅 aiCollab / 两者并存）
 * 都能无损迁移成 aiDocument，且回写后二次加载幂等。Phase 2/3 的删除以本测试为前置门槛。
 */

test('should 无损投影 legacy SharedQuery when 迁移成执行文档', () => {
  const workbench = { sharedQuery: { sql: 'SELECT 1', schema: 'hr', revision: 5, controller: 'user', controllerReason: '手动接管' } }
  const doc = legacySharedQueryDocument(workbench, 'mysql', 'app')
  assert.deepEqual(doc, { sourceId: 'mysql', text: 'SELECT 1', context: { schema: 'hr' }, revision: 5, controller: 'user', controllerReason: '手动接管' })
  // schema 缺省回落到连接库名。
  const fallback = legacySharedQueryDocument({ sharedQuery: { sql: 'SELECT 2', revision: 1, controller: 'ai' } }, 'mysql', 'app')
  assert.deepEqual(fallback.context, { schema: 'app' })
  assert.equal(legacySharedQueryDocument(undefined, 'mysql', 'app'), undefined)
  assert.equal(legacySharedQueryDocument({}, 'mysql', 'app'), undefined)
})

test('should 归一三种存量形态 when 清洗工作区', () => {
  const onlyShared = sanitizeConnectionWorkbench({ sharedQuery: { sql: 'SELECT 1', controller: 'user', revision: 3 } })
  assert.equal(onlyShared.sharedQuery.sql, 'SELECT 1')
  assert.equal(onlyShared.aiDocument, undefined)

  const onlyCollab = sanitizeConnectionWorkbench({ aiCollab: { sql: 'SELECT 2', lastRun: { rowCount: 1 } } })
  assert.equal(onlyCollab.sharedQuery.sql, 'SELECT 2')
  assert.equal(onlyCollab.sharedQuery.controller, 'ai')
  assert.equal(onlyCollab.sharedQuery.revision, 1)

  const both = sanitizeConnectionWorkbench({ sharedQuery: { sql: 'SELECT 3', revision: 5 }, aiCollab: { sql: 'IGNORED' } })
  assert.equal(both.sharedQuery.sql, 'SELECT 3', '两者并存时 sharedQuery 优先')
  assert.equal(both.sharedQuery.revision, 5)
})

test('should 迁移并幂等回写 when 快照读取存量布局', async t => {
  const directory = temporaryDirectory(t, 'shared-query-migration-')
  const service = new ConnectionService(() => true, directory)
  t.after(async () => { await service.dispose() })
  const created = service.importConnections([
    connectionInput({ password: '', name: '仅shared', host: 'a.test' }),
    connectionInput({ password: '', name: '仅collab', host: 'b.test' }),
    connectionInput({ password: '', name: '两者', host: 'c.test' }),
  ]).created
  const [idShared, idCollab, idBoth] = created.map(c => c.id)
  // 直接种存量布局：无 aiDocument，只有 legacy 字段。
  writeFileSync(join(directory, 'workspace-workbench.json'), JSON.stringify({
    version: 2,
    workbenches: {
      [idShared]: { sharedQuery: { sql: 'SELECT 1', schema: 'hr', revision: 4, controller: 'user' } },
      [idCollab]: { aiCollab: { sql: 'SELECT 2', lastRun: { rowCount: 2 } } },
      [idBoth]: { sharedQuery: { sql: 'SELECT 3', revision: 6 }, aiCollab: { sql: 'IGNORED' } },
    },
  }))

  const snapshot = service.snapshot()
  const byId = new Map(snapshot.connections.map(c => [c.id, c]))
  assert.equal(byId.get(idShared).workbench.aiDocument.text, 'SELECT 1')
  assert.deepEqual(byId.get(idShared).workbench.aiDocument.context, { schema: 'hr' })
  assert.equal(byId.get(idShared).workbench.aiDocument.revision, 4)
  assert.equal(byId.get(idCollab).workbench.aiDocument.text, 'SELECT 2')
  assert.equal(byId.get(idBoth).workbench.aiDocument.text, 'SELECT 3')
  assert.equal(byId.get(idBoth).workbench.aiDocument.revision, 6)
  // 权威文档落盘后 legacy sharedQuery 被剥离（公共投影仍保留兼容 sharedQuery，属 Phase 3 收敛目标）。
  for (const id of [idShared, idCollab, idBoth]) {
    assert.equal(service.getExecutionDocument(id).text, byId.get(id).workbench.aiDocument.text)
  }
  const persisted = JSON.parse(readFileSync(join(directory, 'workspace-workbench.json'), 'utf8'))
  for (const id of [idShared, idCollab, idBoth]) {
    assert.ok(persisted.workbenches[id].aiDocument, 'aiDocument 已回写')
    assert.equal(persisted.workbenches[id].sharedQuery, undefined, '回写后 legacy 字段被剥离')
  }

  // 二次加载幂等：新服务读同一文件，文档不变、不再触发迁移。
  const again = new ConnectionService(() => true, directory)
  t.after(async () => { await again.dispose() })
  const second = again.snapshot()
  const secondById = new Map(second.connections.map(c => [c.id, c]))
  for (const id of [idShared, idCollab, idBoth]) {
    assert.deepEqual(secondById.get(id).workbench.aiDocument, byId.get(id).workbench.aiDocument, '二次加载幂等')
  }
})
}
