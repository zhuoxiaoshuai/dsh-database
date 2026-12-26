import React, { createContext, useCallback, useContext, useSyncExternalStore } from 'react'
import { ChevronLeft, LocateFixed } from 'lucide-react'
import { useTabBackScope } from './tab-host.tsx'

export type TabLocateInfo = { available: boolean; title: string }
export type TabLocateController = {
  resolve(tabId: string): TabLocateInfo
  locate(tabId: string): void
}
const TabLocateContext = createContext<TabLocateController | undefined>(undefined)
/** 工作台提供左树定位能力；页签内的返回按钮据此在右侧渲染相邻定位按钮。 */
export const TabLocateProvider = TabLocateContext.Provider

/**
 * 页签内容第一行最左侧的小返回按钮。
 * 只在 TabContext 内渲染；独立组件/fixture 无上下文中返回 null，不改变原有布局。
 */
export function TabBackButton({ className = '' }: { className?: string }): React.ReactElement | null {
  const scope = useTabBackScope()
  const locate = useContext(TabLocateContext)
  const controller = scope?.back
  const tabId = scope?.tabId
  const subscribe = useCallback((listener: () => void) => (
    controller && tabId ? controller.subscribeBack(tabId, listener) : () => {}
  ), [controller, tabId])
  const origin = useSyncExternalStore(
    subscribe,
    () => controller && tabId ? controller.snapshot(tabId) : undefined,
    () => undefined,
  )
  if (!controller || !tabId) return null
  const title = origin?.label ? `返回：${origin.label}` : '返回上一页'
  const backButton = <button
    type="button"
    className={`db-tab-back${className ? ` ${className}` : ''}`}
    aria-label="返回上一页"
    title={title}
    disabled={!origin}
    onClick={event => {
      event.preventDefault()
      event.stopPropagation()
      void controller.back(tabId)
    }}
  >
    <ChevronLeft size={15} strokeWidth={1.8} aria-hidden="true" />
  </button>
  if (!locate) return backButton
  const info = locate.resolve(tabId)
  return <span className="db-tab-back-pair">
    {backButton}
    <button
      type="button"
      className="db-tab-locate"
      aria-label="定位到左侧连接"
      title={info.title}
      disabled={!info.available}
      onClick={event => {
        event.preventDefault()
        event.stopPropagation()
        if (info.available) locate.locate(tabId)
      }}
    >
      <LocateFixed size={15} strokeWidth={1.8} aria-hidden="true" />
    </button>
  </span>
}