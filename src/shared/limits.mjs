/** Cross-layer query/result limits. Keep local UI timing and layout constants out of this module. */
/** 查询默认返回行数，同时也是服务端允许的最大行数；超过时按行截断而不是报错。 */
export const DEFAULT_QUERY_ROW_LIMIT = 500
/** browse 与人工查询自动分页的步长：与单次上限统一为 500，避免同一份数据出现 100/500 两套口径。 */
export const DEFAULT_QUERY_PAGE_SIZE = DEFAULT_QUERY_ROW_LIMIT
/** 执行回执/历史保留的结果预览行数：与单次上限统一，恢复时不会只剩 100 行。 */
export const RESULT_PREVIEW_MAX_ROWS = DEFAULT_QUERY_ROW_LIMIT
export const RESULT_PREVIEW_MAX_BYTES = 64 * 1024
export const RESULT_PREVIEW_MAX_COLUMNS = 64
export const SQL_FIELD_MAX_LENGTH = 32_768

/** 外层普通请求字节预算；人工 SQL 的豁免由入口策略决定。 */
export const CONNECTION_REQUEST_MAX_BYTES = 512 * 1024
/** SQL 目录分页允许的最大偏移；页大小另有定义。 */
export const SQL_CATALOG_MAX_OFFSET = 100_000
