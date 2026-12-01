import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import { registerDatabase, tryRegisterDatabase } from './host/register.ts'
import { statusRoute } from './host-contract.ts'

export const name = 'database'
// cordis 4.2：访问嵌套服务属性也要求显式 inject（缺了就 throw "cannot get property ... without inject"）。
// connection.authentication 用于匿名路由内自验 DSH 会话（windowAuth）；官方 authentication-token 插件同款写法。
export const inject = ['connection', 'connection.authentication', 'webServer', 'sessions', 'tools']
export { registerDatabase, tryRegisterDatabase }

export function apply(ctx: Context): void {
  const workerUrl = new URL('./connection-worker.mjs', import.meta.url)
  const registration = tryRegisterDatabase(ctx, workerUrl)
  ctx.effect(() => async () => { await registration.dispose() }, 'database: dispose')
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/plugins/database/status', handler: (req, res, _peer) => {
    try { statusRoute(ctx, req, res, registration) }
    catch {
      if (res.writableEnded || res.destroyed) return
      if (res.headersSent) { res.destroy(); return }
      res.writeHead(503, {'Content-Type':'application/json; charset=utf-8'}); res.end('{"error":"数据库状态暂时不可用。"}')
    }
  } }), 'database: status route')
}
