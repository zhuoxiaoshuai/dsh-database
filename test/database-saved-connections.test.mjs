import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SavedDatabaseConnections } from '../src/host/saved-connections.ts'
import { memoryPasswordProtector } from './helpers/memory-password-protector.ts'
import { ConnectionService } from '../src/host/connection-service.ts'
import { connectionInput, temporaryDirectory } from './helpers.mjs'

const input = connectionInput()

const row = (id = 'connection-1') => ({
  id, name: input.name, dialect: input.dialect, environment: input.environment,
  database: input.database, version: 'MySQL 8', live: true, generation: 'generation-secret',
  sql: 'DROP TABLE sensitive', result: { rows: [['secret']] },
  settings: { ...input, password: input.password },
  workbench: {
    queryTabs: [{ id: 'tab-1', name: '草稿', sql: 'SELECT 1', result: { rows: [['secret']] } }],
    templates: ['SELECT   1'],
    history: ['SELECT 1'],
  },
})

function saveFixture(directory, value = row()) {
  new SavedDatabaseConnections(directory).save({ connections: [value], lastActiveId: value.id })
}

function saveLegacyWorkbench(directory, value = row()) {
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'database-workspace.json'), JSON.stringify({
    version: 2,
    lastActiveId: value.id,
    connections: [{
      id: value.id,
      settings: { ...input, password: undefined },
      workbench: value.workbench,
    }],
  }))
}

test('saved connection storage keeps only the allowlisted connection fields', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-fields-')
  t.after(cleanup)
  const store = new SavedDatabaseConnections(directory)
  store.save({ connections: [row()], lastActiveId: 'connection-1' })
  const persisted = JSON.parse(readFileSync(store.path, 'utf8'))
  assert.equal(persisted.version, 4)
  assert.deepEqual(Object.keys(persisted.connections[0]).sort(), ['id', 'settings'])
  assert.equal(Object.hasOwn(persisted.connections[0], 'live'), false)
  assert.equal(Object.hasOwn(persisted.connections[0], 'generation'), false)
  assert.equal(Object.hasOwn(persisted.connections[0], 'workbench'), false)
  assert.equal(Object.hasOwn(persisted.connections[0].settings, 'password'), false)
  assert.doesNotMatch(JSON.stringify(persisted), /secret|DROP TABLE|generation-secret|SELECT 1/)
})

test('legacy connection drafts migrate into the workspace layout', async t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-draft-migrate-')
  t.after(cleanup)
  saveLegacyWorkbench(directory)
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const first = service.snapshot().connections[0]
  assert.equal(first.workbench?.queryTabs?.[0].sql, 'SELECT 1')
  service.saveWorkbench(first.id, { queryTabs: [{ id: 'tab-2', name: 'A', sql: 'SELECT a' }], history: ['SELECT a'] })
  // 工作台布局全局一份：任何一次读取都看到同一份草稿。
  assert.equal(service.snapshot().connections[0].workbench?.queryTabs?.[0].sql, 'SELECT a')
  assert.equal(service.snapshot().connections[0].workbench?.queryTabs?.[0].sql, 'SELECT a')
  const persisted = JSON.parse(readFileSync(join(directory, 'database-workspace.json'), 'utf8'))
  assert.equal(Object.hasOwn(persisted.connections[0], 'workbench'), false)
})

test('workspace file is shared across conversations', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-shared-')
  t.after(cleanup)
  saveFixture(directory)
  assert.equal(new SavedDatabaseConnections(directory).load().connections.length, 1)
})

test('a damaged file is retained and cannot be overwritten', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-broken-')
  t.after(cleanup)
  const store = new SavedDatabaseConnections(directory)
  mkdirSync(directory, { recursive: true })
  writeFileSync(store.path, '{ damaged file', 'utf8')
  const before = readFileSync(store.path, 'utf8')

  assert.throws(() => store.load(), /原文件已保留/)
  assert.throws(() => store.save({ connections: [row()] }), /损坏，未覆盖原文件/)
  assert.equal(readFileSync(store.path, 'utf8'), before)
})

