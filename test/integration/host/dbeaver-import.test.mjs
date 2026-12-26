import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mapDbeaverDataSources } from '../../../src/shared/dbeaver.ts'
import { reconcileNavicatScan } from '../../../src/host/connection-import.ts'
import { scanDbeaverWorkspace } from '../../../src/host/dbeaver-scan.ts'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'

function datasources(connections, folders) {
  return { folders, connections }
}

function emptyLookup() {
  return { templateGet: () => undefined, queryEntry: () => undefined }
}

test('dbeaver 映射：合法 MySQL 连接保留名称、地址、账号与稳定标识', () => {
  const { items, skipped } = mapDbeaverDataSources(datasources({
    'conn-1': { provider: 'mysql', name: '订单库', configuration: { host: 'db.test', port: '3307', user: 'app', database: 'orders' } },
  }))
  assert.deepEqual(skipped, [])
  assert.equal(items.length, 1)
  assert.equal(items[0].name, '订单库')
  assert.equal(items[0].dialect, 'mysql')
  assert.equal(items[0].host, 'db.test')
  assert.equal(items[0].port, 3307)
  assert.equal(items[0].username, 'app')
  assert.equal(items[0].database, 'orders')
  assert.equal(items[0].sourceKey, 'dbeaver:conn-1')
})

test('dbeaver 映射：配置缺端口时按方言取默认端口', () => {
  const { items } = mapDbeaverDataSources(datasources({
    m: { provider: 'mysql', name: 'm', configuration: { host: 'm.test', user: 'root' } },
    p: { provider: 'postgresql', name: 'p', configuration: { host: 'p.test', user: 'app', database: 'app' } },
    s: { provider: 'sqlserver', name: 's', configuration: { host: 's.test', user: 'sa', database: 'master' } },
  }))
  assert.deepEqual(items.map(item => [item.dialect, item.port]), [['mysql', 3306], ['postgresql', 5432], ['sqlserver', 1433]])
})

test('dbeaver 映射：缺 host 时从 url 取地址且不回填口令', () => {
  const secret = 'S3cretUrlPw'
  const { items, skipped } = mapDbeaverDataSources(datasources({
    pg: { provider: 'postgresql', name: 'pg', configuration: { url: `jdbc:postgresql://app:${secret}@pg.test:5433/appdb?sslmode=require` } },
  }))
  assert.deepEqual(skipped, [])
  assert.equal(items.length, 1)
  assert.equal(items[0].host, 'pg.test')
  assert.equal(items[0].port, 5433)
  assert.equal(items[0].database, 'appdb')
  assert.equal(items[0].username, 'app')
  assert.ok(!JSON.stringify(items).includes(secret))
})

test('dbeaver 映射：Oracle、SQLite 与未知 provider 记为不支持', () => {
  const { items, skipped } = mapDbeaverDataSources(datasources({
    o: { provider: 'oracle', name: 'ora', configuration: { host: 'ora.test', port: '1521', user: 'app' } },
    l: { provider: 'sqlite', name: 'lite', configuration: { database: 'x.db' } },
    x: { provider: 'clickhouse', name: 'ch', configuration: { host: 'ch.test', user: 'app' } },
  }))
  assert.deepEqual(items, [])
  assert.deepEqual(skipped.map(entry => entry.reason), ['unsupported', 'unsupported', 'unsupported'])
  assert.match(skipped[0].message, /Oracle/)
  assert.match(skipped[1].message, /不支持这个 DBeaver 连接类型/)
})

test('dbeaver 映射：缺主机、坏端口、非 MySQL 缺库名或缺账号记为无效', () => {
  const { items, skipped } = mapDbeaverDataSources(datasources({
    a: { provider: 'mysql', name: '无主机', configuration: { port: '3306', user: 'root' } },
    b: { provider: 'mysql', name: '坏端口', configuration: { host: 'db.test', port: 'abc', user: 'root' } },
    c: { provider: 'postgresql', name: '缺库', configuration: { host: 'pg.test', user: 'app' } },
    d: { provider: 'mysql', name: '缺账号', configuration: { host: 'u.test' } },
  }))
  assert.deepEqual(items, [])
  assert.deepEqual(skipped.map(entry => entry.name), ['无主机', '坏端口', '缺库', '缺账号'])
  assert.ok(skipped.every(entry => entry.reason === 'invalid'))
})

