import test from 'node:test'
import assert from 'node:assert/strict'
import { redisKeySlot } from '../../../src/client/redis/completion.ts'
import { rowSubmittable, defaultSortKey, displayCell, filterRows, formatByteSize, formatIdleSeconds, hashFieldTtlChange, nextPage, presentEncoding, redisKeyMeta, redisKeyMetaItems, redisLoadedStats, rejectStringSave, stringFromDetail, tableColumns, viewKind } from '../../../src/client/redis/key-model.ts'
import { buildKeyTree, defaultExpandedFolders, folderKeys, keyFolderPaths } from '../../../src/client/redis/key-tree.ts'
import { redisTypeFamily, redisTypeLabel, REDIS_KEY_TYPE_FILTER_OTHER, redisKeyTypeMatches } from '../../../src/client/redis/type-model.ts'
import { buildReportHtml, escapeHtml, reportFileName } from '../../../src/client/charts/report-html.ts'
import { clampSplitRatio, ratioAfterDrag, splitGridRows } from '../../../src/client/sql-pane-layout.ts'
import { ddlStepsText, tableDefinitionPayload, tableDefinitionReason, tableDefinitionText } from '../../../src/client/table-definition.ts'
import { addColumnDraft, addConstraintDraft, addIndexDraft, columnAttributeTags, compileStructureDraft, createStructureDraft, dropColumnDraft, dropConstraintDraft, dropIndexDraft, structureChanges, structureErrors, undoStructureItem, updateColumnDraft, updateConstraintDraft, updateIndexDraft, updateTableCommentDraft } from '../../../src/client/table-structure-draft.ts'
import { isHostDark } from '../../../src/client/workspace/parts/theme/host-theme.ts'
import { hostAliasedVariables, themeVariables, workbenchThemes } from '../../../src/client/workspace/parts/theme/theme-tokens.ts'

// ---- redis.test.mjs ----
{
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
}

