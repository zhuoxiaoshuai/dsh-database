/**
 * 页签内的两类状态提示，判定逻辑单独放这里，便于直接单测：
 * - 连接失效（对应 S-C7 / S-C10）：live=false 且不是「正在连」时提示登录已断开 + 重连入口；
 * - AI 入口（S-I9 / S-C8）：没有会话归属时置灰并提示，浏览与只读查询不受影响。
 */

/** 连接行最小形态：只要界面判断用得到的字段。 */
export type ConnectionSignal = {
  live?: boolean
  desiredState?: 'online' | 'offline'
  lifecycle?: { status?: string; kind?: string }
}

export type ConnectionNotice = { text: string; detail: string; reconnect: string }

export function disconnectedNotice(connection: ConnectionSignal): ConnectionNotice | undefined {
  if (connection.live) return undefined
  const status = connection.lifecycle?.status
  // 正在连接/恢复时由连接树上的进度表达，再叠一条「登录已断开」会自相矛盾。
  if (status === 'queued' || status === 'running') return undefined
  // 保存过但从未登录的连接（desiredState=online、无 lifecycle）不算断开，避免一开页签就报错。
  const opened = connection.desiredState === 'offline' || !!status || connection.lifecycle?.kind === 'recover'
  if (!opened) return undefined
  return {
    text: '登录已断开',
    detail: '该连接的共享登录已断开或尚未建立，页签布局、草稿与过滤条件都保留。',
    reconnect: '重新连接',
  }
}

export type AiEntryNotice = { text: string }

export function aiEntryNotice(conversationId: string | undefined): AiEntryNotice | undefined {
  if ((conversationId || '').trim()) return undefined
  return { text: '请选择对话后使用 AI 查询；浏览与只读查询不受影响。' }
}
