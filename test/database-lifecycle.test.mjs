import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ConnectionService } from '../src/host/connection-service.ts'
import { runInWorkspaceContext } from '../src/host/workspace-context.ts'
import { connectionOwnsSchema } from '../src/shared/workbench.ts'
import { memoryPasswordProtector } from './helpers/memory-password-protector.ts'
import { connectionInput, temporaryDirectory } from './helpers.mjs'

const workerPath = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))
const input = connectionInput()

function setup(t, ownerExists = () => true) {
  const directory = temporaryDirectory(t, 'database-lifecycle-')
  const url = new URL(workerPath)
  const service = new ConnectionService(ownerExists, directory, url)
  t.after(async () => { await service.dispose() })
  return { service, directory }
}

test('successful connection is saved, disconnect preserves it, and dispose terminates its worker', async t => {
  const { service } = setup(t)
  const connected = await service.open(input, false)
  assert.equal(connected.live, true)
  assert.equal(service.list()[0].id, connected.id)

  await service.disconnect(connected.id)
  assert.equal(service.list()[0].live, false)
  const active = await service.open(input, false, connected.id)
  const pending = service.request(active.id, active.generation, 'maintenance', { kind: 'schemas' })
  await new Promise(resolve => setTimeout(resolve, 15))
  const cancelled=assert.rejects(pending, /已取消|连接已关闭/)
  await service.dispose()
  await cancelled
})

test('reconnecting the same id changes generation and rejects the old generation', async t => {
  const { service } = setup(t)
  const first = await service.open(input, false)
  const second = await service.open({ ...input, name: 'updated' }, false, first.id)
  assert.equal(second.id, first.id)
  assert.notEqual(second.generation, first.generation)
  await assert.rejects(service.request(first.id, first.generation, 'catalog', { kind: 'schemas' }), /连接已变化/)
  const result = await service.request(second.id, second.generation, 'catalog', { kind: 'schemas' })
  assert.deepEqual(result.items, [])
})

test('workspace sessions share a live connection', async t => {
  const { service } = setup(t, owner => owner === 'owner-a' || owner === 'owner-b')
  const connected = await service.open(input, false)
  const result = await service.request(connected.id, connected.generation, 'catalog', { kind: 'schemas' })
  assert.deepEqual(result.items, [])
  await service.releaseOwner('owner-a')
  const after = await service.request(connected.id, connected.generation, 'catalog', { kind: 'schemas' })
  assert.deepEqual(after.items, [])
})

test('overlapping catalog requests on one connection wait instead of failing busy', async t => {
  const { service } = setup(t)
  const connected = await service.open(input, false)
  const first = service.request(connected.id, connected.generation, 'catalog', { kind: 'schemas' })
  const second = service.request(connected.id, connected.generation, 'catalog', { kind: 'tables', schema: 'app' })
  const [a, b] = await Promise.all([first, second])
  assert.deepEqual(a.items, [])
  assert.deepEqual(b.items, [])
})

test('catalog cache remains isolated from caller mutations', async t => {
  const { service } = setup(t)
  const connected = await service.open(input, false)
  const first = await service.request(connected.id, connected.generation, 'catalog', { kind: 'schemas' })
  first.items?.push({ name: 'forged' })
  const second = await service.request(connected.id, connected.generation, 'catalog', { kind: 'schemas' })
  assert.deepEqual(second.items, [])
})

test('aborted catalog does not make the next catalog fail busy', async t => {
  const { service } = setup(t)
  const connected = await service.open(input, false)
  const controller = new AbortController()
  const first = service.request(connected.id, connected.generation, 'catalog', { kind: 'schemas' }, controller.signal)
  await new Promise(resolve => setTimeout(resolve, 15))
  controller.abort()
  await assert.rejects(first, /已取消/)
  const second = await service.request(connected.id, connected.generation, 'catalog', { kind: 'tables', schema: 'app' })
  assert.deepEqual(second.items, [])
})

