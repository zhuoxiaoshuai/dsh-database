import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { BOUNDARY_MESSAGE_LIMIT, boundaryDiagnostic, sourceUnavailableDiagnostic } from '../src/client/workspace/parts/feedback/boundary-diagnostic.ts'
import { NETWORK_LOAD_FAILURE, loadFailureDiagnostic, loadFailureOf } from '../src/client/workspace/parts/feedback/load-failure.ts'
import { aiEntryNotice, disconnectedNotice } from '../src/client/workspace/shell/pane-notices.ts'

/**
 * UI 四项（S-R1 错误卡片、S-R3 boundary 诊断、AI 入口置灰、断线提示）的执行化用例。
 * 判定逻辑是真跑（纯函数），渲染接线用源码断言兜住；真实宿主渲染仍标 NOT_RUN。
 */

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')

test('S-R1 读取失败渲染错误卡片：状态码 + 请求 ID + 重试 + 复制诊断，且与空态分开', () => {
  // HTTP 失败：状态码与请求 ID 都要进诊断。
  const httpFailure = loadFailureOf(Object.assign(new Error('连接服务不可用，请刷新工作台。'), { httpStatus: 503, requestId: 'db-trace-1' }))
  assert.equal(httpFailure.status, 503)
  assert.equal(httpFailure.requestId, 'db-trace-1')
  assert.equal(httpFailure.message, '连接服务不可用，请刷新工作台。')
  const httpDiagnostic = loadFailureDiagnostic(httpFailure)
  assert.match(httpDiagnostic.split('\n')[0], /HTTP 503/, '首行必须能看到状态码')
  assert.match(httpDiagnostic, /请求 ID：db-trace-1/)
  assert.match(httpDiagnostic, /连接服务不可用/)

  // 断网：没有状态码，不许用 0 冒充；错误文案换成读取口径（原文案是给写入核验看的）。
  const offline = loadFailureOf(Object.assign(new TypeError('fetch failed'), { requestId: 'db-trace-2' }))
  assert.equal(offline.status, undefined)
  assert.equal(offline.message, NETWORK_LOAD_FAILURE)
  const offlineDiagnostic = loadFailureDiagnostic(offline)
  assert.match(offlineDiagnostic.split('\n')[0], /网络不可达/)
  assert.equal(/HTTP|状态码：0/.test(offlineDiagnostic), false, '断网不能说成 HTTP 失败')
  assert.match(offlineDiagnostic, /请求 ID：db-trace-2/)

  // 请求 ID 由桥接层随请求头发给宿主，失败时挂回错误对象。
  const bridge = source('../src/client/connection-bridge.ts')
  assert.match(bridge, /'X-Request-Id': requestId/)
  assert.match(bridge, /httpStatus: response\.status/)

  // 渲染：无连接 + 读取失败 → 错误卡片（不是空态）；重试重新拉取，诊断可复制。
  const workspace = source('../src/client/workspace/shell/database-workspace.tsx')
  const card = workspace.indexOf('loadFailure ? <div')
  const empty = workspace.indexOf(': <EmptyState align="center" title="选择或添加数据库连接"')
  assert.ok(card > 0 && empty > card, '错误卡片必须在空态之前判定')
  assert.match(workspace, /copyLabel="复制诊断"/)
  assert.match(workspace, /syncRef\.current\?\.pollNow\(\)/, '重试必须重新拉取快照')
  assert.match(workspace, /const failure = loadFailureOf\(error\)/, '读取失败必须进卡片状态')
  assert.match(workspace, /setLoadFailure\(failure\)/)
  assert.match(workspace, /setLoadFailure\(undefined\)/, '快照成功后必须清掉错误卡片')
  assert.equal(/无法读取保存的数据库连接。/.test(workspace), false, '读取失败不得再只走 toast 兜底')
})

