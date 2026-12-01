import {KnowledgeService} from '../src/host/knowledge-service.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeSqlExperience } from '../src/host/sql-template-normalizer.ts'
import { similarTemplates } from '../src/host/sql-template-similarity.ts'
import { SqlTemplateStore } from '../src/host/sql-template-store.ts'
import { temporaryDirectory } from './helpers.mjs'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

function store(t) {
  const directory = temporaryDirectory(t, 'sql-templates-')
  const templates = new SqlTemplateStore(directory)
  return templates
}

const CONN_A = '11111111-1111-4111-8111-111111111111'
const CONN_B = '22222222-2222-4222-8222-222222222222'

test('constant and whitespace differences share a fingerprint', async () => {
  const a = await normalizeSqlExperience("SELECT id FROM orders WHERE status = 'paid'", 'mysql')
  const b = await normalizeSqlExperience("select  id  from  orders  where status = 'open'", 'mysql')
  assert.equal(a.features.parseOk, true)
  assert.equal(a.fingerprint, b.fingerprint)
  assert.match(a.normalizedSql, /:s/)
})

test('different tables are not treated as duplicates', async () => {
  const a = await normalizeSqlExperience('SELECT id FROM orders', 'mysql')
  const b = await normalizeSqlExperience('SELECT id FROM customers', 'mysql')
  assert.notEqual(a.fingerprint, b.fingerprint)
})

test('unparsed sql cannot auto-merge with a parsed template', async () => {
  const parsed = await normalizeSqlExperience('SELECT id FROM orders', 'mysql')
  const raw = await normalizeSqlExperience('not a statement !!!', 'mysql')
  assert.equal(raw.features.parseOk, false)
  const hits = similarTemplates(raw, [{
    id: 't1', familyId: 'f1', version: 1, title: '查询 orders', summary: '', tags: [],
    normalizedSql: parsed.normalizedSql, fingerprint: parsed.fingerprint, features: parsed.features,
    archived: false, usageCount: 0, updatedAt: new Date().toISOString(),
  }])
  assert.ok(!hits.some(hit => hit.score >= 0.5 && hit.reasons.every(reason => !/未解析/.test(reason))) || hits[0].score < 0.5)
})

test('two SELECTs with nothing in common are not offered as mergeable', async () => {
  const emptyFeatures = operation => ({
    operation, tables: [], columns: [], conditionColumns: [], joins: [], aggregates: [], groupBy: [], orderBy: [],
    risk: 'readonly', parseOk: false,
  })
  const raw = await normalizeSqlExperience('SELECT * FORM orders', 'mysql')
  const other = await normalizeSqlExperience('SELECT id FRM customers', 'mysql')
  assert.equal(raw.features.parseOk, false)
  assert.equal(other.features.parseOk, false)
  const index = {
    id: 't1', familyId: 'f1', version: 1, title: '无关条目', summary: '', tags: [],
    normalizedSql: other.normalizedSql, fingerprint: other.fingerprint, features: other.features,
    archived: false, usageCount: 0, updatedAt: new Date().toISOString(),
  }
  // 两边都是 select、两边都没有可比对的表/列/条件：旧算法给 0.82，现在不该出现在相似列表里。
  assert.deepEqual(similarTemplates(raw, [index]), [])
  assert.deepEqual(similarTemplates(raw, [{ ...index, features: emptyFeatures('select') }]), [])

  // 解析成功的两条，若表不同且其余特征为空，同样不能靠「同为 select」凑分。
  const parsed = await normalizeSqlExperience('SELECT id FROM orders', 'mysql')
  const differentTable = {
    ...emptyFeatures('select'), parseOk: true, tables: ['CUSTOMERS'], columns: ['ID'],
  }
  assert.deepEqual(similarTemplates(parsed, [{ ...index, features: differentTable }]), [])
})

test('comment-only SQL never matches another comment by empty normalized text', async () => {
  const a = await normalizeSqlExperience('/* a */', 'mysql')
  const b = await normalizeSqlExperience('/* b */', 'mysql')
  assert.equal(a.normalizedSql, '')
  assert.equal(a.fingerprint, 'raw|')
  const index = {
    id: 't1', familyId: 'f1', version: 1, title: '另一段注释', summary: '', tags: [],
    normalizedSql: b.normalizedSql, fingerprint: b.fingerprint, features: b.features,
    archived: false, usageCount: 0, updatedAt: new Date().toISOString(),
  }
  assert.deepEqual(similarTemplates(a, [index]), [])
})

