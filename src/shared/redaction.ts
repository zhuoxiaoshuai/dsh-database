/** 敏感列脱敏动作：放行 / 打码 / 省略整列。 */
export type RedactionAction = 'allow' | 'mask' | 'omit'

/** 连接级脱敏规则；schema/table 缺省表示按列名全局匹配。 */
export interface RedactionRule {
  connectionId?: string
  schema?: string
  table?: string
  column: string
  action: RedactionAction
}

/** 单连接规则数量上限，防止持久化文件被恶意或误操作撑大。 */
export const MAX_REDACTION_RULES = 200

const REDACTION_ACTIONS: readonly RedactionAction[] = ['allow', 'mask', 'omit']

export type RedactionRulesResult = { ok: true; rules: RedactionRule[] } | { ok: false; error: string }

function ruleError(index: number, message: string): RedactionRulesResult {
  return { ok: false, error: `第 ${index + 1} 条脱敏规则${message}` }
}

function optionalName(raw: Record<string, unknown>, key: 'schema' | 'table'): string | undefined | null {
  const value = raw[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text || null
}

/**
 * 校验并归一化连接级脱敏规则。
 * 非法输入返回字段级错误而不是抛异常，便于保存路径统一转成用户可读错误。
 */
export function sanitizeRedactionRules(value: unknown): RedactionRulesResult {
  if (value === undefined || value === null) return { ok: true, rules: [] }
  if (!Array.isArray(value)) return { ok: false, error: '脱敏规则必须是数组。' }
  if (value.length > MAX_REDACTION_RULES) return { ok: false, error: `脱敏规则最多 ${MAX_REDACTION_RULES} 条。` }
  const rules: RedactionRule[] = []
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index]
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return ruleError(index, '格式无效。')
    const raw = entry as Record<string, unknown>
    const column = typeof raw.column === 'string' ? raw.column.trim() : ''
    if (!column) return ruleError(index, '的列名不能为空。')
    if (typeof raw.action !== 'string' || !REDACTION_ACTIONS.includes(raw.action as RedactionAction)) {
      return ruleError(index, '的脱敏动作必须是 allow、mask 或 omit。')
    }
    const schema = optionalName(raw, 'schema')
    if (schema === null) return ruleError(index, '的 Schema 不能为空。')
    const table = optionalName(raw, 'table')
    if (table === null) return ruleError(index, '的表名不能为空。')
    const connectionId = typeof raw.connectionId === 'string' ? raw.connectionId.trim() : ''
    rules.push({
      ...(connectionId ? { connectionId } : {}),
      ...(schema ? { schema } : {}),
      ...(table ? { table } : {}),
      column,
      action: raw.action as RedactionAction,
    })
  }
  return { ok: true, rules }
}

/** 保存路径专用：未提供返回 undefined（区别于显式空数组），非法规则直接抛字段级错误。 */
export function requireRedactionRules(value: unknown): RedactionRule[] | undefined {
  if (value === undefined) return undefined
  const result = sanitizeRedactionRules(value)
  if (!result.ok) throw new Error(result.error)
  return result.rules
}
