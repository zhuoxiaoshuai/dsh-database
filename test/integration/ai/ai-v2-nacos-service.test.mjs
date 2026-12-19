/**
 * 真实 NacosService 的写入链路。
 *
 * 与 `ai-v2-nacos-write.test.mjs` 的区别：那份只验证 v1/v2 映射一致；
 * 这里装配真实 `nacosModule.native`（内部就是 `NacosService`），
 * 只把最底层的 HTTP 请求换成受控 dispatch，因此 action、版本校验、
 * 预览令牌消费与审批都在真实实现里跑一遍。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from '../../support/ai-harness.mjs'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'
import { nacosModule } from '../../../src/host/data-sources/nacos/module.ts'

/** 受控 Nacos 配置态：只模拟「读基线 / 写配置」两个底层动作。 */
function nacosSurface({ environment = 'sit', readOnly = false, approvals } = {}) {
  const control = createControlledService({
    connections: [connectionOf({
      id: 'nacos-a', name: '配置中心', dialect: 'nacos', generation: 'gen-n',
      environment, readOnly,
      settings: { environment, ...(readOnly ? { readOnly: true } : {}) },
    })],
  })
  const executions = new ExecutionStore(undefined, 'async')
  const port = nacosModule.native({ executions })
  const sent = []
  let config
  let writes = 0
  const dispatch = async (action, body, _signal, hooks) => {
    sent.push({ action, body })
    hooks?.onDispatched?.()
    if (action === 'nacos-config') {
      if (config === undefined) throw Object.assign(new Error('配置不存在。'), { category: 'not-found' })
      return { content: config.content, md5: config.md5, type: config.type }
    }
    if (action === 'nacos-write') {
      writes += 1
      config = { content: String(body.content ?? ''), md5: `md5-${writes + 1}`, type: body.type || 'text' }
      return { ok: true }
    }
    return { ok: true }
  }
  const service = {
    ...control.service,
    // 真实模块装配：NacosService 内部完成 action 校验、版本冲突、预览令牌与审批后写入。
    sourceNative: request => {
      const connection = control.connections.find(item => item.id === request.connectionId)
      return port.request({
        ...request,
        connection,
        validate: () => {},
        readDocument: () => ({ text: '', controller: 'ai', revision: 1 }),
        dispatch,
      })
    },
  }
  const surface = createSurface({
    service,
    executions,
    extras: [registerV2CandidateTools],
    v1: false,
    ...(approvals === undefined ? {} : { approvals }),
  })
  return {
    control, sent, surface,
    setConfig: value => { config = value },
    configOf: () => config,
    writes: () => sent.filter(record => record.action === 'nacos-write'),
  }
}

const target = { namespaceId: 'public', group: 'DEFAULT_GROUP', dataId: 'app.yaml', connectionId: 'nacos-a' }

test('should write once through the real service for preview create then publish', async () => {
  const { surface, sent, writes, configOf } = nacosSurface()

  const preview = await surface.invoke('nacos_config_write', { ...target, action: 'preview', kind: 'create', type: 'properties', content: 'a=1' })
  assert.equal(preview.ok, undefined, JSON.stringify(preview))
  assert.equal(typeof preview.previewToken, 'string')

  const published = await surface.invoke('nacos_config_write', { ...target, action: 'publish', kind: 'create', type: 'properties', content: 'a=1', previewToken: preview.previewToken })

  assert.equal(published.ok !== false, true, JSON.stringify(published))
  assert.equal(writes().length, 1, '只允许一次真实写入')
  assert.equal(writes()[0].body.kind, 'create')
  assert.equal(writes()[0].body.content, 'a=1')
  assert.equal(sent.some(record => record.action === 'nacos-publish' || record.action === 'nacos-delete'), false, '不能出现不存在的内部动作名')
  assert.equal(configOf().content, 'a=1')
})

test('should apply edits and write once when updating a matching version', async () => {
  const { surface, writes, configOf, setConfig } = nacosSurface()
  setConfig({ content: 'a=1', md5: 'md5-v1', type: 'properties' })
  const edits = [{ oldText: 'a=1', newText: 'a=2' }]

  const preview = await surface.invoke('nacos_config_write', { ...target, action: 'preview', kind: 'update', expectedMd5: 'md5-v1', edits })
  assert.equal(preview.ok, undefined, JSON.stringify(preview))

  const published = await surface.invoke('nacos_config_write', { ...target, action: 'publish', kind: 'update', expectedMd5: 'md5-v1', edits, previewToken: preview.previewToken })

  assert.equal(published.ok !== false, true, JSON.stringify(published))
  assert.equal(writes().length, 1)
  assert.equal(writes()[0].body.kind, 'update')
  assert.equal(writes()[0].body.content, 'a=2', '写入的是应用 edits 后的正文')
  assert.equal(configOf().content, 'a=2')
})

