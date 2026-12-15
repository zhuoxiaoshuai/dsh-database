import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConversationWorkbenchStore } from '../src/host/conversation-workbench-store.ts'
import { temporaryDirectory } from './helpers.mjs'

function makeStore(t) {
  const root = temporaryDirectory(t, 'conv-wb-')
  return { store: new ConversationWorkbenchStore(root), root }
}

const hash = value => createHash('sha256').update(value).digest('hex')
const panePath = (root, paneId) => join(root, 'panes', `${hash(paneId)}.json`)
const conversationPath = (root, conversationId) => join(root, 'conversations', `${hash(conversationId)}.json`)
const sharedQuery = overrides => ({ sql: 'SELECT 1', controller: 'user', revision: 3, ...overrides })

test('save writes pane fields only and keeps AI document in the conversation file', t => {
  const { store, root } = makeStore(t)
  const document = { sourceId: 'mysql', text: 'SELECT 1', context: { schema: 'app' }, revision: 1, controller: 'user' }
  store.save({ workbenches: { 'conn-1': { schema: 'shop', sharedQuery: sharedQuery(), aiDocument: document } } }, new Set(['conn-1']), 'pane-a', 'conv-a')

  const pane = JSON.parse(readFileSync(panePath(root, 'pane-a'), 'utf8'))
  assert.equal(pane.version, 1)
  assert.equal(pane.workbenches['conn-1'].schema, 'shop')
  assert.equal(pane.workbenches['conn-1'].sharedQuery, undefined)
  assert.equal(pane.workbenches['conn-1'].aiDocument, undefined)

  const conversation = JSON.parse(readFileSync(conversationPath(root, 'conv-a'), 'utf8'))
  assert.equal(conversation.version, 1)
  assert.equal(conversation.documents['conn-1'].text, 'SELECT 1')
  assert.deepEqual(Object.keys(conversation).sort(), ['documents', 'version'])
  // 页签记录里不出现会话身份。
  assert.equal(JSON.stringify(pane).includes('conv-a'), false)
  assert.equal(JSON.stringify(pane).includes('conversationId'), false)
})

test('legacy v2 layout is split into one pane file and then removed', t => {
  const { store, root } = makeStore(t)
  writeFileSync(join(root, 'workspace-workbench.json'), JSON.stringify({
    version: 2,
    workbenches: {
      c1: { schema: 'shop', activeTabId: 'sql:1', queryTabs: [{ id: 'sql:1', name: 'A', sql: 'SELECT 1' }] },
      c2: { schema: 'APP', queryTabs: [{ id: 'sql:2', name: 'B', sql: 'SELECT 2' }] },
    },
    lastActiveId: 'c1',
  }))
  const loaded = store.load('pane-a', 'conv-a')
  assert.deepEqual(loaded.tabs, [
    { id: 'sql:1', name: 'A', sql: 'SELECT 1', target: { connectionId: 'c1', schema: 'shop' }, sequence: 1 },
    { id: 'sql:2', name: 'B', sql: 'SELECT 2', target: { connectionId: 'c2', schema: 'APP' }, sequence: 2 },
  ])
  assert.equal(loaded.activeTabId, 'sql:1')
  assert.equal('queryTabs' in loaded.workbenches.c1, false)
  assert.equal(existsSync(join(root, 'workspace-workbench.json')), false)
  assert.equal(existsSync(panePath(root, 'pane-a')), true)
  // 旧布局只导入一次：另一个页签重开是空页签。
  const other = new ConversationWorkbenchStore(root).load('pane-b', 'conv-a')
  assert.deepEqual(other.workbenches, {})
  assert.deepEqual(other.tabs, undefined)
})

test('legacy conversation directory imports the newest valid candidate and is removed', t => {
  const { store, root } = makeStore(t)
  const directory = join(root, 'conversation-workbenches')
  mkdirSync(directory, { recursive: true })
  const valid = join(directory, 'valid.json')
  const invalid = join(directory, 'invalid.json')
  writeFileSync(valid, JSON.stringify({ version: 2, workbenches: { c1: { schema: 'valid' } } }))
  writeFileSync(invalid, JSON.stringify({ version: 99, workbenches: { c2: { schema: 'invalid' } } }))
  const now = Date.now() / 1000
  utimesSync(valid, now - 20, now - 20)
  utimesSync(invalid, now, now)
  assert.equal(store.load('pane-a', 'conv-a').workbenches.c1.schema, 'valid')
  assert.equal(existsSync(directory), false)
})

