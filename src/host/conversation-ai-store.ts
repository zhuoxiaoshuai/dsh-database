import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isDataSourceId } from '../shared/data-sources/registry.ts'
import { sanitizeExecutionDocument, type ExecutionDocument } from '../shared/execution-document.ts'
import { atomicWriteFileSync } from './json-file.ts'

/**
 * L2 会话 AI 数据的落盘存储：`<dsh home>/database/conversations/<sha256(convId)[0..32]>.json`。
 *
 * 只放 AI 文档与 AI 默认连接指针；页签布局在 `panes/*`，执行记录在 `executions/*`。
 * 文件名用会话 id 的哈希（会话 id 可能含路径字符），原文写在文件里。
 * 落盘是唯一真相：不建内存缓存，读不到就当没有数据。
 */
export const CONVERSATION_FILE_VERSION = 1
export const CONVERSATION_ID_MAX = 160
const PANE_ID_MAX = 200
/** 会话文件里只允许这几项：任何布局字段都不属于这里。 */
export const CONVERSATION_FILE_KEYS = ['version', 'conversationId', 'aiDocument', 'activeConnectionId', 'paneSeen', 'updatedAt'] as const
const CONVERSATION_FILE_MAX_BYTES = 16 * 1024 * 1024

/**
 * 页签在会话文档上的水位：`seenRevision` 是它读到过的版本，`lastWriteRevision` 是它（或代它写文档的 AI）
 * 最后一次写入的版本，0 表示还没写过。写前要求 `seenRevision` 等于当前版本，不等即冲突。
 */
export type PaneSeen = { seenRevision: number; lastWriteRevision: number }

export type ConversationAiRecord = {
  aiDocument?: ExecutionDocument
  /** AI 在该会话里最后一次使用的连接；页签切连接不改写它。 */
  activeConnectionId?: string
  /** 接触过这份文档的页签水位，按 paneId 归属；页签记录本身不存会话键。 */
  paneSeen?: Record<string, PaneSeen>
}

/** 页签水位落后于当前版本：写入必须重新读取，不能拿旧视线覆盖。 */
export class PaneSeenConflictError extends Error {
  readonly code = 'DOCUMENT_SEEN_CONFLICT'
  constructor(revision: number) { super(`AI 已修改当前文档，现为第 ${revision} 版，请刷新后再写。`) }
}

/** 会话 id 收窄：≤160 且不含控制字符（会进 JSON 与日志，不能带换行）。 */
export function normalizeConversationId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > CONVERSATION_ID_MAX) return undefined
  if (/[\0-\x1f\x7f]/.test(trimmed)) return undefined
  return trimmed
}

/** 磁盘文件名：只取 sha256 前 32 位，会话 id 原文不上路径。 */
export function conversationFileName(conversationId: string): string {
  return `${createHash('sha256').update(conversationId, 'utf8').digest('hex').slice(0, 32)}.json`
}

/**
 * 非法 aiDocument 只丢这一个字段，不让整份文件变坏（默认连接指针仍可用）。
 * 形状校验沿用 `sanitizeConnectionWorkbench` 的同一条判据，清洗交给 shared。
 */
function sanitizeDocument(value: unknown): ExecutionDocument | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  if (!isDataSourceId(raw.sourceId)) return undefined
  if (typeof raw.text !== 'string' || !Number.isInteger(raw.revision) || Number(raw.revision) < 1) return undefined
  if (!raw.context || typeof raw.context !== 'object' || Array.isArray(raw.context)) return undefined
  if (!Object.values(raw.context).every(item => typeof item === 'string')) return undefined
  return sanitizeExecutionDocument(raw, raw.sourceId)
}

