import { emptyExecutionDocument, type ExecutionDocument } from '../../../shared/execution-document.ts'
import type { Connection } from '../../../shared/workbench.ts'

/**
 * AI Query 文档的本地编辑状态机（纯函数，不依赖 React）。
 *
 * 冲突来源是服务端的 `DOCUMENT_SEEN_CONFLICT`：页签的视线（`seenRevision`）落后于当前文档，
 * 写入被拒。这里只负责把「冲突」变成两个可执行的选择：重新载入（拿最新 revision）或保留本地草稿
 * （不再写会话文档，AI 的版本原样留着）。
 */
export type ExecutionDocumentSaveState = {
  status: 'idle' | 'saving' | 'failed' | 'conflict'
  error?: string
  /** 冲突后用户选了「保留本地草稿」：不再自动保存，也不覆盖 AI 的版本。 */
  kept?: boolean
}

export type ExecutionDocumentState = {
  confirmed?: ExecutionDocument
  draft: ExecutionDocument
  version: number
  acknowledged: number
  pending: number
  save: ExecutionDocumentSaveState
  readError: string
  operationError: string
  busy: boolean
  controlling?: 'ai' | 'user'
}

export type ExecutionDocumentAction =
  | { type: 'edit'; text: string; context: Record<string, string>; takeControl: boolean }
  | { type: 'snapshot'; document: ExecutionDocument; version?: number; acknowledged?: number; preserveDraft?: boolean }
  | { type: 'settled' | 'retry' | 'reconnect' }
  | { type: 'save-failed' | 'read-failed'; error: string }
  | { type: 'reset'; source: Connection['dialect'] }
  | { type: 'reload'; document: ExecutionDocument }
  | { type: 'keep-draft' }
  | { type: 'operation'; busy?: boolean; error?: string; controlling?: 'ai' | 'user' | null }

export const initialExecutionDocumentState = (source: Connection['dialect']): ExecutionDocumentState => ({
  draft: emptyExecutionDocument(source), version: 0,
  acknowledged: 0, pending: 0, save: { status: 'idle' }, readError: '', operationError: '', busy: false,
})

export const executionDocumentDirty = (state: ExecutionDocumentState) => state.version !== state.acknowledged
export const executionDocumentBlocked = (state: ExecutionDocumentState) =>
  state.save.status === 'failed' || state.save.status === 'conflict'

/**
 * 保存失败是不是「视线落后」类冲突：服务端冲突码、AI 改写提示、修订/变化/冲突文案都算。
 * 其余失败（网络、校验）仍走「重试保存」。
 */
export function isDocumentConflict(message: string | undefined): boolean {
  if (!message) return false
  return /DOCUMENT_SEEN_CONFLICT|AI 已修改当前文档|修订|变化|冲突/.test(message)
}

/** Local edits and every remote document reply use this single acceptance boundary. */
export function executionDocumentReducer(state: ExecutionDocumentState, action: ExecutionDocumentAction): ExecutionDocumentState {
  switch (action.type) {
    case 'reset': return initialExecutionDocumentState(action.source)
    case 'edit': return { ...state, version: state.version + 1, pending: 1,
      draft: { ...state.draft, text: action.text, context: action.context, ...(action.takeControl ? { controller: 'user', controllerReason: 'user-edit' } : {}) },
      save: executionDocumentBlocked(state) ? state.save : { status: 'saving' }, operationError: '' }
    case 'snapshot': {
      const remote = action.document
      if (remote.sourceId !== state.draft.sourceId || (state.confirmed && remote.revision < state.confirmed.revision)) return state
      if (action.version !== undefined && action.version !== state.version && action.acknowledged === undefined && (!action.preserveDraft || !executionDocumentDirty(state))) return state
      const acknowledged = action.acknowledged === undefined ? state.acknowledged : Math.max(state.acknowledged, action.acknowledged)
      const replace = state.version === acknowledged && (!action.preserveDraft || !executionDocumentDirty(state))
      return { ...state, confirmed: remote, acknowledged, readError: '', draft: replace ? remote : { ...state.draft, revision: remote.revision },
        save: action.acknowledged !== undefined && replace ? { status: state.pending > 1 ? 'saving' : 'idle' } : state.save }
    }
    case 'settled': {
      const pending = executionDocumentDirty(state) && !executionDocumentBlocked(state) ? 1 : 0
      return { ...state, pending, save: executionDocumentBlocked(state) ? state.save : { status: pending ? 'saving' : 'idle' } }
    }
    case 'save-failed': return { ...state, save: { status: isDocumentConflict(action.error) ? 'conflict' : 'failed', error: action.error } }
    case 'read-failed': return { ...state, readError: action.error }
    case 'retry': return { ...state, save: { status: 'idle' } }
    // 重新载入：草稿与确认文档一起换成本地最新版本，脏标记清零，自动保存重新可用。
    case 'reload': return { ...state, confirmed: action.document, draft: action.document, acknowledged: state.version,
      pending: 0, readError: '', save: { status: 'idle' } }
    // 保留本地草稿：正文不动、确认文档仍是 AI 那一版，也不解除 blocked（下一次编辑不会偷偷发写请求）。
    case 'keep-draft': return { ...state, save: { status: 'conflict', kept: true, error: state.save.error } }
    case 'reconnect': return { ...state, confirmed: undefined, pending: 0, busy: false, controlling: undefined, operationError: '',
      save: executionDocumentDirty(state) ? { status: 'failed', error: state.save.error || '连接已变化，本地草稿已保留，请重试保存。' } : { status: 'idle' } }
    case 'operation': return { ...state, ...(action.busy !== undefined ? { busy: action.busy } : {}),
      ...(action.error !== undefined ? { operationError: action.error } : {}), ...(action.controlling !== undefined ? { controlling: action.controlling ?? undefined } : {}) }
  }
}
