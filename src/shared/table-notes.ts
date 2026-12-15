/** 表级业务释义；schema 缺省表示按表名匹配。 */
export interface TableNote {
  schema?: string
  table: string
  summary: string
}

/** 单连接表释义数量上限，防止持久化配置被误操作撑大。 */
export const MAX_TABLE_NOTES = 100

/** 单条释义最大字符数，避免释义过长撑大 catalog 回执。 */
export const TABLE_NOTE_MAX_CHARS = 200

/** 单次 catalog 回执注入的释义条数上限。 */
const MAX_COLLECTED_NOTES = 50

/** 表名与 Schema 名长度上限，与连接输入校验保持一致。 */
const TABLE_NAME_MAX_CHARS = 128

export type TableNotesResult = { ok: true; notes: TableNote[] } | { ok: false; error: string }

function noteError(index: number, message: string): TableNotesResult {
  return { ok: false, error: `第 ${index + 1} 条表释义${message}` }
}

/**
 * 校验并归一化表级业务释义。
 * 非法输入返回字段级错误而不是抛异常，便于保存路径统一转成用户可读错误。
 */
export function sanitizeTableNotes(value: unknown): TableNotesResult {
  if (value === undefined || value === null) return { ok: true, notes: [] }
  if (!Array.isArray(value)) return { ok: false, error: '表释义必须是数组。' }
  if (value.length > MAX_TABLE_NOTES) return { ok: false, error: `表释义最多 ${MAX_TABLE_NOTES} 条。` }
  const notes: TableNote[] = []
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index]
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return noteError(index, '格式无效。')
    const raw = entry as Record<string, unknown>
    const table = typeof raw.table === 'string' ? raw.table.trim() : ''
    if (!table) return noteError(index, '的表名不能为空。')
    if (table.length > TABLE_NAME_MAX_CHARS) {
      return noteError(index, `的表名不能超过 ${TABLE_NAME_MAX_CHARS} 个字符。`)
    }
    const summary = typeof raw.summary === 'string' ? raw.summary.trim() : ''
    if (!summary) return noteError(index, '的释义不能为空。')
    if (summary.length > TABLE_NOTE_MAX_CHARS) {
      return noteError(index, `的释义不能超过 ${TABLE_NOTE_MAX_CHARS} 个字符。`)
    }
    let schema: string | undefined
    if (raw.schema !== undefined) {
      // 显式给出 schema 时必须是非空字符串，且与表名共用长度上限。
      if (typeof raw.schema !== 'string' || !raw.schema.trim()) return noteError(index, '的 Schema 不能为空。')
      schema = raw.schema.trim()
      if (schema.length > TABLE_NAME_MAX_CHARS) {
        return noteError(index, `的 Schema 不能超过 ${TABLE_NAME_MAX_CHARS} 个字符。`)
      }
    }
    notes.push({ ...(schema ? { schema } : {}), table, summary })
  }
  return { ok: true, notes }
}

/** 保存路径专用：未提供返回 undefined（区别于显式空数组），非法释义直接抛字段级错误。 */
export function requireTableNotes(value: unknown): TableNote[] | undefined {
  if (value === undefined) return undefined
  const result = sanitizeTableNotes(value)
  if (!result.ok) throw new Error(result.error)
  return result.notes
}

/** 表名比较统一走 trim + 小写，避免大小写和首尾空格导致释义漏配。 */
function sameName(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase()
}

/**
 * 查找单张表的释义：schema + table 精确匹配优先于仅表名匹配，均大小写不敏感。
 * 返回 trim 后的释义，未命中返回 undefined。
 */
export function findTableNote(
  notes: readonly TableNote[] | undefined,
  schema: string | undefined,
  table: string,
): string | undefined {
  if (!notes || notes.length === 0) return undefined
  const wantedTable = table.trim()
  if (!wantedTable) return undefined
  const wantedSchema = schema?.trim()
  let bare: string | undefined
  for (const note of notes) {
    if (!sameName(note.table, wantedTable)) continue
    const summary = note.summary.trim()
    if (!summary) continue
    if (note.schema === undefined) {
      bare ??= summary
      continue
    }
    if (wantedSchema && sameName(note.schema, wantedSchema)) return summary
  }
  return bare
}

/**
 * 收集语句涉及表的释义，键使用调用方传入的表名，未命中不输出。
 * 最多返回 50 条，供 catalog 回执按需注入。
 */
export function collectTableNotes(
  notes: readonly TableNote[] | undefined,
  schema: string | undefined,
  tables: readonly string[],
): Record<string, string> {
  const collected: Record<string, string> = {}
  if (!notes || notes.length === 0) return collected
  const limit = Math.min(tables.length, MAX_COLLECTED_NOTES)
  for (let index = 0; index < limit; index += 1) {
    const table = tables[index]
    const summary = findTableNote(notes, schema, table)
    if (summary === undefined) continue
    // 用 defineProperty 写入，避免表名为 "__proto__" 时改写结果对象原型。
    Object.defineProperty(collected, table, {
      value: summary,
      enumerable: true,
      configurable: true,
      writable: true,
    })
  }
  return collected
}
