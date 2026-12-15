// 必须是第一条 import：兼容层导入即安装，早于任何业务模块求值（否则旧版内网浏览器整页白屏）。
import '../src/client/runtime-compat.ts'
import { createRoot } from 'react-dom/client'
import { DatabaseWorkspace } from '../src/client/workspace/shell/database-workspace.tsx'
import { WorkspaceErrorBoundary } from '../src/client/workspace/parts/feedback/workspace-boundary.tsx'
import { announceWindowReady } from '../src/client/workspace/shell/browser-window.ts'

// DSH 伺服的窗口页会注入 __DB_WINDOW_MODE__="plugin"：走宿主的 /plugins/database/connections
// 接口与 DSH 认证（同源 cookie），与侧边栏页签共享同一个连接服务；
// standalone / 本地 preview 保持原有 /api/database/connections 本地端点。
const pluginWindow = (window as Window & { __DB_WINDOW_MODE__?: string }).__DB_WINDOW_MODE__ === 'plugin'
// 会话归属来自侧边栏页带过来的地址参数：与侧边栏页签共用同一份执行历史与 AI 协作视图。
const windowConversationId = new URLSearchParams(location.search).get('conversationId') || ''
const windowPaneId = new URLSearchParams(location.search).get('paneId') || (pluginWindow ? 'window' : 'preview')
// 回执给侧边栏页：页面确实加载起来了，可以关掉它完成「搬家」。
if (pluginWindow) announceWindowReady()

/** 启动期异常可视化：白屏没有任何线索，这里直接把原因写到页面上。 */
function showFatal(message: string): void {
  const host = document.getElementById('app')
  if (!host) return
  host.innerHTML = ''
  const box = document.createElement('div')
  box.style.cssText = 'padding:16px;font:13px/1.6 ui-sans-serif,system-ui,sans-serif;color:#b42318;white-space:pre-wrap'
  box.textContent = `工作台加载失败：${message}\n\n请升级浏览器后重试，或回到 DSH 侧边栏使用。`
  host.append(box)
}
/** ResizeObserver 的循环告警是浏览器良性事件，不能当成工作台启动失败。 */
function isBenign(message: string): boolean {
  return message.includes('ResizeObserver loop')
}
let containedError: Error | undefined
window.addEventListener('error', event => {
  if (event.error === containedError || isBenign(event.message)) return
  const message = event.message || '脚本执行错误'
  showFatal(message)
})
window.addEventListener('unhandledrejection', event => {
  const message = String(event.reason ?? '未处理的异步错误')
  if (isBenign(message) || event.reason === containedError) return
  showFatal(message)
})

const bootAt = performance.now()
createRoot(document.getElementById('app')!).render(<WorkspaceErrorBoundary resetKey={windowConversationId} onError={error => { containedError = error }}>
  {pluginWindow
    ? <DatabaseWorkspace conversationId={windowConversationId} paneId={windowPaneId} windowMode />
    : <DatabaseWorkspace conversationId="local-preview" paneId="preview" preview />}
</WorkspaceErrorBoundary>)
if (pluginWindow) {
  // 打开耗时基线：HTML 到达 → bundle 执行 → 首帧。用 DevTools 对照优化前后。
  requestAnimationFrame(() => {
    console.info('[db-window] first-frame', Math.round(performance.now() - bootAt), 'ms')
  })
}
