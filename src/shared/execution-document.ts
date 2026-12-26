import type { DataSourceId } from './data-sources/types.ts'

export type ExecutionDocument = {
  sourceId: DataSourceId
  text: string
  context: Record<string, string>
  revision: number
  controller: 'ai' | 'user'
  controllerReason?: string
}

/**
 * 文档长度上限。人工编辑不设上限（用户自己写多长就存多长），
 * AI 写入仍有上限：Kafka 512 KiB，其余源 64 KiB。
 */
function textLimit(sourceId: DataSourceId, unlimited = false): number {
  if (unlimited) return Infinity
  return sourceId === 'kafka' ? 512 * 1024 : 65536
}

/** Shallow equality for document context maps; key order is irrelevant. */
export function sameStringMap(a: Record<string, string>, b: Record<string, string>): boolean {
  return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => a[key] === b[key])
}

/** 文档修订号：安全整数且 >= 1。 */
export function isDocumentRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

/** 仅当携带修订号且与当前文档不一致时拒绝。 */
export function assertDocumentRevision(current: Pick<ExecutionDocument, 'revision'>, expected: number | undefined, message: string): void {
  if (expected !== undefined && expected !== current.revision) throw new Error(message)
}

export function emptyExecutionDocument(sourceId: DataSourceId, context: Record<string, string> = {}): ExecutionDocument {
  return { sourceId, text: '', context, revision: 1, controller: 'ai' }
}

export function sanitizeExecutionDocument(value: unknown, sourceId: DataSourceId): ExecutionDocument {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const context = input.context && typeof input.context === 'object' ? Object.fromEntries(Object.entries(input.context).filter(([key, item]) => key.length <= 80 && typeof item === 'string').slice(0, 12).map(([key, item]) => [key, String(item).slice(0, 256)])) : {}
  return {
    sourceId, text: typeof input.text === 'string' ? input.text : '', context,
    revision: Number.isInteger(input.revision) && Number(input.revision) > 0 ? Math.min(Number(input.revision), 1_000_000_000) : 1,
    controller: input.controller === 'user' ? 'user' : 'ai',
    ...(typeof input.controllerReason === 'string' ? { controllerReason: input.controllerReason.slice(0, 40) } : {}),
  }
}

/** 目标也是可执行文档的一部分；切换目标保留控制权。 */
export function withExecutionDocumentContext(previous: ExecutionDocument, patch: Record<string, string>, expectedRevision?: number): ExecutionDocument {
  assertDocumentRevision(previous, expectedRevision, 'AI Query 已变化，请重新读取后再试。')
  const context = { ...previous.context }
  let changed = false
  for (const [key, value] of Object.entries(patch)) {
    if (!key || key.length > 80) continue
    const clipped = value.slice(0, 256)
    if (context[key] === clipped) continue
    context[key] = clipped
    changed = true
  }
  return changed ? { ...previous, context, revision: previous.revision + 1 } : previous
}

export function updateExecutionDocument(previous: ExecutionDocument, text: string, source: 'ai' | 'user' | 'system', expectedRevision?: number, context?: Record<string, string>): ExecutionDocument {
  assertDocumentRevision(previous, expectedRevision, 'AI Query 已变化，请重新读取后再试。')
  if (source === 'ai' && previous.controller !== 'ai') throw new Error('用户已接管 AI Query，无法覆盖编辑器。')
  if (source === 'ai' && text.length > textLimit(previous.sourceId)) throw new Error('AI 正文超过长度上限。')
  const clipped = text
  const target = context === undefined ? previous : withExecutionDocumentContext(previous, context)
  const takesControl = source === 'user' && previous.controller !== 'user'
  if (clipped === previous.text && !takesControl) return target
  return { ...target, text: clipped, revision: previous.revision + 1,
    controller: source === 'user' ? 'user' : previous.controller,
    controllerReason: source === 'user' ? 'user-edit' : source === 'ai' ? 'ai-publish' : previous.controllerReason }
}

export function controlExecutionDocument(previous: ExecutionDocument, controller: 'ai' | 'user', reason = 'user-takeover'): ExecutionDocument {
  if (previous.controller === controller) return previous
  return { ...previous, controller, controllerReason: controller === 'ai' ? 'return-ai' : reason, revision: previous.revision + 1 }
}
