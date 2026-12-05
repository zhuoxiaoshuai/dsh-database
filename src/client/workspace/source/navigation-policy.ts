/**
 * 共享页签的纯函数策略：默认项合并、active 校正、关闭后的回退落点。
 * 不依赖 React，便于用表驱动测试覆盖「关闭后不复活」「不串到别的源」等回归。
 */
export type NavigationTab = { id: string; kind?: string; ownerConnectionId?: string }

/**
 * 合并默认页签：只追加缺失项，绝不覆盖、删除或重排已有页签。
 * 没有缺失时返回原数组引用，调用方的 effect 依赖因此保持稳定——
 * 关闭页签后的重渲染不会再触发补回，避免「关了立刻复活」。
 */
export function mergeDefaultTabs<T extends { id: string }>(previous: T[], defaults: readonly T[]): T[] {
  const missing = defaults.filter(item => !previous.some(tab => tab.id === item.id))
  return missing.length ? [...previous, ...missing] : previous
}

/** active 校正：当前页签属于本源（有归属或就是本源默认项）时保持不变，否则落回本源默认页签。 */
export function correctActiveTab(params: {
  current: string
  tabs: readonly NavigationTab[]
  ownIds: ReadonlySet<string>
  initialActive: string
  ownerConnectionId: string
}): string {
  const { current, tabs, ownIds, initialActive, ownerConnectionId } = params
  const tab = tabs.find(item => item.id === current)
  if (tab?.ownerConnectionId === ownerConnectionId) return current
  if (ownIds.has(current)) return current
  if (initialActive && ownIds.has(initialActive)) return initialActive
  return ownIds.values().next().value ?? current
}

/**
 * 关闭页签后的回退落点：只在本源剩余页签里找末位，绝不落到别的源。
 * 关闭项带 owner 时按 owner 分组；无主页签按「无主」分组。
 * AI 是常驻页签、不是工作现场：有别的剩余页签时不让它当落点，否则关掉查询会跳到 AI。
 */
export function closeFallbackId(tabs: readonly NavigationTab[], closingId: string, fallback: string): string {
  const closing = tabs.find(tab => tab.id === closingId)
  const remaining = tabs.filter(tab => tab.id !== closingId)
  const owner = closing?.ownerConnectionId
  const sameOwner = remaining.filter(tab => owner ? tab.ownerConnectionId === owner : !tab.ownerConnectionId)
  const service = sameOwner.filter(tab => tab.kind !== 'ai')
  return (service.length ? service : sameOwner).at(-1)?.id ?? fallback
}
