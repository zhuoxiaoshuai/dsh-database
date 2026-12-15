import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { SessionId } from '@deepseek-ai/dsh-session'
import { ConnectionService } from './connection-service.ts'
import { connectionApi } from './connection-api.ts'
import { ExecutionStore } from './execution-store.ts'
import { sourceAiModules } from './data-sources/ai-modules.ts'
import type { RedactionRule } from './ai-redaction.ts'
import { aiToolRegistration } from './ai-tool-registration.ts'
import { createWriteApprover } from './write-approval.ts'
import { createAuditLog } from './audit-log.ts'
import { sharedDatabaseRoot } from './dsh-home.ts'
import { normalizePaneId } from './pane-store.ts'
import { removeResultFiles, type ResultFileFs, type ResultFileWarning } from './result-file.ts'
import { defaultAssetsDir } from './assets.ts'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'

export interface DatabaseTargetChild {
  readonly id: string
  readonly label: string
}

export interface DatabaseTarget {
  readonly id: string
  readonly label: string
  readonly environment?: string
  readonly readOnly?: boolean
  /** 连接下已缓存的数据库/schema；没有就不展示二级选择。 */
  readonly children?: readonly DatabaseTargetChild[]
}

export interface DatabaseRegistration {
  available: boolean
  error?: string
  storageDegraded(): boolean
  /** 工作集目标快照；每次调用现取，连接增删后不用重启。 */
  targets?(): readonly DatabaseTarget[]
  /** 已注册且接受 connectionId 的插件工具。 */
  worksetTools?: readonly string[]
  /** 结果文件清理失败告警（按会话过滤）；结果文件属会话工作区，不计入 storageDegraded。 */
  resultFileWarnings?(conversationId?: string): readonly ResultFileWarning[]
  dispose(): Promise<void>
}

/** 仅用于 AI 工具与窗口委托校验活会话；工作台 HTTP 认证由 webServer auth 准入完成。 */
export function conversationOwnerId(id: string): boolean {
  return typeof id === 'string' && !!id && id.length <= 160
}

/** 结果文件交付默认阈值：结果行数超过该值才写文件。 */
export const DEFAULT_RESULT_FILE_MAX_ROWS = 500
/** 阈值上限，与插件配置 schema 保持一致。 */
export const RESULT_FILE_MAX_ROWS_LIMIT = 10000

/** 结果行数阈值归一化到 1–10000；非法值退回默认值。 */
function normalizeResultFileMaxRows(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_RESULT_FILE_MAX_ROWS
  return Math.min(RESULT_FILE_MAX_ROWS_LIMIT, Math.max(1, Math.floor(value)))
}

export interface DatabaseRegistrationOptions {
  /** SIT 的 AI 写入是否先请求人工批准。 */
  confirmSitWrites?: boolean
  /** 大结果文件交付开关；缺省开启。 */
  resultFilesEnabled?: boolean
  /** 触发文件交付的行数阈值，范围 1–10000，默认 500。 */
  resultFileMaxRows?: number
}

/** 窗口页授权 cookie 名：DSH Desktop 的 webview 不能开新页签，改由宿主拉起系统浏览器。
 *  一次性委托 token 只用于首次换取短时 HttpOnly 会话 cookie，不作为可复用 bearer credential。 */
const WINDOW_COOKIE = 'db_window'
const WINDOW_HANDOFF_TTL_MS = 60_000
/** 窗口页是「搬家」后的长期工作台：每次认证请求滑动续期，避免 30 分钟到点整页失效。 */
const WINDOW_SESSION_TTL_MS = 8 * 60 * 60_000
const WINDOW_TOKEN_CAP = 128
const RETURN_WAITER_CAP = 64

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

export function tryRegisterDatabase(rawContext: Context, workerUrl: URL, options?: Parameters<typeof registerDatabase>[2]): DatabaseRegistration {
  try {
    return registerDatabase(rawContext, workerUrl, options)
  } catch (error) {
    console.warn('[database] 数据库模块未能启动。', error)
    return { available: false, error: error instanceof Error ? error.message : '注册失败', storageDegraded: () => false, async dispose() {} }
  }
}

