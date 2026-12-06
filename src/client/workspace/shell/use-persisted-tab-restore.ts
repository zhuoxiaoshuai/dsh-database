import { useEffect, useRef } from 'react'
import type { PersistedWorkbenchTab } from '../../../shared/workbench-tabs.ts'

/** 首屏只恢复 SQL 页签；数据源工作区会在自身 layout effect 里补默认页签，这里必须合并而不是覆盖。 */
export function usePersistedTabRestore<T extends { id: string }>(
  persistedTabs: PersistedWorkbenchTab[] | undefined,
  persistedActiveTabId: string | undefined,
  setTabs: (updater: (previous: T[]) => T[]) => void,
  setActive: (updater: (previous: string) => string) => void,
): { tabSeeded: React.MutableRefObject<boolean> } {
  const tabSeeded = useRef(false)
  useEffect(() => {
    if (tabSeeded.current || persistedTabs === undefined) return
    tabSeeded.current = true
    const restored = persistedTabs.map(tab => ({
      id: tab.id, kind: 'sql' as const, name: tab.name, sql: tab.sql,
      target: tab.target, sequence: tab.sequence, binding: tab.binding, bindingConnectionId: tab.bindingConnectionId,
      ownerConnectionId: tab.target.connectionId,
    })) as unknown as T[]
    setTabs(previous => {
      const kept = previous.filter(tab => !restored.some(item => item.id === tab.id))
      return kept.length ? [...kept, ...restored] : restored
    })
    setActive(current => {
      if (persistedActiveTabId && restored.some(tab => tab.id === persistedActiveTabId)) return persistedActiveTabId
      return current || restored[0]?.id || ''
    })
  }, [persistedTabs, persistedActiveTabId, setTabs, setActive])
  return { tabSeeded }
}
