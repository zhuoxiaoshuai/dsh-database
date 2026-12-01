import type { Context } from '@deepseek-ai/cordis'
import type { UiSessionService } from '@deepseek-ai/dsh-client-ui-session/client'

/** uiSession.adapter.current 的权威快照。 */
export type UiCurrentSnapshot = ReturnType<UiSessionService['adapter']['current']['getSnapshot']>

/** 当前 0.2.x 宿主显式注入 uiSession；缺失服务由 Cordis 激活契约直接报错。 */
export function getUiSession(ctx: Context): UiSessionService {
  return ctx.uiSession
}
