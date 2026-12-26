// 必须是第一条 import：旧版 Chromium 缺内置方法时，后面的业务模块会在顶层求值阶段就抛错。
import './runtime-compat.ts'
import { createElement as h, useSyncExternalStore } from 'react'
import { Database } from 'lucide-react'
import { DatabaseWorkspace } from './workspace/shell/database-workspace.tsx'
import { AiResultCard } from './ai-result-card.tsx'
import { RESULT_CARD_TOOLS } from './ai-result-tools.ts'
import { databaseChat } from './database-chat.tsx'
import { type ChatHostRuntime, type ChatRenderSlot } from '../chat-kit/client/index.tsx'
import {WorkspaceErrorBoundary} from './workspace/parts/feedback/workspace-boundary.tsx'
import { getUiSession, type UiCurrentSnapshot } from './current-resolver.ts'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'

export const name = 'database'
export const inject = ['slots', 'uiSession', 'sidebarRightTabs', 'sidebarRight', 'sessions']

type TabBodyProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsRenderSlots<'database.chat.conversation'>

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
      const runtime: ChatHostRuntime = {
        sessions: ctx.sessions,
        SessionProvider: props.SessionProvider,
        renderSlot: props.renderSlot as unknown as ChatRenderSlot,
      }
      return h(databaseChat.HostProvider, {
        runtime,
        children: h(LiveWorkspaceBody, {
          fallbackSessionId: props.sessionId,
          visible: tab.visible,
          onCloseSelf: () => { ctx.sidebarRight.close(tab.id) },
        }),
      })
    }
    const openWorkbench = (): void => {
      ctx.sidebarRight.openTab('database', { revealIfOpened: true })
    }
    // 普通会话输入条左侧的「数据库」入口：只打开工作台；数据库助手会话内隐藏，避免重复入口。
    const DatabaseEntryButton = (props: PropsRuntime<'conversation.input.left'>) => {
      const sessionId = props.sessionId
      if (sessionId !== undefined && databaseChat.isSession(ctx.sessions, sessionId)) return null
      return h('button', {
        type: 'button',
        className: 'plugin-chat-entry',
        title: '打开数据库工作台',
        'aria-label': '打开数据库工作台',
        onClick: openWorkbench,
      }, h(Database, { size: 13, 'aria-hidden': true }), h('span', null, '数据库'))
    }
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
    // 对话内的查询结果卡片：接管 db_execute，并兼容历史 database_execute_sql key（旧会话结果卡），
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
      guide: [{ id: 'database', order: 95, title: () => '数据库', icon: nativeGlyph }],
      // 保活：切到其它插件 tab 时宿主不卸载正文，内存态（结果、目录缓存、展开状态）得以保留。
      keepMounted: true,
    }))
    disposes.push(ctx.slots.inject('conversation.input.left', () => ctx.slots.register(
      { name: 'conversation.input.left', id: 'database-entry', order: 20 },
      DatabaseEntryButton)))
    // 聊天会话的占位链与会话正文 slot 都由 chat-kit 按配置注册；输入条使用宿主原生实现。
    disposes.push(databaseChat.registerSlots(ctx))
    disposes.push(ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
      {
        name: 'sidebar.right.pane.tab', key: 'database',
        children: { 'database.chat.conversation': databaseChat.conversationChild },
      },
      NativeSidebarBody)))
    return () => { for (const dispose of disposes) dispose() }
  }, 'database: native sidebar workbench')
}
