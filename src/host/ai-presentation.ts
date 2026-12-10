/**
 * AI 工具的呈现投影。
 *
 * 24 个工具的 execute 都返回 JSON 字符串（模型可见内容），这里从同一份回执里
 * 提取卡片需要的少量字段，随 `tool/result` 落进会话日志。列表与整段 JSON 不进 meta：
 * 它们已经在模型可见的 render 里，重复写一遍只是双倍体积。
 *
 * 三个函数都必须纯、不抛异常——宿主会在流式阶段与会话回放时反复调用。
 */
import type { GenericResultView, ToolResult } from '@deepseek-ai/dsh-tools'
import { durationText } from '../shared/duration-text.ts'

/** 列名上限：meta 只是给卡片定位用的，宽表不该把日志撑大。 */
const COLUMN_LIMIT = 64

type Receipt = Record<string, unknown>

function recordOf(value: unknown): Receipt | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Receipt : undefined
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 回执是 JSON 字符串；解析失败按「没有回执」处理。 */
function receiptOf(value: unknown): Receipt | undefined {
  if (typeof value !== 'string') return recordOf(value)
  try {
    return recordOf(JSON.parse(value))
  } catch { return undefined }
}

export interface AiResultMeta {
  ok?: boolean
  status?: string
  columns?: string[]
  rowCount?: number
  elapsedMs?: number
  truncated?: true
  affectedRows?: number
  /** 非 SIT 连接的结果集被脱敏替换：有行数但没有行内容。 */
  redacted?: true
  executionId?: string
  code?: string
  error?: true
}

/** 列名只保留字符串项并封顶；宽表也要能在卡片头部显示「N 列」。 */
function columnsOf(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  const names = value.filter((item): item is string => typeof item === 'string')
  return names.length === 0 ? undefined : names.slice(0, COLUMN_LIMIT)
}

/**
 * 持久化 meta。拿不到回执时返回空对象——`presentationMeta` 契约不允许 undefined。
 */
export function aiResultMeta(_args: unknown, value: unknown): AiResultMeta {
  const receipt = receiptOf(value)
  if (!receipt) return {}
  const columns = columnsOf(receipt.columns)
  const rowCount = numberOf(receipt.rowCount)
  const elapsedMs = numberOf(receipt.elapsedMs)
  const affectedRows = numberOf(receipt.affectedRows)
  const status = stringOf(receipt.status)
  const executionId = stringOf(receipt.executionId)
  const code = stringOf(receipt.code)
  // 有 rowCount / columns 却没有 rows：非 SIT 的脱敏结果。落盘交付同样没有内联行，但不是脱敏。
  const redacted = Array.isArray(receipt.columns) && !Array.isArray(receipt.rows) && recordOf(receipt.file) === undefined && (rowCount ?? 0) > 0
  return {
    ...(typeof receipt.ok === 'boolean' ? { ok: receipt.ok } : {}),
    ...(status ? { status } : {}),
    ...(columns ? { columns } : {}),
    ...(rowCount !== undefined ? { rowCount } : {}),
    ...(elapsedMs !== undefined ? { elapsedMs } : {}),
    ...(receipt.truncated === true ? { truncated: true as const } : {}),
    ...(affectedRows !== undefined ? { affectedRows } : {}),
    ...(redacted ? { redacted: true as const } : {}),
    ...(executionId ? { executionId } : {}),
    ...(code ? { code } : {}),
    ...(stringOf(receipt.error) ? { error: true as const } : {}),
  }
}

/**
 * 完成态卡片：给一句话结论。表格本体由客户端的 keyed toolview 负责，
 * 这里只保证「不支持 toolview 的 presenter」也能读到人话摘要。
 */
export function aiResultView(_args: unknown, result: ToolResult): GenericResultView | undefined {
  const meta = recordOf(result.meta)
  if (!meta) return undefined
  const parts: string[] = []
  if (meta.error === true || meta.ok === false) parts.push('失败')
  const rowCount = numberOf(meta.rowCount)
  const affectedRows = numberOf(meta.affectedRows)
  const elapsedMs = numberOf(meta.elapsedMs)
  if (rowCount !== undefined) parts.push(`${rowCount} 行`)
  if (affectedRows !== undefined) parts.push(`影响 ${affectedRows} 行`)
  if (meta.redacted === true) parts.push('已脱敏')
  if (meta.truncated === true) parts.push('已截断')
  if (elapsedMs !== undefined) parts.push(durationText(elapsedMs))
  const code = stringOf(meta.code)
  if (parts.length === 0 && code) parts.push(code)
  if (parts.length === 0) return undefined
  return { card: 'generic', title: parts.join(' · '), content: result.content }
}
