import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import z from '@deepseek-ai/schemastery'
import { registerDatabase, tryRegisterDatabase, DEFAULT_RESULT_FILE_MAX_ROWS, RESULT_FILE_MAX_ROWS_LIMIT, type DatabaseTarget, type DatabaseRegistrationOptions } from './host/register.ts'
import { statusRoute } from './host-contract.ts'

export const name = 'database'
// 不要把 connection.authentication 写进 inject：dsh 0.2.2-rc.5 的 connection 服务已没有该
// 嵌套服务，硬注入会让 cordis 判定依赖缺失而不加载整个宿主半（窗口路由全部 404）。
// 匿名路由里的 DSH 会话自验统一走 ctx.get('connection').admit，不走 inject 校验。
// approval：开启 `confirmSitWrites` 后，SIT 的 AI 写入要人工确认一次。
export const inject = ['connection', 'webServer', 'sessions', 'tools', 'approval']

export interface Config {
  /** 开启后，AI 在 SIT 环境执行 DML/DDL 前会请求一次人工批准；关闭时与以前一致（直接执行）。 */
  confirmSitWrites?: boolean
  /** 查询结果超过阈值时写入会话工作区文件，只回摘要与路径；默认开启。 */
  resultFilesEnabled?: boolean
  /** 触发文件交付的结果行数阈值，范围 1–10000；默认 500。 */
  resultFileMaxRows?: number
}

export const Config: z<Config> = z.object({
  confirmSitWrites: z.boolean().default(false).description('SIT 环境的 AI 写入是否需要人工确认。默认关闭：SIT 直接执行，UAT/PVT 仍只读。'),
  resultFilesEnabled: z.boolean().default(true).description('AI 查询结果超过阈值时写入工作区文件，只回摘要与路径。默认开启。'),
  resultFileMaxRows: z.number().min(1).max(RESULT_FILE_MAX_ROWS_LIMIT).default(DEFAULT_RESULT_FILE_MAX_ROWS).description('触发文件交付的结果行数阈值。默认 500。'),
})

export { registerDatabase, tryRegisterDatabase }

export function apply(ctx: Context, config?: Config): void {
  const workerUrl = new URL('./connection-worker.mjs', import.meta.url)
  const options: DatabaseRegistrationOptions = {
    confirmSitWrites: config?.confirmSitWrites === true,
    resultFilesEnabled: config?.resultFilesEnabled !== false,
    resultFileMaxRows: config?.resultFileMaxRows ?? DEFAULT_RESULT_FILE_MAX_ROWS,
  }
  const registration = tryRegisterDatabase(ctx, workerUrl, options)
  ctx.effect(() => async () => { await registration.dispose() }, 'database: dispose')
  ctx.effect(() => registerWorksetEntries(ctx, registration), 'database: workset entries')
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/plugins/database/status', handler: (req, res, _peer) => {
    try { statusRoute(ctx, req, res, registration) }
    catch {
      if (res.writableEnded || res.destroyed) return
      if (res.headersSent) { res.destroy(); return }
      res.writeHead(503, {'Content-Type':'application/json; charset=utf-8'}); res.end('{"error":"数据库状态暂时不可用。"}')
    }
  } }), 'database: status route')
}

/** 工作集只依赖一个 register 接缝；这里不 import 工作集包，避免把两个插件焊死。 */
export interface WorksetFieldLike {
  key: string
  label: string
  type: 'text' | 'textarea' | 'number' | 'switch' | 'select' | 'multi-select' | 'radio' | 'checkbox' | 'json'
  description?: string
  placeholder?: string
  options?: readonly { value: string; label: string }[]
  default?: string | number | boolean | readonly string[]
  required?: boolean
  min?: number
  max?: number
  maxLength?: number
  pattern?: string
  section?: string
  order?: number
  span?: 1 | 2
  arg?: string
  tools?: readonly string[]
  expose?: 'prompt' | 'none'
}

