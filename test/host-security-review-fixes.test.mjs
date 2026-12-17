import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { redactQueryResult } from '../src/host/ai-redaction.ts'
import { validateAiImportConnections } from '../src/host/ai-tools.ts'
import { connectionApi } from '../src/host/connection-api.ts'
import { ConversationWorkbenchStore } from '../src/host/conversation-workbench-store.ts'
import { ExecutionStore } from '../src/host/execution-store.ts'
import { runDdlSteps } from '../src/host/maintenance.mjs'
import { SavedDatabaseConnections } from '../src/host/saved-connections.ts'
import { SqlTemplateStore } from '../src/host/sql-template-store.ts'
import { WindowTokenStore } from '../src/host/register.ts'
import { resolvePluginTarball } from '../src/launch.ts'
import { temporaryDirectory } from './helpers.mjs'

const result = (value = 'value') => ({ columns: ['note'], rows: [[value]], truncated: false, elapsedMs: 1 })

function mockResponse() {
  const res = new EventEmitter()
  res.statusCode = 0
  res.headers = {}
  res.body = ''
  res.destroyed = false
  res.writableEnded = false
  res.headersSent = false
  res.setHeader = (name, value) => { res.headers[name] = value }
  res.writeHead = (status, headers = {}) => {
    res.statusCode = status
    res.headers = { ...res.headers, ...headers }
    res.headersSent = true
    return res
  }
  res.end = chunk => {
    if (chunk !== undefined) res.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
    res.writableEnded = true
    res.emit('finish')
  }
  res.destroy = () => { res.destroyed = true; res.emit('close') }
  return res
}

function mockRequest(body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))])
  req.method = 'POST'
  req.url = '/plugins/database/connections'
  req.headers = { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(JSON.stringify(body))) }
  req.socket = {}
  return req
}

async function apiCall(service, executions, owner, body) {
  const res = mockResponse()
  await connectionApi(service, executions, owner, mockRequest(body), res)
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined }
}

test('empty redaction rules still mask sensitive columns and credential-bearing values', () => {
  const base = { sql: 'SELECT password, note FROM users', tables: ['users'], columns: ['password', 'note'], rows: [['hunter2', 'Bearer abc.def.ghi']], truncated: false, elapsedMs: 1, executionId: 'e1' }
  const redacted = redactQueryResult(base)
  assert.deepEqual(redacted.redaction, ['mask', 'mask'])
  assert.equal(JSON.stringify(redacted).includes('hunter2'), false)
  assert.equal(JSON.stringify(redacted).includes('abc.def.ghi'), false)
  const ordinary = redactQueryResult({ ...base, sql: 'SELECT note FROM users', columns: ['note'], rows: [['secret']] })
  assert.deepEqual(ordinary.rows, [['secret']])
  const allowed = redactQueryResult({ ...base, rules: [{ column: 'password', action: 'allow' }] })
  assert.equal(allowed.redaction[0], 'mask')
})

test('window handoff is one-time, short-lived, and bound to peer and conversation', () => {
  let now = 1_000
  const tokens = new WindowTokenStore({ now: () => now, handoffTtlMs: 50, sessionTtlMs: 500 })
  const issued = tokens.issue('peer-1', 'conversation-1')
  const first = tokens.consumeHandoff(issued.token)
  assert.equal(first.grant.peerId, 'peer-1')
  assert.equal(first.grant.conversationId, 'conversation-1')
  assert.equal(first.grant.nonce, issued.nonce)
  assert.equal(tokens.consumeHandoff(issued.token), undefined)
  assert.deepEqual(tokens.authenticateSession(first.sessionToken), first.grant)
  now += 501
  assert.equal(tokens.authenticateSession(first.sessionToken), undefined)
})

test('execution release tombstones late results and clears persisted previews', async t => {
  const store = new ExecutionStore(temporaryDirectory(t, 'execution-tombstone-'))
  const finished = store.create({ conversationId: 'c1', operation: 'query' })
  store.complete(finished.executionId, 'succeeded', 'ok', result('first'))
  const running = store.create({ conversationId: 'c1', operation: 'query' })
  store.releaseConversation('c1')
  store.complete(finished.executionId, 'succeeded', 'late', result('second'))
  store.complete(running.executionId, 'succeeded', 'late', result('third'))
  assert.equal(store.get(finished.executionId, true).resultMissing, true)
  assert.equal(store.get(running.executionId, true).resultMissing, true)
  assert.equal(store.get(finished.executionId).resultPersisted, false)
  assert.equal(store.get(finished.executionId).events.some(event => event.kind === 'late-result'), false)
  const fresh = store.create({ conversationId: 'c1', operation: 'query' })
  store.complete(fresh.executionId, 'succeeded', 'ok', result('fresh'))
  assert.equal(store.get(fresh.executionId, true).result.rows[0][0], 'fresh')
  await store.dispose()
})

