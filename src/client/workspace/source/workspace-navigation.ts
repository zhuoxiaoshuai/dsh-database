import { useCallback, useMemo, useRef, useState } from 'react'
import { closeFallbackId } from './navigation-policy.ts'
import type { ObjectListState } from './object-list.ts'
import {
  backSnapshot as runtimeBackSnapshot,
  backTitle as runtimeBackTitle,
  beginBackTransition as beginRuntimeTransition,
  clearOriginsFor,
  clearPendingBack,
  clearTransitionTimer,
  endBackTransition as endRuntimeTransition,
  finalizeBackTransition,
  newTabBackRuntime,
  popBackEntry,
  registerBackProvider as registerRuntimeBackProvider,
  setPendingBack,
  setTabOrigin,
  syncBackSnapshot as syncRuntimeBackSnapshot,
  unregisterBackProvider as unregisterRuntimeBackProvider,
  type TabBackController,
  type TabBackRestore,
  type TabBackRuntime,
  type TabBackSnapshot,
} from './tab-history.ts'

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
  back: TabBackRuntime
}

function newRuntime(): TabRuntime {
  return { memory: new Map(), usage: new Map(), touched: Date.now(), back: newTabBackRuntime() }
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
  const backListeners = useRef(new Map<string, Set<() => void>>())
  const pendingWaiters = useRef(new Map<number, (consumed: boolean) => void>())

  const notifyBack = useCallback((tabId: string) => {
    const listeners = backListeners.current.get(tabId)
    if (!listeners) return
    for (const listener of [...listeners]) listener()
  }, [])
  const subscribeBack = useCallback((tabId: string, listener: () => void) => {
    let listeners = backListeners.current.get(tabId)
    if (!listeners) {
      listeners = new Set()
      backListeners.current.set(tabId, listeners)
    }
    const current = listeners
    current.add(listener)
    return () => {
      current.delete(listener)
      if (!current.size && backListeners.current.get(tabId) === current) backListeners.current.delete(tabId)
    }
  }, [])
  const resolvePendingWaiter = useCallback((token: number, consumed: boolean) => {
    const resolve = pendingWaiters.current.get(token)
    if (!resolve) return
    pendingWaiters.current.delete(token)
    resolve(consumed)
  }, [])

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
    const removed = new Set<string>()
    for (const id of runtimeMap.current.keys()) {
      if (!ids.has(id)) removed.add(id)
    }
    if (!removed.size) return
    const affected = clearOriginsFor(runtimeMap.current, removed)
    for (const id of removed) runtimeMap.current.delete(id)
    notifyBudget()
    // setTabs 的状态更新器内不直接触发订阅者重渲染；受影响页签下一帧刷新返回态。
    if (affected.length) queueMicrotask(() => { for (const id of affected) notifyBack(id) })
  }, [notifyBack, notifyBudget])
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
  const recordOrigin = useCallback((tabId: string, fromTabId?: string) => {
    const source = fromTabId ?? activeRef.current
    if (!source || !tabId || source === tabId) return
    const target = runtimeFor(tabId)
    if (setTabOrigin(target.back, { tabId: source })) notifyBack(tabId)
  }, [notifyBack, runtimeFor])
  const activateFromPage = useCallback((targetId: string, fromTabId?: string) => {
    if (!targetId) return
    recordOrigin(targetId, fromTabId)
    setActive(targetId)
  }, [recordOrigin, setActive])
  const open = useCallback((item: NavigationItem, options?: { fromTabId?: string }) => {
    const fromTabId = options?.fromTabId ?? activeRef.current
    setTabs(previous => previous.some(tab => tab.id === item.id) ? previous : [...previous, item])
    setActive(item.id)
    recordOrigin(item.id, fromTabId)
  }, [recordOrigin, setActive, setTabs])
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
    const affected = clearOriginsFor(runtimeMap.current, new Set([id]))
    runtimeMap.current.delete(id)
    setTabsState(removed)
    if (activeRef.current === id) {
      activeRef.current = nextActive
      setActiveState(nextActive)
    }
    for (const tabId of affected) notifyBack(tabId)
    notifyBudget()
    notifyDraft()
  }, [notifyBack, notifyBudget, notifyDraft])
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
    const affected = clearOriginsFor(runtimeMap.current, new Set([id]))
    runtimeMap.current.delete(id)
    for (const tabId of affected) notifyBack(tabId)
    notifyBudget()
  }, [notifyBack, notifyBudget])
  const touch = useCallback((id: string) => { runtimeFor(id).touched = Date.now() }, [runtimeFor])
  const currentTabs = useCallback(() => tabsRef.current, [])
  const currentActive = useCallback(() => activeRef.current, [])

  // ---- 页签返回（辅助功能）：独立于 tabs/active 状态，不触发 WorkbenchShell 重渲染 ----
  const backSnapshot = useCallback((tabId: string): string => {
    const runtime = runtimeMap.current.get(tabId)
    return runtime ? runtimeBackSnapshot(runtime.back) : ''
  }, [])
  const backTitle = useCallback((tabId: string): string => {
    const runtime = runtimeMap.current.get(tabId)
    return runtime ? runtimeBackTitle(runtime.back) : '返回上一页'
  }, [])
  const scheduleTransitionFinalize = useCallback((tabId: string, delay: number) => {
    const runtime = runtimeMap.current.get(tabId)
    if (!runtime) return
    clearTransitionTimer(runtime.back)
    runtime.back.transitionTimer = setTimeout(() => {
      runtime.back.transitionTimer = undefined
      if (!runtime.back.closingTransition) return
      if (finalizeBackTransition(runtime.back)) notifyBack(tabId)
    }, delay)
  }, [notifyBack])
  const registerBackProvider = useCallback((tabId: string, provider: string, restore: TabBackRestore) => {
    const runtime = runtimeFor(tabId)
    registerRuntimeBackProvider(runtime.back, provider, restore)
    notifyBack(tabId)
  }, [notifyBack, runtimeFor])
  const unregisterBackProvider = useCallback((tabId: string, provider: string, restore?: TabBackRestore) => {
    const runtime = runtimeMap.current.get(tabId)
    if (!runtime || !runtime.back.providers.has(provider)) return
    unregisterRuntimeBackProvider(runtime.back, provider, restore)
    notifyBack(tabId)
  }, [notifyBack])
  const syncBackSnapshot = useCallback((tabId: string, provider: string, snapshot: TabBackSnapshot) => {
    const runtime = runtimeMap.current.get(tabId)
    if (!runtime) return
    const outcome = syncRuntimeBackSnapshot(runtime.back, provider, snapshot)
    if (outcome.consumed !== undefined) resolvePendingWaiter(outcome.consumed, true)
    if (outcome.changed) notifyBack(tabId)
    if (outcome.scheduledFinalize && runtime.back.closingTransition) scheduleTransitionFinalize(tabId, 0)
  }, [notifyBack, resolvePendingWaiter, scheduleTransitionFinalize])
  const beginTransition = useCallback((tabId: string) => {
    beginRuntimeTransition(runtimeFor(tabId).back)
  }, [runtimeFor])
  const endTransition = useCallback((tabId: string) => {
    const runtime = runtimeMap.current.get(tabId)
    if (!runtime) return
    if (endRuntimeTransition(runtime.back)) scheduleTransitionFinalize(tabId, 160)
  }, [scheduleTransitionFinalize])
  const back = useCallback(async (tabId: string): Promise<boolean> => {
    const runtime = runtimeMap.current.get(tabId)
    if (!runtime) return false
    const state = runtime.back
    if (state.applying) return false
    while (true) {
      while (state.history.length) {
        const entry = state.history[state.history.length - 1]
        const provider = state.providers.get(entry.provider)
        if (!provider) {
          popBackEntry(state)
          notifyBack(tabId)
          continue
        }
        popBackEntry(state)
        const { token } = setPendingBack(state, entry.provider, entry.key)
        notifyBack(tabId)
        let waiterResolve: ((consumed: boolean) => void) | undefined
        const waiter = new Promise<boolean>(resolve => {
          waiterResolve = resolve
          pendingWaiters.current.set(token, resolve)
        })
        let result: boolean | void
        try {
          result = await provider.restore(entry.data)
        } catch {
          result = false
        }
        if (result === false) {
          pendingWaiters.current.delete(token)
          waiterResolve?.(false)
          clearPendingBack(state, token)
          notifyBack(tabId)
          continue
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        const consumed = await Promise.race([
          waiter,
          new Promise<boolean>(resolve => {
            timer = setTimeout(() => resolve(false), 300)
          }),
        ])
        if (timer !== undefined) clearTimeout(timer)
        pendingWaiters.current.delete(token)
        if (!consumed) {
          clearPendingBack(state, token)
          notifyBack(tabId)
        }
        return true
      }
      const origin = state.origin
      if (!origin) return false
      const exists = tabsRef.current.some(tab => tab.id === origin.tabId)
      setTabOrigin(state, undefined)
      notifyBack(tabId)
      if (!exists) return false
      setActive(origin.tabId)
      return true
    }
  }, [notifyBack, setActive])

  const backController = useMemo<TabBackController>(() => ({
    back,
    subscribeBack,
    snapshot: backSnapshot,
    title: backTitle,
    register: registerBackProvider,
    unregister: unregisterBackProvider,
    sync: syncBackSnapshot,
    beginTransition,
    endTransition,
  }), [back, backSnapshot, backTitle, beginTransition, endTransition, registerBackProvider, subscribeBack, syncBackSnapshot, unregisterBackProvider])

  return {
    tabs, setTabs, active, setActive, open, ensure, close, patchTab,
    runtimeFor, runtimeMap, readDraft, writeDraft, registerSaveHandle,
    subscribeBudget, subscribeDrafts, notifyBudget, releaseRuntime, touch,
    notifyStatus, subscribeStatus, currentTabs, currentActive,
    activateFromPage, recordOrigin, back, backController,
  }
}

export type WorkspaceNavigation = ReturnType<typeof useWorkspaceNavigation>