test('a damaged workspace file self-heals from the newest readable backup', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-heal-')
  t.after(cleanup)
  saveFixture(directory)
  const path = join(directory, 'database-workspace.json')
  copyFileSync(path, `${path}.1700000000000.bak`)
  writeFileSync(path, ' '.repeat(64), 'utf8')

  const store = new SavedDatabaseConnections(directory)
  assert.equal(store.load().connections.length, 1)
  // 主文件已回填成合法内容，损坏原件改名留证（不删除）
  assert.equal(JSON.parse(readFileSync(store.path, 'utf8')).connections.length, 1)
  assert.ok(readdirSync(directory).some(name => name.startsWith('database-workspace.json.corrupt-')))
  // 自愈后不再处于 broken：照常可以写盘
  store.save({ connections: [row('connection-2')] })
  assert.equal(JSON.parse(readFileSync(store.path, 'utf8')).connections[0].id, 'connection-2')
})

test('self-heal skips unreadable backups and prefers the newest readable one', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-heal-order-')
  t.after(cleanup)
  saveFixture(directory)
  const path = join(directory, 'database-workspace.json')
  const older = `${path}.1700000000000.bak`
  const newer = `${path}.1800000000000.bak`
  copyFileSync(path, older)
  writeFileSync(newer, '{ damaged backup', 'utf8')
  utimesSync(older, new Date('2026-01-01'), new Date('2026-01-01'))
  utimesSync(newer, new Date('2026-02-01'), new Date('2026-02-01'))
  writeFileSync(path, JSON.stringify({ version: 4, connections: 'not-an-array' }), 'utf8')

  assert.equal(new SavedDatabaseConnections(directory).load().connections.length, 1)
  // 坏备份不被当作恢复来源，也不会被删
  assert.equal(readFileSync(newer, 'utf8'), '{ damaged backup')
})

test('self-heal stands down when every backup is unusable', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-heal-none-')
  t.after(cleanup)
  saveFixture(directory)
  const path = join(directory, 'database-workspace.json')
  writeFileSync(`${path}.1700000000000.bak`, '{ damaged backup', 'utf8')
  writeFileSync(path, '+'.repeat(8), 'utf8')
  const store = new SavedDatabaseConnections(directory)

  assert.throws(() => store.load(), /原文件已保留/)
  assert.throws(() => store.save({ connections: [row()] }), /损坏，未覆盖原文件/)
  assert.equal(readFileSync(path, 'utf8'), '+'.repeat(8))
  assert.equal(readdirSync(directory).some(name => name.startsWith('database-workspace.json.corrupt-')), false)
})

test('legacy per-conversation files migrate into the workspace file', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-migrate-')
  t.after(cleanup)
  const legacyDir = join(directory, 'database-connections')
  mkdirSync(legacyDir, { recursive: true })
  writeFileSync(join(legacyDir, 'old.json'), JSON.stringify({ version: 1, owner: 'owner-a', connections: [{ id: 'connection-1', settings: { ...input, password: '' } }] }))
  const loaded = new SavedDatabaseConnections(directory).load()
  assert.equal(loaded.connections[0].id, 'connection-1')
  assert.ok(JSON.parse(readFileSync(join(directory, 'database-workspace.json'), 'utf8')).connections.length)
})

test('offline disconnect preserves a saved connection and remove deletes it', async t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-offline-')
  t.after(cleanup)
  saveFixture(directory)
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())

  assert.equal(service.list()[0].live, false)
  await service.disconnect('connection-1')
  assert.equal(service.list()[0].id, 'connection-1')
  await service.remove('connection-1')
  assert.deepEqual(service.list(), [])
})