const oracleCases = [
  ['SELECT DBMS_RANDOM.VALUE() FROM DUAL', { operation: 'select', risk: 'readonly', tables: [] }],
  ['SELECT * FROM OTHER.RECORDS', { operation: 'select', risk: 'readonly', tables: ['RECORDS'] }],
  ["SELECT id, NVL(note, 'empty') FROM RECORDS", { operation: 'select', risk: 'readonly', tables: ['RECORDS'], columns: ['ID', 'NOTE'] }],
  ['INSERT INTO RECORDS (id) VALUES (1)', { operation: 'insert', risk: 'dml', tables: ['RECORDS'], columns: ['ID'] }],
  ['UPDATE RECORDS SET id = 2 WHERE id = 1', { operation: 'update', risk: 'dml', tables: ['RECORDS'], columns: ['ID'], conditionColumns: ['ID'] }],
  ['DELETE FROM RECORDS WHERE id = 1', { operation: 'delete', risk: 'dml', tables: ['RECORDS'], conditionColumns: ['ID'] }],
  ["MERGE INTO t USING s ON (t.id = s.id) WHEN MATCHED THEN UPDATE SET t.v = s.v WHEN NOT MATCHED THEN INSERT (id, v) VALUES (s.id, s.v)", { operation: 'merge', risk: 'dml', tables: ['S', 'T'], columns: ['ID', 'V'] }],
]

test('Oracle templates parse SELECT/DML features without PostgreSQL fallback', async () => {
  const join = await normalizeSqlExperience(
    "SELECT c.id, COUNT(o.id) FROM customers c LEFT JOIN orders o ON c.id = o.customer_id WHERE c.status = 'open' GROUP BY c.id HAVING COUNT(o.id) > 1 ORDER BY c.id",
    'oracle',
  )
  assert.equal(join.features.parseOk, true)
  assert.equal(join.features.operation, 'select')
  assert.deepEqual(join.features.tables, ['CUSTOMERS', 'ORDERS'])
  assert.ok(join.features.columns.includes('ID'))
  assert.ok(join.features.columns.includes('STATUS'))
  assert.ok(join.features.conditionColumns.includes('STATUS'))
  assert.ok(join.features.joins.some(item => /LEFT/.test(item)))
  assert.deepEqual(join.features.aggregates, ['COUNT'])
  assert.deepEqual(join.features.groupBy, ['ID'])
  assert.deepEqual(join.features.orderBy, ['ID'])
  assert.equal(join.features.risk, 'readonly')

  for (const [sql, expect] of oracleCases) {
    const result = await normalizeSqlExperience(sql, 'oracle')
    assert.equal(result.features.parseOk, true, sql)
    assert.equal(result.features.operation, expect.operation, sql)
    assert.equal(result.features.risk, expect.risk, sql)
    if (expect.tables) assert.deepEqual(result.features.tables, expect.tables, sql)
    if (expect.columns) for (const column of expect.columns) assert.ok(result.features.columns.includes(column), `${sql} missing ${column}`)
    if (expect.conditionColumns) for (const column of expect.conditionColumns) assert.ok(result.features.conditionColumns.includes(column), `${sql} missing condition ${column}`)
  }
})

test('Oracle unquoted names share a fingerprint; quoted names keep their own identity', async () => {
  const a = await normalizeSqlExperience("SELECT id FROM orders WHERE status = 'paid'", 'oracle')
  const b = await normalizeSqlExperience("select  id  from  orders  where status = 'open'", 'oracle')
  const quoted = await normalizeSqlExperience('SELECT "ID" FROM "Orders" WHERE "Status" = :status FETCH FIRST 100 ROWS ONLY', 'oracle')
  const cte = await normalizeSqlExperience('WITH c AS (SELECT id FROM records) SELECT COUNT(id) FROM c', 'oracle')
  assert.equal(a.features.parseOk, true)
  assert.equal(a.fingerprint, b.fingerprint)
  assert.deepEqual(a.features.tables, ['ORDERS'])
  assert.equal(quoted.features.parseOk, true)
  assert.deepEqual(quoted.features.tables, ['Orders'])
  assert.notEqual(quoted.fingerprint, a.fingerprint)
  assert.equal(cte.features.operation, 'with')
  assert.deepEqual(cte.features.tables, ['RECORDS'])
  assert.deepEqual(cte.features.aggregates, ['COUNT'])
})

