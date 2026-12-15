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
/** 单页结果的内存预算；超过即按行截断。文档中的「1 MiB」指这个常量。 */
export const QUERY_RESULT_BUDGET_BYTES = 1024 * 1024
/** AI 一次可提交的最大语句数；与 README、工具指南共用同一来源。 */
export const AI_EXECUTE_MAX_STATEMENTS = 8
/** AI 单次执行回执的总字节预算；语句、行、列共享这一份，不再每条语句各 500 行。 */
export const AI_RESULT_MAX_BYTES = 64 * 1024

/** 外层普通请求字节预算；人工 SQL 的豁免由入口策略决定。 */
export const CONNECTION_REQUEST_MAX_BYTES = 512 * 1024
/** SQL 目录分页允许的最大偏移；页大小另有定义。 */
export const SQL_CATALOG_MAX_OFFSET = 100_000
/**
 * 单次读取的条数上限：Kafka 读取的硬上限与超时收窄建议共用这一份，避免两处各写 200。
 * Kafka 命令层（`shared/kafka-command.mjs` 的 PEEK 解析）也引用它，校验区间因此只有一处来源。
 */
export const SOURCE_READ_MAX = 200
/** Kafka 未指定 limit 时的默认读取条数；与 PEEK 命令的默认值同源。 */
export const KAFKA_READ_DEFAULT = 20