test('saved connections survive service disposal and restore offline', async t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-restore-')
  t.after(cleanup)
  saveFixture(directory)
  const first = new ConnectionService(() => true, directory)
  assert.equal(first.list().length, 1)
  await first.dispose()
  const restored = new ConnectionService(() => true, directory)
  t.after(() => restored.dispose())
  assert.deepEqual(restored.list().map(({ id, live, generation }) => ({ id, live, generation })), [{ id: 'connection-1', live: false, generation: undefined }])
})

test('saved connections are readable without an active conversation', async t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-invalid-owner-')
  t.after(cleanup)
  saveFixture(directory)
  const service = new ConnectionService(owner => owner === 'owner-a', directory)
  t.after(() => service.dispose())

  // 认证由 webServer 路由 auth 准入承担；工作台读写不再以会话为门禁。
  assert.equal(service.list().length, 1)
  await service.disconnect('connection-1')
  await service.remove('connection-1')
  assert.deepEqual(service.list(), [])
})

test('remembered passwords are ciphertext only and can reopen a connection', async t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-password-')
  t.after(cleanup)
  const workerUrl = new URL(pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs')))
  const service = new ConnectionService(() => true, directory, workerUrl, memoryPasswordProtector)
  t.after(() => service.dispose())
  const connected = await service.open({ ...input, rememberPassword: true }, false)
  const persisted = readFileSync(join(directory, 'database-workspace.json'), 'utf8')
  assert.doesNotMatch(persisted, /secret/)
  assert.equal(connected.hasPassword, true)
  assert.match(persisted, /protectedPassword/)
  await service.dispose()
  const restored = new ConnectionService(() => true, directory, workerUrl, memoryPasswordProtector)
  t.after(() => restored.dispose())
  const live = await restored.open({ ...input, password: '', useSavedPassword: true, rememberPassword: true }, false, connected.id)
  assert.equal(live.live, true)
  assert.equal(live.id, connected.id)
  await restored.dispose()
  const again = new ConnectionService(() => true, directory, workerUrl, memoryPasswordProtector)
  t.after(() => again.dispose())
  await again.open({ ...input, password: '', useSavedPassword: true, rememberPassword: true }, false, connected.id)
  const deadline = Date.now() + 3000
  while (!again.list('owner-c').find(item => item.id === connected.id)?.live && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
  const restoredLive = again.list('owner-c').find(item => item.id === connected.id)
  assert.equal(restoredLive?.live, true)
})

test('reusing a live remembered login keeps the session and rejects concurrent updates', async t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-reuse-')
  t.after(cleanup)
  const workerUrl = new URL(pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs')))
  const service = new ConnectionService(() => true, directory, workerUrl, memoryPasswordProtector)
  t.after(() => service.dispose())
  const connected = await service.open({ ...input, rememberPassword: true }, false)
  const reused = await service.update(connected.id, { ...input, password: '', useSavedPassword: true, rememberPassword: true })
  assert.equal(reused.generation, connected.generation)
  assert.equal(reused.live, true)
  const renamed = await service.update(connected.id, { ...input, name: '127.0.0.1:1521', password: '', useSavedPassword: true, rememberPassword: true })
  assert.equal(renamed.name, '127.0.0.1:1521')
  assert.equal(renamed.generation, connected.generation)
  assert.equal(service.list().find(item => item.id === connected.id)?.name, '127.0.0.1:1521')
  const first = service.update(connected.id, { ...input, password: '', useSavedPassword: true, rememberPassword: true })
  await assert.rejects(service.update(connected.id, { ...input, password: '', useSavedPassword: true, rememberPassword: true }), error => error.code === 'connection_busy')
  assert.equal((await first).generation, connected.generation)
})

test('shared connection root merges other local DSH roots only once', t => {
  const { directory, cleanup } = temporaryDirectory('database-shared-root-')
  t.after(cleanup)
  const home = join(directory, 'home')
  const appdata = join(directory, 'AppData')
  const shared = join(home, 'database')
  const desktop = join(appdata, 'dsh-desktop', 'harness', 'database')
  mkdirSync(shared, { recursive: true })
  mkdirSync(desktop, { recursive: true })
  const settings = { ...input, password: undefined }
  writeFileSync(join(shared, 'database-workspace.json'), JSON.stringify({
    version: 4,
    connections: [{ id: 'shared-1', settings }, { id: 'both', settings }],
  }))
  const desktopFile = join(desktop, 'database-workspace.json')
  writeFileSync(desktopFile, JSON.stringify({
    version: 4,
    connections: [{ id: 'both', settings }, { id: 'desktop-1', settings }, { id: 'desktop-2', settings }],
  }))
  const previousHome = process.env.DSH_HOME
  const previousApp = process.env.APPDATA
  process.env.DSH_HOME = home
  process.env.APPDATA = appdata
  try {
    const store = new SavedDatabaseConnections()
    assert.equal(store.path, join(shared, 'database-workspace.json'))
    assert.deepEqual(store.load().connections.map(item => item.id), ['shared-1', 'both', 'desktop-1', 'desktop-2'])
    // 来源文件保留，便于回滚
    assert.equal(JSON.parse(readFileSync(desktopFile, 'utf8')).connections.length, 3)
    assert.ok(readdirSync(shared).some(name => name.endsWith('.bak')))
    // 合并后删除的连接不会被再次导入
    store.save({ connections: [{ id: 'shared-1', settings }] })
    assert.deepEqual(new SavedDatabaseConnections().load().connections.map(item => item.id), ['shared-1'])
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    if (previousApp === undefined) delete process.env.APPDATA
    else process.env.APPDATA = previousApp
  }
})

test('one invalid saved connection does not drop the rest', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-skip-bad-')
  t.after(cleanup)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'database-workspace.json'), JSON.stringify({
    version: 3,
    connections: [
      { id: 'bad', settings: { dialect: 'mysql' } },
      { id: 'keep-me', settings: { ...input, password: undefined } },
    ],
  }))
  const loaded = new SavedDatabaseConnections(directory).load()
  assert.deepEqual(loaded.connections.map(row => row.id), ['keep-me'])
})

