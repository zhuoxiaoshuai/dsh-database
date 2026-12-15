/**
 * AI 工具面：v1 是旧工具名（database_ / kafka_ / nacos_ 前缀），v2 是 db_ 前缀加专属入口。
 *
 * 入口配置允许切换期的旧别名 `v2-preview`，内部只认两面：
 * 归一后的值既决定注册哪些工具，也决定工作集字段映射与状态接口的回报。
 */
export type AiToolSurface = 'v1' | 'v2'

/** 配置/选项接受的输入；`v2-preview` 是 v2 的旧别名。 */
export type AiToolSurfaceInput = AiToolSurface | 'v2-preview'

/** 把外部输入归一成内部两面；无法识别（含 undefined）时退回调用方给的默认面。 */
export function normalizeAiToolSurface(value: unknown, fallback: AiToolSurface): AiToolSurface {
  if (value === 'v1') return 'v1'
  if (value === 'v2' || value === 'v2-preview') return 'v2'
  return fallback
}
