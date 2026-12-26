import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { setup, openService, input, memoryPasswordProtector } from '../../../test/support/database-lifecycle.mjs'

// —— revive 灵敏度分级：请求级资源抖动不触发全局 revive ——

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
  const url = pathToFileURL(join(process.cwd(), 'test/fixtures/session-reconnect-fail-worker.mjs'))
  const { service } = openService(t, url)
  const first = await service.open(input, false)
  await assert.rejects(service.open({ ...input, password: 'wrong' }, false, first.id), /CatalogSession|无法建立/)
  const listed = service.list()[0]
  assert.equal(listed.id, first.id)
  assert.equal(listed.live, true)
  assert.equal(listed.health, 'ready')
  assert.equal(listed.generation, first.generation)
})

test('user SQL is executed once and never auto-replayed', async t => {
  const url = pathToFileURL(join(process.cwd(), 'test/fixtures/session-runtime-worker.mjs'))
  const { service } = openService(t, url)
  const connected = await service.open(input, false)
  const first = await service.request(connected.id, connected.generation, 'query', { schema: 'app', sql: 'SELECT 1' })
  const second = await service.request(connected.id, connected.generation, 'query', { schema: 'app', sql: 'SELECT 1' })
  assert.equal(first.rows[0][0], '1')
  assert.equal(second.rows[0][0], '2')
  // 人工 SQL 不做语句授权，host 不再下发 authorized，所以替身记录到 false 是预期行为：
  // 由 worker 侧自行解析，而不是复用 host 的分析结果。
  assert.equal(first.trustedAuthorization, false)
})

test('idle revive restores health without changing generation', async t => {
  const url = pathToFileURL(join(process.cwd(), 'test/fixtures/session-revive-worker.mjs'))
  const { service } = openService(t, url)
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
  const moduleUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/session-revive-worker.mjs'))
  moduleUrl.searchParams.set('failRevive', '1')
  // Worker entry URLs normalize away file URL queries; a data entry preserves
  // the search params on the imported fixture module's import.meta.url.
  const url = new URL(`data:text/javascript,import ${JSON.stringify(moduleUrl.href)}`)
  const { service } = openService(t, url)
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
  const url = pathToFileURL(join(process.cwd(), 'test/fixtures/session-revive-worker.mjs'))
  const { service } = openService(t, url, memoryPasswordProtector)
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
  const moduleUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/session-revive-worker.mjs'))
  moduleUrl.searchParams.set('failRevive', '1')
  const url = new URL(`data:text/javascript,import ${JSON.stringify(moduleUrl.href)}`)
  const { service } = openService(t, url, memoryPasswordProtector)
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
  const url = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))
  const { service } = openService(t, url, memoryPasswordProtector)
  const connected = await service.open({ ...input, rememberPassword: true }, false)
  await service.disconnect(connected.id)
  const reopened = await service.open({ ...input, password: '', useSavedPassword: true, rememberPassword: true }, false, connected.id)
  assert.equal(reopened.id, connected.id)
  assert.notEqual(reopened.generation, connected.generation)
  assert.equal(reopened.live, true)
  const catalog = await service.request(reopened.id, reopened.generation, 'catalog', { kind: 'schemas' })
  assert.deepEqual(catalog.items, [])
})
