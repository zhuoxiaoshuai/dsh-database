import test from 'node:test'
import assert from 'node:assert/strict'
import { searchTemplates } from '../../../src/host/sql-template-similarity.ts'
import { SqlTemplateStore } from '../../../src/host/sql-template-store.ts'
import { listKafkaGroups, listKafkaTopics } from '../../../src/host/data-sources/kafka/driver.mjs'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
function template(overrides = {}) {
  return {
    id: 't1', familyId: 'f1', version: 1, title: '', summary: '', tags: [], normalizedSql: '', fingerprint: 'fp',
    features: { tables: [], columns: [], conditions: [], joins: [], parseOk: true }, archived: false, usageCount: 0,
    updatedAt: '2026-12-17T00:00:00.000Z', dialect: 'mysql', connectionId: 'c1',
    ...overrides,
  }
}

test('searchTemplates uses fuzzy multi-term matching and excludes unmatched templates with usage history', () => {
  const userOrders = template({
    id: 'user-orders', title: '查询用户订单', summary: '按用户筛选订单', tags: ['orders'],
    features: { tables: ['t_user_order_item'], columns: ['user_id', 'order_no'], conditions: [], joins: [], parseOk: true },
  })
  const unrelated = template({ id: 'unrelated', title: '探活语句', features: { tables: ['dual'], columns: [], conditions: [], joins: [], parseOk: true }, usageCount: 20 })
  const items = [userOrders, unrelated]

  assert.deepEqual(searchTemplates('usr ord', items).map(item => item.id), ['user-orders'])
  assert.deepEqual(searchTemplates('user order', items).map(item => item.id), ['user-orders'])
  assert.deepEqual(searchTemplates('订单 usr', items).map(item => item.id), ['user-orders'])
  assert.deepEqual(searchTemplates('支付', items).map(item => item.id), [])
  // 空查询保持原有列表行为（按使用次数排序，全部返回）。
  assert.deepEqual(searchTemplates('', items).map(item => item.id), ['unrelated', 'user-orders'])
})

test('searchTemplates keeps archived, connection and dialect filters', () => {
  const base = { title: '查订单', features: { tables: ['orders'], columns: [], conditions: [], joins: [], parseOk: true } }
  const items = [
    template({ ...base, id: 'ok' }),
    template({ ...base, id: 'archived', archived: true }),
    template({ ...base, id: 'other-connection', connectionId: 'c2' }),
    template({ ...base, id: 'other-dialect', dialect: 'postgresql' }),
  ]
  assert.deepEqual(searchTemplates('订单', items, 'mysql', 'c1').map(item => item.id), ['ok'])
})

test('searchKnowledge matches fuzzy multi-term queries across title, summary, text and tags', t => {
  const store = new SqlTemplateStore(temporaryDirectory(t, 'object-search-'))
  const order = store.publishKnowledge({ sourceId: 'redis', connectionId: 'a', text: 'GET user:order:1', title: '查看用户订单', tags: ['orders'] })
  const ping = store.publishKnowledge({ sourceId: 'redis', connectionId: 'a', text: 'PING', title: '探活' })

  assert.deepEqual(store.searchKnowledge('redis', 'a', 'usr ord').map(item => item.id), [order.id])
  assert.deepEqual(store.searchKnowledge('redis', 'a', '订单 GET').map(item => item.id), [order.id])
  assert.deepEqual(store.searchKnowledge('redis', 'a', 'ping').map(item => item.id), [ping.id])
  assert.deepEqual(store.searchKnowledge('redis', 'a', '不存在').map(item => item.id), [])
  assert.deepEqual(store.searchKnowledge('redis', 'a').map(item => item.id).sort(), [order.id, ping.id].sort())
  assert.deepEqual(store.searchKnowledge('kafka', 'a', 'usr').map(item => item.id), [])
})

test('Kafka topic and group listing apply fuzzy search with stable pagination metadata', async () => {
  const topics = ['orders.created', 'user.account.settings', 'payments', ...Array.from({ length: 105 }, (_, index) => `item-${String(index).padStart(3, '0')}`)]
  const groups = ['order-consumer', 'billing', 'user-sync']
  const runtime = { admin: {
    async listTopics() { return topics },
    async listGroups() { return { groups: groups.map(groupId => ({ groupId })) } },
  } }

  assert.deepEqual((await listKafkaTopics(runtime, { search: 'usr set' })).topics, ['user.account.settings'])
  assert.deepEqual((await listKafkaTopics(runtime, { search: 'ord' })).topics, ['orders.created'])
  assert.deepEqual((await listKafkaGroups(runtime, { search: 'usr' })).groups, ['user-sync'])
  assert.deepEqual((await listKafkaGroups(runtime, { search: 'ord cns' })).groups, ['order-consumer'])

  const first = await listKafkaTopics(runtime, { search: 'itm' })
  assert.equal(first.search, 'itm')
  assert.equal(first.topics.length, 100)
  assert.equal(first.nextCursor, '100')
  const second = await listKafkaTopics(runtime, { search: 'itm', cursor: first.nextCursor })
  assert.equal(second.search, 'itm')
  assert.equal(second.topics.length, 5)
  assert.equal(second.nextCursor, undefined)
})