test('dbeaver 映射：同方言同地址同库的重复连接只保留第一条', () => {
  const { items, skipped } = mapDbeaverDataSources(datasources({
    a: { provider: 'mysql', name: 'A', configuration: { host: 'DB.test', port: '3306', user: 'root', database: 'app' } },
    b: { provider: 'mysql', name: 'B', configuration: { host: 'db.test', port: 3306, user: 'root', database: 'app' } },
  }))
  assert.deepEqual(items.map(item => item.name), ['A'])
  assert.equal(skipped.length, 1)
  assert.match(skipped[0].message, /重复/)
})

test('dbeaver 映射：folder 只映射一层分组名', () => {
  const { items } = mapDbeaverDataSources(datasources({
    a: { provider: 'mysql', name: 'A', folder: 'f1', configuration: { host: 'a.test', user: 'root' } },
    b: { provider: 'mysql', name: 'B', folder: '生产/核心', configuration: { host: 'b.test', user: 'root' } },
    c: { provider: 'mysql', name: 'C', configuration: { host: 'c.test', user: 'root' } },
  }, { f1: { name: '研发' } }))
  assert.deepEqual(items.map(item => item.groupPath), ['研发', '生产 核心', undefined])
})

test('dbeaver 映射：原始配置夹带密码或凭据键时不进入候选项', () => {
  const secret = 'A26C4BB8258A'
  const { items } = mapDbeaverDataSources(datasources({
    a: {
      provider: 'mysql', name: '凭据', configuration: { host: 'db.test', user: 'app', password: secret },
      credentials: { password: secret }, 'save-password': true,
    },
  }))
  assert.equal(items.length, 1)
  assert.equal(items[0].username, 'app')
  assert.ok(!JSON.stringify(items).includes(secret))
  assert.ok(!('password' in items[0]))
})

test('dbeaver 映射：非对象输入返回空结果', () => {
  for (const value of [undefined, null, '', 42, [], { connections: [] }]) {
    assert.deepEqual(mapDbeaverDataSources(value), { items: [], skipped: [] })
  }
})

test('dbeaver 扫描：读取多个项目并跳过坏 JSON 文件', t => {
  const root = temporaryDirectory(t, 'dbeaver-ws-')
  mkdirSync(join(root, 'General', '.dbeaver'), { recursive: true })
  mkdirSync(join(root, 'Broken', '.dbeaver'), { recursive: true })
  mkdirSync(join(root, 'Empty', '.dbeaver'), { recursive: true })
  writeFileSync(join(root, 'General', '.dbeaver', 'data-sources.json'), JSON.stringify(datasources({
    a: { provider: 'mysql', name: 'A', configuration: { host: 'a.test', user: 'root' } },
  })))
  mkdirSync(join(root, 'Other', '.dbeaver'), { recursive: true })
  writeFileSync(join(root, 'Other', '.dbeaver', 'data-sources.json'), '\uFEFF' + JSON.stringify(datasources({
    b: { provider: 'postgresql', name: 'B', configuration: { host: 'b.test', user: 'app', database: 'app' } },
  })))
  writeFileSync(join(root, 'Broken', '.dbeaver', 'data-sources.json'), '{not json')
  const scan = scanDbeaverWorkspace(root)
  assert.equal(scan.supported, true)
  assert.deepEqual(scan.items.map(item => item.name), ['A', 'B'])
  assert.equal(scan.skipped.length, 1)
  assert.match(scan.skipped[0].message, /无法解析/)
  assert.equal(scan.message, '找到 2 条连接。')
})

test('dbeaver 扫描：目录不存在或为空返回空列表', t => {
  const root = temporaryDirectory(t, 'dbeaver-empty-')
  const missing = scanDbeaverWorkspace(join(root, 'nope'))
  assert.equal(missing.supported, true)
  assert.deepEqual(missing.items, [])
  assert.equal(missing.message, '没有找到可导入的 DBeaver 连接。')
  const empty = scanDbeaverWorkspace(root)
  assert.deepEqual(empty.items, [])
  assert.equal(empty.message, '没有找到可导入的 DBeaver 连接。')
})

test('dbeaver 扫描：超过 2 MiB 的配置文件不读取', t => {
  const root = temporaryDirectory(t, 'dbeaver-big-')
  mkdirSync(join(root, 'General', '.dbeaver'), { recursive: true })
  writeFileSync(join(root, 'General', '.dbeaver', 'data-sources.json'), 'x'.repeat(2 * 1024 * 1024 + 1))
  const scan = scanDbeaverWorkspace(root)
  assert.deepEqual(scan.items, [])
  assert.equal(scan.skipped.length, 1)
  assert.match(scan.skipped[0].message, /2 MiB/)
})

