import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

import { closeFallbackId, mergeDefaultTabs } from '../src/client/workspace/source/navigation-policy.ts'
import { PaneClosedError, PaneStore, legacyPaneId, paneFileName } from '../src/host/pane-store.ts'
import { ConversationAiStore, conversationFileName } from '../src/host/conversation-ai-store.ts'
import { ExecutionStore } from '../src/host/execution-store.ts'
import { ConnectionWorkspaceProjection } from '../src/host/connection-workspace-projection.ts'
import { ConversationWorkbenchStore } from '../src/host/conversation-workbench-store.ts'
import { connectionBridge } from '../src/client/connection-bridge.ts'
import { createWorkspaceSync } from '../src/client/workspace/shell/workspace-sync.ts'
import { updateExecutionDocument } from '../src/shared/execution-document.ts'
import {
  executionDocumentBlocked, executionDocumentReducer, initialExecutionDocumentState, isDocumentConflict,
} from '../src/client/workspace/source/document-conflict.ts'
import { historyItemsForConnection } from '../src/shared/execution.ts'
import { draftSnapshotOf } from '../src/host/execution-draft-snapshot.ts'
import { removeResultFiles } from '../src/host/result-file.ts'
import { temporaryDirectory } from './helpers.mjs'

/**
 * 方案 §8 验收断言的执行化清单。
 * 来源：`方案文档/dsh-database-页签隔离与重新设计-2026-12-15.md` §8「验收」。
 *
 * 分两层：
 * - 守卫：§3/§4 已由纯函数承载的关闭语义（不复活、落点不串源、AI 不当落点），现在正向断言；
 * - §8 的 39 条断言：能落到真实代码的（`PaneStore` 落盘、`ConnectionWorkspaceProjection` 投影、
 *   `connectionBridge` 请求成形、`createWorkspaceSync` 轮询调度、`updateExecutionDocument` 文档修订）
 *   一律真跑；需要真实宿主 / 真实连接 / 真实 UI 渲染的（`tab.id` 稳定性、错误卡片、空态、boundary、
 *   断线广播、宿主重载、迁移认领）写成会真实失败的断言，失败消息写明缺什么。
 *
 * 没有 skip：本文件不产生「未执行」状态，红的就是当前实现不满足。
 */

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')

/** 最小内层查询页签：`sanitizeWorkbenchTabs` 会丢掉没有 target 的项。 */
const tab = (id, connectionId = 'c1', schema = 'app') => ({ id, name: `SQL ${id}`, sql: `select '${id}'`, target: { connectionId, schema }, sequence: 1 })

/** 页签记录 + 投影层的真实夹具：PaneStore 写真实临时目录，连接行与全局布局是内存对象。 */
function workspaceFixture(t) {
  const root = temporaryDirectory(t, 'pane-isolation-')
  const store = new PaneStore(root)
  /** 全局（遗留）工作区布局：页签写入不得改这里。 */
  const layout = { workbenches: { c1: { schema: 'legacy-c1' }, c2: {} } }
  const rows = new Map([
    ['c1', { id: 'c1', live: true }],
    ['c2', { id: 'c2', live: true }],
  ])
  const records = []
  const counters = { bumps: 0, saves: 0, commits: 0 }
  const projection = new ConnectionWorkspaceProjection({
    closed: () => false,
    ensure: () => rows,
    layout: () => layout,
    bump: () => { counters.bumps += 1 },
    panes: store,
    entry: () => undefined,
    liveConnection: id => (rows.get(id)?.live ? { id, live: true } : undefined),
    project: (row, view, executionRecords) => ({
      id: row.id,
      name: `连接 ${row.id}`,
      dialect: 'mysql',
      database: 'db',
      version: '8.0',
      environment: 'sit',
      live: !!row.live,
      workbench: view.workbenches[row.id] ? structuredClone(view.workbenches[row.id]) : {},
    }),
    executions: {
      recordsFor: id => records.filter(record => record.connectionId === id),
      recordsByConnection: () => new Map(),
    },
    conversations: { save() { counters.saves += 1 } },
    folders: [],
    passwordStorage: false,
    revision: 1,
    structureRevision: 1,
    getLastActiveId: () => undefined,
    commit: () => { counters.commits += 1 },
  })
  return { root, store, layout, rows, records, projection, counters, panesDir: join(root, 'panes') }
}

