import { useCallback, useRef, useState } from 'react'
import { closeFallbackId } from './navigation-policy.ts'
import type { ObjectListState } from './object-list.ts'

/** 页签结构记录：只放轻量元数据；草稿、结果、选区、保存句柄都在 tab runtime。 */
export type NavigationItem = {
  id: string
  kind?: string
  name?: string
  label?: string
  title?: string
  ownerConnectionId?: string
  target?: { connectionId: string; schema: string }
  sequence?: number
  dirty?: boolean
  binding?: { entryId: string; version: number; title: string }
  bindingConnectionId?: string
  savedExperience?: boolean
  contentEpoch?: number
  state?: { lists?: Record<string, ObjectListState> }
  // 对象 / Kafka 详情 / Nacos 页签的轻量定位字段（不放大正文或结果）。
  schema?: string
  objectKind?: string
  sub?: string
  namespaceId?: string
  group?: string
  dataId?: string
  serviceName?: string
  create?: boolean
}

export type TabUsageEntry = { bytes: number; pending: boolean; dirty: boolean }
export type TabRuntime = {
  memory: Map<string, unknown>
  draft?: string
  saveHandle?: () => Promise<boolean>
  usage: Map<string, TabUsageEntry>
  touched: number
}

function newRuntime(): TabRuntime {
  return { memory: new Map(), usage: new Map(), touched: Date.now() }
}

/**
 * 工作台页签唯一 store：页签是独立个体，只绑定 connectionId；连接对象、缓存、导航快照都不进 tab。
 * 无 configs / configure / initialize，默认页签由纯选择器补齐，关闭即删除。
 */
export function useWorkspaceNavigation() {
  const [tabs, setTabsState] = useState<NavigationItem[]>([])
  const [active, setActiveState] = useState('')
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const activeRef = useRef(active)
  activeRef.current = active
  const runtimeMap = useRef(new Map<string, TabRuntime>())
  const budgetListeners = useRef(new Set<() => void>())
  const draftListeners = useRef(new Set<() => void>())
  const statusListeners = useRef(new Set<() => void>())

  const runtimeFor = useCallback((id: string): TabRuntime => {
    let runtime = runtimeMap.current.get(id)
    if (!runtime) {
      runtime = newRuntime()
      runtimeMap.current.set(id, runtime)
    }
    return runtime
  }, [])
  const notifyBudget = useCallback(() => {
    for (const listener of budgetListeners.current) listener()
  }, [])
  const notifyDraft = useCallback(() => {
    for (const listener of draftListeners.current) listener()
  }, [])
  const notifyStatus = useCallback(() => {
    for (const listener of statusListeners.current) listener()
  }, [])
  const subscribeStatus = useCallback((listener: () => void) => {
    statusListeners.current.add(listener)
    return () => { statusListeners.current.delete(listener) }
  }, [])
  const prune = useCallback((next: NavigationItem[]) => {
    const ids = new Set(next.map(tab => tab.id))
    let changed = false
    for (const id of runtimeMap.current.keys()) {
      if (!ids.has(id)) {
        runtimeMap.current.delete(id)
        changed = true
      }
    }
    if (changed) notifyBudget()
  }, [notifyBudget])
  const setTabs = useCallback((value: React.SetStateAction<NavigationItem[]>) => {
    setTabsState(previous => {
      const next = typeof value === 'function' ? (value as (old: NavigationItem[]) => NavigationItem[])(previous) : value
      tabsRef.current = next
      prune(next)
      return next
    })
  }, [prune])
  const setActive = useCallback((value: React.SetStateAction<string>) => {
    setActiveState(previous => {
      const next = typeof value === 'function' ? (value as (old: string) => string)(previous) : value
      activeRef.current = next
      if (next) runtimeFor(next)
      return next
    })
  }, [runtimeFor])
  const open = useCallback((item: NavigationItem) => {
    setTabs(previous => previous.some(tab => tab.id === item.id) ? previous : [...previous, item])
    setActive(item.id)
  }, [setActive, setTabs])
  /** 只补缺：存在即保留，不激活、不改顺序。 */
  const ensure = useCallback((item: NavigationItem) => {
    setTabs(previous => previous.some(tab => tab.id === item.id) ? previous : [...previous, item])
  }, [setTabs])
  /** 关闭即彻底删除：tab record、runtime、草稿、保存句柄、结果内存一起清空，不保留恢复副本。 */
  const close = useCallback((id: string) => {
    const current = tabsRef.current
    if (!current.some(tab => tab.id === id)) return
    const nextActive = closeFallbackId(current, id, 'object-list')
    const removed = current.filter(tab => tab.id !== id)
    tabsRef.current = removed
    runtimeMap.current.delete(id)
    setTabsState(removed)
    if (activeRef.current === id) {
      activeRef.current = nextActive
      setActiveState(nextActive)
    }
    notifyBudget()
    notifyDraft()
  }, [notifyBudget, notifyDraft])
  const patchTab = useCallback((id: string, patch: Partial<NavigationItem> | ((tab: NavigationItem) => NavigationItem)) => {
    setTabs(previous => {
      let changed = false
      const next = previous.map(tab => {
        if (tab.id !== id) return tab
        const row = typeof patch === 'function' ? patch(tab) : { ...tab, ...patch }
        if (row !== tab) changed = true
        return row
      })
      return changed ? next : previous
    })
  }, [setTabs])
  const readDraft = useCallback((id: string): string => runtimeMap.current.get(id)?.draft || '', [])
  const writeDraft = useCallback((id: string, text: string) => {
    const runtime = runtimeFor(id)
    if (runtime.draft === text) return
    runtime.draft = text
    notifyDraft()
  }, [notifyDraft, runtimeFor])
  const registerSaveHandle = useCallback((id: string, handler?: () => Promise<boolean>) => {
    const runtime = runtimeFor(id)
    if (handler) runtime.saveHandle = handler
    else delete runtime.saveHandle
  }, [runtimeFor])
  const subscribeBudget = useCallback((listener: () => void) => {
    budgetListeners.current.add(listener)
    return () => { budgetListeners.current.delete(listener) }
  }, [])
  const subscribeDrafts = useCallback((listener: () => void) => {
    draftListeners.current.add(listener)
    return () => { draftListeners.current.delete(listener) }
  }, [])
  const releaseRuntime = useCallback((id: string) => {
    runtimeMap.current.delete(id)
    notifyBudget()
  }, [notifyBudget])
  const touch = useCallback((id: string) => { runtimeFor(id).touched = Date.now() }, [runtimeFor])
  const currentTabs = useCallback(() => tabsRef.current, [])
  const currentActive = useCallback(() => activeRef.current, [])
  return {
    tabs, setTabs, active, setActive, open, ensure, close, patchTab,
    runtimeFor, runtimeMap, readDraft, writeDraft, registerSaveHandle,
    subscribeBudget, subscribeDrafts, notifyBudget, releaseRuntime, touch,
    notifyStatus, subscribeStatus, currentTabs, currentActive,
  }
}

export type WorkspaceNavigation = ReturnType<typeof useWorkspaceNavigation>