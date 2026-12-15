import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  CONVERSATION_FILE_KEYS,
  ConversationAiStore,
  conversationFileName,
  normalizeConversationId,
} from '../src/host/conversation-ai-store.ts'
import { temporaryDirectory } from './helpers.mjs'

const document = (overrides = {}) => ({ sourceId: 'mysql', text: 'select 1', context: { schema: 'app' }, revision: 1, controller: 'ai', ...overrides })

function makeStore(t) {
  const root = temporaryDirectory(t, 'conversation-ai-')
  return { store: new ConversationAiStore(root), root, directory: join(root, 'conversations') }
}

/* ---------------- 文件名与 id 校验 ---------------- */

test('CA-1 文件名取 sha256(conversationId) 前 32 位，原文含路径字符也不落到路径上', () => {
  const name = conversationFileName('../../etc/passwd')
  assert.match(name, /^[0-9a-f]{32}\.json$/)
  assert.equal(name, conversationFileName('../../etc/passwd'), '同一会话必须得到同一个文件名')
  assert.notEqual(name, conversationFileName('../../etc/passwd2'))
})

test('CA-2 会话 id 上限 160 且不含控制字符，非法值按「没有会话」处理', t => {
  const { store, directory } = makeStore(t)
  assert.equal(normalizeConversationId('conv-1'), 'conv-1')
  assert.equal(normalizeConversationId('  conv-1  '), 'conv-1')
  assert.equal(normalizeConversationId(''), undefined)
  assert.equal(normalizeConversationId(undefined), undefined)
  assert.equal(normalizeConversationId(42), undefined)
  assert.equal(normalizeConversationId('a'.repeat(161)), undefined)
  assert.equal(normalizeConversationId('conv\n1'), undefined)
  // 非法 id 既不读也不写：写入直接拒绝，也不会建目录/文件。
  assert.throws(() => store.writeDocument('', document()), /会话标识无效/)
  assert.equal(store.read(''), undefined)
  assert.equal(existsSync(directory), false)
})

/* ---------------- 读写 ---------------- */

test('CA-3 原子写后可读：新实例读同一目录拿到同一份文档（落盘是唯一真相）', t => {
  const { store, root, directory } = makeStore(t)
  store.writeDocument('conv-1', document({ revision: 4, controller: 'user', controllerReason: 'user-edit' }))
  assert.ok(existsSync(join(directory, conversationFileName('conv-1'))))

  const reopened = new ConversationAiStore(root)
  const record = reopened.read('conv-1')
  assert.equal(record.aiDocument.sourceId, 'mysql')
  assert.equal(record.aiDocument.text, 'select 1')
  assert.equal(record.aiDocument.revision, 4)
  assert.equal(record.aiDocument.controller, 'user')
  assert.deepEqual(record.aiDocument.context, { schema: 'app' })
  assert.equal(reopened.read('conv-2'), undefined)
})

test('CA-4 文件只含白名单字段：version/conversationId/aiDocument/activeConnectionId/updatedAt', t => {
  const { store, directory } = makeStore(t)
  store.writeDocument('conv-1', document())
  store.setActiveConnection('conv-1', 'conn-9')
  const disk = JSON.parse(readFileSync(join(directory, conversationFileName('conv-1')), 'utf8'))
  assert.equal(disk.version, 1)
  assert.equal(disk.conversationId, 'conv-1')
  assert.equal(disk.activeConnectionId, 'conn-9')
  assert.equal(typeof disk.updatedAt, 'string')
  const allowed = new Set(CONVERSATION_FILE_KEYS)
  for (const key of Object.keys(disk)) assert.ok(allowed.has(key), `会话文件出现白名单外的字段：${key}`)
  // 页签状态不在会话文件里：布局字段一个都不许出现。
  for (const key of ['queryTabs', 'activeTabId', 'visibleSchemas', 'lastActiveId', 'draft', 'schema', 'view']) {
    assert.equal(Object.hasOwn(disk, key), false, `会话文件不得保存页签字段：${key}`)
  }
})

