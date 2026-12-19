import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeSqlExperience } from '../../../src/host/sql-template-normalizer.ts'
import { similarTemplates } from '../../../src/host/sql-template-similarity.ts'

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
  const { authorizeStatement } = await import('../../../src/host/query-policy.mjs')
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
