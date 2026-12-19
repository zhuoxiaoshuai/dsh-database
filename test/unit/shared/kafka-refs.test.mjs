import test from 'node:test'
import assert from 'node:assert/strict'
import { groupTopicRef } from '../../../src/shared/kafka-refs.ts'

test('group-topic ref encodes both components into one unambiguous key', () => {
  assert.equal(groupTopicRef('g:1', 't/2'), 'gtopic:g%3A1:t%2F2')
  assert.equal(groupTopicRef('消费组', '订单'), `gtopic:${encodeURIComponent('消费组')}:${encodeURIComponent('订单')}`)
})

test('group-topic ref round-trips components split on the first separator', () => {
  const ref = groupTopicRef('group:a/b', 'topic:x:y')
  assert.ok(ref.startsWith('gtopic:'))
  const body = ref.slice('gtopic:'.length)
  const split = body.indexOf(':')
  assert.ok(split > 0)
  assert.equal(decodeURIComponent(body.slice(0, split)), 'group:a/b')
  assert.equal(decodeURIComponent(body.slice(split + 1)), 'topic:x:y')
})
