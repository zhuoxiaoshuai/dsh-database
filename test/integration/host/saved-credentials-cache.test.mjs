import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SavedDatabaseConnections } from '../../../src/host/saved-connections.ts'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
const encode = value => Buffer.from(value, 'utf8').toString('base64')
const decode = value => Buffer.from(value, 'base64').toString('utf8')

function countingProtector() {
  const calls = { protect: 0, unprotect: 0, unprotectBatch: 0 }
  const protector = {
    available: true,
    protect: async value => { calls.protect += 1; return encode(value) },
    unprotect: async value => { calls.unprotect += 1; return decode(value) },
    unprotectBatch: async values => { calls.unprotectBatch += 1; return values.map(decode) },
  }
  return { protector, calls }
}

const savedRow = (id, password) => ({
  id,
  settings: connectionInput({ name: id, password: undefined }),
  protectedPassword: encode(JSON.stringify({ id, password })),
})

test('primeSecrets resolves every saved credential in one batch and caches by ciphertext', async t => {
  const { directory, cleanup } = temporaryDirectory('dsh-credential-cache-')
  t.after(cleanup)
  const { protector, calls } = countingProtector()
  const store = new SavedDatabaseConnections(directory, protector)
  const rows = [savedRow('c1', 'p1'), savedRow('c2', 'p2'), savedRow('c3', 'p3')]
  store.save({ connections: rows })

  await store.primeSecrets(store.load().connections)
  assert.equal(calls.unprotectBatch, 1)
  assert.equal(calls.unprotect, 0)
  assert.deepEqual(await Promise.all(rows.map(row => store.resolvePassword(row))), ['p1', 'p2', 'p3'])
  assert.equal(calls.unprotectBatch, 1)
  assert.equal(calls.unprotect, 0)

  // 全部命中缓存时重复 prime 不再触发任何外部调用。
  await store.primeSecrets(store.load().connections)
  assert.equal(calls.unprotectBatch, 1)

  // 改过密码的连接密文变了，只重新解这一条，旧密文不会被误用。
  const changed = { ...rows[1], protectedPassword: encode(JSON.stringify({ id: 'c2', password: 'new' })) }
  const next = [rows[0], changed, rows[2]]
  store.save({ connections: next })
  await store.primeSecrets(next)
  assert.equal(calls.unprotectBatch, 2)
  assert.equal(await store.resolvePassword(changed), 'new')
})

test('scheduled credential warm decrypts saved secrets once after the first snapshot', async t => {
  const { directory, cleanup } = temporaryDirectory('dsh-credential-warm-')
  t.after(cleanup)
  const { protector, calls } = countingProtector()
  new SavedDatabaseConnections(directory, protector).save({ connections: [savedRow('c1', 'p1'), savedRow('c2', 'p2')] })
  const service = new ConnectionService({ sessionValid: () => true, storageDirectory: directory, protector, credentialWarmDelayMs: 0 })
  t.after(() => service.dispose())
  service.scheduleCredentialWarm()
  service.scheduleCredentialWarm()
  for (let i = 0; i < 50 && calls.unprotectBatch === 0; i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(calls.unprotectBatch, 1)
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(calls.unprotectBatch, 1, '首屏预热只跑一批，重复调度不再解密')
})

test('Windows DPAPI batch keeps order and round-trips', { skip: process.platform !== 'win32' }, async () => {
  const { windowsPasswordProtector } = await import('../../../src/password-protector.ts')
  const plain = JSON.stringify({ id: 'c1', password: 'p@ss' })
  const ciphertext = await windowsPasswordProtector.protect(plain)
  const [batch, single] = await Promise.all([
    windowsPasswordProtector.unprotectBatch?.([ciphertext, ciphertext, ciphertext]),
    windowsPasswordProtector.unprotect(ciphertext),
  ])
  assert.deepEqual(batch, [plain, plain, plain])
  assert.equal(single, plain)
})

test('reopening a saved login reuses ciphertext and never re-encrypts', async t => {
  const { directory, cleanup } = temporaryDirectory('dsh-credential-reuse-')
  t.after(cleanup)
  const workerUrl = new URL(pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs')))
  const { protector, calls } = countingProtector()
  const input = connectionInput()
  const first = new ConnectionService(() => true, directory, workerUrl, protector)
  t.after(() => first.dispose())
  const connected = await first.open({ ...input, rememberPassword: true }, false)
  assert.equal(calls.protect, 1)
  assert.equal(connected.hasPassword, true)
  await first.dispose()

  const restored = new ConnectionService(() => true, directory, workerUrl, protector)
  t.after(() => restored.dispose())
  const live = await restored.open({ ...input, password: '', useSavedPassword: true, rememberPassword: true }, false, connected.id)
  assert.equal(live.live, true)
  assert.equal(calls.protect, 1, '复用已保存密码时不应再加密一次')
  assert.equal(calls.unprotectBatch, 1, '进程重启后首次重连只批量解密一次')
  assert.equal(restored.list().find(row => row.id === connected.id)?.hasPassword, true)
  const persisted = readFileSync(join(directory, 'database-workspace.json'), 'utf8')
  assert.doesNotMatch(persisted, /secret/)
  assert.match(persisted, /protectedPassword/)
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
