/**
 * 结果网格的命中定位滚动。
 *
 * 不能直接用 `scrollIntoView`：
 * 1. 它不认识吸顶表头，命中格会被滚到表头下沿之上（看不见），却又把滚动条推离原位；
 * 2. `block:'nearest'` 在命中落在底边时只滚一行，逐字符输入会让整张表一行一行往下漂。
 *
 * 这里改成「命中已在可视带内就完全不动滚动条；确需滚动时把它放到带中部」。
 * 可视带的上沿由调用方传入 `insets.top`（通常为吸顶表头高度）。
 */
export type RevealInsets = {
  top?: number
  right?: number
  bottom?: number
  left?: number
}

/** 横向只做最小滚动；纵向居中，给后续几条命中留出余量，避免逐键漂移。 */
export function revealInScroller(
  scroller: HTMLElement,
  target: DOMRect,
  insets: RevealInsets = {},
  axis: { vertical?: boolean; horizontal?: boolean } = {},
): void {
  const vertical = axis.vertical ?? true
  const horizontal = axis.horizontal ?? true
  const box = scroller.getBoundingClientRect()

  if (vertical) {
    const bandTop = box.top + (insets.top ?? 0)
    const bandBottom = box.bottom - (insets.bottom ?? 0)
    if (target.top < bandTop || target.bottom > bandBottom) {
      const middle = Math.max(0, (bandBottom - bandTop - target.height) / 2)
      const next = scroller.scrollTop + (target.top - bandTop) - middle
      scroller.scrollTop = clamp(next, 0, scroller.scrollHeight - scroller.clientHeight)
    }
  }

  if (horizontal) {
    const bandLeft = box.left + (insets.left ?? 0)
    const bandRight = box.right - (insets.right ?? 0)
    if (target.left < bandLeft) {
      scroller.scrollLeft = clamp(scroller.scrollLeft + (target.left - bandLeft), 0, scroller.scrollWidth - scroller.clientWidth)
    } else if (target.right > bandRight) {
      scroller.scrollLeft = clamp(scroller.scrollLeft + (target.right - bandRight), 0, scroller.scrollWidth - scroller.clientWidth)
    }
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}
