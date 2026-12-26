import React, { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ColumnInfoRow } from './column-info.ts'
import { useWorkbenchTheme } from './workspace/parts/theme/use-workbench-theme.ts'
import { workbenchBoundary } from './workspace/parts/overlay/overlay-events.ts'

export type ColumnInfoPlacement = { left: number; top: number; above: boolean }

/**
 * 列头字段信息卡片：portal 到工作台覆盖层，避免被表头 overflow 裁剪。
 * 卡片可交互（文字可选中复制）；指针移入/移出由调用方控制关闭计时。
 */
export function ColumnInfoCard({ anchor, title, rows, onPointerEnter, onPointerLeave }: {
  anchor: HTMLElement
  title: string
  rows: readonly ColumnInfoRow[]
  onPointerEnter(): void
  onPointerLeave(): void
}): React.ReactPortal {
  const cardRef = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<ColumnInfoPlacement>({ left: 0, top: 0, above: false })
  const theme = useWorkbenchTheme(anchor)

  useLayoutEffect(() => {
    const measure = () => {
      const card = cardRef.current
      if (!card) return
      const rect = anchor.getBoundingClientRect()
      const boundary = workbenchBoundary(anchor)?.getBoundingClientRect()
      const leftBound = Math.max(8, boundary?.left ?? 8)
      const rightBound = Math.min(window.innerWidth, boundary?.right ?? window.innerWidth) - 8
      const topBound = Math.max(8, boundary?.top ?? 8)
      const bottomBound = Math.min(window.innerHeight, boundary?.bottom ?? window.innerHeight) - 8
      const width = card.offsetWidth
      const height = card.offsetHeight
      const left = Math.round(Math.min(Math.max(leftBound, rect.left), Math.max(leftBound, rightBound - width)))
      const below = rect.bottom + 6
      const above = below + height > bottomBound && rect.top - 6 - height >= topBound
      const top = Math.round(above ? Math.max(topBound, rect.top - 6 - height) : Math.min(bottomBound - height, below))
      setPlace(current => current.left === left && current.top === top && current.above === above ? current : { left, top, above })
    }
    measure()
    const observer = new ResizeObserver(measure)
    if (cardRef.current) observer.observe(cardRef.current)
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [anchor, rows])

  return createPortal(
    <div
      {...theme.attributes}
      style={theme.style}
      data-db-parent-dialog={anchor.closest('[data-db-dialog-id]')?.getAttribute('data-db-dialog-id')}
      className={`db-workbench db-grid-menu-layer db-column-info-layer${theme.dark ? ' db-dark' : ''}`}
      onPointerDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()}
    >
      <div
        ref={cardRef}
        className={`db-column-info-card${place.above ? ' is-above' : ''}`}
        role="tooltip"
        aria-label={`字段信息 ${title}`}
        style={{ left: place.left, top: place.top }}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
      >
        {rows.map(row => (
          <div className="db-column-info-row" key={row.label}>
            <span className="db-column-info-label">{row.label}</span>
            <span className="db-column-info-value">{row.value}</span>
          </div>
        ))}
      </div>
    </div>,
    document.body,
  )
}