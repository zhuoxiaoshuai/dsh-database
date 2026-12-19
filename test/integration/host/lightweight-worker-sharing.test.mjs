import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
const sharedFixture = pathToFileURL(join(process.cwd(), 'test/fixtures/redis-shared-worker.mjs'))
const connectionWorker = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))
const redisInput = name => ({ name, dialect: 'redis', host: 'cache.test', port: 6379, database: '0', username: 'reader', password: 'secret', environment: 'sit' })

/** 轻源共享 worker 的宿主侧接线：redis 方言交给共享协议夹具，其余方言仍走原夹具。 */
function setupShared(t, created = []) {
  const directory = temporaryDirectory(t, 'redis-sharing-')
  const service = new ConnectionService(() => true, directory, connectionWorker, undefined, undefined, undefined,
    url => {
      const worker = new Worker(String(url).includes('redis-worker') ? sharedFixture : url,
        { resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 } })
      created.push(worker)
      return worker
    })
  t.after(async () => { await service.dispose() })
  return { service }
}

// redis 方言的合法动作只有 redis-*，用 redis-metadata 驱动共享分桶回执。
const meta = (service, connection, input = {}) => service.request(connection.id, connection.generation, 'redis-metadata', input)

test('should reuse one worker thread when two lightweight connections use the same dialect', async t => {
  const { service } = setupShared(t)
  const first = await service.open(redisInput('cache-a'), false)
  const second = await service.open(redisInput('cache-b'), false)
  // Act：两个连接各自发起一次请求，回执里的线程标识由夹具按真实 threadId 生成。
  const firstThread = (await meta(service, first)).items[0].name
  const secondThread = (await meta(service, second)).items[0].name
  // Assert：同方言连接共用同一线程与同一分桶表。
  assert.equal(firstThread, secondThread)
  assert.deepEqual((await meta(service, second)).items[0].buckets.sort(), [first.id, second.id].sort())
})

test('should keep the sibling connection serving when one shared-bucket connection disconnects', async t => {
  const { service } = setupShared(t)
  const first = await service.open(redisInput('cache-a'), false)
  const second = await service.open(redisInput('cache-b'), false)
  await meta(service, second)
  // Act：只断开第一个连接。
  await service.disconnect(first.id)
  // Assert：第二个连接照常服务，且共享线程只摘掉了被动连接的分桶。
  const after = await meta(service, second)
  assert.equal(after.items[0].closedBuckets.includes(first.id), true)
  assert.equal(after.items[0].buckets.includes(first.id), false)
  assert.equal(after.items[0].buckets.includes(second.id), true)
})

test('should drop every connection bound to a shared worker when the worker exits', async t => {
  const { service } = setupShared(t)
  const first = await service.open(redisInput('cache-a'), false)
  const second = await service.open(redisInput('cache-b'), false)
  // Act：夹具按指令自行退出，模拟共享载体崩溃。
  await assert.rejects(meta(service, second, { kind: 'crash' }))
  await new Promise(resolve => setTimeout(resolve, 80))
  // Assert：挂在同一载体上的所有连接都被标记为不可用，而不是只清当前请求的那一条。
  const live = new Map(service.list().map(row => [row.id, row.live]))
  assert.equal(live.get(first.id), false)
  assert.equal(live.get(second.id), false)
})

test('should preserve the live bucket and listeners when a replacement candidate fails', async t => {
  const created = []
  const { service } = setupShared(t, created)
  const original = await service.open(redisInput('cache-a'), false)
  const listenerCount = created[0].listenerCount('message')
  await assert.rejects(service.open({ ...redisInput('replacement'), host: 'fail.test' }, false, original.id))
  const after = await meta(service, original)
  assert.deepEqual(after.items[0].buckets, [original.id])
  assert.equal(created[0].listenerCount('message'), listenerCount)
})

test('should adopt a replacement bucket without retiring the new connection', async t => {
  const { service } = setupShared(t)
  const original = await service.open(redisInput('cache-a'), false)
  const replacement = await service.open(redisInput('replacement'), false, original.id)
  assert.equal(replacement.id, original.id)
  const after = await meta(service, replacement)
  assert.deepEqual(after.items[0].buckets, [replacement.id])
  assert.deepEqual(after.items[0].closedBuckets, [])
})

test('should give autonomous workers to heavyweight dialects', async t => {
  const { service } = setupShared(t)
  const lightweight = await service.open(redisInput('cache-a'), false)
  const heavyweight = await service.open({ name: 'sql-a', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', username: 'reader', password: 'secret', environment: 'sit' }, false)
  // Assert：重源仍走独占载体，轻源共享线程照常服务。
  assert.equal(heavyweight.dialect, 'mysql')
  assert.equal((await meta(service, lightweight)).items[0].name.startsWith('thread-'), true)
  assert.equal((await service.request(heavyweight.id, heavyweight.generation, 'query', { sql: 'SELECT 1' })).rows.length, 1)
})