test('cancelling a query does not terminate the shared worker', async t => {
  const { service } = setup(t)
  const connected = await service.open(input, false)
  const controller = new AbortController()
  const pending = service.request(connected.id, connected.generation, 'query', { schema: 'app', sql: "SELECT id FROM records WHERE note = 'SLEEP_TEST'" }, controller.signal)
  await new Promise(resolve => setTimeout(resolve, 30))
  controller.abort()
  await assert.rejects(pending, /已取消/)
  const after = await service.request(connected.id, connected.generation, 'catalog', { kind: 'schemas' })
  assert.deepEqual(after.items, [])
})

test('worker structured error codes survive Host dispatch without message inference', async t => {
  const { service } = setup(t)
  const connected = await service.open(input, false)
  for (const [marker, code] of [
    ['STRUCTURED_BUSY', 'connection_busy'],
    ['STRUCTURED_CANCELLED', 'request_cancelled'],
    ['STRUCTURED_TIMEOUT', 'connection_timeout'],
    ['STRUCTURED_OFFLINE', 'connection_offline'],
  ]) {
    await assert.rejects(
      service.request(connected.id, connected.generation, 'manual-query', { schema: 'app', sql: `SELECT ${marker}` }),
      error => error?.code === code && error?.message === '文案不包含分类关键字',
    )
  }
})

test('query tabs, active connection and visible schemas are pane scoped', async t => {
  const { service, directory } = setup(t, owner => owner === 'owner-a' || owner === 'owner-b')
  const connected = await service.open(input, false)
  const inPane = (paneId, run) => runInWorkspaceContext({ paneId, conversationId: '' }, run)
  inPane('pane-a', () => {
    service.activate(connected.id)
    service.saveWorkbench(connected.id, { queryTabs: [{ id: 'a', name: 'A', sql: 'SELECT a' }] })
    service.saveVisibleSchemas(connected.id, ['app'])
  })
  inPane('pane-b', () => {
    service.saveWorkbench(connected.id, { queryTabs: [{ id: 'b', name: 'B', sql: 'SELECT b' }] })
  })
  assert.throws(() => service.saveWorkbench(connected.id, { queryTabs: [], visibleSchemas: ['ghost'] }), /单独/)

  const snapshot = inPane('pane-a', () => service.snapshot())
  assert.equal(Object.hasOwn(snapshot, 'openIds'), false)
  assert.equal(snapshot.lastActiveId, connected.id)
  assert.equal(snapshot.connections[0].workbench?.queryTabs?.[0].sql, 'SELECT a')
  assert.deepEqual(snapshot.connections[0].workbench?.visibleSchemas, ['app'])
  // 另一个页签读到自己的页签与过滤，不共享 pane-a 的状态。
  const other = inPane('pane-b', () => service.snapshot())
  assert.equal(other.connections[0].workbench?.queryTabs?.[0].sql, 'SELECT b')
  assert.equal(other.connections[0].workbench?.visibleSchemas, undefined)
  // 连接文件只放连接定义；当前连接与可见库过滤都在 panes/<hash>.json。
  const disk = JSON.parse(readFileSync(join(directory, 'database-workspace.json'), 'utf8'))
  assert.equal(disk.lastActiveId, undefined)
  assert.equal(disk.openIds, undefined)
  assert.equal(disk.connections[0].visibleSchemas, undefined)
  assert.equal(disk.connections[0].workbench, undefined)
})

test('two live connections run requests independently', async t => {
  const { service } = setup(t)
  const first = await service.open(input, false)
  const second = await service.open({ ...input, name: 'other', database: 'other' }, false)
  let slowSettled = false
  const slow = service
    .request(first.id, first.generation, 'query', { schema: 'app', sql: "SELECT id FROM records WHERE note = 'SLEEP_TEST'" })
    .then(value => { slowSettled = true; return value }, error => { slowSettled = true; throw error })
  const fast = await service.request(second.id, second.generation, 'catalog', { kind: 'schemas' })
  assert.equal(slowSettled, false, '慢查询仍未结束时，另一连接的请求必须已经完成')
  assert.deepEqual(fast.items, [])
  await slow
})

