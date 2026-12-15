import { useSyncExternalStore } from 'react'

/**
 * 查询条目的写操作广播：保存、绑定、归档、合并后只调 bump，树与列表各自重取。
 * 不引入全局状态库，也不做跨窗口同步（与现有能力保持一致）。
 */
type Listener = () => void
const versions = new Map<string, number>()
const listeners = new Map<string, Set<Listener>>()

function listenersFor(connectionId: string): Set<Listener> {
  let set = listeners.get(connectionId)
  if (!set) {
    set = new Set()
    listeners.set(connectionId, set)
  }
  return set
}

/** 写操作方在成功后调用；空连接标识直接忽略，避免污染全局计数。 */
export function bumpKnowledge(connectionId: string): void {
  if (!connectionId) return
  versions.set(connectionId, (versions.get(connectionId) || 0) + 1)
  for (const listener of [...listenersFor(connectionId)]) {
    try {
      listener()
    } catch {
      // 单个订阅者异常不影响其他订阅者刷新。
    }
  }
}

function snapshot(connectionId: string): number {
  return versions.get(connectionId) || 0
}

function subscribe(connectionId: string, listener: Listener): () => void {
  const set = listenersFor(connectionId)
  set.add(listener)
  return () => {
    const current = listeners.get(connectionId)
    if (!current) return
    current.delete(listener)
    if (!current.size) listeners.delete(connectionId)
  }
}

/** 订阅某连接的查询条目版本号；变化即代表需要重新拉取列表/树。 */
export function useKnowledgeRevision(connectionId: string): number {
  return useSyncExternalStore(
    listener => subscribe(connectionId, listener),
    () => snapshot(connectionId),
    () => snapshot(connectionId),
  )
}
