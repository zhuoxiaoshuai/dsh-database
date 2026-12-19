import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConnectionScheduler } from '../../../src/host/connection-scheduler.ts'
import { readJsonFileSync } from '../../../src/host/json-file.ts'
import { SavedDatabaseConnections } from '../../../src/host/saved-connections.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { connectionApi } from '../../../src/host/connection-api.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
function response() {
  const res = new EventEmitter()
  res.destroyed = false
  res.writableEnded = false
  res.headersSent = false
  res.headers = {}
  res.setHeader = (name, value) => { res.headers[name] = value }
  res.writeHead = (status, headers = {}) => { res.status = status; res.headersSent = true; Object.assign(res.headers, headers) }
  res.end = body => { res.body = String(body || ''); res.writableEnded = true }
  res.destroy = () => { res.destroyed = true }
  return res
}

test('connection scheduler rejects excess global and per-connection waiters without occupying permits', async () => {
  for (const mode of ['global', 'per-connection']) {
    const scheduler = new ConnectionScheduler(1, 1, 1, 1, 30_000)
    const held = await scheduler.acquire('held')
    const pending = Array.from({ length: 512 }, (_, index) =>
      scheduler.acquire(mode === 'global' ? `queued-${index}` : 'held').then(permit => { permit.release(); return 'resolved' }, error => error))
    await assert.rejects(scheduler.acquire(mode === 'global' ? 'overflow' : 'held'), error =>
      error.code === 'connection_busy' && error.effect === 'none')
    assert.equal(scheduler.active('held'), 1)
    held.release()
    const outcomes = await Promise.all(pending)
    assert.ok(outcomes.every(outcome => outcome === 'resolved' || outcome.code === 'connection_busy'))
    for (const outcome of outcomes) if (outcome !== 'resolved') assert.equal(outcome.code, 'connection_busy')
    scheduler.close()
  }
})

test('JSON reader enforces its byte ceiling before parsing', t => {
  const { directory, cleanup } = temporaryDirectory('json-size-limit-')
  const path = join(directory, 'value.json')
  writeFileSync(path, '123456789')
  assert.throws(() => readJsonFileSync(path, 8), /安全读取上限/)
  assert.equal(readFileSync(path, 'utf8'), '123456789')
  assert.equal(readJsonFileSync(path, 9), 123456789)
})

test('oversized connection workspace is retained and protected from overwrite', t => {
  const { directory, cleanup } = temporaryDirectory('workspace-size-limit-')
  const store = new SavedDatabaseConnections(directory)
  writeFileSync(store.path, Buffer.alloc(16 * 1024 * 1024 + 1, 32))
  assert.throws(() => store.load(), /原文件已保留/)
  assert.throws(() => store.save({ connections: [] }), /未覆盖原文件/)
  assert.equal(readFileSync(store.path).length, 16 * 1024 * 1024 + 1)
})

test('oversized execution history degrades without replacing the source file', t => {
  const { directory, cleanup } = temporaryDirectory('execution-size-limit-')
  const path = join(directory, 'ai-executions.json')
  writeFileSync(path, Buffer.alloc(8 * 1024 * 1024 + 1, 32))
  const store = new ExecutionStore(directory)
  t.after(() => store.dispose())
  assert.equal(store.storageDegraded, true)
  assert.deepEqual(store.list('owner'), [])
  assert.equal(readFileSync(path).length, 8 * 1024 * 1024 + 1)
  assert.equal(existsSync(`${path}.corrupt.bak`), true)
})

test('connection API returns a terminal JSON error even when error serialization throws', async () => {
  const req = Readable.from([Buffer.from(JSON.stringify({ action: 'catalog', id: 'a', input: {} }))])
  req.method = 'POST'
  req.headers = { 'content-type': 'application/json' }
  const res = response()
  const brokenError = () => Object.defineProperty(new Error('hidden'), 'message', { get() { throw new Error('getter failed') } })
  const service = { request: async () => { throw brokenError() } }
  await connectionApi(service, {}, 'owner', req, res)
  assert.equal(res.status, 500)
  assert.equal(JSON.parse(res.body).error, '数据库请求未能完成，请刷新后重试。')
  assert.equal(res.writableEnded, true)
})

test('connection API destroys an already-started response instead of writing a second outcome', async () => {
  const req = Readable.from([Buffer.from(JSON.stringify({ action: 'catalog', id: 'a', input: {} }))])
  req.method = 'POST'
  req.headers = { 'content-type': 'application/json' }
  const res = response()
  res.headersSent = true
  const brokenError = () => Object.defineProperty(new Error('hidden'), 'message', { get() { throw new Error('getter failed') } })
  const service = { request: async () => { throw brokenError() } }
  await connectionApi(service, {}, 'owner', req, res)
  assert.equal(res.destroyed, true)
  assert.equal(res.writableEnded, false)
})
