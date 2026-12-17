/**
 * 会话级「最近解析目标」缓存（低上下文兜底）。
 *
 * 模型看不到历史（新会话、上下文被压缩）时，多候选回执的 suggested 优先指向本会话最近
 * 成功用过的连接。纯内存、按 sessionId、有上限与 TTL，不落盘；只影响 suggested 排序提示，
 * 不改变「多候选不静默猜」的语义。
 */
export const RECENT_TARGET_MAX_SESSIONS = 256
export const RECENT_TARGET_TTL_MS = 30 * 60 * 1000

type RecentEntry = { connectionId: string; at: number }

const entries = new Map<string, RecentEntry>()
let now = () => Date.now()

function prune(at: number): void {
  for (const [session, entry] of entries) {
    if (at - entry.at > RECENT_TARGET_TTL_MS) entries.delete(session)
  }
  while (entries.size > RECENT_TARGET_MAX_SESSIONS) {
    const oldest = entries.keys().next()
    if (oldest.done) break
    entries.delete(oldest.value)
  }
}

/** 记录本会话最近一次成功解析（或显式命中）的目标；空 session 不记。 */
export function rememberRecentTarget(session: string | undefined, connectionId: string): void {
  if (!session || !connectionId) return
  const at = now()
  prune(at)
  entries.delete(session)
  entries.set(session, { connectionId, at })
}

/** 取本会话最近目标（已过期返回 undefined）。 */
export function recentTargetOf(session: string | undefined): string | undefined {
  if (!session) return undefined
  const at = now()
  prune(at)
  return entries.get(session)?.connectionId
}

/** 测试用：清空缓存或替换时钟。 */
export function resetRecentTargetsForTest(clock?: () => number): void {
  entries.clear()
  now = clock ?? (() => Date.now())
}