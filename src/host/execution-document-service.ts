import type { Connection } from '../shared/workbench.ts'
import { defaultExecutionSchema, legacySharedQueryDocument } from '../shared/workbench.ts'
import { assertDocumentRevision, emptyExecutionDocument, isDocumentRevision, updateExecutionDocument, controlExecutionDocument, withExecutionDocumentContext, type ExecutionDocument } from '../shared/execution-document.ts'
import type { DataSourceId } from '../shared/data-sources/types.ts'
import { sanitizeConversationWorkbench, type ConversationLayout } from './conversation-workbench-store.ts'
import type { ConversationAiRecord } from './conversation-ai-store.ts'
import { hostModules, getSourceRuntime } from './data-sources/modules.ts'

export interface ExecutionDocumentPort {
  binding(id: string, generation?: unknown): Connection
  layout(): ConversationLayout
  save(layout: ConversationLayout): void
  changed(id: string, document: ExecutionDocument): void
  /** L2 会话文件：传了 conversationId 时文档只读写这里；不传时仍旧用工作区布局。 */
  conversations?: {
    read(conversationId: string): ConversationAiRecord | undefined
    writeDocument(conversationId: string, document: ExecutionDocument): void
  }
}

/**
 * Owns document revisions and control; manual tab drafts remain a separate concern.
 *
 * 每个方法都带可选的尾参 `conversationId`：传了就是 L2 会话文档（AI 工具唯一读写对象），
 * 没传（窗口模式、连接预览、老客户端）继续读写工作区布局——两条路径互不回写。
 */
export class ExecutionDocumentService {
  private readonly port: ExecutionDocumentPort
  constructor(port: ExecutionDocumentPort) { this.port = port }
  read(id: string, generation?: unknown, conversationId?: string): ExecutionDocument {
    const binding = this.port.binding(id, generation)
    const authoritative = this.#authoritative(id, binding.dialect, conversationId)
    if (authoritative) return authoritative
    const kind = getSourceRuntime(binding.dialect).documentKind
    if (!kind) throw new Error('此数据源不支持此能力。')
    // 会话文档没有旧 SharedQuery 迁移入口：那是工作区布局的历史字段，不应串到别的会话。
    const old = conversationId ? undefined : legacySharedQueryDocument(this.port.layout().workbenches[id], binding.dialect, defaultExecutionSchema(binding))
    return old && kind === 'sql'
      ? old
      : emptyExecutionDocument(binding.dialect, kind === 'sql' ? { schema: defaultExecutionSchema(binding) } : binding.dialect === 'redis' ? { database: binding.database } : {})
  }
  /**
   * 权威文档来源。传了会话 id 只认该会话文件：方言不符或没有文档都按「无权威文档」处理，
   * 绝不拿别的会话或工作区副本冒充。没传会话 id 保持原行为，读工作区布局。
   */
  #authoritative(id: string, dialect: DataSourceId, conversationId?: string): ExecutionDocument | undefined {
    if (!conversationId) {
      const workspace = this.port.layout().workbenches[id]?.aiDocument
      return workspace?.sourceId === dialect ? workspace : undefined
    }
    const scope = this.port.conversations?.read(conversationId)
    // 会话文件只存一份文档：已有别的方言文档时既不复用也不迁移，按「无权威文档」处理。
    if (scope?.aiDocument) return scope.aiDocument.sourceId === dialect ? scope.aiDocument : undefined
    return this.#adoptWorkspaceDocument(id, dialect, conversationId)
  }
  /**
   * 一次性迁移：旧版本把 aiDocument 写在工作区布局里，而会话文件按会话 id 命名，旧数据没有
   * conversationId 可反推。只能由「第一次带会话 id 的读写」认领这条连接的旧文档：写进会话文件后
   * 立刻清掉工作区副本，避免两份真相；清副本失败只当作没迁完，下次读写会重试同一次迁移。
   */
  #adoptWorkspaceDocument(id: string, dialect: DataSourceId, conversationId: string): ExecutionDocument | undefined {
    const store = this.port.conversations
    if (!store) return undefined
    const layout = this.port.layout()
    const workbench = layout.workbenches[id]
    const document = workbench?.aiDocument
    if (!document || document.sourceId !== dialect) return undefined
    try { store.writeDocument(conversationId, document) }
    catch { return document }
    const { aiDocument: _moved, ...rest } = workbench
    try { this.port.save({ ...layout, workbenches: { ...layout.workbenches, [id]: rest } }) }
    catch { /* 工作区副本清不掉时保留原数据：文档已经写进会话文件，下次读仍从会话文件拿 */ }
    return document
  }
  private commit(id: string, document: ExecutionDocument, conversationId?: string): ExecutionDocument {
    const store = conversationId ? this.port.conversations : undefined
    if (conversationId && store) {
      // 会话路径只写 conversations/<hash>.json：工作区布局不再新增 aiDocument。
      store.writeDocument(conversationId, document)
      this.port.changed(id, document)
      return document
    }
    const layout = this.port.layout()
    layout.workbenches[id] = sanitizeConversationWorkbench({ ...layout.workbenches[id], aiDocument: document })
    this.port.save(layout)
    this.port.changed(id, document)
    return document
  }
  update(id: string, text: string, source: 'ai' | 'user' | 'system', expectedRevision?: number, generation?: unknown, context?: unknown, conversationId?: string): ExecutionDocument {
    if (!isDocumentRevision(expectedRevision)) throw new Error('缺少有效文档修订，请刷新。')
    const previous = this.read(id, generation, conversationId)
    const normalized = context === undefined ? undefined : hostModules.get(previous.sourceId).execution!.normalizeContext(context, this.port.binding(id))
    const next = updateExecutionDocument(previous, text, source, expectedRevision, normalized)
    return next === previous ? previous : this.commit(id, next, conversationId)
  }
  context(id: string, context: unknown, revision?: number, generation?: unknown, conversationId?: string): ExecutionDocument {
    if (!isDocumentRevision(revision)) throw new Error('缺少有效文档修订，请刷新。')
    const previous = this.read(id, generation, conversationId)
    const normalized = hostModules.get(previous.sourceId).execution!.normalizeContext(context, this.port.binding(id))
    const next = withExecutionDocumentContext(previous, normalized, revision)
    return next === previous ? previous : this.commit(id, next, conversationId)
  }
  control(id: string, controller: 'ai' | 'user', reason: string, generation?: unknown, revision?: number, conversationId?: string): ExecutionDocument {
    if (!isDocumentRevision(revision)) throw new Error('缺少有效文档修订，请刷新。')
    const previous = this.read(id, generation, conversationId)
    assertDocumentRevision(previous, revision, 'AI Query 已变化，请刷新后再试。')
    const next = controlExecutionDocument(previous, controller, reason)
    return next === previous ? previous : this.commit(id, next, conversationId)
  }
}
