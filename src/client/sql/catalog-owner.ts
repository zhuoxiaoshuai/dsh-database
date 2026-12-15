import {SchemaCache} from '../schema/schema-cache.ts'
import type {Connection, WorkspaceBridge} from '../../shared/workbench.ts'

/**
 * 目录身份：目标（端点 / 实例 / 库 / 集群）变了就是另一份目录。
 * 只比较 generation 无法区分「崩溃后重连」和「用户改了连接设置」，后者沿用旧目录会显示另一个库的对象。
 */
function catalogTarget(connection: Connection): string {
  const settings = connection.settings as unknown as Record<string, unknown> | undefined
  if (!settings) return [connection.dialect, connection.database || ''].join('\0')
  return [
    connection.dialect,
    String(settings.host ?? ''), String(settings.port ?? ''), String(settings.username ?? ''),
    String(settings.database ?? ''), String(settings.filePath ?? ''), String(settings.instanceName ?? ''),
    String(settings.tenant ?? ''), String(settings.cluster ?? ''),
    String(settings.oracleMode ?? ''), String(settings.oracleDriverMode ?? ''),
    String(settings.protocol ?? ''), String(settings.contextPath ?? ''),
    String(settings.redisMode ?? ''), String(settings.sentinelMaster ?? ''),
    Array.isArray(settings.brokers) ? settings.brokers.join(',') : '', String(settings.tls === true),
  ].join('\0')
}

/** 工作区只有一份目录传输，与保留挂载的页签解耦。 */
export class CatalogOwner {
  private cache?: SchemaCache
  private host?: WorkspaceBridge
  private seen: readonly Connection[] = []
  private unsubscribe?: () => void
  get(host: WorkspaceBridge, connections: readonly Connection[], changed: () => void): SchemaCache {
    this.host = host
    if (!this.cache) {
      this.cache = new SchemaCache(
        (item, input, signal) => this.host!.catalog!(item, input, signal),
        { tableStats: this.host!.tableStats ? (item, input, signal) => this.host!.tableStats!(item, input, signal) : undefined },
      )
      this.seen = connections
      this.unsubscribe = this.cache.subscribe(changed)
    }
    return this.cache
  }
  sync(connections: readonly Connection[]): void {
    if (!this.cache) return
    for (const previous of this.seen) {
      const next = connections.find(item => item.id === previous.id)
      // 连接被移除才丢弃目录；只是载体换代（重连/崩溃恢复）时保留已渲染内容，交给缓存搬代次。
      if (!next) this.cache.invalidateConnection(previous)
      // 但连的是另一个库/实例时，旧代次的内容不属于新目标：直接丢弃，让新代次重新读取。
      else if (next.generation !== previous.generation) {
        if (catalogTarget(previous) === catalogTarget(next)) this.cache.adoptGeneration(previous, next)
        else this.cache.invalidateConnection(previous)
      }
    }
    this.seen = connections
  }
  dispose(): void {
    this.unsubscribe?.()
    this.cache?.cancelPending()
    this.cache = undefined
    this.host = undefined
    this.seen = []
    this.unsubscribe = undefined
  }
}
