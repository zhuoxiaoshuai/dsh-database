import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import z from '@deepseek-ai/schemastery'
import { registerDatabase, tryRegisterDatabase, DEFAULT_RESULT_FILE_MAX_ROWS, RESULT_FILE_MAX_ROWS_LIMIT, type DatabaseRegistration, type DatabaseRegistrationOptions } from './host/register.ts'
import type { WorksetTreeNode } from './host/workset-tree.ts'
import { installPluginChat } from './chat-kit/host/index.ts'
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
  ctx.effect(() => registration.available
    ? ctx.provide('database', { aiToolNames: registration.aiToolNames ?? [] })
    : () => {}, 'database: chat tool allowlist')
  ctx.effect(() => registerWorksetEntries(ctx, registration), 'database: workset entries')
  // 插件内嵌聊天框：公共装配层按插件标识与工具白名单自动注册 preset、会话路由和助手记忆。
  installPluginChat(ctx, {
    id: 'database',
    title: '数据库助手',
    description: '查看连接、探查结构、查询数据与执行变更，面向数据库工作的助手。',
    personaPrefix: '你是数据库插件内置的数据库助手。',
    labels: { assistant: '数据库助手', tool: '数据库工具' },
    memory: { toolName: 'db_memory', registerTool: false },
  })
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/plugins/database/status', handler: (req, res, _peer) => {
    try { statusRoute(ctx, req, res, registration) }
    catch {
      if (res.writableEnded || res.destroyed) return
      if (res.headersSent) { res.destroy(); return }
      res.writeHead(503, {'Content-Type':'application/json; charset=utf-8'}); res.end('{"error":"数据库状态暂时不可用。"}')
    }
  } }), 'database: status route')
}

/** 树形多选的一个节点：value 全树唯一，label 给人看，promptLabel 给提示词用（干净名称），children 是下一级。 */
export interface WorksetFieldOption {
  value: string
  label: string
  promptLabel?: string
  children?: readonly WorksetFieldOption[]
}

/** 动态选项的取数上下文：插件名、字段 key。 */
export interface WorksetFieldOptionContext {
  plugin: string
  field: string
}

export type WorksetFieldOptionLoader =
  (context: WorksetFieldOptionContext) => readonly WorksetFieldOption[] | Promise<readonly WorksetFieldOption[]>

/** 工作集只依赖一个 register 接缝；这里不 import 工作集包，避免把两个插件焊死。 */
export interface WorksetFieldLike {
  key: string
  label: string
  type: 'text' | 'textarea' | 'number' | 'switch' | 'select' | 'multi-select' | 'radio' | 'checkbox' | 'json' | 'tree-multi-select'
  description?: string
  placeholder?: string
  options?: readonly WorksetFieldOption[] | WorksetFieldOptionLoader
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
    /** 数据库工具依赖外部环境/连接：首次调用前让工作集请用户确认环境。 */
    needsEnvironment?: boolean
    tools: readonly string[]
    fields?: readonly WorksetFieldLike[]
  }): () => void
}

function toWorksetFieldOption(node: WorksetTreeNode): WorksetFieldOption {
  const connectionNode = node.status !== undefined
  // 连接节点的子项 value 必须全树唯一：前缀本连接的 id。
  const children = node.children.map(child => connectionNode
    ? { value: `${node.value}/${child.value}`, label: child.label }
    : toWorksetFieldOption(child))
  return {
    value: node.value,
    label: node.label,
    ...(node.promptLabel === undefined ? {} : { promptLabel: node.promptLabel }),
    // 文件夹只是分组：工作集的值就是用户点过的节点，文件夹进值没有意义。
    ...connectionNode || children.length === 0 ? {} : { selectable: false },
    ...children.length === 0 ? {} : { children },
  }
}

/**
 * 「建议连接」是插件自己的普通字段：枚举当前全部连接与文件夹，给 AI 一个优先使用提示。
 * 它不按任何「方案范围」过滤，也不读方案——方案不限定连接，AI 仍可按目标调用其他连接。
 */
function worksetScopeField(tree: NonNullable<DatabaseRegistration['worksetTree']>): WorksetFieldLike {
  return {
    key: 'scope',
    label: '建议连接（仅提示）',
    type: 'tree-multi-select',
    description: '只作为提示告诉 AI 优先使用哪些连接；不是硬限制，方案不限定连接，AI 仍可调用其他连接。第一层是连接文件夹，第二层是连接（带连接状态），已连接的连接再展开到数据库/逻辑库/主题/命名空间。勾文件夹或连接等于勾其下全部；folder: 前缀表示文件夹分组。',
    options: async () => {
      // 连接服务未就绪时给空树，不让整块字段加载失败。
      try { return (await tree()).map(toWorksetFieldOption) } catch { return [] }
    },
    expose: 'prompt',
    order: 0,
  }
}

export function worksetFieldsFor(tree?: DatabaseRegistration['worksetTree']): readonly WorksetFieldLike[] {
  // 工作集只保留实时字段：没有连接树就没有字段，不再兜底静态声明。
  return tree === undefined ? [] : [worksetScopeField(tree)]
}

function registerWorksetEntries(ctx: Context, registration: ReturnType<typeof tryRegisterDatabase>): () => void {
  if (!registration.available) return () => {}
  let dispose: (() => void) | undefined

  const attach = (): void => {
    const entries = ctx.get('worksetEntries', false) as WorksetEntriesLike | undefined
    if (entries === undefined || entries === null || typeof entries.register !== 'function') return
    const tools = registration.worksetTools ?? []
    if (tools.length === 0) return
    dispose?.()
    dispose = entries.register({
      plugin: 'dsh-db-suite',
      group: '数据',
      label: '数据库',
      category: 'database',
      order: 10,
      needsEnvironment: true,
      tools,
      fields: worksetFieldsFor(registration.worksetTree),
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