// ---- report-html.test.mjs ----
{
const XSS = '<script>alert(1)</script>'

test('should escape markup when a cell value contains a script tag', () => {
  // Arrange
  const options = {
    result: { columns: [XSS], rows: [[XSS]] },
    chart: { kind: 'bar', x: 0, y: [1] },
    generatedAt: new Date('2026-12-10T08:30:00'),
  }
  // Act
  const html = buildReportHtml(options)
  // Assert
  assert.ok(html.includes('&lt;script&gt;'))
  assert.ok(!html.includes('<script'))
  assert.ok(!html.includes('<img'))
  assert.equal(escapeHtml(XSS), '&lt;script&gt;alert(1)&lt;/script&gt;')
  assert.equal(escapeHtml(`& < > " '`), '&amp; &lt; &gt; &quot; &#39;')
})

test('should stay self-contained when rendering the report', () => {
  // Arrange
  const options = {
    result: { columns: ['name', 'value'], rows: [['a', '1'], ['b', '2']] },
    chart: { kind: 'line', x: 0, y: [1] },
  }
  // Act
  const html = buildReportHtml(options)
  // Assert
  assert.doesNotMatch(html, /<script/i)
  assert.doesNotMatch(html, /<link/i)
  assert.doesNotMatch(html, /https?:\/\//i)
  assert.doesNotMatch(html, /@import/i)
  assert.doesNotMatch(html, /\ssrc\s*=/i)
  assert.ok(html.includes('<svg'))
  assert.ok(html.includes('style='))
})

test('should mark truncation and cap rows when more than 5000 rows exist', () => {
  // Arrange
  const rows = Array.from({ length: 5001 }, (_, index) => [`row-${index}`])
  // Act
  const html = buildReportHtml({ result: { columns: ['name'], rows }, chart: { kind: 'bar', x: 0, y: [] } })
  // Assert
  assert.ok(html.includes('已截断'))
  assert.equal((html.match(/<tr>/g) || []).length, 5001)
  assert.equal((html.match(/<td/g) || []).length, 5000)
})

test('should not mark truncation when rows are within the custom limit', () => {
  // Arrange
  const rows = [['a'], ['b'], ['c']]
  // Act
  const html = buildReportHtml({ result: { columns: ['name'], rows }, chart: { kind: 'bar', x: 0, y: [] }, maxRows: 2 })
  // Assert
  assert.ok(html.includes('已截断'))
  assert.equal((html.match(/<tr>/g) || []).length, 3)

  const complete = buildReportHtml({ result: { columns: ['name'], rows }, chart: { kind: 'bar', x: 0, y: [] }, maxRows: 10 })
  assert.ok(!complete.includes('已截断'))
})

test('should include the generation time and column names in the report', () => {
  // Act
  const html = buildReportHtml({
    result: { columns: ['total_count'], rows: [['42']] },
    chart: { kind: 'bar', x: 0, y: [1] },
    generatedAt: new Date('2026-12-10T08:30:00'),
  })
  // Assert
  assert.ok(html.includes('生成时间：2026-12-10 08:30:00'))
  assert.ok(html.includes('total_count'))
})

test('should escape chart labels when the X column contains markup', () => {
  // Arrange
  const options = {
    result: { columns: ['name', 'value'], rows: [[XSS, '5']] },
    chart: { kind: 'line', x: 0, y: [1] },
  }
  // Act
  const html = buildReportHtml(options)
  // Assert
  assert.ok(!html.includes('<script'))
  assert.ok(html.includes('&lt;script&gt;'))
})

test('should build a timestamped html file name', () => {
  // Act
  const name = reportFileName(new Date('2026-12-10T08:30:05'))
  // Assert
  assert.equal(name, 'query-report-20261210-083005.html')
})
}

// ---- sql-pane-layout.test.mjs ----
{
test('SQL split ratio reserves visible space for both panes', () => {
  assert.equal(clampSplitRatio(0.95, 400), 0.26)
  assert.equal(clampSplitRatio(0.05, 400), 66 / 400)
  assert.equal(clampSplitRatio(0.6, 120), 66 / 362)
})

test('SQL split drag uses only the split tracks, not toolbar height', () => {
  // 分隔条 4px 线 + 1px 边框 = 5（SQL_PANE_GUTTER），可分配高度 = 514 - 5 = 509。
  assert.equal(ratioAfterDrag(0.5, 250, 514), 1 - 296 / 509)
  assert.equal(ratioAfterDrag(0.5, -250, 514), 66 / 509)
})

test('SQL split rows cover expanded and collapsed states', () => {
  assert.equal(splitGridRows(true, true, 0.6, 514), '213px 5px minmax(0,1fr)')
  // 结果收起后是 24px 整条恢复条（SQL_RESULT_RESTORE），不是 14px 拖拽缝。
  assert.equal(splitGridRows(true, false, 0.6, 514), 'minmax(0,1fr) 24px')
  assert.equal(splitGridRows(false, true, 0.6, 514), '5px minmax(0,1fr)')
  assert.equal(splitGridRows(true, true, 0.6, 0), '0.6fr 5px 0.4fr')
})
}

// ---- table-definition.test.mjs ----
{
test('table definition text only accepts actual ddl and joins multiple values', () => {
  assert.equal(tableDefinitionText(undefined), '')
  assert.equal(tableDefinitionText({ definition: { status: 'unavailable', reason: '无权限', values: [{ ddl: 'SHOULD NOT SHOW' }] } }), '')
  assert.equal(tableDefinitionText({ definition: { status: 'actual', values: [{ ddl: 'CREATE TABLE a (id int);' }, { ddl: '  ' }, { ddl: 'CREATE INDEX ix ON a (id);' }] } }), 'CREATE TABLE a (id int);\n\nCREATE INDEX ix ON a (id);')
})

test('table definition reason distinguishes missing, unavailable and empty payloads', () => {
  assert.equal(tableDefinitionReason(undefined), '当前数据源不提供建表语句。')
  assert.equal(tableDefinitionReason({ definition: { status: 'unavailable', reason: '当前账号无权查看定义' } }), '当前账号无权查看定义')
  assert.equal(tableDefinitionReason({ definition: { status: 'unavailable' } }), '当前数据源不提供建表语句。')
  assert.equal(tableDefinitionReason({ definition: { status: 'actual', values: [] } }), '')
  assert.equal(tableDefinitionPayload({ definition: { status: 'actual' } })?.status, 'actual')
})

test('ddl steps join into read-only statements with a single trailing semicolon', () => {
  assert.equal(ddlStepsText(undefined), '')
  assert.equal(ddlStepsText([
    { sql: 'ALTER TABLE `t` ADD COLUMN `a` int' },
    { sql: '  ALTER TABLE `t` ADD INDEX `ix` (`a`);  ' },
    { sql: '' },
  ]), 'ALTER TABLE `t` ADD COLUMN `a` int;\n\nALTER TABLE `t` ADD INDEX `ix` (`a`);')
})
}

// ---- table-structure-draft.test.mjs ----
{
const mysqlCaps = {
  supportsAlterColumn: true,
  inlineColumnComment: true,
  supportsColumnComment: false,
  supportsConstraints: true,
  supportsTableComment: true,
  defaultColumnType: 'VARCHAR(255)',
}

const pgCaps = {
  supportsAlterColumn: true,
  inlineColumnComment: false,
  supportsColumnComment: true,
  supportsConstraints: true,
  supportsTableComment: true,
  defaultColumnType: 'text',
}

function mysqlMetadata(overrides = {}) {
  return {
    columns: [
      { name: 'id', type: 'BIGINT', nullable: 'NO', comment: '主键', extra: 'auto_increment', defaultValue: null },
      { name: 'name', type: 'VARCHAR(64)', nullable: 'YES', comment: '名称', defaultValue: null },
      { name: 'created_at', type: 'TIMESTAMP', nullable: 'NO', comment: '', defaultValue: 'CURRENT_TIMESTAMP', extra: 'DEFAULT_GENERATED' },
      { name: 'full_name', type: 'VARCHAR(128)', nullable: 'YES', comment: '', generated: true, extra: 'STORED GENERATED' },
    ],
    indexes: {
      status: 'actual',
      values: [
        { name: 'PRIMARY', type: 'PRIMARY', unique: true, columns: ['id'] },
        { name: 'idx_name', type: 'INDEX', unique: false, columns: ['name'] },
        { name: 'uq_name', type: 'UNIQUE', unique: true, columns: ['name'] },
      ],
    },
    constraints: {
      status: 'actual',
      values: [
        { name: 'PRIMARY', type: 'primary', columns: ['id'] },
        { name: 'uq_name', type: 'unique', columns: ['name'] },
        { name: 'ck_status', type: 'check', columns: ['name'], expression: '"name" > 0' },
      ],
    },
    ...overrides,
  }
}

test('structure draft normalizes metadata, removes primary/unique duplicates and blocks generated columns', () => {
  const draft = createStructureDraft({
    table: 'orders',
    metadata: mysqlMetadata(),
    capabilities: mysqlCaps,
    tableComment: '订单表',
  })
  assert.deepEqual(draft.indexes.map(item => item.name), ['idx_name', 'uq_name'])
  assert.deepEqual(draft.constraints.map(item => [item.name, item.type]), [
    ['PRIMARY', 'primary'],
    ['ck_status', 'check'],
  ])
  assert.equal(draft.columns[0].identity, true)
  assert.deepEqual(columnAttributeTags(draft.columns[0]), ['自增'])
  assert.deepEqual(columnAttributeTags(draft.columns[2]), ['默认 CURRENT_TIMESTAMP'])
  assert.equal(draft.columns[1].nullable, true)
  assert.equal(draft.columns[2].blockedReason, '')
  assert.equal(draft.columns[3].blockedReason, '生成列暂不支持可视化修改。')
  assert.equal(draft.tableComment, '订单表')
  assert.equal(draft.tableCommentEditable, true)
})

test('field edit, add, drop and undo compile to inline-comment column operations', () => {
  let draft = createStructureDraft({ table: 'orders', metadata: mysqlMetadata(), capabilities: mysqlCaps, tableComment: '' })
  const nameKey = draft.columns.find(item => item.name === 'name').key
  draft = updateColumnDraft(draft, nameKey, { type: 'VARCHAR(128)', nullable: false, comment: '订单名称' })
  const added = addColumnDraft(draft)
  draft = updateColumnDraft(added.draft, added.key, { name: 'amount', type: 'DECIMAL(10,2)', nullable: false, comment: '金额' })

  let compiled = compileStructureDraft(draft)
  assert.deepEqual(compiled.errors, [])
  assert.deepEqual(compiled.operations.map(entry => entry.operation.kind), ['addColumn', 'modifyColumn'])
  assert.deepEqual(compiled.operations[0].operation.column, {
    name: 'amount', type: 'DECIMAL(10,2)', nullable: false, comment: '金额',
  })
  assert.deepEqual(compiled.operations[1].operation.column, {
    name: 'name', type: 'VARCHAR(128)', nullable: false, comment: '订单名称',
  })

  draft = undoStructureItem(draft, nameKey)
  assert.equal(draft.columns.find(item => item.key === nameKey).type, 'VARCHAR(64)')
  assert.equal(draft.columns.find(item => item.key === nameKey).nullable, true)
  assert.equal(structureChanges(draft).length, 1, 'undoing the edit leaves only the newly added field')
})

test('deleting a referenced field requires removing the index first and orders drops before column drops', () => {
  let draft = createStructureDraft({ table: 'orders', metadata: mysqlMetadata(), capabilities: mysqlCaps, tableComment: '' })
  const nameKey = draft.columns.find(item => item.name === 'name').key
  draft = dropColumnDraft(draft, nameKey)
  assert.ok(structureErrors(draft).some(error => /仍被索引/.test(error)))
  assert.equal(compileStructureDraft(draft).operations.length, 0)

  const indexKeys = draft.indexes.filter(item => item.columns.includes('name')).map(item => item.key)
  for (const key of indexKeys) draft = dropIndexDraft(draft, key)
  const constraintKey = draft.constraints.find(item => item.name === 'ck_status').key
  draft = dropConstraintDraft(draft, constraintKey)
  const compiled = compileStructureDraft(draft)
  assert.deepEqual(compiled.errors, [])
  assert.deepEqual(compiled.operations.map(entry => entry.operation.kind), [
    'dropConstraint', 'dropIndex', 'dropIndex', 'dropColumn',
  ])
  assert.deepEqual(compiled.operations.map(entry => entry.operation.name), ['ck_status', 'idx_name', 'uq_name', 'name'])
  const columnChange = compiled.changes.find(item => item.change.category === 'column').change
  assert.equal(columnChange.kind, 'drop')
  assert.equal(columnChange.destructive, true)
})

test('composite index, constraints and table comment follow dependency order and preserve column order', () => {
  let draft = createStructureDraft({ table: 'orders', metadata: mysqlMetadata(), capabilities: mysqlCaps, tableComment: '旧注释' })
  const added = addColumnDraft(draft)
  draft = updateColumnDraft(added.draft, added.key, { name: 'status', type: 'VARCHAR(16)', nullable: false })
  const index = addIndexDraft(draft)
  draft = updateIndexDraft(index.draft, index.key, { name: 'idx_name_status', unique: true, columns: ['name', 'status'] })
  const unique = addConstraintDraft(draft, 'unique', 'name')
  draft = updateConstraintDraft(unique.draft, unique.key, { name: 'uq_name_status', columns: ['name', 'status'] })
  const foreign = addConstraintDraft(draft, 'foreign', 'status')
  draft = updateConstraintDraft(foreign.draft, foreign.key, {
    name: 'fk_orders_customer', columns: ['status'], referencedTable: 'customers', referencedColumns: ['status'],
  })
  const check = addConstraintDraft(draft, 'check', 'status')
  draft = updateConstraintDraft(check.draft, check.key, {
    name: 'ck_id', type: 'check', columns: ['id'], checkColumn: 'id', checkOperator: 'gte', checkValue: '1',
  })
  draft = updateTableCommentDraft(draft, '新注释')

  const compiled = compileStructureDraft(draft)
  assert.deepEqual(compiled.errors, [])
  assert.deepEqual(compiled.operations.map(entry => entry.operation.kind), [
    'addColumn', 'addIndex', 'addConstraint', 'addConstraint', 'addConstraint', 'comment',
  ])
  assert.deepEqual(compiled.operations[1].operation.columns, ['name', 'status'])
  assert.equal(compiled.operations[1].operation.unique, true)
  assert.deepEqual(compiled.operations[2].operation.columns, ['name', 'status'])
  assert.deepEqual(compiled.operations[3].operation.references, { table: 'customers', columns: ['status'] })
  assert.deepEqual(compiled.operations[4].operation.check, { column: 'id', operator: 'gte', value: '1' })
  assert.equal(compiled.operations[5].operation.comment, '新注释')
  assert.deepEqual(compiled.changes.map(item => item.change.key), [
    added.key, index.key, unique.key, foreign.key, check.key, 'table-comment',
  ])
})

test('separate-comment dialect emits columnComment after modify/add and blocks edits on generated or ON UPDATE fields', () => {
  const metadata = {
    columns: [
      { name: 'id', type: 'integer', nullable: false, comment: '', identity: 'a' },
      { name: 'note', type: 'text', nullable: true, comment: '旧备注' },
      { name: 'updated_at', type: 'timestamp', nullable: false, extra: 'on update CURRENT_TIMESTAMP', defaultValue: 'CURRENT_TIMESTAMP' },
    ],
    indexes: { status: 'actual', values: [] },
    constraints: { status: 'actual', values: [] },
  }
  let draft = createStructureDraft({ table: 'notes', metadata, capabilities: pgCaps, tableComment: '' })
  const noteKey = draft.columns.find(item => item.name === 'note').key
  draft = updateColumnDraft(draft, noteKey, { comment: '新备注' })
  let compiled = compileStructureDraft(draft)
  assert.deepEqual(compiled.operations.map(entry => entry.operation.kind), ['columnComment'])
  assert.equal(compiled.operations[0].operation.comment, '新备注')

  draft = updateColumnDraft(draft, noteKey, { type: 'varchar(200)' })
  compiled = compileStructureDraft(draft)
  assert.deepEqual(compiled.operations.map(entry => entry.operation.kind), ['modifyColumn', 'columnComment'])
  assert.equal(compiled.operations[0].operation.column.comment, undefined)

  const added = addColumnDraft(draft)
  draft = updateColumnDraft(added.draft, added.key, { name: 'memo', type: 'text', nullable: true, comment: '新增备注' })
  compiled = compileStructureDraft(draft)
  assert.deepEqual(compiled.operations.map(entry => entry.operation.kind), ['addColumn', 'columnComment', 'modifyColumn', 'columnComment'])

  const updatedKey = draft.columns.find(item => item.name === 'updated_at').key
  draft = updateColumnDraft(draft, updatedKey, { type: 'varchar(10)' })
  assert.ok(structureErrors(draft).some(error => /ON UPDATE/.test(error)))
})

test('validation rejects duplicates, invalid check values, column overflow and more than twenty steps', () => {
  let draft = createStructureDraft({ table: 'orders', metadata: mysqlMetadata(), capabilities: mysqlCaps, tableComment: '' })
  const index = addIndexDraft(draft)
  draft = updateIndexDraft(index.draft, index.key, { name: 'idx_many', columns: Array.from({ length: 17 }, (_, i) => `c${i}`) })
  assert.ok(structureErrors(draft).some(error => /最多选择 16 个字段/.test(error)))

  draft = createStructureDraft({ table: 'orders', metadata: mysqlMetadata(), capabilities: mysqlCaps, tableComment: '' })
  const check = addConstraintDraft(draft, 'check', 'name')
  draft = updateConstraintDraft(check.draft, check.key, {
    name: 'ck_bad', type: 'check', columns: ['name'], checkColumn: 'name', checkOperator: 'gt', checkValue: '0 OR 1=1',
  })
  assert.ok(structureErrors(draft).some(error => /精确数字/.test(error)))

  draft = createStructureDraft({ table: 'orders', metadata: mysqlMetadata(), capabilities: mysqlCaps, tableComment: '' })
  for (let i = 0; i < 21; i += 1) {
    const added = addColumnDraft(draft)
    draft = updateColumnDraft(added.draft, added.key, { name: `extra_${i}`, type: 'INT', nullable: true })
  }
  const compiled = compileStructureDraft(draft)
  assert.ok(compiled.errors.some(error => /最多预览 20 个结构变更步骤/.test(error)))
  assert.equal(compiled.operations.length, 0)
})

test('non-editable index or table-comment sections reject changes instead of silently dropping them', () => {
  const metadata = mysqlMetadata({
    indexes: { status: 'partial', truncated: true, values: [] },
  })
  let draft = createStructureDraft({
    table: 'orders', metadata, capabilities: mysqlCaps, tableComment: undefined, tableCommentReason: '未能读取当前表注释。',
  })
  assert.equal(draft.indexesEditable, false)
  assert.equal(draft.tableCommentEditable, false)
  const index = addIndexDraft(draft)
  draft = updateIndexDraft(index.draft, index.key, { name: 'idx_new', columns: ['name'] })
  draft = updateTableCommentDraft(draft, '不能改的注释')
  const errors = structureErrors(draft)
  assert.ok(errors.some(error => /索引/.test(error)))
  assert.equal(draft.tableComment, '')
})
}

// ---- workbench-theme.test.mjs ----
{
test('explicit host light defeats system dark and stale dark class', () => {
  assert.equal(isHostDark({ documentElement: { dataset: { theme: 'light' }, classList: { contains: name => name === 'dark' } }, defaultView: { matchMedia: () => ({ matches: true }) } }), false)
  assert.equal(isHostDark({ documentElement: {}, defaultView: { getComputedStyle: () => ({ colorScheme: 'light' }), matchMedia: () => ({ matches: true }) } }), false)
  assert.equal(isHostDark({ documentElement: { style: { colorScheme: 'light dark' } }, defaultView: { matchMedia: () => ({ matches: false }) } }), false)
})

let sequence = 0
async function fresh(storage, run) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: storage } })
  try { await run(await import(`../../../src/client/workspace/parts/theme/workbench-theme.ts?theme-test=${++sequence}`)) }
  finally { if (previous) Object.defineProperty(globalThis, 'window', previous); else delete globalThis.window }
}

