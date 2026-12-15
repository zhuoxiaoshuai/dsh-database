import test from 'node:test'
import assert from 'node:assert/strict'

import { closeFallbackId, mergeDefaultTabs } from '../src/client/workspace/source/navigation-policy.ts'

/**
 * 方案 §8 验收断言的执行化清单。
 * 来源：`方案文档/dsh-database-页签隔离与重新设计-2026-12-15.md` §8「验收」。
 *
 * 分两层：
 * - 守卫：§3/§4 已由纯函数承载的关闭语义（不复活、落点不串源、AI 不当落点），现在正向断言；
 * - §8 的 39 条断言：paneId 贯通（方案 §9 P1）与 `panes/<sha256(paneId)>` 存储（方案 §6）都还没落地，
 *   一律 skip 并写明缺口。实现落地时去掉 skip，把 body 换成真实请求/落盘数据断言。
 *
 * skip 不计失败，也不等于验收通过：本文件只保证「断言已被逐条点名」。
 */

const PENDING = '未落地：paneId 未贯通，src/ 内 paneId 出现 0 次，src/host/pane-store.ts 不存在（方案 §6、§9 P1）'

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

/** §8 的 39 条断言：`[编号, 场景, 断言]`，逐条按方案原文。 */
const CASES = [
  ['S-I1', '打开页签并记录 tab.id', '布局请求带 paneId 且等于 tab.id，[data-pane] 一致；该请求与页签文件里都不含 conversationId'],
  ['S-I2', '两个页签各选不同连接', '两者 paneId 不同，activeConnectionId 不互相改写'],
  ['S-I3', '页签 1 新建查询、改 schema', '页签 2 的 queryTabs、schema、激活项不变'],
  ['S-I4', '页签 1 改可见库过滤', '页签 2 的可见库列表、schema、queryTabs 全不变，且没有全局广播；页签 1 重开后过滤仍是自己那份'],
  ['S-I5', '检查 panes/* 写入', '只命中自己的文件；服务端日志出现跨 paneId 写入即失败'],
  ['S-I6', '页签隐藏', '4s 轮询停止，无布局写请求，恢复可见后有一次 revision 对比'],
  ['S-I7', '主视图 A→B→A', '页签不重挂载；树、schema、queryTabs、激活连接、激活内层页签全不变；除 AI Query 外无带 conversationId 的请求；无布局读写'],
  ['S-I8', '两个页签指向同一会话并用 AI Query', '布局互不影响；AI 文档与执行记录按会话共享；草稿独立，baseRevision 可不同'],
  ['S-I9', '无选中会话时打开页签', '浏览与只读查询可用，AI 入口置灰并提示，不出现空白'],
  ['S-I10', '静态检查落盘数据', '页签文件字段白名单里没有 conversationId/sessionId；conversations/<hash>.json 只含 AI 文档与默认连接指针；executions/* 只含执行数据'],
  ['S-C1', '三个页签关中间那个', '其余两个布局、激活项、草稿不变；被关页签的 panes/* 文件不存在'],
  ['S-C2', '关闭后立即重开', '新建空页签，旧布局、草稿、内层页签都不出现；不得认领到已关闭页签的数据，也不得显示相邻页签的 queryTabs'],
  ['S-C3', '关闭时有未落盘改动', '挂起的 debounce 被取消，改动不落盘；关闭后没有针对该 paneId 的写请求，晚到的写被拒且不重建文件'],
  ['S-C4', '关闭最后一个页签', '连接仍 live（除非显式断开）；执行记录仍在；重开为空页签，不恢复布局'],
  ['S-C5', '内层查询页签关闭（非末尾）', '激活右邻→左邻→home；closedDrafts 不再隐式复活；「最近关闭」需显式入口'],
  ['S-C6', '删除会话 A', 'panes/* 文件与页签内容不变（哈希一致），页签继续可用；该会话的 conversations/<hash>.json、执行记录与结果文件被删；磁盘上不再有该会话 id 的残留键；连接列表不变；无归档目录'],
  ['S-C6b', '删除会话时清理失败', '删除本身完成，storageDegraded=true，诊断能定位残留，残留不回写 AI 文档'],
  ['S-C7', '断开共享连接', '所有页签该连接 live=false，布局保留，提示「登录已断开」，不出现空白'],
  ['S-C8', '删除会话后重开页签', '布局正常恢复，AI Query 提示「请选择对话」，不空白、不回退默认布局'],
  ['S-C9', '关闭页签后立刻杀进程再重载', '该页签不出现，panes/ 无对应文件；启动收尾不重建它，晚到的写被拒'],
  ['S-C10', '页签 A 断开共享连接，页签 B 同时打开同一连接', 'B 立即显示连接失效提示 + 重连入口；B 的布局、schema、queryTabs、草稿、可见库过滤一字不变；B 不自动换连接，也不触发布局写；重连后 B 恢复可执行'],
  ['S-R1', '断网打开页签', '错误卡片（状态码 + 重试 + 复制诊断），不是空态不是白屏'],
  ['S-R2', '让 workspaceSources.get() 抛错', '仅该 source 区域显示「暂不可用」，左树与页签栏仍在，其它页签不受影响'],
  ['S-R3', '让页签渲染抛错', '面板级 boundary 生效，诊断含 paneId 不含 SQL 正文'],
  ['S-R4', '宿主重载', '按 paneId 恢复且不依赖会话；认领来源可解释；无跨页签串台、无会话参与的请求'],
  ['S-R5', '无任何连接', '空态 + 添加按钮，无错误文案'],
  ['S-R6', 'visible 为 undefined', '轮询降频 10s，不销毁工作台，不判为隐藏'],
  ['S-R7', '重载后先删会话再开页签', '布局完整恢复，仅 AI 入口受影响'],
  ['S-M1', '旧 v2 文件启动（M1）', '生成 legacy-* 页签记录（每会话一条）与只含 AI 数据的会话文件；aiDocument/sharedQuery 只在会话文件，布局只在页签记录；导入成功后旧目录被删除，磁盘上不再有按会话键的布局'],
  ['S-M2', '旧会话有多个连接布局', '只转最近更新一条，其余丢弃并在迁移报告列出连接名'],
  ['S-M3', '新页签首次打开且有遗留记录', '在同一启动窗口内被 S2 认领，写回 adoptedBy 并提示「已恢复上次布局」，无跨会话串台'],
  ['S-M4', '导入完成收尾', '旧目录已删；本轮未认领的 legacy-* 记录在启动收尾删除，磁盘不留 legacy 文件；不存在按时间的保留窗口'],
  ['S-M5', '写盘失败', 'storageDegraded=true，顶部提示降级，内存态不丢'],
  ['S-M6', '回退安装旧版', '发布说明含禁止回退；回退后新版 panes/* 不被读取（空布局，不删文件）'],
  ['S-A1', '两个页签都开 AI Query', '各自显示 baseRevision，编辑互不影响'],
  ['S-A2', '页签 1 执行', '用草稿快照；回执落页签 1 结果网格与当前会话执行记录；页签 2 结果不变'],
  ['S-A3', '页签 1 点「发送到 AI 协作」', '会话文档 revision+1，页签 2 收到新版本标记但不被覆盖'],
  ['S-A4', 'AI 改写文档而页签 1 有未同步草稿', '草稿保留，显示「AI 有新版本」，不自动覆盖'],
  ['S-A5', '页签在会话 A 有草稿，切到 B 后执行', '草稿保留并提示来自 A（提示只在内存，重载后显示「草稿可能未同步」）；记录落 B；不回写 B 的文档；布局不变']
]

for (const [id, scene, expectation] of CASES) {
  test(`${id} ${scene}｜${expectation}`, { skip: PENDING }, () => {
    assert.fail(`${id} 未实现：${PENDING}`)
  })
}
