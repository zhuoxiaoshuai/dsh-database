import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConversationAiStore, conversationFileName } from '../src/host/conversation-ai-store.ts'
import { ExecutionDocumentService } from '../src/host/execution-document-service.ts'
import { ConnectionWorkspaceProjection } from '../src/host/connection-workspace-projection.ts'
import { PaneStore } from '../src/host/pane-store.ts'
import { temporaryDirectory } from './helpers.mjs'

const binding = { id: 'c1', name: 'c1', dialect: 'mysql', database: 'app', environment: 'sit', version: '', live: true }
const document = (overrides = {}) => ({ sourceId: 'mysql', text: 'select 1', context: { schema: 'app' }, revision: 1, controller: 'ai', ...overrides })

/** 文档服务的最小端口：工作区布局是内存对象，会话文档落真实临时目录。 */
function fixture(t) {
  const root = temporaryDirectory(t, 'conversation-ai-doc-')
  const store = new ConversationAiStore(root)
  const layout = { workbenches: {} }
  const changes = []
  let saves = 0
  const service = new ExecutionDocumentService({
    binding: () => binding,
    layout: () => structuredClone(layout),
    save: next => { saves += 1; layout.workbenches = next.workbenches },
    changed: (id, value) => changes.push({ id, document: value }),
    conversations: store,
  })
  return { service, store, layout, changes, root, saves: () => saves }
}

const conversationPath = (root, conversationId) => join(root, 'conversations', conversationFileName(conversationId))

/* ---------------- 会话隔离 ---------------- */

test('CD-1 同一条连接的两个会话各写各的文档，互不覆盖', t => {
  const f = fixture(t)
  const first = f.service.update('c1', 'select 1', 'ai', 1, undefined, undefined, 'conv-a')
  assert.equal(first.revision, 2)
  const second = f.service.update('c1', 'select 2', 'ai', 1, undefined, undefined, 'conv-b')
  assert.equal(second.revision, 2, '另一个会话从自己的 revision 起算')

  assert.equal(f.service.read('c1', undefined, 'conv-a').text, 'select 1')
  assert.equal(f.service.read('c1', undefined, 'conv-b').text, 'select 2')
  assert.equal(f.store.read('conv-a').aiDocument.text, 'select 1')
  assert.equal(f.store.read('conv-b').aiDocument.text, 'select 2')
})

test('CD-2 会话路径下工作区布局不再新增 aiDocument', t => {
  const f = fixture(t)
  f.service.update('c1', 'select 9', 'ai', 1, undefined, undefined, 'conv-a')
  assert.equal(f.layout.workbenches.c1, undefined, '工作区布局没有被会话文档写入')
  const disk = readFileSync(conversationPath(f.root, 'conv-a'), 'utf8')
  assert.equal(disk.includes('conversationId'), true, '会话文件里记录 conversationId')
  assert.equal(/queryTabs|activeTabId|visibleSchemas/.test(disk), false, '会话文件不保存页签字段')
})

/* ---------------- 迁移 ---------------- */

test('CD-3 首次读写把工作区里的旧 aiDocument 迁进会话文件，并清掉工作区副本', t => {
  const f = fixture(t)
  f.layout.workbenches.c1 = { aiDocument: document({ text: 'select legacy', revision: 5 }) }

  const read = f.service.read('c1', undefined, 'conv-a')
  assert.equal(read.text, 'select legacy', '迁移输入就是工作区里的旧文档')
  assert.equal(read.revision, 5)
  assert.equal(f.store.read('conv-a').aiDocument.text, 'select legacy')
  assert.equal(f.layout.workbenches.c1?.aiDocument, undefined, '一次性迁移后不再保留工作区副本')
  assert.equal(f.saves(), 1, '只清一次副本')

  // 第二次读不再触发迁移，也不会把副本写回去。
  assert.equal(f.service.read('c1', undefined, 'conv-a').text, 'select legacy')
  assert.equal(f.saves(), 1)
  // 别的会话不会白拿这条连接的旧文档。
  assert.equal(f.service.read('c1', undefined, 'conv-b').text, '')
})

test('CD-4 会话文档方言与当前连接不符时按「无权威文档」处理，不拿别的方言文档', t => {
  const f = fixture(t)
  f.store.writeDocument('conv-a', { sourceId: 'redis', text: 'GET k', context: { database: '0' }, revision: 6, controller: 'ai' })
  f.layout.workbenches.c1 = { aiDocument: document({ text: 'select legacy', revision: 5 }) }

  const read = f.service.read('c1', undefined, 'conv-a')
  assert.equal(read.sourceId, 'mysql')
  assert.equal(read.text, '', '不返回 redis 文档')
  assert.equal(read.revision, 1)
  assert.equal(f.layout.workbenches.c1.aiDocument.text, 'select legacy', '已有别的方言文档时不抢工作区副本')
})

/* ---------------- 无 conversationId：现状不变 ---------------- */

