import { createLatestSaveScheduler } from './latest-save.ts'
import { useNavigationGuard } from '../parts/navigation-guard.ts'
import { useWorkspaceUsage } from '../parts/retained-workspace.tsx'
import { useEffect, useReducer, useRef } from 'react'
import type { Connection, WorkspaceBridge } from '../../../shared/workbench.ts'
import { sameStringMap, type ExecutionDocument } from '../../../shared/execution-document.ts'
import type { WorkbenchEvent } from '../../../shared/execution.ts'
import { matchesResultOwner, type ResultIdentity } from '../../../shared/query-sync.ts'
import { useExecutionItems } from '../../ai-query-bus.ts'
import { createRequestScope } from '../parts/request-scope.ts'
import { prepareSqlFormat, type SqlFormatRange } from '../../../shared/sql-format.ts'
import type { SqlEditorFormatRequest } from '../../sql/editor-format.ts'
import {
  executionDocumentBlocked as blocked, executionDocumentDirty as dirty, executionDocumentReducer as reducer,
  initialExecutionDocumentState as initial, type ExecutionDocumentAction as Action,
} from './document-conflict.ts'

export function useExecutionDocument(bridge: WorkspaceBridge, connection: Connection, executionContext: Record<string, string> = {}, executionContextKey = '') {
  const [state, dispatch] = useReducer(reducer, connection.dialect, initial)
  // Async work reads the current reducer state, not an independently mutable document.
  const current = useRef(state)
  const commit = (action: Action) => { current.current = reducer(current.current, action); dispatch(action) }
  const queue = useRef<Promise<void>>(Promise.resolve())
  const scheduler = useRef(createLatestSaveScheduler())
  const formatting = useRef<Promise<ExecutionDocument>>()
  const identity = `${connection.id}\0${connection.dialect}\0${connection.generation || ''}\0${executionContextKey}`
  const identityRef = useRef(identity)
  const scope = useRef(createRequestScope(identity))
  if (identityRef.current !== identity) scope.current.invalidate(identity)
  identityRef.current = identity
  const connectionRef = useRef(connection); connectionRef.current = connection
  const contextRef = useRef(executionContext); contextRef.current = executionContext
  const previous = useRef({ id: connection.id, source: connection.dialect, generation: connection.generation, context: executionContextKey })
  const resultOwner = () => {
    const binding = connectionRef.current, document = current.current.draft
    return { connectionId: binding.id, generation: binding.generation, sql: document.text, queryRevision: document.revision,
      controller: document.controller, context: document.context }
  }
  const load = async (preserveDraft = false) => {
    if (!bridge.executions || !connection.live) return
    const ticket = scope.current.begin(), version = current.current.version
    try {
      const response = await bridge.executions('execution-document-get', { id: connection.id, generation: connection.generation }, ticket.signal) as { document?: ExecutionDocument }
      if (!scope.current.isCurrent(ticket) || !response.document) return
      commit({ type: 'snapshot', document: response.document, version, preserveDraft })
      if (version === current.current.version && !dirty(current.current) && executionContextKey
        && !sameStringMap(current.current.draft.context, contextRef.current)) saveDraft(current.current.draft.text, false, contextRef.current)
    } catch (error) {
      if (scope.current.isCurrent(ticket)) throw error
    } finally { scope.current.finish(ticket) }
  }
  const saveDraft = (text: string, takeControl = true, target = current.current.draft.context, source = 'user', format?: { revision: number; text: string; range?: SqlFormatRange }) => {
    const immediate = source !== "user" || current.current.confirmed?.controller !== "user"
    const context = { ...target }
    commit({ type: 'edit', text, context, takeControl })
    const version = current.current.version, owner = identity
    if (blocked(current.current)) return
    const submit = () => {
      queue.current = queue.current.catch(() => {}).then(async () => {
        if (!bridge.executions || identityRef.current !== owner) return
        if (blocked(current.current)) throw new Error(current.current.save.error || '最后本地草稿已保留，请显式重试保存。')
        const ticket = scope.current.begin()
        try {
          if (!scope.current.isCurrent(ticket)) return
          // 冲突后重新载入会整份换掉草稿：这次晚到的保存必须作废，不能把旧正文写回去。
          if (text !== current.current.draft.text) return
          if (!current.current.confirmed) {
            const fresh = await bridge.executions('execution-document-get', { id: connection.id, generation: connection.generation }, ticket.signal) as { document?: ExecutionDocument }
            if (!scope.current.isCurrent(ticket)) return
            if (fresh.document) commit({ type: 'snapshot', document: fresh.document, preserveDraft: true })
          }
          const revision = format?.revision ?? current.current.confirmed?.revision
          if (revision === undefined) throw new Error('尚未读取权威文档，请刷新后重试。')
          if (format && (revision !== current.current.confirmed?.revision || format.text !== current.current.confirmed?.text
            || !sameStringMap(context, current.current.confirmed.context))) throw new Error('内容已变化，请重新格式化；本地草稿已保留。')
          const response = await bridge.executions('execution-document-update', { id: connection.id, generation: connection.generation, text, context, revision, source,
            ...(format?.range ? { formatRange: format.range } : {}) }, ticket.signal) as { document?: ExecutionDocument }
          if (!scope.current.isCurrent(ticket)) return
          if (!response.document || response.document.text !== text || !sameStringMap(response.document.context, context)) throw new Error('保存回执与草稿不一致，请刷新后重试。')
          commit({ type: 'snapshot', document: response.document, acknowledged: version })
        } finally { scope.current.finish(ticket) }
      }).catch(async caught => {
        if (identityRef.current !== owner) return
        scheduler.current.cancel()
        commit({ type: 'save-failed', error: caught instanceof Error ? caught.message : 'AI Query 保存失败。' })
        await load(true).catch(() => {})
      }).finally(() => { if (identityRef.current === owner) commit({ type: 'settled' }) })
      return queue.current
    }
    scheduler.current.schedule(submit, immediate)
  }
  useEffect(() => {
    scheduler.current.cancel()
    formatting.current = undefined
    scope.current = createRequestScope(identity)
    const old = previous.current
    previous.current = { id: connection.id, source: connection.dialect, generation: connection.generation, context: executionContextKey }
    queue.current = Promise.resolve()
    if (old.id !== connection.id || old.source !== connection.dialect) commit({ type: 'reset', source: connection.dialect })
    else if (old.generation !== connection.generation) commit({ type: 'reconnect' })
    else if (old.context !== executionContextKey) {
      commit({ type: 'reconnect' })
      if (!blocked(current.current)) saveDraft(current.current.draft.text, false, contextRef.current)
      else {
        commit({ type: 'edit', text: current.current.draft.text, context: { ...contextRef.current }, takeControl: false })
        commit({ type: 'settled' })
      }
    }
    const owner = identity
    void load(dirty(current.current)).catch(caught => {
      if (identityRef.current === owner) commit({ type: 'read-failed', error: caught instanceof Error ? caught.message : 'AI Query 读取失败。' })
    })
    return () => { scheduler.current.cancel(); scope.current.dispose() }
  }, [identity])
  const flush = async () => {
    const owner = identity, version = current.current.version
    await scheduler.current.flush()
    await queue.current.catch(() => {})
    if (identityRef.current !== owner || current.current.version !== version) throw new Error("内容已变化或目标已变化，请重新操作；草稿已保留。")
    if (dirty(current.current) || current.current.pending || blocked(current.current)) throw new Error(current.current.save.error || '当前草稿尚未保存，请重试保存。')
    if (!current.current.confirmed) throw new Error('尚未读取权威文档，请刷新后重试。')
    return current.current.confirmed
  }
  const control = (controller: 'ai' | 'user'): Promise<void> => {
    const owner = identity, version = current.current.version
    if (current.current.controlling) return queue.current
    commit({ type: 'operation', controlling: controller, error: '' })
    const task = queue.current.catch(() => {}).then(async () => {
      if (!bridge.executions || identityRef.current !== owner) throw new Error('连接已变化，控制操作未完成。')
      if (controller === 'ai' && (version !== current.current.version || dirty(current.current) || blocked(current.current))) throw new Error('内容已变化或尚未保存，不能交还 AI。')
      const ticket = scope.current.begin()
      try {
        if (!current.current.confirmed) await load(true)
        if (!scope.current.isCurrent(ticket)) throw new Error('连接已变化，控制操作未完成。')
        const response = await bridge.executions('execution-document-control', { id: connection.id, generation: connection.generation, controller, revision: current.current.confirmed?.revision }, ticket.signal) as { document?: ExecutionDocument }
        if (!scope.current.isCurrent(ticket)) throw new Error('连接已变化，控制操作未完成。')
        if (!response.document || response.document.controller !== controller) throw new Error('控制回执缺失或不一致，请刷新后重试。')
        commit({ type: 'snapshot', document: response.document, acknowledged: current.current.acknowledged })
        if (controller === 'ai' && version !== current.current.version) {
          const restored = await bridge.executions('execution-document-control', { id: connection.id, generation: connection.generation, controller: 'user', reason: 'user-edit', revision: current.current.confirmed?.revision }, ticket.signal) as { document?: ExecutionDocument }
          if (scope.current.isCurrent(ticket) && restored.document) commit({ type: 'snapshot', document: restored.document, acknowledged: current.current.acknowledged })
          throw new Error('归还期间内容再次变化，已保留用户控制，请保存后重试。')
        }
      } finally { scope.current.finish(ticket) }
    }).catch(caught => {
      if (identityRef.current === owner) commit({ type: 'operation', error: caught instanceof Error ? caught.message : '控制权变更失败。' })
      throw caught
    }).finally(() => { if (identityRef.current === owner) commit({ type: 'operation', controlling: null }) })
    queue.current = task
    return task
  }
  const run = async (executionText?: string) => {
    if (!bridge.executions || !connection.live || current.current.busy || current.current.controlling) return
    const version = current.current.version, ticket = scope.current.begin()
    let executionIdentity: ResultIdentity | undefined
    commit({ type: 'operation', busy: true, error: '' })
    // 草稿快照（O3）：执行读页签当前草稿，不先把草稿写回会话文档。
    // 执行窗口内暂缓编辑器自动保存，避免文档修订被推进让回执落空；结束后仍按原来的 debounce 链同步草稿。
    const pendingSave = scheduler.current.phase !== 'saved'
    scheduler.current.cancel()
    try {
      await queue.current.catch(() => {})
      if (!scope.current.isCurrent(ticket)) return
      if (version !== current.current.version) throw new Error('内容已变化，请重新执行。')
      await control('user')
      if (!scope.current.isCurrent(ticket)) return
      if (version !== current.current.version) throw new Error('内容已变化，请重新执行。')
      const controlled = current.current.confirmed!
      if (executionContextKey && !sameStringMap(controlled.context, contextRef.current)) throw new Error('当前执行目标尚未保存，不能执行。')
      const draft = current.current.draft
      const snapshot = { text: executionText ?? draft.text, revision: draft.revision, baseRevision: controlled.revision,
        connectionGeneration: connectionRef.current.generation || '' }
      if (!snapshot.text.trim()) throw new Error('请先输入命令。')
      // 回执归属按快照正文算：会话文档此时还是旧正文，拿文档正文比较会把本次回执判成别人的。
      executionIdentity = { ...resultOwner(), documentText: snapshot.text, executedSql: snapshot.text, initiator: 'user',
        draftSnapshot: { baseRevision: snapshot.baseRevision } }
      const reply = await bridge.executions('execution-document-run', { id: connection.id, generation: connection.generation,
        revision: controlled.revision, snapshot }, ticket.signal)
      if (!reply || typeof reply !== 'object' || !('identity' in reply)) throw new Error('缺少有效执行身份，结果未接收。')
      if (scope.current.isCurrent(ticket) && version === current.current.version
        && matchesResultOwner((reply as {identity: ResultIdentity}).identity, { ...resultOwner(), context: controlled.context, sql: snapshot.text, queryRevision: controlled.revision })) {
        return reply
      }
    } catch (caught) {
      if (scope.current.isCurrent(ticket) && version === current.current.version && (!executionIdentity || matchesResultOwner(executionIdentity, resultOwner()))) {
        commit({ type: 'operation', error: caught instanceof Error ? caught.message : '执行失败。' })
        const failure = caught as ResultIdentity & { executionId?: string; executionStatus?: string; steps?: unknown; batch?: unknown }
        if (failure.executionId && !dirty(current.current) && matchesResultOwner(failure, resultOwner())) {
          const reply = { ...failure, executionId: failure.executionId, status: failure.executionStatus, sql: failure.executedSql,
            result: { columns: [], rows: [], truncated: false, elapsedMs: 0, message: caught instanceof Error ? caught.message : '执行失败。', steps: failure.steps, batch: failure.batch } }
          return reply
        }
      }
    } finally {
      if (scope.current.isCurrent(ticket)) commit({ type: 'operation', busy: false })
      scope.current.finish(ticket)
      // 被暂缓的那次自动保存照旧补上：这是编辑器的 debounce，不是执行触发的同步。
      if (pendingSave && !blocked(current.current) && dirty(current.current)) saveDraft(current.current.draft.text, false, current.current.draft.context)
    }
  }
  const applyEvent = (event: WorkbenchEvent) => {
    const binding = connectionRef.current
    if (event.connectionId !== binding.id || event.generation !== binding.generation) return
    if (event.type === 'EXECUTION_DOCUMENT_CHANGED' && event.document && !current.current.pending && !dirty(current.current)) {
      if (executionContextKey && !sameStringMap(event.document.context, contextRef.current)) return
      commit({ type: 'snapshot', document: event.document, version: current.current.version })
    }

  }
  useExecutionItems(bridge, page => {
    if (page.gap) { void load().catch(caught => commit({ type: 'read-failed', error: caught instanceof Error ? caught.message : '文档恢复失败。' })); return }
    for (const event of page.events || []) applyEvent(event)
  }, () => { void load().catch(() => {}) })
  const formatText = (request: SqlEditorFormatRequest): Promise<ExecutionDocument> => {
    if (formatting.current) return formatting.current
    const owner = identity, version = current.current.version, snapshot = current.current.draft
    const task = (async () => {
      const saved = await flush()
      if (identityRef.current !== owner || version !== current.current.version || request.text !== saved.text
        || snapshot.text !== saved.text || !sameStringMap(snapshot.context, saved.context)) throw new Error('内容已变化，请重新格式化；本地草稿已保留。')
      const result = prepareSqlFormat(saved.text, connection.dialect, request.range)
      if (result.text === saved.text) return saved
      request.apply(result)
      saveDraft(result.text, result.kind === 'values', saved.context, 'format', { revision: saved.revision, text: saved.text, range: request.range })
      return flush()
    })()
    formatting.current = task
    void task.finally(() => { if (formatting.current === task) formatting.current = undefined }).catch(() => {})
    return task
  }
  /** 冲突恢复①：重新载入。丢掉本地草稿，拿服务端最新版本（顺带把页签水位推到当前 revision）。 */
  const reload = async (): Promise<void> => {
    if (!bridge.executions) throw new Error('当前版本不支持重新载入。')
    const owner = identity
    scheduler.current.cancel()
    const ticket = scope.current.begin()
    try {
      const response = await bridge.executions('execution-document-get', { id: connection.id, generation: connection.generation }, ticket.signal) as { document?: ExecutionDocument }
      if (!scope.current.isCurrent(ticket)) return
      if (!response.document) throw new Error('重新载入失败：没有拿到最新文档，请重试。')
      commit({ type: 'reload', document: response.document })
    } catch (caught) {
      commit({ type: 'read-failed', error: caught instanceof Error ? caught.message : '重新载入失败，请重试。' })
      throw caught
    } finally { scope.current.finish(ticket) }
    if (identityRef.current !== owner) return
  }
  /** 冲突恢复②：保留本地草稿。停掉自动保存，会话文档保持 AI 那一版不被覆盖。 */
  const keepDraft = (): void => {
    scheduler.current.cancel()
    commit({ type: 'keep-draft' })
  }
  const unsaved = dirty(state) || state.pending > 0
  useWorkspaceUsage(undefined, state.busy, unsaved)
  useNavigationGuard('document:' + connection.id, unsaved, async () => {
    const owner = identity
    try { await flush(); return true }
    catch {
      if (identityRef.current !== owner) return false
      const discard = window.confirm('草稿保存失败。确定放弃未保存内容并关闭？取消后可重试保存。')
      if (discard) scheduler.current.cancel()
      return discard
    }
  }, connection.id)
  return { saveState: blocked(state) ? state.save.status : unsaved ? scheduler.current.phase === "saved" ? "scheduled" : scheduler.current.phase : "saved", document: state.draft, text: state.draft.text, error: state.operationError || state.save.error || state.readError,
    busy: state.busy || !!state.controlling, controlling: state.controlling, saveFailed: !!state.save.error, confirmedController: state.confirmed?.controller ?? 'ai', unsaved: dirty(state) || state.pending > 0, load, edit: (text: string, context?: Record<string, string>) => saveDraft(text, true, context),
    /** 视线冲突：界面要给「重新载入 / 保留本地草稿」两个动作，而不是只显示一句错误。 */
    conflict: state.save.status === 'conflict' && !state.save.kept, conflictKept: !!state.save.kept, reload, keepDraft,
    flush, formatText, retrySave: () => {
      const owner = identity
      void (async () => {
        await load(true)
        if (identityRef.current !== owner) return
        commit({ type: 'retry' })
        saveDraft(current.current.draft.text, false, current.current.draft.context)
        await flush()
      })().catch(caught => {
        if (identityRef.current === owner) commit({ type: 'save-failed', error: caught instanceof Error ? caught.message : '保存失败。' })
      })
    },
    takeOver: async () => { if (dirty(current.current)) await flush(); await control('user') }, returnToAi: async () => { await flush(); await control('ai') }, run }
}
export type ExecutionDocumentController = ReturnType<typeof useExecutionDocument>