test('maintenance in progress blocks update; disconnect waits then closes', async t => {
  const { service } = setup(t)
  const connected = await service.open(input, false)
  const pending = service.request(connected.id, connected.generation, 'maintenance', { kind: 'schemas' })
  await new Promise(resolve => setTimeout(resolve, 15))
  await assert.rejects(service.update(connected.id, { ...input, name: 'blocked' }), /维护操作正在执行/)
  const disconnecting = service.disconnect(connected.id)
  // 断开会让连接代次退休：在途请求的回执到达时被判为迟到结果并作废，这是设计的一部分，
  // 不能假设它一定会正常返回（否则这条用例的成败取决于请求和断开的先后）。
  await pending.catch(error => assert.match(String(error?.message ?? error), /已丢弃迟到结果|已取消|已变化/))
  await disconnecting
  assert.equal(service.list()[0].live, false)
})

test('workspace snapshot revision increases on connect and disconnect', async t => {
  const { service } = setup(t)
  const before = service.snapshot().revision
  const connected = await service.open(input, false)
  const live = service.snapshot().revision
  assert.ok(live > before)
  await service.disconnect(connected.id)
  assert.ok(service.snapshot().revision > live)
})

test('disconnect during a query waits then closes the connection', async t => {
  const { service } = setup(t)
  const connected = await service.open(input, false)
  // 先挂上结算，避免在定时器期间 reject 变成 unhandled rejection。
  const slow = service.request(connected.id, connected.generation, 'query', { schema: 'app', sql: "SELECT id FROM records WHERE note = 'SLEEP_TEST'" })
    .then(value => ({ ok: true, value }), error => ({ ok: false, error }))
  await new Promise(resolve => setTimeout(resolve, 30))
  await service.disconnect(connected.id)
  const settled = await slow
  assert.equal(service.list()[0].live, false)
  assert.ok(settled.ok || /连接已关闭|已变化|已取消|已丢弃迟到结果/.test(String(settled.error?.message ?? settled.error)))
})

test('schema-scoped requests are not reported as permission denial before the schema list is known', async t => {
  const { service } = setup(t)
  // 连接未指定默认库时，握手只带回空库列表，此时尚未读到任何 schema。
  const connected = await service.open({ ...input, database: '' }, false)
  assert.deepEqual(connected.databases, [])
  // 缺陷现场：库列表未读到时不能把“未知”当成“无权限”，否则工作台顶部会常驻这条错误提示。
  const tables = await service.request(connected.id, connected.generation, 'catalog', { kind: 'tables', schema: 'app' })
  assert.deepEqual(tables.items, [])
  const queried = await service.request(connected.id, connected.generation, 'query', { schema: 'app', sql: 'SELECT 1' })
  assert.equal(queried.rows.length, 1)
  // “无权限”只对已确定库列表后未列出的库生效。
  assert.equal(connectionOwnsSchema({ dialect: 'mysql', database: '', databases: [] }, 'app'), true)
  assert.equal(connectionOwnsSchema({ dialect: 'mysql', database: '', databases: ['app'] }, 'nl_risk'), false)
})

test('catalog rejects a schema missing from a known database list', async t => {
  const { service } = setup(t)
  const connected = await service.open({ ...input, database: '' }, false)
  assert.deepEqual(connected.databases, [])
  // 读回真实库列表后，databases 不再是空态，拒绝才成为确定结论。
  const schemas = await service.request(connected.id, connected.generation, 'catalog', { kind: 'schemas', testSchemas: ['app', 'other'] })
  assert.deepEqual(schemas.items.map(item => item.name), ['app', 'other'])
  assert.deepEqual(service.list().find(item => item.id === connected.id)?.databases, ['app', 'other'])
  await assert.rejects(
    service.request(connected.id, connected.generation, 'catalog', { kind: 'tables', schema: 'nl_risk' }),
    /当前连接无权访问此数据库/,
  )
  const tables = await service.request(connected.id, connected.generation, 'catalog', { kind: 'tables', schema: 'app' })
  assert.deepEqual(tables.items, [])
})

