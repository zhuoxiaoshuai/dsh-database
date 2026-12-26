import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SqlTemplateStore } from '../../../src/host/sql-template-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'

// 容量测试只关心落盘与重启加载上限；跳过 500 条后台补解析，避免为容量断言同步解析历史 SQL。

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

test('merge refuses to write past the capacity the loader enforces', async t => {
  const directory = temporaryDirectory(t, 'knowledge-merge-capacity-')
  const store = new SqlTemplateStore(directory)
  const target = await store.publish({ connectionId: '11111111-1111-4111-8111-111111111111', dialect: 'mysql', action: 'create', title: 'Original', sql: 'SELECT id FROM orders' })
  const source = await store.publish({ connectionId: '11111111-1111-4111-8111-111111111111', dialect: 'mysql', action: 'create', title: 'Source', sql: 'SELECT id FROM customers' })
  // 用未发布迁移补到 500 条：再合并一行就越过加载侧上限，重启后整库拒载。
  let filled = 2
  while (filled < 500) {
    const batch = Math.min(20, 500 - filled)
    await store.ingestUnpublished(Array.from({ length: batch }, (_, index) => `SELECT id, note FROM audit_${filled + index}`), 'mysql', { enrich: false })
    filled += batch
  }
  await store.whenIdle()
  assert.equal(store.ensure().templates.length, 500)
  await assert.rejects(store.merge({ connectionId: '11111111-1111-4111-8111-111111111111', dialect: 'mysql', targetId: target.id, sourceIds: [source.id], sql: 'SELECT id, name FROM orders JOIN customers USING (id)' }), /已达上限/)
  assert.equal(store.ensure().templates.length, 500)
  assert.doesNotThrow(() => new SqlTemplateStore(directory).ensure())
})

test('ingesting unpublished SQL stops at the capacity the loader enforces', async t => {
  const directory = temporaryDirectory(t, 'knowledge-ingest-capacity-')
  const store = new SqlTemplateStore(directory)
  // 遗留连接迁移按连接各来一次（每次最多 20 条），累计不能把库写成重启后打不开。
  for (let round = 0; round < 30; round += 1) {
    await store.ingestUnpublished(Array.from({ length: 20 }, (_, index) => `SELECT id FROM migrate_${round}_${index}`), 'mysql', { enrich: false })
  }
  await store.whenIdle()
  assert.equal(store.ensure().templates.length, 500)
  assert.equal(new SqlTemplateStore(directory).ensure().templates.length, 500)
})
