import { isSqlDataSourceId } from '../shared/data-sources/registry.ts'
import type { Connection } from '../shared/workbench.ts'
import { sameStringMap, type ExecutionDocument } from '../shared/execution-document.ts'
import type { DocumentExecutionIdentity, ExecutionType } from '../shared/execution.ts'
import { CONNECTION_ERROR_CODES, ServiceError } from '../shared/connection-errors.ts'
import { hostModules } from './data-sources/modules.ts'
import { prepareTextOperation } from './text-execution.ts'
import type { AuthorizedTextOperation, TextEntryOptions } from './data-sources/module-types.ts'
import type { ExecutionStore } from './execution-store.ts'
import { runSqlTextOperation, runCommandTextOperation } from './text-operation-executors.ts'
const fail = (message: string, code: typeof CONNECTION_ERROR_CODES[keyof typeof CONNECTION_ERROR_CODES]) => new ServiceError(message, code)

/** Host 内部请求；策略选项由可信调用入口构造，不接受 HTTP 原样透传。owner 仅 AI 执行携带。 */
export type TextExecutionRequest = {
  owner?: string
  taskId?: string
  connectionId: string
  generation: unknown
  text: unknown
  signal?: AbortSignal
  initiator?: 'user' | 'ai'
  callId?: string
  queryRevision?: number
  rootCallId?: string
  context?: unknown
  /**
   * beforeDispatch：真正发给 Worker 前的最后一次复核（方案版本、连接代次等），失败即零派发。
   * 由调用方显式下传（工具在解析目标、登录与等待之后把快照带来的复核挂在这里）；
   * 本类不保存 call 级状态，不传即不复核，v1 与无工作集的行为与以前一致。
   */
  options?: { type?: ExecutionType; sql?: TextEntryOptions; onCreated?(executionId: string): void; beforeDispatch?(): void }
}

export interface TextOperationPort {
  executions?: ExecutionStore
  valid(owner?: string): boolean
  connection(id: string): Connection | undefined
  document(id: string, generation?: unknown): ExecutionDocument
  acquireRun(id: string): string
  releaseRun(id: string, lease: string): void
  send(owner: string | undefined, id: string, generation: unknown, prepared: AuthorizedTextOperation, signal?: AbortSignal, hooks?: { beforeDispatch?(): void; onDispatched?(): void }): Promise<Record<string, unknown>>
}

/** Uses the existing operation runtime; this runner creates no second queue or state machine. */
export class TextOperationRunner {
  private readonly port: TextOperationPort
  constructor(port: TextOperationPort) { this.port = port }
  async run(request: TextExecutionRequest): Promise<Record<string, unknown>> {
    const { owner: session, connectionId: id, generation, text, signal, initiator = 'user', queryRevision, context: rawContext, options } = request
    const connection = this.port.connection(id)
    const entry = connection ? { connection } : undefined
    if (!entry || !this.port.valid(session) || entry.connection.generation !== generation) throw fail('连接已变化或当前对话已失效，请刷新。', CONNECTION_ERROR_CODES.stale)
    if (options?.sql?.entry === 'knowledge' && !isSqlDataSourceId(entry.connection.dialect)) throw new Error('此入口只支持 SQL 经验库。')
    const execution = hostModules.get(entry.connection.dialect).execution
    if (!execution) throw new Error('此数据源不支持此能力。')
    const normalized = execution.normalizeContext(rawContext, entry.connection)
    const document = queryRevision === undefined ? undefined : this.port.document(id, generation)
    // 复核只来自显式入参：没有传入就不复核，不会按 callId 去别处取一份。
    const beforeDispatch = options?.beforeDispatch
    const prepared = await prepareTextOperation(execution, text, normalized, options?.sql, signal)
    // 只有 AI 执行携带会话归属；人工执行的身份里不出现 conversationId 键，落盘/回读保持同形。
    const identity: DocumentExecutionIdentity | undefined = document ? {...(session ? { conversationId: session } : {}),
      connectionId:id,generation:entry.connection.generation!,sourceId:entry.connection.dialect,
      context:{...normalized},queryRevision:document.revision,documentText:document.text,executedSql:prepared.text,initiator}:undefined
    const validate=()=>{
      // 方案/身份复核先于文档复核：等待期间换版的目标不得再落到 Worker。
      beforeDispatch?.()
      if(!document)return
      // 载体断开或代次已退出后不允许再发布结果：迟到的回执不能落到新连接的工作台上。
      const live=this.port.connection(id)
      if(!live||live.generation!==generation)throw new Error('连接已变化，请刷新。')
      const now=this.port.document(id,generation)
      if(now.revision!==queryRevision||now.controller!==initiator||now.text!==document.text||!sameStringMap(now.context,document.context))throw new Error('AI Query 已被修改、接管或切换目标，操作没有发出。')
    }
    const context={port:this.port,request,connection:entry.connection,execution,normalized,document,identity,validate}
    return prepared.sourceKind==='sql'?runSqlTextOperation(context,prepared):runCommandTextOperation(context,prepared)
  }
}
