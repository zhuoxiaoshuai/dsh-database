import type { CatalogResult } from '../shared/workbench.ts'
import { catalogSchemaName } from '../shared/workbench.ts'
import type { ConnectionEntry as Entry } from './connection-runtime.ts'
import type { ServiceRequest } from './connection-service-support.ts'
import { catalogPersistKey, type CatalogPersistStore } from './catalog-persist.ts'

export interface CatalogCacheHost {
  cache: Map<string, { time: number; value: CatalogResult; stale?: boolean }>
  catalogPersist: CatalogPersistStore
  dropCache(id: string, generation?: string, scope?: ServiceRequest): void
}

/** 服务拥有两层存储。这里只决定哪些请求可命中、可发布及需要失效。 */
export class CatalogCache {
  private readonly host: CatalogCacheHost
  constructor(host: CatalogCacheHost) { this.host = host }

  rememberSchemas(entry: Entry, input: ServiceRequest, result: CatalogResult): void {
    if (input.kind !== 'schemas' || !Array.isArray(result.items)) return
    const names = result.items.map(catalogSchemaName).filter(Boolean)
    // 只做并集：catalog 是分页/搜索的局部视图，缓存命中时还会重放单页；
    // 用某一页覆盖会让“已知库”在翻页/重放之间来回缩水（例如把已授权的库从归属表里删掉）。
    entry.connection = { ...entry.connection, databases: [...new Set([...(entry.connection.databases || []), ...names])] }
  }
  catalogCacheKey(id: string, generation: unknown, { background: _background, refresh: _refresh, ...input }: ServiceRequest): string {
    return JSON.stringify([id, generation, input])
  }
  /** 只有列表类目录结果落盘；搜索是局部视图，不参与持久缓存。 */
  persistKey(entry: Entry, input: ServiceRequest): string | undefined {
    const kind = input.kind || ''
    if (kind !== 'tables' && kind !== 'schemas') return
    if (input.search || Array.isArray(input.schemas)) return
    const { background: _background, refresh: _refresh, ...rest } = input
    const settings = entry.connection.settings as { host?: unknown; port?: unknown; username?: unknown; database?: unknown; tenant?: unknown; cluster?: unknown; protocol?: unknown; contextPath?: unknown; oracleMode?: unknown } | undefined
    const identity = [
      entry.connection.dialect,
      settings?.host ?? '',
      settings?.port ?? 0,
      settings?.username ?? '',
      settings?.database ?? entry.connection.database,
      // 同主机同账号但租户/实例不同的目录不是同一份，必须分开。
      settings?.tenant ?? '',
      settings?.cluster ?? '',
      settings?.protocol ?? '',
      settings?.contextPath ?? '',
      settings?.oracleMode ?? '',
    ]
    return catalogPersistKey(identity, rest)
  }
  cachedCatalog(entry: Entry, input: ServiceRequest): { value: CatalogResult; stale: boolean } | undefined {
    if (input.refresh || Array.isArray(input.schemas)) return
    const key = this.catalogCacheKey(entry.connection.id, entry.connection.generation, input)
    const cached = this.host.cache.get(key)
    if (cached && Date.now() - cached.time < 60000) {
      this.host.cache.delete(key)
      this.host.cache.set(key, cached)
      this.rememberSchemas(entry, input, cached.value)
      return { value: structuredClone(cached.value), stale: cached.stale === true }
    }
    // 内存未命中再看落盘快照：先返回上次的结果，由调用方安排后台刷新。
    const persistKey = this.persistKey(entry, input)
    const persisted = persistKey ? this.host.catalogPersist.get(persistKey) : undefined
    if (!persisted) return
    this.host.cache.set(key, { time: Date.now(), value: persisted, stale: true })
    this.rememberSchemas(entry, input, persisted)
    return { value: structuredClone(persisted), stale: true }
  }
  /** 落盘只保存列表类快照；不可用/被降级的结果不落盘，避免把失败固化成缓存。 */
  persistCatalog(entry: Entry, input: ServiceRequest, result: CatalogResult): void {
    const persistKey = this.persistKey(entry, input)
    if (!persistKey || result.status === 'unavailable') return
    this.host.catalogPersist.set(persistKey, result, { connectionId: entry.connection.id, kind: input.kind || '', ...(input.schema ? { schema: input.schema } : {}) })
  }

  /** 显式刷新在入队前失效：排队超时/读取失败也不能让旧结果继续充当有效缓存。 */
  invalidateRefresh(id: string, generation: unknown, input: ServiceRequest): void {
    this.host.dropCache(id, typeof generation === 'string' ? generation : undefined, input)
    this.host.catalogPersist.drop?.({
      connectionId: id,
      ...(typeof input.schema === 'string' && input.schema.trim() ? { schema: input.schema } : {}),
    })
  }
  /** 只负责生成缓存键与检查命中；显式刷新的失效已在 request() 入队前完成。 */
  prepare(id: string, generation: unknown, entry: Entry, input: ServiceRequest) {
    const key = this.catalogCacheKey(id, generation, input)
    return { key, hit: this.cachedCatalog(entry, input)?.value }
  }

  publish(key: string, entry: Entry, input: ServiceRequest, result: CatalogResult): void {
    // 批量目录结果按请求里的库列表临时取得，不写内存/持久缓存，也不更新连接的库清单。
    if (Array.isArray(input.schemas)) return
    const cache = this.host.cache
    if (cache.size >= 64) {
      // 优先淘汰占用最多的连接中最久未命中的一项，保持并列时的遍历顺序。
      const counts = new Map<string, number>()
      for (const cachedKey of cache.keys()) {
        const connectionId = JSON.parse(cachedKey)[0]
        counts.set(connectionId, (counts.get(connectionId) || 0) + 1)
      }
      const largest = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0]
      const victim = [...cache.keys()].find(cachedKey => JSON.parse(cachedKey)[0] === largest)
      if (victim) cache.delete(victim)
    }
    cache.set(key, { time: Date.now(), value: result })
    this.rememberSchemas(entry, input, result)
    this.persistCatalog(entry, input, result)
  }

  invalidateMaintenance(id: string, input: ServiceRequest): void {
    this.host.dropCache(id, undefined, input)
    this.host.catalogPersist.drop({ connectionId: id })
  }

  /** cleanup 不可枚举。只在本次返回值上传递给配额结算，不能由缓存命中重放。 */
  copyResult(result: CatalogResult): CatalogResult {
    const copy = structuredClone(result)
    const { cleanup } = result as { cleanup?: Promise<void> }
    if (cleanup) Object.defineProperty(copy, 'cleanup', { value: cleanup })
    return copy
  }
}
