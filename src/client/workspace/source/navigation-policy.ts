/**
 * 共享页签的纯函数策略：默认项合并、active 校正、关闭后的回退落点。
 * 不依赖 React，便于用表驱动测试覆盖「关闭后不复活」「不串到别的源」等回归。
 */
export type NavigationTab = { id: string; kind?: string; ownerConnectionId?: string; target?: { connectionId?: string } }

/** 连接首次被访问时的默认页签（全局对象列表 + 非 Nacos 的连接级 AI）；关闭过的页签由调用方禁止重复 ensure。 */
export function connectionDefaultTabs<T extends NavigationTab>(previous: readonly T[], options: {
  connectionId: string
  family: string
  homeId: string
  homeKind?: string
  aiId: string
}): T[] {
  const isNacos = options.family === 'nacos'
  let changed = false
  let next = [...previous]
  if (isNacos && next.some(tab => tab.id === options.aiId)) {
    next = next.filter(tab => tab.id !== options.aiId)
    changed = true
  }
  if (!next.some(tab => tab.id === options.homeId)) {
    next = [...next, { id: options.homeId, kind: options.homeKind } as T]
    changed = true
  }
  if (!isNacos && !next.some(tab => tab.id === options.aiId)) {
    next = [...next, { id: options.aiId, kind: 'ai', ownerConnectionId: options.connectionId } as T]
    changed = true
  }
  return changed ? next : previous as T[]
}

/**
 * 页签条可见项：查询/SQL 页签跨连接常驻；对象/Nacos 等归属页签只跟当前浏览连接，
 * 或其所属连接已被删除（保留提示与关闭入口）。全局对象列表与 AI 由壳层单独钉在条头。
 */
export function selectStripTabs<T extends NavigationTab, R>(tabs: readonly T[], options: {
  browsingConnectionId: string
  knownConnectionIds: ReadonlySet<string>
  excludeKinds: ReadonlySet<string>
  describe(tab: T): R | undefined
}): R[] {
  const result: R[] = []
  for (const tab of tabs) {
    if (tab.kind && options.excludeKinds.has(tab.kind)) continue
    if (tab.kind === 'sql' || tab.kind === 'query') {
      const described = options.describe(tab)
      if (described !== undefined) result.push(described)
      continue
    }
    const owner = tabConnectionId(tab)
    if (owner !== options.browsingConnectionId && !(owner && !options.knownConnectionIds.has(owner))) continue
    const described = options.describe(tab)
    if (described !== undefined) result.push(described)
  }
  return result
}

/**
 * 合并默认页签：只追加缺失项，绝不覆盖、删除或重排已有页签。
 * 没有缺失时返回原数组引用，调用方的 effect 依赖因此保持稳定——
 * 关闭页签后的重渲染不会再触发补回，避免「关了立刻复活」。
 */
export function mergeDefaultTabs<T extends { id: string }>(previous: T[], defaults: readonly T[]): T[] {
  const missing = defaults.filter(item => !previous.some(tab => tab.id === item.id))
  return missing.length ? [...previous, ...missing] : previous
}

/** active 校正：当前页签属于本源（有归属或就是本源默认项）时保持不变，否则落回本源默认页签。 */
export function correctActiveTab(params: {
  current: string
  tabs: readonly NavigationTab[]
  ownIds: ReadonlySet<string>
  initialActive: string
  ownerConnectionId: string
}): string {
  const { current, tabs, ownIds, initialActive, ownerConnectionId } = params
  const tab = tabs.find(item => item.id === current)
  if (tab?.ownerConnectionId === ownerConnectionId) return current
  if (ownIds.has(current)) return current
  if (initialActive && ownIds.has(initialActive)) return initialActive
  return ownIds.values().next().value ?? current
}

/**
 * 关闭页签后的回退落点：只在本源剩余页签里找末位，绝不落到别的源。
 * 关闭项带 owner 时按 owner 分组；无主页签按「无主」分组。
 * AI 是常驻页签、不是工作现场：不让它当落点，否则关掉同源最后一个页签会跳到 AI。
 */
