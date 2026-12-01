import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  migrateLegacyWorkbenchTabs,
  resolveTabTarget,
  sanitizeWorkbenchTabs,
  tabRunIdentity,
  WORKBENCH_TAB_MAX,
} from '../src/shared/workbench-tabs.ts'
import { ConversationWorkbenchStore } from '../src/host/conversation-workbench-store.ts'
import { temporaryDirectory } from './helpers.mjs'

/** 最小连接夹具：只带解析目标需要的字段。 */
function connection(overrides = {}) {
  return {
    id: 'c1', generation: 'g1', name: '订单库', dialect: 'mysql',
    environment: 'development', database: 'shop', version: '8.0', live: true,
    settings: { username: 'root' },
    ...overrides,
  }
}

const oracle = connection({
  id: 'c2', generation: 'g2', name: '账单库', dialect: 'oracle',
  database: 'ORCLPDB1', settings: { username: 'SYSTEM' },
})

test('T-1 ready: 命中连接，库为空时由方言兜底', () => {
  const hit = resolveTabTarget({ connectionId: 'c1', schema: 'report' }, [connection(), oracle])
  assert.equal(hit.status, 'ready')
  assert.equal(hit.connection.id, 'c1')
  assert.equal(hit.schema, 'report')

  const fallback = resolveTabTarget({ connectionId: 'c2', schema: '' }, [connection(), oracle])
  assert.equal(fallback.status, 'ready')
  // Oracle 的 database 是 Service Name，空目标只能落到登录用户。
  assert.equal(fallback.schema, 'SYSTEM')
})

test('T-2 offline: 连接存在但未连接，仍返回连接与库', () => {
  const hit = resolveTabTarget({ connectionId: 'c1', schema: 'report' }, [connection({ live: false })])
  assert.equal(hit.status, 'offline')
  assert.equal(hit.connection.name, '订单库')
  assert.equal(hit.schema, 'report')
})

test('T-3 missing: 连接已删除时不抛错', () => {
  const hit = resolveTabTarget({ connectionId: 'gone', schema: 'report' }, [connection()])
  assert.deepEqual(hit, { status: 'missing', connectionId: 'gone' })
})

test('T-4 迁移: 各连接页签合成工作区级列表，目标取原连接与原库', () => {
  const layout = {
    workbenches: {
      c1: { schema: 'shop', activeTabId: 'sql:1', queryTabs: [{ id: 'sql:1', name: 'A', sql: 'SELECT 1' }] },
      c2: { schema: 'APP', activeTabId: 'sql:2', queryTabs: [{ id: 'sql:2', name: 'B', sql: 'SELECT 2' }] },
    },
  }
  const migrated = migrateLegacyWorkbenchTabs(layout.workbenches, 'c2')
  assert.deepEqual(migrated.tabs.map(tab => tab.target), [
    { connectionId: 'c1', schema: 'shop' },
    { connectionId: 'c2', schema: 'APP' },
  ])
  assert.equal(migrated.activeTabId, 'sql:2')
  // 迁移后 workbench 不再持有页签，避免两套状态并存。
  assert.equal('queryTabs' in migrated.workbenches.c1, false)
  assert.equal('activeTabId' in migrated.workbenches.c1, false)
  assert.equal(migrated.workbenches.c1.schema, 'shop')
})

test('T-4b 迁移: 没有可用的 lastActiveId 时取第一个页签', () => {
  const migrated = migrateLegacyWorkbenchTabs({
    c1: { schema: 'shop', activeTabId: 'sql:1', queryTabs: [{ id: 'sql:1', name: 'A', sql: 'SELECT 1' }] },
  })
  assert.equal(migrated.activeTabId, 'sql:1')
})

test('T-5 往返: 裁剪后的页签保持顺序与绑定', () => {
  const tabs = [
    { id: 'sql:1', name: '按月汇总', sql: 'SELECT 1', target: { connectionId: 'c1', schema: 'shop' }, binding: { entryId: 'kb-1', version: 3, title: '汇总' } },
    { id: 'sql:2', name: 'B', sql: 'SELECT 2', target: { connectionId: 'c2', schema: '' } },
  ]
  assert.deepEqual(sanitizeWorkbenchTabs(tabs), tabs)
})

