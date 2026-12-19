import React, { createContext, memo, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { selectTabEvictions } from './source/navigation-policy.ts'
import type { TabBackController } from './source/tab-history.ts'
import type { NavigationItem, TabRuntime, WorkspaceNavigation } from './source/workspace-navigation.ts'

/** 第 3.7 节保留预算：全工作台最多 20 个挂载页签、32MB 展示数据；active/warm 钉住不淘汰。 */
export const TAB_MOUNT_LIMIT = 20
export const TAB_RESULT_BYTES = 32 * 1024 * 1024

type TabScope = { runtime: TabRuntime; visible: boolean; notifyBudget: () => void; tabId: string; back?: TabBackController }
const TabContext = createContext<TabScope | undefined>(undefined)

/** 页签返回组件读取的上下文：只暴露稳定控制器，不把整个 navigation 对象放进 memo 依赖。 */
export function useTabBackScope(): TabScope | undefined {
  return useContext(TabContext)
}

/** 页签级可见性：TabSlot 传入，隐藏页签的后台请求据此暂停。 */
export function useTabVisible(): boolean {
  return useContext(TabContext)?.visible ?? true
}

export function useForgetTabMemory() {
  const scope = useContext(TabContext)
  return (key: string) => scope?.runtime.memory.delete(key)
}

export function useTabMemory<T>(key: string): { value: T | undefined; save(value: T): void } {
  const scope = useContext(TabContext)
  return {
    value: scope?.runtime.memory.get(key) as T | undefined,
    save: value => scope?.runtime.memory.set(key, value),
  }
}

/** 只统计展示载荷；草稿/运行中/脏态独立钉住页签。 */
export function useTabUsage(value: unknown, pending = false, dirty = false): void {
  const scope = useContext(TabContext)
  const id = useId()
  const bytes = useMemo(() => {
    try { return new TextEncoder().encode(JSON.stringify(value)).byteLength } catch { return 0 }
  }, [value])
  useEffect(() => {
    if (!scope) return
    const runtime = scope.runtime
    const previous = runtime.usage.get(id)
    if (!previous || previous.bytes !== bytes || previous.pending !== pending || previous.dirty !== dirty) {
      runtime.usage.set(id, { bytes, pending, dirty })
      scope.notifyBudget()
    }
  }, [scope, id, bytes, pending, dirty])
  useEffect(() => () => {
    if (!scope) return
    scope.runtime.usage.delete(id)
    scope.notifyBudget()
  }, [scope, id])
}

class TabErrorBoundaryImpl {
  static getDerivedStateFromError(error: Error) { return { error } }
  state: { error?: Error } = {}
  props: { children: React.ReactNode; resetKey?: string }
  constructor(props: { children: React.ReactNode; resetKey?: string }) { this.props = props }
  setState(next: { error?: Error }) {
    const updater = (this as unknown as { updater?: { enqueueSetState?(instance: unknown, state: unknown): void } }).updater
    if (updater?.enqueueSetState) updater.enqueueSetState(this, next)
    else this.state = { ...this.state, ...next }
  }
  componentDidUpdate(previous: { resetKey?: string }) {
    if (previous.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: undefined })
  }
  render() {
    if (!this.state.error) return this.props.children
    return <div className="db-info-note" role="alert" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8, padding: 16 }}>
      <div>此页签渲染出错：{this.state.error.message}</div>
      <button type="button" className="db-text-button" onClick={() => this.setState({ error: undefined })}>重新加载此页签</button>
    </div>
  }
}
;(TabErrorBoundaryImpl.prototype as unknown as { isReactComponent?: object }).isReactComponent = {}
export const TabErrorBoundary = TabErrorBoundaryImpl as unknown as React.ComponentClass<{ children: React.ReactNode; resetKey?: string }, { error?: Error }>

function TabSlotView({ tab, visible, runtime, notifyBudget, back, rendererRef }: { tab: NavigationItem; visible: boolean; runtime: TabRuntime; notifyBudget: () => void; back?: TabBackController; revision?: unknown; rendererRef: React.MutableRefObject<(tab: NavigationItem, active: boolean) => React.ReactNode> }) {
  const scope = useMemo(() => ({ runtime, visible, notifyBudget, tabId: tab.id, back }), [runtime, visible, notifyBudget, tab.id, back])
  return <TabContext.Provider value={scope}>
    <div hidden={!visible} className="db-tab-slot">
      <TabErrorBoundary resetKey={`${tab.id}:${tab.kind || ''}`}>{rendererRef.current(tab, visible)}</TabErrorBoundary>
    </div>
  </TabContext.Provider>
}
const TabSlot = memo(TabSlotView, (previous, next) => previous.tab === next.tab && previous.visible === next.visible && previous.runtime === next.runtime && previous.notifyBudget === next.notifyBudget && previous.back === next.back && previous.revision === next.revision)

