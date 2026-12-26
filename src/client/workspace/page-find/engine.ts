import { findMatchPositions, PAGE_FIND_MATCH_LIMIT, PAGE_FIND_SCROLL_PADDING, PAGE_FIND_SCROLL_TOP_PADDING, scrollDelta } from './model.ts'

export const PAGE_FIND_HIGHLIGHT = 'db-page-find'
export const PAGE_FIND_HIGHLIGHT_CURRENT = 'db-page-find-current'

const SHOW_TEXT = 4
/**
 * 已接入自定义 Ctrl+F 的区域由各自组件处理，页面查找跳过，避免双高亮。
 * 其余组件只要把文本渲染成普通 DOM 文本节点即可自动被扫描，无需逐个接入。
 */
const PAGE_FIND_EXCLUDED_SELECTOR = '.cm-editor, .db-query-result-grid, .db-cell-detail-viewer, .db-page-find, [data-page-find="off"], script, style, noscript, textarea, select, option'

type HighlightRegistryLike = { set(name: string, highlight: unknown): void; delete(name: string): void }
type HighlightCtorLike = new (...ranges: Range[]) => unknown

function highlightApi(): { registry: HighlightRegistryLike; ctor: HighlightCtorLike } | undefined {
  const api = globalThis as unknown as { CSS?: { highlights?: HighlightRegistryLike }; Highlight?: HighlightCtorLike }
  if (!api.CSS?.highlights || !api.Highlight) return undefined
  return { registry: api.CSS.highlights, ctor: api.Highlight }
}

function isVisibleTextNode(node: Text, visibilityCache: WeakMap<Element, boolean>): boolean {
  const parent = node.parentElement
  if (!parent) return false
  if (parent.closest(PAGE_FIND_EXCLUDED_SELECTOR)) return false
  if (parent.closest('[hidden], [aria-hidden="true"]')) return false
  const cached = visibilityCache.get(parent)
  if (cached !== undefined) return cached
  const style = getComputedStyle(parent)
  const visible = style.display !== 'none'
    && style.visibility !== 'hidden'
    && style.visibility !== 'collapse'
    && (style.display === 'contents' || parent.getClientRects().length > 0)
  visibilityCache.set(parent, visible)
  return visible
}

function collectInScope(scope: HTMLElement, query: string, limit: number, visibilityCache: WeakMap<Element, boolean>): { ranges: Range[]; truncated: boolean } {
  const ranges: Range[] = []
  let truncated = false
  const doc = scope.ownerDocument
  const view = doc?.defaultView
  if (!doc || !view) return { ranges, truncated }
  const walker = doc.createTreeWalker(scope, SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    const text = node.nodeValue ?? ''
    if (!text) continue
    if (!isVisibleTextNode(node, visibilityCache)) continue
    const remaining = limit - ranges.length
    if (remaining <= 0) { truncated = true; break }
    const positions = findMatchPositions(text, query, remaining + 1)
    if (positions.length > remaining) {
      positions.length = remaining
      truncated = true
    }
    for (const at of positions) {
      const range = doc.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + query.length)
      ranges.push(range)
    }
    if (truncated) break
  }
  return { ranges, truncated }
}

/**
 * 收集当前页面可见文本的命中 Range（不修改 DOM）。
 * 超过上限时截断并标记 truncated，供计数文案显示 1000+。
 */
export function collectPageFindRanges(scope: HTMLElement | null, query: string, limit = PAGE_FIND_MATCH_LIMIT): { ranges: Range[]; truncated: boolean } {
  if (!scope || !query.trim() || limit <= 0) return { ranges: [], truncated: false }
  return collectInScope(scope, query, limit, new WeakMap<Element, boolean>())
}

export function applyPageFindHighlights(ranges: readonly Range[], activeIndex: number): void {
  const api = highlightApi()
  if (!api) return
  if (!ranges.length) return clearPageFindHighlights()
  api.registry.set(PAGE_FIND_HIGHLIGHT, new api.ctor(...ranges))
  const active = ranges[Math.min(Math.max(activeIndex, 0), ranges.length - 1)]
  if (active) api.registry.set(PAGE_FIND_HIGHLIGHT_CURRENT, new api.ctor(active))
  else api.registry.delete(PAGE_FIND_HIGHLIGHT_CURRENT)
}

export function clearPageFindHighlights(): void {
  const api = highlightApi()
  if (!api) return
  api.registry.delete(PAGE_FIND_HIGHLIGHT)
  api.registry.delete(PAGE_FIND_HIGHLIGHT_CURRENT)
}

function scrollableAxes(element: HTMLElement): { x: boolean; y: boolean } {
  const style = getComputedStyle(element)
  const scrollable = (value: string): boolean => value === 'auto' || value === 'scroll' || value === 'overlay'
  return {
    x: scrollable(style.overflowX) && element.scrollWidth > element.clientWidth + 1,
    y: scrollable(style.overflowY) && element.scrollHeight > element.clientHeight + 1,
  }
}

/**
 * 把命中文本滚入当前可视区：逐层处理所有可滚动祖先，先内层后外层。
 * 每滚完一层重新取 Range 矩形，嵌套滚动容器与横向滚动都能定位。
 */
export function revealRange(range: Range): void {
  const start = range.startContainer
  let element: HTMLElement | null = null
  if (start.nodeType === 3) element = start.parentElement
  else if (start.nodeType === 1) {
    const node = start as Element
    element = node instanceof HTMLElement ? node : node.parentElement
  }
  if (!element) return
  const layers: { element: HTMLElement; x: boolean; y: boolean }[] = []
  let current: Element | null = element
  while (current) {
    if (current instanceof HTMLElement) {
      const axes = scrollableAxes(current)
      if (axes.x || axes.y) layers.push({ element: current, ...axes })
    }
    current = current.parentElement
  }
  const root = element.ownerDocument.scrollingElement
  if (root instanceof HTMLElement) {
    const axes = scrollableAxes(root)
    if ((axes.x || axes.y) && !layers.some(layer => layer.element === root)) layers.push({ element: root, ...axes })
  }
  for (const layer of layers) {
    const hit = range.getBoundingClientRect()
    if (!hit.width && !hit.height) continue
    const box = layer.element.getBoundingClientRect()
    const topInset = Math.min(PAGE_FIND_SCROLL_TOP_PADDING, Math.max(PAGE_FIND_SCROLL_PADDING, Math.floor((box.height - hit.height) / 2)))
    const delta = scrollDelta(
      { top: box.top, bottom: box.bottom, left: box.left, right: box.right },
      { top: hit.top, bottom: hit.bottom, left: hit.left, right: hit.right },
      { top: topInset, bottom: PAGE_FIND_SCROLL_PADDING, left: PAGE_FIND_SCROLL_PADDING, right: PAGE_FIND_SCROLL_PADDING },
    )
    if (layer.y && delta.top) layer.element.scrollTop += delta.top
    if (layer.x && delta.left) layer.element.scrollLeft += delta.left
  }
}