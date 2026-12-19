/**
 * 连接元数据：schema 解析优先级与缓存。
 *
 * 目标是证明「插件能自己补的信息不再让模型补」：
 * - 显式 schema / 连接默认 / 唯一 schema 三种情况都不应触发 SCHEMA_REQUIRED；
 * - 多 schema 时不允许猜第一个；
 * - 目录缓存按 generation 失效，refresh 能绕过。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, connectionOf } from '../../support/ai-harness.mjs'
import { createConnectionMetadata } from '../../../src/host/ai-connection-metadata.ts'

const CTX = { session: 'conversation-a', callId: 'call-1', rootCallId: 'root-1' }

function setup(options = {}) {
  const control = createControlledService({
    connections: options.connections ?? [connectionOf({ database: '', settings: { username: 'reader' } })],
    catalog: options.catalog,
  })
  const metadata = createConnectionMetadata(control.service, options.ttlMs)
  const view = control.service.list()[0]
  const ref = control.service.refs()[0]
  return { control, metadata, view, ref }
}

const catalogs = (map) => (input, ctx) => ({ items: (map[ctx.connectionId] ?? []).map(name => ({ name })), more: false })

test('显式 schema 直接生效，不读目录', async () => {
  const { control, metadata, view, ref } = setup({ catalog: catalogs({}) })
  const resolved = await metadata.resolve(view, ref, CTX, 'app')
  assert.equal(resolved.schema, 'app')
  assert.equal(resolved.source, 'explicit')
  assert.equal(control.dispatch.filter(item => item.method === 'executeCatalogTool').length, 0)
})

test('连接未显式给 schema 时用连接设置/方言默认', async () => {
  const mysql = setup({ connections: [connectionOf({ database: 'app', settings: { database: 'app' } })] })
  const resolved = await mysql.metadata.resolve(mysql.view, mysql.ref, CTX)
  assert.equal(resolved.schema, 'app')
  assert.equal(resolved.source, 'connection')
  assert.equal(mysql.control.dispatch.filter(item => item.method === 'executeCatalogTool').length, 0)
})

test('无默认库但只有一个可见 schema：自动选中', async () => {
  const { metadata, view, ref } = setup({ catalog: catalogs({ 'conn-1': ['text'] }) })
  const resolved = await metadata.resolve(view, ref, CTX)
  assert.equal(resolved.schema, 'text')
  assert.equal(resolved.source, 'single')
  assert.deepEqual(resolved.schemas, ['text'])
})

test('多个可见 schema：不猜第一个，交给调用方遍历', async () => {
  const { metadata, view, ref } = setup({ catalog: catalogs({ 'conn-1': ['text', 'app', 'audit'] }) })
  const resolved = await metadata.resolve(view, ref, CTX)
  assert.equal(resolved.schema, '')
  assert.equal(resolved.source, 'none')
  assert.deepEqual(resolved.schemas, ['text', 'app', 'audit'])
})

test('系统 schema 不参与批量搜索（MySQL 无权读 performance_schema）', async () => {
  const { metadata, view, ref } = setup({ catalog: catalogs({ 'conn-1': ['information_schema', 'mysql', 'performance_schema', 'sys', 'text', 'app'] }) })
  const resolved = await metadata.resolve(view, ref, CTX)
  assert.equal(resolved.schema, '')
  assert.deepEqual(resolved.schemas, ['text', 'app'])
})

test('目录结果按 connectionId + generation 缓存，refresh 绕过', async () => {
  const { control, metadata, view, ref } = setup({ catalog: catalogs({ 'conn-1': ['text'] }) })
  const catalogCalls = () => control.dispatch.filter(item => item.method === 'executeCatalogTool').length

  await metadata.resolve(view, ref, CTX)
  await metadata.resolve(view, ref, CTX)
  assert.equal(catalogCalls(), 1, '第二次应命中缓存')

  await metadata.resolve(view, ref, CTX, undefined, { refresh: true })
  assert.equal(catalogCalls(), 2, 'refresh 应重新读目录')
})

test('代次变化后缓存失效', async () => {
  const { control, metadata, view } = setup({ catalog: catalogs({ 'conn-1': ['text'] }) })
  await metadata.resolve(view, control.service.refs()[0], CTX)
  const next = control.service.refs()[0]
  const newer = { ...next, generation: 'gen-2' }
  await metadata.resolve(view, newer, CTX)
  assert.equal(control.dispatch.filter(item => item.method === 'executeCatalogTool').length, 2)
})

test('目录读取失败：返回 error，不给 schema', async () => {
  const { metadata, view, ref } = setup({ catalog: () => { throw new Error('目录服务不可用') } })
  const resolved = await metadata.resolve(view, ref, CTX)
  assert.equal(resolved.schema, '')
  assert.equal(resolved.source, 'none')
  assert.match(String(resolved.error), /目录服务不可用/)
})

test('TTL 到期后重新读目录', async () => {
  const { control, metadata, view, ref } = setup({ catalog: catalogs({ 'conn-1': ['text'] }), ttlMs: 5 })
  await metadata.resolve(view, ref, CTX)
  await new Promise(resolve => setTimeout(resolve, 12))
  await metadata.resolve(view, ref, CTX)
  assert.equal(control.dispatch.filter(item => item.method === 'executeCatalogTool').length, 2)
})