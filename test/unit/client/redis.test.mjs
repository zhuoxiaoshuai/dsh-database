import test from 'node:test'
import assert from 'node:assert/strict'
import { redisKeySlot } from '../../../src/client/redis/completion.ts'
import { rowSubmittable, defaultSortKey, displayCell, filterRows, formatByteSize, formatIdleSeconds, hashFieldTtlChange, nextPage, presentEncoding, redisKeyMeta, redisKeyMetaItems, redisLoadedStats, rejectStringSave, stringFromDetail, tableColumns, viewKind } from '../../../src/client/redis/key-model.ts'
import { buildKeyTree, defaultExpandedFolders, folderKeys, keyFolderPaths } from '../../../src/client/redis/key-tree.ts'
import { redisTypeFamily, redisTypeLabel, REDIS_KEY_TYPE_FILTER_OTHER, redisKeyTypeMatches } from '../../../src/client/redis/type-model.ts'

test('redis key completion decodes hexadecimal byte escapes', () => {
  const doubleQuoted = 'GET "\\x41\\x42'
  const singleQuoted = "GET '\\x43"
  assert.equal(redisKeySlot(doubleQuoted, doubleQuoted.length)?.prefix, 'AB')
  assert.equal(redisKeySlot(singleQuoted, singleQuoted.length)?.prefix, 'C')
})

test('redis numeric draft fields reject blank values', () => {
  assert.equal(rowSubmittable('zset', { member: 'm', score: '' }), false)
  assert.equal(rowSubmittable('zset', { member: 'm', score: '  ' }), false)
  assert.equal(rowSubmittable('zset', { member: 'm', score: '0' }), true)
  assert.equal(rowSubmittable('geo', { member: 'm', lon: '', lat: '1' }), false)
  assert.equal(rowSubmittable('geo', { member: 'm', lon: '1', lat: ' ' }), false)
  assert.equal(rowSubmittable('geo', { member: 'm', lon: '0', lat: '0' }), true)
})

test('accumulated Redis keys are deduped before colon grouping and folders count loaded keys', () => {
  const names = ['solo', 'solo', 'a:b', 'a:b', 'a:c:d']
  const tree = buildKeyTree(names)
  assert.deepEqual(tree.leaves, ['solo'])
  assert.equal(tree.folders[0].label, 'a')
  assert.equal(tree.folders[0].count, 2)
  assert.deepEqual(tree.folders[0].children.map(child => child.label), ['b', 'c'])
  assert.equal(tree.folders[0].children[0].count, 1)
  assert.equal(tree.folders[0].children[0].key, 'a:b')
  assert.equal(tree.folders[0].children[1].count, 1)
  assert.equal(tree.folders[0].children[1].children[0].count, 1)
  assert.equal(tree.folders[0].children[1].children[0].key, 'a:c:d')
})

test('defaultExpandedFolders expands to the key layer within budget and only top level beyond it', () => {
  const tree = buildKeyTree(['a:b', 'a:c:d', 'solo'])
  // 预算内：a 与 a:c 都展开，直接露出 a:b 与 a:c:d。
  assert.deepEqual([...defaultExpandedFolders(tree.folders)].sort(), ['a', 'a:c'])
  // 超预算（整树 4 行 > 3）：只展开顶层 a。
  assert.deepEqual([...defaultExpandedFolders(tree.folders, 3)], ['a'])
  // 展开结果不含末端 Key 目录（a:b 直接渲染为 Key 行）。
  assert.equal(defaultExpandedFolders(tree.folders).has('a:b'), false)
})

test('keyFolderPaths returns the folder chain of a key and empty for top-level keys', () => {
  const tree = buildKeyTree(['a:b', 'a:c:d', 'solo'])
  assert.deepEqual(keyFolderPaths(tree.folders, 'a:c:d'), ['a', 'a:c'])
  assert.deepEqual(keyFolderPaths(tree.folders, 'a:b'), ['a'])
  assert.deepEqual(keyFolderPaths(tree.folders, 'solo'), [])
  assert.deepEqual(keyFolderPaths(tree.folders, 'missing'), [])
})

