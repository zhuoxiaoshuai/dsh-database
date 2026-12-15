/**
 * 对话内结果卡接管槽位的工具名集合。
 *
 * 顺序与原因：
 * - `db_execute` 是 v2 的执行工具名（插件默认切换后的名字）；
 * - `database_execute_sql` 是 v1 工具名，保留作为回退，避免旧会话/旧宿主命中不到卡片。
 *
 * 两个 key 都必须与 wire 工具名逐字一致：槽位按 key 精确匹配，写错会静默回退到宿主通用行。
 */
export const RESULT_CARD_TOOLS = ['database_execute_sql', 'db_execute'] as const
