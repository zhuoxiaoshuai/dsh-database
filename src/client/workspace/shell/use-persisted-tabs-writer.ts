import { useEffect, useRef } from 'react'
import type { PersistedWorkbenchTab } from '../../../shared/workbench-tabs.ts'

/** 只持久化 SQL 页签；命令台文本留在页签上，不触发写盘。 */
export function usePersistedTabsWriter(tabs: readonly unknown[], active: string | undefined, enabled: boolean, onSave?: (input: { tabs: PersistedWorkbenchTab[]; activeTabId?: string }) => void): void {
  const saveRef = useRef(onSave)
  saveRef.current = onSave
  const signature = useRef('')
  useEffect(() => {
    if (!enabled) return
    const rows = tabs.flatMap(item => {
      const tab = item as { id: string; kind?: string; name?: string; sql?: string; sequence?: unknown; target?: { connectionId: string; schema: string }; binding?: { entryId: string; version: number; title: string }; bindingConnectionId?: string }
      if (tab.kind !== 'sql' || !tab.target) return []
      return [{ id: tab.id, name: tab.name || '未命名查询', sql: tab.sql || '', target: tab.target,
        sequence: typeof tab.sequence === 'number' && Number.isInteger(tab.sequence) && tab.sequence > 0 ? tab.sequence : 0,
        ...(tab.binding ? { binding: tab.binding } : {}),
        ...(tab.binding && tab.bindingConnectionId ? { bindingConnectionId: tab.bindingConnectionId } : {}) }]
    })
    const next = JSON.stringify(rows) + '\0' + (active || '')
    if (next === signature.current) return
    signature.current = next
    const timer = setTimeout(() => saveRef.current?.({ tabs: rows, activeTabId: active || undefined }), 500)
    return () => clearTimeout(timer)
  }, [tabs, active, enabled])
}
