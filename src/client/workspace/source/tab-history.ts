/**
 * 页签内返回历史的纯状态机：每个页签独立栈，provider 只存轻量定位快照和当前挂载的恢复函数。
 * 不依赖 React/DOM，便于直接单测；撤销 provider 不会丢历史（冷卸载后重挂仍可继续返回）。
 */

export type TabBackSnapshot = { key: string; data: unknown; label?: string }
export type TabBackEntry = { provider: string; key: string; data: unknown; label?: string }
export type TabBackOrigin = { tabId: string; label?: string }
export type TabBackRestore = (data: unknown) => boolean | void | Promise<boolean | void>

/** 传入 TabContext / 页面 hook 的稳定控制器（全部方法来自 useCallback，不随渲染变化）。 */
export type TabBackController = {
  back(tabId: string): Promise<boolean>
  subscribeBack(tabId: string, listener: () => void): () => void
  snapshot(tabId: string): string
  title(tabId: string): string
  register(tabId: string, provider: string, restore: TabBackRestore): void
  unregister(tabId: string, provider: string, restore?: TabBackRestore): void
  sync(tabId: string, provider: string, snapshot: TabBackSnapshot): void
  beginTransition(tabId: string): void
  endTransition(tabId: string): void
}

export type TabBackProviderRecord = {
  restore: TabBackRestore
  last?: TabBackSnapshot
  seq: number
}

export type TabBackRuntime = {
  history: TabBackEntry[]
  providers: Map<string, TabBackProviderRecord>
  pending?: { provider: string; key: string; token: number }
  applying: boolean
  origin?: TabBackOrigin
  /** 任意返回状态变化都递增，供 useSyncExternalStore 快照与标题刷新。 */
  version: number
  /** 页面切换事务：异步多步动作期间的中间快照不压栈，结束时按变化顺序合并成一条历史。 */
  transitions: number
  closingTransition: boolean
  transitionBefore?: Map<string, TabBackSnapshot | undefined>
  transitionOrder?: string[]
  transitionTimer?: ReturnType<typeof setTimeout>
  seq: number
  nextToken: number
}

export function newTabBackRuntime(): TabBackRuntime {
  return {
    history: [],
    providers: new Map(),
    applying: false,
    version: 0,
    transitions: 0,
    closingTransition: false,
    seq: 0,
    nextToken: 1,
  }
}

/** 稳定序列化：对象 key 排序，忽略 undefined 字段的键顺序差异。 */
export function stableLocationKey(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined'
  if (Array.isArray(value)) return `[${value.map(item => stableLocationKey(item)).join(',')}]`
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).filter(key => record[key] !== undefined).sort()
  return `{${keys.map(key => `${JSON.stringify(key)}:${stableLocationKey(record[key])}`).join(',')}}`
}

export function entryFromSnapshot(provider: string, snapshot: TabBackSnapshot): TabBackEntry {
  return { provider, key: snapshot.key, data: snapshot.data, label: snapshot.label }
}

function touch(runtime: TabBackRuntime): void {
  runtime.version += 1
}

/** 压入一项；只做相邻同 provider + key 去重，不设长度上限。 */
export function pushBackEntry(runtime: TabBackRuntime, entry: TabBackEntry): boolean {
  const top = runtime.history[runtime.history.length - 1]
  if (top && top.provider === entry.provider && top.key === entry.key) {
    // 同一页面仅选中项/label 更新时静默刷新快照数据，不新增历史。
    runtime.history[runtime.history.length - 1] = entry
    return false
  }
  runtime.history.push(entry)
  touch(runtime)
  return true
}

export function registerBackProvider(runtime: TabBackRuntime, provider: string, restore: TabBackRestore): void {
  const existing = runtime.providers.get(provider)
  if (existing) {
    existing.restore = restore
  } else {
    runtime.providers.set(provider, { restore, seq: 0 })
  }
  touch(runtime)
}

