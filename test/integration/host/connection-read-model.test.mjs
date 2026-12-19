import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'

const startWaitInput = { dialect: 'mysql', name: 'bench', host: '127.0.0.1', port: 1, database: 'db', username: 'u', password: 'p', environment: 'dev' }

/** P1 行为锁：连接视图不得再为 lastRun 拉全量执行记录；快照保留 sharedQuery.sql 兼容投影。 */
test('list/state/getSharedQuery never scan the whole execution store', async t => {
  const root = temporaryDirectory(t, 'read-model-')
  let allCount = 0
  const executions = {
    all() { allCount += 1; return [] },
    recordsByConnection() { return new Map() },
    recordsFor() { return [] },
    get() { return undefined },
    dispose() {},
    storageDegraded: false,
  }
  const service = new ConnectionService(() => true, root, undefined, undefined, executions)
  t.after(() => service.dispose())

  const created = service.importConnections([
    connectionInput({ password: '', name: 'a' }),
    connectionInput({ password: '', name: 'b', host: 'b.test' }),
  ]).created
  assert.equal(created.length, 2)

  service.list()
  assert.equal(allCount, 0, 'list() 仍调用 executions.all()')
  service.state(created[0].id)
  assert.equal(allCount, 0, 'state(id) 仍调用 executions.all()')
  service.getSharedQuery(created[0].id)
  assert.equal(allCount, 0, 'getSharedQuery(id) 仍调用 executions.all()')

  service.activate(created[0].id)
  const refs = service.refs()
  assert.equal(refs.length, 2)
  assert.equal(refs.every(item => item.family === 'sql'), true)
  assert.equal(refs.filter(item => item.lastActive).length, 1)
})

test('list omits sharedQuery.sql while snapshot keeps it for old clients', async t => {
  const root = temporaryDirectory(t, 'read-model-compat-')
  const service = new ConnectionService(() => true, root)
  t.after(() => service.dispose())
  const created = service.importConnections([connectionInput({ password: '', name: 'a' })]).created[0]

  const document = service.getExecutionDocument(created.id)
  service.updateExecutionDocument(created.id, 'select 1', 'user', document.revision)
  const view = service.list()[0]
  const snapshot = service.snapshot().connections[0]
  assert.equal(view.workbench?.sharedQuery?.sql, '', 'list() 不应再带 sharedQuery.sql')
  assert.equal(snapshot.workbench?.sharedQuery?.sql, 'select 1', 'snapshot() 必须保留旧客户端兼容投影')

  const compact = service.snapshot(false).connections[0]
  assert.equal(compact.workbench?.sharedQuery?.sql, '', 'snapshot(false) 应可显式瘦身')
  assert.equal(service.getSharedQuery(created.id).sql, 'select 1', 'getSharedQuery 不受快照瘦身影响')
})

test('connection-start with a wait window reports the definite failure inline', async () => {
  const service = new ConnectionService(() => true, mkdtempSync(join(tmpdir(), 'dsh-start-wait-')))
  try {
    const started = await service.startConnectionWait({ ...startWaitInput }, 'op-wait', undefined, 8000)
    assert.equal(typeof started.connectionId, 'string')
    assert.equal(started.operationId, 'op-wait')
    assert.equal(started.connection, undefined)
    assert.match(started.failure ?? '', /ECONNREFUSED|连接失败|无法连接/)
  } finally { await service.dispose() }
})

test('connection-start without a wait window returns revision metadata with acceptance', async () => {
  const service = new ConnectionService(() => true, mkdtempSync(join(tmpdir(), 'dsh-start-wait-')))
  try {
    const receipt = await service.startConnectionWait({ ...startWaitInput }, 'op-nowait', undefined, 0)
    assert.deepEqual(Object.keys(receipt).sort(), ['connectionId', 'operationId', 'revision', 'structureRevision'])
    assert.equal(receipt.connectionId, service.list()[0].id)
    assert.ok(Number.isSafeInteger(receipt.revision))
    assert.ok(Number.isSafeInteger(receipt.structureRevision))
  } finally { await service.dispose() }
})
