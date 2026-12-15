/**
 * 安全读取 uiSession。
 * 包级依赖已写进 package.json 的 dsh.client.inject（信息性声明）；
 * cordis 的服务名 inject 保持不动：它只有必需语义，服务缺席时插件不会激活。
 * 因此这里走 reflect 免注入读取，再退回属性访问，两种情况都不抛。
 */

/** uiSession.adapter.current 快照。 */
export type UiCurrentSnapshot = {
  key?: unknown
}

/** uiSession.adapter.current 的 binding source。 */
export type UiCurrentFeed = {
  subscribe(fn: () => void): () => void
  getSnapshot(): UiCurrentSnapshot
}

/** 只依赖 adapter.current。 */
export type UiSessionLike = {
  adapter: {
    current: UiCurrentFeed
  }
}

function isUiSession(value: unknown): value is UiSessionLike {
  const current = (value as { adapter?: { current?: Partial<UiCurrentFeed> } } | undefined)?.adapter?.current
  return typeof current?.subscribe === 'function' && typeof current.getSnapshot === 'function'
}

export function getUiSession(ctx: unknown): UiSessionLike | undefined {
  let reflected: unknown
  try {
    reflected = (ctx as { reflect?: { get(name: string): unknown } }).reflect?.get('uiSession')
  } catch {
    reflected = undefined
  }
  if (isUiSession(reflected)) return reflected
  try {
    const direct: unknown = (ctx as { uiSession?: unknown }).uiSession
    return isUiSession(direct) ? direct : undefined
  } catch {
    return undefined
  }
}