test('live connection quota is atomic across concurrent opens', async t => {
  const { service } = setup(t)
  await service.open(input, false)
  const extras = []
  for (let index = 0; index < 19; index++) extras.push(await service.open({ ...input, name: `extra-${index}`, database: `db${index}` }, false))
  await assert.rejects(service.open({ ...input, name: 'overflow', database: 'overflow' }, false), /上限/)
  assert.equal(service.list().filter(item => item.live).length, 20)
})

test('handshake ready does not include catalog databases', async t => {
  const { service } = setup(t)
  const connected = await service.open(input, false)
  assert.equal(connected.health, 'ready')
  assert.deepEqual(connected.databases, [])
  assert.equal(connected.live, true)
})

test('same-login reconnect changes generation and keeps the saved profile', async t => {
  const { service } = setup(t)
  const first = await service.open(input, false)
  const second = await service.open(input, false, first.id)
  assert.equal(second.id, first.id)
  assert.notEqual(second.generation, first.generation)
  assert.equal(second.live, true)
  assert.equal(service.list()[0].live, true)
  await assert.rejects(service.request(first.id, first.generation, 'catalog', { kind: 'schemas' }), /连接已变化/)
  const result = await service.request(second.id, second.generation, 'catalog', { kind: 'schemas' })
  assert.deepEqual(result.items, [])
})

// —— A3 revive 灵敏度分级：请求级资源抖动不触发全局 revive ——

const REVIVE_SETTLE_MS = 1600

test('should not schedule revive when a request-scoped resource reports network degraded', async t => {
  const { service } = setup(t)
  const connected = await service.open(input, false)
  // Arrange/Act：请求级资源（query:*）上报 network degraded，请求本身成功。
  const result = await service.request(connected.id, connected.generation, 'query', { sql: 'SELECT 1 -- DEGRADE_REQUEST_RESOURCE' })
  assert.equal(result.rows.length, 1)
  const generationBefore = service.list()[0].generation
  await new Promise(resolve => setTimeout(resolve, REVIVE_SETTLE_MS))
  // Assert：无 revive 派发、代次不变（失败域收敛到该请求）。
  assert.equal(service.laneMetrics().some(metric => metric.action === 'revive'), false)
  assert.equal(service.list()[0].generation, generationBefore)
})

test('should still schedule revive when a connection-scoped resource reports network degraded', async t => {
  const { service } = setup(t)
  const connected = await service.open(input, false)
  // Arrange/Act：连接级资源（catalog）上报 network degraded。
  await service.request(connected.id, connected.generation, 'query', { sql: 'SELECT 1 -- DEGRADE_CONNECTION_RESOURCE' })
  await new Promise(resolve => setTimeout(resolve, REVIVE_SETTLE_MS))
  // Assert：revive 照常派发（分级不得过宽）。
  assert.equal(service.laneMetrics().some(metric => metric.action === 'revive'), true)
})

test('failed edited password preserves the original live session and saved profile', async t => {
  const directory = temporaryDirectory(t, 'database-lifecycle-')
  const url = pathToFileURL(join(process.cwd(), 'test/fixtures/session-reconnect-fail-worker.mjs'))
  const service = new ConnectionService(() => true, directory, url)
  t.after(async () => { await service.dispose() })
  const first = await service.open(input, false)
  await assert.rejects(service.open({ ...input, password: 'wrong' }, false, first.id), /CatalogSession|无法建立/)
  const listed = service.list()[0]
  assert.equal(listed.id, first.id)
  assert.equal(listed.live, true)
  assert.equal(listed.health, 'ready')
  assert.equal(listed.generation, first.generation)
})

