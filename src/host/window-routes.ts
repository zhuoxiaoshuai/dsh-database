import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import { defaultAssetsDir } from './assets.ts'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'

export const WINDOW_COOKIE = 'db_window'
const WINDOW_HANDOFF_TTL_MS = 60_000
/** 窗口页是「搬家」后的长期工作台：每次认证请求滑动续期，避免 30 分钟到点整页失效。 */
const WINDOW_SESSION_TTL_MS = 8 * 60 * 60_000
const WINDOW_TOKEN_CAP = 128
const RETURN_WAITER_CAP = 64
const RETURN_TOKEN_TTL_MS = 5 * 60 * 1000

export type WindowGrant = { peerId: string; conversationId: string; nonce: string }

/** One-time browser handoff plus a short-lived cookie session, both bound to the opening peer/conversation. */
export class WindowTokenStore {
  #handoffs = new Map<string, { grant: WindowGrant; expiresAt: number }>()
  #sessions = new Map<string, { grant: WindowGrant; expiresAt: number }>()
  readonly #now: () => number
  readonly #handoffTtlMs: number
  readonly #sessionTtlMs: number
  constructor(options: { now?: () => number; handoffTtlMs?: number; sessionTtlMs?: number } = {}) {
    this.#now = options.now || Date.now
    this.#handoffTtlMs = options.handoffTtlMs ?? WINDOW_HANDOFF_TTL_MS
    this.#sessionTtlMs = options.sessionTtlMs ?? WINDOW_SESSION_TTL_MS
  }
  #purge(): void {
    const now = this.#now()
    for (const [token, entry] of this.#handoffs) if (entry.expiresAt <= now) this.#handoffs.delete(token)
    for (const [token, entry] of this.#sessions) if (entry.expiresAt <= now) this.#sessions.delete(token)
  }
  issue(peerId: string, conversationId: string): { token: string; nonce: string } {
    this.#purge()
    if (this.#handoffs.size + this.#sessions.size >= WINDOW_TOKEN_CAP) throw new Error('浏览器工作台授权数量已达上限。')
    const grant: WindowGrant = { peerId, conversationId, nonce: randomBytes(12).toString('hex') }
    const token = randomBytes(24).toString('hex')
    this.#handoffs.set(token, { grant, expiresAt: this.#now() + this.#handoffTtlMs })
    return { token, nonce: grant.nonce }
  }
  consumeHandoff(token: string): { grant: WindowGrant; sessionToken: string } | undefined {
    this.#purge()
    const entry = this.#handoffs.get(token)
    if (!entry) return undefined
    this.#handoffs.delete(token)
    const sessionToken = randomBytes(24).toString('hex')
    this.#sessions.set(sessionToken, { grant: entry.grant, expiresAt: this.#now() + this.#sessionTtlMs })
    return { grant: entry.grant, sessionToken }
  }
  authenticateSession(token: string): WindowGrant | undefined {
    this.#purge()
    const entry = this.#sessions.get(token)
    if (!entry) return undefined
    // 滑动续期：窗口页持续轮询时，服务端与浏览器 cookie 的有效期一起顺延。
    entry.expiresAt = this.#now() + this.#sessionTtlMs
    return entry.grant
  }
}

function cookieValue(request: IncomingMessage, name: string): string | undefined {
  const entry = (request.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith(`${name}=`))
  return entry?.slice(name.length + 1)
}

/** Host 头必须是回环地址（可带端口），否则拒绝生成窗口地址：不信任外部传入的 Host。 */
export function loopbackOrigin(hostHeader: string | undefined): string | undefined {
  const host = hostHeader?.trim()
  if (!host) return undefined
  const match = /^(127(?:\.\d{1,3}){3}|\[::1\]|localhost)(?::\d{1,5})?$/i.exec(host)
  return match ? `http://${host}` : undefined
}

/** 用系统默认浏览器打开 URL；Desktop 的 webview 拦截 window.open，只能由宿主进程拉起。 */
export function launchSystemBrowser(url: string): void {
  const spec = process.platform === 'win32'
    ? { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] }
    : process.platform === 'darwin' ? { command: 'open', args: [url] } : { command: 'xdg-open', args: [url] }
  const child = spawn(spec.command, spec.args, { detached: true, stdio: 'ignore', windowsHide: true })
  child.on('error', () => { /* 缺少默认浏览器：页面地址已在响应里返回给用户 */ })
  child.unref()
}

export interface WindowRouteOptions {
  liveOwner(id: string): boolean
  handleConnections(req: IncomingMessage, res: ServerResponse, executionOwner: string): void
}

type WindowAuth = { granted: true; grant?: WindowGrant; token?: string } | { granted: false; status: 401 | 403 | 503 }
type ReturnWaiter = { nonce?: string; finish(value: { conversationId: string } | undefined): void }

/** 注册系统浏览器工作台所需的匿名窗口路由；返回的 disposer 由调用方统一释放。 */
export function registerWindowRoutes(ctx: Context, options: WindowRouteOptions): Array<() => void> {
  const stops: Array<() => void> = []
  const windowTokens = new WindowTokenStore()
  /** 「收回 DSH」待办：按窗口 nonce 分开存放，侧栏每次只消费一条。 */
  const pendingReturns = new Map<string, { conversationId: string; at: number }>()
  /** 长轮询等待者：POST 只唤醒匹配 nonce 的一个等待者，没有 nonce 时唤醒最早的一个。 */
  const returnWaiters = new Set<ReturnWaiter>()
  const wakeReturnWaiter = (nonce: string, value: { conversationId: string }): boolean => {
    const waiters = [...returnWaiters]
    const waiter = waiters.find(item => item.nonce === nonce) || waiters.find(item => item.nonce === undefined)
    if (!waiter) return false
    waiter.finish(value)
    return true
  }
  const windowCookieHeader = (token: string) => `${WINDOW_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/plugins/database; Max-Age=${Math.floor(WINDOW_SESSION_TTL_MS / 1000)}`
  /**
   * dsh 0.2.2-rc.5 起 WebServer 不再向 handler 传 peer，认证要在路由内自己做。
   * 这里用 connection.admit 验证调用方的浏览器凭据；认证服务不可用时返回 undefined。
   */
  const admitRequest = (req: IncomingMessage): { peer: { id?: string } } | { rejection: 401 | 403 | 503 } | undefined => {
    try {
      // ctx.get 不走 inject 校验：connection 服务在新旧宿主都在，nested authentication 已移除。
      const connection = ctx.get('connection') as HostConnectionHandle | undefined
      const admission = connection?.admit({
        headers: req.headers, method: req.method,
        url: new URL(req.url || '/', 'http://x').href, socket: req.socket,
      })
      if (admission !== undefined && 'peer' in admission) return { peer: admission.peer as { id?: string } }
      if (admission !== undefined) return { rejection: admission.rejection }
    } catch { /* 认证服务不可用时按未认证处理。 */ }
    return undefined
  }
  /** 窗口页与窗口 API 的认证：一次性委托 token 优先，其次 DSH admit，最后滑动续期的 cookie 会话。 */
  const windowAuth = (req: IncomingMessage): WindowAuth => {
    const fromQuery = new URL(req.url || '', 'http://localhost').searchParams.get(WINDOW_COOKIE) || undefined
    if (fromQuery) {
      const rotated = windowTokens.consumeHandoff(fromQuery)
      if (rotated) return { granted: true, grant: rotated.grant, token: rotated.sessionToken }
    }
    const admission = admitRequest(req)
    if (admission !== undefined && 'peer' in admission) return { granted: true }
    const cookie = cookieValue(req, WINDOW_COOKIE)
    const grant = cookie ? windowTokens.authenticateSession(cookie) : undefined
    // 会话 cookie 每次通过都回写一次，让浏览器端 Max-Age 与服务端过期时间同步顺延。
    return grant === undefined
      ? { granted: false, status: admission !== undefined && 'rejection' in admission ? admission.rejection : 401 }
      : { granted: true, grant, token: cookie }
  }
  const requestedConversation = (req: IncomingMessage): string => new URL(req.url || '', 'http://localhost').searchParams.get('conversationId') || ''
  const rejectConversation = (res: ServerResponse): void => {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({ error: '当前对话已失效。' }))
  }