test('unreliable Oracle SQL stays unparsed and cannot auto-merge', async () => {
  const parsed = await normalizeSqlExperience('SELECT id FROM orders', 'oracle')
  const raw = await normalizeSqlExperience('CREATE TABLE T (ID NUMBER)', 'oracle')
  const junk = await normalizeSqlExperience('NOT A QUERY', 'oracle')
  assert.equal(raw.features.parseOk, false)
  assert.equal(junk.features.parseOk, false)
  const hits = similarTemplates(raw, [{
    id: 't1', familyId: 'f1', version: 1, title: '查询 orders', summary: '', tags: [],
    normalizedSql: parsed.normalizedSql, fingerprint: parsed.fingerprint, features: parsed.features,
    archived: false, usageCount: 0, updatedAt: new Date().toISOString(),
  }])
  assert.ok(!hits.some(hit => hit.score >= 0.5 && hit.reasons.every(reason => !/未解析/.test(reason))) || hits[0].score < 0.5)
})

test('Oracle template merge follows the same object set as query policy for readable DML', async () => {
  const { authorizeStatement } = await import('../src/host/query-policy.mjs')
  const readable = [
    'SELECT DBMS_RANDOM.VALUE() FROM DUAL',
    'SELECT * FROM OTHER.RECORDS',
    "SELECT id, NVL(note, 'empty') FROM RECORDS",
    'INSERT INTO RECORDS (id) VALUES (1)',
    'UPDATE RECORDS SET id = 2 WHERE id = 1',
  ]
  for (const sql of readable) {
    const policy = await authorizeStatement('oracle', sql, 'BUSINESS')
    const template = await normalizeSqlExperience(sql, 'oracle')
    assert.equal(template.features.parseOk, true, sql)
    assert.deepEqual([...template.features.tables].sort(), [...policy.tables].sort(), sql)
    assert.equal(template.features.risk, policy.kind === 'select' ? 'readonly' : 'dml', sql)
  }
  const paid = await normalizeSqlExperience("INSERT INTO orders (id, status) VALUES (1, 'paid')", 'oracle')
  const open = await normalizeSqlExperience("INSERT INTO orders (id, status) VALUES (2, 'open')", 'oracle')
  assert.equal(paid.fingerprint, open.fingerprint)
  const hits = similarTemplates(open, [{
    id: 't1', familyId: 'f1', version: 1, title: '新增 orders', summary: '', tags: [],
    normalizedSql: paid.normalizedSql, fingerprint: paid.fingerprint, features: paid.features,
    archived: false, usageCount: 0, updatedAt: new Date().toISOString(),
  }])
  assert.equal(hits[0]?.score, 1)
})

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

test('multi-statement SQL is parsed per statement and does not use the failure sentence as summary', async () => {
  const batch = await normalizeSqlExperience('SELECT a; SELECT b', 'mysql')
  assert.equal(batch.features.parseOk, true)
  assert.doesNotMatch(batch.suggestedSummary, /未能完整解析/)
  const partial = await normalizeSqlExperience('SELECT id FROM orders; NOT A QUERY', 'mysql')
  assert.equal(partial.features.parseOk, false)
  assert.ok(partial.features.tables.includes('orders'))
  assert.equal(partial.suggestedSummary, '')
  const single = await normalizeSqlExperience('SELECT id FROM orders', 'mysql')
  assert.equal(single.features.parseOk, true)
  assert.match(single.suggestedSummary, /orders/i)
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
  const { UNPARSED_TEMPLATE_SUMMARY } = await import('../src/shared/sql-text.ts')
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

test('and/or and negation are never treated as identical', async () => {
  const pairs = [
    ['SELECT id FROM orders WHERE a = 1 AND b = 2', 'SELECT id FROM orders WHERE a = 1 OR b = 2'],
    ['SELECT id FROM orders WHERE a = 1', 'SELECT id FROM orders WHERE a <> 1'],
    ['SELECT id FROM orders WHERE a IN (1, 2)', 'SELECT id FROM orders WHERE a NOT IN (1, 2)'],
  ]
  for (const [left, right] of pairs) {
    const a = await normalizeSqlExperience(left, 'mysql')
    const b = await normalizeSqlExperience(right, 'mysql')
    assert.notEqual(a.normalizedSql, b.normalizedSql, `${left} / ${right}`)
  }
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
