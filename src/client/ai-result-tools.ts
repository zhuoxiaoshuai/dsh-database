/**
 * 对话内结果卡接管槽位的工具名集合。
 *
 * 顺序与原因：
 * - `db_execute` 是当前执行工具名；
 * - `database_execute_sql` 是历史操作名，仅用于兼容旧会话里已落盘的结果卡，不是可调用工具面。
 *
 * 两个 key 都必须与 wire 工具名逐字一致：槽位按 key 精确匹配，写错会静默回退到宿主通用行。
 */
export const RESULT_CARD_TOOLS = ['database_execute_sql', 'db_execute'] as const
