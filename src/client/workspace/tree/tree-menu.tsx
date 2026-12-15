import React from 'react'
import {MenuSurface} from '../parts/overlay/menu.tsx'
import type {MenuAnchor} from '../parts/overlay/floating-surface.tsx'

/**
 * 树内右键菜单 / 溢出菜单的统一外壳。
 * 定位、方向键与 Home/End、贴边翻转、Esc 后焦点归还触发行全部复用 MenuSurface；
 * 这里只补 `db-classic-menu` 标记，让连接树/对象树共用经典菜单规格。
 */
export function TreeMenu({anchor, label, close, children, includeAnchor = true}: {
  anchor: MenuAnchor
  label: string
  close(): void
  children: React.ReactNode
  /** 锚点自身是否算「点击内部」。正文容器（编辑器）作锚点时要传 false，否则点正文不关菜单。 */
  includeAnchor?: boolean
}): React.ReactElement {
  // 经典菜单规格：不显示作用对象标题，目标由 aria-label 与触发位置承担。
  return <MenuSurface anchor={anchor} close={close} label={label} className="db-classic-menu" includeAnchor={includeAnchor}>{children}</MenuSurface>
}

/** 菜单分组分隔线：纯视觉元素，不参与键盘导航。 */
export function TreeMenuSeparator(): React.ReactElement {
  return <div role="separator" />
}
