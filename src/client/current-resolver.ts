import type { Context } from '@deepseek-ai/cordis'
import type { UiSessionService } from '@deepseek-ai/dsh-client-ui-session/client'

/** uiSession.adapter.current 的权威快照。 */
export type UiCurrentSnapshot = ReturnType<UiSessionService['adapter']['current']['getSnapshot']>

/** 当前 0.2.x 宿主显式注入 uiSession；缺失服务由 Cordis 激活契约直接报错。 */
export function getUiSession(ctx: Context): UiSessionService {
  return ctx.uiSession
}

function normalizeId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 会话 uid 的唯一解析入口：宿主页签的 sessionId 优先，其次是 uiSession 快照 key。
 * 两者都必须能在会话列表 byId 里找到；0.2.x 没有 sessions.current，不做位置兜底。
 */
export function resolveConversationUid(propSessionId: unknown, uiKey: unknown, byId: Record<string, unknown> | undefined): string {
  const owned = (id: string) => !!id && !!byId && Object.hasOwn(byId, id)
  const fromProp = normalizeId(propSessionId)
  if (owned(fromProp)) return fromProp
  const fromUi = normalizeId(uiKey)
  return owned(fromUi) ? fromUi : ''
}
