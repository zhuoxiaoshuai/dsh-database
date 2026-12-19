import { useEffect } from 'react'

/**
 * 结果网格的 Ctrl+F 接管：焦点在结果区内时打开查找条并聚焦输入框。
 *
 * 宿主可能先注册全局 Ctrl+F，因此在窗口捕获阶段抢在 document/冒泡之前处理。
 * 四个入参都是稳定引用（ref 或 useState setter），依赖数组保持 `[]`：
 * 搬迁后不会因为新对象引用而反复解绑/重挂监听。
 */
export function useFindShortcut({ root, searchInput, pendingSearchFocus, setSearchOpen }: {
  root: { readonly current: HTMLDivElement | null }
  searchInput: { readonly current: HTMLInputElement | null }
  pendingSearchFocus: { current: boolean }
  setSearchOpen(open: boolean): void
}): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f') return
      // 编辑器内的 Ctrl+F 归编辑器，网格不抢，避免两套查找互相干扰。
      const active = document.activeElement
      if (active instanceof Element && active.closest('.cm-editor, .db-sql-editor')) return
      const frame = root.current?.closest('.db-query-result-frame') ?? root.current
      if (!(frame instanceof HTMLElement)) return
      // 展开的字段详情有自己的查找替换（Ctrl+F 归详情），网格不抢。
      if (active instanceof Element && active.closest('.db-cell-detail-viewer')) return
      if (frame.querySelector('.db-cell-detail-viewer:hover')) return
      // 结果主体被「消息/摘要/图表」页签隐藏（keepBody 只隐藏不卸载）时不接管 Ctrl+F，避免吞掉宿主的查找。
      if (!root.current || root.current.offsetParent === null) return
      // 焦点在结果网格/结果头/页脚/查找条，或指针停在结果区，都算“在结果区查找”。
      const inFrame = (active instanceof Node && frame.contains(active)) || frame.matches(':hover')
      if (!inFrame) return
      event.preventDefault()
      // 阻断宿主 document 捕获监听拿到这次按键；宿主若用了 stopImmediatePropagation，则无解，查找入口仍常驻可点。
      event.stopPropagation()
      pendingSearchFocus.current = true
      setSearchOpen(true)
      searchInput.current?.focus()
      searchInput.current?.select()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
}
