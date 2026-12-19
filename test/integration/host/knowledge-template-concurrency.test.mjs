import {dispatchTemplate} from '../../support/template-dispatch.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SqlTemplateStore } from '../../../src/host/sql-template-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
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
