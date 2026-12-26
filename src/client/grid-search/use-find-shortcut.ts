import { useEffect, useRef } from 'react'
import { searchShortcutCommand } from '../workspace/parts/controls/search-selection.ts'

/**
 * 结果网格的 Ctrl+F / Ctrl+R 接管：焦点在结果区内时打开查找条，选中文本直接带入查找框；Ctrl+R 展开替换行。
 *
 * 宿主可能先注册全局 Ctrl+F，因此在窗口捕获阶段抢在 document/冒泡之前处理。
 * 入参里的 ref / useState setter 都是稳定引用，回调与能力开关放进 latest 引用，监听只注册一次。
 */
export function useFindShortcut({ root, searchInput, replaceInput, setSearchOpen, onFindText, onOpenReplace, replaceAvailable, readSelection }: {
  root: { readonly current: HTMLDivElement | null }
  searchInput: { readonly current: HTMLInputElement | null }
  replaceInput: { readonly current: HTMLInputElement | null }
  setSearchOpen(open: boolean): void
  onFindText(text: string): void
  onOpenReplace(text: string): void
  replaceAvailable: boolean
  /** 结果网格自己的选区读取（DOM 选区优先、当前选中单元格值兜底）。 */
  readSelection(): string
}): void {
  const latest = useRef({ onFindText, onOpenReplace, replaceAvailable, readSelection })
  latest.current = { onFindText, onOpenReplace, replaceAvailable, readSelection }

  useEffect(() => {
    const focusAfterRender = (target: { readonly current: HTMLInputElement | null }) => {
      const apply = () => {
        const input = target.current
        if (!input) return
        input.focus()
        input.select()
      }
      apply()
      requestAnimationFrame(apply)
    }
    const onKey = (event: KeyboardEvent) => {
      const command = searchShortcutCommand(event)
      if (!command) return
      // 编辑器内的 Ctrl+F/Ctrl+R 归编辑器，网格不抢，避免两套查找互相干扰。
      const active = document.activeElement
      if (active instanceof Element && active.closest('.cm-editor, .db-sql-editor')) return
      const frame = root.current?.closest('.db-query-result-frame') ?? root.current
      if (!(frame instanceof HTMLElement)) return
      // 展开的字段详情有自己的查找替换（Ctrl+F/Ctrl+R 归详情），网格不抢。
      if (active instanceof Element && active.closest('.db-cell-detail-viewer')) return
      if (frame.querySelector('.db-cell-detail-viewer:hover')) return
      // 结果主体被「消息/摘要/图表」页签隐藏（keepBody 只隐藏不卸载）时不接管快捷键，避免吞掉宿主的查找。
      if (!root.current || root.current.offsetParent === null) return
      const popover = root.current.querySelector('.db-grid-search-popover')
      const activeInPopover = active instanceof Node && !!popover?.contains(active)
      if (command === 'replace' && !latest.current.replaceAvailable) return
      if (activeInPopover) {
        event.preventDefault()
        event.stopPropagation()
        if (command === 'replace') {
          latest.current.onOpenReplace('')
          setSearchOpen(true)
          focusAfterRender(replaceInput)
        } else {
          const input = searchInput.current
          if (input) {
            input.focus()
            input.select()
          } else {
            setSearchOpen(true)
          }
        }
        return
      }
      const selected = latest.current.readSelection()
      // 焦点在结果网格/结果头/页脚/查找条，或指针停在结果区、或当前选区在结果网格内，都算“在结果区查找”。
      const inFrame = (active instanceof Node && frame.contains(active)) || frame.matches(':hover') || !!selected
      if (!inFrame) return
      event.preventDefault()
      // 阻断宿主 document 捕获监听拿到这次按键；宿主若用了 stopImmediatePropagation，则无解，查找入口仍常驻可点。
      event.stopPropagation()
      if (command === 'replace') {
        latest.current.onOpenReplace(selected)
        setSearchOpen(true)
        focusAfterRender(replaceInput)
      } else {
        latest.current.onFindText(selected)
        setSearchOpen(true)
        focusAfterRender(searchInput)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
}