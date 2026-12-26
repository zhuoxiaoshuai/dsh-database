/** 当前页面查找的纯逻辑规则；DOM 扫描与高亮见 engine.ts。 */

export const PAGE_FIND_MATCH_LIMIT = 1000
export const PAGE_FIND_SCROLL_PADDING = 16
export const PAGE_FIND_SCROLL_TOP_PADDING = 52

export type PageFindShortcutEvent = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'defaultPrevented'>

/** 仅在 Ctrl/Cmd+F、无 Alt/Shift、非输入法组合且未被自定义查找处理时兜底。 */
export function isPageFindShortcut(event: PageFindShortcutEvent): boolean {
  if (event.defaultPrevented || event.isComposing) return false
  if (event.altKey || event.shiftKey) return false
  if (!event.ctrlKey && !event.metaKey) return false
  return event.key.toLowerCase() === 'f'
}

/** 逐文本节点查找：大小写不敏感、非重叠，最多返回 limit 个起点。 */
export function findMatchPositions(text: string, query: string, limit = Number.POSITIVE_INFINITY): number[] {
  if (!text || !query || limit <= 0) return []
  const haystack = text.toLowerCase()
  const needle = query.toLowerCase()
  if (!needle) return []
  const positions: number[] = []
  for (let at = haystack.indexOf(needle); at >= 0 && positions.length < limit; at = haystack.indexOf(needle, at + needle.length)) {
    positions.push(at)
  }
  return positions
}

export function stepMatchIndex(current: number, total: number, delta: number): number {
  if (total <= 0) return -1
  const normalized = current >= 0 && current < total ? current : (delta > 0 ? total - 1 : 0)
  const next = normalized + delta
  return ((next % total) + total) % total
}

export function matchCountLabel(activeIndex: number, total: number, query: string, truncated = false): string {
  if (!query.trim()) return ''
  if (total <= 0) return '无结果'
  const shown = Math.min(Math.max(activeIndex, 0), total - 1) + 1
  return `${shown} / ${total}${truncated ? '+' : ''}`
}

export type RectBox = { top: number; bottom: number; left: number; right: number }
export type ScrollPadding = number | { top?: number; right?: number; bottom?: number; left?: number }

function paddingEdges(padding: ScrollPadding): { top: number; right: number; bottom: number; left: number } {
  if (typeof padding === 'number') return { top: padding, right: padding, bottom: padding, left: padding }
  return {
    top: Math.max(0, padding.top ?? 0),
    right: Math.max(0, padding.right ?? 0),
    bottom: Math.max(0, padding.bottom ?? 0),
    left: Math.max(0, padding.left ?? 0),
  }
}

/** 让命中矩形进入容器可视区所需的滚动增量；已完整可见时两个方向都返回 0。 */
export function scrollDelta(container: RectBox, hit: RectBox, padding: ScrollPadding = PAGE_FIND_SCROLL_PADDING): { top: number; left: number } {
  const inset = paddingEdges(padding)
  const visibleTop = container.top + inset.top
  const visibleBottom = container.bottom - inset.bottom
  const visibleLeft = container.left + inset.left
  const visibleRight = container.right - inset.right
  const hitHeight = Math.max(0, hit.bottom - hit.top)
  const hitWidth = Math.max(0, hit.right - hit.left)
  const availableHeight = Math.max(0, visibleBottom - visibleTop)
  const availableWidth = Math.max(0, visibleRight - visibleLeft)
  let top = 0
  if (hitHeight >= availableHeight || hit.top < visibleTop) top = hit.top - visibleTop
  else if (hit.bottom > visibleBottom) top = hit.bottom - visibleBottom
  let left = 0
  if (hitWidth >= availableWidth || hit.left < visibleLeft) left = hit.left - visibleLeft
  else if (hit.right > visibleRight) left = hit.right - visibleRight
  return { top, left }
}