/**
 * 页签唯一挂载入口：每个页签一个独立 TabSlot（不是连接 pane）。
 * 预算内隐藏页签保持挂载（切换零重建）；仅在超过 20 项/32MB 时按 LRU 卸载最久 cold，
 * active 与 warm（脏/运行中）永不淘汰。被卸载的 cold 页签保留 runtime，切回立即重挂恢复草稿与缓存。
 */
export function TabHost({ tabs, active, navigation, revision, renderTab }: {
  tabs: readonly NavigationItem[]
  active: string
  navigation: WorkspaceNavigation
  /** 连接/目录等共享输入变化时递增；切换 active 不改它，因此隐藏页签不会跟着重渲染。 */
  revision?: unknown | ((tab: NavigationItem) => unknown)
  renderTab(tab: NavigationItem, active: boolean): React.ReactNode
}) {
  const rendererRef = useRef(renderTab)
  rendererRef.current = renderTab
  const [mounted, setMounted] = useState<Set<string>>(() => {
    const initial = new Set<string>()
    if (active) initial.add(active)
    for (const tab of tabs) {
      if (initial.size >= TAB_MOUNT_LIMIT) break
      initial.add(tab.id)
    }
    return initial
  })
  const [, force] = useState(0)
  const seen = useRef(new Set(tabs.map(tab => tab.id)))
  useEffect(() => navigation.subscribeBudget(() => force(value => value + 1)), [navigation.subscribeBudget])
  // 新出现的页签只挂一次；曾被淘汰的 cold 页签不会因为其它页签更新而被误挂回来。
  useEffect(() => {
    const nextIds = tabs.map(tab => tab.id)
    const known = seen.current
    const added = nextIds.filter(id => !known.has(id))
    const currentIds = new Set(nextIds)
    for (const id of nextIds) known.add(id)
    for (const id of [...known]) if (!currentIds.has(id)) known.delete(id)
    setMounted(previous => {
      let changed = false
      const next = new Set(previous)
      for (const id of [...next]) if (!currentIds.has(id)) { next.delete(id); changed = true }
      const ordered = active && added.includes(active) ? [active, ...added.filter(id => id !== active)] : added
      for (const id of ordered) {
        if (next.has(id)) continue
        if (id !== active && next.size >= TAB_MOUNT_LIMIT) continue
        next.add(id)
        changed = true
      }
      if (active && currentIds.has(active) && !next.has(active)) { next.add(active); changed = true }
      return changed ? next : previous
    })
  }, [tabs, active])
  useEffect(() => {
    if (!active) return
    navigation.touch(active)
    setMounted(previous => previous.has(active) ? previous : new Set(previous).add(active))
  }, [active, navigation])
  // 预算淘汰只在挂载/用量变化后后台执行，不在页签切换事件里同步做重活。
  useEffect(() => {
    const usage = new Map<string, { bytes: number; pending: boolean; dirty: boolean }[]>()
    const touched = new Map<string, number>()
    const warmIds = new Set<string>()
    for (const [id, runtime] of navigation.runtimeMap.current) {
      usage.set(id, [...runtime.usage.values()])
      touched.set(id, runtime.touched)
      if (runtime.saveHandle) warmIds.add(id)
    }
    const ids = new Set(mounted)
    if (active) ids.add(active)
    const evict = selectTabEvictions({
      tabs: tabs as NavigationItem[],
      activeId: active,
      mountedIds: ids,
      usage,
      touched,
      warmIds,
      maxMounted: TAB_MOUNT_LIMIT,
      maxBytes: TAB_RESULT_BYTES,
    })
    if (!evict.length) return
    setMounted(previous => {
      const next = new Set(previous)
      let changed = false
      for (const id of evict) if (id !== active && next.delete(id)) changed = true
      return changed ? next : previous
    })
  })
  const visibleIds = new Set(mounted)
  if (active) visibleIds.add(active)
  const notifyBudget = navigation.notifyBudget
  const back = navigation.backController
  return <div className="db-tab-host">
    {tabs.filter(tab => visibleIds.has(tab.id)).map(tab => <TabSlot key={tab.id} tab={tab} visible={tab.id === active}
      runtime={navigation.runtimeFor(tab.id)} notifyBudget={notifyBudget} back={back} rendererRef={rendererRef}
      revision={typeof revision === 'function' ? revision(tab) : revision}/>)}
  </div>
}