export function closeFallbackId(tabs: readonly NavigationTab[], closingId: string, fallback: string): string {
  const closing = tabs.find(tab => tab.id === closingId)
  const remaining = tabs.filter(tab => tab.id !== closingId)
  const owner = closing?.ownerConnectionId
  const sameOwner = remaining.filter(tab => owner ? tab.ownerConnectionId === owner : !tab.ownerConnectionId)
  const service = sameOwner.filter(tab => tab.kind !== 'ai')
  return service.at(-1)?.id ?? fallback
}

/** 页签的执行目标归属 id：SQL 查询优先 target.connectionId，其它页签用 ownerConnectionId。 */
export function tabConnectionId(tab: { ownerConnectionId?: string; target?: { connectionId?: string } }): string {
  return tab.target?.connectionId || tab.ownerConnectionId || ''
}

/**
 * 「插入到 SQL」目标选择（P2）：同连接的 active SQL 优先，其次该连接最后一个 SQL 页签；
 * 绝不改写其它连接的页签。选不到返回 undefined，由调用方在目标连接上新开页签。
 */
export function selectSqlInsertTarget<T extends { id: string; kind?: string; ownerConnectionId?: string; target?: { connectionId?: string; schema?: string } }>(
  tabs: readonly T[], connectionId: string, activeId?: string,
): T | undefined {
  const sql = tabs.filter(tab => tab.kind === 'sql' && tabConnectionId(tab) === connectionId)
  const active = activeId ? sql.find(tab => tab.id === activeId) : undefined
  return active || sql.at(-1)
}

/**
 * 挂载预算淘汰选择（第 3.7 节）：active 与 warm（dirty/运行中/待保存）永不淘汰；
 * 只按最久未访问顺序选择隐藏 cold 页签，直到挂载数 ≤ maxMounted 且结果字节 ≤ maxBytes。
 */
export function selectTabEvictions(params: {
  tabs: readonly (NavigationTab & { id: string; dirty?: boolean })[]
  activeId: string
  mountedIds: ReadonlySet<string>
  usage: ReadonlyMap<string, { bytes: number; pending: boolean; dirty: boolean }[]>
  touched: ReadonlyMap<string, number>
  maxMounted: number
  maxBytes: number
}): string[] {
  const { tabs, activeId, mountedIds, usage, touched, maxMounted, maxBytes } = params
  const byteTotal = (id: string) => (usage.get(id) || []).reduce((sum, item) => sum + item.bytes, 0)
  const warm = (tab: NavigationTab & { id: string; dirty?: boolean }) => {
    const used = usage.get(tab.id) || []
    return tab.id === activeId || !!tab.dirty || !!used.some(item => item.pending || item.dirty)
  }
  let bytes = [...mountedIds].reduce((sum, id) => sum + byteTotal(id), 0)
  let mounted = mountedIds.size
  const evicted: string[] = []
  const candidates = tabs.filter(tab => mountedIds.has(tab.id) && !warm(tab))
    .sort((a, b) => (touched.get(a.id) || 0) - (touched.get(b.id) || 0))
  for (const tab of candidates) {
    if (mounted <= maxMounted && bytes <= maxBytes) break
    mounted -= 1
    bytes -= byteTotal(tab.id)
    evicted.push(tab.id)
  }
  return evicted
}

/** 查询保存只覆盖查询条目。表格改动必须由用户自行提交或明确放弃。 */
export function tabCloseMode(
  tab: { kind?: string; dirty?: boolean; gridDirty?: boolean; binding?: unknown },
  draft: string,
  canSave: boolean,
): 'close' | 'guard' | 'grid' | 'discard' | 'save' {
  if (tab.kind === 'sql' && tab.gridDirty) return 'grid'
  if (tab.kind === 'sql' && !tab.binding) return draft.trim() ? 'discard' : 'close'
  if (!tab.dirty) return 'close'
  if (tab.kind === 'object') return 'guard'
  if (tab.kind === 'query' || tab.kind === 'sql') {
    if (!tab.binding) return 'close'
    return canSave ? 'save' : 'discard'
  }
  return 'discard'
}
