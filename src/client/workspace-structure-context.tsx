import React, { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { EMPTY_STRUCTURE_ENTRY, type StructureEntry, type StructureTarget } from './workspace-structure-scope.ts'

export type { StructureEntry, StructureTarget } from './workspace-structure-scope.ts'

type WorkspaceStructureContextValue = {
  activeId: string
  entries: Record<string, StructureEntry | undefined>
  pick(tabId: string, target: StructureTarget | null, scopeKey?: string): void
}

const WorkspaceStructureContext = createContext<WorkspaceStructureContextValue | null>(null)

/**
 * 工作区级表结构选中态：SQL 工具栏、编辑器右键菜单与右侧表结构面板共用同一份目标。
 * entries 以 tabId 为键，目标内含 connectionId；跨连接切换与多页签并存都不会串源。
 */
export function WorkspaceStructureProvider({ tabId, liveTabIds, children }: {
  tabId: string
  /** 当前存活的页签 id：关闭页签后清理 entries，避免旧 id 复用恢复过期目标。 */
  liveTabIds?: readonly string[]
  children: React.ReactNode
}): React.ReactElement {
  const [entries, setEntries] = useState<Record<string, StructureEntry | undefined>>({})
  const liveKey = liveTabIds ? liveTabIds.join('\u0000') : undefined
  useEffect(() => {
    if (liveKey === undefined) return
    const keep = new Set(liveKey ? liveKey.split('\u0000') : [])
    setEntries(prev => {
      const ids = Object.keys(prev)
      if (!ids.some(id => !keep.has(id))) return prev
      const next: Record<string, StructureEntry | undefined> = {}
      for (const id of ids) if (keep.has(id)) next[id] = prev[id]
      return next
    })
  }, [liveKey])
  const value = useMemo<WorkspaceStructureContextValue>(() => ({
    activeId: tabId,
    entries,
    pick(id, target, scopeKey) {
      if (!id) return
      setEntries(prev => {
        const current = prev[id] ?? EMPTY_STRUCTURE_ENTRY
        return {
          ...prev,
          [id]: {
            target,
            reveal: current.reveal + 1,
            clearedScope: target ? undefined : scopeKey,
          },
        }
      })
    },
  }), [tabId, entries])
  return <WorkspaceStructureContext.Provider value={value}>{children}</WorkspaceStructureContext.Provider>
}

export type WorkspaceStructureBridge = StructureEntry & {
  activeId: string
  pick(target: StructureTarget | null, scopeKey?: string): void
}

/**
 * 读取当前页签（或指定页签）的表结构目标。
 * 生产路径显式传 tabId；脱离 Provider（单组件测试/嵌入）时退化为组件本地状态，工具栏仍可独立工作。
 */
export function useWorkspaceStructure(tabId?: string): WorkspaceStructureBridge {
  const shared = useContext(WorkspaceStructureContext)
  const [local, setLocal] = useState<StructureEntry>(EMPTY_STRUCTURE_ENTRY)
  if (shared) {
    const id = tabId || shared.activeId
    const entry = shared.entries[id] ?? EMPTY_STRUCTURE_ENTRY
    return { ...entry, activeId: id, pick: (target, scopeKey) => shared.pick(id, target, scopeKey) }
  }
  return { ...local, activeId: tabId || '', pick: (target, scopeKey) => setLocal(prev => ({ target, reveal: prev.reveal + 1, clearedScope: target ? undefined : scopeKey })) }
}