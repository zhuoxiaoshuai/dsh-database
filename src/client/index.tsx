// 必须是第一条 import：旧版 Chromium 缺内置方法时，后面的业务模块会在顶层求值阶段就抛错。
import './runtime-compat.ts'
import { createElement as h, useSyncExternalStore } from 'react'
import { Database } from 'lucide-react'
import { DatabaseWorkspace } from './workspace/shell/database-workspace.tsx'
import { AiResultCard } from './ai-result-card.tsx'
import { RESULT_CARD_TOOLS } from './ai-result-tools.ts'
import {WorkspaceErrorBoundary} from './workspace/parts/feedback/workspace-boundary.tsx'
import { getUiSession, type UiCurrentSnapshot } from './current-resolver.ts'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'

export const name = 'database'
export const inject = ['slots', 'uiSession', 'sidebarRightTabs', 'sidebarRight']

type TabBodyProps = PropsRuntime<'sidebar.right.pane.tab'>

/**
 * `tool.call.toolview` 槽位的类型声明在 @deepseek-ai/dsh-client-ui-tool 里，
 * 本插件没有（也不打算）依赖那个包的 client 半；按同一契约在本地收窄，
 * key 必须与 wire 工具名逐字一致，写错会静默不渲染。
 */
type ToolViewSlots = {
  inject(name: string, effect: () => () => void): () => void
  register(options: Record<string, unknown>, component: (props: Record<string, unknown>) => React.ReactElement | null): () => void
}

export function apply(ctx: Context): void {
  ctx.effect(() => {
    const nativeGlyph = (props: { size?: number; className?: string }) => h('svg', { width: props.size ?? 16, height: props.size ?? 16, viewBox: '0 0 16 16', fill: 'none', className: props.className },
      h('ellipse', { cx: 8, cy: 4.2, rx: 5.2, ry: 1.8, stroke: 'currentColor', strokeWidth: 1.2 }),
      h('path', { d: 'M2.8 4.2v7.6c0 1 2.3 1.8 5.2 1.8s5.2-.8 5.2-1.8V4.2', stroke: 'currentColor', strokeWidth: 1.2, fill: 'none' }),
      h('path', { d: 'M2.8 8c0 1 2.3 1.8 5.2 1.8s5.2-.8 5.2-1.8', stroke: 'currentColor', strokeWidth: 1.2, fill: 'none' }))
    const uiCurrent = getUiSession(ctx).adapter.current
    const LiveWorkspaceBody = (props: { fallbackSessionId?: string; visible?: boolean; onCloseSelf?: () => void }) => {
      const uiSnapshot: UiCurrentSnapshot = useSyncExternalStore(uiCurrent.subscribe, uiCurrent.getSnapshot)
      const rawUiKey = uiSnapshot.key
      const uiKey = typeof rawUiKey === 'string' && rawUiKey.trim() ? rawUiKey.trim() : ''
      // 会话只用于 AI 执行历史归属；工作台本身不依赖对话，未选对话也可直接使用。
      // 0.2.x 的 SessionListState 不再携带 current（导航归视图层），当前会话取宿主页签 sessionId 或 UI 快照 key。
      const conversationId = props.fallbackSessionId || uiKey || ''
      return h('div', { style: { height: '100%', minHeight: 0 } },
        h(WorkspaceErrorBoundary, {resetKey:conversationId, children:
          h(DatabaseWorkspace, { conversationId, visible: props.visible !== false, onActive: () => {}, onDialogChange: () => {}, onCloseSelf: props.onCloseSelf })}))
    }
    const NativeSidebarBody = (props: TabBodyProps) => {
      const { tab } = props.useTabInfo()
      return h(LiveWorkspaceBody, {
        fallbackSessionId: props.sessionId,
        visible: tab.visible,
        onCloseSelf: () => { ctx.sidebarRight.close(tab.id) },
      })
    }
    const openWorkbench = (): void => {
      ctx.sidebarRight.openTab('database', { revealIfOpened: true })
    }
    const entryChip = () => h('button', {
      type: 'button', title: '数据库', 'aria-label': '打开数据库工作台',
      onClick: () => openWorkbench(),
      style: { boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', gap: 6, height: 30, padding: '0 10px', border: 0, borderRadius: 8, background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 14, fontWeight: 500, lineHeight: '20px', cursor: 'pointer', flexShrink: 0 },
    }, h(Database, { size: 16 }), h('span', {}, '数据库'))
    const disposes: (() => void)[] = []
    // 窗口页「收回 DSH」：浏览器版同源页签走 BroadcastChannel 即时通知；
    // Desktop 的系统浏览器无法回调渲染层，宿主落待办标记后这里轮询取走。
    const returnChannel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('dsh-database:window-return')
    if (returnChannel) {
      returnChannel.onmessage = () => openWorkbench()
      disposes.push(() => returnChannel.close())
    }
    // 长轮询：没有待办时请求挂在宿主，写入后立刻返回；204 表示超时，马上发起下一次。
    const returnAbort = new AbortController()
    void (async () => {
      while (!returnAbort.signal.aborted) {
        try {
          const response = await fetch('/plugins/database/window-return', {
            cache: 'no-store', credentials: 'same-origin', signal: returnAbort.signal,
          })
          if (returnAbort.signal.aborted) return
          if (response.status === 200) { openWorkbench(); continue }
          // 非 200/204 响应退避后重试，避免宿主暂时不可用时打爆请求。
          if (response.status !== 204) await new Promise(resolve => setTimeout(resolve, 3000))
        } catch {
          if (returnAbort.signal.aborted) return
          await new Promise(resolve => setTimeout(resolve, 3000))
        }
      }
    })()
    disposes.push(() => { returnAbort.abort() })
    disposes.push(ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
      name: 'conversation.input.left', id: 'database-entry', order: 95,
    }, entryChip)))
    // 对话内的查询结果卡片：同时接管 v2（db_execute）与 v1（database_execute_sql）两个 key，
    // 其余工具仍走宿主通用行。key 必须与 wire 工具名逐字一致，写错会静默不渲染。
    const toolViewSlots = ctx.slots as unknown as ToolViewSlots
    disposes.push(toolViewSlots.inject('tool.call.toolview', () => {
      const registrations: (() => void)[] = []
      for (const key of RESULT_CARD_TOOLS) {
        registrations.push(toolViewSlots.register(
          { name: 'tool.call.toolview', key },
          props => <AiResultCard {...(props as { block?: unknown })} />,
        ))
      }
      return () => { for (const dispose of registrations) dispose() }
    }))
    disposes.push(ctx.sidebarRightTabs.register({
      id: 'database', kind: 'database', title: () => '数据库',
      guide: [{ id: 'database', order: 95, title: () => '数据库', description: () => 'MySQL、Oracle、Redis 与 Kafka 工作台', icon: nativeGlyph }],
      // 保活：切到其它插件 tab 时宿主不卸载正文，内存态（结果、目录缓存、展开状态）得以保留。
      keepMounted: true,
    }))
    disposes.push(ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
      { name: 'sidebar.right.pane.tab', key: 'database' },
      NativeSidebarBody)))
    return () => { for (const dispose of disposes) dispose() }
  }, 'database: native sidebar workbench')
}
