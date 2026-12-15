import { createRequestScope } from '../workspace/parts/request-scope.ts'
import { useEffect, useRef, useState } from 'react'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'

/**
 * 会话内缓存：同一个 ref 重新挂载（二级表反复展开/收起、页签回切）时先用上次结果渲染，
 * 再静默刷新，避免「占位文本 → 表格」交替造成的闪烁。key 含连接 id + 代次 + ref，按连接隔离。
 */
const CACHE_LIMIT = 80
const cache = new Map<string, unknown>()

/**
 * 读取单个 Kafka Explorer ref，按连接代次和 ref 隔离请求。
 * 抽到独立模块，避免详情面板与页内钻取组件互相导入形成运行时环。
 */
export function useKafkaInspection<T>(bridge: WorkspaceBridge, connection: Connection, ref: string, refreshToken = 0, enabled = true) {
  const identity = JSON.stringify([connection.id, connection.generation, ref])
  const [value, setValue] = useState<T | undefined>(() => cache.get(identity) as T | undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const scope = useRef(createRequestScope(identity)), active = useRef(identity), completed = useRef('')
  active.current = identity
  useEffect(() => {
    // 切 ref 时优先命中缓存；没有缓存才回到空态
    setValue(cache.get(identity) as T | undefined)
    setError('')
  }, [identity])
  useEffect(() => {
    scope.current.invalidate(identity)
    if (!ref || !connection.live || !enabled) { setBusy(false); return }
    if (completed.current === identity && version === 0 && refreshToken === 0) return
    const ticket = scope.current.latest('read')
    const current = () => active.current === identity && scope.current.isCurrent(ticket)
    setBusy(true); setError('')
    void bridge.explorer?.(connection, 'read', { ref, refresh: completed.current === identity || version > 0 || refreshToken > 0 }, ticket.signal)
      .then(result => {
        if (!current()) return
        completed.current = identity
        if (cache.size >= CACHE_LIMIT) { const oldest = cache.keys().next().value; if (oldest !== undefined) cache.delete(oldest) }
        cache.set(identity, result)
        setValue(result as T)
      })
      .catch(caught => { if (current()) setError(caught instanceof Error ? caught.message : '读取失败。') })
      .finally(() => { if (current()) setBusy(false); scope.current.finish(ticket) })
    return () => scope.current.cancel(ticket)
  }, [bridge, identity, connection.live, version, refreshToken, enabled])
  return { value, busy, error, refresh: () => setVersion(v => v + 1) }
}
