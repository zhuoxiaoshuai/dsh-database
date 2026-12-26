import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { SqlTemplateStore } from '../../../src/host/sql-template-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { KnowledgeService } from '../../../src/host/knowledge-service.ts'
import { normalizeSqlExperience } from '../../../src/host/sql-template-normalizer.ts'

// ---- sql-template-schema.test.mjs ----
{
const CONN = '33333333-3333-4333-8333-333333333333'

function open(t) {
  const directory = temporaryDirectory(t, 'sql-template-schema-')
  return { directory, templates: new SqlTemplateStore(directory) }
}

test('publish records the library so the tree can group by database', async t => {
  const { templates } = open(t)
  const saved = await templates.publish({
    sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: CONN,
    schema: 'app', title: '订单查询', titleSource: 'user', action: 'create',
  })
  assert.equal(saved.schema, 'app')
  const [row] = templates.searchSummaries('', 'mysql', CONN)
  assert.equal(row.schema, 'app')
})

test('a new version keeps its original library when saved from another one', async t => {
  const { templates } = open(t)
  const saved = await templates.publish({
    sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: CONN,
    schema: 'app', title: '订单查询', titleSource: 'user', action: 'create',
  })
  const next = await templates.publish({
    sql: 'SELECT id, status FROM orders', dialect: 'mysql', connectionId: CONN,
    schema: 'report', targetId: saved.id, action: 'newVersion', title: '订单查询', titleSource: 'user',
  })
  assert.equal(next.schema, 'app')
})

test('legacy entries without a library stay unassigned instead of guessing one', async t => {
  const directory = temporaryDirectory(t, 'sql-template-legacy-')
  const first = new SqlTemplateStore(directory)
  const saved = await first.publish({
    sql: 'SELECT id FROM legacy_orders', dialect: 'mysql', connectionId: CONN,
    title: '旧查询', titleSource: 'user', action: 'create',
  })
  assert.equal(saved.schema, undefined)
  const file = join(directory, 'knowledge.json')
  const data = JSON.parse(readFileSync(file, 'utf8'))
  for (const item of data.templates) delete item.schema
  writeFileSync(file, JSON.stringify(data))
  const reopened = new SqlTemplateStore(directory)
  const [row] = reopened.searchSummaries('', 'mysql', CONN)
  assert.equal(row.schema, undefined)
  assert.equal(row.title, '旧查询')
})

test('saving a legacy entry again backfills the library it was saved from', async t => {
  const { templates } = open(t)
  const saved = await templates.publish({
    sql: 'SELECT id FROM legacy_orders', dialect: 'mysql', connectionId: CONN,
    title: '旧查询', titleSource: 'user', action: 'create',
  })
  assert.equal(saved.schema, undefined)
  const next = await templates.publish({
    sql: 'SELECT id FROM legacy_orders', dialect: 'mysql', connectionId: CONN,
    schema: 'report', targetId: saved.id, action: 'newVersion', title: '旧查询', titleSource: 'user',
  })
  assert.equal(next.schema, 'report')
})

test('re-saving an identical legacy entry through create backfills the library', async t => {
  const { templates } = open(t)
  const saved = await templates.publish({
    sql: 'SELECT id FROM legacy_orders', dialect: 'mysql', connectionId: CONN,
    title: '旧查询', titleSource: 'user', action: 'create',
  })
  assert.equal(saved.schema, undefined)
  const next = await templates.publish({
    sql: 'SELECT id FROM legacy_orders', dialect: 'mysql', connectionId: CONN,
    schema: 'report', title: '旧查询', titleSource: 'user', action: 'create',
  })
  assert.equal(next.id, saved.id)
  assert.equal(next.schema, 'report')
})

test('re-saving an assigned entry through create keeps its original library', async t => {
  const { templates } = open(t)
  const saved = await templates.publish({
    sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: CONN,
    schema: 'app', title: '订单查询', titleSource: 'user', action: 'create',
  })
  const next = await templates.publish({
    sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: CONN,
    schema: 'report', title: '订单查询', titleSource: 'user', action: 'create',
  })
  assert.equal(next.id, saved.id)
  assert.equal(next.schema, 'app', '已有归属不随保存页签漂移')
})

test('re-saving a merged source backfills the merged result library and keeps it stable', async t => {
  const { templates } = open(t)
  const target = await templates.publish({
    sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: CONN,
    title: '订单查询', titleSource: 'user', action: 'create',
  })
  const source = await templates.publish({
    sql: 'SELECT id, status FROM orders', dialect: 'mysql', connectionId: CONN,
    title: '订单状态', titleSource: 'user', action: 'create',
  })
  const merged = await templates.merge({
    targetId: target.id, sourceIds: [source.id], sql: 'SELECT id, status FROM orders',
    connectionId: CONN, dialect: 'mysql', keepTarget: true,
  })
  assert.equal(merged.id, target.id)
  const next = await templates.publish({
    sql: 'SELECT id, status FROM orders', dialect: 'mysql', connectionId: CONN,
    schema: 'report', title: '订单状态', titleSource: 'user', action: 'create',
  })
  assert.equal(next.id, target.id, '合并来源再次保存必须回到合并结果，不新建第二条')
  assert.equal(next.schema, 'report')
  const drifted = await templates.publish({
    sql: 'SELECT id, status FROM orders', dialect: 'mysql', connectionId: CONN,
    schema: 'other', title: '订单状态', titleSource: 'user', action: 'create',
  })
  assert.equal(drifted.schema, 'report', '已有归属不随保存页签漂移')
})

test('query title dedupe is scoped to connection and library', async t => {
  const { templates } = open(t)
  const OTHER_CONN = '44444444-4444-4444-8444-444444444444'
  const base = { dialect: 'mysql', connectionId: CONN, titleSource: 'user', action: 'create' }
  const app = await templates.publish({ ...base, schema: 'app', sql: 'SELECT id FROM app_orders', title: '订单查询' })
  const report = await templates.publish({ ...base, schema: 'report', sql: 'SELECT id FROM report_orders', title: '订单查询' })
  const appDup = await templates.publish({ ...base, schema: 'app', sql: 'SELECT id FROM app_refunds', title: '订单查询' })
  const other = await templates.publish({ ...base, connectionId: OTHER_CONN, schema: 'app', sql: 'SELECT id FROM other_orders', title: '订单查询' })
  assert.equal(app.title, '订单查询')
  assert.equal(report.title, '订单查询', '不同库允许同名')
  assert.equal(appDup.title, '订单查询 2', '同一连接同一库内重名仍追加序号')
  assert.equal(other.title, '订单查询', '不同连接允许同名')

  // 保存弹窗预览与落盘一致：只有同库重名才显示序号。
  await templates.publish({ ...base, schema: 'app', sql: 'SELECT id FROM invoices', title: '查询 invoices', titleSource: 'auto' })
  await templates.whenIdle()
  assert.equal((await templates.preview('SELECT id, name FROM invoices', 'mysql', CONN, 'app')).generatedTitle, '查询 invoices 2')
  assert.equal((await templates.preview('SELECT id, name FROM invoices', 'mysql', CONN, 'report')).generatedTitle, '查询 invoices')

  // 改名同样只在同一连接、同一库内避让。
  const ops = await templates.publish({ ...base, schema: 'ops', sql: 'SELECT id FROM ops_orders', title: '待改名' })
  assert.equal(templates.renameTemplate({ id: ops.id, connectionId: CONN, dialect: 'mysql', title: '订单查询' }).title, '订单查询')
  const appRename = await templates.publish({ ...base, schema: 'app', sql: 'SELECT id FROM app_tasks', title: '待改名' })
  assert.equal(templates.renameTemplate({ id: appRename.id, connectionId: CONN, dialect: 'mysql', title: '订单查询' }).title, '订单查询 3')
})
}

