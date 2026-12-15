import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PaneStore, legacyPaneId, paneFileName } from '../src/host/pane-store.ts'
import { ConversationWorkbenchStore } from '../src/host/conversation-workbench-store.ts'
import { temporaryDirectory } from './helpers.mjs'

const tab = (id, connectionId, overrides = {}) => ({
  id,
  name: `SQL ${id}`,
  sql: 'select 1',
  target: { connectionId, schema: 'app' },
  sequence: 1,
  ...overrides,
})

const panePath = (root, paneId) => join(root, 'panes', paneFileName(paneId))

const paneFiles = root => {
  try { return readdirSync(join(root, 'panes')).filter(name => name.endsWith('.json')).sort() }
  catch { return [] }
}

function legacyDirectory(root) {
  const directory = join(root, 'conversation-workbenches')
  mkdirSync(directory, { recursive: true })
  return directory
}

test('M1a 每个旧会话文件导入一条遗留记录，成功后删旧目录，AI 文档不丢', t => {
  const root = temporaryDirectory(t, 'pane-migrate-')
  const directory = legacyDirectory(root)
  const older = join(directory, 'conv-a.json')
  const newer = join(directory, 'conv-b.json')
  writeFileSync(older, JSON.stringify({
    version: 2,
    lastActiveId: 'c1',
    workbenches: {
      c1: { schema: 'app', queryTabs: [tab('sql:a', 'c1')], activeTabId: 'sql:a' },
      c2: { schema: 'discarded' },
    },
  }))
  writeFileSync(newer, JSON.stringify({
    version: 3,
    lastActiveId: 'c2',
    activeTabId: 'sql:b',
    tabs: [tab('sql:b', 'c2', { sql: 'select 2' })],
    workbenches: { c2: { schema: 'report' } },
  }))
  const past = new Date(Date.now() - 60_000)
  utimesSync(older, past, past)

  const conversations = new ConversationWorkbenchStore(root)
  const store = new PaneStore(root)
  const report = store.importLegacy(() => conversations.load())

  assert.equal(report.failed, false)
  assert.equal(report.migrated, 2, '两个旧会话各导入一条遗留记录')
  assert.deepEqual(report.discarded, ['c2'], '同一文件里丢弃的连接要进迁移报告')
  assert.equal(existsSync(directory), false, '导入成功后旧目录必须删除')
  assert.equal(paneFiles(root).length, 2)

  const olderRecord = JSON.parse(readFileSync(panePath(root, legacyPaneId('conv-a.json', 'c1')), 'utf8'))
  assert.equal(olderRecord.adoptedBy, null, '遗留记录等第一次页签挂载认领')
  assert.equal(olderRecord.schema, 'app')
  assert.deepEqual(olderRecord.queryTabs.map(row => row.id), ['sql:a'])
  const newerRecord = JSON.parse(readFileSync(panePath(root, legacyPaneId('conv-b.json', 'c2')), 'utf8'))
  assert.equal(newerRecord.schema, 'report')
  assert.equal(newerRecord.activeTabId, 'sql:b')

  // 旧目录里只存在于最新文件的 AI 文档已经并进工作区布局，删目录不丢数据。
  assert.equal(existsSync(join(root, 'workspace-workbench.json')), true)
})

test('M1b 迁移失败保留原文件，且不留半迁移记录；修好后可重新导入', t => {
  const root = temporaryDirectory(t, 'pane-migrate-fail-')
  const directory = legacyDirectory(root)
  writeFileSync(join(directory, 'conv-ok.json'), JSON.stringify({ version: 2, workbenches: { c1: { schema: 'app' } } }))
  const broken = join(directory, 'conv-broken.json')
  writeFileSync(broken, JSON.stringify({ version: 99, workbenches: { c2: {} } }))

  const store = new PaneStore(root)
  const failed = store.importLegacy()
  assert.equal(failed.failed, true)
  assert.equal(failed.migrated, 0)
  assert.equal(store.storageDegraded, true, '迁移失败必须降级，不能静默')
  assert.deepEqual(paneFiles(root), [], '失败时已写入的遗留记录要回滚')
  assert.equal(existsSync(join(directory, 'conv-ok.json')), true, '失败保留原文件')
  assert.equal(existsSync(broken), true)

  writeFileSync(broken, JSON.stringify({ version: 2, workbenches: { c2: { schema: 'report' } } }))
  const retried = new PaneStore(root)
  const report = retried.importLegacy()
  assert.equal(report.failed, false)
  assert.equal(report.migrated, 2)
  assert.equal(existsSync(directory), false)
})

test('M1c 首次挂载认领唯一遗留记录：改写键不重复建记录，第二个页签拿空记录', t => {
  const root = temporaryDirectory(t, 'pane-adopt-')
  const directory = legacyDirectory(root)
  writeFileSync(join(directory, 'conv-a.json'), JSON.stringify({
    version: 2,
    lastActiveId: 'c1',
    workbenches: { c1: { schema: 'app', queryTabs: [tab('sql:a', 'c1')] } },
  }))
  const store = new PaneStore(root)
  assert.equal(store.importLegacy().migrated, 1)

  const adopted = store.ensure('pane-open')
  assert.equal(adopted.paneId, 'pane-open')
  assert.equal(adopted.adoptedBy, 'pane-open', '认领必须写回 adoptedBy')
  assert.equal(adopted.schema, 'app')
  assert.deepEqual(adopted.queryTabs.map(row => row.id), ['sql:a'])
  assert.equal(existsSync(panePath(root, legacyPaneId('conv-a.json', 'c1'))), false, '认领后遗留文件不能留着')
  assert.equal(paneFiles(root).length, 1, '认领只改名，不额外建记录')

  const again = new PaneStore(root).ensure('pane-open')
  assert.equal(again.adoptedBy, 'pane-open')
  assert.equal(paneFiles(root).length, 1, '重复认领不得重复建记录')

  const second = new PaneStore(root).ensure('pane-second')
  assert.deepEqual(second.queryTabs, [], '没有遗留记录时新页签是空布局')
  assert.equal(paneFiles(root).length, 2)
})

test('M1d 多条遗留记录取最新一条，其余在认领时删除', t => {
  const root = temporaryDirectory(t, 'pane-adopt-many-')
  const directory = legacyDirectory(root)
  const older = join(directory, 'conv-old.json')
  const newer = join(directory, 'conv-new.json')
  writeFileSync(older, JSON.stringify({ version: 3, workbenches: { c1: { schema: 'old' } } }))
  writeFileSync(newer, JSON.stringify({ version: 3, workbenches: { c2: { schema: 'new' } } }))
  const past = new Date(Date.now() - 60_000)
  utimesSync(older, past, past)

  const store = new PaneStore(root)
  assert.equal(store.importLegacy().migrated, 2)
  const adopted = store.ensure('pane-latest')
  assert.equal(adopted.schema, 'new', '多条遗留记录取最新那条')
  assert.equal(paneFiles(root).length, 1, '其余遗留记录在认领时删除')
})

test('M1e 启动收尾删除上一进程未认领的遗留记录', t => {
  const root = temporaryDirectory(t, 'pane-orphan-')
  const directory = legacyDirectory(root)
  writeFileSync(join(directory, 'conv-a.json'), JSON.stringify({ version: 2, workbenches: { c1: { schema: 'app' } } }))
  new PaneStore(root).importLegacy()
  assert.equal(paneFiles(root).length, 1)

  // 一个都没打开就重启：导入窗口结束，孤立遗留记录不得跨进程保留。
  const restarted = new PaneStore(root)
  restarted.importLegacy()
  assert.deepEqual(paneFiles(root), [])
})