/** 读侧白名单：文件里出现的其它键一律不认，也不接受别的会话 id（哈希撞车/手改按无数据处理）。 */
function sanitizeRecord(value: unknown, conversationId: string): ConversationAiRecord | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('会话 AI 文件格式不正确。')
  const raw = value as Record<string, unknown>
  if (raw.version !== CONVERSATION_FILE_VERSION) throw new Error('会话 AI 文件版本不受支持。')
  if (raw.conversationId !== conversationId) throw new Error('会话 AI 文件的会话标识不一致。')
  const aiDocument = sanitizeDocument(raw.aiDocument)
  const active = typeof raw.activeConnectionId === 'string' ? raw.activeConnectionId.trim().slice(0, CONVERSATION_ID_MAX) : ''
  const activeConnectionId = active || undefined
  const paneSeen = sanitizePaneSeen(raw.paneSeen)
  const record: ConversationAiRecord = {
    ...(aiDocument ? { aiDocument } : {}),
    ...(activeConnectionId ? { activeConnectionId } : {}),
    ...(paneSeen ? { paneSeen } : {}),
  }
  return Object.keys(record).length ? record : undefined
}

/** 页签水位：只认整数版本（0 = 从未写），paneId 与其它 id 同一条收窄规则。 */
function sanitizePaneSeen(value: unknown): Record<string, PaneSeen> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const seen: Record<string, PaneSeen> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const paneId = normalizeConversationId(key)
    if (!paneId || paneId.length > PANE_ID_MAX) continue
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const raw = entry as Record<string, unknown>
    const seenRevision = Number(raw.seenRevision)
    const lastWriteRevision = Number(raw.lastWriteRevision)
    if (!Number.isInteger(seenRevision) || seenRevision < 0) continue
    if (!Number.isInteger(lastWriteRevision) || lastWriteRevision < 0) continue
    seen[paneId] = { seenRevision, lastWriteRevision }
  }
  return Object.keys(seen).length ? seen : undefined
}

function sameDocument(left: ExecutionDocument, right: ExecutionDocument): boolean {
  return left.sourceId === right.sourceId && left.text === right.text && left.revision === right.revision
    && left.controller === right.controller && left.controllerReason === right.controllerReason
    && JSON.stringify(Object.entries(left.context).sort()) === JSON.stringify(Object.entries(right.context).sort())
}

export class ConversationAiStore {
  private readonly root: string
  storageDegraded = false
  constructor(root: string) {
    this.root = join(root, 'conversations')
  }

  private path(conversationId: string): string {
    return join(this.root, conversationFileName(conversationId))
  }

  /** 会话 AI 数据；文件不存在、损坏或没有内容时返回 undefined（页面照常打开）。 */
  read(conversationId: string): ConversationAiRecord | undefined {
    const id = normalizeConversationId(conversationId)
    if (!id) return undefined
    const path = this.path(id)
    if (!existsSync(path)) return undefined
    try {
      if (statSync(path).size > CONVERSATION_FILE_MAX_BYTES) throw new Error('会话 AI 文件过大。')
      return sanitizeRecord(JSON.parse(readFileSync(path, 'utf8')), id)
    } catch {
      // 损坏文件改名留证后按「没有数据」处理，不阻止 AI 面板打开。
      this.storageDegraded = true
      this.#quarantine(path)
      return undefined
    }
  }

  /** 写 AI 文档：同一份文档重复写不落盘（revision 与 updatedAt 都不动）。 */
  writeDocument(conversationId: string, document: ExecutionDocument): void {
    const id = normalizeConversationId(conversationId)
    if (!id) throw new Error('会话标识无效，AI 文档未保存。')
    const current = this.read(id)
    if (current?.aiDocument && sameDocument(current.aiDocument, document)) return
    this.#write(id, { ...current, aiDocument: document })
  }

  /** AI 默认连接指针：传 null 表示清空；页签自己的激活连接不写这里。 */
  setActiveConnection(conversationId: string, connectionId: string | null): void {
    const id = normalizeConversationId(conversationId)
    if (!id) throw new Error('会话标识无效，AI 默认连接未保存。')
    const current = this.read(id)
    const next = connectionId === null ? undefined : connectionId.trim().slice(0, CONVERSATION_ID_MAX) || undefined
    if ((current?.activeConnectionId ?? undefined) === next) return
    this.#write(id, { ...current, activeConnectionId: next })
  }