test('same conversation keeps two panes isolated', t => {
  const { store, root } = makeStore(t)
  store.save({ workbenches: { c1: { schema: 'alpha' } }, tabs: [{ id: 'sql:1', name: 'A', sql: 'SELECT 1', target: { connectionId: 'c1', schema: 'alpha' } }] }, new Set(['c1']), 'pane-a', 'conv-a')
  store.save({ workbenches: { c1: { schema: 'beta' } }, tabs: [{ id: 'sql:2', name: 'B', sql: 'SELECT 2', target: { connectionId: 'c1', schema: 'beta' } }] }, new Set(['c1']), 'pane-b', 'conv-a')

  assert.equal(store.load('pane-a', 'conv-a').workbenches.c1.schema, 'alpha')
  assert.equal(store.load('pane-b', 'conv-a').workbenches.c1.schema, 'beta')
  assert.deepEqual(store.load('pane-a', 'conv-a').tabs.map(tab => tab.id), ['sql:1'])
  assert.deepEqual(store.load('pane-b', 'conv-a').tabs.map(tab => tab.id), ['sql:2'])
  // 同一会话的 AI 文档不按页签拆分。
  assert.equal(JSON.parse(readFileSync(conversationPath(root, 'conv-a'), 'utf8')).version, 1)
})

test('closing a pane deletes its file and late writes are rejected', t => {
  const { store, root } = makeStore(t)
  store.save({ workbenches: { c1: { schema: 'shop' } } }, new Set(['c1']), 'pane-a', 'conv-a')
  const path = panePath(root, 'pane-a')
  assert.equal(existsSync(path), true)
  store.destroyPane('pane-a')
  assert.equal(existsSync(path), false)
  assert.throws(() => store.save({ workbenches: { c1: { schema: 'late' } } }, new Set(['c1']), 'pane-a', 'conv-a'), /页签记录不存在/)
  assert.equal(existsSync(path), false)
  // 重新打开是空页签。
  assert.deepEqual(store.load('pane-a', 'conv-a').workbenches, {})
})

test('pane records reject conversationId anywhere in the record', t => {
  const { store, root } = makeStore(t)
  assert.throws(
    () => store.save({ workbenches: { c1: { schema: 'shop', conversationId: 'leak' } } }, new Set(['c1']), 'pane-a', 'conv-a'),
    /会话身份/,
  )
  assert.equal(existsSync(panePath(root, 'pane-a')), false)

  // 磁盘上已有的脏记录读取时按整条丢弃，不会把会话身份带进内存。
  mkdirSync(join(root, 'panes'), { recursive: true })
  writeFileSync(panePath(root, 'pane-b'), JSON.stringify({ version: 1, workbenches: { c1: { schema: 'shop', sessionId: 'leak' } } }))
  assert.deepEqual(store.load('pane-b', 'conv-a').workbenches, {})
})

test('conversation deletion clears AI data but leaves panes and connections alone', t => {
  const { store, root } = makeStore(t)
  const document = { sourceId: 'mysql', text: 'SELECT 1', context: { schema: 'app' }, revision: 1, controller: 'ai' }
  store.save({ workbenches: { c1: { schema: 'shop', aiDocument: document } } }, new Set(['c1']), 'pane-a', 'conv-a')
  assert.equal(existsSync(panePath(root, 'pane-a')), true)
  assert.equal(existsSync(conversationPath(root, 'conv-a')), true)

  store.releaseConversation('conv-a')
  assert.equal(existsSync(panePath(root, 'pane-a')), true)
  assert.equal(existsSync(conversationPath(root, 'conv-a')), false)
  const loaded = store.load('pane-a', 'conv-a')
  assert.equal(loaded.workbenches.c1.schema, 'shop')
  assert.equal(loaded.workbenches.c1.aiDocument, undefined)
})

test('Redis AI document keeps ordinary text but never writes known credentials', t => {
  const { store, root } = makeStore(t)
  const base = { sourceId: 'redis', context: { database: '0' }, controller: 'user', revision: 2 }
  store.save({ workbenches: { 'conn-1': { aiDocument: { ...base, text: 'AUTH user secret' } } } }, new Set(['conn-1']), 'pane-a', 'conv-a')
  const path = conversationPath(root, 'conv-a')
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).documents['conn-1'].text, '')
  assert.equal(store.load('pane-a', 'conv-a').workbenches['conn-1'].aiDocument.text, 'AUTH user secret')
  store.save({ workbenches: { 'conn-1': { aiDocument: { ...base, text: 'GET customer:1' } } } }, new Set(['conn-1']), 'pane-a', 'conv-a')
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).documents['conn-1'].text, 'GET customer:1')
})
