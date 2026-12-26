import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { applyPageFindHighlights, clearPageFindHighlights, collectPageFindRanges, revealRange } from './engine.ts'
import { isPageFindShortcut, matchCountLabel, stepMatchIndex } from './model.ts'
import { selectedTextForSearch } from '../parts/controls/search-selection.ts'

const CONTENT_SCAN_THROTTLE_MS = 120
const CONTENT_SCAN_MAX_WAIT_MS = 300

function mutationInsideFindBar(record: MutationRecord): boolean {
  const target = record.target
  const element = target instanceof Element ? target : target.parentElement
  return !!element?.closest('.db-page-find')
}

function hasVisibleModal(): boolean {
  const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')
  for (const dialog of dialogs) {
    if (dialog.getClientRects().length > 0) return true
  }
  return false
}

/**
 * 当前页面查找：Ctrl/Cmd+F 在自定义查找未接管时兜底。
 * 扫描当前工作台壳层的可见文本（左侧连接树、顶部页签栏、活动页签、右侧详情框、底部状态栏），
 * 隐藏页签和折叠区域由可见性过滤跳过；使用 CSS Custom Highlight API 绘制命中，不改页面 DOM。
 */
export function PageFind({ scopeRef, activeKey }: {
  scopeRef: React.RefObject<HTMLElement | null>
  activeKey?: string
}): React.ReactElement | null {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(-1)
  const [total, setTotal] = useState(0)
  const [truncated, setTruncated] = useState(false)
  const [contentVersion, setContentVersion] = useState(0)
  const barRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const pendingSelectRef = useRef(false)
  const queryRef = useRef(query)
  queryRef.current = query
  const rangesRef = useRef<Range[]>([])
  const activeIndexRef = useRef(-1)
  const lastSearchRef = useRef<{ open: boolean; query: string; activeKey?: string }>({ open: false, query: '', activeKey })

  const closeBar = useCallback(() => {
    const active = document.activeElement
    const insideBar = active instanceof Node && !!barRef.current?.contains(active)
    const target = previousFocusRef.current
    previousFocusRef.current = null
    clearPageFindHighlights()
    rangesRef.current = []
    activeIndexRef.current = -1
    setOpen(false)
    setTotal(0)
    setTruncated(false)
    setActiveIndex(-1)
    if (insideBar && target?.isConnected && !target.closest('.db-page-find')) target.focus({ preventScroll: true })
  }, [])

  const openBar = useCallback(() => {
    if (open) {
      inputRef.current?.focus({ preventScroll: true })
      inputRef.current?.select()
      return
    }
    const active = document.activeElement
    previousFocusRef.current = active instanceof HTMLElement && active !== document.body ? active : null
    setOpen(true)
  }, [open])

  // 全局快捷键兜底：window 冒泡阶段只处理未被自定义查找 preventDefault / stopPropagation 的 Ctrl/Cmd+F。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isPageFindShortcut(event)) {
        if (hasVisibleModal()) return
        event.preventDefault()
        const active = document.activeElement
        const insideBar = active instanceof Node && !!barRef.current?.contains(active)
        const selected = insideBar ? '' : selectedTextForSearch(scopeRef.current, '.db-page-find, .db-grid-search-popover, .db-cell-find-popover, .cm-editor')
        if (selected) {
          if (open) {
            if (selected !== queryRef.current) {
              pendingSelectRef.current = true
              setQuery(selected)
            }
          } else {
            setQuery(selected)
          }
        }
        openBar()
        return
      }
      if (event.key === 'Escape' && open && !event.defaultPrevented && !hasVisibleModal()) {
        event.preventDefault()
        closeBar()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, openBar, closeBar])

  // 整个工作台壳层变化（左侧树加载、展开收起、页签切换、右侧详情、状态栏更新）后重新收集命中；不反复抢滚动位置。
  // 连续 DOM 变更按节流窗口合并，避免数据流式刷新时每帧全量收集命中导致掉帧。
  useEffect(() => {
    if (!open) return
    const root = scopeRef.current
    if (!root) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let lastRun = 0
    let pendingSince = 0
    const flush = (): void => {
      if (timer !== undefined) { clearTimeout(timer); timer = undefined }
      pendingSince = 0
      if (!queryRef.current) return
      lastRun = Date.now()
      setContentVersion(value => value + 1)
    }
    const schedule = (): void => {
      if (!queryRef.current) return
      const now = Date.now()
      if (!pendingSince) pendingSince = now
      if (now - lastRun >= CONTENT_SCAN_THROTTLE_MS || now - pendingSince >= CONTENT_SCAN_MAX_WAIT_MS) {
        flush()
        return
      }
      if (timer !== undefined) return
      const wait = Math.min(CONTENT_SCAN_THROTTLE_MS - (now - lastRun), CONTENT_SCAN_MAX_WAIT_MS - (now - pendingSince))
      timer = setTimeout(flush, Math.max(0, wait))
    }
    const observer = new MutationObserver(records => {
      if (records.some(record => !mutationInsideFindBar(record))) schedule()
    })
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['hidden', 'aria-hidden'],
    })
    return () => {
      observer.disconnect()
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [open, activeKey, scopeRef])

  // 输入、切换页签、打开或内容变化时重算命中并刷新高亮；打开/改词/切换页签时定位当前命中。
  useLayoutEffect(() => {
    if (!open) {
      clearPageFindHighlights()
      rangesRef.current = []
      activeIndexRef.current = -1
      lastSearchRef.current = { open: false, query, activeKey }
      setTotal(0)
      setTruncated(false)
      setActiveIndex(-1)
      return
    }
    const { ranges, truncated: nextTruncated } = collectPageFindRanges(scopeRef.current, query)
    rangesRef.current = ranges
    const previous = lastSearchRef.current
    const queryChanged = previous.query !== query
    const keyChanged = previous.activeKey !== activeKey
    const firstOpen = !previous.open
    const previousIndex = activeIndexRef.current
    let nextIndex = previousIndex
    if (queryChanged || keyChanged || firstOpen || nextIndex < 0 || nextIndex >= ranges.length) {
      nextIndex = ranges.length ? 0 : -1
    }
    activeIndexRef.current = nextIndex
    lastSearchRef.current = { open: true, query, activeKey }
    setTotal(ranges.length)
    setTruncated(nextTruncated)
    setActiveIndex(nextIndex)
    applyPageFindHighlights(ranges, nextIndex)
    if (nextIndex >= 0 && (queryChanged || keyChanged || firstOpen || previousIndex !== nextIndex)) {
      revealRange(ranges[nextIndex])
    }
  }, [open, query, activeKey, contentVersion, scopeRef])

  useEffect(() => () => { clearPageFindHighlights() }, [])

  useLayoutEffect(() => {
    if (!open) return
    inputRef.current?.focus({ preventScroll: true })
    inputRef.current?.select()
  }, [open])

  // 查找条已打开时再次 Ctrl+F 并带上新选区：状态更新后重新全选输入框，避免只选中旧关键词。
  useLayoutEffect(() => {
    if (!open || !pendingSelectRef.current) return
    pendingSelectRef.current = false
    inputRef.current?.focus({ preventScroll: true })
    inputRef.current?.select()
  }, [open, query])

  const move = (delta: number): void => {
    const count = rangesRef.current.length
    if (!count) return
    const next = stepMatchIndex(activeIndexRef.current, count, delta)
    activeIndexRef.current = next
    setActiveIndex(next)
    applyPageFindHighlights(rangesRef.current, next)
    const range = rangesRef.current[next]
    if (range) revealRange(range)
  }

  if (!open) return null
  const countLabel = matchCountLabel(activeIndex, total, query, truncated)
  return <div ref={barRef} className="db-page-find" role="search" aria-label="当前页面查找" data-page-find="off">
    <Search size={16} aria-hidden="true" className="db-page-find-icon" />
    <input
      ref={inputRef}
      className="db-page-find-input"
      type="text"
      value={query}
      aria-label="查找当前页面"
      placeholder="在当前页面查找"
      spellCheck={false}
      onChange={event => setQuery(event.target.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') {
          event.preventDefault()
          event.stopPropagation()
          move(event.shiftKey ? -1 : 1)
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closeBar()
          return
        }
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
          event.preventDefault()
          event.stopPropagation()
          inputRef.current?.select()
          return
        }
        event.stopPropagation()
      }}
    />
    <span className="db-page-find-count" aria-live="polite">{countLabel}</span>
    <button
      type="button"
      className="db-page-find-btn"
      aria-label="上一个"
      title="上一个（Shift+Enter）"
      disabled={!total}
      onMouseDown={event => event.preventDefault()}
      onClick={() => move(-1)}
    ><ChevronUp size={16} aria-hidden="true" /></button>
    <button
      type="button"
      className="db-page-find-btn"
      aria-label="下一个"
      title="下一个（Enter）"
      disabled={!total}
      onMouseDown={event => event.preventDefault()}
      onClick={() => move(1)}
    ><ChevronDown size={16} aria-hidden="true" /></button>
    <button
      type="button"
      className="db-page-find-btn db-page-find-close"
      aria-label="关闭查找"
      title="关闭（Esc）"
      onClick={closeBar}
    ><X size={15} aria-hidden="true" /></button>
  </div>
}