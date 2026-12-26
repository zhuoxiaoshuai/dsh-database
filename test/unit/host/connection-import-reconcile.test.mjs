import test from 'node:test'
import assert from 'node:assert/strict'
import {
  sha256RawText, navicatChanges, navicatLoginChanged,
  folderPathOf, reconcileImportConnections, reconcileSyncNavicat, reconcileNavicatScan,
  reconcileImportQueries, applyOrganize, applyMove, previewImportConnections,
} from '../../../src/host/connection-import.ts'
import { sourceFingerprint, normalizeSourceConnection } from '../../../src/host/connection-settings.ts'
import { connectionInput } from '../../support/connection.mjs'
/** 与落盘形状一致的 settings：去掉凭据字段。 */
function settings(overrides = {}) {
  const input = normalizeSourceConnection(connectionInput({ password: '', ...overrides }), { passwordOptional: true })
  const { password: _p, caPem: _c, rememberPassword: _r, useSavedPassword: _s, ...rest } = input
  return rest
}
const row = (id, overrides = {}, extra = {}) => ({ id, settings: settings(overrides), desiredState: 'offline', ...extra })
const rowsOf = (...list) => new Map(list.map(r => [r.id, r]))
const emptyMapping = () => ({ version: 1, connections: {}, queries: {}, groups: {} })
const template = (id, title, version, originalSql, schema = '') => ({ id, title, version, originalSql, schema })

test('should 去重并拒绝凭据 when 批量导入连接', () => {
  const rows = rowsOf(row('existing', { host: '10.0.0.1', username: 'root', database: '' }))
  const result = reconcileImportConnections([
    { name: 'dup', dialect: 'mysql', host: '10.0.0.1', port: 3306, username: 'root' },
    { name: 'leak', dialect: 'mysql', host: '10.0.0.2', port: 3306, username: 'root', password: 'x' },
    { name: 'ok', dialect: 'mysql', host: '10.0.0.3', port: 3306, username: 'root', database: 'app' },
  ], rows)
  assert.equal(result.created.length, 1)
  assert.equal(result.created[0].settings.host, '10.0.0.3')
  assert.equal(result.created[0].desiredState, 'offline')
  assert.deepEqual(result.skipped.map(s => s.reason), ['duplicate', 'invalid'])
  assert.equal(result.nextRows.size, 2)
})

test('should 截断超过 50 条 when 批量导入', () => {
  const items = Array.from({ length: 52 }, (_, i) => ({ name: `n${i}`, dialect: 'mysql', host: `h${i}.test`, port: 3306, username: 'u' }))
  const result = reconcileImportConnections(items, rowsOf())
  assert.equal(result.created.length, 50)
  assert.equal(result.skipped.length, 2)
  assert.ok(result.skipped.every(s => s.message === '单次最多导入 50 条。'))
})

test('should 标注冲突与手改 when 扫描对账', () => {
  const stored = row('c1', { host: '1.1.1.1', username: 'root', database: '' })
  const mapping = emptyMapping()
  mapping.connections['mysql:1'] = { connectionId: 'c1', fingerprint: sourceFingerprint(stored.settings), name: stored.settings.name, updatedAt: '' }
  const scan = {
    platform: 'win32', supported: true, groups: [], skipped: [], querySkipped: [], removed: [], message: '',
    items: [
      { name: 'same', dialect: 'mysql', host: '1.1.1.1', port: 3306, username: 'root', database: '', sourceKey: 'mysql:1' },
      { name: 'moved', dialect: 'mysql', host: '2.2.2.2', port: 3306, username: 'root', database: '', sourceKey: 'mysql:2' },
    ],
    queries: [],
  }
  // c1 在插件内被手改成 3.3.3.3：既不等于上次指纹也不等于 Navicat 当前值 → conflict
  const edited = { ...stored, settings: settings({ host: '3.3.3.3', username: 'root', database: '' }) }
  const result = reconcileNavicatScan(scan, [edited], [], mapping, { templateGet: () => undefined, queryEntry: () => undefined })
  assert.equal(result.items[0].status, 'conflict')
  assert.equal(result.items[1].status, 'new')
})