/** 截获 bridge 的真实 fetch：返回捕获到的 URL 与请求体（不伪造实现，只记录出站形状）。 */
function captureFetch(t, reply = () => ({})) {
  const calls = []
  const previous = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const call = { url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined }
    calls.push(call)
    const payload = reply(call)
    return new Response(JSON.stringify(payload === undefined ? {} : payload), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  t.after(() => { globalThis.fetch = previous })
  return calls
}

/** 页签文件内容（按 paneId 的哈希名读取）。 */
const paneFile = (panesDir, paneId) => JSON.parse(readFileSync(join(panesDir, paneFileName(paneId)), 'utf8'))
const paneFileText = (panesDir, paneId) => readFileSync(join(panesDir, paneFileName(paneId)), 'utf8')
/** 磁盘上的页签文件名（排好序，便于断言「只剩哪几条」）。 */
const paneFiles = root => {
  try { return readdirSync(join(root, 'panes')).filter(name => name.endsWith('.json')).sort() }
  catch { return [] }
}
/** 执行结果最小形态：`ExecutionStore.complete` 的 result 参数。 */
const queryResult = (value = 'value') => ({ columns: ['note'], rows: [[value]], truncated: false, elapsedMs: 1 })

/* ============================ 守卫：§3 / §4 的关闭语义 ============================ */

test('守卫 §4：无缺失时 mergeDefaultTabs 返回原引用，关闭后的重渲染不会再补回页签', () => {
  const tabs = [{ id: 'sql:1' }, { id: 'sql:2' }]
  assert.equal(mergeDefaultTabs(tabs, [{ id: 'sql:1' }]), tabs)
})

test('守卫 §4：mergeDefaultTabs 只追加缺失项，不覆盖、不删、不重排已有页签', () => {
  const tabs = [{ id: 'sql:2' }, { id: 'sql:1' }]
  const merged = mergeDefaultTabs(tabs, [{ id: 'sql:1' }, { id: 'home' }])
  assert.deepEqual(merged.map(tab => tab.id), ['sql:2', 'sql:1', 'home'])
})

test('守卫 §4：内层页签关闭后落点取右邻，末位取左邻，都没有回 fallback', () => {
  const tabs = [
    { id: 'a', ownerConnectionId: 'c1' },
    { id: 'b', ownerConnectionId: 'c1' },
    { id: 'c', ownerConnectionId: 'c1' }
  ]
  assert.equal(closeFallbackId(tabs, 'b', 'home'), 'c')
  assert.equal(closeFallbackId(tabs, 'c', 'home'), 'b')
  assert.equal(closeFallbackId([{ id: 'a', ownerConnectionId: 'c1' }], 'a', 'home'), 'home')
})

test('守卫 §4：落点不串到别的连接（无同源剩余页签时回 fallback）', () => {
  const tabs = [
    { id: 'a', ownerConnectionId: 'c1' },
    { id: 'b', ownerConnectionId: 'c2' }
  ]
  assert.equal(closeFallbackId(tabs, 'a', 'home'), 'home')
})

test('守卫 §4：还有工作现场页签时，AI 页签不当关闭落点', () => {
  const tabs = [
    { id: 'q1', ownerConnectionId: 'c1' },
    { id: 'ai', ownerConnectionId: 'c1', kind: 'ai' },
    { id: 'q2', ownerConnectionId: 'c1' }
  ]
  assert.equal(closeFallbackId(tabs, 'q2', 'home'), 'q1')
})

/* ============================ §8 身份与解耦 ============================ */

test('S-I1 打开页签并记录 tab.id｜布局请求带 paneId 且等于 tab.id，[data-pane] 一致；该请求与页签文件里都不含 conversationId', async t => {
  const calls = captureFetch(t)
  const bridge = connectionBridge('conv-9', {}, false, false, 'tab-7')
  await bridge.saveWorkbenchTabs({ tabs: [tab('sql:1')] })
  await bridge.activate('c1')
  await bridge.listWorkspace()
  assert.equal(calls.length, 3, '三次布局请求都应发出')
  for (const call of calls) {
    assert.match(call.url, /[?&]paneId=tab-7(&|$)/, `布局请求必须带 paneId=tab-7：${call.url}`)
    assert.equal(/conversationId/.test(call.url), false, `布局请求不得带 conversationId：${call.url}`)
  }
  assert.equal(calls[0].body.action, 'workbench-tabs')

  // 落盘侧：页签文件里没有任何会话键。
  const fixture = workspaceFixture(t)
  fixture.projection.saveWorkbenchTabs({ tabs: [tab('sql:1')], activeTabId: 'sql:1' }, 'tab-7')
  fixture.projection.savePaneDraft('tab-7', { text: 'select 1', revision: 3, baseRevision: 3, connectionGeneration: 'g-1' })
  assert.equal(/conversationId|sessionId/.test(paneFileText(fixture.panesDir, 'tab-7')), false, '页签文件不得出现会话键')

  // 渲染侧接线：paneId 与 data-pane 由源码承载。
  assert.match(source('../src/client/workspace/shell/database-workspace.tsx'), /data-pane=\{paneId\}/, '面板根节点必须输出 data-pane')
  assert.match(source('../src/client/index.tsx'), /paneId: tab\.id/, 'paneId 必须取宿主 tab.id')

  assert.fail('需真实宿主：tab.id 是否非空、跨重载/隐藏/重开是否稳定（方案 §2 的 V1–V6）未验证；本机无 DSH Desktop，'
    + '`paneId: tab.id` 只在源码层成立，`[data-pane]` 与请求 paneId 的实际取值无法在此环境断言')
})

test('S-I2 两个页签各选不同连接｜两者 paneId 不同，activeConnectionId 不互相改写', t => {
  const { projection, panesDir } = workspaceFixture(t)
  projection.activate('c1', 'pane-a')
  projection.activate('c2', 'pane-b')

  assert.equal(projection.snapshot(true, 'pane-a').lastActiveId, 'c1')
  assert.equal(projection.snapshot(true, 'pane-b').lastActiveId, 'c2')

  // 两个 paneId 落到不同文件，各自的激活连接只写自己那份。
  assert.notEqual(paneFileName('pane-a'), paneFileName('pane-b'))
  assert.equal(paneFile(panesDir, 'pane-a').connectionId, 'c1')
  assert.equal(paneFile(panesDir, 'pane-b').connectionId, 'c2')

  // 再改一次 a 的激活连接，b 的文件字节不变。
  const before = paneFileText(panesDir, 'pane-b')
  projection.activate('c2', 'pane-a')
  assert.equal(projection.snapshot(true, 'pane-a').lastActiveId, 'c2')
  assert.equal(projection.snapshot(true, 'pane-b').lastActiveId, 'c2')
  assert.equal(paneFileText(panesDir, 'pane-b'), before, '页签 A 的写入不得命中页签 B 的文件')
})

test('S-I3 页签 1 新建查询、改 schema｜页签 2 的 queryTabs / schema / 激活项不变', t => {
  const { projection } = workspaceFixture(t)
  projection.activate('c1', 'pane-b')
  projection.saveWorkbenchTabs({ tabs: [tab('sql:b')], activeTabId: 'sql:b' }, 'pane-b')
  const before = projection.snapshot(true, 'pane-b')

  projection.activate('c1', 'pane-a')
  projection.saveWorkbenchTabs({ tabs: [tab('sql:a1'), tab('sql:a2')], activeTabId: 'sql:a2' }, 'pane-a')
  projection.saveWorkbench('c1', { schema: 'report' }, 'pane-a')

  const after = projection.snapshot(true, 'pane-b')
  assert.deepEqual(after.tabs, before.tabs, '页签 2 的 queryTabs 不变')
  assert.equal(after.activeTabId, before.activeTabId, '页签 2 的激活内层页签不变')
  assert.equal(after.lastActiveId, 'c1')
  const c1 = after.connections.find(row => row.id === 'c1')
  assert.equal(c1.workbench.schema, 'legacy-c1', '页签 2 的 schema 仍是自己那份（连接行旧值），不被页签 1 改写')

  const a = projection.snapshot(true, 'pane-a')
  assert.deepEqual(a.tabs.map(row => row.id), ['sql:a1', 'sql:a2'])
  assert.equal(a.connections.find(row => row.id === 'c1').workbench.schema, 'report')
})

test('S-I4 页签 1 改可见库过滤｜页签 2 的可见库列表、schema、queryTabs 全不变，且没有全局广播；页签 1 重开后过滤仍是自己那份', t => {
  const { projection, layout, counters, root } = workspaceFixture(t)
  projection.activate('c1', 'pane-b')
  projection.saveWorkbenchTabs({ tabs: [tab('sql:b')] }, 'pane-b')
  projection.saveVisibleSchemas('c1', ['report'], 'pane-b')
  const before = projection.snapshot(true, 'pane-b')

  projection.activate('c1', 'pane-a')
  projection.saveVisibleSchemas('c1', ['app', 'audit'], 'pane-a')

  const after = projection.snapshot(true, 'pane-b')
  const beforeC1 = before.connections.find(row => row.id === 'c1').workbench
  const afterC1 = after.connections.find(row => row.id === 'c1').workbench
  assert.deepEqual(afterC1.visibleSchemas, beforeC1.visibleSchemas, '页签 2 的可见库列表不变')
  assert.deepEqual(afterC1.visibleSchemas, ['report'])
  assert.equal(afterC1.schema, beforeC1.schema)
  assert.deepEqual(after.tabs, before.tabs)

  // 无全局广播：bump / conversations.save 都没被调用，连接行上也没有过滤字段。
  assert.equal(counters.bumps, 0, '页签私有的过滤不得 bump 全局 revision')
  assert.equal(counters.saves, 0)
  assert.equal(layout.workbenches.c1.visibleSchemas, undefined, '可见库过滤不得落到全局连接行')

  // 页签 1 重开（新进程/新实例读盘）后仍是自己那份。
  assert.deepEqual(new PaneStore(root).read('pane-a').visibleSchemas, ['app', 'audit'])
  assert.deepEqual(new PaneStore(root).read('pane-b').visibleSchemas, ['report'])
})

test('S-I5 检查 panes/* 写入｜只命中自己的文件；跨 paneId 写入即失败', t => {
  const { store, panesDir } = workspaceFixture(t)
  store.ensure('pane-a')
  store.ensure('pane-b')
  store.update('pane-a', { connectionId: 'c1', queryTabs: [tab('sql:a')] })
  store.update('pane-b', { connectionId: 'c2', queryTabs: [tab('sql:b', 'c2')] })

  const files = readdirSync(panesDir).filter(name => name.endsWith('.json')).sort()
  assert.equal(files.length, 2, '两个页签只产生两个文件')
  for (const paneId of ['pane-a', 'pane-b']) {
    const record = paneFile(panesDir, paneId)
    assert.equal(record.paneId, paneId, '文件里的 paneId 与文件名哈希必须同源')
    assert.equal(paneFileName(record.paneId), `${createHash('sha256').update(paneId, 'utf8').digest('hex').slice(0, 32)}.json`)
  }

  // 写 a 不碰 b：内容与字节都不变。
  const bBefore = paneFileText(panesDir, 'pane-b')
  store.update('pane-a', { schema: 'audit' })
  assert.equal(paneFileText(panesDir, 'pane-b'), bBefore, '页签 A 的写入命中了页签 B 的文件')
  assert.equal(paneFile(panesDir, 'pane-a').schema, 'audit')
  assert.equal(paneFile(panesDir, 'pane-b').schema, undefined)
  // 「服务端日志出现跨 paneId 写入即失败」不可断言：PaneStore 的写入口只收一个 paneId，
  // 交叉写入在类型与实现上都不存在（不是「没发现」，是「写不进去」）。
})

test('S-I6 页签隐藏｜4s 轮询停止，无布局写请求，恢复可见后有一次 revision 对比', async t => {
  // 轮询侧：真实调度器，4s 空闲节拍在 stop() 之后不再触发。
  class FakeClock {
    time = 0
    #seq = 0
    #tasks = new Map()
    now() { return this.time }
    setTimeout(run, ms) { const id = ++this.#seq; this.#tasks.set(id, { at: this.time + ms, run }); return id }
    clearTimeout(id) { this.#tasks.delete(id) }
    async advance(ms) {
      const target = this.time + ms
      while (true) {
        let next
        for (const [id, task] of this.#tasks) if (task.at <= target && (!next || task.at < next.task.at)) next = { id, task }
        if (!next) break
        this.#tasks.delete(next.id)
        this.time = next.task.at
        next.task.run()
        await new Promise(resolve => setTimeout(resolve, 0))
      }
      this.time = target
    }
  }
  const clock = new FakeClock()
  let polls = 0
  let applied = 0
  let revision = 1
  const sync = createWorkspaceSync({
    clock,
    alive: () => true,
    mutation: () => 0,
    applySnapshot: () => { applied += 1 },
    applyReceipt: () => {},
    hasOperations: () => false,
    onError: () => {},
    isHidden: () => false,
    bridge: { listWorkspace: async () => { polls += 1; return { revision, connections: [] } } },
  })
  sync.start()
  await clock.advance(0)
  assert.equal(polls, 1)
  sync.stop()
  await clock.advance(12_000)
  assert.equal(polls, 1, '隐藏后 4s 轮询必须停止')

  // 恢复可见：一次 revision 对比（revision 未变则不重复应用）。
  sync.start()
  await clock.advance(0)
  assert.equal(polls, 2, '恢复可见后应重新对比 revision')
  assert.equal(applied, 2)
  sync.pollNow()
  await clock.advance(0)
  assert.equal(polls, 3, 'pollNow 只做一次对比')
  assert.equal(applied, 2, 'revision 未变不重复应用快照')

  // 写盘门禁：隐藏/关闭时布局写入在客户端就被拦下。
  const workspace = source('../src/client/workspace/shell/database-workspace.tsx')
  assert.match(workspace, /const canPersistLayout = useCallback\(\(\) => !paneClosed\.current && visibilityRef\.current !== false/)
  const saveTabsBody = workspace.slice(workspace.indexOf('const saveWorkbenchTabs = useCallback('), workspace.indexOf('const rememberActive = useCallback('))
  assert.match(saveTabsBody, /if \(!canPersistLayout\(\)\) return/, '隐藏/关闭后 saveWorkbenchTabs 必须直接返回')
  assert.match(workspace, /if \(visible === false\) \{ sync\?\.stop\(\); return \}/, 'visible=false 才停轮询')
})

test('S-I7 主视图 A→B→A｜页签不重挂载；树、schema、queryTabs、激活连接、激活内层页签全不变；除 AI Query 外无带 conversationId 的请求；无布局读写', async t => {
  const calls = captureFetch(t, call => (call.body?.action === 'workbench-tabs' ? { tabs: [] } : {}))
  const a = connectionBridge('conv-A', {}, false, false, 'tab-7')
  const b = connectionBridge('conv-B', {}, false, false, 'tab-7')
  await a.saveWorkbenchTabs({ tabs: [tab('sql:1')] })
  await b.saveWorkbenchTabs({ tabs: [tab('sql:1')] })
  assert.equal(calls[0].url, calls[1].url, '布局请求与会话无关：会话 A/B 的出站 URL 必须完全一致')
  assert.equal(/conversationId/.test(calls[0].url) || /conversationId/.test(calls[1].url), false)
  await a.executions('sql-knowledge-run', { input: {} }).catch(() => {})
  assert.match(calls.at(-1).url, /conversationId=conv-A/, 'AI/执行类调用仍带当前会话')

  // 宿主侧：页签状态不含会话维度，切会话改不动它。
  const { projection, panesDir } = workspaceFixture(t)
  projection.activate('c1', 'tab-7')
  projection.saveWorkbenchTabs({ tabs: [tab('sql:1')], activeTabId: 'sql:1' }, 'tab-7')
  const before = paneFileText(panesDir, 'tab-7')
  assert.equal(paneFileText(panesDir, 'tab-7'), before)

  assert.fail('需真实宿主：主视图 A→B→A 时页签是否重挂载、树/schema/queryTabs/激活项是否保持（组件实例级）无法在本环境断言；'
    + '另有一处静态证据指向「无布局读」不成立：database-workspace 的 bridge 依赖 conversationId，'
    + 'sync 的 effect 依赖 bridge，切会话会重建 bridge→重启轮询→多发一次 listWorkspace（布局读）')
})

test('S-I8 两个页签指向同一会话并用 AI Query｜布局互不影响；AI 文档与执行记录按会话共享；草稿独立，baseRevision 可不同', t => {
  const { projection, layout } = workspaceFixture(t)
  layout.workbenches.c1.aiDocument = { sourceId: 'mysql', text: 'select 1', context: { schema: 'app' }, revision: 9, controller: 'ai' }
  projection.activate('c1', 'pane-a')
  projection.activate('c1', 'pane-b')
  projection.saveWorkbenchTabs({ tabs: [tab('sql:a')] }, 'pane-a')
  projection.savePaneDraft('pane-a', { text: 'select 11', revision: 9, baseRevision: 7, connectionGeneration: 'g-1' })
  projection.savePaneDraft('pane-b', { text: 'select 22', revision: 9, baseRevision: 9, connectionGeneration: 'g-1' })

  const a = projection.snapshot(true, 'pane-a')
  const b = projection.snapshot(true, 'pane-b')
  assert.deepEqual(a.tabs.map(row => row.id), ['sql:a'])
  assert.equal(b.tabs, undefined, '页签 B 的布局不被页签 A 影响')
  // AI 文档按会话/连接共享：两个页签看到同一份文档修订。
  assert.equal(a.pane.documentRevision, 9)
  assert.equal(b.pane.documentRevision, 9)
  // 草稿独立，baseRevision 可以不同。
  assert.equal(a.pane.draft.baseRevision, 7)
  assert.equal(b.pane.draft.baseRevision, 9)
  assert.equal(a.pane.draftBehind, true)
  assert.equal(b.pane.draftBehind, false)
  assert.equal(a.pane.draft.text, 'select 11')
  assert.equal(b.pane.draft.text, 'select 22')
})

test('S-I9 无选中会话时打开页签｜浏览与只读查询可用，AI 入口置灰并提示，不出现空白', async t => {
  const calls = captureFetch(t)
  // 无会话：布局请求仍然只带 paneId，页签自持成立。
  const bridge = connectionBridge('', {}, false, false, 'pane-solo')
  await bridge.saveWorkbenchTabs({ tabs: [tab('sql:1')] })
  await bridge.activate('c1')
  for (const call of calls) {
    assert.match(call.url, /paneId=pane-solo/)
    assert.equal(/conversationId/.test(call.url), false)
  }
  // 宿主侧：不带会话也能读写页签记录。
  const { projection } = workspaceFixture(t)
  projection.saveWorkbenchTabs({ tabs: [tab('sql:1')] }, 'pane-solo')
  assert.equal(projection.snapshot(true, 'pane-solo').tabs.length, 1)

  assert.fail('需真实 UI：AI 入口置灰与「请先选择一个对话」提示未实现（src/client 内「请选择对话」「选择一个对话」命中 0 次），'
    + '无会话时面板是否空白未验证')
})

test('S-I10 静态检查落盘数据｜页签文件字段白名单里没有 conversationId/sessionId；conversations/<hash>.json 只含 AI 文档与默认连接指针；executions/* 只含执行数据', t => {
  const { projection, panesDir } = workspaceFixture(t)
  projection.activate('c1', 'pane-a')
  projection.savePaneDraft('pane-a', { text: 'select 1', revision: 4, baseRevision: 4, connectionGeneration: 'g-1' })
  const record = paneFile(panesDir, 'pane-a')
  assert.deepEqual(Object.keys(record).sort(), ['connectionId', 'draft', 'paneId', 'queryTabs', 'updatedAt', 'version'])
  assert.equal(/conversationId|sessionId/.test(paneFileText(panesDir, 'pane-a')), false)

  // L2 会话文件：设计要求的 conversations/<hash>.json 不存在；AI 文档与布局仍混在同一个文件里。
  const root = temporaryDirectory(t, 'conversation-split-')
  const store = new ConversationWorkbenchStore(root)
  store.save({
    workbenches: { c1: { schema: 'app', aiDocument: { sourceId: 'mysql', text: 'select 1', context: { schema: 'app' }, revision: 2, controller: 'ai' } } },
    tabs: [tab('sql:1')],
    activeTabId: 'sql:1',
    lastActiveId: 'c1',
  }, new Set(['c1']))
  assert.equal(existsSync(join(root, 'conversations')), false, '没有 conversations/ 目录（L2 未拆分）')
  const workspaceFile = JSON.parse(readFileSync(join(root, 'workspace-workbench.json'), 'utf8'))
  assert.equal(Array.isArray(workspaceFile.tabs), true, '布局（tabs）仍写在 workspace-workbench.json')
  assert.equal(workspaceFile.lastActiveId, 'c1', '激活连接指针仍写在同一个文件')
  assert.equal(workspaceFile.workbenches.c1.aiDocument.revision, 2, 'AI 文档也在同一个文件里')
  assert.deepEqual(workspaceFile.workbenches.c1.queryTabs.map(row => row.id), ['sql:1'], '同一份文件里还有按连接反写的布局投影')

  assert.fail('未实现：会话侧数据没有拆成 conversations/<hash>.json —— AI 文档、激活连接、tabs 与按连接的 queryTabs 投影仍同存于 workspace-workbench.json，'
    + '页签文件白名单这一半成立；executions/* 只含执行数据由 ExecutionStore 承担，本项未涉及')
})

/* ============================ §8 关闭与删除 ============================ */

test('S-C1 三个页签关中间那个｜其余两个布局、激活项、草稿不变；被关页签的 panes/* 文件不存在', t => {
  const { projection, panesDir, store } = workspaceFixture(t)
  for (const [paneId, connectionId, schema] of [['pane-1', 'c1', 'a1'], ['pane-2', 'c1', 'a2'], ['pane-3', 'c2', 'a3']]) {
    projection.activate(connectionId, paneId)
    projection.saveWorkbenchTabs({ tabs: [tab(`sql:${paneId}`, connectionId)], activeTabId: `sql:${paneId}` }, paneId)
    projection.saveWorkbench(connectionId, { schema }, paneId)
    projection.savePaneDraft(paneId, { text: `select '${paneId}'`, revision: 1, baseRevision: 1, connectionGeneration: 'g-1' })
  }
  const before1 = projection.snapshot(true, 'pane-1')
  const before3 = projection.snapshot(true, 'pane-3')

  projection.closePane('pane-2')

  assert.deepEqual(projection.snapshot(true, 'pane-1'), before1, '页签 1 的布局/激活项/草稿不变')
  assert.deepEqual(projection.snapshot(true, 'pane-3'), before3, '页签 3 的布局/激活项/草稿不变')
  assert.equal(existsSync(join(panesDir, paneFileName('pane-2'))), false, '被关页签的文件必须不存在')
  assert.equal(store.read('pane-2'), undefined)
  assert.throws(() => store.update('pane-2', { schema: 'late' }), PaneClosedError)
})

test('S-C2 关闭后立即重开｜新建空页签，旧布局、草稿、内层页签都不出现；不得认领到已关闭页签的数据，也不得显示相邻页签的 queryTabs', t => {
  const { projection, panesDir } = workspaceFixture(t)
  projection.activate('c2', 'pane-neighbor')
  projection.saveWorkbenchTabs({ tabs: [tab('sql:neighbor', 'c2')] }, 'pane-neighbor')

  projection.activate('c1', 'pane-x')
  projection.saveWorkbenchTabs({ tabs: [tab('sql:x')], activeTabId: 'sql:x' }, 'pane-x')
  projection.savePaneDraft('pane-x', { text: 'select old', revision: 2, baseRevision: 2, connectionGeneration: 'g-1' })
  projection.closePane('pane-x')

  // 重开 = 同一 paneId 的新记录（ensure 惰性建空布局）。
  const reopened = projection.snapshot(true, 'pane-x')
  assert.equal(reopened.tabs, undefined, '重开不得恢复旧布局')
  assert.equal(reopened.activeTabId, undefined)
  assert.equal(reopened.pane.draft, undefined, '重开不得恢复旧草稿')
  const record = paneFile(panesDir, 'pane-x')
  assert.deepEqual(record.queryTabs, [])
  assert.equal(Object.hasOwn(record, 'draft'), false)
  assert.equal(Object.hasOwn(record, 'adoptedBy'), false, '不得认领到已关闭页签的数据（adoptedBy 不出现）')
  assert.deepEqual(projection.snapshot(true, 'pane-neighbor').tabs.map(row => row.id), ['sql:neighbor'], '也不得显示相邻页签的 queryTabs')
})

test('S-C3 关闭时有未落盘改动｜挂起的 debounce 被取消，改动不落盘；关闭后没有针对该 paneId 的写请求，晚到的写被拒且不重建文件', t => {
  const { projection, store, panesDir } = workspaceFixture(t)
  projection.activate('c1', 'pane-y')
  projection.saveWorkbenchTabs({ tabs: [tab('sql:y')] }, 'pane-y')
  const path = join(panesDir, paneFileName('pane-y'))

  projection.closePane('pane-y')
  assert.equal(existsSync(path), false)
  assert.throws(() => projection.savePaneDraft('pane-y', { text: 'late', revision: 1, baseRevision: 1, connectionGeneration: 'g-1' }), PaneClosedError)
  assert.throws(() => projection.saveWorkbenchTabs({ tabs: [tab('sql:late')] }, 'pane-y'), PaneClosedError)
  assert.equal(existsSync(path), false, '晚到的写不得重建文件')
  assert.equal(store.read('pane-y'), undefined)

  // 客户端：关闭先立闭包标志（后续布局写丢弃）+ 卸载时清掉草稿 debounce（不做事后回写）。
  const workspace = source('../src/client/workspace/shell/database-workspace.tsx')
  assert.match(workspace, /paneClosed\.current = true/)
  assert.match(workspace, /closePaneRef\.current\(\)/)
  const bindings = source('../src/client/sql/workspace-bindings.tsx')
  assert.match(bindings, /return \(\) => window\.clearTimeout\(timer\)/, '卸载必须取消草稿 debounce')
  assert.equal(/return \(\) => \{\s*const patch = persistPatch\.current/.test(bindings), false, '卸载不得把布局写回（旧的无条件 flush 已删）')
})

test('S-C4 关闭最后一个页签｜连接仍 live（除非显式断开）；执行记录仍在；重开为空页签，不恢复布局', t => {
  const { projection, rows, counters, records } = workspaceFixture(t)
  records.push({ executionId: 'e-1', connectionId: 'c1' })
  projection.activate('c1', 'pane-last')
  projection.saveWorkbenchTabs({ tabs: [tab('sql:last')] }, 'pane-last')

  projection.closePane('pane-last')

  assert.equal(rows.get('c1').live, true, '关闭页签不得断开连接')
  assert.deepEqual(records.map(row => row.executionId), ['e-1'], '执行记录不随页签关闭消失')
  assert.equal(counters.bumps, 0, '关闭页签不广播全局 revision')
  assert.equal(counters.commits, 0, '关闭页签不改连接定义')
  const reopened = projection.snapshot(true, 'pane-last')
  assert.equal(reopened.tabs, undefined, '重开为空页签，不恢复布局')
})

test('S-C5 内层查询页签关闭（非末尾）｜激活右邻→左邻→home；closedDrafts 不再隐式复活；「最近关闭」需显式入口', () => {
  // 对照实现：`src/client/workspace/source/navigation-policy.ts` 的 `closeFallbackId(tabs, id, fallback)`
  // —— 右邻优先 → 无右邻取左邻 → 都没有回 fallback。
  // closedDrafts 隐式复活机制已删除：源码里不再有这个栈，也就没有「关掉又弹回来」的路径。
  const bindings = source('../src/client/sql/workspace-bindings.tsx')
  assert.equal(/closedDrafts/.test(bindings), false, 'closedDrafts 不得再存在')
  assert.equal(/closedDrafts/.test(source('../src/client/workspace/source/workspace-navigation.ts')), false)
  // 关闭落点在真实关闭路径上生效。
  assert.match(source('../src/client/workspace/source/workspace-navigation.ts'), /closeFallbackId\(tabsRef\.current, id, config\.current\?\.fallback \|\| ''\)/)

  const four = [tab('q1'), tab('q2'), tab('q3'), tab('q4')]
  assert.equal(closeFallbackId(four, 'q2', 'home'), 'q3', '关中间页签必须落右邻')
  assert.equal(closeFallbackId(four, 'q4', 'home'), 'q3', '关末尾页签没有右邻，必须落左邻')
  assert.equal(closeFallbackId([tab('q1')], 'q1', 'home'), 'home', '关唯一页签没有邻位，必须回 fallback')
})

test('S-C6 删除会话 A｜panes/* 文件与页签内容不变（哈希一致），页签继续可用；该会话的 conversations/<hash>.json、执行记录与结果文件被删；磁盘上不再有该会话 id 的残留键；连接列表不变；无归档目录', t => {
  // 对照实现：`src/host/execution-store.ts` 的 `purgeConversation(conversationId)`；
  // 页签侧必须一字节都不动（`src/host/pane-store.ts` 的 `PaneStore` 不参与会话清理）。
  const root = temporaryDirectory(t, 'pane-purge-')
  const panes = new PaneStore(root)
  panes.ensure('pane-keep')
  panes.update('pane-keep', { connectionId: 'c1', queryTabs: [tab('sql:keep')], activeTabId: 'sql:keep' })
  const panesDir = join(root, 'panes')
  const path = join(panesDir, paneFileName('pane-keep'))
  const before = readFileSync(path, 'utf8')
  const hash = createHash('sha256').update(before, 'utf8').digest('hex')

  const executions = new ExecutionStore(root)
  const first = executions.create({ conversationId: 'conv-a', operation: 'query' })
  executions.complete(first.executionId, 'succeeded', 'ok', queryResult('a'))
  const second = executions.create({ conversationId: 'conv-a', operation: 'query' })
  const other = executions.create({ conversationId: 'conv-b', operation: 'query' })
  executions.complete(other.executionId, 'succeeded', 'ok', queryResult('b'))
  assert.ok(executions.get(first.executionId, true).result, '前置：该会话的记录带着结果')

  assert.equal(executions.purgeConversation('conv-a'), 2, '该会话两条执行记录都要物理删除')
  assert.equal(executions.get(first.executionId), undefined)
  assert.equal(executions.get(second.executionId), undefined)
  assert.equal(executions.get(first.executionId, true), undefined, '结果缓存随记录一起删除')
  assert.ok(executions.get(other.executionId, true)?.result, '其它会话的执行记录与结果必须保留')
  const persisted = readFileSync(join(root, 'ai-executions.json'), 'utf8')
  assert.equal(persisted.includes(first.executionId), false, '磁盘上不能再留该会话的执行记录键')
  assert.equal(persisted.includes(other.executionId), true, '别的会话的执行记录仍在磁盘上')

  // 页签侧：字节与哈希都不变，页签继续可用。
  assert.equal(readFileSync(path, 'utf8'), before, '会话清理不得改写 panes/*')
  assert.equal(createHash('sha256').update(readFileSync(path, 'utf8'), 'utf8').digest('hex'), hash, 'panes/* 内容哈希不变')
  assert.deepEqual(panes.read('pane-keep').queryTabs.map(row => row.id), ['sql:keep'], '页签继续可用')
  assert.equal(executions.purgeConversation('conv-a'), 0, '重复清理幂等返回 0')

  // 接线：`api-session/removed` 先 releaseOwner 再 purgeConversation，且不碰页签与连接定义。
  // 0006 起局部变量叫 conversationId（= String(id)），断言两种写法都认。
  const register = source('../src/host/register.ts')
  const removed = register.slice(register.indexOf('api-session/removed'), register.indexOf('const registered = new Map'))
  assert.match(removed, /service\.releaseOwner\((?:id|conversationId)\)/, '会话移除必须先释放所有权')
  assert.match(removed, /service\.purgeConversation\((?:id|conversationId)\)/, '会话移除必须物理清理执行记录')
  assert.equal(/panes?\./.test(removed), false, '会话移除路径不得读写页签 store')
  assert.equal(/connections?\.(remove|delete)/.test(removed), false, '会话移除不得改连接定义')
  assert.equal(existsSync(join(panesDir, 'archive')), false, '无归档目录')

  // 结果 CSV 已由 0006 的 removeResultFiles 按 executionId 清理（会话工作区 cwd），
  // 本用例不重复造 fs/cwd；该行为在 test/conversation-purge.test.mjs 里真跑。
})

/** S-C6b 用的假宿主 fs：只实现 removeResultFiles 用到的方法，删除可注入失败。 */
function fakeResultFs(files, options = {}) {
  const target = path => ({ path: path.replace(/\/+$/, '') })
  return {
    async resolve(path, opts) {
      const base = typeof opts?.cwd === 'string' ? opts.cwd.replace(/\/+$/, '') : undefined
      return target(base ? `${base}/${path}` : path)
    },
    contains(parent, child) { return child.path.startsWith(`${parent.path}/`) || child.path === parent.path },
    async listDir() { return [] },
    async stat(item) { return files.has(item.path) ? { type: 'file' } : undefined },
    async writeText() { return undefined },
    async deleteFile(item) {
      if (options.failDelete) { const error = new Error('EACCES: permission denied, unlink'); error.code = 'EACCES'; throw error }
      files.delete(item.path)
      return undefined
    }
  }
}

/** 造一个会话、其执行记录、以及落在会话工作区的结果文件；返回清理所需的入参。 */
function conversationWithResultFile(t, { failDelete = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 's-c6b-'))
  const executions = new ExecutionStore(root)
  t.after(async () => { await executions.dispose(); rmSync(root, { recursive: true, force: true }) })
  const row = executions.create({ conversationId: 'conv-c6b', connectionId: 'c1', operation: 'query' })
  const cwd = '/cwd'
  const csvPath = `${cwd}/.dsh/database-results/${row.executionId}.csv`
  const files = new Map([[csvPath, 'id,note\n1,x\n']])
  const fs = fakeResultFs(files, { failDelete })
  return { root, executions, row, cwd, csvPath, files, fs, executionIds: executions.executionIds('conv-c6b') }
}

/** `api-session/removed` 处理器原文：告警字段与降级标志都在这一段里。 */
function removedHandler() {
  const register = readFileSync(new URL('../src/host/register.ts', import.meta.url), 'utf8')
  return register.slice(register.indexOf("ctx.on('api-session/removed'"), register.indexOf('const registered = new Map'))
}

test('S-C6b-1 删除会话时结果文件清理失败｜删除本身完成（记录物理清掉，文件清理不抛）', async t => {
  const { executions, row, cwd, files, fs, executionIds } = conversationWithResultFile(t, { failDelete: true })
  const removed = executions.purgeConversation('conv-c6b')
  const outcome = await removeResultFiles({ fs, cwd, conversationId: 'conv-c6b', executionIds })

  assert.equal(removed, 1, '删除本身必须完成：执行记录被物理删掉')
  assert.equal(executions.get(row.executionId), undefined)
  assert.equal(outcome.failed.length, 1, '删不掉的执行项汇总到 failed，供告警定位')
  assert.equal(outcome.failed[0].executionId, row.executionId)
  assert.equal(outcome.removed, 0)
  assert.equal(files.has(`${cwd}/.dsh/database-results/${row.executionId}.csv`), true, '文件确实没被删掉（真发生了失败）')
})

test('S-C6b-2 删除会话时结果文件清理失败｜告警四字段齐（conversationId / executionId / path / reason）', async t => {
  const { cwd, fs, executionIds, row } = conversationWithResultFile(t, { failDelete: true })
  const outcome = await removeResultFiles({ fs, cwd, conversationId: 'conv-c6b', executionIds })
  const [failure] = outcome.failed
  assert.deepEqual(Object.keys(failure).sort(), ['conversationId', 'executionId', 'path', 'reason'], '失败项必须四字段齐')
  assert.equal(failure.conversationId, 'conv-c6b')
  assert.equal(failure.executionId, row.executionId)
  assert.equal(failure.path, `.dsh/database-results/${row.executionId}.csv`)
  assert.match(failure.reason, /EACCES/, 'reason 必须是真实失败原因')

  const block = removedHandler()
  assert.match(block, /console\.warn\(`\[database\] 会话 \$\{conversationId\} 结果文件清理失败/, '告警必须带 conversationId')
  assert.match(block, /\$\{file\.executionId\}/, '告警必须带失败的 executionId')
  assert.match(block, /\$\{file\.path\}/, '告警必须带结果文件路径 path')
  assert.match(block, /\$\{file\.reason\}/, '告警必须带失败原因 reason')
})

test('S-C6b-3 删除会话时结果文件清理失败｜storageDegraded 仍为 false', async t => {
  const { executions, cwd, fs, executionIds } = conversationWithResultFile(t, { failDelete: true })
  const outcome = await removeResultFiles({ fs, cwd, executionIds })
  assert.equal(outcome.failed.length, 1)

  assert.equal(executions.storageDegraded, false, '结果文件属会话工作区，不计入插件自有存储')
  const service = readFileSync(new URL('../src/host/connection-service.ts', import.meta.url), 'utf8')
  assert.match(service, /get storageDegraded\(\): boolean \{ return this\.conversations\.storageDegraded \|\| this\.panes\.storageDegraded \|\| this\.aiDocuments\.storageDegraded \}/,
    '降级标志只由会话布局、页签、会话 AI 文档三处或成，结果文件不进来')
  assert.equal(/removeResultFiles[\s\S]{0,600}storageDegraded/.test(removedHandler()), false, '文件清理失败不得置 storageDegraded')
})

test('S-C6b-4 删除会话时结果文件清理失败｜残留不回写 AI 文档', async t => {
  const { root, executions, row, cwd, csvPath, files, fs, executionIds } = conversationWithResultFile(t, { failDelete: true })
  executions.purgeConversation('conv-c6b')
  await removeResultFiles({ fs, cwd, executionIds })

  assert.equal(files.get(csvPath), 'id,note\n1,x\n', '残留就是会话工作区里那份 CSV，内容一字不动')
  assert.equal(existsSync(join(root, 'workspace-workbench.json')), false, '不得回写 AI 文档/布局')
  assert.equal(existsSync(join(root, 'conversations')), false, '不得新建会话文档')
  assert.equal(executions.get(row.executionId), undefined, 'AI 侧执行记录已删，没有把残留写回去')
})

test('S-C6b-5 会话清理持久化失败｜删除本身完成，storageDegraded=true，残留可定位、不回写 AI 文档', t => {
  // 对照实现：`src/host/execution-store.ts` 的 `purgeConversation` + `#persist`（sync 模式写失败即抛并置 storageDegraded）。
  const root = temporaryDirectory(t, 'pane-purge-fail-')
  const executions = new ExecutionStore(root)
  const row = executions.create({ conversationId: 'conv-fail', operation: 'query' })
  executions.complete(row.executionId, 'succeeded', 'ok', queryResult('f'))
  const before = readFileSync(join(root, 'ai-executions.json'), 'utf8')

  // 真实 IO 故障注入：目录去掉写权限，原子写的临时文件必然 EACCES（不用 mock、不改实现）。
  chmodSync(root, 0o555)
  t.after(() => { try { chmodSync(root, 0o755) } catch { /* 目录已清理 */ } })
  let failure
  try { executions.purgeConversation('conv-fail') } catch (error) { failure = error }
  chmodSync(root, 0o755)

  assert.ok(failure, '清理失败必须抛出，不能静默吞掉')
  assert.match(String(failure.code ?? failure.message), /EACCES|EPERM|EROFS|ENOSPC/, `故障注入应命中写权限错误：${failure.code ?? failure.message}`)
  assert.equal(executions.get(row.executionId), undefined, '删除本身完成：内存里的记录已经清掉')
  assert.equal(executions.storageDegraded, true, '持久化清理失败必须置 storageDegraded')
  assert.equal(readFileSync(join(root, 'ai-executions.json'), 'utf8'), before, '残留是上一份完整文件，没有被写坏')
  assert.equal(before.includes('conv-fail'), true, '残留按会话 id 可定位（文件里仍有该会话的记录）')
  assert.equal(existsSync(join(root, 'workspace-workbench.json')), false, '残留不得回写 AI 文档')

  // 诊断面：`src/host/connection-api.ts` 把 degraded 暴露到 snapshot。
  assert.match(source('../src/host/connection-api.ts'), /executionHistory: \{ degraded: executions\.storageDegraded/, '清理降级必须有可见信号')

  // 告警必须带会话 id，残留才能按会话定位。
  const register = source('../src/host/register.ts')
  const removed = register.slice(register.indexOf("ctx.on('api-session/removed'"), register.indexOf('const registered = new Map'))
  assert.match(removed, /console\.warn\([^)]*\$\{conversationId\}/, '清理失败告警必须带 conversationId')
})

test('S-C7 断开共享连接｜所有页签该连接 live=false，布局保留，提示「登录已断开」，不出现空白', t => {
  const { projection, rows, counters, panesDir } = workspaceFixture(t)
  for (const paneId of ['pane-p', 'pane-q']) {
    projection.activate('c1', paneId)
    projection.saveWorkbenchTabs({ tabs: [tab(`sql:${paneId}`)], activeTabId: `sql:${paneId}` }, paneId)
    projection.saveWorkbench('c1', { schema: 'app' }, paneId)
    projection.saveVisibleSchemas('c1', ['app'], paneId)
  }
  const beforeP = paneFileText(panesDir, 'pane-p')
  const beforeQ = paneFileText(panesDir, 'pane-q')

  rows.get('c1').live = false

  for (const paneId of ['pane-p', 'pane-q']) {
    const snapshot = projection.snapshot(true, paneId)
    const c1 = snapshot.connections.find(row => row.id === 'c1')
    assert.equal(c1.live, false, '该连接在所有页签里都是 live=false')
    assert.deepEqual(snapshot.tabs.map(row => row.id), [`sql:${paneId}`], '布局保留')
    assert.equal(c1.workbench.schema, 'app', 'schema 保留')
    assert.deepEqual(c1.workbench.visibleSchemas, ['app'], '可见库过滤保留')
  }
  assert.equal(paneFileText(panesDir, 'pane-p'), beforeP, '断线不得写页签记录')
  assert.equal(paneFileText(panesDir, 'pane-q'), beforeQ)
  assert.equal(counters.bumps, 0, '断线触发的呈现变化不 bump 页签侧 revision')

  assert.fail('需真实宿主：「登录已断开」提示与重连入口属 UI 渲染（src/client 内「登录已断开」命中 0 次），'
    + 'CONNECTION_CHANGED 广播下发与「不出现空白」未验证；已证该连接在所有页签 live=false 且布局一字不改')
})

test('S-C8 删除会话后重开页签｜布局正常恢复，AI Query 提示「请选择对话」，不空白、不回退默认布局', t => {
  const { projection, root } = workspaceFixture(t)
  projection.activate('c1', 'pane-r')
  projection.saveWorkbenchTabs({ tabs: [tab('sql:r')], activeTabId: 'sql:r' }, 'pane-r')
  projection.saveWorkbench('c1', { schema: 'report' }, 'pane-r')

  // 「重开」= 新进程读盘：布局真的从 panes/<hash>.json 恢复，与任何会话无关。
  const reopened = new ConnectionWorkspaceProjection({
    ...{
      closed: () => false,
      ensure: () => new Map([['c1', { id: 'c1', live: true }]]),
      layout: () => ({ workbenches: { c1: { schema: 'legacy-c1' } } }),
      bump: () => {},
      panes: new PaneStore(root),
      entry: () => undefined,
      liveConnection: () => undefined,
      project: (row, view) => ({ id: row.id, name: '连接 c1', dialect: 'mysql', database: 'db', version: '', environment: 'sit', live: true, workbench: view.workbenches[row.id] ? { ...view.workbenches[row.id] } : {} }),
      conversations: { save() {} },
      folders: [],
      passwordStorage: false,
      revision: 1,
      structureRevision: 1,
      getLastActiveId: () => undefined,
      commit: () => {},
    },
  })
  const snapshot = reopened.snapshot(true, 'pane-r')
  assert.deepEqual(snapshot.tabs.map(row => row.id), ['sql:r'], '布局完整恢复')
  assert.equal(snapshot.connections.find(row => row.id === 'c1').workbench.schema, 'report', '不回退默认布局')

  assert.fail('未实现/需真实 UI：AI Query 的「请选择对话」提示不存在（src/client 内命中 0 次），'
    + '删除会话后的入口降级与「不空白」需真实宿主；布局恢复本身已证成立')
})

test('S-C9 关闭页签后立刻杀进程再重载｜该页签不出现，panes/ 无对应文件；启动收尾不重建它，晚到的写被拒', t => {
  // 对照实现：`src/host/pane-store.ts` 的 `PaneStore.remove`（落墓碑）与 `#loadClosed` / `#filterClosedRecords`。
  const { projection, store, panesDir, root } = workspaceFixture(t)
  projection.activate('c1', 'pane-kill')
  projection.saveWorkbenchTabs({ tabs: [tab('sql:kill')] }, 'pane-kill')
  projection.closePane('pane-kill')
  const path = join(panesDir, paneFileName('pane-kill'))
  assert.equal(existsSync(path), false, '关闭后文件必须已经不在')
  assert.equal(existsSync(join(root, 'pane-closed.json')), true, '关闭必须落墓碑，不能只记在内存')

  // 重载（新进程，新的 PaneStore 实例）：读到「没有这个页签」，且启动过滤后磁盘上也没有这个文件。
  const reloaded = new PaneStore(root)
  assert.equal(reloaded.read('pane-kill'), undefined)
  assert.equal(existsSync(path), false, '新实例启动过滤后文件不存在')

  // 晚到的写：进程内（#closed）与重载后（#loadClosed 读回墓碑）都必须按「已关闭」拒绝，绝不重建文件。
  assert.throws(() => store.update('pane-kill', { schema: 'late' }), PaneClosedError)
  assert.throws(() => reloaded.update('pane-kill', { schema: 'late' }), PaneClosedError)
  assert.equal(existsSync(path), false, '重启后的晚到写不得重建已关闭页签的文件')
  assert.deepEqual(paneFiles(root), [], 'panes/ 里不保留已关闭页签的记录')
})

test('S-C10 页签 A 断开共享连接，页签 B 同时打开同一连接｜B 立即显示连接失效提示 + 重连入口；B 的布局、schema、queryTabs、草稿、可见库过滤一字不变；B 不自动换连接，也不触发布局写；重连后 B 恢复可执行', t => {
  const { projection, rows, panesDir, counters } = workspaceFixture(t)
  projection.activate('c1', 'pane-A')
  projection.activate('c1', 'pane-B')
  projection.saveWorkbenchTabs({ tabs: [tab('sql:B')], activeTabId: 'sql:B' }, 'pane-B')
  projection.saveWorkbench('c1', { schema: 'app' }, 'pane-B')
  projection.saveVisibleSchemas('c1', ['app', 'audit'], 'pane-B')
  projection.savePaneDraft('pane-B', { text: 'select B', revision: 6, baseRevision: 6, connectionGeneration: 'g-1' })
  const before = paneFileText(panesDir, 'pane-B')

  rows.get('c1').live = false

  const b = projection.snapshot(true, 'pane-B')
  const c1 = b.connections.find(row => row.id === 'c1')
  assert.deepEqual(b.tabs.map(row => row.id), ['sql:B'])
  assert.equal(b.activeTabId, 'sql:B')
  assert.equal(c1.workbench.schema, 'app')
  assert.deepEqual(c1.workbench.visibleSchemas, ['app', 'audit'])
  assert.equal(b.pane.draft.text, 'select B')
  assert.equal(b.lastActiveId, 'c1', 'B 不自动换连接')
  assert.equal(paneFileText(panesDir, 'pane-B'), before, 'B 不触发布局写')

  // 重连（live 恢复）后同一份布局仍然可用。
  rows.get('c1').live = true
  assert.equal(projection.snapshot(true, 'pane-B').connections.find(row => row.id === 'c1').live, true)
  assert.equal(paneFileText(panesDir, 'pane-B'), before)
  assert.equal(counters.bumps, 0)

  assert.fail('需真实宿主：CONNECTION_CHANGED 广播后「立即显示连接失效提示 + 重连入口」属 UI（文案与入口在 src/client 内不存在），'
    + 'B 侧的布局/草稿/过滤一字不变已证；「重连后恢复可执行」需要真实连接')
})

/* ============================ §8 状态与恢复 ============================ */

test('S-R1 断网打开页签｜错误卡片（状态码 + 重试 + 复制诊断），不是空态不是白屏', () => {
  const workspace = source('../src/client/workspace/shell/database-workspace.tsx')
  assert.match(workspace, /toastRef\.current\(error instanceof Error \? error\.message : '无法读取保存的数据库连接。'/, '证据：读失败只经 toast')
  assert.equal(/复制诊断/.test(workspace), false, '证据：没有「复制诊断」入口')
  assert.equal(/requestId/.test(workspace), false, '证据：诊断里没有 requestId')

  assert.fail('未实现：加载失败没有错误卡片（无状态码 / requestId / 重试 / 复制诊断），错误只经 db-toast 提示，'
    + '并与空态共用同一个 EmptyState 分支；「不是空态不是白屏」还需真实宿主断网验证')
})

test('S-R2 让 workspaceSources.get() 抛错｜仅该 source 区域显示「暂不可用」，左树与页签栏仍在，其它页签不受影响', () => {
  const shell = source('../src/client/workspace/shell/workbench-shell.tsx')
  assert.match(shell, /<RetainedWorkspaces scope=\{visibleScope\}/, '证据：source 渲染直接走 RetainedWorkspaces')
  assert.equal(/暂不可用/.test(shell), false, '证据：没有「暂不可用」降级区')
  assert.equal(/workspaceSources/.test(shell), false, '证据：设计里的 workspaceSources.get() 入口在当前实现里已被 contexts/RetainedWorkspaces 取代')

  assert.fail('需真实 UI：工作区级（source）boundary 不存在——渲染路径是 RetainedWorkspaces → buildContext，'
    + 'source 抛错会一路冒到面板级 WorkspaceErrorBoundary 把整块页签 body 换掉（左树与页签栏一起消失），'
    + '「暂不可用」文案与「其它页签不受影响」无法成立')
})

test('S-R3 让页签渲染抛错｜面板级 boundary 生效，诊断含 paneId 不含 SQL 正文', () => {
  const boundary = source('../src/client/workspace/parts/feedback/workspace-boundary.tsx')
  assert.match(boundary, /class WorkspaceErrorBoundary/, '面板级 boundary 必须存在')
  assert.match(boundary, /数据库工作台渲染失败：\$\{this\.state\.error\.message\}/, '证据：诊断只拼 error.message')
  assert.equal(/paneId/.test(boundary), false, '证据：诊断不含 paneId')

  assert.fail('断言不满足：面板级 boundary 存在，但诊断只有 `数据库工作台渲染失败：${error.message}`，'
    + '既不含 paneId、也没有按设计截断 64 字符，更不能保证不含 SQL 正文（error.message 可能带正文）；'
    + '「其它页签不受影响」需真实宿主验证')
})

test('S-R4 宿主重载｜按 paneId 恢复且不依赖会话；认领来源可解释；无跨页签串台、无会话参与的请求', () => {
  // 对照实现：`src/host/pane-store.ts` 的 `PaneStore.ensure` → `#adopt`（认领已落地，adoptedBy 是唯一来源标记）。
  const store = source('../src/host/pane-store.ts')
  assert.match(store, /adoptedBy/, '认领来源必须是记录上的 adoptedBy（实现已落地）')

  assert.fail('需真实宿主：panes/* 只按 paneId 存取（恢复不依赖会话，这一半成立），认领也会写回 adoptedBy；'
    + '但 tab.id 在宿主重载后是否稳定未验证（方案 §2 的 V1–V6），'
    + '「认领来源可解释」的 UI 提示与「无跨页签串台」的端到端路径都没有可执行断言')
})

test('S-R5 无任何连接｜空态 + 添加按钮，无错误文案', () => {
  const workspace = source('../src/client/workspace/shell/database-workspace.tsx')
  assert.match(workspace, /<EmptyState[^>]*title="选择或添加数据库连接"/, '空态文案与添加按钮必须存在')
  assert.match(workspace, /<Plus size=\{15\}\/>添加连接/)

  assert.fail('需真实 UI：空态渲染无法在无 DOM 环境断言；且该分支同时承担「读取失败」'
    + '（applySnapshot 失败也只有 toast + 同一个 EmptyState），设计要求的「空态不含错误文案 / 错误态不表现为空列表」在当前实现里分不开')
})

test('S-R6 visible 为 undefined｜轮询降频 10s，不销毁工作台，不判为隐藏', async t => {
  class FakeClock {
    time = 0
    #seq = 0
    #tasks = new Map()
    now() { return this.time }
    setTimeout(run, ms) { const id = ++this.#seq; this.#tasks.set(id, { at: this.time + ms, run }); return id }
    clearTimeout(id) { this.#tasks.delete(id) }
    async advance(ms) {
      const target = this.time + ms
      while (true) {
        let next
        for (const [id, task] of this.#tasks) if (task.at <= target && (!next || task.at < next.task.at)) next = { id, task }
        if (!next) break
        this.#tasks.delete(next.id)
        this.time = next.task.at
        next.task.run()
        await new Promise(resolve => setTimeout(resolve, 0))
      }
      this.time = target
    }
  }
  // 旧宿主：没有 tab.visible，客户端把空闲间隔调成 10s（而不是停轮询）。
  const clock = new FakeClock()
  let polls = 0
  let revision = 1
  const sync = createWorkspaceSync({
    clock,
    alive: () => true,
    mutation: () => 0,
    applySnapshot: () => {},
    applyReceipt: () => {},
    hasOperations: () => false,
    onError: () => {},
    isHidden: () => false,
    idleMs: () => 10_000,
    bridge: { listWorkspace: async () => { polls += 1; return { revision, connections: [] } } },
  })
  sync.start()
  await clock.advance(0)
  assert.equal(polls, 1)
  revision += 1
  await clock.advance(4_100)
  assert.equal(polls, 1, '4s 那一拍不该再拉')
  await clock.advance(6_000)
  assert.equal(polls, 2, '10s 那一拍应补一次')

  // 接线：只有 visible === false 才停轮询；undefined 走 idleMs=10s。
  const workspace = source('../src/client/workspace/shell/database-workspace.tsx')
  assert.match(workspace, /idleMs: \(\) => visibilityRef\.current === undefined \? IDLE_WITHOUT_VISIBILITY_MS : undefined/)
  assert.match(workspace, /const IDLE_WITHOUT_VISIBILITY_MS = 10_000/)
  assert.match(workspace, /if \(visible === false\) \{ sync\?\.stop\(\); return \}/)
  assert.equal(/if \(!visible\)/.test(workspace), false, 'undefined 不得被当作隐藏')
  // 组件默认值不再是 true：三态由宿主透传。
  assert.match(workspace, /function DatabaseWorkspace\(\{ conversationId, paneId, visible, preview = false/)
})

test('S-R7 重载后先删会话再开页签｜布局完整恢复，仅 AI 入口受影响', t => {
  const { projection, root } = workspaceFixture(t)
  projection.activate('c1', 'pane-reload')
  projection.saveWorkbenchTabs({ tabs: [tab('sql:reload')] }, 'pane-reload')
  // 恢复不依赖会话：页签记录里没有会话维度。
  assert.equal(/conversationId/.test(paneFileText(join(root, 'panes'), 'pane-reload')), false)
  assert.deepEqual(new PaneStore(root).read('pane-reload').queryTabs.map(row => row.id), ['sql:reload'])

  assert.fail('需真实宿主：执行记录已能按会话清理（purgeConversation 已落地），但「仅 AI 入口受影响」缺少 UI 提示'
    + '（「请选择对话」文案在 src/client 内不存在）；宿主重载后按 paneId 恢复布局这一半已证成立')
})

/* ============================ §8 迁移 ============================ */

test('S-M1 旧 v2 文件启动（M1）｜生成 legacy-* 页签记录（每会话一条）与只含 AI 数据的会话文件；aiDocument/sharedQuery 只在会话文件，布局只在页签记录；导入成功后旧目录被删除', t => {
  // 对照实现：`src/host/pane-store.ts` 的 `PaneStore.importLegacy(beforeDelete)`
  // （+ `legacyPaneId` 定 id、`pickLegacyLayout` 选连接）。
  const root = temporaryDirectory(t, 'pane-migrate-')
  const directory = join(root, 'conversation-workbenches')
  mkdirSync(directory, { recursive: true })
  const older = join(directory, 'conv-a.json')
  const newer = join(directory, 'conv-b.json')
  // v2：同一会话里存了两个连接的布局，只有 lastActiveId 那条能转。
  writeFileSync(older, JSON.stringify({
    version: 2,
    lastActiveId: 'c1',
    workbenches: {
      c1: { schema: 'app', queryTabs: [tab('sql:a')], activeTabId: 'sql:a' },
      c2: { schema: 'discarded', queryTabs: [tab('sql:c2', 'c2')] },
    },
  }))
  // v3：页签已在工作区级；AI 文档跟着会话文件走。
  writeFileSync(newer, JSON.stringify({
    version: 3,
    lastActiveId: 'c2',
    activeTabId: 'sql:b',
    tabs: [tab('sql:b', 'c2')],
    workbenches: { c2: { schema: 'report', aiDocument: { sourceId: 'mysql', text: 'select 9', context: { schema: 'app' }, revision: 3, controller: 'ai' } } },
  }))
  utimesSync(older, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))

  const conversations = new ConversationWorkbenchStore(root)
  const store = new PaneStore(root)
  const report = store.importLegacy(() => conversations.load())

  assert.equal(report.failed, false)
  assert.equal(report.migrated, 2, '每个旧会话文件生成一条遗留记录')
  assert.deepEqual(report.discarded, ['c2'], '同一会话里被丢弃的连接要进迁移报告')
  assert.equal(existsSync(directory), false, '导入成功后旧目录必须删除')
  assert.equal(paneFiles(root).length, 2, '每会话一条，共两条')

  // 每条记录都是 legacy-*、等第一次页签挂载认领，布局来自它自己的旧文件。
  for (const name of paneFiles(root)) {
    const record = JSON.parse(readFileSync(join(root, 'panes', name), 'utf8'))
    assert.match(record.paneId, /^legacy-/, '导入的记录必须带 legacy- 前缀')
    assert.equal(record.adoptedBy, null, '遗留记录等第一次页签挂载认领')
  }
  const migratedA = JSON.parse(readFileSync(join(root, 'panes', paneFileName(legacyPaneId('conv-a.json', 'c1'))), 'utf8'))
  assert.equal(migratedA.connectionId, 'c1', '取 lastActiveId 指向的连接')
  assert.equal(migratedA.schema, 'app')
  assert.deepEqual(migratedA.queryTabs.map(row => row.id), ['sql:a'])
  assert.equal(migratedA.activeTabId, 'sql:a')
  const migratedB = JSON.parse(readFileSync(join(root, 'panes', paneFileName(legacyPaneId('conv-b.json', 'c2'))), 'utf8'))
  assert.equal(migratedB.schema, 'report')
  assert.equal(migratedB.activeTabId, 'sql:b')
  assert.deepEqual(migratedB.queryTabs.map(row => row.id), ['sql:b'])

  // AI 文档仍在会话侧（beforeDelete 把它并进工作区布局），布局在页签记录里。
  assert.equal(existsSync(join(root, 'workspace-workbench.json')), true)
  const workspace = JSON.parse(readFileSync(join(root, 'workspace-workbench.json'), 'utf8'))
  assert.equal(workspace.workbenches.c2.aiDocument.revision, 3, 'aiDocument 只在会话文件里')
  assert.equal(workspace.workbenches.c2.aiDocument.text, 'select 9')
})

test('S-M2 旧会话有多个连接布局｜只转最近更新一条，其余丢弃并在迁移报告列出连接名', t => {
  // 对照实现：`src/host/pane-store.ts` 的 `pickLegacyLayout`（按 lastActiveId 选连接，其余进 discarded）。
  const root = temporaryDirectory(t, 'pane-migrate-m2-')
  const directory = join(root, 'conversation-workbenches')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'conv-multi.json'), JSON.stringify({
    version: 3,
    lastActiveId: 'c2',
    workbenches: { c1: { schema: 'old-c1' }, c2: { schema: 'new-c2' } },
    tabs: [tab('sql:1', 'c1'), tab('sql:2', 'c2')],
  }))

  const report = new PaneStore(root).importLegacy()
  assert.equal(report.migrated, 1, '同一会话只转一条布局')
  assert.deepEqual(report.discarded, ['c1'], '被丢弃的连接必须进迁移报告')
  const files = paneFiles(root)
  assert.equal(files.length, 1, '只生成一条遗留记录')
  const record = JSON.parse(readFileSync(join(root, 'panes', files[0]), 'utf8'))
  assert.equal(record.connectionId, 'c2', '取最近更新（lastActiveId）那条连接')
  assert.equal(record.schema, 'new-c2')
  assert.deepEqual(record.queryTabs.map(row => row.id), ['sql:2'], '内层页签只带该连接自己的那些')
  assert.equal(existsSync(directory), false, '导入成功后旧目录必须删除')
})

test('S-M3 新页签首次打开且有遗留记录｜在同一启动窗口内被 S2 认领，写回 adoptedBy 并提示「已恢复上次布局」，无跨会话串台', t => {
  // 对照实现：`src/host/pane-store.ts` 的 `PaneStore.ensure` → `#adopt`（取最新一条、写回 adoptedBy、其余删除）。
  const root = temporaryDirectory(t, 'pane-adopt-')
  const directory = join(root, 'conversation-workbenches')
  mkdirSync(directory, { recursive: true })
  const older = join(directory, 'conv-old.json')
  const newer = join(directory, 'conv-new.json')
  writeFileSync(older, JSON.stringify({ version: 3, lastActiveId: 'c1', workbenches: { c1: { schema: 'old' } } }))
  writeFileSync(newer, JSON.stringify({ version: 3, lastActiveId: 'c2', workbenches: { c2: { schema: 'new' } } }))
  utimesSync(older, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))

  const store = new PaneStore(root)
  assert.equal(store.importLegacy().migrated, 2, '前置：两条未认领遗留记录')
  assert.equal(paneFiles(root).length, 2)

  const adopted = store.ensure('pane-latest')
  assert.equal(adopted.paneId, 'pane-latest')
  assert.equal(adopted.adoptedBy, 'pane-latest', '认领必须把 adoptedBy 写回新页签 id')
  assert.equal(adopted.schema, 'new', '多条遗留记录取最新那条')
  assert.equal(adopted.connectionId, 'c2', '认领的是最新那条遗留记录的连接')
  assert.deepEqual(paneFiles(root), [paneFileName('pane-latest')], '认领只改名，其余遗留记录删除')
  assert.equal(JSON.parse(readFileSync(join(root, 'panes', paneFileName('pane-latest')), 'utf8')).adoptedBy, 'pane-latest', 'adoptedBy 必须落盘')

  // 重复 ensure 不重复建记录，也不会重新认领到别的会话。
  const again = new PaneStore(root).ensure('pane-latest')
  assert.equal(again.adoptedBy, 'pane-latest')
  assert.equal(again.schema, 'new')
  assert.equal(paneFiles(root).length, 1, '重复 ensure 不得重复建记录')

  // 第二个页签没有遗留记录可认领 → 空布局，不跨会话串台。
  const second = new PaneStore(root).ensure('pane-second')
  assert.deepEqual(second.queryTabs, [], '无遗留记录时新页签是空布局')
  assert.equal(second.adoptedBy, undefined, '没认领就不写 adoptedBy')
  assert.equal(paneFiles(root).length, 2)
})

test('S-M4 导入完成收尾｜旧目录已删；本轮未认领的 legacy-* 记录在启动收尾删除，磁盘不留 legacy 文件；不存在按时间的保留窗口', t => {
  // 对照实现：`src/host/pane-store.ts` 的 `importLegacy` 开头 `#pruneOrphans`（上一进程未认领的遗留记录一律删除）。
  const root = temporaryDirectory(t, 'pane-orphan-')
  const directory = join(root, 'conversation-workbenches')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'conv-a.json'), JSON.stringify({ version: 2, lastActiveId: 'c1', workbenches: { c1: { schema: 'app' } } }))

  assert.equal(new PaneStore(root).importLegacy().migrated, 1)
  assert.equal(existsSync(directory), false, '导入成功后旧目录立即删除')
  const legacyId = legacyPaneId('conv-a.json', 'c1')
  assert.deepEqual(paneFiles(root), [paneFileName(legacyId)], '导入窗口里只剩这条未认领的遗留记录')
  const staged = JSON.parse(readFileSync(join(root, 'panes', paneFileName(legacyId)), 'utf8'))
  assert.equal(staged.adoptedBy, null)
  // 遗留记录的 updatedAt 就是刚才（旧文件 mtime）：没有任何时间门限，仍会被启动收尾删掉。
  assert.equal(Math.abs(Date.parse(staged.updatedAt) - Date.now()) < 5 * 60_000, true)

  // 一个都没打开就重启：启动收尾删除上一进程未认领的遗留记录，磁盘不留 legacy 文件。
  const restarted = new PaneStore(root)
  restarted.importLegacy()
  assert.deepEqual(paneFiles(root), [], '未认领的遗留记录不得跨进程保留')
  assert.equal(restarted.read(legacyId), undefined)
  assert.equal(existsSync(join(root, 'conversation-workbenches')), false, '旧目录不会因为重启又出现')
})

test('S-M5 写盘失败｜storageDegraded=true，顶部提示降级，内存态不丢', t => {
  const { store, panesDir } = workspaceFixture(t)
  store.ensure('pane-degraded')
  store.update('pane-degraded', { connectionId: 'c1', queryTabs: [tab('sql:1')] })

  // 造真实写失败：把目标文件换成同名目录（里面还留一个文件），rename 必然失败。
  const path = join(panesDir, paneFileName('pane-degraded'))
  rmSync(path, { force: true })
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'blocker'), 'x')
  assert.throws(() => store.update('pane-degraded', { schema: 'audit' }), /EISDIR|ENOTEMPTY|EPERM|EACCES/)
  assert.equal(store.storageDegraded, true, '写失败必须置 storageDegraded')
  // 内存态不丢：缓存里保留了这次（以及上次）布局，页签继续可用。
  const cached = store.read('pane-degraded')
  assert.equal(cached.queryTabs.length, 1, '写失败不丢已加载的布局')
  assert.equal(cached.schema, 'audit', '写失败也保留本次内存态')

  // 顶部提示链路：PaneStore.storageDegraded → service.storageDegraded → snapshot.storage.workspace.degraded → StorageNotice。
  assert.match(source('../src/host/connection-service.ts'), /get storageDegraded\(\): boolean \{ return this\.conversations\.storageDegraded \|\| this\.panes\.storageDegraded \}/)
  assert.match(source('../src/host/connection-api.ts'), /workspace: \{ degraded: service\.storageDegraded \}/)
  assert.match(source('../src/client/workspace/source/storage-notice.tsx'), /工作区保存失败/, '降级必须有可见提示')
})

test('S-M6 回退安装旧版｜发布说明含禁止回退；回退后新版 panes/* 不被读取（空布局，不删文件）', () => {
  const store = source('../src/host/pane-store.ts')
  assert.equal(/version\s*[<>]=?\s*\d/.test(store), false, '当前实现对 panes/* 不做版本门禁（PANE_VERSION 只写不校验）')

  assert.fail('需真实安装/发布：回退安装旧版属宿主插件安装流程，单测无法执行；'
    + '「发布说明含禁止回退」不是代码可断言项；「回退后新版 panes/* 不被读取」只能由旧版本代码行为决定'
    + '（旧版不读 panes/，但当前实现里没有版本门禁来兜这类混装）')
})

/* ============================ §8 AI 共编 ============================ */

test('S-A1 两个页签都开 AI Query｜各自显示 baseRevision，编辑互不影响', t => {
  const { projection, layout } = workspaceFixture(t)
  layout.workbenches.c1.aiDocument = { sourceId: 'mysql', text: 'select base', context: { schema: 'app' }, revision: 4, controller: 'ai' }
  projection.activate('c1', 'pane-1')
  projection.activate('c1', 'pane-2')
  projection.savePaneDraft('pane-1', { text: 'select a', revision: 4, baseRevision: 2, connectionGeneration: 'g-1' })
  projection.savePaneDraft('pane-2', { text: 'select b', revision: 4, baseRevision: 4, connectionGeneration: 'g-1' })

  const one = projection.snapshot(true, 'pane-1').pane
  const two = projection.snapshot(true, 'pane-2').pane
  assert.equal(one.draft.baseRevision, 2)
  assert.equal(two.draft.baseRevision, 4)
  assert.equal(one.draftBehind, true)
  assert.equal(two.draftBehind, false)

  // 编辑互不影响：再改页签 2，页签 1 的草稿一字不变。
  projection.savePaneDraft('pane-2', { text: 'select b2', revision: 4, baseRevision: 4, connectionGeneration: 'g-1' })
  assert.equal(projection.snapshot(true, 'pane-1').pane.draft.text, 'select a')
  assert.equal(layout.workbenches.c1.aiDocument.text, 'select base', '页签草稿不回写会话文档')
})

test('S-A2 页签 1 执行｜用草稿快照；回执落页签 1 结果网格与当前会话执行记录；页签 2 结果不变', t => {
  // 对照实现：`use-execution-document.ts` 的 `run()` 把页签草稿打成快照发给 `execution-document-run`；
  // `src/host/execution-draft-snapshot.ts` 校验基线/代次并把摘要写进执行身份；执行前不再 flush 文档。
  const runner = source('../src/client/workspace/source/use-execution-document.ts')
  const runBody = runner.slice(runner.indexOf('const run = async'), runner.indexOf('const applyEvent'))
  assert.match(runBody, /const snapshot = \{ text: executionText \?\? draft\.text, revision: draft\.revision, baseRevision: controlled\.revision/,
    '执行必须带草稿快照：正文 + 基线修订 + 连接代次')
  assert.match(runBody, /execution-document-run', \{ id: connection\.id, generation: connection\.generation,\s*\n?\s*revision: controlled\.revision, snapshot \}/,
    '执行请求必须带快照，而不是先把草稿写回文档')
  assert.equal(/flush\(/.test(runBody), false, '执行路径不得先同步文档')
  assert.match(runBody, /scheduler\.current\.cancel\(\)/, '执行窗口内暂缓编辑器自动保存，避免文档修订被推进')
  assert.match(runBody, /pendingSave && !blocked\(current\.current\) && dirty\(current\.current\)/, '结束后把被暂缓的自动保存补上（同一条 debounce，不是执行触发的同步）')

  // 快照只有一个入口：正文、基线、代次都真的校验，摘要用来核对记录里的正文。
  const snapshot = draftSnapshotOf({ text: 'select 1', revision: 4, baseRevision: 4, connectionGeneration: 'g' }, { revision: 4, generation: 'g' })
  assert.equal(snapshot.text, 'select 1')
  assert.equal(snapshot.baseRevision, 4)
  assert.match(snapshot.sqlDigest, /^[0-9a-f]{16}$/)
  assert.throws(() => draftSnapshotOf({ text: 'select 1', revision: 4, baseRevision: 5, connectionGeneration: 'g' }, { revision: 4, generation: 'g' }), /基线/)
  assert.throws(() => draftSnapshotOf({ text: 'select 1', revision: 4, baseRevision: 4, connectionGeneration: 'old' }, { revision: 4, generation: 'g' }), /代次/)

  // 回执落执行记录：身份带快照锚点，正文就是快照正文；人工执行不绑会话，当前会话历史按连接 + 主体可见。
  const root = temporaryDirectory(t, 'pane-s-a2-')
  const executions = new ExecutionStore(root)
  const identity = { connectionId: 'c1', sourceId: 'mysql', generation: 'g', context: { schema: 'app' }, queryRevision: 4,
    documentText: snapshot.text, executedSql: snapshot.text, initiator: 'user',
    draftSnapshot: { baseRevision: snapshot.baseRevision, sqlDigest: snapshot.sqlDigest } }
  const created = executions.create({ connectionId: 'c1', generation: 'g', dialect: 'mysql', operation: 'workbench_shared_query',
    initiator: 'user', sql: snapshot.text, executedSql: snapshot.text, queryRevision: 4, identity })
  const stored = executions.get(created.executionId)
  assert.equal(stored.identity.draftSnapshot.baseRevision, snapshot.baseRevision, '执行记录里看得出用了草稿快照')
  assert.equal(stored.identity.draftSnapshot.sqlDigest, snapshot.sqlDigest, '记录里的正文与快照摘要对得上')
  assert.equal(stored.executedSql, snapshot.text)
  assert.equal(historyItemsForConnection(executions.all(), 'c1', undefined, 'user').some(row => row.executionId === created.executionId), true,
    '回执落在当前会话的执行历史里')

  // 页签 2 结果不变：执行结果按页签各自的记忆键持有，一个页签执行不改另一个页签的结果。
  const tabExecution = source('../src/client/sql/use-tab-execution.ts')
  assert.match(tabExecution, /const tabKey=JSON\.parse\(identity\)\.at\(-1\) \|\| identity/, '结果记忆键取自页签 id')
  assert.match(tabExecution, /'sql:'\+tabKey/, '记忆键按页签区分，页签 2 不受页签 1 执行影响')
})

test('S-A3 页签 1 点「发送到 AI 协作」｜会话文档 revision+1，页签 2 收到新版本标记但不被覆盖', t => {
  const { projection, layout } = workspaceFixture(t)
  layout.workbenches.c1.aiDocument = { sourceId: 'mysql', text: 'select base', context: { schema: 'app' }, revision: 7, controller: 'ai' }
  projection.activate('c1', 'pane-1')
  projection.activate('c1', 'pane-2')
  projection.savePaneDraft('pane-2', { text: 'select mine', revision: 7, baseRevision: 7, connectionGeneration: 'g-1' })
  const before = projection.snapshot(true, 'pane-2').pane
  assert.equal(before.draftBehind, false)

  // 真实修订推进：updateExecutionDocument 就是文档写入口用的纯函数。
  const next = updateExecutionDocument(layout.workbenches.c1.aiDocument, 'select published', 'user', 7)
  layout.workbenches.c1.aiDocument = next
  assert.equal(next.revision, 8, '会话文档 revision+1')

  const after = projection.snapshot(true, 'pane-2').pane
  assert.equal(after.documentRevision, 8, '页签 2 收到新版本号')
  assert.equal(after.draftBehind, true, '页签 2 显示未同步')
  assert.equal(after.draft.text, 'select mine', '页签 2 的草稿不被覆盖')
  assert.match(source('../src/client/workspace/shell/workbench-shell.tsx'), /AI 文档已更新到 r\{documentRevision\}/, '面板必须显示新版本提示')
})

test('S-A4 AI 改写文档而页签 1 有未同步草稿｜草稿保留，显示「AI 有新版本」，不自动覆盖', t => {
  const { projection, layout, panesDir } = workspaceFixture(t)
  layout.workbenches.c1.aiDocument = { sourceId: 'mysql', text: 'select base', context: { schema: 'app' }, revision: 5, controller: 'ai' }
  projection.activate('c1', 'pane-1')
  projection.savePaneDraft('pane-1', { text: 'select draft', revision: 5, baseRevision: 5, connectionGeneration: 'g-1' })
  const fileBefore = paneFileText(panesDir, 'pane-1')

  const next = updateExecutionDocument(layout.workbenches.c1.aiDocument, 'select from ai', 'ai', 5)
  layout.workbenches.c1.aiDocument = next

  const pane = projection.snapshot(true, 'pane-1').pane
  assert.equal(pane.draft.text, 'select draft', '草稿保留')
  assert.equal(pane.draftBehind, true, '标记落后')
  assert.equal(pane.documentRevision, 6)
  assert.equal(paneFileText(panesDir, 'pane-1'), fileBefore, 'AI 改写不落页签记录，不覆盖草稿')
  // 「AI 有新版本」标记的呈现挂在 draftBehind 上（标题 • 与提示条）。
  assert.match(source('../src/client/workspace/shell/workbench-shell.tsx'), /draftBehind \? ' •' : ''/)
})

test('S-A5 页签在会话 A 有草稿，切到 B 后执行｜草稿保留（不绑会话）；记录落 B；不回写 B 的文档；布局不变', async t => {
  const calls = captureFetch(t)
  const bridgeB = connectionBridge('conv-B', {}, false, false, 'pane-1')
  await bridgeB.saveWorkbenchTabs({ tabs: [tab('sql:1')] })
  assert.equal(/conversationId/.test(calls[0].url), false, '布局请求与会话无关，切到 B 不改布局')

  const { projection, layout, panesDir } = workspaceFixture(t)
  layout.workbenches.c1.aiDocument = { sourceId: 'mysql', text: 'select B doc', context: { schema: 'app' }, revision: 3, controller: 'ai' }
  projection.activate('c1', 'pane-1')
  projection.savePaneDraft('pane-1', { text: 'select A draft', revision: 2, baseRevision: 2, connectionGeneration: 'g-1' })
  const before = paneFileText(panesDir, 'pane-1')
  // 会话切换不改页签记录（记录里没有会话键）。
  assert.equal('conversationId' in paneFile(panesDir, 'pane-1'), false, '页签记录不存会话键')
  assert.equal(paneFileText(panesDir, 'pane-1'), before)
  assert.equal(projection.snapshot(true, 'pane-1').pane.draft.text, 'select A draft', '草稿保留')
  assert.equal(layout.workbenches.c1.aiDocument.text, 'select B doc', '不回写会话文档')

  // 「草稿来自会话 A」不存在了：口径是页签不绑会话，改由会话文档侧记页签水位。
  const store = source('../src/host/conversation-ai-store.ts')
  assert.match(store, /export type PaneSeen = \{ seenRevision: number; lastWriteRevision: number \}/, '水位按页签存在会话文档里，不进 PaneDraft')
  const shared = source('../src/shared/workbench.ts')
  const draft = shared.slice(shared.indexOf('export interface PaneDraft'), shared.indexOf('export interface DatabaseWorkspaceSnapshot'))
  assert.equal(/conversationId|sessionId|paneSeen/.test(draft), false, 'PaneDraft 只有正文/修订/基线/代次，不带会话归属')
})

/**
 * 会话文档夹具：真实 `ConversationAiStore` + 真实 `PaneStore`，投影按会话回填文档与水水位。
 * 与 `workspaceFixture` 的区别只在「会话文档从 conversations/<hash>.json 读」，其余同为真实落盘。
 */
function conversationFixture(t) {
  const root = temporaryDirectory(t, 'pane-conversation-')
  const store = new PaneStore(root)
  const ai = new ConversationAiStore(root)
  const layout = { workbenches: { c1: { schema: 'app' } } }
  const rows = new Map([['c1', { id: 'c1', live: true }]])
  const projection = new ConnectionWorkspaceProjection({
    closed: () => false,
    ensure: () => rows,
    layout: () => layout,
    bump: () => {},
    panes: store,
    entry: () => undefined,
    liveConnection: id => (rows.get(id)?.live ? { id, live: true } : undefined),
    project: row => ({ id: row.id, name: `连接 ${row.id}`, dialect: 'mysql', database: 'db', version: '8.0', environment: 'sit', live: !!row.live, workbench: {} }),
    conversations: { save() {} },
    conversationDocument: conversationId => ai.read(conversationId)?.aiDocument,
    conversationPaneSeen: conversationId => ai.read(conversationId)?.paneSeen,
    folders: [],
    passwordStorage: false,
    revision: 1,
    structureRevision: 1,
    getLastActiveId: () => undefined,
    commit: () => {},
  })
  return { root, store, ai, layout, rows, projection }
}

const conversationDocument = (text, revision) => ({ sourceId: 'mysql', text, context: { schema: 'app' }, revision, controller: 'user' })

test('S-A5-1 双会话并发写同一份会话文档｜落后视线判冲突，重读后可写，先写的内容不被静默覆盖', t => {
  const root = temporaryDirectory(t, 'pane-s-a5-1-')
  const ai = new ConversationAiStore(root)
  ai.writeDocument('conv-1', conversationDocument('select 1', 1))
  // 两个窗口（同一会话的两个页签）都读到第 1 版。
  ai.markSeen('conv-1', 'pane-A', 1)
  ai.markSeen('conv-1', 'pane-B', 1)

  // A 先写：推进到第 2 版。
  ai.assertSeen('conv-1', 'pane-A', 1)
  ai.writeDocument('conv-1', conversationDocument('select A', 2))
  ai.markWritten('conv-1', 'pane-A', 2)

  // B 的视线还停在第 1 版：写前校验必须冲突，不能拿旧视线覆盖 A。
  assert.throws(() => ai.assertSeen('conv-1', 'pane-B', 2), /第 2 版/)
  assert.equal(ai.read('conv-1').aiDocument.text, 'select A', '冲突时 A 的写入没被覆盖')

  // B 重新读一遍再写：两条更新都在，没有丢。
  ai.markSeen('conv-1', 'pane-B', 2)
  ai.assertSeen('conv-1', 'pane-B', 2)
  ai.writeDocument('conv-1', conversationDocument('select B', 3))
  ai.markWritten('conv-1', 'pane-B', 3)
  const record = ai.read('conv-1')
  assert.equal(record.aiDocument.revision, 3)
  assert.equal(record.aiDocument.text, 'select B')
  assert.equal(record.paneSeen['pane-A'].lastWriteRevision, 2, 'A 的写入水位保留')
  assert.equal(record.paneSeen['pane-B'].seenRevision, 3)
})

test('S-A5-2 脏草稿切会话｜PaneDraft 不带会话字段，切会话只写会话文档，不重写页签记录', t => {
  const root = temporaryDirectory(t, 'pane-s-a5-2-')
  const store = new PaneStore(root)
  store.ensure('pane-1')
  store.update('pane-1', { connectionId: 'c1', draft: { text: 'select dirty', revision: 4, baseRevision: 3, connectionGeneration: 'g' } })
  const path = join(root, 'panes', paneFileName('pane-1'))
  const before = readFileSync(path, 'utf8')
  assert.deepEqual(Object.keys(JSON.parse(before).draft).sort(), ['baseRevision', 'connectionGeneration', 'revision', 'text'], '草稿只有四项，没有会话键')

  // 切会话：会话文档与水位写在 conversations/<hash>.json，页签记录一字不动。
  const ai = new ConversationAiStore(root)
  ai.writeDocument('conv-B', conversationDocument('select B', 9))
  ai.markSeen('conv-B', 'pane-1', 9)
  assert.equal(readFileSync(path, 'utf8'), before, '切会话不重写页签记录：草稿正文与锚点都不变')
  assert.equal(store.read('pane-1').draft.text, 'select dirty')
  assert.equal(existsSync(join(root, 'conversations', conversationFileName('conv-B'))), true)
})

test('S-A5-3 删除会话（purge）｜只删会话文档，页签草稿还在，「AI 已修改」提示消失', t => {
  const { root, store, ai, projection } = conversationFixture(t)
  ai.writeDocument('conv-1', conversationDocument('select ai', 5))
  store.ensure('pane-1')
  store.update('pane-1', { connectionId: 'c1', draft: { text: 'select mine', revision: 5, baseRevision: 4, connectionGeneration: 'g' } })
  ai.markSeen('conv-1', 'pane-1', 4)
  ai.markAiWritten('conv-1', 5)
  assert.deepEqual(projection.snapshot(true, 'pane-1', 'conv-1').pane.aiModified, { revision: 5 })

  assert.equal(ai.remove('conv-1'), true, 'purge 删掉会话文档')
  const after = projection.snapshot(true, 'pane-1', 'conv-1').pane
  assert.equal(after.aiModified, undefined, '提示随会话文档消失')
  assert.equal(after.draft.text, 'select mine', '草稿还在')
  assert.equal(readFileSync(join(root, 'panes', paneFileName('pane-1')), 'utf8').includes('select mine'), true, '页签文件没被清')

  // 实现路径：purgeConversation 只删会话文件与执行记录，不碰页签草稿。
  const service = source('../src/host/connection-service.ts')
  const purge = service.slice(service.indexOf('purgeConversation('), service.indexOf('executionIdsFor'))
  assert.equal(/panes\.|closePane|savePaneDraft/.test(purge), false, 'purge 不得清草稿')
})

test('S-A5-4 关闭页签｜提示不再指向它：页签记录被删，重开是空记录，没有 AI 修改指针', t => {
  const { root, store, ai, projection } = conversationFixture(t)
  ai.writeDocument('conv-1', conversationDocument('select ai', 5))
  store.ensure('pane-1')
  store.update('pane-1', { connectionId: 'c1', draft: { text: 'select mine', revision: 5, baseRevision: 4, connectionGeneration: 'g' } })
  ai.markSeen('conv-1', 'pane-1', 4)
  ai.markAiWritten('conv-1', 5)
  assert.deepEqual(projection.snapshot(true, 'pane-1', 'conv-1').pane.aiModified, { revision: 5 })

  projection.closePane('pane-1')
  assert.equal(paneFiles(root).includes(paneFileName('pane-1')), false, '关闭即删记录（留墓碑拒绝晚到写）')
  const reopened = projection.snapshot(true, 'pane-1', 'conv-1').pane
  assert.equal(reopened.draft, undefined, '重开是空记录，不复活草稿')
  assert.equal(reopened.aiModified, undefined, '没有草稿就不出「AI 已修改」提示，不指向已关闭页签')
  // 会话文档里的水位还在（purge 才清会话文档），但没有任何页签投影引用它。
  assert.equal(ai.read('conv-1').paneSeen['pane-1'].lastWriteRevision, 5)
})

test('S-A5-5 AI 写入｜提示命中「AI 已修改〈页签名〉，当前第 N 版」，最后写入不再是当前版本即收起', t => {
  const { store, ai, projection } = conversationFixture(t)
  ai.writeDocument('conv-1', conversationDocument('select base', 4))
  store.ensure('pane-1')
  store.update('pane-1', { connectionId: 'c1', draft: { text: 'select mine', revision: 4, baseRevision: 4, connectionGeneration: 'g' } })
  ai.markSeen('conv-1', 'pane-1', 4)
  ai.markWritten('conv-1', 'pane-1', 4)
  assert.equal(projection.snapshot(true, 'pane-1', 'conv-1').pane.aiModified, undefined, '没落后就没有提示')

  // AI 写第 5 版：草稿落后，且本会话最后一次写入仍是当前版本 → 命中。
  ai.writeDocument('conv-1', conversationDocument('select ai', 5))
  ai.markAiWritten('conv-1', 5)
  const pane = projection.snapshot(true, 'pane-1', 'conv-1').pane
  assert.equal(pane.documentRevision, 5)
  assert.equal(pane.draftBehind, true)
  assert.deepEqual(pane.aiModified, { revision: 5 })

  // 文档被非文本路径推到第 6 版（上下文/控制权变更同样 +1）：最后一次写入不再是当前版本 → 提示收起。
  ai.writeDocument('conv-1', { ...conversationDocument('select ai', 6), context: { schema: 'other' } })
  assert.equal(projection.snapshot(true, 'pane-1', 'conv-1').pane.aiModified, undefined)

  // 文案与跳转：面板用页签名 + 版本号，按钮切到该连接的 AI 页签。
  const shell = source('../src/client/workspace/shell/workbench-shell.tsx')
  assert.match(shell, /AI 已修改〈\{connection\.name\}〉，当前第 \{aiModified\.revision\} 版/)
  assert.match(shell, /workbenchTabs\.setActive\(aiTabId\(connection\.id\)\)/, '提示必须能跳到 AI')
})

test('S-A5-6 写冲突（视线落后）｜文案可见、两个恢复动作可点；重新载入拿最新 revision；保留本地草稿不覆盖 AI 版本', t => {
  const message = 'AI 已修改当前文档，现为第 5 版，请刷新后再写。'
  // 分类：服务端冲突文案走冲突分支，普通网络失败仍走「重试保存」。
  assert.equal(isDocumentConflict(message), true)
  assert.equal(isDocumentConflict('网络中断'), false)

  const doc4 = { sourceId: 'mysql', text: 'select ai r4', context: { schema: 'app' }, revision: 4, controller: 'user' }
  const conflicted = executionDocumentReducer({ ...initialExecutionDocumentState('mysql'), confirmed: doc4,
    draft: { ...doc4, text: 'select mine' }, version: 2, acknowledged: 1 }, { type: 'save-failed', error: message })
  assert.equal(conflicted.save.status, 'conflict', '冲突文案必须分类成 conflict')
  assert.equal(executionDocumentBlocked(conflicted), true, '冲突后不得再自动保存')

  // ① 重新载入：草稿整份换成服务端最新版本，脏标记清零，自动保存恢复。
  const doc5 = { ...doc4, text: 'select ai r5', revision: 5 }
  const reloaded = executionDocumentReducer(conflicted, { type: 'reload', document: doc5 })
  assert.equal(reloaded.draft.revision, 5, '重新载入后拿到最新 revision')
  assert.equal(reloaded.draft.text, 'select ai r5')
  assert.equal(reloaded.confirmed.revision, 5)
  assert.equal(reloaded.acknowledged, reloaded.version, '重新载入后不再脏')
  assert.equal(executionDocumentBlocked(reloaded), false)

  // ② 保留本地草稿：正文不动、AI 版本不被覆盖，而且仍然 blocked（下次编辑不会偷偷发写请求）。
  const kept = executionDocumentReducer(conflicted, { type: 'keep-draft' })
  assert.equal(kept.draft.text, 'select mine', '本地草稿保留')
  assert.equal(kept.confirmed.text, 'select ai r4', 'AI 的版本原样保留，没有被本地覆盖')
  assert.equal(kept.save.kept, true)
  const edited = executionDocumentReducer(kept, { type: 'edit', text: 'select mine 2', context: { schema: 'app' }, takeControl: true })
  assert.equal(edited.save.status, 'conflict', '保留草稿后再编辑也不会自动写会话文档')
  assert.equal(edited.confirmed.text, 'select ai r4')

  // 界面：文案 + 两个可点动作，两处入口都接上。
  const notice = source('../src/client/workspace/source/document-conflict-notice.tsx')
  assert.match(notice, /重新载入/)
  assert.match(notice, /保留本地草稿/)
  assert.match(notice, /本地草稿已保留，未写入会话文档/, '保留草稿后要有明确状态文案')
  const frame = source('../src/client/workspace/source/source-workspace.tsx')
  assert.match(frame, /document\.conflict && <DocumentConflictNotice message=\{document\.error \|\| ''\} onReload=\{\(\) => void document\.reload\(\)/, 'AI 面板冲突时给「重新载入」')
  assert.match(frame, /onKeep=\{document\.keepDraft\}/, 'AI 面板冲突时给「保留本地草稿」')
  const collab = source('../src/client/ai-collab-pane.tsx')
  assert.match(collab, /documentController\.conflict\s*\n?\s*\? <><Button variant="text" onClick=\{\(\) => void documentController\.reload\(\)/, '协作面板同样给「重新载入」')
  assert.match(collab, /<Button variant="text" onClick=\{documentController\.keepDraft\}>保留本地草稿<\/Button>/, '协作面板同样给「保留本地草稿」')

  // 实现路径：重新载入重新读文档（读的时候服务端记 seenRevision），保留草稿停掉保存。
  const hook = source('../src/client/workspace/source/use-execution-document.ts')
  assert.match(hook, /const reload = async[\s\S]{0,600}execution-document-get/, '重新载入必须重新读文档')
  assert.match(hook, /commit\(\{ type: 'reload', document: response\.document \}\)/)
  assert.match(hook, /const keepDraft = \(\): void => \{\s*scheduler\.current\.cancel\(\)/, '保留草稿先停掉自动保存')
  assert.match(hook, /if \(text !== current\.current\.draft\.text\) return/, '重新载入后晚到的保存要作废，不能把旧正文写回去')
})
