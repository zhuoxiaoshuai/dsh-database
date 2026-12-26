import { useEffect, useRef } from 'react'
import type { PersistedWorkbenchTab } from '../../../shared/workbench-tabs.ts'
import type { WorkspaceNavigation } from '../source/workspace-navigation.ts'

/** 首屏只恢复仍打开的 SQL 页签；草稿写入 tab runtime，不进入结构 store；默认页签随后由选择器补齐。 */
export function usePersistedTabRestore(
  persistedTabs: PersistedWorkbenchTab[] | undefined,
  persistedActiveTabId: string | undefined,
  navigation: WorkspaceNavigation,
): { tabSeeded: React.MutableRefObject<boolean> } {
  const tabSeeded = useRef(false)
  useEffect(() => {
    if (tabSeeded.current || persistedTabs === undefined) return
    tabSeeded.current = true
    const restored = persistedTabs.map(tab => {
      navigation.writeDraft(tab.id, tab.sql)
      return {
        id: tab.id, kind: 'sql' as const, name: tab.name,
        target: tab.target, sequence: tab.sequence, binding: tab.binding, bindingConnectionId: tab.bindingConnectionId,
        ownerConnectionId: tab.target.connectionId,
        // 布局只保存草稿，没有知识库正文基线。首次核对前也要保护尚未挂载的页签。
        ...(tab.binding ? { savedExperience: false, unverified: true } : {}),
      }
    })
    navigation.setTabs(previous => {
      const kept = previous.filter(tab => !restored.some(item => item.id === tab.id))
      return kept.length ? [...kept, ...restored] : restored
    })
    navigation.setActive(current => {
      if (persistedActiveTabId && restored.some(tab => tab.id === persistedActiveTabId)) return persistedActiveTabId
      return current || restored[0]?.id || ''
    })
  }, [persistedTabs, persistedActiveTabId, navigation])
  return { tabSeeded }
}