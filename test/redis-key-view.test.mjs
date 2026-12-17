import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { defaultSortKey, displayCell, filterRows, formatByteSize, formatIdleSeconds, hashFieldTtlChange, nextPage, presentEncoding, redisKeyMeta, redisKeyMetaItems, rejectStringSave, rowSubmittable, stringFromDetail, tableColumns, viewKind } from '../src/client/redis/key-model.ts'
import { REDIS_KEY_TYPE_FILTER_OTHER, redisKeyTypeMatches } from '../src/client/redis/type-model.ts'

test('key viewers pick one content area and column set', () => {
  assert.equal(viewKind('string', 'text'), 'string')
  assert.equal(viewKind('string', 'bit'), 'bitmap')
  assert.equal(viewKind('json', 'text'), 'string')
  assert.equal(viewKind('zset', 'text'), 'table')
  assert.equal(viewKind('stream', 'text'), 'stream')
  assert.equal(viewKind('hyperloglog', 'text'), 'card')
  assert.equal(viewKind('bloom', 'text'), 'card')
  assert.deepEqual(tableColumns('hash').map(column => column.label), ['Key', 'Value', 'TTL'])
  assert.deepEqual(tableColumns('list').map(column => column.key), ['value'])
  assert.deepEqual(tableColumns('set').map(column => column.key), ['member'])
  assert.deepEqual(tableColumns('zset').map(column => column.key), ['score', 'member'])
  assert.deepEqual(tableColumns('geo').map(column => column.key), ['member', 'lon', 'lat'])
  assert.deepEqual(tableColumns('timeseries').map(column => column.key), ['time', 'value'])
  assert.deepEqual(tableColumns('stream').map(column => column.key), ['id', 'fields'])
  assert.equal(nextPage('list', '0', 0).offset, 100)
  assert.equal(nextPage('hash', '12', 0).cursor, '12')
})

test('string encodings only change the displayed text', () => {
  const json = presentEncoding('json', '{"a":1}')
  assert.equal(json.editable, true)
  assert.equal(json.invalidJson, false)
  assert.match(json.text, /\n/)
  const hex = presentEncoding('hex', 'A')
  assert.equal(hex.editable, false)
  assert.equal(hex.text, '41')
  const binary = presentEncoding('binary', 'A')
  assert.equal(binary.editable, false)
  assert.match(binary.text, /长度 1 字节/)
  assert.equal(rejectStringSave('text', 'hello'), undefined)
  assert.match(rejectStringSave('json', '{'), /JSON 无效/)
  assert.match(rejectStringSave('hex', '41'), /只读/)
})

test('member search filters loaded rows and empty keys are not submitted', () => {
  const columns = tableColumns('set')
  const rows = [{ id: '1', cells: { member: 'Apple' } }, { id: '2', cells: { member: 'berry' } }]
  assert.deepEqual(filterRows(rows, columns, 'app').map(row => row.id), ['1'])
  assert.equal(filterRows(rows, columns, '   ').length, 2)
  assert.equal(rowSubmittable('hash', { field: '  ', value: 'a' }), false)
  assert.equal(rowSubmittable('hash', { field: 'a', value: '' }), true)
  assert.equal(rowSubmittable('zset', { member: 'a', score: 'no' }), false)
  assert.equal(rowSubmittable('zset', { member: 'a', score: '0' }), true)
  assert.equal(rowSubmittable('bitmap', { offset: '3', bit: '2' }), false)
  assert.equal(rowSubmittable('stream', { field: '' }), false)
})

test('string detail keeps raw text and surfaces binary / truncated state', () => {
  const raw = stringFromDetail({ value: { result: { type: 'string', value: '{"a":1}' }, truncated: false } })
  assert.deepEqual(raw, { text: '{"a":1}', truncated: false })
  const binary = stringFromDetail({ value: { result: { type: 'binary', value: Buffer.from([0xff, 0x00]).toString('base64'), length: 2 }, truncated: false } })
  assert.equal(binary.text, '\\xFF\\x00')
  assert.equal(binary.binary.length, 2)
  const short = stringFromDetail({ value: { result: { type: 'string', value: 'abc' }, truncated: true } })
  assert.equal(short.text, 'abc')
  assert.equal(short.truncated, true)
})

test('table cells escape invisible bytes but keep stream field newlines', () => {
  const joined = 'user=a' + String.fromCharCode(0x0a) + 'ok=1'
  assert.equal(displayCell(joined), 'user=a\\x0Aok=1')
  assert.equal(displayCell(joined, { keepNewlines: true }), 'user=a\nok=1')
})

