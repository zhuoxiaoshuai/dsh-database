import test from 'node:test'
import assert from 'node:assert/strict'
import { kafkaAuthorizationDenial } from '../../../scripts/lib/acceptance-gates.mjs'

test('Kafka ACL negative only accepts explicit authorization categories', async () => {
  for (const code of ['AUTHORIZATION_FAILED', 'TOPIC_AUTHORIZATION_FAILED', 'GROUP_AUTHORIZATION_FAILED']) {
    assert.equal(await kafkaAuthorizationDenial({ error: { code } }, code.startsWith('GROUP') ? 'group' : 'topic'), true, code)
    assert.equal(await kafkaAuthorizationDenial(Promise.reject(Object.assign(new Error('denied'), { code })), code.startsWith('GROUP') ? 'group' : 'topic'), true, code)
  }
  assert.equal(await kafkaAuthorizationDenial({ error: { code: 'GROUP_AUTHORIZATION_FAILED' } }, 'topic'), false)
  assert.equal(await kafkaAuthorizationDenial({ error: { code: 'TOPIC_AUTHORIZATION_FAILED' } }, 'group'), false)
  for (const result of [
    { reason: 'error', messages: [] },
    { reason: 'error', error: { code: 'ECONNRESET' } },
    { reason: 'error', error: { name: 'RequestTimeoutError' } },
    { reason: 'error', error: { category: 'authentication' } },
    { messages: [], complete: true, reason: 'high' },
    { messages: [{ value: { text: 'ok' } }] },
  ]) assert.equal(await kafkaAuthorizationDenial(result, 'topic'), false)
  assert.equal(await kafkaAuthorizationDenial(Object.assign(new Error('bad password'), { code: 'SASL_AUTHENTICATION_FAILED' }), 'group'), false)
})
