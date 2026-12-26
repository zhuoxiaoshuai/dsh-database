import { useEffect, useLayoutEffect, type RefObject } from 'react'

/** 只有真实被裁切时才挂 title：把 [data-title] 的全文写入 title，未裁切则移除。
 *  判据与 object-home / data-grid 一致：scroll 尺寸超出 client 尺寸 1px 以上才算裁切。 */
export function syncTruncatedTitles(root: HTMLElement | null): void {
  if (!root) return
  for (const node of root.querySelectorAll<HTMLElement>('[data-title]')) {
    const full = node.dataset.title ?? ''
    const clipped = node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1
    if (full && clipped) node.title = full
    else node.removeAttribute('title')
  }
}

/** 容器级同步：容器内所有 [data-title] 元素在渲染、布局完成后重新判定。
 *  useLayoutEffect 覆盖 React 渲染链；MutationObserver 覆盖不经过本组件渲染的新增节点
 *  （展开子级、切换过滤、刷新连接时由别的组件插入）。两者缺一都会留下「首屏正确、后续错」的窗口。 */
export function useTruncatedTitles(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    syncTruncatedTitles(ref.current)
  })
  useEffect(() => {
    const root = ref.current
    if (!root || typeof MutationObserver !== 'function') return
    // 只监听节点结构与 data-title：sync 自己写 title，若把 title 也纳入观测会自激成死循环。
    const observer = new MutationObserver(() => syncTruncatedTitles(root))
    observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-title'] })
    return () => observer.disconnect()
  }, [ref])
}