test('key meta formats memory, encoding and idle time for the detail header', () => {
  assert.equal(formatByteSize(512), '512 B')
  assert.equal(formatByteSize(1536), '1.5 KB')
  assert.equal(formatByteSize(1024 * 1024), '1 MB')
  assert.equal(formatByteSize(20 * 1024 * 1024), '20 MB')
  assert.equal(formatByteSize(150 * 1024), '150 KB')
  assert.equal(formatByteSize(-1), '')
  assert.equal(formatIdleSeconds(42), '42 秒')
  assert.equal(formatIdleSeconds(60), '1 分钟')
  assert.equal(formatIdleSeconds(3600), '1 小时')
  assert.equal(formatIdleSeconds(86400 * 3), '3 天')
  assert.equal(redisKeyMeta({ meta: { memoryBytes: 1024, encoding: 'listpack', idleSeconds: 3600 } }).encoding, 'listpack')
  assert.equal(redisKeyMeta({ meta: { memoryBytes: 'bad' } }), undefined)
  assert.deepEqual(redisKeyMetaItems({ meta: { memoryBytes: 1536, encoding: 'hashtable', idleSeconds: 120 } }), [
    { label: '内存', value: '1.5 KB' },
    { label: '编码', value: 'hashtable' },
    { label: '空闲', value: '2 分钟' },
  ])
  assert.deepEqual(redisKeyMetaItems({ meta: { encoding: 'embstr' } }), [{ label: '编码', value: 'embstr' }])
  assert.deepEqual(redisKeyMetaItems({}), [])
  assert.deepEqual(redisKeyMetaItems(undefined), [])
})

test('hash field TTL edits distinguish set, clear and unchanged', () => {
  assert.deepEqual(hashFieldTtlChange('', '-1'), { kind: 'none' })
  assert.deepEqual(hashFieldTtlChange('-1', ''), { kind: 'none' })
  assert.deepEqual(hashFieldTtlChange('30', '30'), { kind: 'none' })
  assert.deepEqual(hashFieldTtlChange('30', '-1'), { kind: 'seconds', seconds: 30 })
  assert.deepEqual(hashFieldTtlChange('0', '-1'), { kind: 'invalid', message: '字段 TTL 秒数无效。' })
  assert.deepEqual(hashFieldTtlChange('abc', '-1'), { kind: 'invalid', message: '字段 TTL 秒数无效。' })
  assert.deepEqual(hashFieldTtlChange('', '30'), { kind: 'persist' })
  assert.deepEqual(hashFieldTtlChange('-1', '30'), { kind: 'persist' })
})

test('key type filter matches known families and groups unknown types under other', () => {
  assert.equal(redisKeyTypeMatches('string', ''), true)
  assert.equal(redisKeyTypeMatches('ReJSON-RL', 'json'), true)
  assert.equal(redisKeyTypeMatches('TSDB-TYPE', 'timeseries'), true)
  assert.equal(redisKeyTypeMatches('MBbloom--', 'bloom'), true)
  assert.equal(redisKeyTypeMatches('hash', 'string'), false)
  assert.equal(redisKeyTypeMatches('', REDIS_KEY_TYPE_FILTER_OTHER), true)
  assert.equal(redisKeyTypeMatches('weird-type', REDIS_KEY_TYPE_FILTER_OTHER), true)
  assert.equal(redisKeyTypeMatches('string', 'string'), true)
  assert.equal(redisKeyTypeMatches('string', REDIS_KEY_TYPE_FILTER_OTHER), false)
})

test('scan-ordered collections default to a stable sort column', () => {
  assert.equal(defaultSortKey('hash', false), 'field')
  assert.equal(defaultSortKey('set', false), 'member')
  assert.equal(defaultSortKey('geo', false), 'member')
  assert.equal(defaultSortKey('zset', true), 'score')
  assert.equal(defaultSortKey('list', false), undefined)
  assert.equal(defaultSortKey('stream', false), undefined)
})

test('row edit keeps the cell in document flow and turns the pencil into a check', () => {
  const table = readFileSync(new URL('../src/client/redis/key-table.tsx', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../src/client/style.css', import.meta.url), 'utf8')
  assert.match(table, /editing === row\.id \? <Check/)
  assert.match(table, /className="db-redis-key-cell"/)
  assert.match(table, /className="db-redis-key-editor"/)
  assert.match(css, /input\.db-redis-key-editor[\s\S]*position:absolute;inset:0/)
})