test('user SQL is executed once and never auto-replayed', async t => {
  const directory = temporaryDirectory(t, 'database-lifecycle-')
  const url = pathToFileURL(join(process.cwd(), 'test/fixtures/session-runtime-worker.mjs'))
  const service = new ConnectionService(() => true, directory, url)
  t.after(async () => { await service.dispose() })
  const connected = await service.open(input, false)
  const first = await service.request(connected.id, connected.generation, 'query', { schema: 'app', sql: 'SELECT 1' })
  const second = await service.request(connected.id, connected.generation, 'query', { schema: 'app', sql: 'SELECT 1' })
  assert.equal(first.rows[0][0], '1')
  assert.equal(second.rows[0][0], '2')
  // 人工 SQL 不做语句授权，host 不再下发 authorized，所以替身记录到 false 是预期行为：
  // 由 worker 侧自行解析，而不是复用 host 的分析结果。
  assert.equal(first.trustedAuthorization, false)
})

test('ordinary query and manual-query share the human quota regardless of action name', async t => {
  const { service } = setup(t)
  const connected = await service.open(input, false)
  const hold = { schema: 'app', sql: "SELECT id FROM records WHERE note = 'SLEEP_TEST'" }
  const first = service.request(connected.id, connected.generation, 'query', hold)
  const second = service.request(connected.id, connected.generation, 'query', hold)
  await new Promise(resolve => setTimeout(resolve, 40))
  const third = await service.request(connected.id, connected.generation, 'query', { schema: 'app', sql: 'SELECT 1' })
  assert.ok(third.rows)
  const manual = await service.request(connected.id, connected.generation, 'manual-query', { schema: 'app', sql: 'SELECT 1' })
  assert.deepEqual(manual.rows, [['1', 'secret-value']])
  await Promise.all([first, second])
})

test('a saturated connection does not block another connection query or catalog', async t => {
  const { service } = setup(t)
  const first = await service.open(input, false)
  const second = await service.open({ ...input, name: 'other', database: 'other' }, false)
  const hold = { schema: 'app', sql: "SELECT id FROM records WHERE note = 'SLEEP_TEST'" }
  let busySettled = 0
  const track = promise => promise.then(value => { busySettled += 1; return value }, error => { busySettled += 1; throw error })
  const busyA = [
    track(service.request(first.id, first.generation, 'query', hold)),
    track(service.request(first.id, first.generation, 'query', hold)),
  ]
  await new Promise(resolve => setTimeout(resolve, 40))
  const queryB = await service.request(second.id, second.generation, 'query', { schema: 'other', sql: 'SELECT 1' })
  const catalogB = await service.request(second.id, second.generation, 'catalog', { kind: 'schemas' })
  assert.equal(busySettled, 0, '慢查询仍未结束时，另一连接的查询与目录请求必须已经完成')
  assert.deepEqual(queryB.rows, [['1', 'secret-value']])
  assert.deepEqual(catalogB.items, [])
  await Promise.all(busyA)
})

test('idle revive restores health without changing generation', async t => {
  const directory = temporaryDirectory(t, 'database-lifecycle-')
  const url = pathToFileURL(join(process.cwd(), 'test/fixtures/session-revive-worker.mjs'))
  const service = new ConnectionService(() => true, directory, url)
  t.after(async () => { await service.dispose() })
  const connected = await service.open(input, false)
  const generation = connected.generation
  const deadline = Date.now() + 4000
  let sawDegraded = false
  while (Date.now() < deadline) {
    const row = service.list()[0]
    if (row.health === 'degraded') sawDegraded = true
    if (sawDegraded && row.health === 'ready') {
      assert.equal(row.generation, generation)
      assert.equal(row.live, true)
      return
    }
    await new Promise(resolve => setTimeout(resolve, 40))
  }
  assert.fail(`expected revive to ready, last health=${service.list()[0].health}`)
})