test('snapshot still lists connections when the workspace layout is unreadable', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-layout-')
  t.after(cleanup)
  saveFixture(directory)
  writeFileSync(join(directory, 'workspace-workbench.json'), '{ damaged', 'utf8')
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  assert.equal(service.snapshot().connections[0].id, 'connection-1')
})

test('importConnections saves offline drafts, dedupes, and never stores passwords', async t => {
  const { directory, cleanup } = temporaryDirectory('database-import-')
  t.after(cleanup)
  const service = new ConnectionService(() => true, directory, undefined, memoryPasswordProtector)
  t.after(() => service.dispose())
  const first = service.importConnections([
    { name: 'navicat-1', dialect: 'mysql', host: '10.0.0.1', port: 3306, username: 'root' },
    { name: 'navicat-1b', dialect: 'mysql', host: '10.0.0.1', port: 3306, username: 'root', password: 'leaked' },
    { name: 'app-db', dialect: 'mysql', host: '10.0.0.1', port: 3306, database: 'app', username: 'root' },
    { dialect: 'oracle', host: '10.0.0.2', port: 1521, username: 'scott' },
    { name: 'orcl', dialect: 'oracle', host: '10.0.0.2', port: 1521, database: 'ORCLPDB1', username: 'scott', oracleMode: 'service' },
  ])
  assert.equal(first.created.length, 3)
  assert.equal(first.skipped.length, 2)
  assert.equal(first.skipped.filter(item => item.reason === 'duplicate').length, 0)
  assert.ok(first.skipped.some(item => /导入不接收/.test(item.message || '')))
  assert.ok(first.skipped.some(item => item.reason === 'invalid' && /Oracle/.test(item.message || '')))
  assert.equal(first.created.every(item => item.hasPassword === false && item.live === false), true)
  const persisted = JSON.parse(readFileSync(join(directory, 'database-workspace.json'), 'utf8'))
  assert.equal(JSON.stringify(persisted).includes('leaked'), false)
  assert.equal(persisted.connections.every(row => !row.protectedPassword), true)
  const again = service.importConnections([
    { dialect: 'mysql', host: '10.0.0.1', port: 3306, database: 'app', username: 'root' },
    { dialect: 'oracle', host: '10.0.0.2', port: 1521, database: 'ORCLPDB1', username: 'scott', oracleMode: 'service' },
  ])
  assert.equal(again.created.length, 0)
  assert.equal(again.skipped.every(item => item.reason === 'duplicate'), true)
  await assert.rejects(service.open({
    name: 'x', dialect: 'mysql', host: '10.0.0.1', port: 3306, database: '', oracleMode: 'service', username: 'root', password: '', environment: 'sit',
  }, false), /请输入密码/)
})

