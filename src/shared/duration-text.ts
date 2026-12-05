/**
 * 耗时的人类可读格式。
 *
 * Host 的完成态卡片（`host/ai-presentation.ts`）与客户端的对话内结果卡片
 * （`client/ai-result-card.tsx`）读的是同一份 `elapsedMs`，必须给出同一串文案；
 * 两处各写一份会让同一次执行在两侧显示不同的耗时。
 *
 * 纯函数、不抛异常：两侧都会在流式阶段与会话回放时反复调用。
 */
export function durationText(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`
  return `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1_000)}s`
}