interface WorksetEntriesLike {
  register(declaration: {
    plugin: string
    group: string
    label?: string
    category?: string
    order?: number
    tools: readonly string[]
    instanceArg?: string
    childArg?: string
    instances?: readonly DatabaseTarget[] | (() => readonly DatabaseTarget[])
    fields?: readonly WorksetFieldLike[]
  }): () => void
}

const OWNS_TOOL = (name: string): boolean =>
  name.startsWith('database_') || name.startsWith('redis_') || name.startsWith('kafka_') || name.startsWith('nacos_')

/** 只声明真正接受 connectionId 的工具：其它工具（status / import）无法按目标核对，硬塞进来会被 guard 误拦。 */
function worksetTools(ctx: Context): readonly string[] {
  return ctx.tools.definitions()
    .filter(tool => OWNS_TOOL(tool.name))
    // ToolDefinition.parameters 是 JSON Schema：connectionId 在 properties 里，
    // 不在 parameters 顶层。这里按 schema 判断，避免把能按目标核对的工具全过滤掉。
    .filter(tool => {
      const schema = tool.parameters as { properties?: Record<string, unknown> } | undefined
      return schema?.properties !== undefined
        && Object.prototype.hasOwnProperty.call(schema.properties, 'connectionId')
    })
    .map(tool => tool.name)
}

/** 数据库业务字段：schema/limit/publish/brief 都对应真实工具参数，不伪造。 */
export const WORKSET_FIELDS: readonly WorksetFieldLike[] = [
  {
    key: 'schema',
    label: '默认 Schema',
    type: 'text',
    placeholder: 'public',
    description: 'MySQL 默认当前库；Oracle 默认登录用户。',
    arg: 'schema',
    tools: ['database_catalog', 'database_execute_sql'],
    order: 1,
  },
  {
    key: 'limit',
    label: '结果行数上限',
    type: 'number',
    description: '查询结果最多返回的行数。',
    min: 1,
    max: 10000,
    default: 200,
    arg: 'limit',
    tools: ['database_execute_sql'],
    order: 2,
  },
  {
    key: 'publish',
    label: '结果发布',
    type: 'select',
    description: '结果只回模型，或同时发布到工作台。',
    options: [
      { value: 'workbench', label: '工作台' },
      { value: 'model', label: '仅模型' },
    ],
    default: 'workbench',
    arg: 'publish',
    tools: ['database_execute_sql'],
    order: 3,
  },
  {
    key: 'brief',
    label: '表结构摘要',
    type: 'switch',
    description: '关闭时返回完整结构（精度、排序规则、DDL）。',
    default: true,
    arg: 'brief',
    tools: ['database_catalog'],
    order: 4,
  },
]

function registerWorksetEntries(ctx: Context, registration: ReturnType<typeof tryRegisterDatabase>): () => void {
  if (!registration.available || registration.targets === undefined) return () => {}
  let dispose: (() => void) | undefined

  const attach = (): void => {
    const entries = ctx.get('worksetEntries', false) as WorksetEntriesLike | undefined
    if (entries === undefined || entries === null || typeof entries.register !== 'function') return
    const tools = worksetTools(ctx)
    if (tools.length === 0) return
    dispose?.()
    dispose = entries.register({
      plugin: 'dsh-db-suite',
      group: '数据',
      label: '数据库',
      category: 'database',
      order: 10,
      tools,
      instanceArg: 'connectionId',
      childArg: 'schema',
      instances: () => registration.targets?.() ?? [],
      fields: WORKSET_FIELDS,
    })
  }

  attach()
  const stopListening = ctx.on('internal/service', (name: string, value: unknown) => {
    if (name !== 'worksetEntries') return
    if (value === undefined) {
      dispose?.()
      dispose = undefined
      return
    }
    const entries = ctx.get('worksetEntries', false) as WorksetEntriesLike | undefined
    if (entries === undefined || entries === null) return
    // 同一服务上重复 attach 只是刷新；register 已按 plugin 幂等覆盖。
    if (dispose === undefined) attach()
  })
  return () => {
    stopListening()
    dispose?.()
    dispose = undefined
  }
}