test('saved connection secret cache keeps only the current ciphertext and evicts deletes', async t => {
  let calls = 0
  const protector = {
    available: true,
    protect: async value => `cipher:${value}`,
    unprotect: async value => { calls += 1; return JSON.stringify({ id: 'c1', password: value.slice('cipher:'.length) }) },
  }
  const store = new SavedDatabaseConnections(temporaryDirectory(t, 'saved-secret-cache-'), protector)
  const settings = { name: 'fixture', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', username: 'reader', oracleMode: 'service', environment: 'sit' }
  const oldRow = { id: 'c1', settings, protectedPassword: 'cipher:old' }
  store.save({ connections: [oldRow] })
  assert.equal(await store.resolvePassword(oldRow), 'old')
  assert.equal(await store.resolvePassword(oldRow), 'old')
  assert.equal(calls, 1)
  const newRow = { ...oldRow, protectedPassword: 'cipher:new' }
  store.save({ connections: [newRow] })
  assert.equal(await store.resolvePassword(newRow), 'new')
  assert.equal(calls, 2)
  assert.equal(await store.resolvePassword(oldRow), 'old')
  assert.equal(calls, 3, 'the old ciphertext cache entry must be evicted')
  store.save({ connections: [] })
  assert.equal(await store.resolvePassword(newRow), 'new')
  assert.equal(calls, 4, 'delete must evict the remaining cache entry')
})

test('tidy empty id lists are no-ops and merge sources stay connection-scoped', async t => {
  const store = new SqlTemplateStore(temporaryDirectory(t, 'tidy-empty-ids-'))
  const saved = await store.publish({ sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: 'a', title: 'Old', action: 'create' })
  const batch = store.proposeTidy({ connectionId: 'a', sourceId: 'mysql', changes: [{ id: saved.id, kind: 'update', title: 'New' }] })
  assert.deepEqual(await store.applyTidy('a', batch.id, []), { applied: [], failed: [], remaining: 1 })
  assert.deepEqual(store.rejectTidy('a', batch.id, []), { remaining: 1 })
  assert.equal(store.get(saved.id).title, 'Old')
  const left = await store.publish({ sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: 'a', title: 'Left', action: 'create' })
  const right = await store.publish({ sql: 'SELECT id FROM customers', dialect: 'mysql', connectionId: 'a', title: 'Right', action: 'create' })
  const merged = await store.merge({ targetId: left.id, sourceIds: [right.id], sql: 'SELECT id FROM orders JOIN customers USING (id)', connectionId: 'a', dialect: 'mysql' })
  assert.deepEqual(store.mergeSourceRows(merged.id, 'other'), [])
  assert.deepEqual(store.mergeSourceRows(merged.id, 'a').map(row => row.id), [right.id])
  await store.whenIdle()
})

test('conversation workbench migration skips invalid newer candidates', t => {
  const root = temporaryDirectory(t, 'conversation-migration-')
  const directory = join(root, 'conversation-workbenches')
  mkdirSync(directory)
  const valid = join(directory, 'valid.json')
  const invalid = join(directory, 'invalid.json')
  writeFileSync(valid, JSON.stringify({ version: 2, workbenches: { c1: { schema: 'valid' } } }))
  writeFileSync(invalid, JSON.stringify({ version: 99, workbenches: { c2: { schema: 'invalid' } } }))
  const now = Date.now() / 1000
  utimesSync(valid, now - 20, now - 20)
  utimesSync(invalid, now, now)
  const store = new ConversationWorkbenchStore(root)
  assert.equal(store.load().workbenches.c1.schema, 'valid')
  assert.equal(store.load().workbenches.c2, undefined)
  assert.equal(readdirSync(root).includes('workspace-workbench.json'), true)
  assert.equal(JSON.parse(readFileSync(join(root, 'workspace-workbench.json'), 'utf8')).workbenches.c1.schema, 'valid')
})

test('DDL reconciliation rejects observed columns that do not match the approved operation', async () => {
  const before = { columns: [{ name: 'id' }], indexes: {}, constraints: {} }
  const revision = createHash('sha256').update(JSON.stringify(before)).digest('hex')
  const steps = [{ kind: 'addColumn', table: 't', afterTable: 't', sql: 'ALTER TABLE t ADD n NUMBER', state: 'not-run' }]
  const base = { steps, revision, expectedColumns: ['id'], operations: [{ kind: 'addColumn', column: { name: 'n', type: 'NUMBER' } }], dependencies: async () => {}, peek: async () => [], execute: async () => {} }
  const rejected = await runDdlSteps({ ...base, read: async () => before })
  assert.equal(rejected.status, 'unknown')
  assert.equal(rejected.steps[0].state, 'unknown')
  const accepted = await runDdlSteps({ ...base, read: async () => ({ ...before, columns: [...before.columns, { name: 'n' }] }) })
  assert.equal(accepted.status, 'success')
})

test('AI connection import rejects metadata targets and credential fields before import', () => {
  const invalid = validateAiImportConnections([
    { name: 'bad', dialect: 'mysql', host: 'metadata.google.internal', port: 3306, database: 'app', username: 'reader' },
    { name: 'creds', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', username: 'reader', password: 'secret' },
    { name: 'labelled', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', username: 'reader', environment: 'sit' },
  ])
  assert.equal(invalid.ok, false)
  assert.equal(invalid.errors.length, 3)
  assert.equal(invalid.errors[0].field, 'host')
  assert.equal(invalid.errors[1].field, 'password')
  // 环境标签是写权限闸门，AI 导入不能自带标签；连接登记后固定 unset。
  assert.equal(invalid.errors[2].field, 'environment')
  const valid = validateAiImportConnections([{ name: 'ok', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', username: 'reader' }])
  assert.equal(valid.ok, true)
})

test('execution API never lists, reads, cancels, or waits into another conversation', async t => {
  const executions = new ExecutionStore(temporaryDirectory(t, 'execution-api-owner-'))
  const own = executions.create({ conversationId: 'owner-a', connectionId: 'db-a', operation: 'query' })
  executions.complete(own.executionId, 'succeeded', 'ok', result('own'))
  const foreign = executions.create({ conversationId: 'owner-b', connectionId: 'db-b', operation: 'query' })
  const service = { storageDegraded: false }
  const listed = await apiCall(service, executions, 'owner-a', { action: 'execution-list' })
  assert.deepEqual(listed.body.items.map(row => row.executionId), [own.executionId])
  assert.equal((await apiCall(service, executions, 'owner-a', { action: 'execution-get', executionId: foreign.executionId })).status, 404)
  assert.equal((await apiCall(service, executions, 'owner-a', { action: 'execution-cancel', executionId: foreign.executionId })).status, 404)
  assert.equal(executions.get(foreign.executionId).status, 'preparing')
  const waited = await apiCall(service, executions, 'owner-a', { action: 'execution-wait', revision: -1 })
  assert.deepEqual(waited.body.items.map(row => row.executionId), [own.executionId])
  await executions.dispose()
})

test('tarball resolution uses semver prerelease ordering across all directories', t => {
  const first = temporaryDirectory(t, 'tarball-first-')
  const second = temporaryDirectory(t, 'tarball-second-')
  writeFileSync(join(first, 'dsh-db-suite-1.0.0.tgz'), '')
  writeFileSync(join(first, 'dsh-db-suite-2.0.0-alpha.tgz'), '')
  writeFileSync(join(second, 'dsh-db-suite-2.0.0.tgz'), '')
  writeFileSync(join(second, 'dsh-db-suite-99.invalid.tgz'), '')
  assert.equal(resolvePluginTarball({}, [first, second]), join(second, 'dsh-db-suite-2.0.0.tgz'))
  writeFileSync(join(second, 'dsh-db-suite-3.0.0-beta.2.tgz'), '')
  writeFileSync(join(second, 'dsh-db-suite-3.0.0-beta.10.tgz'), '')
  assert.equal(resolvePluginTarball({}, [first, second]), join(second, 'dsh-db-suite-3.0.0-beta.10.tgz'))
  writeFileSync(join(first, 'dsh-db-suite-4.0.0.tgz'), '')
  writeFileSync(join(second, 'dsh-db-suite-4.0.0.tgz'), '')
  assert.equal(resolvePluginTarball({}, [first, second]), join(first, 'dsh-db-suite-4.0.0.tgz'))
})