test('folderKeys collects the folder key and all descendant keys for batch selection', () => {
  const tree = buildKeyTree(['a:b', 'a:c', 'a:c:d', 'a:c:e', 'solo'])
  const folderA = tree.folders.find(folder => folder.label === 'a')
  assert.deepEqual(folderKeys(folderA).sort(), ['a:b', 'a:c', 'a:c:d', 'a:c:e'])
  const folderC = folderA.children.find(folder => folder.label === 'c')
  assert.deepEqual(folderKeys(folderC).sort(), ['a:c', 'a:c:d', 'a:c:e'])
  assert.deepEqual(folderKeys({ label: 'empty', path: 'empty', children: [], count: 0 }), [])
})

test('redisTypeLabel 收敛模块类型为常见名', () => {
  assert.equal(redisTypeLabel('ReJSON-RL'), 'json')
  assert.equal(redisTypeLabel('json'), 'json')
  assert.equal(redisTypeLabel('TSDB-TYPE'), 'timeseries')
  assert.equal(redisTypeLabel('timeseries'), 'timeseries')
  assert.equal(redisTypeLabel('MBbloom--'), 'bloom')
  assert.equal(redisTypeLabel('bloom'), 'bloom')
  assert.equal(redisTypeLabel('geospatial'), 'geo')
})

test('redisTypeLabel 保留原生类型原样小写', () => {
  for (const value of ['string', 'list', 'hash', 'set', 'zset', 'stream', 'bitmap', 'hyperloglog']) {
    assert.equal(redisTypeLabel(value), value)
    assert.equal(redisTypeLabel(value.toUpperCase()), value)
  }
  assert.equal(redisTypeLabel('none'), 'none')
  assert.equal(redisTypeLabel(''), '')
  assert.equal(redisTypeLabel(undefined), '')
})

test('redisTypeFamily 只为已知类型给出图标族', () => {
  assert.equal(redisTypeFamily('string'), 'string')
  assert.equal(redisTypeFamily('zset'), 'zset')
  assert.equal(redisTypeFamily('ReJSON-RL'), 'json')
  assert.equal(redisTypeFamily('TSDB-TYPE'), 'timeseries')
  assert.equal(redisTypeFamily('MBbloom--'), 'bloom')
  // 未知模块类型与缺失类型都回退中性图标，不猜。
  assert.equal(redisTypeFamily('search'), undefined)
  assert.equal(redisTypeFamily('none'), undefined)
  assert.equal(redisTypeFamily(''), undefined)
  assert.equal(redisTypeFamily(undefined), undefined)
})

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

test('loaded key stats summarize only the supplied loaded names', () => {
  const stats = redisLoadedStats(['user:1', 'user:2', 'order:1', 'order:2', 'solo', 'user:3'], {
    'user:1': 'hash',
    'user:2': 'hash',
    'order:1': 'string',
    'order:2': 'list',
    'solo': 'stream',
    'user:3': 'ReJSON-RL',
  })
  assert.equal(stats.total, 6)
  assert.deepEqual(stats.byType, [
    { label: 'Hash', count: 2 },
    { label: 'Json', count: 1 },
    { label: 'List', count: 1 },
    { label: 'Stream', count: 1 },
    { label: 'String', count: 1 },
  ])
  assert.deepEqual(stats.prefixes, [
    { prefix: 'user', count: 3 },
    { prefix: 'order', count: 2 },
    { prefix: '（无前缀）', count: 1 },
  ])
  const fallback = redisLoadedStats(['unknown-type'], { 'unknown-type': 'weird-module' })
  assert.deepEqual(fallback.byType, [{ label: '其他', count: 1 }])
  assert.deepEqual(redisLoadedStats([], {}), { total: 0, byType: [], prefixes: [] })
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