/** 脱敏规则的现读端口：每次 AI 结果脱敏时调用，保存规则后无需重启或重连。 */
export function createRedactionRuleReader(
  service: { list(): readonly { id: string; settings?: { redactionRules?: RedactionRule[] } }[] },
): () => RedactionRule[] {
  return () => service.list().flatMap(connection =>
    (connection.settings?.redactionRules ?? []).map(rule =>
      rule.connectionId ? rule : { ...rule, connectionId: connection.id }))
}

export function registerDatabase(ctx: Context, workerUrl: URL, options?: DatabaseRegistrationOptions): DatabaseRegistration {
  const liveOwner = (id: string) => {
    if (!conversationOwnerId(id)) return false
    try { return !!ctx.sessions.get(SessionId(id)) } catch { return false }
  }
  // 执行记录改异步落盘：序列化留在调用线程，写盘排队执行，工具链路不再被同步 IO 切碎
  const executions = new ExecutionStore(undefined, 'async')
  const service = new ConnectionService({ sessionValid: conversationOwnerId, workerUrl, executions, warmOptions: { enabled: true } })
  let stopApi: () => void = () => {}
  let stopRemoved = () => {}
  // 捕获每个工具的 disposer：注册中途失败回滚或插件释放时逐一卸载，避免悬空工具指向已释放服务。
  const toolDisposers: Array<() => void> = []
  const worksetTools: string[] = []
  // 结果文件清理失败告警：结果文件属会话工作区，只在这里留痕，不并入 storageDegraded。
  const resultFileWarnings: ResultFileWarning[] = []
  const unregisterTools = (): void => { for (const dispose of toolDisposers.splice(0)) { try { dispose() } catch { /* 宿主可能已随 ctx 卸载 */ } } }
  const disposeStep = async (label: string, run: () => unknown): Promise<void> => {
    try { await run() }
    catch (error) { console.warn(`[database] 释放失败（${label}）。`, error instanceof Error ? error.message : 'unknown') }
  }
  const disposeRoutes = async (): Promise<void> => {
    for (const stop of stopWindowRoutes.splice(0)) await disposeStep('window-route', stop)
    await disposeStep('connection-route', stopApi)
  }
  const disposeService = (): Promise<void> => disposeStep('connection-service', () => service.dispose())
  // 「在浏览器打开」：在 DSH 自己的 Web 服务器上伺服完整工作台页面（同源、同一个连接服务），
  // 不另起端口；浏览器页签与侧边栏页签共享连接与登录态，关闭页签无需任何清理。
  const stopWindowRoutes: Array<() => void> = []
  const windowTokens = new WindowTokenStore()
  /** 「收回 DSH」待办：按窗口 nonce 分开存放，侧栏每次只消费一条。 */
  const pendingReturns = new Map<string, { conversationId: string; at: number }>()
  const RETURN_TOKEN_TTL_MS = 5 * 60 * 1000
  type ReturnWaiter = { nonce?: string; finish(value: { conversationId: string } | undefined): void }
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
  type WindowAuth = { granted: true; grant?: WindowGrant; token?: string } | { granted: false; status: 401 | 403 | 503 }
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
  try {
    const requestedConversation = (req: IncomingMessage): string => new URL(req.url || '', 'http://localhost').searchParams.get('conversationId') || ''
    /** 页签身份：宿主 tab.id，取不到时客户端降级为 local-<uiKey>；非法值按「没有页签」处理。 */
    const requestedPane = (req: IncomingMessage): string | undefined => normalizePaneId(new URL(req.url || '', 'http://localhost').searchParams.get('paneId'))
    const handleConnections = (req: IncomingMessage, res: ServerResponse, executionOwner: string, paneId?: string): void => {
      void connectionApi(service, executions, executionOwner, req, res, paneId)
    }
    const rejectConversation = (res: ServerResponse): void => {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ error: '当前对话已失效。' }))
    }
    // 当前 Host 的同源 API：由 webServer 默认 required 准入；对话 id 必须仍存在于会话服务。
    stopApi = ctx.webServer.register({
      kind: 'exact', path: '/plugins/database/connections',
      handler(req, res, _peer) {
        const conversation = requestedConversation(req)
        if (conversation && !liveOwner(conversation)) { rejectConversation(res); return }
        handleConnections(req, res, conversation, requestedPane(req))
      },
    })
    // 系统浏览器没有 DSH 会话 cookie，只有独立匿名入口接受 admit 或一次性委托 token。
    stopWindowRoutes.push(ctx.webServer.register({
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
          handleConnections(req, res, auth.grant.conversationId, requestedPane(req))
          return
        }
        if (requested && !liveOwner(requested)) { rejectConversation(res); return }
        handleConnections(req, res, requested, requestedPane(req))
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
      stopWindowRoutes.push(ctx.webServer.register({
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
    stopWindowRoutes.push(ctx.webServer.register({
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
        if (conversation && !liveOwner(conversation)) { send(404, { error: '当前对话已失效。' }); return }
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
    stopWindowRoutes.push(ctx.webServer.register({
      kind: 'exact', path: '/plugins/database/window/return', auth: 'anonymous',
      handler(req, res) {
        if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
        const auth = windowAuth(req)
        if (!auth.granted) { res.writeHead(auth.status); res.end(); return }
        const url = new URL(req.url || '', 'http://localhost')
        const requested = url.searchParams.get('conversationId') || ''
        if (!auth.grant && requested && !liveOwner(requested)) { res.writeHead(404); res.end(); return }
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
    stopWindowRoutes.push(ctx.webServer.register({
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
    // 结果文件写在会话工作区：会话删除时先取 cwd 与 fs，删完执行记录再清 `<cwd>/.dsh/database-results/<executionId>.csv`。
    const hostFs = (): ResultFileFs | undefined => {
      try {
        // ctx.get 不走 inject 校验：宿主没有 fs 服务时返回 undefined，不影响工具加载。
        const fs = ctx.get('fs', false)
        return fs && typeof fs.resolve === 'function' ? fs as ResultFileFs : undefined
      } catch { return undefined }
    }
    const sessionCwdOf = (id: string): string | undefined => {
      try {
        const cwd = ctx.sessions.get(SessionId(id))?.header?.cwd
        return typeof cwd === 'string' && cwd.length > 0 ? cwd : undefined
      } catch { return undefined }
    }
    stopRemoved = ctx.on('api-session/removed', (id: SessionId) => {
      // 告警必须带 conversationId：残留只能按会话定位，不能只报「清理失败」。
      const conversationId = String(id)
      void (async () => {
        const executionIds = service.executionIdsFor(conversationId)
        const cwd = sessionCwdOf(conversationId)
        await service.releaseOwner(conversationId)
        // 会话删除只清 AI 侧执行记录：页签布局与连接定义不参与清理。
        const removed = service.purgeConversation(conversationId)
        const files = await removeResultFiles({ fs: hostFs(), cwd, conversationId, executionIds })
        if (files.failed.length) {
          // 四字段告警：会话、执行、文件路径、原因，残留可按任一维度定位。
          const detail = files.failed.map(file => `${file.executionId} ${file.path} ${file.reason}`).join('；')
          console.warn(`[database] 会话 ${conversationId} 结果文件清理失败 ${files.failed.length} 个：${detail}`)
        } else if (executionIds.length && (!cwd || !hostFs())) {
          // 只有「定位不到工作区」才是异常；文件本来就不存在是正常跳过，不能误报。
          console.warn(`[database] 会话 ${conversationId} 的工作区或文件服务不可用，${files.skipped} 个结果文件未清理（.dsh/database-results）`)
        }
        if (removed) console.info(`[database] 已清理会话 ${conversationId} 执行记录 ${removed} 条、结果文件 ${files.removed} 个。`)
      })().catch(error => { console.warn(`[database] 会话 ${conversationId} 清理失败，可能残留执行记录或结果文件。`, error instanceof Error ? error.message : 'unknown') })
    })
    const registered = new Map<string, unknown>()
    const confirmSitWrites = options?.confirmSitWrites === true
    // 每次结果脱敏现读连接设置，规则保存后立即生效；注册时不再冻结数组。
    const redactionRules = createRedactionRuleReader(service)
    // 审计落盘目录跨 profile 共享；惰性创建，构造阶段不建目录也不抛异常。
    const audit = createAuditLog({
      directory: join(sharedDatabaseRoot(), 'audit'),
      onError: message => { console.warn(`[database] ${message}`) },
    })
    // 告警只留最近 50 条，防止长会话无限增长。
    const recordResultFileWarning = (warning: ResultFileWarning) => {
      if (resultFileWarnings.length >= 50) resultFileWarnings.shift()
      resultFileWarnings.push(warning)
    }
    const gatedContext={
      defineTool,
      tools: { register: aiToolRegistration(tool => {
        const definition = tool as ToolDefinition
        const dispose = ctx.tools.register(definition)
        toolDisposers.push(dispose)
        const schema = definition.parameters as { properties?: Record<string, unknown> } | undefined
        if (schema?.properties !== undefined && Object.prototype.hasOwnProperty.call(schema.properties, 'connectionId')) {
          worksetTools.push(definition.name)
        }
        return dispose
      }, service, liveOwner) },
      audit,
      // 开关关闭时工厂返回 undefined：24 个工具的写入路径保持原样。
      writeApproval: (execution: Parameters<typeof createWriteApprover>[1]) => createWriteApprover(ctx, execution, { enabled: confirmSitWrites, toolName: 'database_execute_sql', audit, source: 'sql' }),
      // 大结果文件交付：阈值与开关来自插件配置，fs/cwd 按调用现取，缺失时降级为内联。
      resultFiles: { enabled: options?.resultFilesEnabled !== false, maxRows: normalizeResultFileMaxRows(options?.resultFileMaxRows) },
      fs: hostFs,
      sessionCwd: sessionCwdOf,
      resultFileWarnings: recordResultFileWarning,
    }
    for (const id of sourceAiModules.ids()) {
      const ai = sourceAiModules.get(id)
      if (!ai) continue
      const previous = registered.get(ai.key)
      if (previous && previous !== ai.register) throw new Error(`AI 工具组重复且实现不一致：${ai.key}`)
      if (previous) continue
      registered.set(ai.key, ai.register)
      ai.register(gatedContext, service, executions, liveOwner, redactionRules)
    }
  } catch (error) {
    try { stopRemoved() } catch (stopError) { console.warn('[database] 移除会话监听失败。', stopError instanceof Error ? stopError.message : 'unknown') }
    unregisterTools()
    void (async () => { await disposeRoutes(); await disposeService() })()
    throw error
  }
  return {
    available: true,
    worksetTools,
    storageDegraded: () => executions.storageDegraded || service.storageDegraded,
    // 诊断用：结果文件清理失败告警，按会话过滤；不影响 storageDegraded。
    resultFileWarnings: (conversationId?: string) => resultFileWarnings
      .filter(warning => conversationId === undefined || warning.conversationId === conversationId)
      .map(warning => ({ ...warning })),
    targets: () => {
      try {
        return service.list().map(connection => ({
          id: connection.id,
          label: `${connection.name} · ${connection.environment.toUpperCase()}`,
          ...(connection.environment === 'unset' ? {} : { environment: connection.environment }),
          readOnly: connection.environment !== 'sit',
          ...(Array.isArray(connection.databases) && connection.databases.length > 0
            ? { children: connection.databases.map(database => ({ id: database, label: database })) }
            : {}),
        }))
      } catch {
        return []
      }
    },
    async dispose() {
      await disposeStep('session-listener', stopRemoved)
      unregisterTools()
      await disposeRoutes()
      await disposeService()
    },
  }
}
