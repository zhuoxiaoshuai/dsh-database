import React, { useLayoutEffect, useRef } from 'react'

/** thumb 最小长度（px）；与设计规格一致。 */
const MIN_THUMB = 24
/** 轨道上下/左右留白（px）：thumb 不贴死边框。 */
const EDGE_INSET = 2
/** 触发 thumb 加粗的右/下边缘热区宽度（px）。 */
const HOT_ZONE = 14
/** 滚动后保持加粗的时长（ms）。 */
const SCROLL_ACTIVE_MS = 600

type AxisMetrics = { maxScroll: number; travel: number }

/**
 * 结果网格自绘双轴滚动条（overlay，不占布局）。
 *
 * - 必须挂在 `.db-grid-copy` 内（GridCopyShell 的 overlay 槽），滚动容器是它的同级 `.db-grid-scroll`；
 * - 原生滚动条由 CSS 隐藏，这里只画两根绝对定位的 thumb，常态 6px 淡色，指针进入右/下 14px 热区、
 *   按住拖动、或滚动后 600ms 内变 10px 深色（transition 120ms）；
 * - 全部几何/滚动同步走 rAF 与直接写样式，不触发 React 重渲染；隐藏页签（尺寸为 0）直接跳过；
 * - 无任何常驻定时器或 rAF 循环：监听只挂在自身滚动容器与 thumb 上，卸载即清理。
 */
