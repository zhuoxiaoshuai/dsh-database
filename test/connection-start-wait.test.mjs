import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConnectionService } from '../src/host/connection-service.ts'

const input = { dialect: 'mysql', name: 'bench', host: '127.0.0.1', port: 1, database: 'db', username: 'u', password: 'p', environment: 'dev' }

test('connection-start with a wait window reports the definite failure inline', async () => {
  const service = new ConnectionService(() => true, mkdtempSync(join(tmpdir(), 'dsh-start-wait-')))
  try {
    const started = await service.startConnectionWait({ ...input }, 'op-wait', undefined, 8000)
    assert.equal(typeof started.connectionId, 'string')
    assert.equal(started.operationId, 'op-wait')
    assert.equal(started.connection, undefined)
    assert.match(started.failure ?? '', /ECONNREFUSED|连接失败|无法连接/)
  } finally { await service.dispose() }
})

test('connection-start without a wait window returns revision metadata with acceptance', async () => {
  const service = new ConnectionService(() => true, mkdtempSync(join(tmpdir(), 'dsh-start-wait-')))
  try {
    const receipt = await service.startConnectionWait({ ...input }, 'op-nowait', undefined, 0)
    assert.deepEqual(Object.keys(receipt).sort(), ['connectionId', 'operationId', 'revision', 'structureRevision'])
    assert.equal(receipt.connectionId, service.list()[0].id)
    assert.ok(Number.isSafeInteger(receipt.revision))
    assert.ok(Number.isSafeInteger(receipt.structureRevision))
  } finally { await service.dispose() }
})
