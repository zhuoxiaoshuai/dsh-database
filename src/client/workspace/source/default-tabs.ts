/**
 * 命令工作区默认页签集合。
 *
 * 用户裁决（2026-11-14）：「默认查询也不显示」= 默认不自动打开查询页签、不自动创建查询页。
 * 口径若变，只改 OPEN_QUERY_TAB_BY_DEFAULT 一处；按需打开入口（工具栏「查询」与 useForQuery）不受影响。
 */
export const OPEN_QUERY_TAB_BY_DEFAULT = false

export const DEFAULT_COMMAND_TABS: readonly string[] = [
  'overview',
  ...(OPEN_QUERY_TAB_BY_DEFAULT ? ['query'] : []),
  'ai',
  'knowledge',
]
