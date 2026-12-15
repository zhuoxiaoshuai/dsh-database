/**
 * 「在浏览器打开」的两条出口。
 *
 * - 浏览器版 DSH：同源 `window.open` 直接新页签，带 DSH 会话 cookie；
 * - DSH Desktop：内嵌 webview 拦截 `window.open`（点了没反应），改走宿主路由
 *   `/plugins/database/window-open`，由宿主签发一次性授权并拉起系统默认浏览器。
 *
 * 两条出口都指向宿主伺服的同一个工作台页面，连接与登录态和侧边栏页签完全共享，
 * 不额外监听端口，关闭页签无需任何清理。
 */
export const DB_WINDOW_PATH = '/plugins/database/window'

/** 窗口页地址：带上会话归属，浏览器页与侧边栏页才会落在同一个执行历史 / AI 协作视图里。 */
function windowUrl(conversationId: string): string {
  return `${DB_WINDOW_PATH}?conversationId=${encodeURIComponent(conversationId)}`
}

/** 窗口页加载完成后经同源 BroadcastChannel 回执；只有拿到回执才认为搬家成功、可以关本页。 */
const READY_CHANNEL = 'dsh-database:window'

/** 运行在 DSH Desktop 的内置应用页面（`dsh-app://app/`）。 */
function isDesktopShell(): boolean {
  return typeof location !== 'undefined' && location.protocol === 'dsh-app:'
}

/**
 * Desktop：先让宿主签发绝对地址，再由 Electron 主进程 `shell.openExternal` 唤起。
 * 与账号登录走同一条路径，省掉 Host 进程 spawn 浏览器的一跳。
 */
async function requestWindowUrl(conversationId: string): Promise<string | undefined> {
  try {
    const response = await fetch(`/plugins/database/window-open?urlOnly=1&conversationId=${encodeURIComponent(conversationId)}`, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
    })
    if (!response.ok) return undefined
    const body = await response.json() as { url?: unknown }
    return typeof body.url === 'string' ? body.url : undefined
  } catch {
    return undefined
  }
}

export async function openWorkbenchWindow(conversationId: string): Promise<void> {
  if (isDesktopShell()) {
    const absolute = await requestWindowUrl(conversationId)
    if (absolute !== undefined) {
      // 主进程对 http(s) 调用 shell.openExternal 后一律 deny，渲染层拿不到返回值，
      // 因此这里不再判断 window.open 的返回，也不重复走 spawn。
      window.open(absolute, '_blank')
      return
    }
  } else if (window.open(windowUrl(conversationId), '_blank') && await waitForWindowReady(3000)) {
    return
  }
  const response = await fetch(`/plugins/database/window-open?conversationId=${encodeURIComponent(conversationId)}`, { method: 'POST', credentials: 'same-origin', cache: 'no-store' })
  const body = await response.json().catch(() => undefined) as { url?: string; error?: string } | undefined
  if (!response.ok || typeof body?.url !== 'string') throw new Error(body?.error || `无法打开浏览器工作台（${response.status}）。`)
}

/** 窗口页「收回 DSH」通道；浏览器版同源页签可即时收到，Desktop 由宿主路由兜底。 */
const RETURN_CHANNEL = 'dsh-database:window-return'

/**
 * 把工作台收回 DSH：重新打开侧边栏页签并关闭当前窗口。
 *
 * - 浏览器版 DSH：同源页签，BroadcastChannel 可即时通知；
 * - DSH Desktop：窗口在系统浏览器里，没有 DSH 会话，改由宿主记录待返回标记，
 *   DSH 侧栏轮询到后重新打开页签。
 */
export async function returnWorkbenchToDsh(conversationId: string): Promise<void> {
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel(RETURN_CHANNEL)
    channel.postMessage('return')
    channel.close()
  }
  const response = await fetch(`/plugins/database/window/return?conversationId=${encodeURIComponent(conversationId)}`, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
  })
  if (!response.ok) throw new Error(`无法收回工作台（${response.status}）。`)
  // 系统浏览器通常拒绝脚本关闭标签页；关不掉时页面保留提示，由用户手动关闭。
  window.close()
}

/** 窗口页自身广播「已加载」，供侧边栏页确认。 */
export function announceWindowReady(): void {
  if (typeof BroadcastChannel === 'undefined') return
  const channel = new BroadcastChannel(READY_CHANNEL)
  channel.postMessage('ready')
  channel.close()
}

function waitForWindowReady(timeoutMs: number): Promise<boolean> {
  // 没有 BroadcastChannel 的宿主无法确认，按已打开处理，避免再走系统浏览器开第二份
  if (typeof BroadcastChannel === 'undefined') return Promise.resolve(true)
  return new Promise(resolve => {
    const channel = new BroadcastChannel(READY_CHANNEL)
    const timer = setTimeout(() => { channel.close(); resolve(false) }, timeoutMs)
    channel.onmessage = event => {
      if (event.data !== 'ready') return
      clearTimeout(timer)
      channel.close()
      resolve(true)
    }
  })
}
