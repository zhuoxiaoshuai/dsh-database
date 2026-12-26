import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { prepareSqlFormat } from '../../../src/shared/sql-format.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { SqlTemplateStore } from '../../../src/host/sql-template-store.ts'

// ---- sql-format-host.test.mjs ----
{
for (const dialect of ['mysql', 'oracle']) test(`${dialect}: canonical Host range formatting validates content, context and control atomically`, async t => {
  const directory = temporaryDirectory(t, 'sql-format-host-')
  const executions = new ExecutionStore(directory)
  const service = new ConnectionService(() => true, directory, pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs')), undefined, executions)
  t.after(() => service.dispose())
  const connection = await service.open(connectionInput({ dialect }), false)
  const id = connection.id
  const get = () => service.getExecutionDocument(id)
  const set = text => service.updateExecutionDocument(id, text, 'ai', get().revision, undefined, { schema: 'app' })
  const sql = 'SELECT * FROM t WHERE code IN (A001 A002); SELECT 9;'
  set(sql)
  const before = get()
  const formatRange = { from: sql.indexOf('A001'), to: sql.indexOf('A002') + 4 }
  const result = prepareSqlFormat(sql, dialect, formatRange)
  const request = { text: result.text, generation: connection.generation, revision: before.revision, context: before.context, source: 'format', formatRange }
  for (const bad of [
    { ...request, text: result.text.replace('SELECT 9', 'DELETE FROM t') },
    { ...request, context: { schema: 'other' } },
    { ...request, revision: before.revision - 1 },
    { ...request, generation: 'stale-generation' },
    { ...request, generation: undefined },
    { ...request, formatRange: { from: 0, to: sql.length + 1 } },
    { ...request, formatRange: null },
    { ...request, formatRange: { from: 0, to: 0 } },
    { ...request, source: 'user' },
    { ...request, source: 'system' },
  ]) {
    assert.throws(() => service.updateExecutionDocumentFromBrowser(id, bad))
    assert.deepEqual(get(), before)
  }
  const converted = service.updateExecutionDocumentFromBrowser(id, request)
  assert.equal(converted.text, result.text)
  assert.equal(converted.controller, 'user')
  assert.equal(converted.controllerReason, 'user-edit')
  assert.equal(converted.revision, before.revision + 1)
  assert.deepEqual(converted.context, before.context)
  assert.equal(executions.list('owner').length, 0, 'formatting creates no SQL execution')
  service.controlExecutionDocument(id, 'ai', undefined, undefined, get().revision)
  const original = 'select id from records; SELECT 9;'
  set(original)
  const doc = get()
  const range = { from: 0, to: original.indexOf(';') + 1 }
  const formatted = prepareSqlFormat(original, dialect, range)
  const saved = service.updateExecutionDocumentFromBrowser(id, { text: formatted.text, source: 'format', formatRange: range,
    revision: doc.revision, generation: connection.generation, context: doc.context })
  assert.equal(saved.controller, 'ai', 'SQL whitespace formatting retains AI control')
  assert.equal(saved.text.slice(-10), original.slice(-10))
  service.controlExecutionDocument(id, 'ai', undefined, undefined, get().revision)
  const extended = 'SELECT * FROM t WHERE code IN (A-001 A-002);'
  set(extended)
  const extendedDoc = get()
  const extendedFrom = extended.indexOf('A-001')
  const extendedRange = { from: extendedFrom, to: extendedFrom + 'A-001 A-002'.length }
  const extendedFormatted = prepareSqlFormat(extended, dialect, extendedRange)
  assert.equal(extendedFormatted.kind, 'values')
  assert.equal(extendedFormatted.insert, "'A-001', 'A-002'")
  const extendedSaved = service.updateExecutionDocumentFromBrowser(id, { text: extendedFormatted.text, source: 'format', formatRange: extendedRange,
    revision: extendedDoc.revision, generation: connection.generation, context: extendedDoc.context })
  assert.equal(extendedSaved.text, extendedFormatted.text)
  assert.equal(extendedSaved.controller, 'user')
})
}

// ---- sql-template-merge.test.mjs ----
{
const CONN_A = '11111111-1111-4111-8111-111111111111'
const CONN_B = '22222222-2222-4222-8222-222222222222'

function store(t) {
  return new SqlTemplateStore(temporaryDirectory(t, 'sql-template-merge-'))
}

/** 列表真正展示的条目：每条版本链只有一个 head，旧版本不算“一条”。 */
function visibleRows(templates, connectionId = CONN_A) {
  return templates.search('', 'mysql', connectionId)
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

test('titles come from sql content and duplicates get a numeric suffix', async t => {
  const templates = store(t)
  const first = await templates.publishFromSql({ sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-1' })
  const second = await templates.publishFromSql({ sql: 'SELECT code FROM orders', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-2' })
  assert.equal(first.title, '查询 orders')
  assert.equal(second.title, '查询 orders 2')
  assert.equal(new Set(visibleRows(templates).map(row => row.title)).size, 2)

  const user = await templates.publishFromSql({ sql: 'SELECT id FROM hotels WHERE id = 1', dialect: 'mysql', connectionId: CONN_A, title: '我的查询' })
  assert.equal(user.title, '我的查询')
  await templates.whenIdle()
  // 用户手改的标题不被补解析覆盖。
  assert.equal(templates.list().find(row => row.id === user.id).title, '我的查询')
})

test('merge persists the handwritten sql, keeps both originals, and leaves one visible row', async t => {
  const templates = store(t)
  const left = await templates.publishFromSql({ sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-1' })
  const rightSql = 'SELECT id FROM customers'
  const right = await templates.publishFromSql({ sql: rightSql, dialect: 'mysql', connectionId: CONN_A, title: 'SQL-2' })
  const leftSql = templates.list().find(row => row.id === left.id).originalSql
  const rightHash = sha256(rightSql)
  const resultSql = "SELECT id FROM orders WHERE status = 'open'"

  const result = await templates.merge({
    targetId: left.id,
    sourceIds: [right.id],
    sql: resultSql,
    connectionId: CONN_A,
    dialect: 'mysql',
  })
  assert.equal(result.familyId, templates.list().find(row => row.id === left.id).familyId)
  assert.equal(result.version, left.version + 1)
  assert.deepEqual(result.mergedFrom, [right.id])
  assert.ok(result.mergedAt)
  assert.equal(visibleRows(templates).length, 1)

  const after = templates.list()
  assert.equal(after.find(row => row.id === result.id).originalSql, resultSql)
  const source = after.find(row => row.id === right.id)
  assert.equal(source.archived, true)
  assert.equal(source.originalSql, rightSql)
  assert.equal(sha256(source.originalSql), rightHash)
  assert.equal(source.mergedInto, result.id)

  const raw = readFileSync(join(templates.path), 'utf8')
  assert.ok(raw.includes(leftSql))
  assert.ok(raw.includes(rightSql))
  assert.ok(raw.includes(resultSql))

  // 合并后再保存来源 SQL：回到合并结果，列表不出现第二条。
  const resaved = await templates.publishFromSql({ sql: rightSql, dialect: 'mysql', connectionId: CONN_A, title: 'SQL-2' })
  assert.equal(resaved.merged, true)
  assert.equal(resaved.id, result.id)
  assert.equal(visibleRows(templates).length, 1)

  templates.unmerge(result.id, result.archiveGuard)
  assert.equal(visibleRows(templates).length, 2)
  const restored = templates.list().find(row => row.id === right.id)
  assert.equal(restored.archived, false)
  assert.equal(restored.originalSql, rightSql)
  assert.equal(sha256(restored.originalSql), rightHash)
  assert.equal(restored.mergedInto, undefined)
  assert.ok(readFileSync(join(templates.path), 'utf8').includes(resultSql))
})

test('keepTarget archives sources without creating a new version', async t => {
  const templates = store(t)
  const left = await templates.publishFromSql({ sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-1' })
  const right = await templates.publishFromSql({ sql: 'SELECT id FROM customers', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-2' })
  const before = templates.list().find(row => row.id === left.id)

  const result = await templates.merge({
    targetId: left.id, sourceIds: [right.id], sql: before.originalSql,
    connectionId: CONN_A, dialect: 'mysql', keepTarget: true,
  })
  assert.equal(result.id, left.id)
  assert.equal(result.version, before.version, '不新增版本时不能涨版本号')
  assert.deepEqual(result.mergedFrom, [right.id], '仍需记录被归档来源')
  const after = templates.list()
  assert.equal(after.find(row => row.id === left.id).originalSql, before.originalSql, '正文保持目标原文')
  assert.equal(after.find(row => row.id === right.id).archived, true)
  assert.equal(after.find(row => row.id === right.id).mergedInto, left.id)
  assert.equal(visibleRows(templates).length, 1)

  templates.unmerge(result.id, result.archiveGuard)
  assert.equal(visibleRows(templates).length, 2, '撤销后来源必须恢复')
})


test('unmerge renumbers a restored head when its title was taken while archived', async t => {
  const templates = store(t)
  const left = await templates.publishFromSql({ sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: CONN_A, title: '订单查询' })
  const right = await templates.publishFromSql({ sql: 'SELECT id FROM customers', dialect: 'mysql', connectionId: CONN_A, title: '客户查询' })
  const result = await templates.merge({
    targetId: left.id, sourceIds: [right.id], sql: "SELECT id FROM orders WHERE status = 'open'", connectionId: CONN_A, dialect: 'mysql',
  })
  // 合并期间来源不可见，新条目可以占用它的标题。
  const takeover = await templates.publishFromSql({ sql: 'SELECT id FROM customers WHERE id = 9', dialect: 'mysql', connectionId: CONN_A, title: '客户查询' })
  assert.equal(takeover.title, '客户查询')
  templates.unmerge(result.id, result.archiveGuard)
  // 恢复可见时只给后可见的那条加序号，来源正文不变。
  assert.equal(templates.list().find(row => row.id === right.id).title, '客户查询 2')
  assert.equal(templates.list().find(row => row.id === right.id).originalSql, 'SELECT id FROM customers')
  assert.deepEqual(visibleRows(templates).map(row => row.title).sort(), ['客户查询', '客户查询 2', '订单查询'].sort())
})

test('merge rejects cross-connection and unparsable final sql', async t => {
  const templates = store(t)
  const left = await templates.publishFromSql({ sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-1' })
  const otherConnection = await templates.publishFromSql({ sql: 'SELECT id FROM customers', dialect: 'mysql', connectionId: CONN_B, title: 'SQL-2' })
  await assert.rejects(templates.merge({
    targetId: left.id, sourceIds: [otherConnection.id], sql: 'SELECT id FROM orders', connectionId: CONN_A, dialect: 'mysql',
  }), /不属于此连接/)

  const right = await templates.publishFromSql({ sql: 'SELECT id FROM customers', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-3' })
  const before = readFileSync(join(templates.path), 'utf8')
  await assert.rejects(templates.merge({
    targetId: left.id, sourceIds: [right.id], sql: 'NOT A QUERY', connectionId: CONN_A, dialect: 'mysql',
  }), /合并需要两侧都能解析/)
  // 失败是全有或全无：文件一个字节都不变。
  assert.equal(readFileSync(join(templates.path), 'utf8'), before)
})

test('merge preview exposes both originals and explains cross-connection blocks', async t => {
  const templates = store(t)
  const left = await templates.publishFromSql({ sql: 'SELECT id FROM orders WHERE status = 1', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-1' })
  const rightSql = 'SELECT id FROM customers WHERE status = 2'
  const right = await templates.publishFromSql({ sql: rightSql, dialect: 'mysql', connectionId: CONN_A, title: 'SQL-2' })
  const other = await templates.publishFromSql({ sql: 'SELECT id FROM payments WHERE status = 3', dialect: 'mysql', connectionId: CONN_B, title: 'SQL-3' })

  const preview = templates.mergePreview({ targetId: left.id, sourceIds: [right.id, other.id], connectionId: CONN_A, dialect: 'mysql' })
  assert.equal(preview.sides.length, 1)
  assert.equal(preview.sides[0].sql, rightSql)
  assert.equal(sha256(preview.sides[0].sql), sha256(rightSql))
  assert.equal(preview.sides[0].statements, 1)
  assert.equal(preview.target.statements, 1)
  const blocked = preview.blocked.find(item => item.id === other.id)
  assert.match(blocked.reason, /分属不同连接，不能合并/)
})

test('save preview returns the final deduped parsed title before saving', async t => {
  const templates = store(t)
  await templates.publishFromSql({ sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-1' })
  const preview = await templates.preview('SELECT id FROM orders LIMIT 1', 'mysql', CONN_A)
  assert.equal(preview.generatedBase, '查询 orders')
  assert.equal(preview.generatedTitle, '查询 orders 2')
})

test('publish keeps auto titles updateable and marks edited titles as user', async t => {
  const templates = store(t)
  const auto = await templates.publishFromSql({
    sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: CONN_A,
    title: '查询 orders', titleSource: 'auto',
  })
  assert.equal(auto.title, '查询 orders')
  assert.equal(templates.list().find(row => row.id === auto.id).titleSource, 'auto')

  const user = await templates.publishFromSql({
    sql: 'SELECT id FROM hotels', dialect: 'mysql', connectionId: CONN_A, title: '我的酒店查询', titleSource: 'user',
  })
  assert.equal(user.title, '我的酒店查询')
  assert.equal(templates.list().find(row => row.id === user.id).titleSource, 'user')
})

test('legacy duplicate visible heads are repaired on load and stay idempotent', async t => {
  const directory = temporaryDirectory(t, 'sql-template-title-repair-')
  const stamp = offset => new Date(Date.UTC(2026, 0, 1, 0, 0, offset)).toISOString()
  const record = (id, connectionId, updatedAt, schema) => ({
    id, familyId: id, lineageId: id, version: 1, variant: 'default', dialect: 'mysql', connectionId,
    ...(schema ? { schema } : {}),
    title: '写入 2222', summary: '', tags: [], originalSql: `SELECT id FROM t_${id}`, normalizedSql: `SELECT id FROM t_${id}`,
    fingerprint: `fp-${id}`, features: {
      operation: 'insert', tables: ['2222'], columns: [], conditionColumns: [], joins: [], aggregates: [], groupBy: [], orderBy: [], risk: 'write', parseOk: true,
    },
    unpublished: false, archived: false, usageCount: 0, updatedAt,
  })
  // 模拟旧版本落盘：同一连接同一库内两个可见 head 同名才追加序号；跨连接、跨库允许同名。
  writeFileSync(join(directory, 'knowledge.json'), JSON.stringify({
    version: 3,
    templates: [
      record('a', CONN_A, stamp(1), 'app'),
      record('b', CONN_B, stamp(2), 'app'),
      record('c', CONN_A, stamp(3), 'app'),
      record('d', CONN_A, stamp(4), 'report'),
    ],
    commands: [], tidies: [],
  }))

  const templates = new SqlTemplateStore(directory)
  const titles = store => Object.fromEntries(store.list().map(row => [row.id, row.title]))
  assert.deepEqual(titles(templates), { a: '写入 2222', b: '写入 2222', c: '写入 2222 2', d: '写入 2222' })

  // 再次打开不重复加序号。
  const reopened = new SqlTemplateStore(directory)
  assert.deepEqual(titles(reopened), { a: '写入 2222', b: '写入 2222', c: '写入 2222 2', d: '写入 2222' })
})

test('legacy auto-numbered titles restore within their own library on load', async t => {
  const directory = temporaryDirectory(t, 'sql-template-title-restore-')
  const stamp = offset => new Date(Date.UTC(2026, 0, 1, 0, 0, offset)).toISOString()
  const record = (id, connectionId, schema, title, titleSource, updatedAt) => ({
    id, familyId: id, lineageId: id, version: 1, variant: 'default', dialect: 'mysql', connectionId, schema,
    title, titleSource, summary: '', tags: [], originalSql: `SELECT id FROM t_${id}`, normalizedSql: `SELECT id FROM t_${id}`,
    fingerprint: `fp-${id}`, features: {
      operation: 'select', tables: [`t_${id}`], columns: [], conditionColumns: [], joins: [], aggregates: [], groupBy: [], orderBy: [], risk: 'readonly', parseOk: true,
    },
    unpublished: false, archived: false, usageCount: 0, updatedAt,
  })
  writeFileSync(join(directory, 'knowledge.json'), JSON.stringify({
    version: 3,
    templates: [
      record('base', CONN_A, 'app', '查询 orders', 'auto', stamp(1)),
      record('otherConnection', CONN_B, 'app', '查询 orders 2', 'auto', stamp(2)),
      record('otherLibrary', CONN_A, 'report', '查询 orders 3', 'auto', stamp(3)),
      record('userTitle', CONN_B, 'report', '查询 orders 2', 'user', stamp(4)),
      record('sameLibraryDup', CONN_A, 'app', '查询 orders 2', 'auto', stamp(5)),
    ],
    commands: [], tidies: [],
  }))

  const templates = new SqlTemplateStore(directory)
  const titles = Object.fromEntries(templates.list().map(row => [row.id, row.title]))
  assert.deepEqual(titles, {
    base: '查询 orders',
    otherConnection: '查询 orders',
    otherLibrary: '查询 orders',
    userTitle: '查询 orders 2',
    sameLibraryDup: '查询 orders 2',
  })
})

test('second merge appends sources without losing the first ones', async t => {
  const templates = store(t)
  const left = await templates.publishFromSql({ sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-1' })
  const right = await templates.publishFromSql({ sql: 'SELECT id FROM customers', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-2' })
  const third = await templates.publishFromSql({ sql: 'SELECT id FROM payments', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-3' })
  const first = await templates.merge({ targetId: left.id, sourceIds: [right.id], sql: "SELECT id FROM orders WHERE a = 1", connectionId: CONN_A, dialect: 'mysql' })
  const second = await templates.merge({ targetId: first.id, sourceIds: [third.id], sql: "SELECT id FROM orders WHERE a = 1 AND b = 2", connectionId: CONN_A, dialect: 'mysql' })
  assert.deepEqual(second.mergedFrom, [right.id, third.id])
  assert.equal(second.version, 3)
  assert.equal(visibleRows(templates).length, 1)
  assert.deepEqual(templates.mergeSourceRows(second.id).map(row => row.id), [right.id, third.id])
  assert.equal(templates.mergeSourceRows(second.id)[0].sha256, sha256('SELECT id FROM customers'))
})

test('mergedFrom accepts a legacy string and ignores dirty values', async t => {
  const directory = temporaryDirectory(t, 'sql-template-merge-legacy-')
  const stamp = new Date(Date.UTC(2026, 0, 1)).toISOString()
  const record = (id, mergedFrom) => ({
    id, familyId: id, lineageId: id, version: 2, variant: 'default', dialect: 'mysql', connectionId: CONN_A,
    title: `条目 ${id}`, summary: '', tags: [], originalSql: `SELECT id FROM t_${id}`, normalizedSql: `SELECT id FROM t_${id}`,
    fingerprint: `fp-${id}`, features: { operation: 'select', tables: [`t_${id}`], columns: [], conditionColumns: [], joins: [], aggregates: [], groupBy: [], orderBy: [], risk: 'readonly', parseOk: true },
    unpublished: false, archived: false, usageCount: 0, updatedAt: stamp, mergedFrom,
  })
  writeFileSync(join(directory, 'knowledge.json'), JSON.stringify({
    version: 3, templates: [record('a', 'old-source'), record('b', ['keep', '', 42, null, 'keep'])], commands: [], tidies: [],
  }))
  const templates = new SqlTemplateStore(directory)
  assert.deepEqual(templates.list().find(row => row.id === 'a').mergedFrom, ['old-source'])
  assert.deepEqual(templates.list().find(row => row.id === 'b').mergedFrom, ['keep'])
  // lazy migration：读取时归一，下一次写盘才是数组；触发一次真实保存再断言落盘形态。
  await templates.publishFromSql({ sql: 'SELECT id FROM t_new', dialect: 'mysql', connectionId: CONN_A, title: '新条目' })
  const written = JSON.parse(readFileSync(join(templates.path), 'utf8')).templates
  assert.deepEqual(written.find(row => row.id === 'a').mergedFrom, ['old-source'])
  assert.deepEqual(written.find(row => row.id === 'b').mergedFrom, ['keep'])
})

test('merge refuses to grow history past the limit instead of silently dropping sources', async t => {
  const directory = temporaryDirectory(t, 'sql-template-merge-limit-')
  const stamp = new Date(Date.UTC(2026, 0, 1)).toISOString()
  const history = Array.from({ length: 50 }, (_, index) => `old-${index}`)
  const base = {
    version: 2, variant: 'default', dialect: 'mysql', connectionId: CONN_A, summary: '', tags: [],
    originalSql: 'SELECT id FROM orders', normalizedSql: 'SELECT id FROM orders', fingerprint: 'fp-a',
    features: { operation: 'select', tables: ['orders'], columns: [], conditionColumns: [], joins: [], aggregates: [], groupBy: [], orderBy: [], risk: 'readonly', parseOk: true },
    unpublished: false, archived: false, usageCount: 0, updatedAt: stamp,
  }
  writeFileSync(join(directory, 'knowledge.json'), JSON.stringify({
    version: 3,
    templates: [
      { ...base, id: 'target', familyId: 'target', lineageId: 'target', title: '目标', mergedFrom: history },
      { ...base, id: 'source', familyId: 'source', lineageId: 'source', title: '来源', originalSql: 'SELECT id FROM customers', normalizedSql: 'SELECT id FROM customers' },
    ],
    commands: [], tidies: [],
  }))
  const templates = new SqlTemplateStore(directory)
  const before = readFileSync(join(templates.path), 'utf8')
  await assert.rejects(templates.merge({
    targetId: 'target', sourceIds: ['source'], sql: 'SELECT id FROM orders WHERE x = 1', connectionId: CONN_A, dialect: 'mysql',
  }), /50 条上限/)
  assert.equal(readFileSync(join(templates.path), 'utf8'), before)
})

test('unmerge archives intermediate merge versions and restores every original', async t => {
  const templates = store(t)
  const left = await templates.publishFromSql({ sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-1' })
  const right = await templates.publishFromSql({ sql: 'SELECT id FROM customers', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-2' })
  const third = await templates.publishFromSql({ sql: 'SELECT id FROM payments', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-3' })
  const first = await templates.merge({ targetId: left.id, sourceIds: [right.id], sql: "SELECT id FROM orders WHERE a = 1", connectionId: CONN_A, dialect: 'mysql' })
  const second = await templates.merge({ targetId: first.id, sourceIds: [third.id], sql: "SELECT id FROM orders WHERE a = 1 AND b = 2", connectionId: CONN_A, dialect: 'mysql' })
  const restored = templates.unmerge(second.id, second.archiveGuard)
  assert.equal(visibleRows(templates).length, 3)
  assert.deepEqual(visibleRows(templates).map(row => row.title).sort(), ['查询 customers', '查询 orders', '查询 payments'].sort())
  assert.equal(templates.list().find(row => row.id === first.id).archived, true)
  assert.equal(templates.list().find(row => row.id === second.id).archived, true)
  assert.ok(restored.restored.includes(right.id) && restored.restored.includes(third.id))
  assert.equal(sha256(templates.list().find(row => row.id === left.id).originalSql), sha256('SELECT id FROM orders'))
})

test('archiving a merged result restores its sources unless orphan is explicit', async t => {
  const templates = store(t)
  const left = await templates.publishFromSql({ sql: 'SELECT id FROM orders', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-1' })
  const right = await templates.publishFromSql({ sql: 'SELECT id FROM customers', dialect: 'mysql', connectionId: CONN_A, title: 'SQL-2' })
  const result = await templates.merge({ targetId: left.id, sourceIds: [right.id], sql: "SELECT id FROM orders WHERE a = 1", connectionId: CONN_A, dialect: 'mysql' })
  const receipt = templates.archive(result.id, result.version, result.archiveGuard)
  // 合并结果归档时：来源恢复回列表，合并前的目标版本也重新成为可见 head，正文不会凭空消失。
  assert.ok(receipt.restored.includes(right.id))
  assert.ok(receipt.restored.includes(left.id))
  assert.equal(templates.list().find(row => row.id === right.id).archived, false)
  assert.equal(templates.list().find(row => row.id === right.id).mergedInto, undefined)
  assert.equal(visibleRows(templates).length, 2)

  const again = await templates.merge({ targetId: left.id, sourceIds: [right.id], sql: "SELECT id FROM orders WHERE a = 2", connectionId: CONN_A, dialect: 'mysql' })
  const orphaned = templates.archive(again.id, again.version, again.archiveGuard, { orphan: true })
  assert.deepEqual(orphaned.restored, [])
  assert.equal(templates.list().find(row => row.id === right.id).archived, true)
  assert.equal(visibleRows(templates).length, 0)
})

test('insert sql always gets the chinese generated title and saving twice keeps one row', async t => {
  const templates = store(t)
  const sql = 'INSERT INTO host_style_check (id) VALUES (1)'
  const preview = await templates.preview(sql, 'mysql', CONN_A)
  assert.match(preview.generatedBase, /^写入 host_style_check/)
  assert.ok(!preview.generatedTitle.includes('INSERT'))
  const first = await templates.publishFromSql({ sql, dialect: 'mysql', connectionId: CONN_A, title: preview.generatedTitle, titleSource: 'auto' })
  assert.match(first.title, /^写入 host_style_check/)
  assert.equal(templates.list().find(row => row.id === first.id).titleSource, 'auto')
  const second = await templates.publishFromSql({ sql, dialect: 'mysql', connectionId: CONN_A, title: preview.generatedTitle, titleSource: 'auto' })
  assert.equal(second.merged, true)
  assert.equal(visibleRows(templates).length, 1)
})

test('title migration dry-run reports every decision and apply is idempotent', async t => {
  const directory = temporaryDirectory(t, 'sql-template-titles-')
  const stamp = offset => new Date(Date.UTC(2026, 0, 1, 0, 0, offset)).toISOString()
  const features = tables => ({
    operation: 'select', tables, columns: [], conditionColumns: [], joins: [], aggregates: [], groupBy: [], orderBy: [], risk: 'readonly', parseOk: true,
  })
  const records = [
    { id: 'a', familyId: 'fa', title: 'SQL-1', features: features(['hotels']), updatedAt: stamp(1) },
    { id: 'b', familyId: 'fb', title: 'SQL-2', features: features(['hotels']), updatedAt: stamp(2) },
    { id: 'c', familyId: 'fc', title: '数据库', features: features(['hotels']), updatedAt: stamp(3) },
    { id: 'd', familyId: 'fd', title: 'SQL-9', features: features(['flights']), archived: true, updatedAt: stamp(4) },
  ].map(row => ({
    id: row.id, familyId: row.familyId, lineageId: row.id, version: 1, variant: 'default', dialect: 'mysql', connectionId: CONN_A,
    title: row.title, summary: '', tags: [], originalSql: row.features.tables[0] === 'hotels' ? 'SELECT id FROM hotels' : 'SELECT id FROM flights',
    normalizedSql: row.features.tables[0] === 'hotels' ? 'SELECT id FROM hotels' : 'SELECT id FROM flights',
    fingerprint: `fp-${row.id}`, features: row.features, unpublished: false, archived: !!row.archived, usageCount: 0, updatedAt: row.updatedAt,
  }))
  writeFileSync(join(directory, 'sql-templates.json'), JSON.stringify({ version: 1, templates: records }))
  const original = readFileSync(join(directory, 'sql-templates.json'), 'utf8')

  const templates = new SqlTemplateStore(directory)
  const plan = templates.planTitleMigration()
  const byId = new Map(plan.entries.map(entry => [entry.id, entry]))
  assert.equal(byId.get('a').decision, 'rename')
  assert.equal(byId.get('a').nextTitle, '查询 hotels')
  assert.equal(byId.get('a').titleSource, 'auto')
  assert.equal(byId.get('b').decision, 'rename')
  assert.equal(byId.get('b').nextTitle, '查询 hotels 2')
  assert.equal(byId.get('c').decision, 'keep')
  assert.equal(byId.get('c').nextTitle, '数据库')
  assert.equal(byId.get('d').decision, 'skip-archived')
  // dry-run 不落盘。
  assert.equal(readFileSync(join(directory, 'sql-templates.json'), 'utf8'), original)

  const applied = templates.applyTitleMigration()
  assert.equal(applied.applied, true)
  assert.equal(applied.changed, 3)
  assert.ok(applied.backup)
  assert.equal(readFileSync(applied.backup, 'utf8'), original)
  const migrated = JSON.parse(readFileSync(join(directory, 'knowledge.json'), 'utf8')).templates
  assert.equal(migrated.find(row => row.id === 'a').title, '查询 hotels')
  assert.equal(migrated.find(row => row.id === 'a').titleSource, 'auto')
  assert.equal(migrated.find(row => row.id === 'b').title, '查询 hotels 2')
  assert.equal(migrated.find(row => row.id === 'c').title, '数据库')
  assert.equal(migrated.find(row => row.id === 'c').titleSource, 'user')
  // 再跑一次没有变化，不会重复加序号。
  assert.equal(templates.planTitleMigration().changes.length, 0)
  assert.equal(templates.applyTitleMigration().applied, false)
})
}
