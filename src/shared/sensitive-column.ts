/** 敏感列名单一规则：ai-redaction 与 expect 共用，避免脱敏与期望判定漂移。 */
const SENSITIVE_COLUMN = /(?:^|[^a-z0-9])(?:password|passwd|pwd|token|secret|api[ _-]?key|credential|authorization|cookie|session[ _-]?key|private[ _-]?key)(?:$|[^a-z0-9])/i

export function isSensitiveColumnName(name: string): boolean {
  return SENSITIVE_COLUMN.test(name.replace(/([a-z0-9])([A-Z])/g, '$1 $2'))
}
