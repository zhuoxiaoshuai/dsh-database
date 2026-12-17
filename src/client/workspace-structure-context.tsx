import React, { createContext, useContext, useMemo, useState } from 'react'

export type StructureTarget = { schema: string; table: string }

type StructureEntry = {
  target: StructureTarget | null
  reveal: number
  /** 显式清空时记住来源库：避免清空后又被树焦点/列表选中重新填回。 */
  clearedSchema?: string
}

type WorkspaceStructureContextValue = {
  activeId: string
  entries: Record<string, StructureEntry | undefined>
  pick(tabId: string, target: StructureTarget | null, schema?: string): void
}

const EMPTY: StructureEntry = { target: null, reveal: 0 }
const WorkspaceStructureContext = createContext<WorkspaceStructureContextValue | null>(null)

/** 工作区级表结构选中态：SQL 工具栏、编辑器右键菜单与右侧表结构面板共用同一份目标。 */
export function WorkspaceStructureProvider({ tabId, children }: { tabId: string; children: React.ReactNode }): React.ReactElement {
  const [entries, setEntries] = useState<Record<string, StructureEntry | undefined>>({})
  const value = useMemo<WorkspaceStructureContextValue>(() => ({
    activeId: tabId,
    entries,
    pick(id, target, schema) {
      if (!id) return
      setEntries(prev => {
        const current = prev[id] ?? EMPTY
        return {
          ...prev,
          [id]: {
            target,
            reveal: current.reveal + 1,
            clearedSchema: target ? undefined : schema,
          },
        }
      })
    },
  }), [tabId, entries])
  return <WorkspaceStructureContext.Provider value={value}>{children}</WorkspaceStructureContext.Provider>
}

export type WorkspaceStructureBridge = StructureEntry & {
  activeId: string
  pick(target: StructureTarget | null, schema?: string): void
}

/**
 * 读取当前页签（或指定页签）的表结构目标。
 * 脱离 Provider（单组件测试/嵌入）时退化为组件本地状态，工具栏仍可独立工作。
 */
export function useWorkspaceStructure(tabId?: string): WorkspaceStructureBridge {
  const shared = useContext(WorkspaceStructureContext)
  const [local, setLocal] = useState<StructureEntry>(EMPTY)
  if (shared) {
    const id = tabId || shared.activeId
    const entry = shared.entries[id] ?? EMPTY
    return { ...entry, activeId: id, pick: (target, schema) => shared.pick(id, target, schema) }
  }
  return { ...local, activeId: tabId || '', pick: (target, schema) => setLocal(prev => ({ target, reveal: prev.reveal + 1, clearedSchema: target ? undefined : schema })) }
}