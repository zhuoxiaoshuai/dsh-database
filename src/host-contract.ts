import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-session'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-tools'

// 无 runtime 的发布基线；实际能力由 statusRoute 的 runtime 状态覆盖。
export const readiness = Object.freeze({
  stage: 'alpha-readonly', executionEnabled: true, maintenanceEnabled: false, releaseAllowed: false, connectionEnabled: true,
  mysql: '8.x target; live verification pending',
  oracle: '19c provisional target; server version and live verification pending',
  oceanbaseOracle: '3.2.3 series direct connection; JDBC 2.4.11 candidate; live verification NOT_RUN',
})

export type HostContext = Context

export function statusForSession(sessions: HostContext['sessions'], sessionId: unknown) {
  if (typeof sessionId !== 'string' || sessionId.length > 160 || !sessionId || !sessions.get(SessionId(sessionId))) throw new Error('请先选择有效的 DSH 对话。')
  return { ...readiness, conversationId: sessionId }
}

export function statusRoute(ctx: HostContext, req: IncomingMessage, res: ServerResponse, runtime?: { available: boolean; error?: string; storageDegraded(): boolean; resultFileWarnings?(conversationId?: string): readonly unknown[] }): void {
  // dsh 0.2.x：路由默认 required，webServer 准入后才进 handler，认证检查由宿主承担。
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  if (req.method !== 'GET') { res.writeHead(405); res.end(JSON.stringify({ error: '不支持此操作。' })); return }
  const id = new URL(req.url || '', 'http://localhost').searchParams.get('conversationId')
  let baseline: ReturnType<typeof statusForSession>
  // 仅会话无效回 404；runtime 内部异常（如存储降级读取失败）上抛由外层回 503，不误报为「无效对话」。
  try { baseline = statusForSession(ctx.sessions, id) }
  catch { res.writeHead(404); res.end(JSON.stringify({ error: '请选择有效对话。' })); return }
  const status = runtime ? { ...baseline, stage: 'alpha', moduleAvailable: runtime.available,
    executionEnabled: runtime.available, connectionEnabled: runtime.available, maintenanceEnabled: runtime.available,
    storageDegraded: runtime.storageDegraded(), ...(runtime.error ? { moduleError: runtime.error } : {}),
    // 结果文件清理失败告警：JSON 文件属会话工作区，单列一处，不并入 storageDegraded。
    ...(runtime.resultFileWarnings ? { resultFileWarnings: runtime.resultFileWarnings(id ?? undefined) } : {}),
    capabilities: { sql: runtime.available, redis: runtime.available, kafkaReadonly: runtime.available },
    acceptance: { mysql: 'NOT_RUN', oracle: 'NOT_RUN', oceanbaseOracle: 'NOT_RUN', redis: 'NOT_RUN', kafka: 'NOT_RUN', desktop: 'NOT_RUN', model: 'NOT_RUN' } } : baseline
  res.writeHead(200); res.end(JSON.stringify(status))
}