test('should 清空凭据并标记断连 when 同步登录要素变化', () => {
  const stored = row('c1', { host: '1.1.1.1', username: 'root', database: '' }, { protectedPassword: 'cipher', desiredState: 'online' })
  const mapping = emptyMapping()
  mapping.connections['mysql:1'] = { connectionId: 'c1', fingerprint: sourceFingerprint(stored.settings), name: stored.settings.name, updatedAt: '' }
  const result = reconcileSyncNavicat([
    { name: 'same', dialect: 'mysql', host: '9.9.9.9', port: 3306, username: 'root', database: '', sourceKey: 'mysql:1' },
  ], rowsOf(stored), [], mapping)
  assert.equal(result.updated.length, 1)
  assert.deepEqual(result.loginChangedIds, ['c1'])
  const next = result.nextRows.get('c1')
  assert.equal(next.protectedPassword, undefined)
  assert.equal(next.desiredState, 'offline')
  assert.equal(next.settings.host, '9.9.9.9')
})

test('should 复用分组路径建文件夹 when 同步带 groupPath', () => {
  const result = reconcileSyncNavicat([
    { name: 'a', dialect: 'mysql', host: 'a.test', port: 3306, username: 'u', database: '', sourceKey: 'mysql:a', groupPath: '其它/子组' },
  ], rowsOf(), [], emptyMapping())
  assert.equal(result.created.length, 1)
  assert.equal(result.foldersCreated, 2)
  assert.equal(result.nextFolders.length, 2)
  const child = result.nextFolders.find(f => f.parentId)
  assert.equal(result.nextRows.get(result.created[0].id).folderId, child.id)
  assert.ok(result.nextMapping.groups['group:其它/子组'])
})

test('should 按对账记录判定未变化 when 同步重复导入', () => {
  const stored = row('c1', { host: '1.1.1.1', username: 'root', database: '' })
  const mapping = emptyMapping()
  mapping.connections['mysql:1'] = { connectionId: 'c1', fingerprint: sourceFingerprint(stored.settings), name: stored.settings.name, updatedAt: '' }
  const result = reconcileSyncNavicat([
    { name: stored.settings.name, dialect: 'mysql', host: '1.1.1.1', port: 3306, username: 'root', database: '', sourceKey: 'mysql:1' },
  ], rowsOf(stored), [], mapping)
  assert.equal(result.unchanged, 1)
  assert.equal(result.created.length, 0)
  assert.equal(result.updated.length, 0)
})

test('should 新增版本而非覆盖 when 导入查询内容变化', async () => {
  const target = row('c1', { name: '订单库', host: '1.1.1.1', username: 'root', database: '' })
  const mapping = emptyMapping()
  mapping.connections['mysql:c1'] = { connectionId: 'c1', fingerprint: sourceFingerprint(target.settings), name: target.settings.name, updatedAt: '' }
  mapping.queries['mysql:c1|q1'] = { entryId: 't1', version: 1, sqlHash: sha256RawText('SELECT 1'), title: '报表', schema: '', updatedAt: '' }
  const lookup = { templateGet: id => id === 't1' ? template('t1', '报表', 1, 'SELECT 1') : undefined, queryEntry: () => undefined }
  const calls = []
  const publish = async (dialect, connectionId, body) => { calls.push(body); return { id: 't1', title: '报表', version: 2, merged: false } }
  const result = await reconcileImportQueries([
    { name: '报表', connectionName: '订单库', dialect: 'mysql', sql: 'SELECT 2', schema: '', sourceKey: 'mysql:c1|q1' },
  ], [target], mapping, publish, lookup)
  assert.equal(result.imported.length, 1)
  assert.equal(result.imported[0].version, 2)
  assert.equal(calls[0].publishAction, 'newVersion')
  assert.equal(result.nextMapping.queries['mysql:c1|q1'].version, 2)
  assert.equal(result.mappingChanged, true)
})

