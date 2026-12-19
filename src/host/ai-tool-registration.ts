import type { ConnectionService } from './connection-service.ts'
import { toolOwner, type ToolExecution } from './ai-tool-context.ts'
import { resolveAiConnection, type AiConnectionFamily } from './ai-connection-resolve.ts'
import { aiToolFailure, aiToolResult } from './ai-tool-contract.ts'
import { markLoginFailure } from './ai-v2-target.ts'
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

type Dispatch = (args: Record<string, unknown>) => Promise<unknown>

/** All source adapters pass through one Host-owned routing layer. It resolves the connection target and ensures login; AI calls are allowed by default. */
export function aiToolRegistration(register:(tool:unknown)=>void,service:ConnectionService,validOwner:(owner:string)=>boolean) {
  /**
   * 成功统一补截断信号，失败统一转信封；各家族原有字段保持不动。
   *
   * 回执与失败信封里用的 args 必须是**派发时**的 args（连接型工具已被注入解析后的
   * connectionId/generation）。v1 用的是调用方原始参数，于是回执给出的 next 建议只有
   * kind/schema，照抄就会重新按「最近活跃」选连接，把 A 上的结构建议落到 B 上。
   */
  const settle=(tool:Tool,run:(args:Record<string,unknown>,execution:ToolExecution,dispatch:Dispatch)=>Promise<unknown>)=>{
    // v2 候选面在注册时打标：失败回执的状态引导必须指向 db_status，而不是已退场的 *(_status)。
    const v2Surface=(tool as Tool & {v2Surface?: boolean}).v2Surface===true
    return {
    ...tool,
    // 24 个工具都在这一层收口：投影只加在最外侧，工具体不用逐个改。
    output: withPresentation(tool.output),
    presentResult: aiResultView,
    execute:async(args:Record<string,unknown>,execution:ToolExecution)=>{
      let effective=args
      const dispatch:Dispatch=(next)=>{effective=next;return tool.execute(next,execution)}
      try{
        // 必须先 await 再读 effective：参数求值顺序是从左到右，先读会拿到未注入目标的原始 args。
        const value=await run(args,execution,dispatch)
        return aiToolResult(tool.name,effective,value,{v2Surface})
      }
      catch(error){return aiToolFailure(tool.name,error,effective,{v2Surface})}
    },
  }}
  return (raw:unknown, route:AiToolRoute)=>{
    if(!route || !['local','connection'].includes(route.kind) || route.kind==='connection' && !['sql','redis','kafka','nacos'].includes(route.family))throw new Error('AI工具缺少可信访问元数据。')
    const tool=raw as Tool
    if(route.kind==='local'){register(settle(tool,(args,_execution,dispatch)=>dispatch(args)));return}
    register(settle(tool,async(args,execution,dispatch)=>{
      if(route.requiresConnection && !route.requiresConnection(args))return dispatch(args)
      toolOwner(execution,validOwner)
      const family=route.family
      // 路由只需要身份与运行态：refs() 不读 layout、不读执行记录。
      const refs=service.refs ? service.refs() : service.list()
      // 选择策略单源：宽松模式（允许离线 lastActive/唯一候选）选中后由 ensureAiConnection 登录，
      // 与工具体内严格 resolveAiConnection 共用同一函数，避免两套规则漂移。
      const resolved=resolveAiConnection({connections:refs,family:family as AiConnectionFamily,connectionId:args.connectionId,generation:args.generation,lastActiveId:refs.find(item=>(item as {lastActive?: boolean}).lastActive)?.id,requireLive:false,allowOffline:true})
      if(!resolved.ok)return JSON.stringify(resolved)
      const connection=resolved.connection
      try{await service.ensureAiConnection(connection.id,execution.signal)}
      catch(error){throw markLoginFailure(error)}
      const current=(service.refs ? service.refs() : service.list()).find(c=>c.id===connection.id)
      // 只有一开始就在线的连接才要求 generation 不变；离线重连本来就会换 generation。
      if(!current||(connection.live&&connection.generation!==current.generation))throw Object.assign(new Error('连接已变化，操作未派发。'),{effect:'none',phase:'check'})
      return dispatch({...args,connectionId:current.id,generation:current.generation})
    }))
  }
}
