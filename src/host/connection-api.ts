import { CONNECTION_REQUEST_MAX_BYTES } from '../shared/limits.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ConnectionService } from './connection-service.ts'
import type { ExecutionStore } from './execution-store.ts'
import type { CatalogRequest } from '../shared/workbench.ts'
import { parseBrowserQueryInitiator } from './sql-browser-request.ts'
import { httpStatusForConnectionError, inferConnectionErrorCode, CONNECTION_ERROR_CODES } from '../shared/connection-errors.ts'
import { acceptsManualSqlPayload, CONNECTION_API_ACTIONS, SQL_PAYLOAD_HEADER, SQL_PAYLOAD_MAX_BYTES, type ConnectionApiAction, type ServiceRequestAction } from '../shared/database-actions.ts'
import type { MaintenanceRequest } from '../shared/maintenance-contract.ts'
import { knowledgeExecutionApi } from './knowledge-execution-api.ts'
import { pickSqliteFile } from './sqlite-picker.ts'

const CONNECTION_API_ACTION_SET = new Set<string>(CONNECTION_API_ACTIONS)

function isConnectionApiAction(value: unknown): value is ConnectionApiAction {
  return typeof value === 'string' && CONNECTION_API_ACTION_SET.has(value)
}

function scopedExecutionPage<T extends {items?: unknown[]; events?: unknown[]}>(page: T, connectionId?: string): T {
  if (!connectionId) return page
  const owns = (value: unknown) => !!value && typeof value === 'object' && (value as {connectionId?:unknown}).connectionId === connectionId
  return {...page, items:(page.items || []).filter(owns), events:(page.events || []).filter(owns)}
}

async function withResponseAbort<T>(res: ServerResponse, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  const cancel = () => { if (!res.writableEnded) controller.abort() }
  res.once('close', cancel)
  try { return await work(controller.signal) }
  finally { res.off('close', cancel) }
}

