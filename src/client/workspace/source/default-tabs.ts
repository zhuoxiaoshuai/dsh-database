/**
 * 命令工作区的默认页签集合。
 *
 * 用户裁决（2026-11-14）：「默认查询也不显示」= 默认不自动打开查询页签、不自动创建查询页。
 * 统一页签模型（2026-12-03）：对象页签全工作台唯一、AI 每连接一条，二者常驻；
 * 经验库并入对象页签的「查询」分类，不再单独成条。
 * 口径若变，只改这里——测试与区域验收读的是同一份常量。
 */
export const OPEN_QUERY_TAB_BY_DEFAULT = false

export const DEFAULT_COMMAND_TABS: readonly string[] = [
  // 全工作台唯一的对象列表页签（内容跟随当前浏览连接）。
  'objects',
  ...(OPEN_QUERY_TAB_BY_DEFAULT ? ['query'] : []),
  // 每条连接一条 AI 页签，id 形如 ai:<connectionId>。
  'ai',
]
