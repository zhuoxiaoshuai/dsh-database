/** 只记录打开当前页签的来源。页内操作与手动切换不产生历史。 */
export type TabBackOrigin = { tabId: string; label?: string }
export type TabBackRuntime = { origin?: TabBackOrigin }
export type TabBackController = {
  back(tabId: string): boolean
  subscribeBack(tabId: string, listener: () => void): () => void
  snapshot(tabId: string): TabBackOrigin | undefined
}

export function newTabBackRuntime(): TabBackRuntime {
  return {}
}

export function setTabOrigin(runtime: TabBackRuntime, origin: TabBackOrigin | undefined): boolean {
  if (origin?.tabId) {
    if (runtime.origin?.tabId === origin.tabId && runtime.origin.label === origin.label) return false
    runtime.origin = { ...origin }
  } else {
    if (!runtime.origin) return false
    runtime.origin = undefined
  }
  return true
}

/** 清理其他页签指向被删除页签的 origin，返回受影响的页签 id。 */
export function clearOriginsFor(runtimeMap: Map<string, { back: TabBackRuntime }>, removedIds: Set<string>): string[] {
  const affected: string[] = []
  for (const [id, runtime] of runtimeMap) {
    if (!runtime.back.origin) continue
    if (removedIds.has(runtime.back.origin.tabId)) {
      runtime.back.origin = undefined
      affected.push(id)
    }
  }
  return affected
}