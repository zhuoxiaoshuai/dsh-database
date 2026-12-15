export type ResourceState = { id: string; epoch: number; state: 'connecting' | 'ready' | 'degraded' | 'offline' | 'retired'; category?: string }
export type ResourceRef = { id: string; epoch: number }
export type CleanupResult = { status: 'released' | 'isolated' | 'failed'; resources?: ResourceRef[] }
/** Common transport header. Payload semantics belong to the selected source. */
export type WorkerReply<T = unknown> = {
  resource?: ResourceState; resourceId?: string; resourceEpoch?: number
  resources?: ResourceRef[]; cleanupPending?: boolean; cleanup?: CleanupResult
  reason?: string; stage?: string; operation?: string; vendorCode?: number; sqlState?: string
  requestId?: string; ready?: boolean; ok?: boolean; cancelled?: boolean; closed?: boolean
  /** 共享载体上的归属标：一个 worker 服务多个连接时，回程必须带上 connectionId 才能正确分发。 */
  connectionId?: string
  result?: T; error?: string; code?: string; category?: string; connectionCategory?: string
  health?: 'connecting' | 'ready' | 'degraded' | 'offline' | 'closed'; effect?: string; phase?: string; databaseCode?: string
  progress?: Record<string, unknown>; sqlProgress?: Record<string, unknown>; steps?: unknown; batch?: unknown
}
export function workerReplyHeaderValid(value: unknown): value is WorkerReply {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  for (const key of ['requestId', 'error', 'code', 'category', 'connectionCategory', 'health', 'effect', 'phase', 'databaseCode', 'reason', 'connectionId']) {
    if (row[key] !== undefined && typeof row[key] !== 'string') return false
  }
  for (const key of ['ready', 'ok', 'cancelled', 'closed', 'cleanupPending']) if (row[key] !== undefined && typeof row[key] !== 'boolean') return false
  if (row.cleanup !== undefined && (!row.cleanup || typeof row.cleanup !== 'object' || !['released','isolated','failed'].includes(String((row.cleanup as Record<string,unknown>).status)))) return false
  const refsValid=(refs:unknown)=>Array.isArray(refs)&&refs.every(ref=>ref&&typeof ref==='object'&&typeof ref.id==='string'&&ref.id.length>0&&Number.isSafeInteger(ref.epoch)&&ref.epoch>=0)
  if(row.resources!==undefined&&!refsValid(row.resources))return false
  if(row.cleanup && (row.cleanup as Record<string,unknown>).resources!==undefined&&!refsValid((row.cleanup as Record<string,unknown>).resources))return false
  if (row.health !== undefined && !['connecting', 'ready', 'degraded', 'offline', 'closed'].includes(String(row.health))) return false
  if (row.sqlProgress !== undefined && (!row.sqlProgress || typeof row.sqlProgress !== 'object' || Array.isArray(row.sqlProgress))) return false
  if (row.resourceId !== undefined && typeof row.resourceId !== 'string') return false
  if (row.resourceEpoch !== undefined && (!Number.isSafeInteger(row.resourceEpoch) || Number(row.resourceEpoch) < 0)) return false
  if (row.resource !== undefined) {
    if (!row.resource || typeof row.resource !== 'object' || Array.isArray(row.resource)) return false
    const resource = row.resource as Record<string, unknown>
    if (typeof resource.id !== 'string' || !resource.id || resource.id.length > 180 || !Number.isSafeInteger(resource.epoch) || Number(resource.epoch) < 0
      || !['connecting', 'ready', 'degraded', 'offline', 'retired'].includes(String(resource.state)) || (resource.category !== undefined && typeof resource.category !== 'string')) return false
  }
  return true
}
