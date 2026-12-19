import React, { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { ChevronLeft } from 'lucide-react'
import { useTabBackScope } from './tab-host.tsx'
import type { TabBackController, TabBackRestore, TabBackSnapshot } from './source/tab-history.ts'

export type TabBackLocationOptions = {
  /** 不在 TabContext 内时显式指定页签 id（例如 WorkbenchShell 的全局对象页签）。 */
  tabId?: string
  controller?: TabBackController
}

/**
 * 页面把自己当前可返回的定位快照登记到所属页签的历史栈。
 * 首次挂载只建立基线；快照 key 变化时上一快照入栈；卸载只注销恢复函数，历史不丢。
 */
export function useTabBackLocation(
  provider: string,
  snapshot: TabBackSnapshot | undefined,
  restore: TabBackRestore,
  options?: TabBackLocationOptions,
): void {
  const scope = useTabBackScope()
  const controller = options?.controller ?? scope?.back
  const tabId = options?.tabId ?? scope?.tabId
  const restoreRef = useRef(restore)
  restoreRef.current = restore

  useEffect(() => {
    if (!controller || !tabId) return
    const handler: TabBackRestore = data => restoreRef.current(data)
    controller.register(tabId, provider, handler)
    return () => controller.unregister(tabId, provider, handler)
  }, [controller, tabId, provider])

  const snapshotKey = snapshot?.key
  const dataRef = useRef(snapshot)
  dataRef.current = snapshot
  useEffect(() => {
    if (!controller || !tabId || !snapshotKey) return
    const current = dataRef.current
    if (!current) return
    controller.sync(tabId, provider, current)
  }, [controller, tabId, provider, snapshotKey, snapshot?.data, snapshot?.label])
}

/**
 * 页签内容第一行最左侧的小返回按钮。
 * 只在 TabContext 内渲染；独立组件/fixture 无上下文中返回 null，不改变原有布局。
 */
export function TabBackButton({ className = '' }: { className?: string }): React.ReactElement | null {
  const scope = useTabBackScope()
  const controller = scope?.back
  const tabId = scope?.tabId
  const subscribe = useCallback((listener: () => void) => (
    controller && tabId ? controller.subscribeBack(tabId, listener) : () => {}
  ), [controller, tabId])
  const snapshot = useSyncExternalStore(
    subscribe,
    () => (controller && tabId ? controller.snapshot(tabId) : ''),
    () => '',
  )
  if (!controller || !tabId) return null
  const parts = snapshot.split(':')
  const available = parts[1] === '1'
  const applying = parts[2] === '1'
  const title = controller.title(tabId)
  return <button
    type="button"
    className={`db-tab-back${className ? ` ${className}` : ''}`}
    aria-label="返回上一页"
    title={title}
    disabled={!available || applying}
    onClick={event => {
      event.preventDefault()
      event.stopPropagation()
      void controller.back(tabId)
    }}
  >
    <ChevronLeft size={15} strokeWidth={1.8} aria-hidden="true" />
  </button>
}