// ---- sql-template-store.test.mjs ----
{
function store(t) {
  const directory = temporaryDirectory(t, 'sql-templates-')
  const templates = new SqlTemplateStore(directory)
  return templates
}

const CONN_A = '11111111-1111-4111-8111-111111111111'
const CONN_B = '22222222-2222-4222-8222-222222222222'

test('templates are isolated per connectionId', async t => {
  const templates = store(t)
  const sql = "SELECT id FROM orders WHERE status = 'paid'"
  const a = await templates.publish({ sql, dialect: 'mysql', connectionId: CONN_A, action: 'create', title: '连接 A' })
  const b = await templates.publish({ sql, dialect: 'mysql', connectionId: CONN_B, action: 'create', title: '连接 B' })
  assert.notEqual(a.id, b.id)
  assert.equal(templates.searchSummaries('', 'mysql', CONN_A).length, 1)
  assert.equal(templates.searchSummaries('', 'mysql', CONN_B).length, 1)
  assert.equal(templates.searchSummaries('', 'mysql', CONN_A)[0].title, '连接 A')
  assert.equal(templates.searchSummaries('', 'mysql', CONN_B)[0].title, '连接 B')
})

test('search summaries omit sql bodies and exact duplicate create merges', async t => {
  const templates = store(t)
  const first = await templates.publish({ sql: "SELECT id FROM orders WHERE status = 'paid'", dialect: 'mysql', connectionId: CONN_A, action: 'create', title: '查订单 A' })
  const summaries = templates.searchSummaries('订单', 'mysql', CONN_A)
  assert.ok(summaries.some(item => item.id === first.id))
  for (const item of summaries) {
    assert.equal(Object.hasOwn(item, 'originalSql'), false)
    assert.equal(Object.hasOwn(item, 'normalizedSql'), false)
  }
  const merged = await templates.publish({
    sql: "SELECT id FROM orders WHERE status = 'open'",
    dialect: 'mysql',
    connectionId: CONN_A,
    action: 'create',
    title: '查订单 B',
    summary: '按状态查订单',
    tags: ['orders'],
  })
  assert.equal(merged.id, first.id)
  assert.equal(templates.list().filter(item => !item.unpublished).length, 1)
  assert.match(merged.summary, /订单/)
  assert.ok(merged.tags.includes('orders'))
})

test('create without title fills suggested metadata from sql', async t => {
  const templates = store(t)
  const created = await templates.publish({
    sql: 'SELECT id, status FROM orders WHERE id = :id',
    dialect: 'mysql',
    connectionId: CONN_A,
    action: 'create',
  })
  assert.ok(created.title.trim())
  assert.ok(Array.isArray(created.tags))
  await templates.whenIdle()
  const item = templates.get(created.id)
  assert.ok(item.summary.trim())
  assert.match(item.title, /orders/i)
})

test('publish requires confirmation path and version conflicts are visible', async t => {
  const templates = store(t)
  const created = await templates.publish({ sql: 'SELECT id FROM orders WHERE id = 1', dialect: 'mysql', connectionId: CONN_A, action: 'create', title: '查订单' })
  const preview = await templates.preview('SELECT id FROM orders WHERE id = 2', 'mysql', CONN_A)
  assert.ok(preview.similar.some(hit => hit.id === created.id && hit.score >= 0.9))
  await assert.rejects(templates.publish({
    sql: 'SELECT id FROM orders WHERE id = 3', dialect: 'mysql', connectionId: CONN_A, action: 'newVersion',
    targetId: created.id, expectedVersion: created.version + 1, title: '查订单',
  }), /已被其他人更新/)
  const next = await templates.publish({
    sql: 'SELECT id, status FROM orders WHERE id = 3', dialect: 'mysql', connectionId: CONN_A, action: 'newVersion',
    targetId: created.id, expectedVersion: created.version, title: '查订单',
  })
  assert.equal(next.familyId, created.familyId)
  assert.equal(next.version, created.version + 1)
  assert.equal(templates.search('订单', 'mysql', CONN_A).length, 1)
  assert.equal(templates.list().filter(item => item.title.includes('订单')).length, 2)
  assert.ok(templates.get(created.id))
  assert.ok(templates.get(next.id))
  assert.doesNotMatch(JSON.stringify(templates.list()), /'paid'|secret/)
})

test('renameTemplate renames the lineage head in place with cross-connection dedupe', async t => {
  const templates = store(t)
  const first = await templates.publish({ sql: 'SELECT id, status FROM orders WHERE id = :id', dialect: 'mysql', connectionId: CONN_A, action: 'create', title: '旧名字' })
  await templates.publish({ sql: 'SELECT count(*) FROM order_items GROUP BY order_id', dialect: 'mysql', connectionId: CONN_A, action: 'create', title: '被占用' })
  const before = templates.get(first.id, true)
  const renamed = templates.renameTemplate({ id: first.id, connectionId: CONN_A, dialect: 'mysql', title: '  被占用  ' })
  assert.equal(renamed.title, '被占用 2')
  assert.equal(renamed.version, before.version)
  assert.equal(renamed.originalSql, before.originalSql)
  assert.equal(renamed.titleSource, 'user')
  assert.equal(new SqlTemplateStore(dirname(templates.path)).get(first.id)?.title, '被占用 2')
  assert.throws(() => templates.renameTemplate({ id: first.id, connectionId: CONN_B, dialect: 'mysql', title: '跨连接' }), /不属于此连接/)
  assert.throws(() => templates.renameTemplate({ id: first.id, connectionId: CONN_A, dialect: 'mysql', title: '   ' }), /请提供标题/)
  const unchanged = templates.renameTemplate({ id: first.id, connectionId: CONN_A, dialect: 'mysql', title: '被占用 2' })
  assert.equal(unchanged.updatedAt, renamed.updatedAt)
})

test('publishFromSql creates, merges near-duplicates, and requires connectionId', async t => {
  const templates = store(t)
  const sql = "SELECT id FROM orders WHERE status = 'paid'"
  const created = await templates.publishFromSql({ sql, dialect: 'mysql', connectionId: CONN_A, title: '查已支付订单' })
  assert.equal(created.merged, false)
  assert.equal(created.title, '查已支付订单')
  const item = templates.get(created.id, true)
  assert.ok(item)
  assert.equal(item.originalSql, sql)

  const merged = await templates.publishFromSql({
    sql: "SELECT id FROM orders WHERE status = 'open'",
    dialect: 'mysql',
    connectionId: CONN_A,
    title: '查订单（合并）',
    summary: '按状态筛选',
    tags: ['orders'],
  })
  assert.equal(merged.merged, true)
  assert.equal(merged.id, created.id)
  assert.equal(templates.list().filter(row => !row.unpublished && !row.archived).length, 1)
  const updated = templates.get(created.id, true)
  assert.equal(updated.title, '查订单（合并）')
  assert.match(updated.summary, /状态/)
  assert.ok(updated.tags.includes('orders'))

  assert.equal(templates.search('订单', 'mysql', CONN_A).length, 1)
  assert.equal(templates.search('订单', 'mysql', CONN_B).length, 0)

  await assert.rejects(templates.publishFromSql({
    sql: 'SELECT 1',
    dialect: 'mysql',
    connectionId: '',
    title: '无效',
  }), /connectionId/)
})

test('create persists before AST parse and enriches in the background', async t => {
  const templates = store(t)
  const created = await templates.publish({
    sql: 'SELECT id FROM orders WHERE id = 1',
    dialect: 'mysql',
    connectionId: CONN_A,
    action: 'create',
    title: '查订单',
  })
  assert.equal(created.features.parseOk, false)
  assert.equal(created.title, '查订单')
  await templates.whenIdle()
  const item = templates.get(created.id)
  assert.equal(item.features.parseOk, true)
  assert.ok(item.features.tables.includes('orders'))
  assert.match(item.summary, /orders/i)
})

test('enrich replaces a stored parse-failure summary', async t => {
  const { UNPARSED_TEMPLATE_SUMMARY } = await import('../../../src/shared/sql-text.ts')
  const templates = store(t)
  const created = await templates.publish({
    sql: 'SELECT id FROM orders WHERE id = 1',
    dialect: 'mysql',
    connectionId: CONN_A,
    action: 'create',
    title: '查订单',
    summary: UNPARSED_TEMPLATE_SUMMARY,
  })
  assert.equal(created.summary, UNPARSED_TEMPLATE_SUMMARY)
  await templates.whenIdle()
  const item = templates.get(created.id)
  assert.equal(item.features.parseOk, true)
  assert.doesNotMatch(item.summary, /未能完整解析/)
  assert.match(item.summary, /orders/i)
})

test('identical sql with formatting differences merges on save', async t => {
  const templates = store(t)
  const base = await templates.publishFromSql({ sql: "SELECT id FROM orders WHERE status = 'paid'", dialect: 'mysql', connectionId: CONN_A, title: '查订单' })
  const variants = [
    "select id from orders where status='open'",
    "SELECT id FROM orders WHERE status = 'open';",
    "  SELECT   id   FROM   orders   WHERE   status = 'open'  ",
    "SELECT id FROM orders -- 备注\nWHERE status = 'open'",
  ]
  for (const sql of variants) {
    const saved = await templates.publishFromSql({ sql, dialect: 'mysql', connectionId: CONN_A, title: '查订单-变体' })
    assert.equal(saved.merged, true, sql)
    assert.equal(saved.id, base.id, sql)
  }
  assert.equal(templates.list().filter(row => !row.archived && !row.unpublished).length, 1)
})

test('similar sql within threshold merges metadata only after confirmation', async t => {
  const templates = store(t)
  const base = await templates.publishFromSql({ sql: "SELECT id FROM orders WHERE status = 'paid'", dialect: 'mysql', connectionId: CONN_A, title: '查订单' })
  const sql = "SELECT id, amount FROM orders WHERE status = 'open'"
  const preview = await templates.preview(sql, 'mysql', CONN_A)
  const hit = preview.similar.find(row => row.id === base.id)
  assert.ok(hit, '相似 SQL 应出现在相似模板列表中')
  assert.ok(hit.score >= 0.35)
  assert.equal(hit.exact, false)
  const merged = await templates.publish({
    sql, dialect: 'mysql', connectionId: CONN_A, title: '查订单金额', summary: '带金额', tags: ['amount'],
    action: 'mergeMeta', targetId: base.id, expectedVersion: hit.version, expectedSnapshot: hit.expectedSnapshot,
  })
  assert.equal(merged.id, base.id)
  assert.equal(merged.originalSql, templates.get(base.id, true).originalSql)
  assert.equal(templates.list().filter(row => !row.archived && !row.unpublished).length, 1)
})

test('different sql is not merged', async t => {
  const templates = store(t)
  const base = await templates.publishFromSql({ sql: "SELECT id FROM orders WHERE status = 'paid'", dialect: 'mysql', connectionId: CONN_A, title: '查订单' })
  const other = await templates.publishFromSql({ sql: 'SELECT id FROM customers', dialect: 'mysql', connectionId: CONN_A, title: '查客户' })
  assert.equal(other.merged, false)
  assert.notEqual(other.id, base.id)
  const preview = await templates.preview('SELECT id FROM products', 'mysql', CONN_A)
  assert.ok(!preview.similar.some(row => row.exact))
})

test('a single unparsable statement only affects itself', async t => {
  const batch = await normalizeSqlExperience('SELECT id FROM orders; NOT A QUERY', 'mysql')
  assert.equal(batch.features.parseOk, false)
  assert.ok(batch.features.tables.includes('orders'))
  assert.deepEqual(batch.unparsed, ['NOT A QUERY'])
  const single = await normalizeSqlExperience('SELECT id FROM orders', 'mysql')
  assert.notEqual(single.fingerprint, batch.fingerprint)

  const templates = store(t)
  const first = await templates.publishFromSql({ sql: 'SELECT id FROM orders WHERE x = 1; NOT A QUERY', dialect: 'mysql', connectionId: CONN_A, title: '含失败语句' })
  const same = await templates.publishFromSql({ sql: 'SELECT id FROM orders WHERE x = 1; NOT A QUERY', dialect: 'mysql', connectionId: CONN_A, title: '再来一次' })
  assert.equal(same.merged, true)
  assert.equal(same.id, first.id)
  const other = await templates.publishFromSql({ sql: 'SELECT id FROM orders WHERE x = 1; STILL NOT A QUERY', dialect: 'mysql', connectionId: CONN_A, title: '失败片段不同' })
  assert.equal(other.merged, false)
})

test('historical parse-failure records are repaired on load', async t => {
  const directory = temporaryDirectory(t, 'sql-templates-repair-')
  writeFileSync(join(directory, 'sql-templates.json'), JSON.stringify({
    version: 1,
    templates: [{
      id: 'legacy-1', familyId: 'legacy-1', lineageId: 'legacy-1', version: 1, dialect: 'mysql',
      originalSql: 'SELECT\n  *\nfrom\n  hotels;\nSELECT\n  *\nfrom\n  hotels;',
      normalizedSql: 'SELECT * FROM hotels; SELECT * FROM hotels;',
      fingerprint: 'raw|select * from hotels; select * from hotels;',
      features: { operation: 'select', tables: [], columns: [], conditionColumns: [], joins: [], aggregates: [], groupBy: [], orderBy: [], risk: 'readonly', parseOk: false },
      suggestedTitle: 'SQL-1', tags: ['mysql'], summary: '未能完整解析语句结构，仅按原文保存，不会自动合并到已有模板。',
      title: '旧记录', archived: false, usageCount: 0, updatedAt: new Date().toISOString(), variant: 'objective',
    }],
  }))
  const templates = new SqlTemplateStore(directory)
  assert.equal(templates.get('legacy-1', true).features.parseOk, false)
  await templates.whenIdle()
  const repaired = templates.get('legacy-1', true)
  assert.equal(repaired.features.parseOk, true)
  assert.ok(repaired.features.tables.includes('hotels'))
  assert.doesNotMatch(repaired.summary, /未能完整解析/)
})

test('load repairs are batched and rotate toward the oldest records', async t => {
  const directory = temporaryDirectory(t, 'sql-templates-repair-rotate-')
  const stamp = index => new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString()
  const records = Array.from({ length: 25 }, (_, index) => ({
    id: `fail-${String(index + 1).padStart(2, '0')}`,
    familyId: `family-${String(index + 1).padStart(2, '0')}`,
    version: 1, variant: 'default', dialect: 'mysql', connectionId: `conn-${index + 1}`,
    title: `失败记录 ${index + 1}`, summary: '未能完整解析语句结构，仅按原文保存，不会自动合并到已有模板。', tags: ['mysql'],
    originalSql: `NOT A QUERY ${index + 1}`, normalizedSql: `NOT A QUERY ${index + 1}`,
    fingerprint: `raw|NOT A QUERY ${index + 1}`,
    features: { operation: 'unknown', tables: [], columns: [], conditionColumns: [], joins: [], aggregates: [], groupBy: [], orderBy: [], risk: 'unknown', parseOk: false },
    unpublished: false, archived: false, usageCount: 0, updatedAt: stamp(index),
  }))
  writeFileSync(join(directory, 'sql-templates.json'), JSON.stringify({ version: 1, templates: records }))
  const readRows = name => JSON.parse(readFileSync(join(directory, name), 'utf8')).templates
  // #enrich 每次尝试都会刷新 updatedAt，用它的变化判断“这一轮补解析了哪几条”。
  const touchedSince = (before, rows) => rows.filter(row => row.updatedAt !== before.find(prev => prev.id === row.id).updatedAt).map(row => row.id).sort()

  const beforeFirst = readRows('sql-templates.json')
  const first = new SqlTemplateStore(directory)
  first.list()
  await first.whenIdle()
  const firstTouched = touchedSince(beforeFirst, first.list())
  assert.equal(firstTouched.length, 20)
  assert.deepEqual(firstTouched, records.slice(0, 20).map(row => row.id).sort())

  const beforeSecond = readRows('knowledge.json')
  const second = new SqlTemplateStore(directory)
  second.list()
  await second.whenIdle()
  const secondTouched = touchedSince(beforeSecond, second.list())
  assert.equal(secondTouched.length, 20)
  // 第二轮轮到上一轮没碰过的尾部记录，而不是又从头来一遍。
  for (const id of ['fail-21', 'fail-22', 'fail-23', 'fail-24', 'fail-25']) assert.ok(secondTouched.includes(id), id)
  // 上一轮刚试过、时间戳最新的五条排到队尾，本轮不再重复。
  for (const id of ['fail-16', 'fail-17', 'fail-18', 'fail-19', 'fail-20']) assert.ok(!secondTouched.includes(id), id)
  assert.ok(secondTouched.includes('fail-01'))
})

test('archived templates disappear from search but remain in store', async t => {
  const templates = store(t)
  const created = await templates.publish({ sql: 'SELECT id FROM archive_me', dialect: 'mysql', connectionId: CONN_A, action: 'create', title: '待归档' })
  assert.ok(templates.searchSummaries('待归档', 'mysql', CONN_A).some(item => item.id === created.id))
  templates.archive(created.id, created.version, created.archiveGuard)
  assert.equal(templates.searchSummaries('待归档', 'mysql', CONN_A).length, 0)
  const row = templates.list().find(item => item.id === created.id)
  assert.ok(row?.archived)
  await assert.rejects(async()=>new KnowledgeService(templates).dispatch('mysql', CONN_A, { action: 'template-get', id: created.id }), /不存在|归档|不属于/)
})
}