test('T-6 裁剪: 非法目标与超长字段被丢弃或截断', () => {
  const rows = sanitizeWorkbenchTabs([
    { id: 'sql:1', name: 'A', sql: 'SELECT 1' },                                     // 无目标
    { id: 'sql:2', sql: 'SELECT 2', target: { connectionId: '  ', schema: 'x' } },   // 空连接
    { id: 'sql:3', target: { connectionId: 'c1', schema: 'y'.repeat(400) } },        // 超长库名
    { id: 'sql:3', target: { connectionId: 'c2', schema: 'z' } },                    // 重复 id
    null,
  ])
  assert.deepEqual(rows.map(row => row.id), ['sql:3'])
  assert.equal(rows[0].name, '未命名查询')
  assert.equal(rows[0].sql, '')
  assert.equal(rows[0].target.connectionId, 'c1')
  assert.equal(rows[0].target.schema.length, 128)
})

test('T-6b 裁剪: 页签数量受上限约束', () => {
  const many = Array.from({ length: WORKBENCH_TAB_MAX + 5 }, (_, index) => ({
    id: `sql:${index}`, target: { connectionId: 'c1', schema: 'shop' },
  }))
  assert.equal(sanitizeWorkbenchTabs(many).length, WORKBENCH_TAB_MAX)
})

test('T-7 身份: 换连接或换库都产生新的执行身份', () => {
  const base = resolveTabTarget({ connectionId: 'c1', schema: 'shop' }, [connection(), oracle])
  const otherSchema = resolveTabTarget({ connectionId: 'c1', schema: 'report' }, [connection(), oracle])
  const otherConnection = resolveTabTarget({ connectionId: 'c2', schema: 'shop' }, [connection(), oracle])
  const same = resolveTabTarget({ connectionId: 'c1', schema: 'shop' }, [connection(), oracle])

  const id = tabRunIdentity('sql:1', base)
  assert.notEqual(id, tabRunIdentity('sql:1', otherSchema))
  assert.notEqual(id, tabRunIdentity('sql:1', otherConnection))
  assert.equal(id, tabRunIdentity('sql:1', same))
})

test('T-8 存储: v2 布局读成工作区级页签，保存后写 v3', t => {
  const root = temporaryDirectory(t, 'wb-tabs-')
  const path = join(root, 'workspace-workbench.json')
  writeFileSync(path, JSON.stringify({
    version: 2,
    workbenches: {
      c1: { schema: 'shop', activeTabId: 'sql:1', queryTabs: [{ id: 'sql:1', name: 'A', sql: 'SELECT 1' }] },
      c2: { schema: 'APP', queryTabs: [{ id: 'sql:2', name: 'B', sql: 'SELECT 2' }] },
    },
    lastActiveId: 'c1',
  }))
  const store = new ConversationWorkbenchStore(root)
  const loaded = store.load()
  assert.deepEqual(loaded.tabs, [
    { id: 'sql:1', name: 'A', sql: 'SELECT 1', target: { connectionId: 'c1', schema: 'shop' } },
    { id: 'sql:2', name: 'B', sql: 'SELECT 2', target: { connectionId: 'c2', schema: 'APP' } },
  ])
  assert.equal(loaded.activeTabId, 'sql:1')
  assert.equal('queryTabs' in loaded.workbenches.c1, false)

  store.save({ ...loaded, activeTabId: 'sql:2' }, new Set(['c1', 'c2']))
  const disk = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(disk.version, 3)
  assert.deepEqual(disk.tabs, loaded.tabs)
  assert.equal(disk.activeTabId, 'sql:2')
  // 迁移前留一份原文件，回滚只需放回。
  assert.equal(JSON.parse(readFileSync(`${path}.v2.bak`, 'utf8')).version, 2)
  // 过渡投影：旧读取路径仍能从 workbench.queryTabs 看到页签，单一真相是顶层 tabs。
  assert.deepEqual(disk.workbenches.c1.queryTabs, [{ id: 'sql:1', name: 'A', sql: 'SELECT 1' }])
})

test('T-9 存储: 连接被删除后指向它的页签仍保留', t => {
  const root = temporaryDirectory(t, 'wb-tabs-keep-')
  const path = join(root, 'workspace-workbench.json')
  const store = new ConversationWorkbenchStore(root)
  store.save({
    workbenches: {},
    tabs: [{ id: 'sql:1', name: 'A', sql: 'SELECT 1', target: { connectionId: 'gone', schema: 'shop' } }],
    activeTabId: 'sql:1',
  }, new Set(['gone']))
  assert.deepEqual(store.load().tabs?.[0]?.target, { connectionId: 'gone', schema: 'shop' })
  // 保存时 knownIds 不再包含该连接：页签正文不能跟着连接一起消失。
  store.save(store.load(), new Set([]))
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).tabs.length, 1)
})