test('organize persists folder structure, connection order, and survives restart', async (t) => {
  const { directory, cleanup } = temporaryDirectory('database-organize-')
  t.after(cleanup)
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const { created } = service.importConnections([
    { name: 'first', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', username: 'reader' },
    { name: 'second', dialect: 'mysql', host: 'db.test', port: 3306, database: 'hr', username: 'reader' },
  ])
  assert.equal(created.length, 2)
  const [first, second] = created

  const snapshot = service.organizeWorkspace({
    folders: [{ id: 'f1', name: '生产库' }, { id: 'f2', name: '归档', parentId: 'f1' }],
    connections: [{ id: second.id, folderId: 'f2' }, { id: first.id }],
  })
  assert.deepEqual(snapshot.folders.map(folder => folder.id), ['f1', 'f2'])
  assert.deepEqual(snapshot.connections.map(row => [row.id, row.folderId]), [[second.id, 'f2'], [first.id, undefined]])
  const persisted = JSON.parse(readFileSync(join(directory, 'database-workspace.json'), 'utf8'))
  assert.equal(persisted.version, 4)
  assert.deepEqual(persisted.folders.map(folder => folder.id), ['f1', 'f2'])
  assert.equal(persisted.connections[0].folderId, 'f2')

  await service.dispose()
  const restored = new ConnectionService(() => true, directory)
  t.after(() => restored.dispose())
  const reloaded = restored.snapshot()
  assert.deepEqual(reloaded.folders.map(folder => folder.name), ['生产库', '归档'])
  assert.deepEqual(reloaded.connections.map(row => [row.id, row.folderId]), [[second.id, 'f2'], [first.id, undefined]])
})

test('organize rejects invalid input without touching the workspace file', (t) => {
  const { directory, cleanup } = temporaryDirectory('database-organize-invalid-')
  t.after(cleanup)
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const { created } = service.importConnections([
    { name: 'first', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', username: 'reader' },
  ])
  const before = readFileSync(join(directory, 'database-workspace.json'), 'utf8')
  const id = created[0].id
  assert.throws(() => service.organizeWorkspace({ folders: [{ id: 'f1', name: 'A', parentId: 'missing' }], connections: [{ id }] }), /上级不存在/)
  assert.throws(() => service.organizeWorkspace({ folders: [], connections: [] }), /必须包含全部连接/)
  assert.throws(() => service.organizeWorkspace({ folders: [], connections: [{ id: 'unknown' }] }), /未知或重复的连接/)
  assert.throws(() => service.organizeWorkspace({ folders: [], connections: [{ id, folderId: 'missing' }] }), /所属文件夹不存在/)
  assert.equal(readFileSync(join(directory, 'database-workspace.json'), 'utf8'), before)
})

test('legacy workspace without folders loads with root-level connections', (t) => {
  const { directory, cleanup } = temporaryDirectory('database-legacy-folders-')
  t.after(cleanup)
  saveFixture(directory)
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const snapshot = service.snapshot()
  assert.equal(snapshot.folders, undefined)
  assert.equal(snapshot.connections[0].folderId, undefined)
})
