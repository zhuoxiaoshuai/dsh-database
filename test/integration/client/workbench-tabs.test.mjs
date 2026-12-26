import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  applyVisibleOrder,
  defaultQueryTabName,
  migrateLegacyWorkbenchTabs,
  nextConnectionTabSequence,
  nextQueryTabName,
  nextTabSequence,
  queryTabDisplayName,
  resolveTabTarget,
  sanitizeWorkbenchTabs,
  tabRunIdentity,
  WORKBENCH_TAB_MAX,
} from '../../../src/shared/workbench-tabs.ts'
import { ConversationWorkbenchStore } from '../../../src/host/conversation-workbench-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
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

test('T-5 往返: 裁剪后的页签保持顺序与绑定，并补齐序号', () => {
  const tabs = [
    { id: 'sql:1', name: '按月汇总', sql: 'SELECT 1', target: { connectionId: 'c1', schema: 'shop' }, binding: { entryId: 'kb-1', version: 3, title: '汇总' } },
    { id: 'sql:2', name: 'B', sql: 'SELECT 2', target: { connectionId: 'c2', schema: '' } },
  ]
  assert.deepEqual(sanitizeWorkbenchTabs(tabs), tabs.map((tab, index) => ({ ...tab, sequence: index + 1 })))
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
    { id: 'sql:1', name: 'A', sql: 'SELECT 1', target: { connectionId: 'c1', schema: 'shop' }, sequence: 1 },
    { id: 'sql:2', name: 'B', sql: 'SELECT 2', target: { connectionId: 'c2', schema: 'APP' }, sequence: 2 },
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

test('T-10 默认命名: should 用连接名缩写加编号 when 新建查询页签', () => {
  // Arrange + Act + Assert：不同连接的默认名必须带上各自缩写，避免页签头全部同名。
  assert.equal(defaultQueryTabName('订单库', 1), '订单库 1')
  assert.equal(defaultQueryTabName('账单库', 2), '账单库 2')
  assert.notEqual(defaultQueryTabName('订单库', 1), defaultQueryTabName('账单库', 1))
})

test('T-10b 默认命名: should 只取首个片段 when 连接名带分隔符', () => {
  // Arrange：自动生成的连接名形如「MySQL · 主机:端口」。
  const autoName = 'MySQL · 10.0.0.1:3306'
  // Act + Assert
  assert.equal(defaultQueryTabName(autoName, 3), 'MySQL 3')
  assert.equal(defaultQueryTabName('  · 订单库 ', 1), '订单库 1')
})

test('T-10c 默认命名: should 回退 SQL 且序号至少为 1 when 连接名为空或序号非法', () => {
  assert.equal(defaultQueryTabName('', 1), 'SQL 1')
  assert.equal(defaultQueryTabName('   ', 2), 'SQL 2')
  assert.equal(defaultQueryTabName(undefined, 1), 'SQL 1')
  assert.equal(defaultQueryTabName('订单库', 0), '订单库 1')
  assert.equal(defaultQueryTabName('订单库', Number.NaN), '订单库 1')
})

test('T-10d 默认命名: should 按码点截断过长缩写 when 连接名首片段超过上限', () => {
  // PostgreSQLProduction 的首片段超过 8 个字符，截断后仍保留可辨识前缀。
  assert.equal(defaultQueryTabName('PostgreSQLProduction', 4), 'PostgreS 4')
  // 中文按码点截断，不出现半个代理对。
  assert.equal(defaultQueryTabName('一二三四五六七八九十', 5), '一二三四五六七八 5')
})

test('T-10e 默认命名: should 跳过同名页签 when 重挂后序号重置', () => {
  const cases = [
    { name: '无重名时直接用当前序号', existing: [], sequence: 2, expected: { name: '订单库 2', nextSequence: 3 } },
    { name: '撞上已恢复的页签时顺延', existing: ['订单库 2', '订单库 3'], sequence: 2, expected: { name: '订单库 4', nextSequence: 5 } },
    { name: '只跳过首片段相同的同名项', existing: ['账单库 1'], sequence: 1, expected: { name: '订单库 1', nextSequence: 2 } },
  ]
  for (const item of cases) {
    assert.deepEqual(nextQueryTabName('订单库', item.sequence, item.existing), item.expected, item.name)
  }
  assert.deepEqual(nextQueryTabName(undefined, 1, ['SQL 1']), { name: 'SQL 2', nextSequence: 3 })
})

test('T-11 序号补号: should 按存储顺序补 1..N when 旧数据全部缺失 sequence', () => {
  const rows = sanitizeWorkbenchTabs([
    { id: 'sql:1', target: { connectionId: 'c1', schema: 'shop' } },
    { id: 'sql:2', target: { connectionId: 'c1', schema: 'shop' } },
    { id: 'sql:3', target: { connectionId: 'c1', schema: 'shop' } },
  ])
  assert.deepEqual(rows.map(row => row.sequence), [1, 2, 3])
})

test('T-11b 序号补号: should 从已有最大值后顺延且不重复 when 部分页签已有序号', () => {
  const rows = sanitizeWorkbenchTabs([
    { id: 'sql:1', sequence: 5, target: { connectionId: 'c1', schema: 'shop' } },
    { id: 'sql:2', target: { connectionId: 'c1', schema: 'shop' } },
    { id: 'sql:3', sequence: 2, target: { connectionId: 'c1', schema: 'shop' } },
    { id: 'sql:4', target: { connectionId: 'c1', schema: 'shop' } },
  ])
  assert.deepEqual(rows.map(row => row.sequence), [5, 6, 2, 7])
})

test('T-11c 序号补号: should 丢弃非法值并重新补号 when sequence 为 0 或负数或小数', () => {
  const rows = sanitizeWorkbenchTabs([
    { id: 'sql:1', sequence: 0, target: { connectionId: 'c1', schema: 'shop' } },
    { id: 'sql:2', sequence: -3, target: { connectionId: 'c1', schema: 'shop' } },
    { id: 'sql:3', sequence: 1.5, target: { connectionId: 'c1', schema: 'shop' } },
    { id: 'sql:4', sequence: 4, target: { connectionId: 'c1', schema: 'shop' } },
  ])
  assert.deepEqual(rows.map(row => row.sequence), [5, 6, 7, 4])
})

test('T-12 新序号: should 返回最大值 + 1 when 有历史页签', () => {
  const tabs = [{ sequence: 3 }, { sequence: 7 }, { sequence: 5 }]
  assert.equal(nextTabSequence(tabs), 8)
  // 关闭页签不回收：最大号被关掉后仍取剩余最大值 + 1。
  assert.equal(nextTabSequence([{ sequence: 2 }, { sequence: 9 }]), 10)
})

test('T-12b 新序号: should 返回 1 when 没有历史页签', () => {
  assert.equal(nextTabSequence([]), 1)
  assert.equal(nextTabSequence([{}, { sequence: 0 }, { sequence: null }, { sequence: '3' }]), 1)
})

test('T-12c 新序号: should 连续递增 when 同一批次逐个新建', () => {
  const tabs = []
  for (let index = 0; index < 3; index+=1) tabs.push({ sequence: nextTabSequence(tabs) })
  assert.deepEqual(tabs.map(tab => tab.sequence), [1, 2, 3])
})

test('T-12e 新序号: 按同名连接分组取最后一位 + 1，删掉最大号后仍回到该号', () => {
  const names = new Map([['c1', 'MySQL'], ['c2', 'MySQL'], ['c3', 'PG']])
  const nameOf = id => names.get(id)
  const tabs = [
    { target: { connectionId: 'c1' }, sequence: 1 },
    { target: { connectionId: 'c3' }, sequence: 9 },
    { target: { connectionId: 'c2' }, sequence: 5 },
    { target: { connectionId: 'c1' }, sequence: 2 },
  ]
  // c1 与 c2 同名共享一组（最大 5），c3 的 9 不计入。
  assert.equal(nextConnectionTabSequence(tabs, { connectionId: 'c1', connectionName: 'MySQL' }, nameOf), 6)
  // 组内最后一位是 8：删掉 8 后再新建仍得到 8。
  const eight = Array.from({ length: 8 }, (_, index) => ({ target: { connectionId: 'c1' }, sequence: index + 1 }))
  assert.equal(nextConnectionTabSequence(eight, { connectionId: 'c1', connectionName: 'MySQL' }, nameOf), 9)
  assert.equal(nextConnectionTabSequence(eight.slice(0, 7), { connectionId: 'c1', connectionName: 'MySQL' }, nameOf), 8)
  // 删中间的空号不回收：1,2,4 -> 5。
  assert.equal(nextConnectionTabSequence([1, 2, 4].map(sequence => ({ target: { connectionId: 'c1' }, sequence })), { connectionId: 'c1', connectionName: 'MySQL' }, nameOf), 5)
  // 无历史组从 1 开始；连接名缺失时只按同一连接 id 分组。
  assert.equal(nextConnectionTabSequence([], { connectionId: 'c1', connectionName: 'MySQL' }, nameOf), 1)
  assert.equal(nextConnectionTabSequence(tabs, { connectionId: 'c4', connectionName: '' }, nameOf), 1)
})

test('T-12f 序号裁剪: 不同连接允许同号，同一连接内重复序号仍补号', () => {
  const rows = sanitizeWorkbenchTabs([
    { id: 'sql:1', target: { connectionId: 'c1', schema: 'shop' }, sequence: 1 },
    { id: 'sql:2', target: { connectionId: 'c2', schema: 'app' }, sequence: 1 },
    { id: 'sql:3', target: { connectionId: 'c1', schema: 'shop' }, sequence: 1 },
  ])
  assert.deepEqual(rows.map(row => row.sequence), [1, 1, 2])
})

test('T-12d 存储: should 保持显式序号 when 保存后重新读回', t => {
  const root = temporaryDirectory(t, 'wb-tabs-seq-')
  const store = new ConversationWorkbenchStore(root)
  store.save({
    workbenches: {},
    tabs: [
      { id: 'sql:a', name: 'A', sql: 'SELECT 1', target: { connectionId: 'c1', schema: 'shop' }, sequence: 7 },
      { id: 'sql:b', name: 'B', sql: 'SELECT 2', target: { connectionId: 'c1', schema: 'shop' }, sequence: 2 },
    ],
    activeTabId: 'sql:a',
  }, new Set(['c1']))
  assert.deepEqual(store.load().tabs?.map(tab => tab.sequence), [7, 2])
})

test('T-13 显示名: should 使用条目标题 when 查询已保存', () => {
  assert.equal(
    queryTabDisplayName({ name: 'MySQL 1', binding: { title: '月度销售汇总' } }, { connectionName: 'MySQL', schema: 'business' }),
    '月度销售汇总',
  )
  // 标题为空时回退页签内部名。
  assert.equal(queryTabDisplayName({ name: 'MySQL 1', binding: { title: '  ' } }, { connectionName: 'MySQL', schema: 'business' }), 'MySQL 1')
  assert.equal(queryTabDisplayName({ binding: {} }, { connectionName: 'MySQL' }), '未命名查询')
})

test('T-13b 显示名: should 显示连接名与库名 when 查询未保存', () => {
  assert.equal(queryTabDisplayName({ name: 'MySQL 1' }, { connectionName: 'MySQL', schema: 'business' }), 'MySQL · business')
  // 库为空只显示连接名。
  assert.equal(queryTabDisplayName({ name: 'MySQL 1' }, { connectionName: 'MySQL', schema: '' }), 'MySQL')
  assert.equal(queryTabDisplayName({ name: 'MySQL 1' }, { connectionName: 'MySQL', schema: '   ' }), 'MySQL')
  // 连接名与库名都为空时回退内部名。
  assert.equal(queryTabDisplayName({ name: 'MySQL 1' }, { connectionName: '', schema: '' }), 'MySQL 1')
  assert.equal(queryTabDisplayName({}, { connectionName: '', schema: '' }), '未命名查询')
})

test('T-13c 显示名: should 显示目标已删除 when 目标连接缺失', () => {
  assert.equal(queryTabDisplayName({ name: 'MySQL 1' }, undefined), '目标已删除')
  assert.equal(queryTabDisplayName({ name: 'MySQL 1', binding: { title: '月度销售汇总' } }, undefined), '目标已删除')
})

test('T-14 可见顺序: should 按新顺序回填可见页签 when 顺序变化', () => {
  // Arrange
  const tabs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  // Act
  const next = applyVisibleOrder(tabs, ['c', 'a', 'b'])
  // Assert
  assert.deepEqual(next.map(tab => tab.id), ['c', 'a', 'b'])
  assert.deepEqual(tabs.map(tab => tab.id), ['a', 'b', 'c'])
})

test('T-14b 可见顺序: should 保持不可见槽位不变 when 只重排部分页签', () => {
  const tabs = [{ id: 'a' }, { id: 'x' }, { id: 'b' }, { id: 'y' }, { id: 'c' }]
  const next = applyVisibleOrder(tabs, ['c', 'b', 'a'])
  assert.deepEqual(next.map(tab => tab.id), ['c', 'x', 'b', 'y', 'a'])
})

test('T-14c 可见顺序: should 原样返回 when orderedIds 长度不一致', () => {
  const tabs = [{ id: 'a' }, { id: 'b' }]
  const next = applyVisibleOrder(tabs, ['b', 'a', 'c'])
  assert.equal(next, tabs)
})

test('T-14d 可见顺序: should 原样返回 when 存在未知 id', () => {
  const tabs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  const next = applyVisibleOrder(tabs, ['c', 'ghost', 'a'])
  assert.equal(next, tabs)
})


