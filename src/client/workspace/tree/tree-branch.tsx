import React from 'react'
import { TreeTwist } from './tree-loading-icon.tsx'
import { useTreeCapabilities } from './tree-capabilities.tsx'

export function TreeBranch({
  expanded,
  selected,
  className,
  showTwist = true,
  twistLabel,
  onToggle,
  onSelect,
  onDoubleClick,
  onContextMenu,
  onMouseDown,
  rowData,
  pick,
  row,
  children,
}: {
  expanded: boolean
  selected?: boolean
  className?: string
  showTwist?: boolean
  twistLabel: string
  onToggle(): void
  onSelect(): void
  onDoubleClick?: React.MouseEventHandler
  onContextMenu?: React.MouseEventHandler
  onMouseDown?: React.MouseEventHandler
  /** 行 DOM 上的 data-* 定位标记（例如数据库行的连接/库名）。 */
  rowData?: Record<`data-${string}`, string | undefined>
  /** 行首多选槽（连接树按需注入）；不传则不占位。 */
  pick?: React.ReactNode
  row: React.ReactNode
  children?: React.ReactNode
}): React.ReactElement {
  const capabilities = useTreeCapabilities()
  // 任何有子级的行都支持双击展开/收起；调用方传了 onDoubleClick 时以它为准（连接行、表对象等有各自的主操作）。
  const expandable = showTwist && children !== undefined
  return <div className={`db-tree-branch ${expanded ? 'is-open' : ''} ${className || ''}`.trim()}>
    <div
      {...rowData}
      className={`db-tree-row${selected ? ' is-selected' : ''}`}
      onClick={event => {
        // 只有落在本行 DOM 内的点击才执行本行选中，避免子树事件冒泡误触发
        const target = event.target as Element
        if (target.closest('.db-tree-row') !== event.currentTarget) return
        event.preventDefault()
        // 双击的第一击已完成选中；第二击不再重复触发打开页签、聚焦等选中副作用。
        if (event.detail > 1) return
        onSelect()
      }}
      onDoubleClick={onDoubleClick ?? (expandable ? event => {
        event.preventDefault()
        window.getSelection()?.removeAllRanges()
        onToggle()
      } : undefined)}
      tabIndex={capabilities.keyboard ? 0 : undefined}
      onKeyDown={capabilities.keyboard ? event => {if(event.target===event.currentTarget&&(event.key==='Enter'||event.key===' ')){event.preventDefault();onSelect();return}if(onContextMenu&&(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10'))){event.preventDefault();event.currentTarget.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))}} : undefined}
      onContextMenu={capabilities.menu ? onContextMenu : undefined}
      onMouseDown={onMouseDown}
    >
      {/* 行首复选框列：整棵树统一保留 18px 槽位（无多选的行渲染空槽）。
          连接/文件夹行带真实 TreePick；若只有它们占位而子行不占，
          父行内容会被右移一个 --tree-step，子行看起来就少一级缩进。 */}
      {pick ?? <span className="db-tree-pick db-tree-pick-empty" aria-hidden="true" />}
      {showTwist
        ? <TreeTwist expanded={expanded} label={twistLabel} onToggle={onToggle} />
        : <span className="db-tree-twist db-tree-twist-empty" aria-hidden="true" />}
      {row}
    </div>
    {expanded && children != null ? <div className="db-tree-kids">{children}</div> : null}
  </div>
}
