import { useEffect, useRef } from 'react'
import type { PersistedWorkbenchTab } from '../../../shared/workbench-tabs.ts'
import type { WorkspaceNavigation } from '../source/workspace-navigation.ts'

/** 只持久化仍打开的 SQL 页签；SQL 草稿从 tab runtime 读取，输入不触发结构 store 重渲染。 */
export function usePersistedTabsWriter(navigation: WorkspaceNavigation, enabled: boolean, onSave?: (input: { tabs: PersistedWorkbenchTab[]; activeTabId?: string }) => Promise<boolean> | void): void {
  const saveRef = useRef(onSave)
  saveRef.current = onSave
  const signature = useRef('')
  const pending = useRef(Promise.resolve())
  const { tabs, active } = navigation
  const { currentTabs, readDraft, currentActive, subscribeDrafts } = navigation
  useEffect(() => {
    if (!enabled) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let disposed = false
    let revision = 0
    const schedule = (retry = false) => {
      const request = ++revision
      if (timer) clearTimeout(timer)
      // 输入高频触发时只重置防抖定时器，真正序列化草稿在静默 500ms 后执行一次。
      timer = setTimeout(() => {
        timer = undefined
        const rows = navigation.currentTabs().flatMap(item => {
          if (item.kind !== 'sql' || !item.target) return []
          return [{
            id: item.id,
            name: item.name || '未命名查询',
            sql: navigation.readDraft(item.id),
            target: item.target,
            sequence: typeof item.sequence === 'number' && Number.isInteger(item.sequence) && item.sequence > 0 ? item.sequence : 0,
            ...(item.binding ? { binding: item.binding } : {}),
            ...(item.binding && item.bindingConnectionId ? { bindingConnectionId: item.bindingConnectionId } : {}),
          }]
        })
        const activeNow = navigation.currentActive()
        const next = JSON.stringify(rows) + '\0' + (activeNow || '')
        // 整份布局串行替换。排队期间若出现更新，仅后一次提交才有效。
        pending.current = pending.current.then(async () => {
          if (disposed || request !== revision || next === signature.current || !saveRef.current) return
          try {
            if (await saveRef.current({ tabs: rows, activeTabId: activeNow || undefined }) !== false) {
              signature.current = next
              return
            }
          } catch { /* 失败的快照不参与去重 */ }
          // 响应丢失时远端可能已落盘。撤销回上一次成功内容也需要重写。
          signature.current = ''
          if (!disposed && request === revision && !retry) schedule(true)
        })
      }, 500)
    }
    schedule()
    const unsubscribeDrafts = subscribeDrafts(schedule)
    return () => {
      disposed = true
      if (timer) clearTimeout(timer)
      unsubscribeDrafts()
    }
  }, [currentTabs, readDraft, currentActive, subscribeDrafts, tabs, active, enabled])
}