test('CD-5 不传 conversationId 时仍读写工作区布局，不碰 conversations 目录', t => {
  const f = fixture(t)
  const updated = f.service.update('c1', 'select workspace', 'ai', 1)
  assert.equal(updated.revision, 2)
  assert.equal(f.layout.workbenches.c1.aiDocument.text, 'select workspace')
  assert.equal(f.service.read('c1').text, 'select workspace')
  assert.equal(f.store.read('conv-a'), undefined)
  assert.equal(existsSync(join(f.root, 'conversations')), false, '窗口/老客户端路径不建会话文件')
})

/* ---------------- revision 与控制权语义 ---------------- */

test('CD-6 会话文档的 revision 与接管语义与工作区文档完全一致', t => {
  const f = fixture(t)
  const base = f.service.read('c1', undefined, 'conv-a')
  assert.equal(base.revision, 1)
  assert.throws(() => f.service.update('c1', 'select x', 'ai', 9, undefined, undefined, 'conv-a'), /已变化/)
  const taken = f.service.control('c1', 'user', 'user-takeover', undefined, 1, 'conv-a')
  assert.equal(taken.controller, 'user')
  assert.equal(taken.revision, 2)
  assert.throws(() => f.service.update('c1', 'select y', 'ai', 2, undefined, undefined, 'conv-a'), /接管/)
  const edited = f.service.update('c1', 'select z', 'user', 2, undefined, undefined, 'conv-a')
  assert.equal(edited.revision, 3)
  assert.equal(f.service.read('c1', undefined, 'conv-a').text, 'select z')
  // 同一份文档重复提交不再推进 revision。
  assert.equal(f.service.update('c1', 'select z', 'user', 3, undefined, undefined, 'conv-a').revision, 3)
})

/* ---------------- 快照回填 ---------------- */

function snapshotFixture(t) {
  const f = fixture(t)
  const rows = new Map([['c1', { id: 'c1' }], ['c2', { id: 'c2' }]])
  const layout = { workbenches: { c1: { aiDocument: document({ text: 'select workspace', revision: 2 }) } } }
  const projection = new ConnectionWorkspaceProjection({
    closed: () => false,
    ensure: () => rows,
    layout: () => layout,
    bump: () => {},
    panes: new PaneStore(f.root),
    entry: () => undefined,
    liveConnection: () => undefined,
    project: (row, source) => ({
      id: row.id, name: row.id, dialect: row.id === 'c2' ? 'postgresql' : 'mysql', database: 'db',
      version: '', environment: 'sit', live: true,
      workbench: source.workbenches[row.id] ? { ...source.workbenches[row.id] } : {},
    }),
    executions: undefined,
    conversations: { save() {} },
    conversationDocument: conversationId => f.store.read(conversationId)?.aiDocument,
    folders: [],
    passwordStorage: false,
    revision: 1,
    structureRevision: 1,
    getLastActiveId: () => undefined,
    commit() {},
  })
  return { ...f, projection, layout }
}

test('CD-7 快照带 conversationId 时 aiDocument 来自会话文件；不带时保持现状', t => {
  const f = snapshotFixture(t)
  f.store.writeDocument('conv-a', document({ text: 'select conversation', revision: 4 }))

  const scoped = f.projection.snapshot(true, undefined, 'conv-a')
  assert.equal(scoped.connections.find(row => row.id === 'c1').workbench.aiDocument.text, 'select conversation')
  assert.equal(scoped.connections.find(row => row.id === 'c1').workbench.aiDocument.revision, 4)
  assert.equal(scoped.connections.find(row => row.id === 'c2').workbench.aiDocument, undefined, '方言不一致的连接不回填')
  assert.equal(f.layout.workbenches.c1.aiDocument.text, 'select workspace', '快照不回写工作区布局')

  const legacy = f.projection.snapshot(true)
  assert.equal(legacy.connections.find(row => row.id === 'c1').workbench.aiDocument.text, 'select workspace')

  // 会话没有文档时，快照不回填工作区副本。
  const empty = f.projection.snapshot(true, undefined, 'conv-empty')
  assert.equal(empty.connections.find(row => row.id === 'c1').workbench.aiDocument, undefined)
})

test('CD-8 页签摘要的文档版本按会话文档算（草稿落后判断跟着走）', t => {
  const f = snapshotFixture(t)
  f.store.writeDocument('conv-a', document({ revision: 7 }))
  f.projection.activate('c1', 'pane-a')
  f.projection.savePaneDraft('pane-a', { text: 'select draft', revision: 3, baseRevision: 3, connectionGeneration: 'g-1' })

  const scoped = f.projection.snapshot(true, 'pane-a', 'conv-a')
  assert.equal(scoped.pane.documentRevision, 7, '会话文档 revision 才是页签草稿的比较基准')
  assert.equal(scoped.pane.draftBehind, true)
  const legacy = f.projection.snapshot(true, 'pane-a')
  assert.equal(legacy.pane.documentRevision, 2, '不带会话 id 时仍看工作区布局')
})