test('S-R3 面板 boundary 诊断带 paneId、截断 64 字、不含 SQL 正文与堆栈', () => {
  const sql = "select * from app.orders where token='secret' and created_at > '2026-01-01' and status in ('paid','refunded') order by created_at desc"
  const diagnostic = boundaryDiagnostic('pane-7', `渲染失败：${sql}\n    at Orders (orders.tsx:12:3)`)
  assert.match(diagnostic, /pane-7/)
  assert.equal(diagnostic.includes(sql), false, '不得把整段 SQL 贴进诊断')
  assert.equal(diagnostic.includes('at Orders'), false, '不得带堆栈')
  const errorLine = diagnostic.split('\n')[1].replace(/^错误：/, '')
  assert.equal(errorLine, `${`渲染失败：${sql}`.slice(0, BOUNDARY_MESSAGE_LIMIT)}…`, '首行必须按 64 字截断')
  assert.match(boundaryDiagnostic(undefined, undefined), /未命名/)
  assert.match(boundaryDiagnostic('pane-7', undefined), /未提供错误信息/)

  const boundary = source('../src/client/workspace/parts/feedback/workspace-boundary.tsx')
  assert.match(boundary, /boundaryDiagnostic\(this\.props\.paneId, this\.state\.error\.message\)/)
  assert.match(boundary, /copyLabel="复制诊断"/)
  assert.equal(/\$\{this\.state\.error\.message\}`/.test(boundary), false, '不得再原样拼接 error.message')
  assert.match(source('../src/client/index.tsx'), /h\(WorkspaceErrorBoundary, \{resetKey: conversationId, paneId/, 'boundary 必须拿到 paneId')
})

test('S-I9 / S-C8 无会话时 AI 入口置灰并提示，浏览与只读查询不受影响', () => {
  for (const empty of ['', '   ', undefined]) {
    const notice = aiEntryNotice(empty)
    assert.ok(notice, `无会话（${JSON.stringify(empty)}）必须给提示`)
    assert.match(notice.text, /请选择对话/)
    assert.match(notice.text, /浏览与只读查询不受影响/)
  }
  assert.equal(aiEntryNotice('conv-1'), undefined)

  const shell = source('../src/client/workspace/shell/workbench-shell.tsx')
  assert.match(shell, /disabled: !!aiNotice/, 'AI 页签必须置灰')
  assert.match(shell, /title: aiNotice \? aiNotice\.text/, '置灰原因必须在 title 里可见')

  const ai = source('../src/client/ai-executions.tsx')
  assert.match(ai, /const canRunCollab = !aiNotice &&/, '无会话不挂 AI 编辑器')
  assert.match(ai, /\{aiNotice && <p className="db-info-note" role="status">\{aiNotice\.text\}<\/p>\}/)
})

test('S-R2 单个 source 崩了只换该区域：暂不可用 + source 标识，左树与其它页签不受影响', () => {
  const sql = "select * from app.orders where token='secret' and status in ('paid','refunded') order by created_at desc"
  const diagnostic = sourceUnavailableDiagnostic('mysql-1', '订单库', `渲染失败：${sql}\n    at Orders (orders.tsx:12:3)`)
  assert.match(diagnostic, /暂不可用/)
  assert.match(diagnostic, /订单库（mysql-1）/, '诊断必须带 source 标识')
  assert.equal(diagnostic.includes(sql), false, '不得把整段 SQL 贴进诊断')
  assert.equal(diagnostic.includes('at Orders'), false, '不得带堆栈')
  assert.match(diagnostic, /其它页签不受影响/)
  assert.match(sourceUnavailableDiagnostic('redis-2', 'redis-2', undefined), /redis-2/)
  assert.match(sourceUnavailableDiagnostic('redis-2', undefined, undefined), /未提供错误信息/)

  const boundary = source('../src/client/workspace/parts/feedback/source-boundary.tsx')
  assert.match(boundary, /class SourceErrorBoundary/)
  assert.match(boundary, /sourceUnavailableDiagnostic\(this\.props\.sourceId, this\.props\.sourceName, this\.state\.error\.message\)/)
  assert.match(boundary, /copyLabel="复制诊断"/)

  // 边界只包 source 区域；页签栏与左树在 ConnectionContent 之外，source 崩了不会连它们一起消失。
  const contentFile = source('../src/client/workspace/shell/workbench-source-content.tsx')
  const wrapped = contentFile.match(/<SourceBoundary connection=\{context\.connection\}>\{workspaceSources\.get/g) || []
  assert.equal(wrapped.length, 2, 'SQL 与非 SQL 两条 source 渲染都必须包边界')
  const boundaryOpen = contentFile.indexOf('function SourceBoundary')
  assert.ok(boundaryOpen > 0, 'SourceBoundary 必须存在')
  assert.match(contentFile.slice(boundaryOpen, boundaryOpen + 400), /<SourceErrorBoundary[^>]*sourceId=\{connection\.id\}/)
  const shell = source('../src/client/workspace/shell/workbench-shell.tsx')
  assert.match(shell, /<ConnectionTreeList/, '左树是边界的兄弟节点')
  assert.match(shell, /<WorkspaceTabs/, '页签栏是边界的兄弟节点')
})

test('S-C7 / S-C10 连接失效提示：登录已断开 + 重连入口，连接中与从未登录不提示', () => {
  assert.equal(disconnectedNotice({ live: true }), undefined)
  assert.equal(disconnectedNotice({ live: false, desiredState: 'online', lifecycle: { status: 'running' } }), undefined, '连接中不提示')
  assert.equal(disconnectedNotice({ live: false, desiredState: 'online', lifecycle: { status: 'queued' } }), undefined)
  assert.equal(disconnectedNotice({ live: false, desiredState: 'online' }), undefined, '从未登录过不算断开')

  const dropped = disconnectedNotice({ live: false, desiredState: 'offline' })
  assert.equal(dropped.text, '登录已断开')
  assert.equal(dropped.reconnect, '重新连接')
  assert.match(dropped.detail, /布局/)
  assert.equal(disconnectedNotice({ live: false, desiredState: 'online', lifecycle: { status: 'failed' } }).text, '登录已断开')

  const shell = source('../src/client/workspace/shell/workbench-shell.tsx')
  assert.match(shell, /const connectionNotice = disconnectedNotice\(connection\)/)
  assert.match(shell, /\{connectionNotice && <div className="db-info-note" role="status">/)
  assert.match(shell, /onConnect\(connection\.id\)/, '提示里必须有重连入口')
  // 断线只加一条 note：页签条与内容渲染不变。
  assert.match(shell, /const stripTabs = \[objectListTab/)
})