test('non-network revive failure stops recovery and does not take down another connection', async t => {
  const directory = temporaryDirectory(t, 'database-lifecycle-')
  const moduleUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/session-revive-worker.mjs'))
  moduleUrl.searchParams.set('failRevive', '1')
  // Worker entry URLs normalize away file URL queries; a data entry preserves
  // the search params on the imported fixture module's import.meta.url.
  const url = new URL(`data:text/javascript,import ${JSON.stringify(moduleUrl.href)}`)
  const service = new ConnectionService(() => true, directory, url)
  t.after(async () => { await service.dispose() })
  const first = await service.open(input, false)
  const second = await service.open({ ...input, name: 'other', database: 'other' }, false)
  const deadline = Date.now() + 12000
  while (Date.now() < deadline) {
    if (service.list().find(row => row.id === first.id)?.health === 'offline') break
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  const listed = service.list()
  const failed = listed.find(row => row.id === first.id)
  const healthy = listed.find(row => row.id === second.id)
  assert.equal(failed?.health, 'offline')
  assert.equal(failed?.live, false)
  assert.equal(healthy?.health, 'ready')
  assert.equal(healthy?.live, true)
  const catalog = await service.request(second.id, second.generation, 'catalog', { kind: 'schemas' })
  assert.deepEqual(catalog.items, [])
  await new Promise(resolve => setTimeout(resolve, 600))
  assert.equal(service.list().find(row => row.id === first.id)?.health, 'offline')
})

test('same-login recover keeps generation and does not run reconnect', async t => {
  const directory = temporaryDirectory(t, 'database-lifecycle-')
  const url = pathToFileURL(join(process.cwd(), 'test/fixtures/session-revive-worker.mjs'))
  const service = new ConnectionService(() => true, directory, url, memoryPasswordProtector)
  t.after(async () => { await service.dispose() })
  const connected = await service.open({ ...input, rememberPassword: true }, false)
  const generation = connected.generation
  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    if (service.list()[0].health === 'degraded') break
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.equal(service.list()[0].health, 'degraded')
  const recovered = await service.update(connected.id, { ...input, password: '', useSavedPassword: true, rememberPassword: true })
  assert.equal(recovered.generation, generation)
  assert.equal(recovered.health, 'ready')
  assert.equal(recovered.live, true)
  assert.equal(recovered.version, 'session-revive-1')
})

test('failed recover keeps the profile offline without changing generation', async t => {
  const directory = temporaryDirectory(t, 'database-lifecycle-')
  const moduleUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/session-revive-worker.mjs'))
  moduleUrl.searchParams.set('failRevive', '1')
  const url = new URL(`data:text/javascript,import ${JSON.stringify(moduleUrl.href)}`)
  const service = new ConnectionService(() => true, directory, url, memoryPasswordProtector)
  t.after(async () => { await service.dispose() })
  const connected = await service.open({ ...input, rememberPassword: true }, false)
  const generation = connected.generation
  const deadline = Date.now() + 12000
  while (Date.now() < deadline) {
    if (service.list()[0].health === 'offline') break
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.equal(service.list()[0].health, 'offline')
  await assert.rejects(
    service.update(connected.id, { ...input, password: '', useSavedPassword: true, rememberPassword: true }),
    /无法恢复 CatalogSession/,
  )
  const listed = service.list()[0]
  assert.equal(listed.health, 'offline')
  assert.equal(listed.live, false)
  assert.equal(listed.generation, generation)
  assert.notEqual(listed.version, 'session-reconnected')
})

test('saved-password reconnect after disconnect creates a new worker', async t => {
  const directory = temporaryDirectory(t, 'database-lifecycle-')
  const url = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))
  const service = new ConnectionService(() => true, directory, url, memoryPasswordProtector)
  t.after(async () => { await service.dispose() })
  const connected = await service.open({ ...input, rememberPassword: true }, false)
  await service.disconnect(connected.id)
  const reopened = await service.open({ ...input, password: '', useSavedPassword: true, rememberPassword: true }, false, connected.id)
  assert.equal(reopened.id, connected.id)
  assert.notEqual(reopened.generation, connected.generation)
  assert.equal(reopened.live, true)
  const catalog = await service.request(reopened.id, reopened.generation, 'catalog', { kind: 'schemas' })
  assert.deepEqual(catalog.items, [])
})

test('changed login still replaces the worker after a test connection', async t => {
  const { service } = setup(t)
  const first = await service.open(input, false)
  const second = await service.open({ ...input, database: 'other', name: 'other' }, false, first.id)
  assert.equal(second.id, first.id)
  assert.notEqual(second.generation, first.generation)
  assert.equal(second.database, 'other')
})

