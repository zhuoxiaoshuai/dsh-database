import test from 'node:test'
import assert from 'node:assert/strict'
import { formatTsv } from '../src/client/grid-copy/format.ts'
import { rowSubmittable } from '../src/client/redis/key-model.ts'
import { redisKeySlot } from '../src/client/redis/completion.ts'
import { SchemaCache } from '../src/client/schema/schema-cache.ts'

test('review fixes: TSV cells quote tabs, newlines and embedded quotes', () => {
  assert.equal(formatTsv(['a\tb', 'quote"'], [['x\ny', 'z\r\nw']], 'both'),
    '"a\tb"\t"quote"""\n"x\ny"\t"z\r\nw"')
  assert.equal(formatTsv(['empty', 'null'], [['', null]], 'both'), 'empty\tnull\n""\tNULL')
})

test('review fixes: Redis numeric draft fields reject blank values', () => {
  assert.equal(rowSubmittable('zset', { member: 'm', score: '' }), false)
  assert.equal(rowSubmittable('zset', { member: 'm', score: '  ' }), false)
  assert.equal(rowSubmittable('zset', { member: 'm', score: '0' }), true)
  assert.equal(rowSubmittable('geo', { member: 'm', lon: '', lat: '1' }), false)
  assert.equal(rowSubmittable('geo', { member: 'm', lon: '1', lat: ' ' }), false)
  assert.equal(rowSubmittable('geo', { member: 'm', lon: '0', lat: '0' }), true)
})

test('review fixes: cancelling a schema refresh restores the prior ready snapshot', async () => {
  const pending = []
  const cache = new SchemaCache(async (_connection, input) => {
    if (input.refresh) return await new Promise(resolve => pending.push(resolve))
    return { items: [{ name: 'kept' }], more: false }
  }, { emitCoalesceMs: 0 })
  const connection = { id: 'review-cancel', generation: 'g', dialect: 'mysql' }
  await cache.loadSchemas(connection)
  const refresh = cache.loadSchemas(connection, { refresh: true })
  const rejected = assert.rejects(refresh, { name: 'AbortError' })
  assert.equal(pending.length, 1)
  cache.cancelPending()
  await rejected
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cache.schemasStatus(connection).status, 'ready')
  assert.deepEqual(cache.schemasSnapshot(connection), [{ name: 'kept' }])
})

test('review fixes: Redis key completion decodes hexadecimal byte escapes', () => {
  const doubleQuoted = 'GET "\\x41\\x42'
  const singleQuoted = "GET '\\x43"
  assert.equal(redisKeySlot(doubleQuoted, doubleQuoted.length)?.prefix, 'AB')
  assert.equal(redisKeySlot(singleQuoted, singleQuoted.length)?.prefix, 'C')
})
