import type { RedactionAction, RedactionRule } from '../shared/redaction.ts'
// 类型定义已下沉到共享层，这里仅 re-export，保持既有引用可用。
export type { RedactionAction, RedactionRule } from '../shared/redaction.ts'

export function queryColumnsReliable(sql: string, tableCount: number): boolean {
  if (tableCount !== 1) return false
  if (/\bjoin\b/i.test(sql) || /\bunion\b/i.test(sql)) return false
  if (/\(.*select\b/i.test(sql)) return false
  const select = sql.match(/^\s*select\s+([\s\S]+?)\s+from\s+/i)
  if (!select) return false
  const list = select[1].trim()
  if (list === '*' || /[()]/u.test(list)) return false
  return list.split(',').every(part => {
    const name = part.trim()
    return /^("([^"]|"")+"|`([^`]+)`|[A-Za-z_][A-Za-z0-9_$#]*)$/.test(name) && !name.includes('.')
  })
}

export function maskCell(value: string | null): { masked: true; type: string; length?: number; empty?: boolean } {
  if (value === null) return { masked: true, type: 'null' }
  return { masked: true, type: 'string', length: value.length, empty: value.length === 0 }
}

const SENSITIVE_COLUMN = /(?:^|[^a-z0-9])(?:password|passwd|pwd|token|secret|api[ _-]?key|credential|authorization|cookie|session[ _-]?key|private[ _-]?key)(?:$|[^a-z0-9])/i
const SENSITIVE_VALUE = [
  /\bBearer\s+[A-Za-z0-9._~+\/-]+=*/i,
  /\b(?:password|passwd|pwd|token|secret|api[_-]?key|access[_-]?key|credential|authorization|session[_-]?id)\s*[:=]\s*\S+/i,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
]

function sensitiveColumn(column: string): boolean {
  return SENSITIVE_COLUMN.test(column.replace(/([a-z0-9])([A-Z])/g, '$1 $2'))
}

function sensitiveValue(value: string | null): boolean {
  return value !== null && SENSITIVE_VALUE.some(pattern => pattern.test(value))
}

/** schema/table 标识符大小写不敏感；空值（含纯空白）视为未提供，不参与该级过滤。 */
function nameKey(value: string | undefined): string {
  return value === undefined ? '' : value.trim().toLowerCase()
}

/** 规则匹配的确定性优先级：schema+table+column > table+column > column。 */
function rulePriority(rule: RedactionRule): number {
  if (!nameKey(rule.table)) return 1
  return nameKey(rule.schema) ? 3 : 2
}

/** 同优先级按规则原顺序取第一条：只有更高优先级才替换已选中的规则。 */
function matchRule(rules: RedactionRule[], column: string, input: { schema?: string; tables: string[]; connectionId?: string }): RedactionRule | undefined {
  let matched: RedactionRule | undefined
  let matchedPriority = 0
  for (const rule of rules) {
    if (rule.column.toLowerCase() !== column.toLowerCase()) continue
    // connectionId 是连接标识，保持严格相等；schema/table 是数据库标识符，按大小写不敏感比较。
    if (rule.connectionId && rule.connectionId !== input.connectionId) continue
    const schema = nameKey(rule.schema)
    if (schema && schema !== nameKey(input.schema)) continue
    const table = nameKey(rule.table)
    if (table && !input.tables.some(name => nameKey(name) === table)) continue
    const priority = rulePriority(rule)
    if (priority > matchedPriority) {
      matched = rule
      matchedPriority = priority
    }
  }
  return matched
}

export function redactQueryResult(input: {
  sql: string
  tables: string[]
  schema?: string
  connectionId?: string
  columns: string[]
  binaryColumns?: number[]
  rows: (string | null)[][]
  truncated: boolean
  elapsedMs: number
  executionId: string
  rules?: RedactionRule[]
}): Record<string, unknown> {
  const reliable = queryColumnsReliable(input.sql, input.tables.length)
  const rules = input.rules || []
  const actions = input.columns.map((column, index) => {
    if (!reliable) return 'omit' as RedactionAction
    const match = matchRule(rules, column, { schema: input.schema, tables: input.tables, connectionId: input.connectionId })
    // Built-in credential protection is a floor: an explicit allow rule cannot bypass it.
    if (sensitiveColumn(column) || input.rows.some(row => sensitiveValue(row[index]))) return 'mask' as RedactionAction
    return match?.action || 'allow'
  })
  const cells = input.rows.map(row => row.map((value, i) => {
    const action = actions[i]
    if (action === 'allow') return value
    if (action === 'mask') return maskCell(value)
    return undefined
  }))
  const hasValues = actions.some(action => action !== 'omit')
  return {
    ok: true,
    executionId: input.executionId,
    columns: input.columns,
    ...(input.binaryColumns ? { binaryColumns: input.binaryColumns } : {}),
    rowCount: input.rows.length,
    truncated: input.truncated,
    elapsedMs: input.elapsedMs,
    redaction: actions,
    ...(hasValues ? { rows: cells } : {}),
  }
}
