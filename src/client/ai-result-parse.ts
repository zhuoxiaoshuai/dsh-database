/**
 * 从宿主的 tool 节点里重建主面板表格需要的 `Result`。
 *
 * 数据来源有三处，按可靠性排序：
 * 1. `block.meta` —— 宿主侧 `presentationMeta` 的投影（行数、耗时、截断、脱敏标记）；
 * 2. `block.content` —— 模型可见的 JSON 文本，列与行只在这里；
 * 3. `block.args` / `block.call.argsRaw` —— 参数（SQL 摘要、schema 名）。
 *
 * 历史会话、旧版本记录、流式半截参数都会进 replay，所以解析失败一律返回 undefined，
 * 由卡片退化成摘要文本，绝不抛。
 */
import type { Result } from '../shared/workbench.ts'

type Block = Record<string, unknown>
type Receipt = Record<string, unknown>

/** 卡片里最多渲染的行数：再多也不适合塞在一屏对话里。 */
export const CARD_ROW_LIMIT = 200

function recordOf(value: unknown): Block | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Block : undefined
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 参数既可能是对象，也可能是流式阶段的 JSON 片段。 */
export function argumentsOf(block: unknown): Block | undefined {
  const record = recordOf(block)
  if (!record) return undefined
  const nested = recordOf(record.call)
  const raw = typeof nested?.argsRaw === 'string' ? nested.argsRaw
    : typeof record.argsRaw === 'string' ? record.argsRaw
      : typeof record.arguments === 'string' ? record.arguments
        : undefined
  if (raw !== undefined) {
    try { return recordOf(JSON.parse(raw)) } catch { /* 落到对象分支 */ }
  }
  return recordOf(record.args) ?? recordOf(record.arguments)
}

/** 模型可见内容拼成文本；结算节点的字段名各版本不同，按已知形状依次尝试。 */
export function contentTextOf(block: unknown): string {
  const record = recordOf(block)
  if (!record) return ''
  const nested = recordOf(record.result)
  for (const candidate of [record.content, nested?.content, record.parts]) {
    if (!Array.isArray(candidate)) continue
    const text = candidate.map(part => {
      const item = recordOf(part)
      return typeof item?.text === 'string' ? item.text : ''
    }).join('')
    if (text.trim()) return text
  }
  return typeof record.text === 'string' ? record.text : ''
}

/** 回执是 JSON 文本；不是回执时返回 undefined。 */
export function receiptOf(block: unknown): Receipt | undefined {
  const text = contentTextOf(block)
  if (!text.trim().startsWith('{')) return undefined
  try {
    return recordOf(JSON.parse(text))
  } catch { return undefined }
}

/**
 * 单元格归一化：主面板表格的 `Cell` 只接受 string | null。
 * 非 SIT 的脱敏结果是对象 `{masked:true,type,length}`，直接交给表格会在 `value.replace` 处抛错。
 */
export function cellOf(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  const record = recordOf(value)
  if (record) {
    if (record.masked === true) {
      const length = numberOf(record.length)
      const type = stringOf(record.type)
      return `⟨已脱敏${type ? ` ${type}` : ''}${length !== undefined ? ` ${length} 字符` : ''}⟩`
    }
    try { return JSON.stringify(value) } catch { return String(value) }
  }
  return String(value)
}

export interface CardSummary {
  /** 结果集总行数（来自 meta，可能大于实际渲染行数）。 */
  rowCount: number
  elapsedMs: number
  truncated: boolean
  /** 非 SIT：有行数但没有行内容。 */
  redacted: boolean
  /** 实际渲染进表格的行数。 */
  shown: number
  /** 多语句时的语句数。 */
  statements?: number
  /** SQL 的首行摘要。 */
  sql?: string
}

export interface CardData {
  /** 有结果集时才有；没有则只显示摘要。 */
  result?: Result
  summary: CardSummary
}

/** 多语句时只取第一个有行的结果集，避免在卡片里再造一套页签。 */
function firstResultSet(receipt: Receipt): Receipt | undefined {
  if (Array.isArray(receipt.rows) && receipt.rows.length > 0) return receipt
  if (Array.isArray(receipt.steps)) {
    for (const step of receipt.steps) {
      const record = recordOf(step)
      if (record && Array.isArray(record.rows) && record.rows.length > 0) return record
    }
  }
  return Array.isArray(receipt.rows) ? receipt : undefined
}

/** 组装卡片数据；一张卡片都没有内容时返回 undefined。 */
export function cardDataOf(block: unknown): CardData | undefined {
  const receipt = receiptOf(block)
  const meta = recordOf(recordOf(block)?.meta)
  const args = argumentsOf(block)
  if (!receipt && !meta) return undefined

  const source = receipt ? firstResultSet(receipt) : undefined
  const rawColumns = source?.columns ?? meta?.columns
  const columns = Array.isArray(rawColumns) ? rawColumns.filter((item): item is string => typeof item === 'string') : []
  const rawRows = Array.isArray(source?.rows) ? source.rows as unknown[][] : []
  const rows = rawRows.slice(0, CARD_ROW_LIMIT).map(row => (Array.isArray(row) ? row.map(cellOf) : []))
  const rowCount = numberOf(meta?.rowCount) ?? numberOf(receipt?.rowCount) ?? rawRows.length
  const redacted = meta?.redacted === true || (columns.length > 0 && rawRows.length === 0 && rowCount > 0)
  const elapsedMs = numberOf(meta?.elapsedMs) ?? numberOf(receipt?.elapsedMs) ?? 0
  const truncated = meta?.truncated === true || receipt?.truncated === true
  const statements = Array.isArray(receipt?.statements) ? receipt.statements.length : undefined
  const sql = stringOf(args?.sql)?.split(/\r?\n/, 1)[0]?.trim()

  const summary: CardSummary = {
    rowCount,
    elapsedMs,
    truncated,
    redacted,
    shown: rows.length,
    ...(statements !== undefined && statements > 1 ? { statements } : {}),
    ...(sql ? { sql } : {}),
  }
  if (columns.length === 0) return { summary }
  return {
    result: {
      columns,
      rows,
      truncated,
      elapsedMs,
      ...(redacted && rowCount > 0 ? { message: `结果已脱敏（非 SIT），共 ${rowCount} 行` } : {}),
    },
    summary,
  }
}