test('CA-5 同一份文档重复写是幂等的：revision 不递增，也不再重写文件', t => {
  const { store, directory } = makeStore(t)
  store.writeDocument('conv-1', document({ revision: 3 }))
  const path = join(directory, conversationFileName('conv-1'))
  const first = readFileSync(path, 'utf8')
  store.writeDocument('conv-1', document({ revision: 3 }))
  assert.equal(readFileSync(path, 'utf8'), first, '内容相同的重复写不落盘')
  assert.equal(store.read('conv-1').aiDocument.revision, 3)
})

test('CA-6 remove 后 read 为空，重复删除返回 false；只删本会话文件', t => {
  const { store, directory } = makeStore(t)
  store.writeDocument('conv-1', document())
  store.writeDocument('conv-2', document({ text: 'select 2' }))
  assert.equal(store.remove('conv-1'), true)
  assert.equal(existsSync(join(directory, conversationFileName('conv-1'))), false)
  assert.equal(store.read('conv-1'), undefined)
  assert.equal(store.remove('conv-1'), false, '文件已不存在时删除是幂等的')
  assert.equal(store.read('conv-2').aiDocument.text, 'select 2', '别的会话文件不受影响')
})

/* ---------------- 损坏与降级 ---------------- */

test('CA-7 损坏文件改名 .corrupt.<ts> 留证，读取按「无数据」处理并降级', t => {
  const { store, directory } = makeStore(t)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, conversationFileName('conv-1')), '{ not json')
  assert.equal(store.read('conv-1'), undefined)
  assert.equal(store.storageDegraded, true)
  assert.equal(readdirSync(directory).filter(name => name.includes('.corrupt.')).length, 1, '损坏文件必须留证')
  // 降级后仍能写回一份干净文件。
  store.writeDocument('conv-1', document())
  assert.equal(store.read('conv-1').aiDocument.text, 'select 1')
  assert.equal(store.storageDegraded, false)
})

test('CA-8 会话 id 与文件名不一致（哈希撞车/手改）按无数据处理', t => {
  const { store, directory } = makeStore(t)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, conversationFileName('conv-1')), JSON.stringify({ version: 1, conversationId: 'conv-other', aiDocument: document() }))
  assert.equal(store.read('conv-1'), undefined)
  assert.equal(store.storageDegraded, true)
})

/* ---------------- 非法字段只丢字段 ---------------- */

test('CA-9 aiDocument 非法时只丢该字段，默认连接指针仍可用', t => {
  const { store, directory } = makeStore(t)
  mkdirSync(directory, { recursive: true })
  const path = join(directory, conversationFileName('conv-1'))
  // 上下文里出现非字符串值：整份文档判非法。
  writeFileSync(path, JSON.stringify({ version: 1, conversationId: 'conv-1', activeConnectionId: 'conn-1', aiDocument: { sourceId: 'mysql', text: 'select 1', context: { schema: 1 }, revision: 1, controller: 'ai' } }))
  const record = store.read('conv-1')
  assert.equal(Object.hasOwn(record, 'aiDocument'), false, '非法 aiDocument 丢弃字段而不是整文件失败')
  assert.equal(record.activeConnectionId, 'conn-1')
  assert.equal(store.storageDegraded, false, '字段级丢弃不算文件损坏')

  // 未知 sourceId 同样只丢字段。
  writeFileSync(path, JSON.stringify({ version: 1, conversationId: 'conv-1', aiDocument: { sourceId: 'nope', text: '', context: {}, revision: 1, controller: 'ai' } }))
  assert.equal(store.read('conv-1'), undefined, '只有非法文档时等价于没有数据')
})

test('CA-10 文件里出现的未知键不读取，仍只按白名单回填', t => {
  const { store, directory } = makeStore(t)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, conversationFileName('conv-1')), JSON.stringify({
    version: 1, conversationId: 'conv-1', aiDocument: document(), queryTabs: [{ id: 'sql:1' }], paneId: 'tab-1',
  }))
  const record = store.read('conv-1')
  assert.deepEqual(Object.keys(record).sort(), ['aiDocument'])
  assert.equal(record.aiDocument.text, 'select 1')
})
