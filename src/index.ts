import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import z from '@deepseek-ai/schemastery'
import { registerDatabase, tryRegisterDatabase } from './host/register.ts'
import { statusRoute } from './host-contract.ts'

export const name = 'database'
// cordis 4.2：访问嵌套服务属性也要求显式 inject（缺了就 throw "cannot get property ... without inject"）。
// connection.authentication 用于匿名路由内自验 DSH 会话（windowAuth）；官方 authentication-token 插件同款写法。
// approval：开启 `confirmSitWrites` 后，SIT 的 AI 写入要人工确认一次。
export const inject = ['connection', 'connection.authentication', 'webServer', 'sessions', 'tools', 'approval']

export interface Config {
  /** 开启后，AI 在 SIT 环境执行 DML/DDL 前会请求一次人工批准；关闭时与以前一致（直接执行）。 */
  confirmSitWrites?: boolean
}

export const Config: z<Config> = z.object({
  confirmSitWrites: z.boolean().default(false).description('SIT 环境的 AI 写入是否需要人工确认。默认关闭：SIT 直接执行，UAT/PVT 仍只读。'),
})

export { registerDatabase, tryRegisterDatabase }

export function apply(ctx: Context, config?: Config): void {
  const workerUrl = new URL('./connection-worker.mjs', import.meta.url)
  const registration = tryRegisterDatabase(ctx, workerUrl, { confirmSitWrites: config?.confirmSitWrites === true })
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