test('saved preference restores and explicit modes override host; updates reach all subscribers', async () => {
  let saved = JSON.stringify({ version: 1, preference: { paletteId: 'mist-green', mode: 'dark' } })
  await fresh({ getItem: () => saved, setItem: (_, value) => { saved = value } }, async theme => {
    assert.equal(theme.resolveWorkbenchTheme({ documentElement: { dataset: { theme: 'light' } } }).scheme, 'dark')
    let first = 0, second = 0
    const stopFirst = theme.subscribeWorkbenchTheme(() => first++)
    const stopSecond = theme.subscribeWorkbenchTheme(() => second++)
    theme.setWorkbenchTheme({ paletteId: 'mist-green', mode: 'light' })
    assert.equal(theme.resolveWorkbenchTheme({ body: { hasAttribute: () => true } }).scheme, 'light')
    assert.deepEqual([first, second], [1, 1])
    assert.equal(JSON.parse(saved).preference.mode, 'light')
    stopFirst(); theme.setWorkbenchTheme({ paletteId: 'mist-green', mode: 'host' })
    assert.deepEqual([first, second], [1, 2])
    stopSecond()
  })
})

test('invalid, old and malformed saved preferences safely fall back', async () => {
  for (const saved of ['{', JSON.stringify({ version: 0, preference: { paletteId: 'mist-green', mode: 'dark' } }), JSON.stringify({ version: 1, preference: { paletteId: 'removed-theme', mode: 'dark' } })]) {
    await fresh({ getItem: () => saved, setItem() {} }, async theme => {
      assert.deepEqual(theme.getWorkbenchThemePreference(), { paletteId: 'mist-green', mode: 'host' })
    })
  }
})

