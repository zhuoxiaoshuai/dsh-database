import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mapNavicatGroups, mapNavicatQueries, mapNavicatRows, NAVICAT_QUERY_LIMIT, normalizeNavicatScan } from '../../../src/shared/navicat.ts'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { readNavicatQueryRows } from '../../../src/host/navicat-scan.ts'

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
