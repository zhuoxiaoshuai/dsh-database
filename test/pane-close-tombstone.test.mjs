import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PaneClosedError, PaneStore, paneFileName } from '../src/host/pane-store.ts'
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

/* ---------------- S-C9：关闭即落墓碑，重启后仍拒绝晚到写 ---------------- */

test('S-C9a 关闭页签后新进程仍按已关闭拒绝晚到写，不重建文件', t => {
  const root = temporaryDirectory(t, 'pane-close-restart-')
  const store = new PaneStore(root)
  store.ensure('tab-kill')
  store.update('tab-kill', { schema: 'app', queryTabs: [tab('sql:1', 'c1')] })
  store.remove('tab-kill')
  const path = panePath(root, 'tab-kill')
  assert.equal(existsSync(path), false, '关闭后记录文件必须已经不在')
  assert.equal(existsSync(join(root, 'pane-closed.json')), true, '关闭必须落墓碑，不能只记在内存')
  assert.deepEqual(paneFiles(root), [], '页签目录里不保留已关闭页签的文件')

  // 模拟杀进程后重载：新实例读到「没有这个页签」，晚到的写不能把它复活。
  const reloaded = new PaneStore(root)
  assert.equal(reloaded.read('tab-kill'), undefined)
  assert.throws(() => reloaded.update('tab-kill', { schema: 'late' }), PaneClosedError)
  assert.equal(existsSync(path), false, '重启后的晚到写不得重建文件')
})

test('S-C9b 启动过滤：墓碑还在而记录也还在时，加载阶段直接清掉该记录', t => {
  const root = temporaryDirectory(t, 'pane-close-filter-')
  const store = new PaneStore(root)
  store.ensure('tab-crash')
  store.update('tab-crash', { schema: 'app' })
  // 关闭写了墓碑，但删文件前进程被杀：磁盘上留下一份「已关闭」的记录。
  store.remove('tab-crash')
  const path = panePath(root, 'tab-crash')
  writeFileSync(path, JSON.stringify({ version: 1, paneId: 'tab-crash', queryTabs: [], updatedAt: '2026-12-16T00:00:00.000Z' }))

  const reloaded = new PaneStore(root)
  assert.equal(existsSync(path), false, '启动加载时必须按墓碑过滤掉残留记录')
  assert.equal(reloaded.read('tab-crash'), undefined)
  assert.throws(() => reloaded.update('tab-crash', { schema: 'late' }), PaneClosedError)
})

test('S-C9c 关闭后重开：清墓碑、建空记录，之后写入恢复正常', t => {
  const root = temporaryDirectory(t, 'pane-close-reopen-')
  const store = new PaneStore(root)
  store.ensure('tab-reopen')
  store.update('tab-reopen', { schema: 'app', queryTabs: [tab('sql:1', 'c1')] })
  store.remove('tab-reopen')

  const reopened = new PaneStore(root).ensure('tab-reopen')
  assert.equal(reopened.paneId, 'tab-reopen')
  assert.deepEqual(reopened.queryTabs, [], '重开即空页签，不恢复已关闭布局')
  const writable = new PaneStore(root)
  writable.update('tab-reopen', { schema: 'report' })
  assert.equal(writable.read('tab-reopen').schema, 'report')
})
