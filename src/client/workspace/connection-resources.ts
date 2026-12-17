import { useCallback, useEffect, useReducer, useRef } from 'react'
import type { Connection } from '../../shared/workbench.ts'
import type { ConnectionWorkspaceBridge } from './connection-workspace-bridge.ts'
import type { KafkaNames } from '../kafka/completion.ts'
import { mergeKafkaNames } from '../kafka/name-cache.ts'
import { mergeCachedKeys, removeCachedKey } from '../redis/key-cache.ts'
import type { RedisCommandMetadata } from '../redis/completion.ts'
import type { ExplorerPage } from '../../shared/explorer.ts'

/** 连接级共享资源按 scoped host 对象隔离：该对象只在 connection.id + generation 变化时重建，天然唯一。 */
type KafkaStore = { names: KafkaNames; listeners: Set<() => void>; prefetched: boolean }
const kafkaStores = new WeakMap<object, KafkaStore>()

function kafkaStore(host: object): KafkaStore {
  let store = kafkaStores.get(host)
  if (!store) {
    store = { names: { topics: [], groups: [] }, listeners: new Set(), prefetched: false }
    kafkaStores.set(host, store)
  }
  return store
}

function notify(listeners: Set<() => void>) { for (const listener of listeners) listener() }

/** Kafka 补全名称缓存：同一连接 id+generation 的所有命令台/对象页共享一份，隐藏页签不重建、不重复预取。 */
export function useKafkaConnectionNames(host: ConnectionWorkspaceBridge, connection: Connection) {
  const store = kafkaStore(host)
  const [, rerender] = useReducer((value: number, _action: number) => value + 1, 0)
  useEffect(() => {
    const listener = () => rerender(1)
    store.listeners.add(listener)
    return () => { store.listeners.delete(listener) }
  }, [store])
  const liveRef = useRef(connection.live)
  liveRef.current = connection.live
  useEffect(() => {
    const explorer = host.explorer
    if (!connection.live || !explorer || store.prefetched) return
    store.prefetched = true
    const controller = new AbortController()
    let settled = false
    const collect = async () => {
      try {
        const [topicPage, groupPage] = await Promise.all([
          explorer(connection, 'list', {}, controller.signal) as Promise<ExplorerPage>,
          explorer(connection, 'list', { parent: 'folder:groups' }, controller.signal) as Promise<ExplorerPage>,
        ])
        if (controller.signal.aborted) return
        settled = true
        onNames({ topics: topicPage.nodes.map(node => node.title), groups: groupPage.nodes.map(node => node.title) })
      } catch { /* 名称只服务于补全，失败不打断工作区 */ }
    }
    void collect()
    return () => {
      controller.abort()
      if (!settled) store.prefetched = false
    }
  }, [host, connection.id, connection.generation, connection.live])
  const onNames = useCallback((incoming: Partial<KafkaNames>) => {
    const next = mergeKafkaNames(store.names, incoming)
    if (next === store.names) return
    store.names = next
    notify(store.listeners)
  }, [store])
  return { names: store.names, onNames }
}

type Suggestion = 'loading' | 'partial' | 'complete' | 'failed'
type RedisStore = {
  keys: Map<string, string[]>
  metadata?: RedisCommandMetadata
  metadataPromise?: Promise<RedisCommandMetadata>
  history: string[]
  suggestions: Map<string, Suggestion>
  listeners: Set<() => void>
}
const redisStores = new WeakMap<object, RedisStore>()

function redisStore(host: object): RedisStore {
  let store = redisStores.get(host)
  if (!store) {
    store = { keys: new Map(), history: [], suggestions: new Map(), listeners: new Set() }
    redisStores.set(host, store)
  }
  return store
}

/**
 * Redis 连接缓存桶：Key 候选按 database 分开，命令元数据、命令历史和补全状态按连接 id+generation 共享；
 * 同连接多个命令台页签共用这一份，不各自复制。
 */
export function useRedisConnectionResource(host: ConnectionWorkspaceBridge, connection: Connection, database: string) {
  const store = redisStore(host)
  const [, rerender] = useReducer((value: number, _action: number) => value + 1, 0)
  useEffect(() => {
    const listener = () => rerender(1)
    store.listeners.add(listener)
    return () => { store.listeners.delete(listener) }
  }, [store])
  const keys = store.keys.get(database) || []
  const metadata = store.metadata
  const ensureMetadata = useCallback(() => {
    if (store.metadataPromise) return store.metadataPromise
    if (!host.redis) return Promise.reject(new Error('Redis 对象读取通道不可用。'))
    const pending = host.redis(connection, 'redis-metadata', {}).then(result => {
      store.metadata = result as unknown as RedisCommandMetadata
      notify(store.listeners)
      return store.metadata
    }).catch(error => {
      store.metadataPromise = undefined
      throw error
    })
    store.metadataPromise = pending
    return pending
  }, [host, connection, store])
  const onKeys = useCallback((found: readonly string[]) => {
    const previous = store.keys.get(database) || []
    const next = mergeCachedKeys(previous, found)
    if (next === previous || (next.length === previous.length)) return
    store.keys.set(database, next)
    notify(store.listeners)
  }, [database, store])
  const onKeyChange = useCallback((change: { operation: 'add' | 'remove' | 'rename'; name: string; next?: string }) => {
    const previous = store.keys.get(database) || []
    const next = change.operation === 'add' ? mergeCachedKeys(previous, [change.name])
      : change.operation === 'rename' ? mergeCachedKeys(removeCachedKey(previous, change.name), change.next ? [change.next] : [])
        : removeCachedKey(previous, change.name)
    store.keys.set(database, next)
    notify(store.listeners)
  }, [database, store])
  const onSuggestion = useCallback((status: Suggestion) => {
    if ((store.suggestions.get(database) || 'partial') === status) return
    store.suggestions.set(database, status)
    notify(store.listeners)
  }, [database, store])
  const addHistory = useCallback((text: string) => {
    const next = [text, ...store.history.filter(item => item !== text)].slice(0, 30)
    store.history = next
    notify(store.listeners)
  }, [store])
  return {
    keys,
    metadata,
    ensureMetadata,
    onKeys,
    onKeyChange,
    history: store.history,
    suggestion: store.suggestions.get(database) || 'partial' as Suggestion,
    onSuggestion,
    addHistory,
  }
}

