import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { readFileSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import { connectionBridge } from '../src/client/connection-bridge.ts'
import { connectionApi } from '../src/host/connection-api.ts'
import { ConnectionService } from '../src/host/connection-service.ts'
import { ExecutionStore } from '../src/host/execution-store.ts'
import { connectionInput, temporaryDirectory } from './helpers.mjs'

test('connection bridge separates required host, delegated window, and standalone preview endpoints', async () => {
  const previousFetch = globalThis.fetch
  const urls = []
  globalThis.fetch = async url => { urls.push(String(url)); return { ok: true, json: async () => ({ connections: [] }) } }
  try {
    const base = { mode: 'host', connections: [], tables: () => [], execute: async () => ({}) }
    await connectionBridge('conversation 1', base).listWorkspace()
    await connectionBridge('conversation 1', base, false, true).listWorkspace()
    await connectionBridge('local-preview', base, true).listWorkspace()
    // 布局请求只带页签身份：会话 id 只出现在执行侧动作里，切/删会话不影响页签。
    await connectionBridge('conversation 1', base, false, false, 'tab-7').listWorkspace()
    assert.deepEqual(urls, [
      '/plugins/database/connections?compact=1',
      '/plugins/database/window/connections?compact=1',
      '/api/database/connections?compact=1',
      '/plugins/database/connections?paneId=tab-7&compact=1',
    ])
  } finally { globalThis.fetch = previousFetch }
})

test('source request bridge binds action to saved connection identity and generation', async () => {
  const calls = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options, body: JSON.parse(options.body) })
    return { ok: true, json: async () => ({ ok: true }) }
  }
  try {
    const bridge = connectionBridge('conversation 1', { mode: 'host', connections: [], tables: () => [], execute: async () => ({}) }, false, false, 'tab-7')
    const connection = { id: 'connection-1', generation: 'generation-2', dialect: 'redis', database: '0', live: true }
    assert.deepEqual(await bridge.sourceRequest(connection, 'redis-scan', { cursor: '0' }), { ok: true })
    assert.deepEqual(await bridge.redis(connection, 'redis-key', { key: 'a' }), { ok: true })
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[0].body, { action: 'redis-scan', id: 'connection-1', generation: 'generation-2', input: { cursor: '0' } })
    assert.deepEqual(calls[1].body, { action: 'redis-key', id: 'connection-1', generation: 'generation-2', input: { key: 'a' } })
    // 数据源读写不是会话侧数据：只带 paneId，不再带 conversationId。
    assert.match(calls[0].url, /paneId=tab-7/)
    assert.doesNotMatch(calls[0].url, /conversationId/)
    assert.equal(calls[0].options.credentials, 'same-origin')
  } finally { globalThis.fetch = previousFetch }
})

test('Redis HTTP actions preserve worker input, errors, and record ownership', async t => {
  const directory = temporaryDirectory(t, 'redis-http-')
  const marker = join(directory, 'dispatch.jsonl')
  const executions = new ExecutionStore(directory)
  const service = new ConnectionService(() => true, directory, undefined, undefined, executions, undefined,
    () => new Worker(new URL('./fixtures/redis-queue-worker.mjs', import.meta.url), { workerData: { marker } }))
  t.after(async () => { await service.dispose(); executions.dispose() })
  const { id, generation } = await service.open(connectionInput({ dialect: 'redis', database: '4', port: 6379 }), false)
  const call = async (action, input, identity = {}) => {
    const req = Readable.from([Buffer.from(JSON.stringify({ action, id, generation, input, ...identity }))])
    req.method = 'POST'
    req.headers = { 'content-type': 'application/json' }
    const res = new EventEmitter()
    res.writeHead = status => { res.status = status }
    res.end = body => { res.writableEnded = true; res.body = JSON.parse(body) }
    await connectionApi(service, executions, 'owner', req, res)
    return { status: res.status, body: res.body }
  }
  const scan = await call('redis-scan', { database: 2, cursor: '7', match: 'item:*', command: 'ignored' })
  assert.deepEqual(scan, { status: 200, body: { cursor: '0', keys: ['fixture:key'] } })
  const key = '\\x41\u00ff'
  assert.equal((await call('redis-key', { key, operation: 'delete', command: 'ignored', args: ['ignored'] })).status, 200)
  await call('redis-key-suggest', { prefix: 'item:', database: '2' })
  assert.equal((await call('redis-metadata', {})).body.source, 'docs')
  assert.equal(executions.list('owner').length, 0)
  assert.equal((await call('redis-command', { command: 'PING', database: 2 }, { actor: 'ai', owner: 'forged' })).body.result.value, 'OK')
  const [record] = executions.list('owner')
  assert.equal(record.initiator, 'user')
  assert.equal(record.conversationId, undefined)
  const sent = readFileSync(marker, 'utf8').trim().split('\n').map(JSON.parse)
  assert.deepEqual(sent.map(item => [item.action, item.input]), [
    ['redis-scan', { connectionId: id, cursor: '7', match: 'item:*', database: '2' }],
    ['redis-key', { connectionId: id, key, operation: 'delete' }],
    ['redis-key-suggest', { connectionId: id, prefix: 'item:', database: '2' }],
    ['redis-command', { connectionId: id, args: ['PING'], bytes: [false], database: '2' }],
  ])
  const invalid = await call('redis-scan', { database: '01' }, { generation: 'old' })
  assert.equal(invalid.status, 400)
  assert.match(invalid.body.error, /DB 编号/)
  const stale = await call('redis-scan', {}, { generation: 'old' })
  assert.equal(stale.body.code, 'connection_stale')
  const missing = await call('redis-scan', {}, { id: 'missing' })
  assert.equal(missing.body.code, 'connection_offline')
  assert.equal((await call('nacos-request', { operation: 'redis-key', key, value: 'unexpected' })).status, 400)
  assert.equal(readFileSync(marker, 'utf8').trim().split('\n').length, sent.length)
})

