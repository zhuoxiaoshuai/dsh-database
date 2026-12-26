/** 弹层 Tab 焦点循环：只有 Tab 键参与，Escape/滚动锁/焦点恢复由调用方保留。 */
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function trapDialogTabKey(event: KeyboardEvent, container: HTMLElement | null): void {
  if (event.key !== 'Tab') return
  const nodes = container?.querySelectorAll<HTMLElement>(FOCUSABLE)
  if (!nodes?.length) return
  const first = nodes[0], last = nodes[nodes.length - 1]
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
}