test('should 按 UTF-8 字节校验 Host 单条查询边界 when 中文或 emoji 超限', async () => {
  const target = row('c1', { name: '订单库', host: 'db.test', username: 'root', database: '' })
  const calls = []
  const result = await reconcileImportQueries([
    { name: '中文边界', connectionName: '订单库', dialect: 'mysql', sql: '中'.repeat(10922) },
    { name: '中文超限', connectionName: '订单库', dialect: 'mysql', sql: '中'.repeat(10923) },
    { name: 'emoji 边界', connectionName: '订单库', dialect: 'mysql', sql: '😀'.repeat(8192) },
    { name: 'emoji 超限', connectionName: '订单库', dialect: 'mysql', sql: '😀'.repeat(8193) },
    { name: 'ASCII 边界', connectionName: '订单库', dialect: 'mysql', sql: 'x'.repeat(32768) },
  ], [target], emptyMapping(), async (_dialect, _connectionId, body) => {
    calls.push(body.sql)
    return { id: `query-${calls.length}`, version: 1 }
  }, { templateGet: () => undefined, queryEntry: () => undefined })
  assert.deepEqual(result.imported.map(item => item.name), ['中文边界', 'emoji 边界', 'ASCII 边界'])
  assert.deepEqual(result.skipped.map(item => item.name), ['中文超限', 'emoji 超限'])
  assert.ok(result.skipped.every(item => /32 KB/.test(item.message)))
  assert.equal(calls.length, 3)
  assert.deepEqual(calls.map(sql => Buffer.byteLength(sql, 'utf8')), [32766, 32768, 32768])
})

test('should use the stable Navicat connection mapping instead of ambiguous coordinates when importing queries', async () => {
  const a = row('a', { name: 'same endpoint A', host: 'db.test', port: 3306, username: 'root', database: 'a' })
  const b = row('b', { name: 'same endpoint B', host: 'db.test', port: 3306, username: 'root', database: 'b' })
  const mapping = emptyMapping()
  mapping.connections['mysql:stable'] = { connectionId: 'b', fingerprint: sourceFingerprint(b.settings), name: b.settings.name, updatedAt: '' }
  const calls = []
  const result = await reconcileImportQueries([
    { name: 'report', connectionName: 'Navicat B', dialect: 'mysql', host: 'db.test', port: 3306, username: 'root', sql: 'SELECT 1', sourceKey: 'mysql:stable|report.sql' },
  ], [a, b], mapping, async (_dialect, connectionId, body) => { calls.push({ connectionId, body }); return { id: 'query', version: 1 } }, { templateGet: () => undefined, queryEntry: () => undefined })
  assert.equal(result.imported.length, 1)
  assert.equal(calls[0].connectionId, 'b')
  assert.equal(result.imported[0].connectionName, b.settings.name)
})

test('should keep stable query ownership after the source connection is renamed or moved', async () => {
  const target = row('b', { name: 'renamed', host: 'new.test', port: 3307, username: 'other', database: 'b' })
  const mapping = emptyMapping()
  mapping.connections['mysql:stable'] = { connectionId: 'b', fingerprint: sourceFingerprint(target.settings), name: target.settings.name, updatedAt: '' }
  const calls = []
  const result = await reconcileImportQueries([
    { name: 'report', connectionName: 'old name', dialect: 'mysql', host: 'old.test', port: 3306, username: 'root', sql: 'SELECT 1', sourceKey: 'mysql:stable|report.sql' },
  ], [target], mapping, async (_dialect, connectionId) => { calls.push(connectionId); return { id: 'query', version: 1 } }, { templateGet: () => undefined, queryEntry: () => undefined })
  assert.equal(result.imported.length, 1)
  assert.deepEqual(calls, ['b'])
})

test('should reject a stale stable query mapping without falling back to another connection', async () => {
  const other = row('a', { name: 'orders', host: 'db.test', port: 3306, username: 'root', database: 'a' })
  const mapping = emptyMapping()
  mapping.connections['mysql:deleted'] = { connectionId: 'gone', fingerprint: '', name: 'deleted', updatedAt: '' }
  let published = 0
  const result = await reconcileImportQueries([
    { name: 'report', connectionName: 'orders', dialect: 'mysql', host: 'db.test', port: 3306, username: 'root', sql: 'SELECT 1', sourceKey: 'mysql:deleted|report.sql' },
  ], [other], mapping, async () => { published++; return { id: 'query', version: 1 } }, { templateGet: () => undefined, queryEntry: () => undefined })
  assert.equal(published, 0)
  assert.equal(result.imported.length, 0)
  assert.equal(result.skipped.length, 1)
})

test('should retain coordinate fallback only for queries without a stable source key', async () => {
  const target = row('a', { name: 'orders', host: 'db.test', port: 3306, username: 'root', database: 'a' })
  const calls = []
  const result = await reconcileImportQueries([
    { name: 'report', connectionName: 'orders', dialect: 'mysql', host: 'db.test', port: 3306, username: 'root', sql: 'SELECT 1' },
  ], [target], emptyMapping(), async (_dialect, connectionId) => { calls.push(connectionId); return { id: 'query', version: 1 } }, { templateGet: () => undefined, queryEntry: () => undefined })
  assert.equal(result.imported.length, 1)
  assert.deepEqual(calls, ['a'])
})