  // 系统浏览器没有 DSH 会话 cookie，只有独立匿名入口接受 admit 或一次性委托 token。
  stops.push(ctx.webServer.register({
    kind: 'exact', path: '/plugins/database/window/connections', auth: 'anonymous',
    handler(req, res) {
      const auth = windowAuth(req)
      if (!auth.granted) {
        res.writeHead(auth.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify({ error: auth.status === 503 ? '请求被拒绝，请刷新工作台。' : '需要通过 DSH 认证访问，请刷新工作台。' }))
        return
      }
      const requested = requestedConversation(req)
      if (auth.token) {
        res.setHeader('Set-Cookie', windowCookieHeader(auth.token))
        res.setHeader('Vary', 'Cookie')
      }
      if (auth.grant) {
        // The window credential is authoritative; a query-string conversation cannot switch owners.
        options.handleConnections(req, res, auth.grant.conversationId)
        return
      }
      if (requested && !options.liveOwner(requested)) { rejectConversation(res); return }
      options.handleConnections(req, res, requested)
    },
  }))
  // 浏览器窗口页：复用自包含的 preview 产物；窗口 API 使用独立匿名路由与一次性委托 token。
  const windowAssets: Readonly<Record<string, readonly [string, string]>> = {
    '/plugins/database/window': ['index.html', 'text/html'],
    '/plugins/database/window/preview.js': ['preview.js', 'text/javascript'],
    '/plugins/database/window/preview.css': ['preview.css', 'text/css'],
  }
  const assetsDir = defaultAssetsDir()
  // 资源内容与 etag 只读一次：窗口页每次打开都会重新请求，重复读盘与哈希没有意义。
  const assetCache = new Map<string, { body: Buffer; etag: string }>()
  const loadAsset = async (file: string): Promise<{ body: Buffer; etag: string }> => {
    const cached = assetCache.get(file)
    if (cached) return cached
    const body = await readFile(join(assetsDir, file))
    const etag = `"${createHash('sha256').update(body).digest('hex').slice(0, 16)}"`
    const entry = { body, etag }
    assetCache.set(file, entry)
    return entry
  }
  for (const [path, [file, contentType]] of Object.entries(windowAssets)) {
    stops.push(ctx.webServer.register({
      kind: 'exact',
      path,
      auth: 'anonymous',
      handler(req, res, _peer) {
        const auth = windowAuth(req)
        if (!auth.granted) {
          res.writeHead(auth.status, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('需要通过 DSH 认证访问，请回到工作台重新点击「在浏览器打开」。')
          return
        }
        if (req.method !== 'GET') { res.writeHead(405); res.end(); return }
        const requestUrl = new URL(req.url || '', 'http://localhost')
        void (async () => {
          try {
            let body: Buffer | string
            let etag: string | undefined
            if (contentType === 'text/html') {
              // HTML 引用版本化资源地址：bundle 变了 URL 就变，缓存自动失效。
              const [script, style] = await Promise.all([loadAsset('preview.js'), loadAsset('preview.css')])
              const version = (value: string): string => encodeURIComponent(value.slice(1, -1))
              body = (await readFile(join(assetsDir, file))).toString('utf8')
                .replace(/\/preview\.css/g, `/plugins/database/window/preview.css?v=${version(style.etag)}`)
                .replace(/\/preview\.js/g, `/plugins/database/window/preview.js?v=${version(script.etag)}`)
                // preview.html 的主题切换工具条只服务本地开发预览；窗口页是正式产物，隐藏它。
                .replace('</head>', '<style>#preview-theme{display:none}</style></head>')
                .replace('<script type="module"', `<script>window.__DB_WINDOW_MODE__="plugin";var q=new URLSearchParams(location.search);q.delete("${WINDOW_COOKIE}");var s=q.toString();history.replaceState(null,"",location.pathname+(s?"?"+s:""))</script><script type="module"`)
            } else {
              const asset = await loadAsset(file)
              etag = asset.etag
              // 第二次打开命中磁盘缓存与 code cache；版本参数一致才允许长期缓存。
              if (req.headers['if-none-match'] === etag) {
                res.writeHead(304, { ETag: etag, 'Cache-Control': 'private, max-age=31536000, immutable' })
                res.end()
                return
              }
              const versionMatched = requestUrl.searchParams.get('v') === etag.slice(1, -1)
              body = asset.body
              res.setHeader('Cache-Control', versionMatched ? 'private, max-age=31536000, immutable' : 'no-cache')
            }
            res.writeHead(200, { 'Content-Type': `${contentType}; charset=utf-8`, 'X-Content-Type-Options': 'nosniff',
              ...(contentType === 'text/html' ? { 'Cache-Control': 'no-store' } : {}),
              ...(etag === undefined ? {} : { ETag: etag }),
              // 首次带着 token 访问时换成 cookie，并把地址栏里的 token 清掉
              ...(auth.token === undefined ? {} : { 'Set-Cookie': windowCookieHeader(auth.token), Vary: 'Cookie' }) })
            res.end(body)
          } catch {
            res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
            res.end('工作台页面资源缺失，请先执行 npm run build。')
          }
        })()
      },
    }))
  }
  // Desktop 的 webview 里 window.open 无效，客户端退回这里：宿主签发一次性 token 并拉起系统浏览器。
  stops.push(ctx.webServer.register({
    kind: 'exact',
    path: '/plugins/database/window-open',
    handler(req, res, peer) {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify(body))
      }
      if (req.method !== 'POST') { send(405, { error: '仅支持 POST。' }); return }
      // 旧宿主由 WebServer 传入 peer；dsh 0.2.2-rc.5 的 handler 只有 (req, res)，改由 connection.admit 自证。
      const caller = peer ?? (() => {
        const admission = admitRequest(req)
        return admission !== undefined && 'peer' in admission ? admission.peer : undefined
      })()
      if (!caller) { send(401, { error: '需要通过 DSH 认证访问。' }); return }
      const origin = loopbackOrigin(req.headers.host)
      if (origin === undefined) { send(400, { error: '无法确定工作台地址（Host 非本机地址）。' }); return }
      const requestUrl = new URL(req.url || '', 'http://localhost')
      const conversation = requestUrl.searchParams.get('conversationId') || ''
      if (conversation && !options.liveOwner(conversation)) { send(404, { error: '当前对话已失效。' }); return }
      let issued: { token: string; nonce: string }
      try { issued = windowTokens.issue(String(caller.id ?? ''), conversation) }
      catch { send(429, { error: '浏览器工作台授权数量已达上限，请稍后重试。' }); return }
      const query = `${WINDOW_COOKIE}=${issued.token}&nonce=${issued.nonce}${conversation ? `&conversationId=${encodeURIComponent(conversation)}` : ''}`
      const url = `${origin}/plugins/database/window?${query}`
      // urlOnly：只签发地址，由渲染层交给 Electron 主进程 shell.openExternal 唤起。
      if (requestUrl.searchParams.get('urlOnly') === '1') { send(200, { url }); return }
      // spawn 的错误走异步 child.on('error')（已就地消化），同步 catch 不可达；地址已在响应里返回。
      launchSystemBrowser(url)
      send(200, { url })
    },
  }))
  // 窗口页写入「收回 DSH」待办：待办按窗口 nonce 分开，避免多个浏览器窗口互相覆盖。
  stops.push(ctx.webServer.register({
    kind: 'exact', path: '/plugins/database/window/return', auth: 'anonymous',
    handler(req, res) {
      if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
      const auth = windowAuth(req)
      if (!auth.granted) { res.writeHead(auth.status); res.end(); return }
      const url = new URL(req.url || '', 'http://localhost')
      const requested = url.searchParams.get('conversationId') || ''
      if (!auth.grant && requested && !options.liveOwner(requested)) { res.writeHead(404); res.end(); return }
      const conversationId = auth.grant?.conversationId ?? requested
      const nonce = auth.grant?.nonce || randomBytes(12).toString('hex')
      const value = { conversationId }
      for (const [key, pending] of pendingReturns) if (Date.now() - pending.at > RETURN_TOKEN_TTL_MS) pendingReturns.delete(key)
      pendingReturns.set(nonce, { conversationId, at: Date.now() })
      if (pendingReturns.size > WINDOW_TOKEN_CAP) pendingReturns.delete(pendingReturns.keys().next().value!)
      if (wakeReturnWaiter(nonce, value)) pendingReturns.delete(nonce)
      res.writeHead(204, { 'Cache-Control': 'no-store' })
      res.end()
    },
  }))
  // 侧栏长轮询取回待办：当前 Host 路由默认 required，不接受窗口委托 token。
  stops.push(ctx.webServer.register({
    kind: 'exact', path: '/plugins/database/window-return',
    handler(req, res, _peer) {
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify(body))
      }
      if (req.method !== 'GET') { json(405, { error: '仅支持 GET。' }); return }
      const url = new URL(req.url || '', 'http://localhost')
      const nonce = url.searchParams.get('nonce') || undefined
      const take = (): { conversationId: string } | undefined => {
        for (const [key, pending] of pendingReturns) {
          if (nonce && key !== nonce) continue
          pendingReturns.delete(key)
          return Date.now() - pending.at > RETURN_TOKEN_TTL_MS ? undefined : { conversationId: pending.conversationId }
        }
        return undefined
      }
      const immediate = take()
      if (immediate !== undefined) { json(200, immediate); return }
      if (returnWaiters.size >= RETURN_WAITER_CAP) { res.writeHead(503, { 'Cache-Control': 'no-store' }); res.end(); return }
      void (async () => {
        const result = await new Promise<{ conversationId: string } | undefined>((resolve) => {
          let settled = false
          const finish = (value: { conversationId: string } | undefined): void => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            returnWaiters.delete(waiter)
            resolve(value)
          }
          const waiter: ReturnWaiter = { nonce, finish }
          const timer = setTimeout(() => { finish(undefined) }, 25_000)
          returnWaiters.add(waiter)
          res.once('close', () => { finish(undefined) })
        })
        if (res.destroyed) return
        if (result === undefined) { res.writeHead(204, { 'Cache-Control': 'no-store' }); res.end(); return }
        json(200, result)
      })()
    },
  }))
  return stops
}