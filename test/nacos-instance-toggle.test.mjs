import test from 'node:test'
import assert from 'node:assert/strict'
import { NamingService } from '../src/host/data-sources/nacos/naming-service.mjs'

function fakeClient(reply = 'ok') {
  const calls = []
  return {
    calls,
    request(path, options) { calls.push({ path, options }); return Promise.resolve(typeof reply === 'function' ? reply(path, options) : reply) },
  }
}

const offline = { namespaceId: 'dev', group: 'DEFAULT_GROUP', serviceName: 'order-service', ip: '10.0.0.8', port: 8080, clusterName: 'DEFAULT', ephemeral: true, enabled: false }

test('offline toggles enabled through the v1 instance endpoint', async () => {
  const client = fakeClient()
  const result = await new NamingService(client).write(offline)
  assert.equal(client.calls.length, 1)
  const [call] = client.calls
  assert.equal(call.path, '/v1/ns/instance')
  assert.equal(call.options.method, 'PUT')
  assert.equal(call.options.text, true)
  assert.equal(call.options.query.serviceName, 'DEFAULT_GROUP@@order-service')
  assert.equal(call.options.query.groupName, 'DEFAULT_GROUP')
  assert.equal(call.options.query.namespaceId, 'dev')
  assert.equal(call.options.query.enabled, false)
  assert.equal(call.options.query.ephemeral, true)
  assert.equal(call.options.query.port, 8080)
  assert.deepEqual(result, { serviceName: 'order-service', group: 'DEFAULT_GROUP', clusterName: 'DEFAULT', ip: '10.0.0.8', port: 8080, enabled: false })
})

test('online restores the same instance without dropping ephemeral', async () => {
  const client = fakeClient('ok')
  await new NamingService(client).write({ ...offline, enabled: true, ephemeral: false })
  assert.equal(client.calls[0].options.query.enabled, true)
  assert.equal(client.calls[0].options.query.ephemeral, false)
})

test('a non-ok receipt is a conflict, not a success', async () => {
  await assert.rejects(() => new NamingService(fakeClient('')).write(offline), /刷新实例列表核对/)
  await assert.rejects(() => new NamingService(fakeClient('false')).write(offline), { code: 'conflict' })
})

test('missing or invalid targets never reach Nacos', async () => {
  const client = fakeClient()
  const service = new NamingService(client)
  await assert.rejects(() => service.write({ ...offline, serviceName: '' }), { code: 'invalid' })
  await assert.rejects(() => service.write({ ...offline, ip: '' }), { code: 'invalid' })
  await assert.rejects(() => service.write({ ...offline, port: 70000 }), { code: 'invalid' })
  await assert.rejects(() => service.write({ ...offline, port: '8080' }), { code: 'invalid' })
  await assert.rejects(() => service.write({ ...offline, enabled: 'false' }), { code: 'invalid' })
  assert.equal(client.calls.length, 0)
})
