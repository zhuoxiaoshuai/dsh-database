import React from 'react'
import { Database, Table2, Terminal, Zap } from 'lucide-react'
import { createPluginChatClient, type ChatTexts } from '../chat-kit/client/index.tsx'
import { DetailAiHint } from './object-detail-pane.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** 数据库工作台右栏的嵌入会话正文，必须处于 SessionProvider 提供的 session 作用域内。 */
    'database.chat.conversation': {
      kind: 'single'
      scope: 'session'
    }
  }
}

const DATABASE_CHAT_TEXTS: ChatTexts = {
  assistantName: '数据库助手',
  panelTitle: '数据库助手',
  panelBadge: '仅数据库工具',
  newChat: '新对话',
  newChatTitle: '新建一条空白会话',
  retry: '重试',
  creatingSession: '正在准备数据库助手会话…',
  openingSession: '正在打开会话…',
  createFailed: '创建数据库助手会话失败，请稍后重试。',
  loadFailed: '加载数据库助手会话失败，请稍后重试。',
  blockedTitle: '暂时无法开始对话',
  loadFailedTitle: '暂时无法加载会话',
  inputPlaceholder: '问数据库相关的问题…',
  homeTitle: '有什么数据库问题，直接问我',
  homeDescription: ['和主会话一样调用数据库工具：', '看结构、查数据、写 SQL、解释结果。'],
  suggestions: [
    { icon: Database, text: '列出所有连接，看看哪些已连接' },
    { icon: Table2, text: '检查 orders 表的结构、索引和行数' },
    { icon: Terminal, text: '写一条近 7 天订单汇总 SQL' },
    { icon: Zap, text: '刚才那条查询为什么慢？' },
  ],
}

const chatSessionListeners = new Set<(sessionId: string | undefined) => void>()
let activeChatSessionId: string | undefined

/** 当前数据库助手会话 id（供人工授权等待器按会话拉取待审条目）。 */
export function currentChatSessionId(): string | undefined {
  return activeChatSessionId
}

export function subscribeChatSession(listener: (sessionId: string | undefined) => void): () => void {
  chatSessionListeners.add(listener)
  listener(activeChatSessionId)
  return () => { chatSessionListeners.delete(listener) }
}

function rememberChatSession(sessionId: string | undefined): void {
  if (activeChatSessionId === sessionId) return
  activeChatSessionId = sessionId
  for (const listener of chatSessionListeners) listener(sessionId)
}

/** 数据库插件的聊天框配置：端点、preset id 与 slotKey 均由插件标识 `database` 自动派生。 */
export const databaseChat = createPluginChatClient({
  id: 'database',
  title: '数据库助手',
  texts: DATABASE_CHAT_TEXTS,
  memory: {},
  onSessionChange: rememberChatSession,
})

/** 右栏 AI 段的挂载点：DSH 运行时里渲染聊天面板，独立预览/旧宿主退回原占位。 */
export function DatabaseChatPanelHost(): React.ReactElement {
  return <databaseChat.PanelHost fallback={<DetailAiHint/>}/>
}