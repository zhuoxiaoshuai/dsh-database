export type RedactionAction = 'allow' | 'mask' | 'omit'
export type RedactionRule = {
  connectionId?: string
  schema?: string
  table?: string
  column: string
  action: RedactionAction
}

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
    const match = rules.find(rule =>
      rule.column.toLowerCase() === column.toLowerCase()
      && (!rule.connectionId || rule.connectionId === input.connectionId)
      && (!rule.schema || rule.schema === input.schema)
      && (!rule.table || input.tables.some(table => table === rule.table))
    )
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
