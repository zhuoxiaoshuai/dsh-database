import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SqlTemplateStore } from '../../../src/host/sql-template-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { createHostModuleRegistry } from '../../../src/host/data-sources/modules.ts'
import { mockHostModule } from '../../fixtures/source-module-host.ts'
import { KnowledgeService } from '../../../src/host/knowledge-service.ts'

test('a test-only knowledge source registers without changing common dispatch', () => {
  const mock = { id: 'mock-source', dispatch: (_store, connectionId, body) => ({ connectionId, action: body.action }) }
  const registry = createHostModuleRegistry([{...mockHostModule,knowledge:mock}], ['mock-source'])
  assert.deepEqual(registry.get('mock-source').knowledge.dispatch({}, 'c1', { action: 'knowledge-search' }), { connectionId: 'c1', action: 'knowledge-search' })
  assert.throws(() => registry.get('unknown'), /不支持/)
  assert.throws(() => createHostModuleRegistry([], ['mock-source']), /缺少/)
  assert.throws(() => createHostModuleRegistry([mockHostModule, mockHostModule], ['mock-source']), /重复/)
})

test('knowledge dispatch is bound to the actual source and connection', async () => {
  const { directory: root, cleanup } = temporaryDirectory('dsh-knowledge-service-')
  try {
    const store = new SqlTemplateStore(root)
    const service = new KnowledgeService(store)
    const created = await service.dispatch('redis', 'redis-a', { action: 'knowledge-publish', text: 'GET customer:1', title: '查看客户' })
    assert.equal(created.sourceId, 'redis')
    assert.equal((await service.dispatch('redis', 'redis-a', { action: 'knowledge-search' })).items.length, 1)
    assert.equal((await service.dispatch('redis', 'redis-b', { action: 'knowledge-search' })).items.length, 0)
    assert.throws(() => service.dispatch('redis', 'redis-b', { action: 'knowledge-get', id: created.id }), /不存在/)
    assert.throws(() => service.dispatch('mysql', 'redis-a', { action: 'knowledge-search' }), /Redis 连接/)
    assert.throws(() => service.dispatch('redis', 'redis-a', { action: 'template-search' }), /SQL 连接/)
    assert.throws(() => service.dispatch('redis', '', { action: 'knowledge-search' }), /connectionId/)
    const sql = await store.publish({ sql: 'SELECT 1', dialect: 'mysql', connectionId: 'mysql-a', title: '常用查询', action: 'create' })
    assert.equal((await service.dispatch('mysql', 'mysql-a', { action: 'template-search', query: '常用' })).items[0].id, sql.id)
    const canonical = await service.dispatch('mysql', 'mysql-a', { action: 'knowledge-template-search', query: '常用' })
    assert.equal(canonical.items[0].id, sql.id)
    assert.equal((await service.dispatch('mysql', 'mysql-a', { action: 'template-get', id: sql.id })).id, sql.id)
    assert.throws(() => service.dispatch('mysql', 'mysql-b', { action: 'template-get', id: sql.id }), /不属于此连接/)
    assert.throws(() => service.dispatch('oracle', 'mysql-a', { action: 'template-get', id: sql.id, dialect: 'mysql' }), /不匹配/)
  } finally { cleanup() }
})

test('knowledge dispatch routes rename through SQL and command providers', async t => {
  const store = new SqlTemplateStore(temporaryDirectory(t, 'knowledge-rename-dispatch-'))
  const service = new KnowledgeService(store)
  const command = await service.dispatch('redis', 'redis-a', { action: 'knowledge-publish', text: 'GET a', title: '旧命令名' })
  const renamedCommand = await service.dispatch('redis', 'redis-a', { action: 'knowledge-rename', id: command.id, title: '新命令名' })
  assert.equal(renamedCommand.title, '新命令名')
  const sql = await store.publish({ sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: 'mysql-a', title: '旧 SQL 名', action: 'create' })
  const renamedSql = await service.dispatch('mysql', 'mysql-a', { action: 'knowledge-template-rename', id: sql.id, title: '新 SQL 名' })
  assert.equal(renamedSql.title, '新 SQL 名')
  assert.throws(() => service.dispatch('redis', 'redis-b', { action: 'knowledge-rename', id: command.id, title: '越权' }), /不存在/)
})

