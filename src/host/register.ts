import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { SessionId } from '@deepseek-ai/dsh-session'
import { ConnectionService } from './connection-service.ts'
import { worksetTreeOf, type WorksetTreeNode } from './workset-tree.ts'
import { connectionApi } from './connection-api.ts'
import { ExecutionStore } from './execution-store.ts'
import { createAiGrantService } from './ai-grant-service.ts'
import { registerV2CandidateTools } from './ai-tools-v2.ts'
import { databaseWorksetPlanProvider, databaseWorksetPlanSource } from './database-workset-plan.ts'
import type { RedactionRule } from './ai-redaction.ts'
import { aiToolRegistration } from './ai-tool-registration.ts'
import { createWriteApprover } from './write-approval.ts'
import { createAuditLog } from './audit-log.ts'
import { registerWindowRoutes } from './window-routes.ts'
import { sharedDatabaseRoot } from './dsh-home.ts'
import { join } from 'node:path'

export interface DatabaseRegistration {
  available: boolean
  error?: string
  storageDegraded(): boolean
  /** 已注册且接受 connectionId 的插件工具。 */
  worksetTools?: readonly string[]
  /** 本次实际注册的全部插件 AI 工具名，供聊天 preset 做白名单。 */
  aiToolNames?: readonly string[]
  /** 工作集「连接与库」字段的选项来源：每次展开现枚举，不带任何方案范围。 */
  worksetTree?(): Promise<readonly WorksetTreeNode[]>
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
  const service = new ConnectionService({ sessionValid: conversationOwnerId, workerUrl, executions, warmOptions: { enabled: true }, credentialWarmDelayMs: 1200 })
  let stopApi: () => void = () => {}
  const stopWindowRoutes: Array<() => void> = []
  let stopRemoved = () => {}
  let grants: ReturnType<typeof createAiGrantService> | undefined
  // 捕获每个工具的 disposer：注册中途失败回滚或插件释放时逐一卸载，避免悬空工具指向已释放服务。
  const toolDisposers: Array<() => void> = []
  const worksetTools: string[] = []
  const aiToolNames: string[] = []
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
  try {
    const requestedConversation = (req: IncomingMessage): string => new URL(req.url || '', 'http://localhost').searchParams.get('conversationId') || ''
    const handleConnections = (req: IncomingMessage, res: ServerResponse, executionOwner: string): void => {
      void connectionApi(service, executions, executionOwner, req, res)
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
        handleConnections(req, res, conversation)
      },
    })
    stopWindowRoutes.push(...registerWindowRoutes(ctx, { liveOwner, handleConnections }))
    const grantService = createAiGrantService(ctx, { liveOwner })
    grants = grantService
    stopRemoved = ctx.on('api-session/removed', (id: SessionId) => { void (async () => service.releaseOwner(id))().catch(error => { console.warn('[database] 释放会话执行记录失败。', error instanceof Error ? error.message : 'unknown') }) })
    const confirmSitWrites = options?.confirmSitWrites === true
    // 每次结果脱敏现读连接设置，规则保存后立即生效；注册时不再冻结数组。
    const redactionRules = createRedactionRuleReader(service)
    // 审计落盘目录跨 profile 共享；惰性创建，构造阶段不建目录也不抛异常。
    const audit = createAuditLog({
      directory: join(sharedDatabaseRoot(), 'audit'),
      onError: message => { console.warn(`[database] ${message}`) },
    })
    const gatedContext={
      defineTool,
      tools: { register: aiToolRegistration(tool => {
        const definition = tool as ToolDefinition
        const dispose = ctx.tools.register(definition)
        toolDisposers.push(dispose)
        aiToolNames.push(definition.name)
        worksetTools.push(definition.name)
        return dispose
      }, service, liveOwner) },
      audit,
      grants: grantService.port,
      writeApproval: (execution: Parameters<typeof createWriteApprover>[1] & { name?: string }) => createWriteApprover(ctx, execution, {
        enabled: confirmSitWrites,
        toolName: execution.name ?? 'db_execute',
        audit,
        source: 'sql',
      }),
      // 大结果文件交付：阈值与开关来自插件配置，fs/cwd 按调用现取，缺失时降级为内联。
      resultFiles: { enabled: options?.resultFilesEnabled !== false, maxRows: normalizeResultFileMaxRows(options?.resultFileMaxRows) },
      fs: () => {
        try {
          // ctx.get 不走 inject 校验：宿主没有 fs 服务时返回 undefined，不影响工具加载。
          const fs = ctx.get('fs', false)
          return fs && typeof fs.resolve === 'function' ? fs : undefined
        } catch { return undefined }
      },
      sessionCwd: (id: string) => {
        try {
          const cwd = ctx.sessions.get(SessionId(id))?.header?.cwd
          return typeof cwd === 'string' && cwd.length > 0 ? cwd : undefined
        } catch { return undefined }
      },
    }
    registerV2CandidateTools(gatedContext, service, executions, liveOwner, redactionRules, {
      planFor: databaseWorksetPlanProvider(ctx),
      // 能力探测只读 ctx.get：db_status 据此区分「没装工作集」与「旧版只有 entries」。
      planSource: databaseWorksetPlanSource(ctx),
    })
  } catch (error) {
    try { stopRemoved() } catch (stopError) { console.warn('[database] 移除会话监听失败。', stopError instanceof Error ? stopError.message : 'unknown') }
    unregisterTools()
    void (async () => { await disposeRoutes(); grants?.dispose(); await disposeService() })()
    throw error
  }
  return {
    available: true,
    worksetTools,
    aiToolNames,
    storageDegraded: () => executions.storageDegraded || service.storageDegraded,
    worksetTree: () => worksetTreeOf(service),
    async dispose() {
      await disposeStep('session-listener', stopRemoved)
      unregisterTools()
      await disposeStep('ai-grant', () => grants?.dispose())
      await disposeRoutes()
      await disposeService()
    },
  }
}
