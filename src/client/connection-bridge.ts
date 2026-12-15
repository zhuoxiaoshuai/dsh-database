import { CONNECTION_REQUEST_MAX_BYTES } from '../shared/limits.ts'
import { validExecutionReply, validSteps } from './execution-reply.ts'
import { executeKnowledgeRequest } from './knowledge-sql-request.ts'
import type { MaintenanceRequest, MaintenanceReceipt } from '../shared/maintenance-contract.ts'
import type { CatalogResult, Connection, ConnectionStateReceipt, ConnectionTest, ConnectionWorkbench, DatabaseWorkspaceSnapshot, ImportConnectionSkip, ImportQueryResult, NavicatSyncResult, Result, TableStatsResult, VisibleSchemasReceipt, WorkspaceBridge } from '../shared/workbench.ts'
import { executionTargetSchema } from '../shared/workbench.ts'
import type { NavicatScanResult } from '../shared/navicat.ts'
import { ConnectionRequestError, inferConnectionErrorCode, transportRequestError } from '../shared/connection-errors.ts'
import { acceptsManualSqlPayload, SQL_PAYLOAD_HEADER, SQL_PAYLOAD_MAX_BYTES } from '../shared/database-actions.ts'
import type { RedisResponse } from '../shared/redis-result.ts'

/** 需要会话归属的动作：执行记录与 AI 知识库执行。其余（布局、目录、只读）只带 paneId。 */
const CONVERSATION_SCOPED_ACTIONS = new Set<string>([
  'execution-list', 'execution-get', 'execution-cancel', 'execution-wait', 'execution-latest', 'sql-knowledge-run',
])