test('legacy SQL templates migrate once while Redis knowledge shares the new store', async t => {
  const root = temporaryDirectory(t, 'knowledge-')
  const connectionId = '11111111-1111-4111-8111-111111111111'
  const previous = new SqlTemplateStore(root)
  const sql = await previous.publish({ sql: 'SELECT 1', dialect: 'mysql', connectionId, title: '旧 SQL', action: 'create' })
  const legacy = join(root, 'sql-templates.json')
  const newFile = join(root, 'knowledge.json')
  const historical = readFileSync(newFile, 'utf8')
  writeFileSync(legacy, JSON.stringify({ version: 1, templates: JSON.parse(historical).templates }))
  const { rmSync } = await import('node:fs')
  rmSync(newFile)
  const migrated = new SqlTemplateStore(root)
  assert.equal(migrated.get(sql.id)?.id, sql.id)
  const command = migrated.publishKnowledge({ sourceId: 'redis', connectionId, text: 'GET customer:1', title: '查看客户' })
  assert.equal(command.sourceId, 'redis')
  assert.equal(existsSync(legacy), true)
  assert.equal(readFileSync(legacy, 'utf8'), JSON.stringify({ version: 1, templates: JSON.parse(historical).templates }))
  const reopened = new SqlTemplateStore(root)
  assert.equal(reopened.get(sql.id)?.id, sql.id)
  assert.equal(reopened.searchKnowledge('redis', connectionId).length, 1)
  assert.equal(reopened.publishKnowledge({ sourceId: 'redis', connectionId, text: 'GET customer:1', title: '更新' }).id, command.id)
  assert.equal(reopened.searchKnowledge('redis', connectionId).length, 1)
})

test('Redis knowledge is connection-bound, versioned and rejects known credentials', t => {
  const root = temporaryDirectory(t, 'knowledge-')
  const store = new SqlTemplateStore(root)
  const first = store.publishKnowledge({ sourceId: 'redis', connectionId: 'a', text: 'GET "my key"' })
  assert.equal(store.searchKnowledge('redis', 'b').length, 0)
  assert.equal(store.getKnowledge('redis', first.id, 'b'), undefined)
  assert.throws(() => store.publishKnowledge({ sourceId: 'redis', connectionId: 'a', id: first.id, expectedVersion: 9, text: 'GET other' }), /已更新/)
  const second = store.publishKnowledge({ sourceId: 'redis', connectionId: 'a', id: first.id, expectedVersion: 1, text: 'GET other' })
  assert.equal(second.version, 2)
  assert.throws(() => store.publishKnowledge({ sourceId: 'redis', connectionId: 'a', text: 'AUTH user password' }), /凭据/)
  assert.throws(() => store.publishKnowledge({ sourceId: 'redis', connectionId: 'a', text: 'ACL SETUSER user >password' }), /凭据/)
  store.archiveKnowledge('redis', first.id, 'a', store.getKnowledge('redis', first.id, 'a').archiveGuard)
  assert.equal(store.searchKnowledge('redis', 'a').length, 0)
})

test('renameKnowledge bumps the command version and dedupes titles without changing text', t => {
  const store = new SqlTemplateStore(temporaryDirectory(t, 'knowledge-rename-'))
  const first = store.publishKnowledge({ sourceId: 'redis', connectionId: 'a', text: 'GET customer:1', title: '查看客户' })
  const second = store.publishKnowledge({ sourceId: 'redis', connectionId: 'a', text: 'GET order:1', title: '查看订单' })
  const renamed = store.renameKnowledge('redis', second.id, 'a', '  查看客户  ')
  assert.equal(renamed.title, '查看客户 2')
  assert.equal(renamed.version, second.version + 1)
  assert.equal(renamed.text, second.text)
  assert.equal(store.renameKnowledge('redis', second.id, 'a', '查看客户 2').version, renamed.version)
  assert.throws(() => store.renameKnowledge('redis', second.id, 'b', '新名字'), /不存在/)
  assert.throws(() => store.renameKnowledge('redis', first.id, 'a', '   '), /请提供标题/)
})

test('command titles are deduped across connections and data sources without renaming the saved entry', t => {
  const store = new SqlTemplateStore(temporaryDirectory(t, 'knowledge-titles-'))
  const first = store.publishKnowledge({ sourceId: 'redis', connectionId: 'a', text: 'GET a', title: '查看订单' })
  const second = store.publishKnowledge({ sourceId: 'redis', connectionId: 'a', text: 'GET b', title: '查看订单' })
  const third = store.publishKnowledge({ sourceId: 'kafka', connectionId: 'b', text: 'TOPICS', title: '查看订单' })
  assert.deepEqual([first.title, second.title, third.title], ['查看订单', '查看订单 2', '查看订单 3'])
  // 同一条原地更新两次：排除自身，不能把自己改成「查看订单 2」。
  assert.equal(store.publishKnowledge({ sourceId: 'redis', connectionId: 'a', id: first.id, expectedVersion: 1, text: 'GET a', title: '查看订单' }).title, '查看订单')
  assert.equal(store.publishKnowledge({ sourceId: 'redis', connectionId: 'a', id: second.id, expectedVersion: 1, text: 'GET b', title: '查看订单 2' }).title, '查看订单 2')
  const visible = store.searchKnowledge('redis', 'a').map(item => item.title)
  assert.deepEqual(visible.sort(), ['查看订单', '查看订单 2'])
})