test('maintenance actions preserve their wire, default, and error semantics through the real SQLite worker', async () => {
  const { directory, cleanup } = temporaryDirectory('dsh-maintenance-wire-')
  const filePath = join(directory, 'sample.db')
  const db = new DatabaseSync(filePath)
  try { db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)') } finally { db.close() }
  const service = new ConnectionService({ storageDirectory: directory, warmOptions: { enabled: false } })
  const previousFetch = globalThis.fetch
  const statuses = []
  globalThis.fetch = async (_url, options) => {
    const request = Readable.from([Buffer.from(options.body)])
    request.method = options.method
    request.headers = { 'content-type': options.headers['Content-Type'] }
    const response = new EventEmitter()
    response.writeHead = status => { response.status = status }
    response.end = body => { response.writableEnded = true; response.body = JSON.parse(body) }
    await connectionApi(service, {}, 'owner', request, response)
    statuses.push(response.status)
    return { ok: response.status === 200, status: response.status, json: async () => response.body }
  }
  try {
    const connection = await service.open({ dialect: 'sqlite', name: 'sample', filePath, database: 'main', environment: 'sit' }, false)
    const bridge = connectionBridge('owner', { mode: 'host', connections: [], tables: () => [], execute: async () => ({}) })
    const maintenance = input => bridge.maintenance(connection, input)
    const target = { schema: 'main', table: 'items' }

    const capability = await maintenance({ kind: 'capability', ...target })
    assert.equal(capability.source, 'table', 'omitted source retains the table default')
    assert.equal(capability.canInsert, true)
    assert.deepEqual(capability.primaryKeys, ['id'])
    assert.deepEqual(await maintenance({ kind: 'enable', enabled: true, capabilityId: capability.id }), { enabled: true })
    const insert = { kind: 'preview', ...target, operation: { kind: 'insert', values: { name: 'One' } } }
    const rejectedPreview = await maintenance(insert)
    assert.deepEqual([rejectedPreview.kind, rejectedPreview.expectedRows, rejectedPreview.params], ['dml', 1, ['One']])
    assert.equal(Object.hasOwn(rejectedPreview, 'before'), false)
    assert.deepEqual(await maintenance({ kind: 'reject', id: rejectedPreview.id }), { rejected: true })
    await assert.rejects(maintenance({ kind: 'execute', id: rejectedPreview.id, confirmed: true }), /审批已失效/)
    assert.equal(statuses.at(-1), 400)
    const savedPreview = await maintenance(insert)
    const saved = await maintenance({ kind: 'execute', id: savedPreview.id, confirmed: true })
    assert.deepEqual([saved.status, saved.affectedRows], ['success', 1])

    const ddl = await maintenance({ kind: 'ddl-preview', ...target, operations: [{ kind: 'addColumn', column: { name: 'note', type: 'TEXT' } }] })
    assert.equal(ddl.kind, 'ddl')
    assert.deepEqual(ddl.before.columns.map(column => column.name), ['id', 'name'])
    assert.deepEqual(ddl.steps.map(step => step.state), ['not-run'])
    const altered = await maintenance({ kind: 'execute', id: ddl.id, confirmed: true })
    assert.equal(altered.status, 'success')
    assert.deepEqual(altered.steps.map(step => step.state), ['success'])
    assert.deepEqual(await maintenance({ kind: 'enable' }), { enabled: false })
    await assert.rejects(maintenance(insert), /先人工开启/)
    assert.equal(statuses.at(-1), 400)
  } finally {
    globalThis.fetch = previousFetch
    try { await service.dispose() } finally { cleanup() }
  }
})
