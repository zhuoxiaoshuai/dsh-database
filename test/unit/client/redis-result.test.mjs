import test from 'node:test'
import assert from 'node:assert/strict'
import { parseRedisCommandResult, parseRedisStructured } from '../../../src/client/redis/result-model.ts'

test('INFO result is parsed into sections and field-value entries', () => {
  const value = { type: 'string', value: '# Server\r\nredis_version:7.4.0\r\n# Memory\r\nused_memory:1024\r\n' }
  assert.deepEqual(parseRedisStructured('INFO ALL', value), {
    kind: 'info',
    sections: [
      { title: 'Server', entries: [{ key: 'redis_version', value: '7.4.0' }] },
      { title: 'Memory', entries: [{ key: 'used_memory', value: '1024' }] },
    ],
  })
  assert.equal(parseRedisStructured('info', value).kind, 'info')
  assert.equal(parseRedisStructured('INFO ALL', { type: 'string', value: 'no sections here' }), undefined)
})

test('SLOWLOG GET result is parsed into rows for both old and new entry shapes', () => {
  const args = { type: 'array', value: [{ type: 'string', value: 'GET' }, { type: 'string', value: 'key' }] }
  const value = { type: 'array', value: [
    { type: 'array', value: [{ type: 'integer', value: '1' }, { type: 'integer', value: '1700000000' }, { type: 'integer', value: '42' }, args] },
    { type: 'array', value: [{ type: 'integer', value: '2' }, { type: 'integer', value: '1700000001' }, { type: 'integer', value: '7' }, { type: 'array', value: [{ type: 'string', value: 'PING' }] }, { type: 'string', value: '127.0.0.1:1' }] },
  ] }
  const structured = parseRedisStructured('SLOWLOG GET 10', value)
  assert.equal(structured.kind, 'table')
  assert.deepEqual(structured.columns.map(column => column.key), ['id', 'time', 'duration', 'command', 'client'])
  assert.equal(structured.rows[0].command, 'GET key')
  assert.equal(structured.rows[0].duration, '42 μs')
  assert.equal(structured.rows[1].client, '127.0.0.1:1')
  assert.equal(parseRedisStructured('SLOWLOG RESET', value), undefined)
})

test('CLIENT LIST result is parsed as key-value table and falls back on malformed lines', () => {
  const value = { type: 'string', value: 'id=1 addr=127.0.0.1:6379 name= age=12 cmd=client|list\nid=2 addr=127.0.0.1:6380 age=3\n' }
  const structured = parseRedisStructured('CLIENT LIST', value)
  assert.equal(structured.kind, 'table')
  assert.deepEqual(structured.rows.map(row => row.id), ['1', '2'])
  assert.equal(structured.rows[0].cmd, 'client|list')
  assert.equal(structured.rows[1].name, undefined)
  assert.equal(parseRedisStructured('CLIENT LIST', { type: 'string', value: 'not a client line' }), undefined)
})

test('CLUSTER NODES and CLUSTER SLOTS produce tables with malformed fallback', () => {
  const nodes = { type: 'string', value: 'abc 127.0.0.1:7000@17000 myself,master - 0 0 1 connected 0-5460\n' }
  const nodeTable = parseRedisStructured('CLUSTER NODES', nodes)
  assert.equal(nodeTable.kind, 'table')
  assert.equal(nodeTable.rows[0].address, '127.0.0.1:7000@17000')
  assert.equal(nodeTable.rows[0].slots, '0-5460')
  assert.equal(parseRedisStructured('CLUSTER NODES', { type: 'string', value: 'short line' }), undefined)

  const slots = { type: 'array', value: [{
    type: 'array',
    value: [
      { type: 'integer', value: '0' },
      { type: 'integer', value: '5460' },
      { type: 'array', value: [{ type: 'string', value: '127.0.0.1' }, { type: 'integer', value: '7000' }, { type: 'string', value: 'abc' }] },
      { type: 'array', value: [{ type: 'string', value: '127.0.0.1' }, { type: 'integer', value: '7001' }, { type: 'string', value: 'def' }] },
    ],
  }] }
  const slotTable = parseRedisStructured('CLUSTER SLOTS', slots)
  assert.equal(slotTable.kind, 'table')
  assert.equal(slotTable.rows[0].master, '127.0.0.1:7000')
  assert.equal(slotTable.rows[0].replicas, '127.0.0.1:7001')
})

test('structured parsing is disabled for truncated, failed, unknown or cancelled results', () => {
  const info = { type: 'string', value: '# Server\r\nredis_version:7.4.0\r\n' }
  assert.ok(parseRedisCommandResult({ result: info }, 'INFO'))
  assert.equal(parseRedisCommandResult({ result: info, truncated: true }, 'INFO'), undefined)
  assert.equal(parseRedisCommandResult({ result: info, executionStatus: 'failed' }, 'INFO'), undefined)
  assert.equal(parseRedisCommandResult({ result: info, executionStatus: 'unknown' }, 'INFO'), undefined)
  assert.equal(parseRedisCommandResult({ result: info, executionStatus: 'cancelled' }, 'INFO'), undefined)
  assert.equal(parseRedisCommandResult({ result: info }, undefined), undefined)
})