export function GridScrollbars(): React.ReactElement {
  const rootRef = useRef<HTMLDivElement>(null)
  const vRef = useRef<HTMLDivElement>(null)
  const hRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const root = rootRef.current
    const vertical = vRef.current
    const horizontal = hRef.current
    const scroller = root?.parentElement?.querySelector<HTMLElement>(':scope > .db-grid-scroll') ?? null
    if (!root || !vertical || !horizontal || !scroller) return
    // 指针监听挂在外层 .db-grid-copy：滚动容器里的指针与直接落在 thumb 上的指针都会冒泡到这里。
    const host = root.parentElement ?? scroller
    const table = scroller.querySelector<HTMLElement>('table')
    // 结果网格根：查找入口 / 查找浮层挂在它下面，滚动条出现时用 CSS 变量给它们让出空隙。
    const gridRoot = root.closest('.db-query-result-grid') as HTMLElement | null
    /** 滚动容器相对网格根的底/右内缩（存在页脚/详情条时 >0）+ 激活 thumb 10px + 2px 内缩 + 4px 间隙 - 原 3px 底距。 */
    const CLEARANCE_BASE = 13

    let frame = 0
    let scrollTimer = 0
    let metricsV: AxisMetrics | null = null
    let metricsH: AxisMetrics | null = null
    let hoverV = false
    let hoverH = false
    let flash = false
    let dragAxis: 'v' | 'h' | null = null

    const refreshActive = () => {
      vertical.classList.toggle('is-active', metricsV !== null && (hoverV || dragAxis === 'v' || flash))
      horizontal.classList.toggle('is-active', metricsH !== null && (hoverH || dragAxis === 'h' || flash))
    }

    let lastHShift = ''
    let lastVShift = ''
    const applyClearance = (view: DOMRect, shell: DOMRect) => {
      if (!gridRoot) return
      const hShift = metricsH ? `${Math.round(Math.max(0, view.bottom - shell.bottom) + CLEARANCE_BASE)}px` : '0px'
      const vShift = metricsV ? `${Math.round(Math.max(0, view.right - shell.right) + CLEARANCE_BASE)}px` : '0px'
      if (hShift !== lastHShift) { lastHShift = hShift; gridRoot.style.setProperty('--db-grid-sb-h-shift', hShift) }
      if (vShift !== lastVShift) { lastVShift = vShift; gridRoot.style.setProperty('--db-grid-sb-v-shift', vShift) }
    }

    const update = () => {
      frame = 0
      // 先完成全部读取，再统一写 thumb 样式，避免读写交替。
      const clientHeight = scroller.clientHeight
      const clientWidth = scroller.clientWidth
      if (clientHeight <= 0 || clientWidth <= 0) {
        // 隐藏页签 / 面板（display:none）：不画也不排队任何后续工作。
        metricsV = metricsH = null
        vertical.classList.remove('is-visible')
        horizontal.classList.remove('is-visible')
        if (gridRoot) {
          if (lastHShift !== '0px') { lastHShift = '0px'; gridRoot.style.setProperty('--db-grid-sb-h-shift', '0px') }
          if (lastVShift !== '0px') { lastVShift = '0px'; gridRoot.style.setProperty('--db-grid-sb-v-shift', '0px') }
        }
        return
      }
      const scrollHeight = scroller.scrollHeight
      const scrollWidth = scroller.scrollWidth
      const scrollTop = scroller.scrollTop
      const scrollLeft = scroller.scrollLeft
      const viewRect = gridRoot?.getBoundingClientRect()
      const shellRect = scroller.getBoundingClientRect()

      if (scrollHeight > clientHeight + 1) {
        const thumb = Math.min(clientHeight - EDGE_INSET * 2, Math.max(MIN_THUMB, Math.round(clientHeight * clientHeight / scrollHeight)))
        const travel = Math.max(1, clientHeight - EDGE_INSET * 2 - thumb)
        const maxScroll = Math.max(1, scrollHeight - clientHeight)
        metricsV = { maxScroll, travel }
        vertical.style.height = `${thumb}px`
        vertical.style.transform = `translateY(${EDGE_INSET + travel * Math.min(1, Math.max(0, scrollTop / maxScroll))}px)`
        vertical.classList.add('is-visible')
      } else {
        metricsV = null
        vertical.classList.remove('is-visible')
      }

      if (scrollWidth > clientWidth + 1) {
        const thumb = Math.min(clientWidth - EDGE_INSET * 2, Math.max(MIN_THUMB, Math.round(clientWidth * clientWidth / scrollWidth)))
        const travel = Math.max(1, clientWidth - EDGE_INSET * 2 - thumb)
        const maxScroll = Math.max(1, scrollWidth - clientWidth)
        metricsH = { maxScroll, travel }
        horizontal.style.width = `${thumb}px`
        horizontal.style.transform = `translateX(${EDGE_INSET + travel * Math.min(1, Math.max(0, scrollLeft / maxScroll))}px)`
        horizontal.classList.add('is-visible')
      } else {
        metricsH = null
        horizontal.classList.remove('is-visible')
      }
      if (viewRect && shellRect) applyClearance(viewRect, shellRect)
      refreshActive()
    }

    const schedule = () => { if (!frame) frame = requestAnimationFrame(update) }

    const onScroll = () => {
      schedule()
      window.clearTimeout(scrollTimer)
      if (!flash) { flash = true; refreshActive() }
      scrollTimer = window.setTimeout(() => { flash = false; refreshActive() }, SCROLL_ACTIVE_MS)
    }

    // 热区直接挂在滚动容器上探测：overlay 根保持 pointer-events:none，不会挡住单元格点击。
    const onPointerMove = (event: PointerEvent) => {
      const rect = scroller.getBoundingClientRect()
      const nearV = metricsV !== null && event.clientX >= rect.right - HOT_ZONE
      const nearH = metricsH !== null && event.clientY >= rect.bottom - HOT_ZONE
      if (nearV === hoverV && nearH === hoverH) return
      hoverV = nearV
      hoverH = nearH
      refreshActive()
    }
    const onPointerLeave = () => {
      if (!hoverV && !hoverH) return
      hoverV = false
      hoverH = false
      refreshActive()
    }

    const attachDrag = (axis: 'v' | 'h', thumb: HTMLElement) => (event: PointerEvent) => {
      if (event.button !== 0) return
      // 必须截住：GridCopyShell 在 .db-grid-copy 上监听 pointerdown 起框选。
      event.preventDefault()
      event.stopPropagation()
      const metrics = axis === 'v' ? metricsV : metricsH
      if (!metrics) return
      const pointerId = event.pointerId
      const startPos = axis === 'v' ? event.clientY : event.clientX
      const startScroll = axis === 'v' ? scroller.scrollTop : scroller.scrollLeft
      dragAxis = axis
      root.classList.add('is-dragging')
      thumb.setPointerCapture(pointerId)
      refreshActive()
      const onMove = (move: PointerEvent) => {
        if (move.pointerId !== pointerId) return
        const delta = (axis === 'v' ? move.clientY : move.clientX) - startPos
        const next = startScroll + delta * metrics.maxScroll / metrics.travel
        const clamped = Math.max(0, Math.min(metrics.maxScroll, next))
        if (axis === 'v') scroller.scrollTop = clamped
        else scroller.scrollLeft = clamped
      }
      const onEnd = (end: PointerEvent) => {
        if (end.pointerId !== pointerId) return
        thumb.removeEventListener('pointermove', onMove)
        thumb.removeEventListener('pointerup', onEnd)
        thumb.removeEventListener('pointercancel', onEnd)
        if (thumb.hasPointerCapture(pointerId)) thumb.releasePointerCapture(pointerId)
        dragAxis = null
        root.classList.remove('is-dragging')
        refreshActive()
      }
      thumb.addEventListener('pointermove', onMove)
      thumb.addEventListener('pointerup', onEnd)
      thumb.addEventListener('pointercancel', onEnd)
    }
    const onVerticalDown = attachDrag('v', vertical)
    const onHorizontalDown = attachDrag('h', horizontal)

    scroller.addEventListener('scroll', onScroll, { passive: true })
    host.addEventListener('pointermove', onPointerMove)
    host.addEventListener('pointerleave', onPointerLeave)
    vertical.addEventListener('pointerdown', onVerticalDown)
    horizontal.addEventListener('pointerdown', onHorizontalDown)
    const observer = new ResizeObserver(schedule)
    observer.observe(scroller)
    if (table) observer.observe(table)
    update()

    return () => {
      scroller.removeEventListener('scroll', onScroll)
      host.removeEventListener('pointermove', onPointerMove)
      host.removeEventListener('pointerleave', onPointerLeave)
      vertical.removeEventListener('pointerdown', onVerticalDown)
      horizontal.removeEventListener('pointerdown', onHorizontalDown)
      observer.disconnect()
      if (frame) cancelAnimationFrame(frame)
      window.clearTimeout(scrollTimer)
      if (gridRoot) {
        gridRoot.style.removeProperty('--db-grid-sb-h-shift')
        gridRoot.style.removeProperty('--db-grid-sb-v-shift')
      }
    }
  }, [])

  return <div className="db-grid-scrollbars" ref={rootRef} aria-hidden="true">
    <div className="db-grid-sb-thumb db-grid-sb-thumb-v" ref={vRef} />
    <div className="db-grid-sb-thumb db-grid-sb-thumb-h" ref={hRef} />
  </div>
}