import React, {createContext, useContext} from 'react'

/**
 * 共享树的交互能力开关。
 * 只在树根部注入一次，经 Context 下发；组件内部不再各自接收零散布尔值。
 */
export type TreeCapabilities = {
  /** 整行拖拽与落点排序 */
  drag: boolean
  /** 就地输入（新建 / 重命名） */
  inline: boolean
  /** 行内悬停操作按钮 */
  hoverActions: boolean
  /** 右键菜单与溢出菜单 */
  menu: boolean
  /** 方向键 / Enter / Space / Shift+F10 键盘操作 */
  keyboard: boolean
}

/** 未显式注入时的默认值：保持既有行为，避免影响其他树。 */
export const FULL_TREE_CAPABILITIES: TreeCapabilities = {drag: true, inline: true, hoverActions: true, menu: true, keyboard: true}

/** 连接树：全开。 */
export const CONNECTION_TREE_CAPABILITIES: TreeCapabilities = FULL_TREE_CAPABILITIES

/** 对象树：关闭拖拽、就地输入与行内按钮，保留菜单与键盘。 */
export const OBJECT_TREE_CAPABILITIES: TreeCapabilities = {drag: false, inline: false, hoverActions: false, menu: true, keyboard: true}

const TreeCapabilitiesContext = createContext<TreeCapabilities>(FULL_TREE_CAPABILITIES)

export function TreeCapabilitiesProvider({value, children}: {value: TreeCapabilities; children: React.ReactNode}): React.ReactElement {
  return <TreeCapabilitiesContext.Provider value={value}>{children}</TreeCapabilitiesContext.Provider>
}

export function useTreeCapabilities(): TreeCapabilities {
  return useContext(TreeCapabilitiesContext)
}
