import {
  CONNECTION_API_ACTIONS,
  CONNECTION_EXECUTION_API_ACTIONS,
  CONNECTION_REDIS_API_ACTIONS,
  CONNECTION_SOURCE_API_ACTIONS,
} from './database-actions.ts'

export type ConnectionActionFamily = 'sql' | 'redis' | 'kafka' | 'nacos'
export type ConnectionActionSurface = 'source' | 'redis' | 'execution'

/** 不属于连接右侧面板、由宿主/表单直接处理的动作；新增时必须在这里登记。 */
export const UNSCOPED_CONNECTION_ACTIONS = [
  'activate', 'workbench', 'workbench-tabs', 'connection-visible-schemas', 'connection-state', 'organize', 'connection-move',
  'import-connections', 'sync-navicat', 'import-queries', 'navicat-scan', 'disconnect', 'remove', 'update', 'test', 'connect',
  'connection-start', 'connection-cancel', 'connection-stop-recovery', 'connection-resume-recovery',
  'execution-persistence-retry', 'sqlite-pick',
  // L3 页签记录：宿主按 paneId 直接处理，不经过任何连接右侧面板。
  'pane-close', 'pane-draft',
] as const

const SOURCE = new Set<string>(CONNECTION_SOURCE_API_ACTIONS)
const REDIS = new Set<string>(CONNECTION_REDIS_API_ACTIONS)
const EXECUTION = new Set<string>(CONNECTION_EXECUTION_API_ACTIONS)
const UNSCOPED = new Set<string>(UNSCOPED_CONNECTION_ACTIONS)

/** 门禁用：每个 API 动作必须能在某个作用域可达，或显式登记为不经过右侧面板。 */
export function unregisteredConnectionActions(): string[] {
  return CONNECTION_API_ACTIONS.filter(action => !SOURCE.has(action) && !REDIS.has(action) && !EXECUTION.has(action) && !UNSCOPED.has(action))
}

export function connectionActionScope(family: ConnectionActionFamily) {
  return {
    family,
    source: (action: string) => SOURCE.has(action) && (action !== 'nacos-request' || family === 'nacos'),
    // Redis 家族由宿主按连接类型校验；客户端只做动作表面准入，避免离线 owner 无法构造家族。
    redis: (action: string) => REDIS.has(action),
    execution: (action: string) => EXECUTION.has(action),
  }
}

function scopeError(surface: ConnectionActionSurface): string {
  if (surface === 'source') return '当前连接工作区不支持此数据源操作。'
  if (surface === 'redis') return '当前连接工作区不支持此 Redis 操作。'
  return '当前连接工作区不支持此执行操作。'
}

/** 单点准入：区分“动作未登记”与“本作用域/家族禁止”，不再由三份 Set 各自报错。 */
export function assertConnectionAction(family: ConnectionActionFamily, surface: ConnectionActionSurface, action: string): void {
  if (!SOURCE.has(action) && !REDIS.has(action) && !EXECUTION.has(action) && !UNSCOPED.has(action)) {
    throw new Error(`动作未登记：${action}。请先加入 CONNECTION_API_ACTIONS 与对应作用域。`)
  }
  const scope = connectionActionScope(family)
  const allowed = surface === 'source' ? scope.source(action) : surface === 'redis' ? scope.redis(action) : scope.execution(action)
  if (!allowed) throw new Error(`${scopeError(surface)}（${action}）`)
}