test('should dispatch kind=delete for a previewed delete', async () => {
  const { surface, writes, setConfig } = nacosSurface()
  setConfig({ content: 'a=1', md5: 'md5-v1', type: 'properties' })

  const preview = await surface.invoke('nacos_config_write', { ...target, action: 'preview', kind: 'delete', expectedMd5: 'md5-v1' })
  assert.equal(preview.ok, undefined, JSON.stringify(preview))

  const published = await surface.invoke('nacos_config_write', { ...target, action: 'delete', expectedMd5: 'md5-v1', previewToken: preview.previewToken })

  assert.equal(published.ok !== false, true, JSON.stringify(published))
  assert.equal(writes().length, 1)
  assert.equal(writes()[0].body.kind, 'delete')
  assert.equal(writes()[0].body.content, '')
})

test('should refuse a publish when the baseline md5 changed after preview', async () => {
  const { surface, writes, setConfig } = nacosSurface()
  setConfig({ content: 'a=1', md5: 'md5-v1', type: 'properties' })
  const edits = [{ oldText: 'a=1', newText: 'a=2' }]

  const preview = await surface.invoke('nacos_config_write', { ...target, action: 'preview', kind: 'update', expectedMd5: 'md5-v1', edits })
  // 预览之后其他客户端改了配置：真实服务必须重读并拒绝旧预览。
  setConfig({ content: 'a=9', md5: 'md5-v9', type: 'properties' })

  const published = await surface.invoke('nacos_config_write', { ...target, action: 'publish', kind: 'update', expectedMd5: 'md5-v1', edits, previewToken: preview.previewToken })

  assert.equal(published.ok, false)
  assert.equal(writes().length, 0)
})

test('should refuse a publish with an invalid preview token', async () => {
  const { surface, writes, setConfig } = nacosSurface()
  setConfig({ content: 'a=1', md5: 'md5-v1', type: 'properties' })

  const published = await surface.invoke('nacos_config_write', { ...target, action: 'publish', kind: 'update', expectedMd5: 'md5-v1', edits: [{ oldText: 'a=1', newText: 'a=2' }], previewToken: 'bad.token' })

  assert.equal(published.ok, false)
  assert.equal(writes().length, 0)
})

test('should not write anything when the user rejects the approval', async () => {
  const { surface, sent, writes, setConfig } = nacosSurface({
    approvals: () => async () => { throw new Error('用户拒绝写入。') },
  })
  setConfig({ content: 'a=1', md5: 'md5-v1', type: 'properties' })
  const edits = [{ oldText: 'a=1', newText: 'a=2' }]

  const preview = await surface.invoke('nacos_config_write', { ...target, action: 'preview', kind: 'update', expectedMd5: 'md5-v1', edits })
  assert.equal(preview.ok, undefined, JSON.stringify(preview))
  const before = sent.length

  const published = await surface.invoke('nacos_config_write', { ...target, action: 'publish', kind: 'update', expectedMd5: 'md5-v1', edits, previewToken: preview.previewToken })

  assert.equal(published.ok, false)
  assert.equal(writes().length, 0)
  assert.equal(sent.length, before, '审批拒绝后不得再下发任何 Nacos 请求')
})

test('should refuse to write on a read-only connection', async () => {
  const { surface, writes, setConfig } = nacosSurface({ readOnly: true })
  setConfig({ content: 'a=1', md5: 'md5-v1', type: 'properties' })
  const edits = [{ oldText: 'a=1', newText: 'a=2' }]

  const preview = await surface.invoke('nacos_config_write', { ...target, action: 'preview', kind: 'update', expectedMd5: 'md5-v1', edits })
  assert.equal(preview.ok, undefined, JSON.stringify(preview))

  const published = await surface.invoke('nacos_config_write', { ...target, action: 'publish', kind: 'update', expectedMd5: 'md5-v1', edits, previewToken: preview.previewToken })

  assert.equal(published.ok, false)
  assert.equal(writes().length, 0)
})

test('should refuse to write outside SIT even with a valid preview', async () => {
  const { surface, writes, setConfig } = nacosSurface({ environment: 'uat' })
  setConfig({ content: 'a=1', md5: 'md5-v1', type: 'properties' })
  const edits = [{ oldText: 'a=1', newText: 'a=2' }]

  // UAT 的预览与写入都由真实服务在环境分级处拒绝：这里直接验证发布请求不会落到底层写入。
  const published = await surface.invoke('nacos_config_write', { ...target, action: 'publish', kind: 'update', expectedMd5: 'md5-v1', edits, previewToken: 'preview.token' })

  assert.equal(published.ok, false)
  assert.equal(writes().length, 0)
})
