import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setup, input } from '../../../test/support/database-lifecycle.mjs'
import { connectionOwnsSchema } from '../../../src/shared/workbench.ts'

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

test('query tabs and active connection are workspace-wide; visible schemas are shared', async t => {
  const { service, directory } = setup(t, owner => owner === 'owner-a' || owner === 'owner-b')
  const connected = await service.open(input, false)
  service.activate(connected.id)
  service.saveWorkbench(connected.id, { queryTabs: [{ id: 'a', name: 'A', sql: 'SELECT a' }] })
  const revision = service.snapshot().revision
  assert.throws(() => service.saveWorkbench(connected.id, { queryTabs: [], visibleSchemas: ['ghost'] }), /单独/)
  service.saveVisibleSchemas(connected.id, ['app'])
  assert.ok(service.snapshot().revision > revision)
  const snapshot = service.snapshot()
  assert.equal(Object.hasOwn(snapshot, 'openIds'), false)
  assert.equal(snapshot.lastActiveId, connected.id)
  // 工作台全局一份：任何入口读到的都是同一份页签。
  assert.equal(snapshot.connections[0].workbench?.queryTabs?.[0].sql, 'SELECT a')
  assert.deepEqual(snapshot.connections[0].workbench?.visibleSchemas, ['app'])
  assert.equal(service.snapshot().connections[0].workbench?.queryTabs?.[0].sql, 'SELECT a')
  const disk = JSON.parse(readFileSync(join(directory, 'database-workspace.json'), 'utf8'))
  assert.equal(disk.lastActiveId, undefined)
  assert.equal(disk.openIds, undefined)
  assert.deepEqual(disk.connections[0].visibleSchemas, ['app'])
  assert.equal(disk.connections[0].workbench, undefined)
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