test('dbeaver 对账：扫描结果标注新增、未变化与源记录隔离', async t => {
  const root = temporaryDirectory(t, 'dbeaver-scan-reconcile-')
  const directory = temporaryDirectory(t, 'dbeaver-service-')
  mkdirSync(join(root, 'General', '.dbeaver'), { recursive: true })
  writeFileSync(join(root, 'General', '.dbeaver', 'data-sources.json'), JSON.stringify(datasources({
    a: { provider: 'postgresql', name: 'pg-main', configuration: { host: 'pg.test', user: 'app', database: 'app' } },
    b: { provider: 'mysql', name: 'my-main', configuration: { host: 'my.test', user: 'root', database: 'orders' } },
  })))
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const scan = scanDbeaverWorkspace(root)
  const before = reconcileNavicatScan(scan, service.snapshot().connections, [], { version: 1, connections: {}, queries: {}, groups: {} }, emptyLookup())
  assert.deepEqual(before.items.map(item => item.status), ['new', 'new'])
  await service.syncDbeaver([scan.items[0]])
  assert.equal(existsSync(join(directory, 'dbeaver-sources.json')), true)
  assert.equal(existsSync(join(directory, 'navicat-sources.json')), false)
  const mapping = JSON.parse(readFileSync(join(directory, 'dbeaver-sources.json'), 'utf8'))
  const after = reconcileNavicatScan(scan, service.snapshot().connections, [], mapping, emptyLookup())
  assert.deepEqual(after.items.map(item => item.status), ['unchanged', 'new'])
})

test('dbeaver 同步：新增、未变化与原地更新', async t => {
  const directory = temporaryDirectory(t, 'dbeaver-sync-')
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const base = { name: 'pg-main', dialect: 'postgresql', host: 'pg.test', port: 5432, username: 'app', database: 'app', sourceKey: 'dbeaver:1', environment: 'unset' }
  const first = await service.syncDbeaver([base])
  assert.equal(first.created.length, 1)
  const id = first.created[0].id
  assert.equal(first.created[0].settings.sslmode, 'disable')
  const again = await service.syncDbeaver([base])
  assert.equal(again.unchanged, 1)
  const moved = await service.syncDbeaver([{ ...base, name: 'pg-renamed', host: 'pg2.test' }])
  assert.equal(moved.updated.length, 1)
  const row = service.snapshot().connections.find(item => item.id === id)
  assert.equal(row.settings.host, 'pg2.test')
  assert.equal(row.name, 'pg-renamed')
})

test('dbeaver 同步：插件内手改后标记冲突且不覆盖', async t => {
  const directory = temporaryDirectory(t, 'dbeaver-conflict-')
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const base = { name: 'pg-main', dialect: 'postgresql', host: 'pg.test', port: 5432, username: 'app', database: 'app', sourceKey: 'dbeaver:1', environment: 'unset' }
  await service.syncDbeaver([base])
  const mappingPath = join(directory, 'dbeaver-sources.json')
  const mapping = JSON.parse(readFileSync(mappingPath, 'utf8'))
  mapping.connections['dbeaver:1'].fingerprint = 'stale'
  writeFileSync(mappingPath, JSON.stringify(mapping))
  const result = await service.syncDbeaver([{ ...base, host: 'pg2.test' }])
  assert.equal(result.updated.length, 0)
  assert.equal(result.skipped[0].reason, 'conflict')
  assert.equal(service.snapshot().connections[0].settings.host, 'pg.test')
})

test('dbeaver 同步：按 folder 分组创建文件夹并落位', async t => {
  const directory = temporaryDirectory(t, 'dbeaver-folder-')
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const result = await service.syncDbeaver([{
    name: 'my-main', dialect: 'mysql', host: 'my.test', port: 3306, username: 'root', database: 'orders',
    sourceKey: 'dbeaver:9', environment: 'unset', groupPath: '研发',
  }])
  assert.equal(result.foldersCreated, 1)
  const snapshot = service.snapshot()
  assert.equal(snapshot.connections[0].folderId, snapshot.folders[0].id)
  assert.equal(snapshot.folders[0].name, '研发')
})