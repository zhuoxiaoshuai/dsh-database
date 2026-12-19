import test from 'node:test'
import assert from 'node:assert/strict'
import { getRedisDataSource } from '../../../support/runtime-providers.mjs'
import { REDIS_DANGER_SUMMARY_LIMIT, analyzeRedisCommand, redisDangerPrompt } from '../../../../src/shared/redis-danger.ts'
import { mergeCachedKeys, removeCachedKey } from '../../../../src/client/redis/key-cache.ts'

test('Redis structured renames and TTL updates use one atomic command', async () => {
  const driver = getRedisDataSource('redis').driver
  const calls = []
  const client = { async sendCommand(args) { calls.push(args); return 1 } }
  await driver.key(client, { key: 'k', operation: 'hset', field: 'new', value: 'v', previous: 'old', seconds: 60 })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'EVAL')
  assert.match(calls[0][1], /HSET/)
  assert.match(calls[0][1], /HDEL/)
  assert.match(calls[0][1], /HEXPIRE/)
})

test('danger analyzer recognizes dangerous Redis commands regardless of case or spacing', () => {
  assert.equal(analyzeRedisCommand('GET foo'), undefined)
  assert.equal(analyzeRedisCommand('PING'), undefined)
  assert.equal(analyzeRedisCommand('CONFIG GET maxmemory'), undefined)
  assert.equal(analyzeRedisCommand('flushdb').command, 'FLUSHDB')
  assert.equal(analyzeRedisCommand('  flushall ASYNC').command, 'FLUSHALL')
  assert.equal(analyzeRedisCommand('keys user:*').command, 'KEYS')
  assert.equal(analyzeRedisCommand('shutdown nosave').command, 'SHUTDOWN')
  assert.equal(analyzeRedisCommand('swapdb 0 1').command, 'SWAPDB')
  assert.equal(analyzeRedisCommand('migrate host 6379 key 0 1000').command, 'MIGRATE')
  assert.equal(analyzeRedisCommand('restore key 0 payload').command, 'RESTORE')
  assert.equal(analyzeRedisCommand('CONFIG SET maxmemory 1gb').command, 'CONFIG SET')
  assert.equal(analyzeRedisCommand('script flush').command, 'SCRIPT FLUSH')
  assert.equal(analyzeRedisCommand('function flush').command, 'FUNCTION FLUSH')
})

test('multi-line commands pick the highest-risk match and ignore blank lines', () => {
  const text = 'GET a\n\nCONFIG SET appendonly yes\nFLUSHDB'
  assert.equal(analyzeRedisCommand(text).command, 'FLUSHDB')
})

test('danger prompt describes the target, warning and truncated command summary', () => {
  const prompt = redisDangerPrompt('FLUSHDB', { connectionName: '本地 Redis', database: '2' })
  assert.equal(prompt.title, '确认执行 FLUSHDB')
  assert.equal(prompt.confirmLabel, '确认清空')
  assert.equal(prompt.danger, true)
  assert.match(prompt.body, /本地 Redis/)
  assert.match(prompt.body, /DB 2/)
  assert.match(prompt.body, /清空当前数据库/)

  const keys = redisDangerPrompt('KEYS *', { connectionName: 'redis-dev', database: '0' })
  assert.match(keys.body, /阻塞/)

  const long = 'KEYS ' + 'x'.repeat(300)
  const truncated = redisDangerPrompt(long, { connectionName: 'redis-dev', database: '0' })
  assert.match(truncated.body, new RegExp(`KEYS x{${REDIS_DANGER_SUMMARY_LIMIT - 5}}…$`))
  assert.equal(redisDangerPrompt('GET a', { connectionName: 'redis-dev', database: '0' }), undefined)
  assert.equal(redisDangerPrompt('', { connectionName: 'redis-dev', database: '0' }), undefined)
})

test('scanned Redis keys survive a partial scan and visual edits without inventing binary candidates', () => {
  const first = mergeCachedKeys([], ['sample:key', 'two words', 'bad\ufffdkey'])
  assert.deepEqual(first, ['sample:key', 'two words'])
  const partial = mergeCachedKeys(first, ['sample:key', 'other:key'])
  assert.deepEqual(partial, ['sample:key', 'two words', 'other:key'])
  assert.deepEqual(removeCachedKey(partial, 'sample:key'), ['two words', 'other:key'])
  assert.deepEqual(mergeCachedKeys([], partial), partial, 'new connection starts with an empty cache')
})

test('Redis key hint cache remains bounded while a scan continues', () => {
  const many = Array.from({ length: 5100 }, (_, index) => `key:${index}`)
  const result = mergeCachedKeys([], many)
  assert.equal(result.length, 5000)
  assert.deepEqual(mergeCachedKeys(result, ['new:key']), result)
})
