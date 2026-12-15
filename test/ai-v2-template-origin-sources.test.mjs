/**
 * F5-06 · Redis / Kafka 经验来源。
 *
 * 命令经验存在 `getKnowledge(sourceId, id, connectionId)` 里，SQL 模板存在 `get` 里。
 * v2 不能再拿 SQL 存储判断来源，否则连接专属命令经验会被误标成 global。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'

function knowledgeOf(overrides = {}) {
  return {
    id: 'k-1', title: '命令经验', summary: '', tags: [], sourceId: 'redis', text: 'GET order:1',
    version: 1, familyId: 'fam-k', connectionId: 'redis-a', analysis: {}, ...overrides,
  }
}

function templatesOf(item, calls) {
  return {
    list: () => [],
    libraryCount: () => 0,
    getTidy: () => undefined,
    get: (id, published) => { calls.push(['get', id, published]); return undefined },
    search: () => [],
    searchKnowledge: () => [],
    getKnowledge: (sourceId, id, connectionId) => {
      calls.push(['getKnowledge', sourceId, id, connectionId])
      return item.sourceId === sourceId && item.id === id && item.connectionId === connectionId ? item : undefined
    },
    clusterKnowledge: () => [],
    clusterPublished: () => [],
    publishFromSql: () => undefined,
    proposeTidy: () => undefined,
    publishKnowledge: () => undefined,
  }
}

function surfaceOf(item) {
  const calls = []
  const control = createControlledService({
    connections: [
      connectionOf({ id: 'redis-a', name: '缓存 A', dialect: 'redis', generation: 'gen-r' }),
      connectionOf({ id: 'redis-b', name: '缓存 B', dialect: 'redis', generation: 'gen-r2' }),
      connectionOf({ id: 'kafka-a', name: '消息 A', dialect: 'kafka', generation: 'gen-k' }),
    ],
    templates: templatesOf(item, calls),
  })
  return { control, calls, surface: createSurface({ service: control.service, extras: [registerV2CandidateTools] }) }
}

test('should mark a Redis knowledge entry with its real connection origin', async () => {
  const { calls, surface } = surfaceOf(knowledgeOf())

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'k-1', target: 'redis-a' })

  assert.equal(receipt.ok !== false, true, JSON.stringify(receipt))
  assert.equal(receipt.origin, 'connection', '连接专属命令经验不能标成 global')
  assert.equal(receipt.originConnectionId, 'redis-a')
  assert.equal(receipt.sourceId, 'redis')
  assert.equal(calls.some(call => call[0] === 'get'), false, '不能再用 SQL 模板存储判断来源')
})

test('should mark a Kafka knowledge entry with its real connection origin', async () => {
  const { surface } = surfaceOf(knowledgeOf({ id: 'k-2', sourceId: 'kafka', connectionId: 'kafka-a', text: 'PEEK orders' }))

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'k-2', target: 'kafka-a' })

  assert.equal(receipt.ok !== false, true, JSON.stringify(receipt))
  assert.equal(receipt.origin, 'connection')
  assert.equal(receipt.originConnectionId, 'kafka-a')
  assert.equal(receipt.sourceId, 'kafka')
})

test('should not report a Redis entry read with another connection as global', async () => {
  const { surface } = surfaceOf(knowledgeOf())

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'k-1', target: 'redis-b' })

  assert.equal(receipt.ok, false)
  assert.notEqual(receipt.origin, 'global')
})

test('should keep SQL templates on the SQL template store', async () => {
  const calls = []
  const sqlTemplate = {
    id: 'tpl-a', title: 'SQL 模板', summary: '', tags: [], dialect: 'mysql',
    originalSql: 'SELECT 1', features: { operation: 'SELECT', tables: [], risk: 'low' }, version: 1, familyId: 'fam-s', connectionId: 'sql-a',
  }
  const templates = {
    ...templatesOf(knowledgeOf(), calls),
    get: (id, published) => { calls.push(['get', id, published]); return id === 'tpl-a' ? sqlTemplate : undefined },
    getKnowledge: (sourceId, id, connectionId) => { calls.push(['getKnowledge', sourceId, id, connectionId]); return undefined },
  }
  const control = createControlledService({
    connections: [connectionOf({ id: 'redis-a', name: '缓存 A', dialect: 'redis', generation: 'gen-r' })],
    templates,
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'tpl-a' })

  assert.equal(receipt.origin, 'connection')
  assert.equal(receipt.originConnectionId, 'sql-a')
  assert.equal(calls.some(call => call[0] === 'get'), true)
  assert.equal(calls.some(call => call[0] === 'getKnowledge'), false, 'SQL 模板不得去命令经验库找')
})