test('should 拒绝覆盖插件内已改版本 when 导入查询冲突', async () => {
  const target = row('c1', { name: '订单库', host: '1.1.1.1', username: 'root', database: '' })
  const mapping = emptyMapping()
  mapping.connections['mysql:c1'] = { connectionId: 'c1', fingerprint: sourceFingerprint(target.settings), name: target.settings.name, updatedAt: '' }
  mapping.queries['mysql:c1|q1'] = { entryId: 't1', version: 1, sqlHash: sha256RawText('SELECT 1'), title: '报表', schema: '', updatedAt: '' }
  const lookup = { templateGet: () => template('t1', '报表', 3, 'SELECT 999'), queryEntry: () => undefined }
  const result = await reconcileImportQueries([
    { name: '报表', connectionName: '订单库', dialect: 'mysql', sql: 'SELECT 2', schema: '', sourceKey: 'mysql:c1|q1' },
  ], [target], mapping, async () => ({}), lookup)
  assert.equal(result.imported.length, 0)
  assert.equal(result.skipped.length, 1)
  assert.match(result.skipped[0].message, /v3/)
})

test('should 校验整树并落文件夹 when 整理工作区', () => {
  const rows = rowsOf(row('a'), row('b', { host: 'b.test' }))
  const result = applyOrganize({
    folders: [{ id: 'f1', name: '组' }],
    connections: [{ id: 'b', folderId: 'f1' }, { id: 'a' }],
  }, rows)
  assert.deepEqual([...result.nextRows.keys()], ['b', 'a'])
  assert.equal(result.nextRows.get('b').folderId, 'f1')
  assert.equal(result.nextRows.get('a').folderId, undefined)
  assert.deepEqual(result.nextFolders, [{ id: 'f1', name: '组' }])
  assert.throws(() => applyOrganize({ folders: [], connections: [{ id: 'a' }] }, rows), /全部连接/)
  assert.throws(() => applyOrganize({ folders: [], connections: [{ id: 'a' }, { id: 'ghost' }] }, rows), /未知或重复/)
})

test('should 校验修订与锚点 when 单连接移动', () => {
  const rows = rowsOf(row('a'), row('b', { host: 'b.test' }), row('c', { host: 'c.test' }))
  const moved = applyMove({ id: 'c', revision: 7, beforeId: 'a' }, rows, [], 7)
  assert.deepEqual([...moved.nextRows.keys()], ['c', 'a', 'b'])
  assert.equal(moved.unchanged, false)
  assert.throws(() => applyMove({ id: 'c', revision: 6, beforeId: 'a' }, rows, [], 7), /已变化/)
  assert.throws(() => applyMove({ id: 'c', revision: 7, beforeId: 'c' }, rows, [], 7), /自身/)
  const same = applyMove({ id: 'c', revision: 7 }, rows, [], 7)
  assert.equal(same.unchanged, true)
})

test('should 拼接完整路径 when 查询文件夹层级', () => {
  const folders = [{ id: 'p', name: '父' }, { id: 'c', name: '子', parentId: 'p' }]
  assert.equal(folderPathOf(folders, 'c'), '父/子')
  assert.equal(folderPathOf(folders, undefined), '')
  assert.equal(folderPathOf(folders, 'ghost'), '')
})

test('should 列出字段差异与登录变更 when 对比 Navicat', () => {
  const a = settings({ host: '1.1.1.1', username: 'root', database: '' })
  const b = normalizeSourceConnection(connectionInput({ password: '', host: '2.2.2.2', username: 'root', database: '' }), { passwordOptional: true })
  assert.ok(navicatChanges(a, b).some(c => c.startsWith('主机')))
  assert.equal(navicatLoginChanged(a, b), true)
  const same = normalizeSourceConnection(connectionInput({ password: '', host: '1.1.1.1', username: 'root', database: '' }), { passwordOptional: true })
  assert.equal(navicatLoginChanged(a, same), false)
})

