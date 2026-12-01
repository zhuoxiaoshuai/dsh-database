import {dispatchTemplate} from './helpers/template-dispatch.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SqlTemplateStore } from '../src/host/sql-template-store.ts'
import { temporaryDirectory } from './helpers.mjs'

const connectionId = '11111111-1111-4111-8111-111111111111'
const create = (store, dialect = 'mysql') => store.publish({ connectionId, dialect, action: 'create', title: 'Original', sql: 'SELECT id FROM orders' })
for (const dialect of ['mysql', 'oracle']) test(`${dialect} obsolete family base rejects publish and metadata merge after tidy approval`, async t => {
  const store = new SqlTemplateStore(temporaryDirectory(t, 'knowledge-family-'))
  const first = await create(store, dialect)
  await store.whenIdle()
  const batch = store.proposeTidy({ connectionId, sourceId: dialect, changes: [{ id: first.id, kind: 'update', sql: 'SELECT id, status FROM orders', title: 'Approved' }] })
  assert.equal((await store.applyTidy(connectionId, batch.id)).applied.length, 1)
  for (const action of ['newVersion', 'mergeMeta']) await assert.rejects(store.publish({ connectionId, dialect, action, targetId: first.id, expectedVersion: 1, sql: 'SELECT id, name FROM orders', title: 'Stale' }), /已被其他人更新/)
  assert.equal(store.ensure().templates.length, 2)
  assert.equal(store.search('', dialect, connectionId)[0].title, 'Approved')
})

test('concurrent SQL parses cannot allocate two versions from the same base', async t => {
  const store = new SqlTemplateStore(temporaryDirectory(t, 'knowledge-race-'))
  const first = await create(store)
  await store.whenIdle()
  const replies = await Promise.allSettled(['name', 'status'].map(column => store.publish({ connectionId, dialect: 'mysql', action: 'newVersion', targetId: first.id, expectedVersion: first.version, title: column, sql: `SELECT id, ${column} FROM orders` })))
  assert.equal(replies.filter(row => row.status === 'fulfilled').length, 1)
  assert.equal(replies.filter(row => row.status === 'rejected').length, 1)
  assert.deepEqual(store.ensure().templates.map(row => row.version), [1, 2])
})

test('SQL editor snapshot detects metadata-only approval without advancing body version', async t => {
  const store = new SqlTemplateStore(temporaryDirectory(t, 'knowledge-snapshot-'))
  const first = await create(store)
  await store.whenIdle()
  const loaded = store.get(first.id)
  const batch = store.proposeTidy({ connectionId, sourceId: 'mysql', changes: [{ id: first.id, kind: 'update', title: 'Approved metadata' }] })
  await store.applyTidy(connectionId, batch.id)
  assert.equal(store.get(first.id).version, 1)
  await assert.rejects(dispatchTemplate(store, { action: 'template-publish', connectionId, dialect: 'mysql', publishAction: 'newVersion', targetId: first.id, expectedVersion: 1,
    expectedSnapshot: { text: loaded.originalSql, title: loaded.title, summary: loaded.summary, tags: loaded.tags }, sql: 'SELECT id, name FROM orders', title: 'Old metadata' }), /已被其他人更新/)
  assert.equal(store.ensure().templates.length, 1)
})

for (const count of [49, 50, 51, 100]) test(`knowledge restart preserves ${count} published items and pending batches`, t => {
  const directory = temporaryDirectory(t, 'knowledge-capacity-')
  const store = new SqlTemplateStore(directory)
  for (let index = 0; index < count; index++) {
    const connectionId = `connection-${index}`
    const item = store.publishKnowledge({ sourceId: 'redis', connectionId, text: `GET key-${index}`, title: `Item ${index}` })
    store.proposeTidy({ sourceId: 'redis', connectionId, changes: [{ id: item.id, kind: 'update', title: `Approved ${index}` }] })
  }
  const before = readFileSync(store.path, 'utf8')
  const restored = new SqlTemplateStore(directory)
  assert.equal(restored.ensure().commands.length, count)
  assert.equal(restored.ensure().tidies.length, count)
  assert.equal(restored.getTidy('connection-0').changes.length, 1)
  assert.equal(readFileSync(store.path, 'utf8'), before)
})

test('merge re-validates after the parse instead of overwriting a concurrent version', async t => {
  const store = new SqlTemplateStore(temporaryDirectory(t, 'knowledge-merge-race-'))
  const target = await create(store)
  const source = await store.publish({ connectionId, dialect: 'mysql', action: 'create', title: 'Source', sql: 'SELECT id FROM customers' })
  await store.whenIdle()
  // 先入队的解析先完成：publish 在 merge 的 await 期间提交了一个新版本。
  const publishing = store.publish({ connectionId, dialect: 'mysql', action: 'newVersion', targetId: target.id, expectedVersion: target.version, title: 'Newer', sql: 'SELECT id, name FROM orders' })
  const merging = store.merge({ connectionId, dialect: 'mysql', targetId: target.id, sourceIds: [source.id], sql: 'SELECT id, name FROM orders JOIN customers USING (id)' })
  const [bumped, merged] = await Promise.allSettled([publishing, merging])
  // 用解析前的旧快照提交，会把这次并发写入整体覆盖掉（回执还宣称合并前的取数仍然成立）。
  assert.equal(bumped.status, 'fulfilled')
  assert.equal(merged.status, 'rejected')
  assert.match(merged.reason.message, /已被其他人更新/)
  assert.ok(store.ensure().templates.some(row => row.title === 'Newer'), '并发提交的新版本不能被旧快照覆盖')
})

test('merge refuses to write past the capacity the loader enforces', async t => {
  const directory = temporaryDirectory(t, 'knowledge-merge-capacity-')
  const store = new SqlTemplateStore(directory)
  const target = await create(store)
  const source = await store.publish({ connectionId, dialect: 'mysql', action: 'create', title: 'Source', sql: 'SELECT id FROM customers' })
  // 用未发布迁移补到 500 条：再合并一行就越过加载侧上限，重启后整库拒载。
  let filled = 2
  while (filled < 500) {
    const batch = Math.min(20, 500 - filled)
    await store.ingestUnpublished(Array.from({ length: batch }, (_, index) => `SELECT id, note FROM audit_${filled + index}`), 'mysql')
    filled += batch
  }
  await store.whenIdle()
  assert.equal(store.ensure().templates.length, 500)
  await assert.rejects(store.merge({ connectionId, dialect: 'mysql', targetId: target.id, sourceIds: [source.id], sql: 'SELECT id, name FROM orders JOIN customers USING (id)' }), /已达上限/)
  assert.equal(store.ensure().templates.length, 500)
  assert.doesNotThrow(() => new SqlTemplateStore(directory).ensure())
})

test('ingesting unpublished SQL stops at the capacity the loader enforces', async t => {
  const directory = temporaryDirectory(t, 'knowledge-ingest-capacity-')
  const store = new SqlTemplateStore(directory)
  // 遗留连接迁移按连接各来一次（每次最多 20 条），累计不能把库写成重启后打不开。
  for (let round = 0; round < 30; round += 1) {
    await store.ingestUnpublished(Array.from({ length: 20 }, (_, index) => `SELECT id FROM migrate_${round}_${index}`), 'mysql')
  }
  await store.whenIdle()
  assert.equal(store.ensure().templates.length, 500)
  assert.equal(new SqlTemplateStore(directory).ensure().templates.length, 500)
})