export function connectionBridge(conversationId: string, base: WorkspaceBridge, preview = false, windowMode = false, paneId?: string): WorkspaceBridge {
  const path = preview ? '/api/database/connections' : windowMode ? '/plugins/database/window/connections' : '/plugins/database/connections'
  /** 页签身份随每次请求带上；会话 id 只在会话侧动作里出现，页签布局请求不带。 */
  const href = (conversation: boolean, compact: boolean) => {
    const params: string[] = []
    if (paneId) params.push(`paneId=${encodeURIComponent(paneId)}`)
    if (conversation && conversationId) params.push(`conversationId=${encodeURIComponent(conversationId)}`)
    if (compact) params.push('compact=1')
    return params.length ? `${path}?${params.join('&')}` : path
  }
  const needsConversation = (body?: unknown): boolean => {
    const action = body && typeof body === 'object' ? (body as { action?: unknown }).action : undefined
    return typeof action === 'string' && CONVERSATION_SCOPED_ACTIONS.has(action)
  }
  // 知识库执行由 executeKnowledgeRequest 直接 fetch 这个地址：它属于执行侧，保留会话归属。
  const endpoint = href(true, false)
  const send = async (body: unknown, signal: AbortSignal | undefined, compact: boolean, requestId: string) => {
    const url = href(needsConversation(body), compact)
    const input = body && typeof body === 'object' ? body as { id?: string; action?: string; input?: { kind?: string; operation?:string } } : undefined
    const connectionId = typeof input?.id === 'string' ? input.id : undefined
    const nacosOperation = input?.action === 'nacos-request' ? String(input.input?.operation || '') : ''
    const nacosWrite = nacosOperation === 'nacos-write'
    // 实例上下线与配置写入同属 Nacos 写操作：成功响应必须带执行回执，否则按结果未知处理。
    const nacosInstanceWrite = nacosOperation === 'nacos-instance-write'
    const executing = nacosWrite || nacosInstanceWrite || ['query', 'manual-query', 'source-execute', 'execution-document-run', 'shared-query-run', 'shared-query-explain', 'explain'].includes(input?.action || '')
      || input?.action === 'maintenance' && input.input?.kind === 'execute'
    const sqlPayload = acceptsManualSqlPayload(input?.action)
    const json = body ? JSON.stringify(body) : undefined
    if (json && new TextEncoder().encode(json).byteLength > (sqlPayload ? SQL_PAYLOAD_MAX_BYTES : CONNECTION_REQUEST_MAX_BYTES)) throw new Error(sqlPayload ? '请求超过 16 MiB，不能提交。' : '请求超过 512 KiB，不能提交。')
    if (signal?.aborted) throw transportRequestError('未派发，请求已取消。', connectionId, 'before-fetch')
    let response: Response
    try { response = await fetch(url, { signal, method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', headers: { 'X-Request-Id': requestId, ...(body ? { 'Content-Type': 'application/json', ...(sqlPayload ? { [SQL_PAYLOAD_HEADER]: '1' } : {}) } : {}) }, body: json }) }
    catch { throw transportRequestError('未收到可信回执，请求结果未知；写入须先核验，不能重试原写入。', connectionId, 'fetch') }
    let parsed: unknown
    try { parsed = await response.json() } catch { throw transportRequestError('响应体不完整或不是有效 JSON，请求结果未知。', connectionId, 'response') }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw transportRequestError('响应结构无效，请求结果未知。', connectionId, 'response')
    const value = parsed as { error?: string; code?: string; effect?: string; phase?: string; category?: string; connectionCategory?: string; databaseCode?: string; executionId?: string; status?: string; steps?: unknown; batch?: unknown; statementsComplete?: boolean;
      generation?: string; schema?: string; context?: Record<string, string>; documentText?: string; executedSql?: string; queryRevision?: number; initiator?: 'user' | 'ai' }
    if (!response.ok) {
      const trustedReceipt = typeof value.error === 'string' && ['none', 'unknown', 'committed'].includes(value.effect || '')
        && ['check', 'execute', 'commit', 'receipt'].includes(value.phase || '') && validSteps(value.steps)
      const reported = typeof value.error === 'string' ? value.error.trim() : ''
      if (executing && !trustedReceipt) {
        if (!reported) throw transportRequestError('HTTP 错误缺少可信执行回执，请求结果未知。', connectionId, 'response')
        const code = value.code || inferConnectionErrorCode(reported)
        throw Object.assign(new ConnectionRequestError(reported, code, connectionId), {
          trustedReceipt: false, requestPhase: 'response', effect: 'unknown', phase: 'receipt', category: value.category, databaseCode: value.databaseCode, httpStatus: response.status,
          executionId: value.executionId, executionStatus: value.status, generation: value.generation, schema: value.schema, context: value.context,
          documentText: value.documentText, executedSql: value.executedSql, queryRevision: value.queryRevision, initiator: value.initiator,
        })
      }
      const message = reported
        || (response.status === 401 || response.status === 403 ? '需要通过 DSH 认证访问，请刷新工作台。' : '')
        || (response.status === 404 ? '当前对话已失效，请刷新工作台。' : '')
        || `连接服务不可用（${response.status}），请刷新工作台。`
      const code = value.code || inferConnectionErrorCode(message)
      throw Object.assign(new ConnectionRequestError(message, code, connectionId), { ...value, httpStatus: response.status, trustedReceipt, requestPhase: 'response', effect: value.effect, phase: value.phase, category: value.category, databaseCode: value.databaseCode, executionId: value.executionId, executionStatus: value.status, steps: value.steps, batch: value.batch, statementsComplete: value.statementsComplete,
        generation: value.generation, schema: value.schema, context: value.context, documentText: value.documentText, executedSql: value.executedSql, queryRevision: value.queryRevision, initiator: value.initiator })
    }
    const nacosReceipt=((nacosWrite && (value as any).saved===true) || (nacosInstanceWrite && typeof (value as any).ip==='string')) && (value as any).executionStatus==='succeeded'
    const maintenanceReceipt = input?.action === 'maintenance' && ['success', 'failed', 'unknown', 'cancelled'].includes(String(value.status))
    if (executing && !nacosReceipt && !maintenanceReceipt && !validExecutionReply(value, input?.action)) throw transportRequestError('成功响应缺少有效执行回执，请求结果未知。', connectionId, 'response')
    return value
  }
  // 本端追踪号：随请求头发给宿主；失败时挂回错误对象，读取失败卡片里的「请求 ID」就是它。
  let traceSequence = 0
  const nextRequestId = () => `db-${Date.now().toString(36)}-${(++traceSequence).toString(36)}`
  const withTrace = (error: unknown, requestId: string): unknown => {
    if (error && typeof error === 'object' && !(error as { requestId?: unknown }).requestId) Object.assign(error, { requestId })
    return error
  }
  /** 唯一出站入口：每个请求分配追踪号，抛出的错误带上它，卡片才能给出可对账的 ID。 */
  const request = async (body?: unknown, signal?: AbortSignal, compact = false) => {
    const requestId = nextRequestId()
    try { return await send(body, signal, compact, requestId) }
    catch (error) { throw withTrace(error, requestId) }
  }
  const sourceRequest = (connection: Connection, action: string, input: object, signal?: AbortSignal) =>
    request({ action, id: connection.id, generation: connection.generation, input }, signal)
  return { ...base, conversationId,
    sourceRequest,
    executeKnowledge: (connection, sql, options) => connection.live
      ? executeKnowledgeRequest(endpoint, request, connection, sql, options)
      : (base.executeManual || base.execute)(connection, sql, options.stopSignal),
    executeText: (connection, text, context = {}, signal) => sourceRequest(connection, 'source-execute', { text, context }, signal),
    explorer: (connection, action, input, signal) => sourceRequest(connection, action === 'list' ? 'explorer-list' : 'explorer-read', input, signal) as Promise<any>,
    catalog: (connection, input, signal) => sourceRequest(connection, 'catalog', input, signal) as Promise<CatalogResult>,
    tableStats: (connection, input, signal) => sourceRequest(connection, 'table-stats', input, signal) as Promise<TableStatsResult>,
    browse: (connection, input, signal) => sourceRequest(connection, 'browse', input, signal) as Promise<Result & { generatedSql: string; warning: string }>,
    maintenance: <R extends MaintenanceRequest>(connection: Connection, input: R) =>
      sourceRequest(connection, 'maintenance', input) as Promise<MaintenanceReceipt<R>>,
    redis: (connection, action, input, signal) => sourceRequest(connection, action, input, signal) as Promise<RedisResponse>,
    tables: connection => connection.live ? [] : base.tables(connection),
    execute: (connection, sql, signal) => connection.live ? sourceRequest(connection, 'query', { sql, schema: executionTargetSchema(connection) }, signal) as Promise<Result> : base.execute(connection, sql, signal),
    executeManual: (connection, sql, signal, options) => connection.live
      ? sourceRequest(connection, 'manual-query', { sql, schema: executionTargetSchema(connection, options?.schema), ...(options?.page ? { page: options.page } : {}) }, signal) as Promise<Result>
      : (base.executeManual || base.execute)(connection, sql, signal),
    testConnection: (input, id, signal) => request({ action: 'test', input, ...(id ? { id } : {}) }, signal) as Promise<ConnectionTest>,
    startConnection: async (input, operationId, id) => {
      try {
        // wait：请宿主在受理后顺带等一小段，本地库建连常在一个往返内完成，免去轮询快照。
        // failure 只是确定性失败的透传，不在这里抛出：表单/连接树按原 UX 呈现失败状态。
        const reply = await request({ action: 'connection-start', input, operationId, wait: 3000, ...(id ? { id } : {}) }) as import('../shared/connection-lifecycle.ts').ConnectionStart & { connection?: Connection; failure?: string; revision?: number; structureRevision?: number }
        if (typeof reply.connectionId !== 'string' || !reply.connectionId || reply.operationId !== operationId) throw transportRequestError('缺少可信的连接接受回执，请核对连接状态。', id, 'response')
        return reply
      }
      catch (error) {
        if ((error as { requestPhase?: string }).requestPhase !== 'fetch' && (error as { effect?: string }).effect !== 'unknown') throw error
        // A lost acceptance response must not create a second attempt/profile.
        try {
          const snapshot = await request() as DatabaseWorkspaceSnapshot
          const accepted = snapshot.connections.find(row => row.lifecycle?.operationId === operationId)
          if (accepted) return { connectionId: accepted.id, operationId, revision:snapshot.revision, structureRevision:snapshot.structureRevision }
        } catch { /* Keep the nonce for reconciliation after an uncertain acceptance. */ }
        throw Object.assign(error as Error, { acceptanceUnknown: true })
      }
    },
    stopRecovery: async id => await request({action:'connection-stop-recovery',id}) as ConnectionStateReceipt,
    resumeRecovery: async id => await request({action:'connection-resume-recovery',id}) as ConnectionStateReceipt,
    cancelConnection: async (id, operationId) => await request({ action: 'connection-cancel', id, operationId }) as ConnectionStateReceipt,
    connect: input => request({ action: 'connect', input }) as Promise<Connection>,
    updateConnection: (id, input) => request({ action: 'update', id, input }) as Promise<Connection>,
    listWorkspace: async () => await request(undefined, undefined, true) as DatabaseWorkspaceSnapshot,
    connectionState: async id => await request({action:'connection-state',id}) as ConnectionStateReceipt,
    organizeWorkspace: async input => await request({ action: 'organize', input }) as DatabaseWorkspaceSnapshot,
    moveConnection: async input => await request({ action: 'connection-move', input }) as ConnectionStateReceipt,
    navicatScan: async () => await request({ action: 'navicat-scan' }) as NavicatScanResult,
    pickSqliteFile: async input => await request({ action: 'sqlite-pick', ...input }) as import('../shared/workbench.ts').SqlitePickResult,
    importConnections: async items => await request({ action: 'import-connections', connections: items }) as { created: Connection[]; skipped: ImportConnectionSkip[] },
    syncNavicat: async items => await request({ action: 'sync-navicat', connections: items }) as NavicatSyncResult,
    importQueries: async items => await request({ action: 'import-queries', queries: items }) as ImportQueryResult,
    disconnectConnection: async id => await request({ action: 'disconnect', id }) as ConnectionStateReceipt,
    removeConnection: async id => await request({ action: 'remove', id }) as ConnectionStateReceipt,
    saveVisibleSchemas: async (id, visibleSchemas) => await request({ action: 'connection-visible-schemas', id, visibleSchemas }) as VisibleSchemasReceipt,
    saveWorkbench: async (id, workbench) => ((await request({ action: 'workbench', id, workbench })) as { workbench: ConnectionWorkbench }).workbench,
    saveWorkbenchTabs: async input => await request({ action: 'workbench-tabs', input }) as { tabs: import('../shared/workbench-tabs.ts').PersistedWorkbenchTab[]; activeTabId?: string },
    savePaneDraft: async draft => await request({ action: 'pane-draft', draft }) as { pane?: unknown },
    /** 关闭即删除：页签记录直接删掉，之后不再有该 paneId 的布局请求。 */
    closePane: async () => { await request({ action: 'pane-close' }) },
    activate: async id => { await request({ action: 'activate', ...(id ? { id } : {}) }) },
    executions: (action, body, signal) => request({ action, ...body }, signal),
    templates: (action, body, signal) => request({ action, ...body }, signal),
  }
}
