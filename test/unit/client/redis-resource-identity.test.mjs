import test from 'node:test'
import assert from 'node:assert/strict'
import { redisResourceIdentity } from '../../../src/client/redis/resource-identity.ts'

test('redis resource identity treats missing and empty generation as equal', () => {
  assert.equal(redisResourceIdentity({ id: 'c1' }, '0'), redisResourceIdentity({ id: 'c1', generation: '' }, '0'))
})

test('redis resource identity changes when connection, generation or database changes', () => {
  const base = redisResourceIdentity({ id: 'c1', generation: 'g1' }, '0')
  assert.notEqual(base, redisResourceIdentity({ id: 'c2', generation: 'g1' }, '0'))
  assert.notEqual(base, redisResourceIdentity({ id: 'c1', generation: 'g2' }, '0'))
  assert.notEqual(base, redisResourceIdentity({ id: 'c1', generation: 'g1' }, '1'))
})

test('redis resource identity keeps tuple boundaries distinct', () => {
  assert.notEqual(
    redisResourceIdentity({ id: 'a', generation: 'b' }, 'c'),
    redisResourceIdentity({ id: 'a', generation: 'c' }, 'b'),
  )
})
