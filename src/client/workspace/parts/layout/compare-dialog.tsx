import React, {useId, useLayoutEffect, useRef, useState} from 'react'
import {createPortal} from 'react-dom'
import {X} from 'lucide-react'
import {TextDiff} from './text-diff.tsx'
import {IconButton} from '../controls/button.tsx'
import {useBackdropDismiss, useDialog} from '../overlay/dialog.ts'
import {compareDialogLayer} from '../overlay/dialog-layer.tsx'
import {isRendered} from '../overlay/pointer-scope.ts'
import {useWorkbenchTheme} from '../theme/use-workbench-theme.ts'

/**
 * 全站统一的比对弹窗：放大尺寸（约 1120×720，随所属工作台收缩），
 * 头部标题 + 比对目标、可选的提示区、中间自适应的 TextDiff 差异区、底部操作栏。
 * Nacos 发布预览、历史版本比对弹框与 SQL 单元格详情共用这一个外壳和同一套差异内核。
 */
export function CompareDialog({
  title,
  ariaLabel,
  target,
  closeLabel = '关闭',
  busy = false,
  onClose,
  footer,
  children,
  before,
  after,
  extensions,
  extensionKey,
  issues,
  note,
  beforeLabel,
  afterLabel,
  autoFocus = false,
  editable = false,
  onAfterChange,
  label,
  className = '',
}: {
  title: string
  ariaLabel?: string
  /** 标题右侧的比对目标：配置路径、表名或“修改 · id=1”等 */
  target?: React.ReactNode
  closeLabel?: string
  busy?: boolean
  onClose(): void
  footer?: React.ReactNode
  /** 差异区上方的提示、错误与核对状态 */
  children?: React.ReactNode
  before: string
  after: string
  extensions?: React.ComponentProps<typeof TextDiff>['extensions']
  extensionKey?: string
  issues?: React.ComponentProps<typeof TextDiff>['issues']
  note?: string
  beforeLabel?: string
  afterLabel?: string
  autoFocus?: boolean
  editable?: boolean
  onAfterChange?: (value: string) => void
  label?: string
  className?: string
}) {
  const ref = useRef<HTMLElement>(null)
  const id = useId()
  // 层容器首帧固定，换 portal 容器会重建子树并丢掉焦点与键盘归属。
  const [host] = useState(() => typeof document === 'undefined' ? null : compareDialogLayer())
  const anchor = useRef<HTMLSpanElement>(null)
  const [owner, setOwner] = useState<HTMLElement | null>(null)
  const [scope, setScope] = useState<{left: number; top: number; width: number; height: number} | null>(null)
  const [shown, setShown] = useState(false)
  useLayoutEffect(() => {
    const node = anchor.current?.closest<HTMLElement>('.db-workbench') ?? null
    setOwner(node)
    if (!node) { setShown(true); return }
    const measure = () => {
      if (!isRendered(node)) { setShown(false); return }
      const box = node.getBoundingClientRect()
      if (!box.width || !box.height) { setShown(false); return }
      const next = {left: Math.round(box.left), top: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height)}
      setShown(true)
      setScope(current => current && current.left === next.left && current.top === next.top && current.width === next.width && current.height === next.height ? current : next)
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(node)
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true) }
  }, [])
  const theme = useWorkbenchTheme(owner)
  const dismiss = () => { if (!busy) onClose() }
  useDialog(ref, dismiss, shown, undefined, owner)
  const backdrop = useBackdropDismiss(dismiss)
  const notes = React.Children.toArray(children)
  const dialog = (
    <div className="db-overlay db-modal" style={theme.style} {...theme.attributes}>
      <div className="db-modal-backdrop" style={scope ?? undefined} {...backdrop} />
      <div className="db-modal-stage" style={scope ?? undefined}>
        <section
          ref={ref}
          className={`db-compare-dialog${className ? ` ${className}` : ''}`}
          role="dialog"
          aria-modal="true"
          aria-label={ariaLabel ?? title}
          data-db-dialog-id={id}
          tabIndex={-1}
        >
          <header className="db-compare-dialog-head">
            <div className="db-compare-dialog-heading">
              <h2 title={title}>{title}</h2>
              {target && <div className="db-compare-dialog-target" title={typeof target === 'string' ? target : undefined}>{target}</div>}
            </div>
            <IconButton label={closeLabel} disabled={busy} onClick={dismiss}><X size={16} /></IconButton>
          </header>
          {notes.length > 0 && <div className="db-compare-dialog-notes">{children}</div>}
          <div className="db-compare-dialog-body">
            <TextDiff
              before={before}
              after={after}
              extensions={extensions}
              extensionKey={extensionKey}
              issues={issues}
              note={note}
              beforeLabel={beforeLabel}
              afterLabel={afterLabel}
              autoFocus={autoFocus}
              editable={editable}
              onAfterChange={editable ? onAfterChange : undefined}
              label={label}
            />
          </div>
          {footer && <footer className="db-compare-dialog-footer">{footer}</footer>}
        </section>
      </div>
    </div>
  )
  return <><span ref={anchor} hidden aria-hidden="true" />{shown && host ? createPortal(dialog, host) : null}</>
}