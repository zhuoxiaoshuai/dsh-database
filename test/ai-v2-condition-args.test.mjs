/**
 * F4-05 · 条件参数组合与名称映射的登录前校验。
 *
 * 所有拒绝都必须发生在派发之前：登录 0 次、业务派发 0 次。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'

function surfaceOf(dialect, { live = false } = {}) {
  const control = createControlledService({
    connections: [connectionOf({ id: 'source-a', name: '来源', dialect, generation: 'gen-a', live })],
  })
  return { control, surface: createSurface({ service: control.service, extras: [registerV2CandidateTools] }) }
}

const business = control => control.dispatch.filter(record => record.method !== 'ensureAiConnection')

test('should reject a timestamp that only time_offsets accepts when detail is summary', async () => {
  const { control, surface } = surfaceOf('kafka')

  const receipt = await surface.invoke('db_describe', { kind: 'topic', name: 'order-events', detail: 'summary', timestamp: 1000 })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(receipt.rejected, ['timestamp'])
  assert.deepEqual(control.dispatch, [])
})

test('should reject a topic that only lag accepts when group detail is summary', async () => {
  const { control, surface } = surfaceOf('kafka')

  const receipt = await surface.invoke('db_describe', { kind: 'group', name: 'billing', detail: 'summary', topic: 'order-events' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(receipt.rejected, ['topic'])
  assert.deepEqual(control.dispatch, [])
})

test('should require timestamp before login when detail is time_offsets', async () => {
  const { control, surface } = surfaceOf('kafka')

  const receipt = await surface.invoke('db_describe', { kind: 'topic', name: 'order-events', detail: 'time_offsets' })

  assert.equal(receipt.code, 'MISSING_ARGUMENT')
  assert.deepEqual(receipt.missing, ['timestamp'])
  assert.deepEqual(control.dispatch, [])
})

test('should require topic before login when group detail is lag', async () => {
  const { control, surface } = surfaceOf('kafka')

  const receipt = await surface.invoke('db_describe', { kind: 'group', name: 'billing', detail: 'lag' })

  assert.equal(receipt.code, 'MISSING_ARGUMENT')
  assert.deepEqual(receipt.missing, ['topic'])
  assert.deepEqual(control.dispatch, [])
})

test('should reject an overlong config name before login when it maps to dataId', async () => {
  const { control, surface } = surfaceOf('nacos')

  const receipt = await surface.invoke('db_describe', { kind: 'config', name: 'a'.repeat(256), namespaceId: 'public', group: 'DEFAULT_GROUP' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.equal(receipt.maxLength, 255)
  assert.deepEqual(control.dispatch, [])
})

test('should reject an illegal service name before login when it maps to serviceName', async () => {
  const { control, surface } = surfaceOf('nacos')

  const receipt = await surface.invoke('db_describe', { kind: 'service', name: 'order service', namespaceId: 'public', group: 'DEFAULT_GROUP' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(receipt.rejected, ['name'])
  assert.deepEqual(control.dispatch, [])
})

test('should apply the same config name rule when listing by dataId', async () => {
  const { control, surface } = surfaceOf('nacos')

  const receipt = await surface.invoke('db_list', { kind: 'config', namespaceId: 'public', group: 'DEFAULT_GROUP', dataId: 'a'.repeat(256) })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(control.dispatch, [])
})

test('should keep accepting a legal config name before dispatch', async () => {
  const { control, surface } = surfaceOf('nacos', { live: true })

  const receipt = await surface.invoke('db_describe', { kind: 'config', name: 'order-service.yaml', namespaceId: 'public', group: 'DEFAULT_GROUP' })

  assert.notEqual(receipt.ok, false)
  assert.equal(business(control).length, 1)
})
