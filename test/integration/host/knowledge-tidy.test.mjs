import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, rmdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { SqlTemplateStore } from '../../../src/host/sql-template-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { createHostModuleRegistry } from '../../../src/host/data-sources/modules.ts'
import { mockHostModule } from '../../fixtures/source-module-host.ts'
import { KnowledgeService } from '../../../src/host/knowledge-service.ts'

// ---- knowledge-store.test.mjs ----
{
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
}

// ---- knowledge-tidy.test.mjs ----
{
const CONN = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const SQL = 'SELECT id FROM orders WHERE id = 1'

function open(t) {
  return new SqlTemplateStore(temporaryDirectory(t, 'knowledge-tidy-'))
}

test('propose stores a pending batch and leaves published SQL unchanged', async t => {
  const store = open(t)
  const saved = await store.publish({ sql: SQL, dialect: 'mysql', connectionId: CONN, title: '旧标题', action: 'create' })
  const commented = store.proposeTidy({
    connectionId: CONN, sourceId: 'mysql',
    changes: [{ id: saved.id, kind: 'update', title: '查订单', summary: '按主键', sql: `-- 按主键\n${SQL}` }],
  })
  assert.equal(commented.changes[0].risk, 'same')
  assert.equal(store.get(saved.id)?.originalSql, SQL)
  assert.equal(store.get(saved.id)?.title, '旧标题')
  assert.equal(store.search('', 'mysql', CONN)[0].originalSql, SQL)
  const changed = store.proposeTidy({
    connectionId: CONN, sourceId: 'mysql',
    changes: [{ id: saved.id, kind: 'update', title: '改条件', sql: 'SELECT id FROM orders WHERE id = 2' }],
  })
  assert.equal(changed.changes.length, 1)
  assert.equal(changed.changes[0].risk, 'executable-changed')
  assert.equal(store.getTidy(CONN)?.changes[0].risk, 'executable-changed')
  const listed = await new KnowledgeService(store).dispatch('mysql', CONN, { action: 'template-tidy-get', connectionId: CONN })
  assert.equal(listed.tidy.changes[0].after.text.includes('id = 2'), true)
  await store.rejectTidy(CONN, store.getTidy(CONN).id)
  assert.equal(store.getTidy(CONN), undefined)
  assert.equal(store.get(saved.id)?.originalSql, SQL)
  assert.throws(() => store.proposeTidy({
    connectionId: CONN, sourceId: 'mysql',
    changes: Array.from({ length: 31 }, (_, index) => ({ id: String(index), kind: 'update' })),
  }), /30/)
})

test('approval publishes the new SQL and a version conflict fails only that row', async t => {
  const store = open(t)
  const first = await store.publish({ sql: SQL, dialect: 'mysql', connectionId: CONN, title: '第一', action: 'create' })
  const second = await store.publish({ sql: 'SELECT id FROM customers WHERE id = 1', dialect: 'mysql', connectionId: CONN, title: '第二', action: 'create' })
  await store.whenIdle()
  store.proposeTidy({
    connectionId: CONN, sourceId: 'mysql',
    changes: [
      { id: first.id, kind: 'update', title: '提案一', sql: `-- 提案\n${SQL}` },
      { id: second.id, kind: 'update', title: '提案二', sql: '-- 客户\nSELECT id FROM customers WHERE id = 1' },
    ],
  })
  await store.publish({
    sql: `${SQL} /* 人手 */`, dialect: 'mysql', connectionId: CONN, title: '人手',
    action: 'newVersion', targetId: first.id, expectedVersion: first.version,
  })
  const result = await store.applyTidy(CONN, store.getTidy(CONN).id)
  assert.deepEqual(result.applied, [second.id])
  assert.equal(result.failed.length, 1)
  assert.match(result.failed[0].message, /已被其他人更新/)
  assert.equal(result.remaining, 1)
  const rows = store.search('', 'mysql', CONN)
  assert.equal(rows.find(item => item.title === '人手')?.originalSql.includes('人手'), true)
  assert.equal(rows.find(item => item.title === '提案二')?.originalSql.includes('-- 客户'), true)
  assert.equal(store.libraryCount(CONN, 'mysql'), 2)
  await store.rejectTidy(CONN, store.getTidy(CONN).id, [first.id])
  assert.equal(store.getTidy(CONN), undefined)
  assert.equal(store.search('', 'mysql', CONN).some(item => item.title === '人手'), true)
})

test('a command tidy can retitle without changing the command and still rejects credentials and writes', async t => {
  const store = open(t)
  const redis = store.publishKnowledge({ sourceId: 'redis', connectionId: CONN, text: 'GET customer:1', title: '旧命令' })
  const batch = store.proposeTidy({ connectionId: CONN, sourceId: 'redis', changes: [{ id: redis.id, kind: 'update', title: '查看客户' }] })
  assert.equal(batch.changes[0].risk, 'same')
  assert.equal(batch.changes[0].after.text, 'GET customer:1')
  assert.equal(store.searchKnowledge('redis', CONN)[0].title, '旧命令')
  await store.applyTidy(CONN, store.getTidy(CONN).id)
  assert.equal(store.searchKnowledge('redis', CONN)[0].title, '查看客户')
  assert.equal(store.searchKnowledge('redis', CONN)[0].text, 'GET customer:1')
  const current = store.searchKnowledge('redis', CONN)[0]
  assert.throws(() => store.proposeTidy({ connectionId: CONN, sourceId: 'redis', changes: [{ id: current.id, kind: 'update', sql: 'AUTH user password' }] }), /凭据/)
  assert.equal(store.getTidy(CONN), undefined)
  const kafka = store.publishKnowledge({ sourceId: 'kafka', connectionId: CONN, text: 'PEEK "orders" PARTITION 0 FROM BEGINNING', title: '查看' })
  assert.throws(() => store.proposeTidy({
    connectionId: CONN, sourceId: 'kafka',
    changes: [{ id: kafka.id, kind: 'update', sql: 'PRODUCE {"topic":"orders","value":"hello"}' }],
  }), /写操作/)
  assert.equal(store.getTidy(CONN), undefined)
  assert.throws(() => store.proposeTidy({ connectionId: OTHER, sourceId: 'redis', changes: [{ id: current.id, kind: 'update', title: '跨连接' }] }), /不属于此连接/)
  assert.throws(() => store.proposeTidy({ connectionId: CONN, sourceId: 'nacos', changes: [{ id: current.id, kind: 'update' }] }), /没有经验库/)
})

test('a version 2 knowledge file without tidies still opens', async t => {
  const store = open(t)
  const saved = await store.publish({ sql: SQL, dialect: 'mysql', connectionId: CONN, title: '旧', action: 'create' })
  const raw = JSON.parse(readFileSync(store.path, 'utf8'))
  delete raw.tidies
  writeFileSync(store.path, JSON.stringify(raw))
  const reopened = new SqlTemplateStore(dirname(store.path))
  assert.equal(reopened.get(saved.id)?.title, '旧')
  assert.equal(reopened.libraryCount(CONN, 'mysql'), 1)
  assert.equal(reopened.getTidy(CONN), undefined)
  assert.equal(reopened.libraryCount(CONN, 'nacos'), 0)
})


test('stale or missing approval identity cannot apply or reject a replacement proposal through either provider', async t => {
  const store = open(t)
  const item = store.publishKnowledge({ sourceId: 'redis', connectionId: CONN, text: 'GET customer:1', title: 'Original' })
  const viewed = store.proposeTidy({ connectionId: CONN, sourceId: 'redis', changes: [{ id: item.id, kind: 'update', title: 'Reviewed' }] })
  const replacement = store.proposeTidy({ connectionId: CONN, sourceId: 'redis', changes: [{ id: item.id, kind: 'update', sql: 'DEL customer:1' }] })
  const { createKnowledgeProvider } = await import('../../../src/host/knowledge-dispatch.ts')
  const provider = createKnowledgeProvider('redis')
  for (const action of ['knowledge-tidy-apply', 'knowledge-tidy-reject']) {
    if (action.endsWith('apply')) await assert.rejects(provider.dispatch(store, CONN, { action, batchId: viewed.id }), /提案已变化/)
    else assert.throws(() => provider.dispatch(store, CONN, { action, batchId: viewed.id }), /提案已变化/)
  }
  await assert.rejects(new KnowledgeService(store).dispatch('mysql', CONN, { action: 'template-tidy-apply', connectionId: CONN, batchId: viewed.id }), /提案已变化/)
  await assert.rejects(new KnowledgeService(store).dispatch('mysql', CONN, { action: 'template-tidy-apply', connectionId: CONN }), /提案已变化/)
  assert.equal(store.getKnowledge('redis', item.id, CONN).text, 'GET customer:1')
  assert.equal(store.getTidy(CONN).id, replacement.id)
})

for (const sourceId of ['redis', 'mysql']) {
  test(`${sourceId} rejects changed archive targets without a partial update`, async t => {
    const store = open(t)
    const save = async (text, title) => sourceId === 'redis'
      ? store.publishKnowledge({ sourceId, connectionId: CONN, text, title })
      : store.publish({ sql: text, title, connectionId: CONN, dialect: sourceId, action: 'create' })
    const a = await save(sourceId === 'redis' ? 'GET a' : SQL, 'A')
    const b = await save(sourceId === 'redis' ? 'GET b' : 'SELECT id FROM customers', 'B')
    await store.whenIdle()
    const batch = store.proposeTidy({ connectionId: CONN, sourceId, changes: [{ id: a.id, kind: 'update', title: 'Merged', archiveIds: [b.id] }] })
    assert.equal(batch.changes[0].archiveTargets[0].before.title, 'B')
    assert.equal(batch.changes[0].archiveTargets[0].before.text, sourceId === 'redis' ? 'GET b' : 'SELECT id FROM customers')
    if (sourceId === 'redis') store.publishKnowledge({ sourceId, connectionId: CONN, id: b.id, text: 'GET changed', title: 'Changed', expectedVersion: b.version })
    else await store.publish({ sql: 'SELECT name FROM customers', dialect: sourceId, connectionId: CONN, title: 'Changed', targetId: b.id, action: 'newVersion', expectedVersion: b.version })
    const before = readFileSync(store.path, 'utf8')
    const result = await store.applyTidy(CONN, batch.id)
    assert.equal(result.failed.length, 1)
    assert.equal(readFileSync(store.path, 'utf8'), before)
    assert.equal(sourceId === 'redis' ? store.getKnowledge(sourceId, a.id, CONN).title : store.get(a.id).title, 'A')
    assert.equal(store.getTidy(CONN).changes.length, 1)
  })

  test(`${sourceId} commits updates, archives and approval removal together and can reopen`, async t => {
    const store = open(t)
    const a = sourceId === 'redis' ? store.publishKnowledge({ sourceId, connectionId: CONN, text: 'GET a', title: 'A' })
      : await store.publish({ sql: SQL, dialect: sourceId, connectionId: CONN, title: 'A', action: 'create' })
    const b = sourceId === 'redis' ? store.publishKnowledge({ sourceId, connectionId: CONN, text: 'GET b', title: 'B' })
      : await store.publish({ sql: 'SELECT id FROM customers', dialect: sourceId, connectionId: CONN, title: 'B', action: 'create' })
    await store.whenIdle()
    const batch = store.proposeTidy({ connectionId: CONN, sourceId, changes: [{ id: a.id, kind: 'update', title: 'Merged', sql: sourceId === 'redis' ? 'GET merged' : `-- merged\n${SQL}`, archiveIds: [b.id] }] })
    const reopened = new SqlTemplateStore(dirname(store.path))
    assert.deepEqual(reopened.getTidy(CONN), batch)
    const result = await reopened.applyTidy(CONN, batch.id)
    assert.deepEqual(result.applied, [a.id])
    const final = new SqlTemplateStore(dirname(store.path))
    assert.equal(final.getTidy(CONN), undefined)
    assert.equal(sourceId === 'redis' ? final.getKnowledge(sourceId, b.id, CONN) : final.get(b.id), undefined)
    assert.equal(sourceId === 'redis' ? final.searchKnowledge(sourceId, CONN)[0].title : final.search('', sourceId, CONN)[0].title, 'Merged')
  })

  test(`${sourceId} failed persistence preserves content, archives and pending approval for retry`, async t => {
    const store = open(t)
    const a = sourceId === 'redis' ? store.publishKnowledge({ sourceId, connectionId: CONN, text: 'GET a', title: 'A' })
      : await store.publish({ sql: SQL, dialect: sourceId, connectionId: CONN, title: 'A', action: 'create' })
    const b = sourceId === 'redis' ? store.publishKnowledge({ sourceId, connectionId: CONN, text: 'GET b', title: 'B' })
      : await store.publish({ sql: 'SELECT id FROM customers', dialect: sourceId, connectionId: CONN, title: 'B', action: 'create' })
    await store.whenIdle()
    const batch = store.proposeTidy({ connectionId: CONN, sourceId, changes: [{ id: a.id, kind: 'update', title: 'Merged', archiveIds: [b.id] }] })
    const original = readFileSync(store.path, 'utf8')
    const backup = store.path + '.backup'
    renameSync(store.path, backup)
    mkdirSync(store.path)
    try {
      const result = await store.applyTidy(CONN, batch.id)
      assert.equal(result.failed.length, 1)
      assert.deepEqual(result.applied, [])
      assert.deepEqual(store.getTidy(CONN), batch)
      assert.equal(sourceId === 'redis' ? store.getKnowledge(sourceId, a.id, CONN).title : store.get(a.id).title, 'A')
      assert.ok(sourceId === 'redis' ? store.getKnowledge(sourceId, b.id, CONN) : store.get(b.id))
      assert.equal(readFileSync(backup, 'utf8'), original)
    } finally {
      rmdirSync(store.path)
      renameSync(backup, store.path)
    }
    const retry = await store.applyTidy(CONN, batch.id)
    assert.deepEqual(retry.applied, [a.id])
    assert.equal(store.getTidy(CONN), undefined)
  })
}

test('SQL approval rechecks a replaced proposal after asynchronous parsing', async t => {
  const store = open(t)
  const item = await store.publish({ sql: SQL, dialect: 'mysql', connectionId: CONN, title: 'Original', action: 'create' })
  await store.whenIdle()
  const batch = store.proposeTidy({ connectionId: CONN, sourceId: 'mysql', changes: [{ id: item.id, kind: 'update', sql: `-- reviewed\n${SQL}` }] })
  const applying = store.applyTidy(CONN, batch.id)
  const replacement = store.proposeTidy({ connectionId: CONN, sourceId: 'mysql', changes: [{ id: item.id, kind: 'update', title: 'Replacement' }] })
  const result = await applying
  assert.equal(result.failed.length, 1)
  assert.equal(store.get(item.id).title, 'Original')
  assert.equal(store.getTidy(CONN).id, replacement.id)
})

test('legacy pending proposals are discarded without losing published experience', async t => {
  const store = open(t)
  const item = store.publishKnowledge({ sourceId: 'redis', connectionId: CONN, text: 'GET a', title: 'A' })
  store.proposeTidy({ connectionId: CONN, sourceId: 'redis', changes: [{ id: item.id, kind: 'archive' }] })
  const raw = JSON.parse(readFileSync(store.path, 'utf8'))
  delete raw.tidies[0].id
  writeFileSync(store.path, JSON.stringify(raw))
  const reopened = new SqlTemplateStore(dirname(store.path))
  assert.equal(reopened.getTidy(CONN), undefined)
  assert.equal(reopened.getKnowledge('redis', item.id, CONN).title, 'A')
})

test('SQL tidy retitles dedupe within the same connection and library', async t => {
  const store = open(t)
  const first = await store.publish({ sql: SQL, dialect: 'mysql', connectionId: CONN, schema: 'app', title: '甲', action: 'create' })
  const second = await store.publish({ sql: 'SELECT id FROM customers WHERE id = 1', dialect: 'mysql', connectionId: OTHER, schema: 'app', title: '乙', action: 'create' })
  const third = await store.publish({ sql: 'SELECT id FROM payments WHERE id = 1', dialect: 'mysql', connectionId: CONN, schema: 'report', title: '丙', action: 'create' })
  const fourth = await store.publish({ sql: 'SELECT id FROM refunds WHERE id = 1', dialect: 'mysql', connectionId: CONN, schema: 'app', title: '丁', action: 'create' })
  await store.whenIdle()
  // 跨连接同名、同连接不同库同名：都保留原名。
  store.proposeTidy({ connectionId: CONN, sourceId: 'mysql', changes: [{ id: first.id, kind: 'update', title: '同名', sql: 'SELECT id FROM orders WHERE id = 2' }] })
  await store.applyTidy(CONN, store.getTidy(CONN).id)
  store.proposeTidy({ connectionId: OTHER, sourceId: 'mysql', changes: [{ id: second.id, kind: 'update', title: '同名', sql: 'SELECT id FROM customers WHERE id = 2' }] })
  await store.applyTidy(OTHER, store.getTidy(OTHER).id)
  assert.equal(store.search('', 'mysql', CONN)[0].title, '同名')
  assert.equal(store.search('', 'mysql', OTHER)[0].title, '同名')
  store.proposeTidy({ connectionId: CONN, sourceId: 'mysql', changes: [{ id: third.id, kind: 'update', title: '同名', sql: 'SELECT id FROM payments WHERE id = 2' }] })
  await store.applyTidy(CONN, store.getTidy(CONN).id)
  assert.equal(store.search('', 'mysql', CONN).find(item => item.schema === 'report')?.title, '同名')
  // 同一连接、同一库内同名：后改名的追加序号。
  store.proposeTidy({ connectionId: CONN, sourceId: 'mysql', changes: [{ id: fourth.id, kind: 'update', title: '同名', sql: 'SELECT id FROM refunds WHERE id = 2' }] })
  await store.applyTidy(CONN, store.getTidy(CONN).id)
  assert.equal(store.search('', 'mysql', CONN).find(item => item.schema === 'app' && item.originalSql.includes('refunds'))?.title, '同名 2')
  // 同一条再次整理（正文变化）：排除自身，不能变成「同名 2」。
  const head = store.search('', 'mysql', CONN).find(item => item.schema === 'app' && item.originalSql.includes('orders'))
  assert.equal(head?.title, '同名')
  store.proposeTidy({ connectionId: CONN, sourceId: 'mysql', changes: [{ id: head.id, kind: 'update', title: '同名', sql: 'SELECT id FROM orders WHERE id = 3' }] })
  await store.applyTidy(CONN, store.getTidy(CONN).id)
  const updated = store.search('', 'mysql', CONN).find(item => item.schema === 'app' && item.originalSql.includes('orders'))
  assert.equal(updated?.version, 3)
  assert.equal(updated?.title, '同名')
})

test('command tidy retitles use the same dedupe and keep the rewritten entry stable', async t => {
  const store = open(t)
  const first = store.publishKnowledge({ sourceId: 'redis', connectionId: CONN, text: 'GET a', title: '甲' })
  const second = store.publishKnowledge({ sourceId: 'redis', connectionId: OTHER, text: 'GET b', title: '乙' })
  store.proposeTidy({ connectionId: CONN, sourceId: 'redis', changes: [{ id: first.id, kind: 'update', title: '同名命令' }] })
  await store.applyTidy(CONN, store.getTidy(CONN).id)
  store.proposeTidy({ connectionId: OTHER, sourceId: 'redis', changes: [{ id: second.id, kind: 'update', title: '同名命令' }] })
  await store.applyTidy(OTHER, store.getTidy(OTHER).id)
  assert.equal(store.getKnowledge('redis', first.id, CONN).title, '同名命令')
  assert.equal(store.getKnowledge('redis', second.id, OTHER).title, '同名命令 2')
  // 同一命令再次整理：排除自身，保持原名。
  store.proposeTidy({ connectionId: CONN, sourceId: 'redis', changes: [{ id: first.id, kind: 'update', title: '同名命令' }] })
  await store.applyTidy(CONN, store.getTidy(CONN).id)
  assert.equal(store.getKnowledge('redis', first.id, CONN).title, '同名命令')
})

test('tidy empty id lists are no-ops and merge sources stay connection-scoped', async t => {
  const store = open(t)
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
}