async function dispatchConnectionApi(service: ConnectionService, executions: ExecutionStore, executionOwner: string, req: IncomingMessage, res: ServerResponse, paneId?: string) {
  const send = (status: number, body: unknown) => { if (!res.destroyed) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)) } }
  if (typeof executionOwner !== 'string' || executionOwner.length > 160 || /[\0\r\n]/.test(executionOwner)) {
    send(404, { error: '当前对话已失效。' })
    return
  }
  // 会话 id 只在 AI/文档类动作上传给 service：不传（窗口模式、老客户端）继续读写工作区布局。
  const conversation = executionOwner || undefined
  const storage = () => ({ executionHistory: { degraded: executions.storageDegraded, retrying: executions.persistenceRetrying }, workspace: { degraded: service.storageDegraded } })
    if (req.method === 'GET') {
    try {
      // 快照协商：新客户端带 compact=1 时省略 sharedQuery.sql；旧标签页不带仍拿全量。
      const compact = new URL(req.url ?? '/', 'http://x').searchParams.get('compact') === '1'
      // 带 paneId 时布局来自该页签记录（L3），不带时退回遗留工作区布局（AI 工具与窗口页）。
      // 带会话 id 时 aiDocument 来自该会话文件（L2），不回写工作区布局。
      send(200, { ...service.snapshot(!compact, paneId, conversation), storage: storage() })
    } catch (error) {
      const message = error instanceof Error ? error.message : '工作区数据暂时不可用，请稍后重试。'
      // GET 只读取快照：能走到这里说明存储读失败或插件正在关闭，不是请求格式错误。
      // 404 只保留“会话失效”语义，其余统一 503，避免内部错误被浏览器显示成 400。
      const status = message.includes('已失效') ? 404 : 503
      console.warn(`[database] 请求失败 requestId=${requestIdOf(req) ?? '-'} action=snapshot status=${status}`)
      send(status, { error: message })
    }
    return
  }
  if (req.method !== 'POST') { send(405, { error: '不支持此操作。' }); return }
  if (!req.headers['content-type']?.startsWith('application/json')) { send(415, { error: '需要 JSON 请求。' }); return }
  let body: Record<string, unknown> | undefined
  try {
    const limit = req.headers[SQL_PAYLOAD_HEADER] === '1' ? SQL_PAYLOAD_MAX_BYTES : CONNECTION_REQUEST_MAX_BYTES
    const tooLarge = () => { res.setHeader('Connection', 'close'); send(413, { error: '连接请求过大。', effect: 'none', phase: 'check' }) }
    if (Number(req.headers['content-length']) > limit) { tooLarge(); return }
    let size = 0; const chunks: Buffer[] = []
    for await (const chunk of req.iterator?.({ destroyOnReturn: false }) ?? req) {
      size += Buffer.byteLength(chunk)
      if (size > limit) { tooLarge(); return }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { send(400, { error: '请求格式不正确。' }); return }
    if (!body || typeof body !== 'object') { send(400, { error: '请求格式不正确。' }); return }
    if (size > CONNECTION_REQUEST_MAX_BYTES && !acceptsManualSqlPayload(body.action)) { tooLarge(); return }
    const requestBody = body
    const unsupported = () => send(400, { error: '不支持此操作。' })
    type ActionHandler = (input: Record<string, unknown>) => Promise<void>
    const requireId = (input: Record<string, unknown>): string | undefined => {
      if (typeof input.id === 'string') return input.id
      unsupported()
      return undefined
    }
    const serviceRequest = (action: ServiceRequestAction): ActionHandler => async input => {
      const id = requireId(input)
      if (id === undefined) return
      send(200, await withResponseAbort(res, signal =>
        service.request(id, input.generation, action, input.input as CatalogRequest, signal)))
    }
    const redisNative = (action: string): ActionHandler => async input => {
      const id = requireId(input)
      if (id === undefined) return
      const request = input.input && typeof input.input === 'object' ? input.input as Record<string, unknown> : {}
      send(200, await withResponseAbort(res, signal => service.sourceNative({ sourceId: 'redis', connectionId: id,
        generation: input.generation, action, input: request, actor: 'user', signal })))
    }
    const openConnection = (test: boolean): ActionHandler => async input => {
      const result = test
        ? await withResponseAbort(res, signal => service.open(input.input, true, typeof input.id === 'string' ? input.id : undefined, signal))
        : await service.open(input.input, false)
      send(200, result)
    }
    const handlers = {
      'execution-list': async input => {
        const connectionId = typeof input.connectionId === 'string' ? input.connectionId : undefined
        send(200, scopedExecutionPage({ revision: executions.revision(executionOwner), items: executions.list(executionOwner) }, connectionId))
      },
      'execution-get': async input => {
        if (typeof input.executionId !== 'string' && !(typeof input.requestId === 'string' && typeof input.id === 'string'
          && typeof input.generation === 'string' && typeof input.schema === 'string')) { unsupported(); return }
        const record = typeof input.executionId === 'string' ? executions.get(input.executionId, true)
          : typeof input.requestId === 'string' && typeof input.id === 'string' && typeof input.generation === 'string' && typeof input.schema === 'string'
            ? executions.knowledgeRequest(input.requestId, input.id, input.generation, input.schema) : undefined
        if (!record) { send(404, { error: '执行记录不存在。' }); return }
        // AI 执行记录仍按会话隔离；工作台人工执行不带会话归属，在所有入口可见，但右区可额外限定连接。
        if (record.conversationId !== undefined && record.conversationId !== executionOwner
          || typeof input.connectionId === 'string' && record.connectionId !== input.connectionId) { send(404, { error: '执行记录不存在。' }); return }
        send(200, record)
      },
      'execution-cancel': async input => {
        if (typeof input.executionId !== 'string') { unsupported(); return }
        const current = executions.get(input.executionId)
        if (!current) { send(404, { error: '执行记录不存在。' }); return }
        if (current.conversationId !== undefined && current.conversationId !== executionOwner
          || typeof input.connectionId === 'string' && current.connectionId !== input.connectionId) { send(404, { error: '执行记录不存在。' }); return }
        send(200, executions.cancel(input.executionId, executions.dispatched(input.executionId)))
      },
      'execution-wait': async input => {
        const revision = typeof input.revision === 'number' ? input.revision : 0
        const connectionId = typeof input.connectionId === 'string' ? input.connectionId : undefined
        send(200, { ...scopedExecutionPage(await withResponseAbort(res, signal => executions.wait(executionOwner, revision, 10000, signal)), connectionId), storage: storage() })
      },
      'execution-persistence-retry': async input => {
        if (Object.keys(input).some(key => key !== 'action')) { unsupported(); return }
        const outcome = await executions.retryPersistence()
        send(outcome.saved ? 200 : 503, { ...outcome, storage: storage(), ...(outcome.saved ? {} : { error: '执行历史仍未可靠落盘，请检查存储后重试。' }) })
      },
      'execution-latest': async input => {
        const id = requireId(input)
        if (id === undefined) return
        send(200, { execution: executions.latestDisplay(id, executionOwner) || null })
      },
      'nacos-request': async input => {
        const id = requireId(input)
        if (id === undefined) return
        const request = input.input as Record<string, unknown>
        if (!request || typeof request.operation !== 'string' || request.actor !== undefined || request.initiator !== undefined) throw new Error('Nacos 请求无效。')
        if (!request.operation.startsWith('nacos-')) throw new Error('不支持此 Nacos 操作。')
        send(200, await withResponseAbort(res, signal => service.sourceNative({ connectionId: id, generation: input.generation, action: request.operation as string, input: request, actor: 'user', signal })))
      },
      catalog: serviceRequest('catalog'),
      'table-stats': serviceRequest('table-stats'),
      query: serviceRequest('query'),
      'manual-query': serviceRequest('manual-query'),
      'sql-knowledge-run': async input => { await knowledgeExecutionApi(service, executions, input, res) },
      browse: serviceRequest('browse'),
      maintenance: async input => {
        const id = requireId(input)
        if (id === undefined) return
        send(200, await withResponseAbort(res, signal =>
          service.request(id, input.generation, 'maintenance', input.input as MaintenanceRequest, signal)))
      },
      'oracle-value': serviceRequest('oracle-value'),
      'redis-command': async input => { const id = requireId(input); if (id !== undefined) send(200, await withResponseAbort(res, signal => service.executeRedisCommand(id, input.generation, input.input, signal))) },
      'redis-scan': redisNative('redis-scan'),
      'redis-key-suggest': redisNative('redis-key-suggest'),
      'redis-key': redisNative('redis-key'),
      'redis-metadata': redisNative('redis-metadata'),
      'source-execute': async input => {
        const id = requireId(input)
        if (id === undefined) return
        if (!input.input || typeof input.input !== 'object' || typeof (input.input as { text?: unknown }).text !== 'string') { unsupported(); return }
        send(200, await withResponseAbort(res, signal => service.executeText({ connectionId: id, generation: input.generation, text: (input.input as { text: string }).text, signal, initiator: 'user', context: (input.input as { context?: unknown }).context })))
      },
      'explorer-list': async input => {
        const id = requireId(input)
        if (id === undefined) return
        if (!input.input || typeof input.input !== 'object' || Array.isArray(input.input)) { unsupported(); return }
        send(200, await withResponseAbort(res, signal => service.explorerList(id, input.generation, input.input as import('../shared/explorer.ts').ExplorerListInput, signal)))
      },
      'explorer-read': async input => {
        const id = requireId(input)
        if (id === undefined) return
        if (!input.input || typeof input.input !== 'object' || Array.isArray(input.input) || typeof (input.input as { ref?: unknown }).ref !== 'string') { unsupported(); return }
        send(200, await withResponseAbort(res, signal => service.explorerRead(id, input.generation, input.input as import('../shared/explorer.ts').ExplorerReadInput, signal)))
      },
      'shared-query-get': async input => {
        const id = requireId(input)
        if (id !== undefined) send(200, { sharedQuery: service.getSharedQuery(id, conversation) })
      },
      'execution-document-get': async input => {
        const id = requireId(input)
        if (id !== undefined) send(200, { document: service.getExecutionDocument(id, input.generation, conversation, paneId) })
      },
      'execution-document-update': async input => {
        const id = requireId(input)
        if (id === undefined) return
        const document = service.updateExecutionDocumentFromBrowser(id, input, conversation, paneId)
        send(200, { document, ...(input.source === 'format' ? { sharedQuery: service.getSharedQuery(id, conversation) } : {}) })
      },
      'execution-document-context': async input => {
        const id = requireId(input)
        if (id === undefined) return
        service.assertBrowserDocumentRequest(id, input.generation, input.revision, conversation)
        const context = input.context ?? (typeof input.database === 'string' ? { database: input.database } : undefined)
        if (!context || typeof context !== 'object' || Array.isArray(context)) { unsupported(); return }
        send(200, { document: service.patchExecutionDocumentContext(id, context as Record<string, unknown>, input.generation, typeof input.revision === 'number' ? input.revision : undefined, conversation) })
      },
      'execution-document-control': async input => {
        const id = requireId(input)
        if (id === undefined) return
        service.assertBrowserDocumentRequest(id, input.generation, input.revision, conversation)
        send(200, { document: service.controlExecutionDocument(id, input.controller === 'ai' ? 'ai' : 'user', typeof input.reason === 'string' ? input.reason : 'user-takeover', input.generation, input.revision as number, conversation) })
      },
      'execution-document-run': async input => {
        const id = requireId(input)
        if (id === undefined) return
        if (typeof input.revision !== 'number') { unsupported(); return }
        send(200, await withResponseAbort(res, signal => service.runExecutionDocument(id, input.generation, input.revision as number, signal, typeof input.text === 'string' ? input.text : undefined, input.snapshot, conversation)))
      },
      'shared-query-update': async input => {
        const id = requireId(input)
        if (id === undefined) return
        send(200, { sharedQuery: service.updateSharedQueryFromBrowser(id, input, conversation, paneId) })
      },
      'shared-query-control': async input => {
        const id = requireId(input)
        if (id === undefined) return
        service.assertBrowserDocumentRequest(id, input.generation, input.revision, conversation)
        service.controlExecutionDocument(id, input.controller === 'ai' ? 'ai' : 'user', typeof input.reason === 'string' ? input.reason : 'user-takeover', input.generation, input.revision as number, conversation)
        send(200, { sharedQuery: service.getSharedQuery(id, conversation) })
      },
      'shared-query-run': async input => {
        const id = requireId(input)
        if (id === undefined) return
        service.assertBrowserDocumentRequest(id, input.generation, input.revision, conversation)
        const request = {
          connectionId: id,
          generation: input.generation,
          schema: String(input.schema || ''),
          sql: String(input.sql || ''),
          revision: typeof input.revision === 'number' ? input.revision : undefined,
          initiator: parseBrowserQueryInitiator(input.initiator),
          purpose: input.purpose === 'verify' || input.purpose === 'result' ? input.purpose : undefined,
          // 只指定文档作用域：人工执行的身份里仍不写会话归属（记录可见性保持原样）。
          ...(conversation ? { conversationId: conversation } : {}),
        }
        send(200, await withResponseAbort(res, signal => service.runSharedQuery(request, signal)))
      },
      'shared-query-explain': async input => {
        const id = requireId(input)
        if (id === undefined) return
        if (typeof input.revision !== 'number') { send(400, { error: '缺少文档修订，请刷新。' }); return }
        const explainInput = { schema: String(input.schema || ''), sql: String(input.sql || ''), revision: input.revision, initiator: 'user' as const, ...(conversation ? { conversationId: conversation } : {}) }
        send(200, await withResponseAbort(res, signal => service.explainPlan(id, input.generation, explainInput, signal)))
      },
      activate: async input => {
        service.activate(typeof input.id === 'string' ? input.id : undefined, paneId)
        send(200, { saved: true })
      },
      'pane-close': async () => {
        if (!paneId) { unsupported(); return }
        send(200, service.closePane(paneId))
      },
      'pane-draft': async input => {
        if (!paneId) { unsupported(); return }
        const pane = service.savePaneDraft(paneId, input.draft ?? input)
        send(200, { pane: { paneId: pane.paneId, ...(pane.draft ? { draft: pane.draft } : {}) } })
      },
      'connection-visible-schemas': async input => {
        const id = requireId(input)
        if (id !== undefined) send(200, { workbench: service.saveVisibleSchemas(id, input.visibleSchemas, paneId), ...service.state(id, paneId) })
      },
      'connection-state': async input => {
        const id = requireId(input)
        if (id !== undefined) send(200, service.state(id, paneId))
      },
      workbench: async input => {
        const id = requireId(input)
        if (id === undefined) return
        const patch = input.workbench && typeof input.workbench === 'object' ? input.workbench as Record<string, unknown> : {}
        if (Object.hasOwn(patch, 'visibleSchemas')) {
          if (Object.keys(patch).some(key => key !== 'visibleSchemas')) throw new Error('请分别保存共享过滤设置和草稿。')
          send(200, { workbench: service.saveVisibleSchemas(id, patch.visibleSchemas, paneId), ...service.state(id, paneId) })
        } else send(200, { workbench: service.saveWorkbench(id, input.workbench, paneId) })
      },
      'workbench-tabs': async input => {
        send(200, service.saveWorkbenchTabs(input.input ?? input, paneId))
      },
      organize: async input => {
        if (!input.input || typeof input.input !== 'object' || Array.isArray(input.input)) { unsupported(); return }
        send(200, service.organizeWorkspace(input.input))
      },
      'connection-move': async input => {
        if (!input.input || typeof input.input !== 'object' || Array.isArray(input.input)) { unsupported(); return }
        send(200, service.moveConnection(input.input))
      },
      'navicat-scan': async () => {
        send(200, await service.navicatScan())
      },
      'sqlite-pick': async input => {
        // 系统文件框由宿主弹：浏览器侧拿不到本机绝对路径，只能回传用户选中的结果。
        send(200, await pickSqliteFile({
          mode: input.mode === 'new' ? 'new' : 'open',
          defaultPath: typeof input.defaultPath === 'string' ? input.defaultPath : undefined,
        }))
      },
      'sync-navicat': async input => {
        send(200, await service.syncNavicat(input.connections))
      },
      'import-connections': async input => {
        send(200, service.importConnections(input.connections))
      },
      'import-queries': async input => {
        send(200, await service.importQueries(input.queries))
      },
      disconnect: async input => {
        const id = requireId(input)
        if (id === undefined) return
        await service.disconnect(id)
        send(200, { disconnected: true, ...service.state(id, paneId) })
      },
      remove: async input => {
        const id = requireId(input)
        if (id === undefined) return
        await service.remove(id)
        send(200, { removed: true, ...service.state(id, paneId) })
      },
      update: async input => {
        const id = requireId(input)
        if (id !== undefined) send(200, await service.update(id, input.input))
      },
      'connection-start': async input => {
        if (typeof input.operationId !== 'string' || input.id !== undefined && typeof input.id !== 'string') { unsupported(); return }
        // 可选等待窗口（上限 5s）：本地库建连常在几百毫秒内完成，等到就随受理回执直接回最终结果。
        const wait = typeof input.wait === 'number' && Number.isFinite(input.wait) ? Math.min(Math.max(Math.trunc(input.wait), 0), 5000) : 0
        send(202, await service.startConnectionWait(input.input, input.operationId, typeof input.id === 'string' ? input.id : undefined, wait))
      },
      'connection-stop-recovery': async input => {
        const id=requireId(input)
        if(id===undefined)return
        await service.stopRecovery(id)
        send(200,{paused:true,...service.state(id, paneId)})
      },
      'connection-resume-recovery': async input => {
        const id=requireId(input)
        if(id===undefined)return
        service.resumeRecovery(id)
        send(200,{paused:false,...service.state(id, paneId)})
      },
      'connection-cancel': async input => {
        const id = requireId(input)
        if (id === undefined || typeof input.operationId !== 'string') { unsupported(); return }
        await service.cancelConnection(id, input.operationId)
        send(200, { cancelled: true, ...service.state(id, paneId) })
      },
      test: openConnection(true),
      connect: openConnection(false),
    } satisfies Record<ConnectionApiAction, ActionHandler>

    if (typeof requestBody.action === 'string' && (requestBody.action.startsWith('knowledge-') || requestBody.action.startsWith('template-'))) {
      send(200, await service.handleKnowledge(requestBody))
      return
    }
    if (!isConnectionApiAction(requestBody.action)) { unsupported(); return }
    await handlers[requestBody.action](requestBody)
  } catch (error) {
    const message = error instanceof Error ? error.message : '连接请求失败。'
    const code = error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : inferConnectionErrorCode(message)
    // 客户端切换对象/关闭页签会中止在途读取；此时不再回 400，避免浏览器 Network 里留下
    // 一条无意义的「Bad Request」。请求方已经取消，没有需要读取的响应。
    if (code === CONNECTION_ERROR_CODES.cancelled) { if (!res.writableEnded) res.destroy(); return }
    const status = httpStatusForConnectionError(code)
    const action = typeof body?.action === 'string' ? body.action.slice(0, 40) : '-'
    // 失败日志带上客户端 X-Request-Id：排查时用同一个 id 对前端 Network 面板，不记 SQL 正文。
    console.warn(`[database] 请求失败 requestId=${requestIdOf(req) ?? '-'} action=${action} status=${status} code=${code ?? '-'}`)
    const outcome = error as { stage?:string; queueMs?:number; operation?:string; errno?:unknown; vendorCode?:number; sqlState?:string; effect?: string; phase?: string; category?: string; connectionCategory?: string; databaseCode?: string; steps?: unknown; batch?: unknown; sourceResult?: unknown; executionId?: string; executionStatus?: string;
      kind?: 'query' | 'write' | 'explain'; identity?: unknown; connectionId?: string; generation?: string; schema?: string; context?: Record<string, string>; documentText?: string; executedSql?: string; queryRevision?: number; initiator?: 'user' | 'ai'; statementsComplete?: boolean }
    send(status, { error: message, stage:outcome.stage, queueMs:outcome.queueMs,
      ...(outcome.queueMs !== undefined || outcome.stage === 'execution' ? {connectionId:outcome.connectionId,generation:outcome.generation} : {}), operation:outcome.operation, vendorCode:outcome.vendorCode, sqlState:outcome.sqlState, ...(code ? { code } : {}),
      ...(outcome.effect ? { effect: outcome.effect } : {}), ...(outcome.phase ? { phase: outcome.phase } : {}),
      ...(outcome.category ? { category: outcome.category } : {}), ...(outcome.connectionCategory ? { connectionCategory: outcome.connectionCategory } : {}), ...(outcome.databaseCode ? { databaseCode: outcome.databaseCode } : {}), ...(outcome.errno !== undefined ? { errno: outcome.errno } : {}),
      ...(outcome.sourceResult ? { sourceResult: outcome.sourceResult } : {}),
      ...(outcome.executionId ? { executionId: outcome.executionId, status: outcome.executionStatus, connectionId: outcome.connectionId,
        generation: outcome.generation, schema: outcome.schema, context: outcome.context, documentText: outcome.documentText,
        executedSql: outcome.executedSql, queryRevision: outcome.queryRevision, initiator: outcome.initiator,
        ...(outcome.identity ? { identity: outcome.identity } : {}), ...(outcome.kind ? { kind: outcome.kind } : {}) } : {}), ...(outcome.steps ? { steps: outcome.steps } : {}), ...(outcome.batch ? { batch: outcome.batch } : {}), ...(outcome.statementsComplete ? { statementsComplete: outcome.statementsComplete } : {}) })
  }
  finally { if (body?.input && typeof body.input === 'object') { (body.input as Record<string, unknown>).password = ''; (body.input as Record<string, unknown>).caPem = '' } }
}

