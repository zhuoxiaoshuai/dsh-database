import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SqlTemplateStore } from '../../../src/host/sql-template-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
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
