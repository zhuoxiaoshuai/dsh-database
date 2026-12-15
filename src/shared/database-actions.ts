export const SQL_PAYLOAD_HEADER = 'x-dsh-sql-payload'
export const SQL_PAYLOAD_MAX_BYTES = 16 * 1024 * 1024

export function acceptsManualSqlPayload(action: unknown): boolean {
  return typeof action === 'string' && ['query', 'manual-query', 'sql-knowledge-run', 'source-execute',
    'shared-query-update', 'shared-query-run', 'shared-query-explain', 'execution-document-update', 'execution-document-run', 'workbench', 'workbench-tabs', 'pane-draft'].includes(action)
}

/** Actions exposed through WorkspaceBridge.executions. */
export const EXECUTION_API_ACTIONS = [
  'execution-list',
  'execution-get',
  'execution-cancel',
  'execution-wait',
  'execution-latest',
  'execution-persistence-retry',
  'shared-query-get',
  'shared-query-update',
  'shared-query-control',
  'shared-query-run',
  'shared-query-explain',
  'execution-document-get',
  'execution-document-update',
  'execution-document-context',
  'execution-document-control',
  'execution-document-run',
] as const
export type ExecutionApiAction = typeof EXECUTION_API_ACTIONS[number]

/** 连接工作区右侧面板可转发的执行动作：持久化重试由宿主全局处理，不归属单个连接。 */
export const CONNECTION_EXECUTION_API_ACTIONS = EXECUTION_API_ACTIONS.filter(action => action !== 'execution-persistence-retry')

/** `sourceRequest` 允许的动作；与 CONNECTION_API_ACTIONS 同源，客户端不再手抄。 */
export const CONNECTION_SOURCE_API_ACTIONS = [
  'catalog', 'table-stats', 'query', 'manual-query', 'sql-knowledge-run', 'browse', 'maintenance', 'oracle-value',
  'nacos-request', 'source-execute', 'explorer-list', 'explorer-read',
] as const

/** `bridge.redis` 允许的动作；仅 Redis 家族可达。 */
export const CONNECTION_REDIS_API_ACTIONS = ['redis-command', 'redis-scan', 'redis-key-suggest', 'redis-key', 'redis-metadata'] as const

/** Fixed actions accepted by the host connection API. Template actions remain prefix-dispatched. */
export const CONNECTION_API_ACTIONS = [
  ...EXECUTION_API_ACTIONS,
  'catalog',
  'table-stats',
  'query',
  'manual-query',
  'sql-knowledge-run',
  'browse',
  'maintenance',
  'oracle-value',
  'redis-command',
  'redis-scan',
  'redis-key-suggest',
  'redis-key',
  'redis-metadata',
  'nacos-request',
  'source-execute',
  'explorer-list',
  'explorer-read',
  'activate',
  'workbench',
  'workbench-tabs',
  'connection-visible-schemas',
  'connection-state',
  /** L3 页签记录：关闭即删、草稿锚点；只认 paneId。 */
  'pane-close',
  'pane-draft',
  'organize',
  'connection-move',
  'import-connections',
  'sync-navicat',
  'import-queries',
  'navicat-scan',
  'sqlite-pick',
  'disconnect',
  'remove',
  'update',
  'test',
  'connect',
  'connection-start',
  'connection-cancel', 'connection-stop-recovery', 'connection-resume-recovery',
] as const
export type ConnectionApiAction = typeof CONNECTION_API_ACTIONS[number]

export const SERVICE_REQUEST_ACTIONS = ['catalog', 'table-stats', 'query', 'manual-query', 'browse', 'maintenance', 'oracle-value'] as const
export type ServiceRequestAction = typeof SERVICE_REQUEST_ACTIONS[number]

/** Database operations recorded in AI execution history. */
export const DATABASE_OPERATIONS = [
  'database_list_connections',
  'database_import_connections',
  'database_list_schemas',
  'database_search_tables',
  'database_describe_table',
  'database_query_readonly',
  'database_execute_sql',
  'database_explain_plan',
  'database_search_templates',
  'database_get_template',
  'database_save_template',
  'database_read_collab',
  'database_status',
  'database_catalog',
  'database_templates',
  'shared_query_write',
  'workbench_shared_query',
  'redis_status',
  'redis_keys',
  'redis_value',
  'redis_execute',
] as const
export type DatabaseOperation = typeof DATABASE_OPERATIONS[number]
