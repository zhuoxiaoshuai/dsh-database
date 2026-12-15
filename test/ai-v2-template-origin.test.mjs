/**
 * F4-07 · 经验库归属。
 *
 * 模板可能属于某条连接，也可能是全局条目；不能因为调用方指定了 A 就把 B 的模板标成 A。
 * 环境筛选必须真的生效，做不到时明确拒绝，不静默忽略。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'

const templateB = {
  id: 'tpl-b', title: 'B 的模板', summary: '', tags: [], dialect: 'mysql',
  originalSql: 'SELECT 1', features: { operation: 'SELECT', tables: [], risk: 'low' }, version: 1, familyId: 'fam-b', connectionId: 'sql-b',
}

function templatesOf(item) {
  const calls = []
  const base = {
    list: () => [], libraryCount: () => 0, getTidy: () => undefined,
    get: (id, published) => { calls.push(['get', id, published]); return item },
    search: (query, dialect, connectionId) => { calls.push(['search', query, dialect, connectionId]); return [] },
    searchKnowledge: () => [], getKnowledge: () => undefined,
    clusterKnowledge: () => [], clusterPublished: () => [],
    publishFromSql: () => undefined, proposeTidy: () => undefined, publishKnowledge: () => undefined,
  }
  return { templates: base, calls }
}

function surfaceOf(item) {
  const { templates, calls } = templatesOf(item)
  const control = createControlledService({
    connections: [
      connectionOf({ id: 'sql-a', name: 'A 库', generation: 'gen-a' }),
      connectionOf({ id: 'sql-b', name: 'B 库', generation: 'gen-b' }),
    ],
    templates,
  })
  return { control, calls, surface: createSurface({ service: control.service, extras: [registerV2CandidateTools] }) }
}

test('should reject a template that belongs to another connection', async () => {
  const { control, surface } = surfaceOf(templateB)

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'tpl-b', target: 'sql-a' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'TEMPLATE_ORIGIN_MISMATCH')
  assert.equal(receipt.originConnectionId, 'sql-b')
  assert.deepEqual(control.dispatch, [], '归属不符时零登录零派发')
})

test('should accept a template when the target owns it', async () => {
  const { surface } = surfaceOf(templateB)

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'tpl-b', target: 'sql-b' })

  assert.equal(receipt.ok, undefined)
  assert.equal(receipt.origin, 'connection')
  assert.equal(receipt.target.connectionId, 'sql-b')
})

test('should mark the real origin instead of inventing a target', async () => {
  const { surface } = surfaceOf(templateB)

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'tpl-b' })

  assert.equal(receipt.origin, 'connection')
  assert.equal(receipt.originConnectionId, 'sql-b')
  assert.equal('target' in receipt, false, '没有解析目标时不得标注 target')
})

test('should mark a template without an owner as global', async () => {
  const { surface } = surfaceOf({ ...templateB, connectionId: undefined })

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'tpl-b' })

  assert.equal(receipt.origin, 'global')
})

test('should reject environment-only search when it cannot be applied', async () => {
  const { control, calls, surface } = surfaceOf(templateB)

  const receipt = await surface.invoke('db_templates', { action: 'search', environment: 'sit' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'UNSUPPORTED_SCOPE')
  assert.deepEqual(calls, [], '拒绝时不得查库')
  assert.deepEqual(control.dispatch, [])
})

test('should pass the resolved connection to search when environment is used with a target', async () => {
  const { calls, surface } = surfaceOf(templateB)

  const receipt = await surface.invoke('db_templates', { action: 'search', query: '订单', environment: 'sit', target: 'sql-a' })

  assert.equal(receipt.ok, undefined)
  assert.deepEqual(calls.find(entry => entry[0] === 'search'), ['search', '订单', 'mysql', 'sql-a'])
})