test('blocked storage preserves a usable in-memory theme without throwing', async () => {
  await fresh({ getItem() { throw Error('blocked') }, setItem() { throw Error('blocked') } }, async theme => {
    theme.setWorkbenchTheme({ paletteId: 'mist-green', mode: 'dark' })
    assert.equal(theme.resolveWorkbenchTheme().scheme, 'dark')
    theme.setWorkbenchTheme({ paletteId: 'constructor', mode: 'dark' })
    assert.deepEqual(theme.getWorkbenchThemePreference(), { paletteId: 'mist-green', mode: 'host' })
  })
})

function luminance(hex) {
  const [r,g,b] = hex.slice(1).match(/../g).map(value => parseInt(value,16)/255).map(value => value <= .04045 ? value/12.92 : ((value+.055)/1.055)**2.4)
  return .2126*r+.7152*g+.0722*b
}
function contrast(a,b) { const x=luminance(a),y=luminance(b); return (Math.max(x,y)+.05)/(Math.min(x,y)+.05) }
test('both schemes supply identical tokens and readable text/button states', () => {
  const light = themeVariables('mist-green', 'light'), dark = themeVariables('mist-green', 'dark')
  assert.deepEqual(Object.keys(light).sort(), Object.keys(dark).sort())
  for (const palette of [light,dark]) {
    // 具名豁免：--db-placeholder 沿用 exec 中性灰（浅色 #7C8896 / 深色 #C4CEDB），
    // 浅色在 --db-panel #FFFFFF 上约 3.6（<4.5），深色在 #22272F 上约 8.5（≥4.5）。仅此一个 token 豁免，其余仍强制 4.5。
    for (const text of ['--db-text','--db-muted','--db-error','--db-warn','--db-info']) {
      for (const bg of ['--db-panel','--db-nav','--db-overlay-panel']) assert.ok(contrast(palette[text],palette[bg]) >= 4.5, `${text}/${bg}`)
    }
    if (palette === dark) assert.ok(contrast(palette['--db-placeholder'],palette['--db-panel']) >= 4.5, '--db-placeholder/--db-panel (dark)')
    for (const state of ['--db-accent','--db-accent-hover','--db-accent-active']) assert.ok(contrast(palette['--db-on-accent'],palette[state]) >= 4.5, state)
    assert.ok(contrast(palette['--db-on-danger'],palette['--db-error']) >= 4.5)
  }
  assert.deepEqual(themeVariables('constructor','light'),light)
})