  /**
   * 读水位：页签读到哪一版。只改 `seenRevision`，不动 `lastWriteRevision`；
   * 没有条目时建一条（`lastWriteRevision: 0` 表示还没写过）。
   */
  markSeen(conversationId: string, paneId: string, revision: number): void {
    const id = normalizeConversationId(conversationId)
    const pane = normalizeConversationId(paneId)
    if (!id || !pane || !Number.isInteger(revision) || revision < 0) return
    const current = this.read(id)
    const entry = current?.paneSeen?.[pane]
    if (entry?.seenRevision === revision) return
    this.#write(id, { ...current, paneSeen: { ...current?.paneSeen, [pane]: { seenRevision: revision, lastWriteRevision: entry?.lastWriteRevision ?? 0 } } })
  }

  /** 写水位：页签刚写完，看到与写入都推进到新版本。 */
  markWritten(conversationId: string, paneId: string, revision: number): void {
    const id = normalizeConversationId(conversationId)
    const pane = normalizeConversationId(paneId)
    if (!id || !pane || !Number.isInteger(revision) || revision < 0) return
    const current = this.read(id)
    this.#write(id, { ...current, paneSeen: { ...current?.paneSeen, [pane]: { seenRevision: revision, lastWriteRevision: revision } } })
  }

  /**
   * AI 直接写会话文档：登记到该会话所有接触过文档的页签，`seenRevision` 保持不动
   * （页签的视线还停在旧版本，下次写就会被判冲突）。没有登记过页签时不造条目。
   */
  markAiWritten(conversationId: string, revision: number): void {
    const id = normalizeConversationId(conversationId)
    if (!id || !Number.isInteger(revision) || revision < 0) return
    const current = this.read(id)
    const seen = current?.paneSeen
    if (!seen) return
    const next: Record<string, PaneSeen> = {}
    for (const [pane, entry] of Object.entries(seen)) next[pane] = { seenRevision: entry.seenRevision, lastWriteRevision: revision }
    this.#write(id, { ...current, paneSeen: next })
  }

  /** 写前校验：页签必须已经读到当前版本；没读过或落后都算冲突，不静默覆盖。 */
  assertSeen(conversationId: string, paneId: string, revision: number): void {
    const entry = this.read(conversationId)?.paneSeen?.[paneId]
    if (!entry || entry.seenRevision !== revision) throw new PaneSeenConflictError(revision)
  }

  /** 本会话最后一次写入的版本（取所有登记页签的最大值）；没有登记返回 0。 */
  lastWriteRevision(conversationId: string): number {
    const seen = this.read(conversationId)?.paneSeen
    if (!seen) return 0
    return Object.values(seen).reduce((top, entry) => Math.max(top, entry.lastWriteRevision), 0)
  }


  /** 会话删除：删整个会话文件。返回是否真的删掉了文件；删除失败置降级并抛出，由调用方登记诊断。 */
  remove(conversationId: string): boolean {
    const id = normalizeConversationId(conversationId)
    if (!id) return false
    const path = this.path(id)
    if (!existsSync(path)) return false
    try {
      rmSync(path, { force: true })
      this.storageDegraded = false
      return true
    } catch {
      this.storageDegraded = true
      throw new Error('会话 AI 文件未能删除，请检查存储后重试。')
    }
  }

  #write(conversationId: string, record: ConversationAiRecord): void {
    // 字段白名单按构造保证：只写 version/conversationId/aiDocument/activeConnectionId/paneSeen/updatedAt。
    const payload = {
      version: CONVERSATION_FILE_VERSION,
      conversationId,
      ...(record.aiDocument ? { aiDocument: record.aiDocument } : {}),
      ...(record.activeConnectionId ? { activeConnectionId: record.activeConnectionId } : {}),
      ...(record.paneSeen && Object.keys(record.paneSeen).length ? { paneSeen: record.paneSeen } : {}),
      updatedAt: new Date().toISOString(),
    }
    try {
      atomicWriteFileSync(this.path(conversationId), JSON.stringify(payload))
      this.storageDegraded = false
    } catch (error) {
      // 写失败只降级：调用方内存里的文档还在，不能假装已经落盘。
      this.storageDegraded = true
      throw error
    }
  }

  #quarantine(path: string): void {
    try { renameSync(path, `${path}.corrupt.${Date.now()}`) } catch { /* 留证失败不阻止降级 */ }
  }
}
