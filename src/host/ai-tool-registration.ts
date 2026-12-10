import type { ConnectionService } from './connection-service.ts'
import { toolOwner, type ToolExecution } from './ai-tool-context.ts'
import { resolveAiConnection, type AiConnectionFamily } from './ai-connection-resolve.ts'
import { aiToolFailure, aiToolResult } from './ai-tool-contract.ts'
import { aiResultMeta, aiResultView } from './ai-presentation.ts'
import type { ResultFileFs } from './result-file.ts'

type Tool = {name:string;output?:unknown;execute(args:Record<string,unknown>,execution:ToolExecution):Promise<unknown>}
export type AiToolRoute = {kind:'local'} | {kind:'connection';family:AiConnectionFamily;requiresConnection?(args:Record<string,unknown>):boolean}
export type AiToolContext = {
  defineTool: typeof import('@deepseek-ai/dsh-tools').defineTool
  tools: { register(tool: unknown, access: AiToolRoute): void }
  /** 写操作审批工厂：开关关闭时返回 undefined，调用方据此跳过一次审批。 */
  writeApproval?: (execution: ToolExecution) => import('./write-approval.ts').WriteApprover | undefined
  /** AI 写操作审计 sink；缺省时不记录。 */
  audit?: import('./audit-log.ts').AuditSink
  /** 大结果文件交付配置；缺省视为关闭，保持既有内联行为。 */
  resultFiles?: { enabled: boolean; maxRows: number }
  /** 宿主文件系统服务（按调用现取）；不可用时返回 undefined。 */
  fs?: () => ResultFileFs | undefined
  /** 会话工作区绝对路径；取不到时返回 undefined，交付降级为内联。 */
  sessionCwd?: (sessionId: string) => string | undefined
}

/** 保留各工具原有的 schema/render，只加呈现投影。 */
function withPresentation(output: unknown): Record<string, unknown> {
  const base = output !== null && typeof output === 'object' ? output as Record<string, unknown> : {}
  return { ...base, presentationMeta: aiResultMeta }
}

/** All source adapters pass through one Host-owned routing layer. It resolves the connection target and ensures login; AI calls are allowed by default. */
export function aiToolRegistration(register:(tool:unknown)=>void,service:ConnectionService,validOwner:(owner:string)=>boolean) {
  // 成功统一补截断信号，失败统一转信封；各家族原有字段保持不动。
  const settle=(tool:Tool,run:(args:Record<string,unknown>,execution:ToolExecution)=>Promise<unknown>)=>({
    ...tool,
    // 24 个工具都在这一层收口：投影只加在最外侧，工具体不用逐个改。
    output: withPresentation(tool.output),
    presentResult: aiResultView,
    execute:async(args:Record<string,unknown>,execution:ToolExecution)=>{
      try{return aiToolResult(tool.name,args,await run(args,execution))}
      // 透传 args：next 建议要能用上 schema / sql，才能指向「去读这张表的结构」。
      catch(error){return aiToolFailure(tool.name,error,args)}
    },
  })
  return (raw:unknown, route:AiToolRoute)=>{
    if(!route || !['local','connection'].includes(route.kind) || route.kind==='connection' && !['sql','redis','kafka','nacos'].includes(route.family))throw new Error('AI工具缺少可信访问元数据。')
    const tool=raw as Tool
    if(route.kind==='local'){register(settle(tool,(args,execution)=>tool.execute(args,execution)));return}
    register(settle(tool,async(args,execution)=>{
      if(route.requiresConnection && !route.requiresConnection(args))return tool.execute(args,execution)
      toolOwner(execution,validOwner)
      const family=route.family
      // 路由只需要身份与运行态：refs() 不读 layout、不读执行记录。
      const refs=service.refs ? service.refs() : service.list()
      // 选择策略单源：宽松模式（允许离线 lastActive/唯一候选）选中后由 ensureAiConnection 登录，
      // 与工具体内严格 resolveAiConnection 共用同一函数，避免两套规则漂移。
      const resolved=resolveAiConnection({connections:refs,family:family as AiConnectionFamily,connectionId:args.connectionId,generation:args.generation,lastActiveId:refs.find(item=>(item as {lastActive?: boolean}).lastActive)?.id,requireLive:false,allowOffline:true})
      if(!resolved.ok)return JSON.stringify(resolved)
      const connection=resolved.connection
      await service.ensureAiConnection(connection.id,execution.signal)
      const current=(service.refs ? service.refs() : service.list()).find(c=>c.id===connection.id)
      // 只有一开始就在线的连接才要求 generation 不变；离线重连本来就会换 generation。
      if(!current||(connection.live&&connection.generation!==current.generation))throw Object.assign(new Error('连接已变化，操作未派发。'),{effect:'none',phase:'check'})
      return tool.execute({...args,connectionId:current.id,generation:current.generation},execution)
    }))
  }
}
