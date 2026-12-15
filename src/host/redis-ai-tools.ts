import { defineTool } from '@deepseek-ai/dsh-tools'
import type { AiToolContext } from './ai-tool-registration.ts'
import {toolOwner, type ToolExecution} from './ai-tool-context.ts'
import type { RedisAiPort } from './ai-service-ports.ts'
import type { ExecutionStore } from './execution-store.ts'
import { resolveAiConnection } from './ai-connection-resolve.ts'
import { runRedisAiOperation, type RedisAiOperation } from './data-sources/redis/ai-actions.ts'

export function registerRedisAiTools(ctx: AiToolContext, service: RedisAiPort, _executions: ExecutionStore, validOwner: (id: string) => boolean): void {
  const owner = (execution:ToolExecution) => toolOwner(execution,validOwner)
  const selected = (connectionId: unknown, generation: unknown) => resolveAiConnection({
    connections: service.refs ? service.refs() : service.list(),
    family: 'redis',
    connectionId,
    generation,
  })
  const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] }
  const handle = {
    connectionId: { type: 'string' as const, description: '来自 redis_status.connections。唯一已登录连接可省略。' },
    generation: { type: 'string' as const, description: '来自 redis_status.connections。省略则用当前 generation。' },
  }
  const run = async (operation: RedisAiOperation, args: Record<string, unknown>, execution: ToolExecution, input: Record<string, unknown>) => {
    const session = owner(execution)
    const resolved = selected(args.connectionId, args.generation)
    if (!resolved.ok) return JSON.stringify(resolved)
    // 执行体与 v2 公共工具共用：控制权、只读锁、环境分级、审批、审计、展示往返都在那里。
    return JSON.stringify(await runRedisAiOperation({ ctx, service, execution, session, connection: resolved.connection, operation, args: input }))
  }

  ctx.tools.register(defineTool({
    name: 'redis_status', description: '先调本工具取 connectionId。缓存、键用 redis_*。', parameters: {}, output,
    isConcurrencySafe: () => true,
    async execute(_args: unknown) {
      const connections = (service.refs ? service.refs() : service.list()).filter(item => item.dialect === 'redis').map(item => ({
        connectionId: item.id, generation: item.generation, name: item.name, environment: item.environment,
        database: item.database, live: item.live, health: item.health, version: item.version,
      }))
      const live = connections.filter(item => item.live)
      return JSON.stringify({
        connections,
        help: '先用返回的 connectionId 和 generation 调 redis_key action=scan。唯一已登录连接可省略这两个参数。',
        next: live.map(item => ({ tool: 'redis_key', args: { action: 'scan', connectionId: item.connectionId, generation: item.generation } })),
      })
    },
  }), {kind:'local'})
  ctx.tools.register(defineTool({
    name: 'redis_key',
    description: '键只读操作。action=scan 用 SCAN 游标分页列 Key（可能空页或重复）；action=read 读单个 Key 的类型、TTL 和分页值。',
    parameters: { ...handle,
      action: { type: 'string' as const, enum: ['scan', 'read'], required: true, description: 'scan 游标遍历；read 读单个键。' },
      key: { type: 'string' as const, description: 'action=read 时必填。' },
      cursor: { type: 'string' as const, description: '分页游标；scan 从 0 开始。' },
      match: { type: 'string' as const, description: 'action=scan 的名称模式，默认 *。' },
      offset: { type: 'integer' as const, description: 'action=read 的分页偏移。' },
    }, output,
    isConcurrencySafe: () => true,
    async execute(args: { connectionId?: string; generation?: string; action?: string; key?: string; cursor?: string; match?: string; offset?: number }, execution: ToolExecution) {
      if (args.action === 'scan') return run('redis_keys', args, execution, { cursor: args.cursor || '0', match: args.match || '*' })
      if (args.action === 'read') {
        if (typeof args.key !== 'string' || args.key === '') throw new Error('action=read 时 key 必填。')
        return run('redis_value', args, execution, { operation: 'read', key: args.key, cursor: args.cursor || '0', offset: args.offset || 0 })
      }
      throw new Error('action 须为 scan 或 read。')
    },
  }), {kind:'connection',family:'redis'})
  ctx.tools.register(defineTool({
    name: 'redis_execute', description: '仅 SIT 可执行任意单条命令，含 FLUSHALL/EVAL/CONFIG；只有管理员配置 DSH_REDIS_COMMAND_BLACKLIST 才会拦截，账号权限另由 Redis ACL 决定。',
    parameters: { ...handle, command: { type: 'string', required: true } }, output,
    async execute(args: { connectionId?: string; generation?: string; command?: string }, execution: ToolExecution) {
      return run('redis_execute', args, execution, { command: args.command })
    },
  }), {kind:'connection',family:'redis'})
}
