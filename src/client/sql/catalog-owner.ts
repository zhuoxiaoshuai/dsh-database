import {SchemaCache} from '../schema/schema-cache.ts'
import type {Connection, WorkspaceBridge} from '../../shared/workbench.ts'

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
      else if (next.generation !== previous.generation) this.cache.adoptGeneration(previous, next)
    }
    this.seen = connections
  }
  dispose(): void {
    this.unsubscribe?.()
    this.cache?.cancelPending()
    this.cache = undefined
    this.seen = []
    this.unsubscribe = undefined
  }
}