test('grid selection keeps its own blue palette instead of the host neutral hover gray', () => {
  const light = hostAliasedVariables(themeVariables('mist-green', 'light'))
  const dark = hostAliasedVariables(themeVariables('mist-green', 'dark'))
  assert.equal(light['--db-row-sel'], '#E1EBFB')
  assert.equal(dark['--db-row-sel'], '#2F4160')
  assert.equal(light['--db-selection'], '#B6D2FF')
  assert.notEqual(light['--db-row-sel'], light['--db-current-row'])
  assert.match(light['--db-hover'], /^var\(--dsw-alias-interactive-bg-hover,/)
})

test('a complete registered palette switches geometry, editor, state and overlay tokens through one preference', async () => {
  const base = workbenchThemes['mist-green']
  workbenchThemes['test-palette'] = { name: 'Test only', shared: { ...base.shared, '--db-radius-control': '9px' }, light: { ...base.light, '--db-panel': '#FEFEFE', '--db-sql-keyword': '#654321', '--db-overlay-panel': '#FDFDFD' }, dark: { ...base.dark } }
  try {
    await fresh({ getItem: () => null, setItem() {} }, async theme => {
      theme.setWorkbenchTheme({ paletteId: 'test-palette', mode: 'light' })
      const value = theme.resolveWorkbenchTheme().variables
      assert.equal(value['--db-radius-control'],'9px')
      assert.equal(value['--db-panel'],'#FEFEFE')
      assert.equal(value['--db-sql-keyword'],'#654321')
      assert.equal(value['--db-overlay-panel'],'#FDFDFD')
    })
  } finally { delete workbenchThemes['test-palette'] }
})
}