export function unregisterBackProvider(runtime: TabBackRuntime, provider: string, restore?: TabBackRestore): void {
  const existing = runtime.providers.get(provider)
  if (!existing) return
  if (restore && existing.restore !== restore) return
  runtime.providers.delete(provider)
  touch(runtime)
}

export function clearTransitionTimer(runtime: TabBackRuntime): void {
  if (runtime.transitionTimer !== undefined) {
    clearTimeout(runtime.transitionTimer)
    runtime.transitionTimer = undefined
  }
}

/** 开始页面切换事务；嵌套调用只增加深度。 */
export function beginBackTransition(runtime: TabBackRuntime): void {
  if (runtime.transitions === 0) {
    clearTransitionTimer(runtime)
    runtime.transitionBefore = new Map()
    runtime.transitionOrder = []
    for (const [provider, record] of runtime.providers) {
      runtime.transitionBefore.set(provider, record.last ? { ...record.last } : undefined)
    }
    runtime.closingTransition = false
  }
  runtime.transitions += 1
}

export function finalizeBackTransition(runtime: TabBackRuntime): boolean {
  clearTransitionTimer(runtime)
  const before = runtime.transitionBefore
  const order = runtime.transitionOrder
  runtime.transitionBefore = undefined
  runtime.transitionOrder = undefined
  runtime.closingTransition = false
  if (!before) return false
  let changed = false
  for (const provider of order || []) {
    const previous = before.get(provider)
    const current = runtime.providers.get(provider)?.last
    if (previous && current && previous.key !== current.key) {
      // 按变化发生顺序压入：最后一个变化的 provider 会后进先出，优先被返回。
      const top = runtime.history[runtime.history.length - 1]
      const entry = entryFromSnapshot(provider, previous)
      if (!(top && top.provider === entry.provider && top.key === entry.key)) {
        runtime.history.push(entry)
        changed = true
      }
    }
  }
  if (changed) touch(runtime)
  return changed
}

/** 结束事务；把收尾交给调用方在下一次 React 提交后调度，避免把旧中间态写进历史。 */
export function endBackTransition(runtime: TabBackRuntime): boolean {
  if (runtime.transitions === 0) return false
  runtime.transitions -= 1
  if (runtime.transitions > 0) return false
  runtime.closingTransition = true
  return true
}

export type SyncOutcome = { changed: boolean; consumed?: number; scheduledFinalize?: boolean }

export function setPendingBack(runtime: TabBackRuntime, provider: string, key: string): { token: number } {
  const token = runtime.nextToken++
  runtime.pending = { provider, key, token }
  runtime.applying = true
  touch(runtime)
  return { token }
}

export function clearPendingBack(runtime: TabBackRuntime, token?: number): boolean {
  if (!runtime.pending) {
    if (runtime.applying) { runtime.applying = false; touch(runtime); return true }
    return false
  }
  if (token !== undefined && runtime.pending.token !== token) return false
  runtime.pending = undefined
  runtime.applying = false
  touch(runtime)
  return true
}

/**
 * 页面注册当前定位快照。首次挂载只建立 baseline，不压栈；key 变化时把上一快照压栈。
 * 事务期间、closing 阶段、pending 恢复期间都只更新基线与 pending，不产生垃圾历史。
 */
