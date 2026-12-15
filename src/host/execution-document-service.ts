import type { Connection } from '../shared/workbench.ts'
import { defaultExecutionSchema, legacySharedQueryDocument } from '../shared/workbench.ts'
import { assertDocumentRevision, emptyExecutionDocument, isDocumentRevision, updateExecutionDocument, controlExecutionDocument, withExecutionDocumentContext, type ExecutionDocument } from '../shared/execution-document.ts'
import { sanitizeConversationWorkbench, type ConversationLayout } from './conversation-workbench-store.ts'
import { hostModules, getSourceRuntime } from './data-sources/modules.ts'

export interface ExecutionDocumentPort {
  binding(id: string, generation?: unknown): Connection
  layout(): ConversationLayout
  save(layout: ConversationLayout): void
  changed(id: string, document: ExecutionDocument): void
  /** AI 默认连接指针跟会话走，供无显式 connectionId 的 AI 工具解析目标。 */
  aiConnection?(id: string): void
}

/** Owns document revisions and control; manual tab drafts remain a separate concern. */
export class ExecutionDocumentService {
  private readonly port: ExecutionDocumentPort
  constructor(port: ExecutionDocumentPort) { this.port = port }
  read(id: string, generation?: unknown): ExecutionDocument {
    const binding = this.port.binding(id, generation)
    const workbench = this.port.layout().workbenches[id]
    if (workbench?.aiDocument?.sourceId === binding.dialect) return workbench.aiDocument
    const kind = getSourceRuntime(binding.dialect).documentKind
    if (!kind) throw new Error('此数据源不支持此能力。')
    // 没有权威文档时旧 SharedQuery 只是迁移输入；迁移后的文档不再回读旧字段。
    const old = legacySharedQueryDocument(workbench, binding.dialect, defaultExecutionSchema(binding))
    return old && kind === 'sql'
      ? old
      : emptyExecutionDocument(binding.dialect, kind === 'sql' ? { schema: defaultExecutionSchema(binding) } : binding.dialect === 'redis' ? { database: binding.database } : {})
  }
  private commit(id: string, document: ExecutionDocument): ExecutionDocument {
    const layout = this.port.layout()
    layout.workbenches[id] = sanitizeConversationWorkbench({ ...layout.workbenches[id], aiDocument: document })
    this.port.save(layout)
    this.port.aiConnection?.(id)
    this.port.changed(id, document)
    return document
  }
  update(id: string, text: string, source: 'ai' | 'user' | 'system', expectedRevision?: number, generation?: unknown, context?: unknown): ExecutionDocument {
    if (!isDocumentRevision(expectedRevision)) throw new Error('缺少有效文档修订，请刷新。')
    const previous = this.read(id, generation)
    const normalized = context === undefined ? undefined : hostModules.get(previous.sourceId).execution!.normalizeContext(context, this.port.binding(id))
    const next = updateExecutionDocument(previous, text, source, expectedRevision, normalized)
    return next === previous ? previous : this.commit(id, next)
  }
  context(id: string, context: unknown, revision?: number, generation?: unknown): ExecutionDocument {
    if (!isDocumentRevision(revision)) throw new Error('缺少有效文档修订，请刷新。')
    const previous = this.read(id, generation)
    const normalized = hostModules.get(previous.sourceId).execution!.normalizeContext(context, this.port.binding(id))
    const next = withExecutionDocumentContext(previous, normalized, revision)
    return next === previous ? previous : this.commit(id, next)
  }
  control(id: string, controller: 'ai' | 'user', reason: string, generation?: unknown, revision?: number): ExecutionDocument {
    if (!isDocumentRevision(revision)) throw new Error('缺少有效文档修订，请刷新。')
    const previous = this.read(id, generation)
    assertDocumentRevision(previous, revision, 'AI Query 已变化，请刷新后再试。')
    const next = controlExecutionDocument(previous, controller, reason)
    return next === previous ? previous : this.commit(id, next)
  }
}
