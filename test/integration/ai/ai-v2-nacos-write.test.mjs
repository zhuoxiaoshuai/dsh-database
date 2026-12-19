/**
 * Nacos 配置写的动作映射。
 *
 * 服务端只接受 nacos-preview / nacos-write；delete 通过 kind=delete 表达。
 * 这里同时核对 v1 与 v2 共用同一份映射，避免动作名再次分叉。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'
import { nacosWritePlan } from '../../../src/host/data-sources/nacos/ai-tools.ts'
import { registerNacosAiTools } from '../../../src/host/data-sources/nacos/ai-tools.ts'

function surfaceOf({ v1 = false } = {}) {
  const control = createControlledService({
    connections: [connectionOf({ id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n' })],
  })
  const extras = v1 ? [registerNacosAiTools, registerV2CandidateTools] : [registerV2CandidateTools]
  return { control, surface: createSurface({ service: control.service, extras, v1: false }) }
}

const writes = control => control.dispatch.filter(record => record.method === 'sourceNative')

const base = { namespaceId: 'public', group: 'DEFAULT_GROUP', dataId: 'order.yaml', previewToken: 'token-1', expectedMd5: 'md5-1' }

test('should map preview to nacos-preview', () => {
  assert.deepEqual(nacosWritePlan({ ...base, action: 'preview', kind: 'update', edits: [{ oldText: 'a', newText: 'b' }] }).operation, 'nacos-preview')
})

test('should map publish to nacos-write', () => {
  const plan = nacosWritePlan({ ...base, action: 'publish', kind: 'update' })
  assert.equal(plan.operation, 'nacos-write')
  assert.equal(plan.input.kind, 'update')
})

test('should map delete to nacos-write with kind=delete', () => {
  const plan = nacosWritePlan({ ...base, action: 'delete' })
  assert.equal(plan.operation, 'nacos-write')
  assert.equal(plan.input.kind, 'delete')
})

test('should dispatch nacos-write when v2 publishes a previewed config', async () => {
  const { control, surface } = surfaceOf()

  const receipt = await surface.invoke('nacos_config_write', { ...base, action: 'publish', kind: 'update', connectionId: 'nacos-a' })

  assert.notEqual(receipt.ok, false)
  assert.equal(writes(control)[0].action, 'nacos-write')
  assert.equal(writes(control)[0].input.kind, 'update')
})

test('should dispatch nacos-write with kind=delete when v2 deletes a previewed config', async () => {
  const { control, surface } = surfaceOf()

  await surface.invoke('nacos_config_write', { ...base, action: 'delete', connectionId: 'nacos-a' })

  assert.equal(writes(control)[0].action, 'nacos-write')
  assert.equal(writes(control)[0].input.kind, 'delete')
})

test('should reject a publish without a preview token before dispatch', async () => {
  const { control, surface } = surfaceOf()

  const receipt = await surface.invoke('nacos_config_write', { ...base, action: 'publish', kind: 'update', previewToken: undefined, connectionId: 'nacos-a' })

  assert.equal(receipt.ok, false)
  assert.deepEqual(control.dispatch, [])
})

test('should keep v1 and v2 on the same action mapping', async () => {
  const v1 = surfaceOf({ v1: true })

  await v1.surface.invoke('nacos_config_write', { ...base, action: 'publish', kind: 'update', connectionId: 'nacos-a' })

  assert.equal(writes(v1.control)[0].action, 'nacos-write')
})
