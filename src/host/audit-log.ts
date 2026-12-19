/**
 * AI 写操作审计日志：把待确认/批准/拒绝/未知/异常事件追加到本地 JSONL 文件。
 *
 * 边界约定：
 * - 只输出白名单字段，不落 SQL 原文与参数；脱敏由调用方负责。
 * - 所有 append 共用一条内部 promise 链，保证并发调用按调用顺序整行落盘。
 * - 任何文件系统失败都不抛异常：append 返回 false，且只告警一次。
 */
import { appendFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

export type AuditKind = 'approval-pending' | 'write-allowed' | 'write-denied' | 'write-unknown' | 'write-error'

export type AuditSource = 'sql' | 'redis' | 'kafka' | 'nacos'

export type AuditOutcome = 'pending' | 'allowed' | 'denied' | 'unknown' | 'failed'

export interface AuditEvent {
  /** 审计发起方；本轮只有 AI 通道，缺省落盘固定为 'ai'。 */
  actor?: 'ai'
  kind: AuditKind
  source: AuditSource
  action: string
  outcome: AuditOutcome
  connectionId?: string
  connectionName?: string
  environment?: string
  schema?: string
  target?: string
  statementKind?: string
  tables?: readonly string[]
  sqlSha256?: string
  executionId?: string
  sessionId?: string
  errorCode?: string
  reason?: string
}

export interface AuditSink {
  /** 追加一条事件；内部串行、内部吞错，返回是否写入成功。 */
  append(event: AuditEvent): Promise<boolean>
}

export interface AuditLogOptions {
  /** 审计目录；模块在其下写 audit.jsonl。 */
  directory: string
  /** 单个文件轮转阈值，默认 5MB。 */
  maxBytes?: number
  /** 历史文件保留份数，默认 3。 */
  keepFiles?: number
  /** 时间源，默认 new Date()，测试可注入。 */
  now?: () => Date
  /** 首次失败时回调一次，用于上层告警；后续失败不再回调。 */
  onError?: (message: string) => void
}

/** 当前写入文件的固定名字。 */
const CURRENT_FILE = 'audit.jsonl'
/** 默认轮转阈值：5MB。 */
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024
/** 默认历史文件保留份数。 */
const DEFAULT_KEEP_FILES = 3
/** 可选字段白名单：只有这里列出的键才可能出现在落盘 JSON 中。 */
const OPTIONAL_KEYS = [
  'connectionId',
  'connectionName',
  'environment',
  'schema',
  'target',
  'statementKind',
  'tables',
  'sqlSha256',
  'executionId',
  'sessionId',
  'errorCode',
  'reason',
] as const

/** 文件名：index 0 为当前文件，其余为历史文件。 */
function fileName(index: number): string {
  return index === 0 ? CURRENT_FILE : `audit.${index}.jsonl`
}

/** 仅把「文件不存在」视为可忽略，其他错误继续上抛以触发降级。 */
function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 轮转阈值与保留份数必须是正整数；非法值回退到默认值。 */
function normalizePositive(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback
  return Math.floor(value)
}

/** 只按白名单拼装单行 JSON，未提供的可选字段不会出现（更不会出现 null）。 */
function buildLine(event: AuditEvent, at: Date): string {
  const record: Record<string, unknown> = {
    at: at.toISOString(),
    // actor 是必落字段：缺失时固定补 'ai'，且不进入下方可选字段白名单循环。
    actor: event.actor ?? 'ai',
    kind: event.kind,
    source: event.source,
    action: event.action,
    outcome: event.outcome,
  }
  for (const key of OPTIONAL_KEYS) {
    const value = event[key]
    if (value !== undefined) record[key] = value
  }
  return `${JSON.stringify(record)}\n`
}

/**
 * 追加审计事件：sink 缺省或追加失败都静默，绝不影响调用方业务。
 * 保留同步异常兜底——sink 实现可能同步抛错，此时同样不能污染业务结果。
 */
export function appendAudit(sink: AuditSink | undefined, event: AuditEvent): void {
  if (!sink) return
  try {
    void sink.append(event).catch(() => undefined)
  } catch {
    // 审计实现同步抛错时同样忽略，命令结果与原始错误保持不变。
  }
}

export function createAuditLog(options: AuditLogOptions): AuditSink {
  const directory = options.directory
  const maxBytes = normalizePositive(options.maxBytes, DEFAULT_MAX_BYTES)
  const keepFiles = normalizePositive(options.keepFiles, DEFAULT_KEEP_FILES)
  const now = options.now ?? ((): Date => new Date())
  const onError = options.onError
  let reported = false
  let tail: Promise<void> = Promise.resolve()

  function reportFailure(error: unknown): void {
    if (reported) return
    reported = true
    if (onError === undefined) return
    try {
      onError(`审计日志写入失败：${errorText(error)}`)
    } catch {
      // 告警回调自身异常不得扩散，写入结果只由 append 返回值表达。
    }
  }

  /** 源文件存在时才移动；目标已存在时先删除（Windows rename 不覆盖）。 */
  async function moveIfPresent(source: string, target: string): Promise<void> {
    try {
      await stat(source)
    } catch (error) {
      if (isNotFound(error)) return
      throw error
    }
    await rm(target, { force: true })
    await rename(source, target)
  }

  async function rotate(): Promise<void> {
    // 最旧的一份直接丢弃，保证轮转后历史文件不超过 keepFiles 份。
    await rm(join(directory, fileName(keepFiles)), { force: true })
    for (let index = keepFiles - 1; index >= 1; index -= 1) {
      await moveIfPresent(join(directory, fileName(index)), join(directory, fileName(index + 1)))
    }
    await moveIfPresent(join(directory, fileName(0)), join(directory, fileName(1)))
  }

  async function currentBytes(): Promise<number> {
    try {
      const info = await stat(join(directory, CURRENT_FILE))
      return info.size
    } catch (error) {
      if (isNotFound(error)) return 0
      throw error
    }
  }

  async function write(event: AuditEvent): Promise<boolean> {
    try {
      await mkdir(directory, { recursive: true })
      if ((await currentBytes()) >= maxBytes) await rotate()
      await appendFile(join(directory, CURRENT_FILE), buildLine(event, now()), 'utf8')
      return true
    } catch (error) {
      reportFailure(error)
      return false
    }
  }

  function append(event: AuditEvent): Promise<boolean> {
    const task = tail.then(() => write(event))
    // 串行队列自身吞掉结果：失败已在 write 内转成 false 并告警。
    tail = task.then(() => undefined, () => undefined)
    return task
  }

  return { append }
}
