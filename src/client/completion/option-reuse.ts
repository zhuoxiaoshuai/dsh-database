import type { Completion } from '@codemirror/autocomplete'

/**
 * 候选项的语义身份：detail/info 会随目录元数据补齐而变化，不属于身份。
 * 身份稳定后，CodeMirror 才能在列表刷新时通过对象身份保留当前方向键选中项。
 */
export function completionOptionIdentity(item: Completion): string {
  // 插入尾随空格会随光标在词尾/词中切换，不应把同一候选拆成新对象导致方向键选中丢失。
  const apply = typeof item.apply === 'string' ? item.apply.replace(/\s+$/, '') : item.apply ? 'fn' : ''
  const section = typeof item.section === 'string' ? item.section : item.section?.name || ''
  return `${item.label}\0${apply}\0${item.type || ''}\0${item.displayLabel || ''}\0${section}`
}

/** 复用语义相同的旧候选项对象，并原地同步最新展示字段。 */
export function adoptCompletionOption(previous: Map<string, Completion>, next: Map<string, Completion>, item: Completion): Completion {
  const key = completionOptionIdentity(item)
  const existing = previous.get(key)
  if (!existing) {
    next.set(key, item)
    return item
  }
  existing.apply = item.apply
  existing.detail = item.detail
  existing.info = item.info
  existing.boost = item.boost
  next.set(key, existing)
  return existing
}