test('should 保留新增数据源字段 when 批量导入连接', () => {
  const result = reconcileImportConnections([
    { name: 'pg', dialect: 'postgresql', host: 'pg.test', port: 5432, database: 'app', username: 'u', sslmode: 'require' },
    { name: 'mssql', dialect: 'sqlserver', host: 'ms.test', port: 1433, database: 'master', username: 'u', instanceName: 'SQLEXPRESS', authentication: 'ntlm', domain: 'CORP', encrypt: false, trustServerCertificate: true },
    { name: 'ora', dialect: 'oracle', host: 'ora.test', port: 1521, database: 'ORCL', username: 'scott', oracleMode: 'sid' },
    { name: 'nacos', dialect: 'nacos', host: 'nacos.test', port: 8848, database: 'dev', username: 'nacos', protocol: 'https', contextPath: '/cfg' },
  ], rowsOf())
  const byName = Object.fromEntries(result.created.map(item => [item.settings.name, item.settings]))
  assert.equal(byName.pg.sslmode, 'require')
  assert.deepEqual([byName.mssql.instanceName, byName.mssql.authentication, byName.mssql.domain, byName.mssql.encrypt, byName.mssql.trustServerCertificate], ['SQLEXPRESS', 'ntlm', 'CORP', false, true])
  assert.equal(byName.ora.oracleMode, 'sid')
  assert.deepEqual([byName.nacos.database, byName.nacos.protocol, byName.nacos.contextPath], ['dev', 'https', '/cfg'])
})

test('should 拒绝令牌与私钥类凭据 when 批量导入连接', () => {
  const result = reconcileImportConnections([
    { name: 'token', dialect: 'mysql', host: 'a.test', port: 3306, username: 'u', accessToken: 'secret' },
    { name: 'key', dialect: 'mysql', host: 'b.test', port: 3306, username: 'u', privateKey: 'secret' },
    { name: 'jaas', dialect: 'kafka', brokers: ['k.test:9092'], saslJaasConfig: 'secret' },
  ], rowsOf())
  assert.equal(result.created.length, 0)
  assert.deepEqual(result.skipped.map(item => item.reason), ['invalid', 'invalid', 'invalid'])
})

test('should 标记冲突而不覆盖 when 同端点不同命名空间', () => {
  const rows = rowsOf(row('n1', { dialect: 'nacos', host: 'nacos.test', port: 8848, database: 'dev', username: 'nacos' }))
  const items = [
    { name: 'same', dialect: 'nacos', host: 'nacos.test', port: 8848, database: 'dev', username: 'nacos' },
    { name: 'other', dialect: 'nacos', host: 'nacos.test', port: 8848, database: 'prod', username: 'nacos' },
  ]
  const preview = previewImportConnections(items, rows)
  assert.deepEqual(preview.map(item => item.status), ['existing', 'conflict'])
  assert.match(preview[1].message, /库/)
  assert.equal(rows.size, 1, '预览不修改已有连接')
  const result = reconcileImportConnections(items, rows)
  assert.equal(result.created.length, 0)
  assert.deepEqual(result.skipped.map(item => item.reason), ['duplicate', 'conflict'])
})

test('should 预览与提交逐项一致 when 混合批次含上限与批内冲突', () => {
  const existing = rowsOf(row('m1', { host: 'dup.test', username: 'root', database: 'app' }))
  const items = [
    { name: 'new', dialect: 'mysql', host: 'new.test', port: 3306, username: 'root', database: 'app' },
    { name: 'dup', dialect: 'mysql', host: 'dup.test', port: 3306, username: 'root', database: 'app' },
    { name: 'batch-conflict', dialect: 'nacos', host: 'nacos.test', port: 8848, database: 'dev' },
    { name: 'batch-other-ns', dialect: 'nacos', host: 'nacos.test', port: 8848, database: 'prod' },
    { name: 'bad', dialect: 'mysql', host: 'bad.test', port: 0, username: 'root' },
  ]
  const before = JSON.stringify([...existing.entries()])
  const preview = previewImportConnections(items, existing)
  assert.deepEqual(preview.map(item => item.status), ['importable', 'existing', 'importable', 'conflict', 'invalid'])
  assert.equal(JSON.stringify([...existing.entries()]), before)
  const commit = reconcileImportConnections(items, existing)
  assert.equal(commit.created.length, 2)
  assert.deepEqual(commit.skipped.map(item => item.reason), ['duplicate', 'conflict', 'invalid'])
  assert.deepEqual(commit.skipped.map(item => item.name), ['dup', 'batch-other-ns', 'bad'])
})