/**
 * 客户端请求 id：把 `X-Request-Id` 只作为日志关联键。
 * 只接受 ≤128 个无控制字符的可见值；缺失或不合法返回 undefined（日志记 `-`），不影响请求本身。
 */
export function requestIdOf(req: Pick<IncomingMessage, 'headers'>): string | undefined {
  const header = req.headers['x-request-id']
  const value = Array.isArray(header) ? header[0] : header
  const trimmed = typeof value === 'string' ? value.trim() : ''
  return trimmed && trimmed.length <= 128 && !/[\0-\x1f\x7f]/.test(trimmed) ? trimmed : undefined
}

/** Every HTTP/standalone caller gets a terminal outcome, including failures while serializing an error. */
export async function connectionApi(service: ConnectionService, executions: ExecutionStore, executionOwner: string, req: IncomingMessage, res: ServerResponse, paneId?: string): Promise<void> {
  try { await dispatchConnectionApi(service, executions, executionOwner, req, res, paneId) }
  catch {
    const requestId = requestIdOf(req) ?? '-'
    // 失败日志与前端 Network 面板共用一个 id：即使在这里序列化响应失败，也能按 id 回查。
    console.warn(`[database] 请求未完成 requestId=${requestId} path=${(req.url ?? '/').split('?')[0]}`)
    if (res.destroyed || res.writableEnded) return
    if (res.headersSent) { res.destroy(); return }
    res.writeHead(500, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
    res.end('{"error":"数据库请求未能完成，请刷新后重试。"}')
  }
}
