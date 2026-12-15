/** 知识域动作名收敛：knowledge-* 是唯一规范前缀，template-* 只保留兼容映射。 */
export function canonicalKnowledgeAction(action: unknown): string {
  if (typeof action !== 'string' || action.trim() === '') throw new Error('请提供知识操作。')
  const value = action.trim()
  if (value.startsWith('knowledge-')) return value
  if (value.startsWith('template-')) return `knowledge-${value}`
  throw new Error(`不支持此知识操作：${value}`)
}

/** 兼容旧 provider：把 knowledge-template-* 还原成 provider 认识的 template-*。 */
export function providerKnowledgeAction(action: string): string {
  return action.startsWith('knowledge-template-') ? action.slice('knowledge-'.length) : action
}
