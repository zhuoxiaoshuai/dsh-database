import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DB_HELP_TOPICS,
  DB_HELP_TOPIC_IDS,
  DB_TOOL_SUMMARIES,
  buildDbHelpReceipt,
  buildDbHelpToolCatalog,
  findDbHelpTopic,
  searchDbHelp,
} from '../../../../src/host/ai-help.ts'

const TOOLS = ['db_status', 'db_help', 'kafka_scan']

test('help topics have unique stable ids and non-empty content', () => {
  const ids = DB_HELP_TOPICS.map(topic => topic.id)

  assert.equal(new Set(ids).size, ids.length)
  assert.deepEqual(DB_HELP_TOPIC_IDS, ids)
  for (const id of ids) assert.match(id, /^[a-z][a-z-]*$/)
  for (const topic of DB_HELP_TOPICS) {
    assert.equal(topic.title.length > 0, true)
    assert.equal(topic.summary.length > 0, true)
    assert.equal(topic.details.length > 0, true)
    assert.equal(topic.keywords.length > 0, true)
  }
})

test('help covers every user-facing feature area documented in the operations manual', () => {
  assert.deepEqual(DB_HELP_TOPIC_IDS, [
    'capabilities',
    'getting-started',
    'connections',
    'connection-import',
    'folders',
    'datasources',
    'object-browse',
    'data-grid',
    'sql',
    'sql-maintenance',
    'history-knowledge',
    'import-export',
    'charts-er',
    'redis',
    'kafka',
    'nacos',
    'environment',
    'security',
    'ai-chat',
    'ai-tools',
    'workset',
    'limits',
    'faq',
  ])
  for (const topic of DB_HELP_TOPICS) {
    assert.equal(topic.details.length >= 3, true, `${topic.id} 至少要有 3 条可照做的说明`)
    for (const detail of topic.details) assert.equal(detail.trim().length > 0, true)
  }
})

test('common customer questions hit the expected help topics by keyword', () => {
  const cases = [
    ['怎么导入 csv', 'import-export'],
    ['连接失败', 'connections'],
    ['从 navicat 导入', 'connection-import'],
    ['图表 er 图', 'charts-er'],
    ['kafka 发送消息', 'kafka'],
    ['nacos 发布配置', 'nacos'],
    ['数据库助手 新对话', 'ai-chat'],
    ['上限 500 行', 'limits'],
    ['结果未知', 'faq'],
  ]
  for (const [query, expected] of cases) {
    assert.equal(searchDbHelp(query).some(topic => topic.id === expected), true, `query「${query}」应命中 ${expected}`)
  }
})

test('topic lookup accepts id or Chinese title and ignores case and padding', () => {
  assert.equal(findDbHelpTopic('FOLDERS')?.id, 'folders')
  assert.equal(findDbHelpTopic('  folders  ')?.id, 'folders')
  assert.equal(findDbHelpTopic('连接文件夹')?.id, 'folders')
  assert.equal(findDbHelpTopic(''), undefined)
  assert.equal(findDbHelpTopic('no-such-topic'), undefined)
})

test('query search requires every whitespace-separated token and returns empty for blank input', () => {
  const readOnly = searchDbHelp('只读')
  assert.equal(readOnly.some(topic => topic.id === 'environment'), true)

  const folder = searchDbHelp('文件夹 a')
  assert.equal(folder.some(topic => topic.id === 'folders'), true)

  assert.deepEqual(searchDbHelp('   '), [])
  assert.deepEqual(searchDbHelp('不可能命中的关键词zzz'), [])
})

test('tool catalog lists only existing tools and keeps their summaries', () => {
  const catalog = buildDbHelpToolCatalog(['db_help', 'db_status', 'db_help', 'unknown_tool'])

  assert.deepEqual(catalog.map(item => item.name), ['db_help', 'db_status', 'unknown_tool'])
  assert.equal(catalog[0].summary, DB_TOOL_SUMMARIES.db_help)
  assert.equal(catalog[2].summary.includes('unknown_tool'), false, '未知工具不编造说明')
})

test('empty help input returns an overview with tool catalog and topic list', () => {
  const receipt = buildDbHelpReceipt({ toolNames: TOOLS })

  assert.equal(receipt.ok, true)
  assert.equal(receipt.topic, 'capabilities')
  assert.equal(receipt.title, '能力概览')
  assert.deepEqual(receipt.tools.map(item => item.name), TOOLS)
  assert.deepEqual(receipt.topics.map(item => item.id), [...DB_HELP_TOPIC_IDS])
  assert.equal(typeof receipt.help, 'string')
})

test('topic help returns that topic and includes the tool catalog only for capabilities', () => {
  const folders = buildDbHelpReceipt({ topic: 'folders', toolNames: TOOLS })
  assert.equal(folders.ok, true)
  assert.equal(folders.topic, 'folders')
  assert.equal('tools' in folders, false)

  const capabilities = buildDbHelpReceipt({ topic: 'capabilities', toolNames: TOOLS })
  assert.equal(capabilities.ok, true)
  assert.deepEqual(capabilities.tools.map(item => item.name), TOOLS)
})

test('unknown topic returns a validation failure receipt with the topic list', () => {
  const receipt = buildDbHelpReceipt({ topic: 'no-such-topic', toolNames: TOOLS })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'validation')
  assert.equal(receipt.code, 'UNKNOWN_TOPIC')
  assert.equal(receipt.retryable, true)
  assert.match(String(receipt.error), /no-such-topic/)
  assert.deepEqual(receipt.topics, [...DB_HELP_TOPIC_IDS])
})

test('keyword help returns matched topics or an overview fallback when nothing matches', () => {
  const matched = buildDbHelpReceipt({ query: '只读', toolNames: TOOLS })
  assert.equal(matched.ok, true)
  assert.equal(matched.matched, true)
  assert.equal(matched.matches.some(item => item.topic === 'environment'), true)
  assert.equal('tools' in matched, false, '命中时不再重复整个工具目录')

  const missed = buildDbHelpReceipt({ query: '不可能命中的关键词zzz', toolNames: TOOLS })
  assert.equal(missed.ok, true)
  assert.equal(missed.matched, false)
  assert.deepEqual(missed.matches, [])
  assert.deepEqual(missed.tools.map(item => item.name), TOOLS)
})