export function syncBackSnapshot(
  runtime: TabBackRuntime,
  provider: string,
  snapshot: TabBackSnapshot,
): SyncOutcome {
  const record = runtime.providers.get(provider)
  if (!record) return { changed: false }
  const previous = record.last
  if (previous && previous.key === snapshot.key) {
    // 同页面内仅数据/label 变化（如选中行、筛选）静默刷新，不新增历史。
    const nextLabel = snapshot.label
    const changedLabel = previous.label !== nextLabel
    record.last = { ...previous, data: snapshot.data, label: nextLabel }
    if (runtime.pending?.provider === provider && runtime.pending.key === snapshot.key) {
      const token = runtime.pending.token
      runtime.pending = undefined
      runtime.applying = false
      touch(runtime)
      return { changed: true, consumed: token }
    }
    if (runtime.closingTransition) {
      if (runtime.transitionOrder && !runtime.transitionOrder.includes(provider)) runtime.transitionOrder.push(provider)
      return { changed: changedLabel, scheduledFinalize: true }
    }
    return { changed: changedLabel }
  }
  record.seq = ++runtime.seq
  record.last = { ...snapshot }
  if (runtime.transitions > 0) {
    if (runtime.transitionOrder && !runtime.transitionOrder.includes(provider)) runtime.transitionOrder.push(provider)
    return { changed: false }
  }
  if (runtime.closingTransition) {
    if (runtime.transitionOrder && !runtime.transitionOrder.includes(provider)) runtime.transitionOrder.push(provider)
    return { changed: false, scheduledFinalize: true }
  }
  // pending 恢复期间：只更新当前基线；到达目标 key 时消费 pending，不产生历史。
  if (runtime.pending) {
    if (runtime.pending.provider === provider && runtime.pending.key === snapshot.key) {
      const token = runtime.pending.token
      runtime.pending = undefined
      runtime.applying = false
      touch(runtime)
      return { changed: true, consumed: token }
    }
    return { changed: false }
  }
  let changed = false
  if (previous && previous.key !== snapshot.key) {
    const top = runtime.history[runtime.history.length - 1]
    const entry = entryFromSnapshot(provider, previous)
    if (!(top && top.provider === provider && top.key === entry.key)) {
      runtime.history.push(entry)
      changed = true
    }
  }
  if (changed) touch(runtime)
  return { changed }
}

export function popBackEntry(runtime: TabBackRuntime): TabBackEntry | undefined {
  const entry = runtime.history.pop()
  if (entry) {
    // 弹栈后如果新的栈顶与刚弹出的内容重复（例如同页静默更新），继续去掉无效重复项。
    touch(runtime)
  }
  return entry
}

/** 可用 = 栈中有当前仍挂载 handler 的项，或存在有效来源页签。 */
export function canGoBack(runtime: TabBackRuntime): boolean {
  if (runtime.applying) return false
  for (const entry of runtime.history) if (runtime.providers.has(entry.provider)) return true
  return !!runtime.origin?.tabId
}

export function backTitle(runtime: TabBackRuntime): string {
  for (let i = runtime.history.length - 1; i >= 0; i -= 1) {
    const entry = runtime.history[i]
    if (!runtime.providers.has(entry.provider)) continue
    if (entry.label) return `返回：${entry.label}`
    break
  }
  return runtime.origin?.label ? `返回：${runtime.origin.label}` : '返回上一页'
}

export function backSnapshot(runtime: TabBackRuntime): string {
  return `${runtime.version}:${canGoBack(runtime) ? 1 : 0}:${runtime.applying ? 1 : 0}`
}

export function setTabOrigin(runtime: TabBackRuntime, origin: TabBackOrigin | undefined): boolean {
  if (origin?.tabId) {
    if (runtime.origin?.tabId === origin.tabId && runtime.origin.label === origin.label) return false
    runtime.origin = { ...origin }
  } else {
    if (!runtime.origin) return false
    runtime.origin = undefined
  }
  touch(runtime)
  return true
}

/** 清理其他页签指向被删除页签的 origin，返回受影响的页签 id。 */
export function clearOriginsFor(runtimeMap: Map<string, { back: TabBackRuntime }>, removedIds: Set<string>): string[] {
  const affected: string[] = []
  for (const [id, runtime] of runtimeMap) {
    if (!runtime.back.origin) continue
    if (removedIds.has(runtime.back.origin.tabId)) {
      runtime.back.origin = undefined
      touch(runtime.back)
      affected.push(id)
    }
  }
  return affected
}