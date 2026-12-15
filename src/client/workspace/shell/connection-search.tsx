import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {
  catalogSchemaName, isAbortError, visibleCatalogChildren,
  type Connection, type ConnectionFolder,
} from '../../../shared/workbench.ts'
import {clientWorkspaceDescriptor} from '../../../shared/data-sources/registry.ts'
import {dialectCapabilities} from '../../../shared/dialect-capabilities.ts'
import {DEFAULT_PREFETCH_CONCURRENCY, type SchemaCache} from '../../schema/schema-cache.ts'

/** 即时层防抖：输入停止后 200ms 再过滤已加载节点，仍在 250ms 要求内。 */
const SEARCH_DEBOUNCE_MS = 200
/** 触发「搜索全部」所需的最少字符数：1 个字符只搜本地层。 */
export const SEARCH_ALL_MIN_LENGTH = 2
/** 单个库对象数达到该值时在进度里提示，避免用户以为卡死。 */
const LARGE_SCHEMA_TABLES = 500

/** 一个连接在已加载目录里的命中情况。 */
export type ConnectionSearchHit = {
  /** 有命中内容的库名（库名命中，或库内表/视图命中） */
  schemas: Set<string>
}

/** 即时层索引：只读缓存，不触发任何请求。 */
export type ConnectionSearchIndex = {
  connections: Map<string, ConnectionSearchHit>
  /** 命中条目数：连接名 + 文件夹名 + 库名 + 表/视图名 */
  found: number
  /** 已读到库列表、但对象列表尚未加载的可见库数 */
  pendingSchemas: number
  /** 目录列表本身尚未加载的在线连接数 */
  pendingConnections: number
}

const EMPTY_INDEX: ConnectionSearchIndex = {
  connections: new Map(),
  found: 0,
  pendingSchemas: 0,
  pendingConnections: 0,
}

/** 连接当前可见的库名；筛选名单、大小写规则与顺序都与对象树一致。 */
function visibleSchemaNames(connection: Connection, rows: readonly Record<string, unknown>[]): string[] {
  const children = rows.flatMap(row => {
    const name = catalogSchemaName(row)
    return name ? [{id: name, label: name}] : []
  })
  return visibleCatalogChildren(
    children,
    connection.workbench?.visibleSchemas,
    {caseInsensitive: dialectCapabilities(connection.dialect).namespaceCaseInsensitive},
  ).map(child => child.id)
}

/**
 * 建立即时层索引。
 * 只遍历已加载的库/表缓存：未连接或未加载的连接只按名字命中，不产生请求。
 */
export function buildConnectionSearchIndex(input: {
  connections: readonly Connection[]
  folders: readonly ConnectionFolder[]
  cache: SchemaCache
  query: string
}): ConnectionSearchIndex {
  const needle = input.query.trim().toLocaleLowerCase()
  if (!needle) return EMPTY_INDEX
  const hit = (value: string) => value.toLocaleLowerCase().includes(needle)
  const connections = new Map<string, ConnectionSearchHit>()
  let found = 0
  let pendingSchemas = 0
  let pendingConnections = 0
  for (const connection of input.connections) {
    const matched = hit(connection.name)
    const schemas = new Set<string>()
    if (clientWorkspaceDescriptor(connection.dialect).showsSchemaTree) {
      const rows = input.cache.schemasSnapshot(connection)
      if (!rows) {
        // 库列表未知：只有在线的连接才值得去远端补，未连接的只按名字命中。
        if (connection.live) pendingConnections += 1
      } else {
        for (const name of visibleSchemaNames(connection, rows)) {
          const schemaMatched = hit(name)
          if (schemaMatched) found += 1
          const objects = input.cache.tablesSnapshot(connection, name)
          if (!objects) {
            if (connection.live) pendingSchemas += 1
            if (schemaMatched) schemas.add(name)
            continue
          }
          let objectMatched = false
          for (const object of objects) {
            if (!hit(object.name)) continue
            objectMatched = true
            found += 1
          }
          if (schemaMatched || objectMatched) schemas.add(name)
        }
      }
    }
    if (matched) found += 1
    if (matched || schemas.size) connections.set(connection.id, {schemas})
  }
  for (const folder of input.folders) if (hit(folder.name)) found += 1
  return {connections, found, pendingSchemas, pendingConnections}
}

export type SearchAllProgress = {done: number; total: number; current: string; large: string}

type SearchTask = {connection: Connection; schema?: string}

/**
 * 显式触发的全量搜索：只为「已读到库列表、但对象列表未加载」的库补一次目录请求。
 * 并发沿用目录预取上限 4，同连接串行；取消时已加载的缓存保留，下次无需重拉。
 */
export async function runSearchAll(input: {
  connections: readonly Connection[]
  cache: SchemaCache
  signal: AbortSignal
  concurrency?: number
  onProgress?(progress: SearchAllProgress): void
}): Promise<void> {
  const {cache, signal} = input
  const concurrency = Math.max(1, input.concurrency ?? DEFAULT_PREFETCH_CONCURRENCY)
  const tasks: SearchTask[] = []
  const queued = new Set<string>()
  const schedule = (task: SearchTask) => {
    const key = task.schema ? `${task.connection.id}\0${task.schema}` : task.connection.id
    if (queued.has(key)) return
    queued.add(key)
    tasks.push(task)
  }
  for (const connection of input.connections) {
    if (!connection.live || !clientWorkspaceDescriptor(connection.dialect).showsSchemaTree) continue
    const rows = cache.schemasSnapshot(connection)
    if (!rows) {
      schedule({connection})
      continue
    }
    for (const name of visibleSchemaNames(connection, rows)) {
      if (!cache.tablesSnapshot(connection, name)) schedule({connection, schema: name})
    }
  }
  let done = 0
  let total = tasks.length
  let current = ''
  let large = ''
  const report = () => input.onProgress?.({done, total, current, large})
  report()
  const activeConnections = new Set<string>()
  const run = async (task: SearchTask) => {
    activeConnections.add(task.connection.id)
    current = task.schema ? `${task.connection.name} · ${task.schema}` : `${task.connection.name} · 读取库列表`
    report()
    // 逐个库读取时无法预知对象数：超过 1.5s 就提示「对象较多」，避免用户以为卡死。
    const slowTimer = setTimeout(() => {
      if (signal.aborted || !task.schema) return
      large = `${task.schema} 对象较多，仍在读取`
      report()
    }, 1500)
    try {
      if (task.schema) {
        const objects = await cache.loadTables(task.connection, task.schema, {signal, background: true, quiet: true})
        if (objects.length >= LARGE_SCHEMA_TABLES) large = `${task.schema} 含 ${objects.length} 个对象`
      } else {
        const rows = await cache.loadSchemas(task.connection, {signal, background: true, quiet: true})
        for (const name of visibleSchemaNames(task.connection, rows)) {
          if (cache.tablesSnapshot(task.connection, name)) continue
          schedule({connection: task.connection, schema: name})
        }
        total = Math.max(total, done + tasks.length)
      }
    } catch (error) {
      // 取消要立刻停下；单个库读取失败不应中断整轮搜索。
      if (isAbortError(error)) return
    } finally {
      clearTimeout(slowTimer)
      activeConnections.delete(task.connection.id)
      done += 1
      total = Math.max(total, done)
      report()
    }
  }
  await new Promise<void>(resolve => {
    let active = 0
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      resolve()
    }
    const drain = () => {
      if (finished) return
      if (!signal.aborted) {
        while (active < concurrency) {
          const index = tasks.findIndex(task => !activeConnections.has(task.connection.id))
          if (index < 0) break
          const task = tasks.splice(index, 1)[0]
          active += 1
          void run(task).catch(() => {}).finally(() => {
            active -= 1
            drain()
          })
        }
      }
      if (active === 0 && (!tasks.length || signal.aborted)) finish()
    }
    drain()
  })
}

export type SearchAllStatus = {running: boolean; done: number; total: number; current: string; large: string}

const IDLE_STATUS: SearchAllStatus = {running: false, done: 0, total: 0, current: '', large: ''}

export type ConnectionSearchState = {
  /** 防抖后的查询词，树的高亮与过滤都用它 */
  query: string
  index: ConnectionSearchIndex
  status: SearchAllStatus
  start(): void
  cancel(): void
}

/** 连接树搜索状态：即时层索引 + 显式触发、可取消的全量搜索。 */
export function useConnectionSearch(input: {
  connections: readonly Connection[]
  folders: readonly ConnectionFolder[]
  cache: SchemaCache
  /** 目录缓存版本号；变化时重建即时层索引 */
  cacheTick: number
  query: string
  delayMs?: number
}): ConnectionSearchState {
  const delayMs = input.delayMs ?? SEARCH_DEBOUNCE_MS
  const [settled, setSettled] = useState(input.query)
  const [status, setStatus] = useState<SearchAllStatus>(IDLE_STATUS)
  const controller = useRef<AbortController>()
  const running = useRef(false)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(input.query), delayMs)
    return () => clearTimeout(timer)
  }, [input.query, delayMs])
  const index = useMemo(
    () => buildConnectionSearchIndex({connections: input.connections, folders: input.folders, cache: input.cache, query: settled}),
    [input.connections, input.folders, input.cache, input.cacheTick, settled],
  )
  // 查询词变化：停止旧任务并清空进度，避免连续输入时请求叠加。
  useEffect(() => {
    controller.current?.abort()
    setStatus(IDLE_STATUS)
  }, [settled])
  useEffect(() => () => { controller.current?.abort() }, [])
  const start = useCallback(() => {
    if (running.current || settled.trim().length < SEARCH_ALL_MIN_LENGTH) return
    const task = new AbortController()
    controller.current = task
    running.current = true
    setStatus({...IDLE_STATUS, running: true})
    void runSearchAll({
      connections: input.connections,
      cache: input.cache,
      signal: task.signal,
      onProgress: progress => setStatus(current => current.running ? {...current, ...progress} : current),
    }).catch(() => {}).finally(() => {
      running.current = false
      if (controller.current === task) controller.current = undefined
      setStatus(current => ({...current, running: false}))
    })
  }, [settled, input.connections, input.cache])
  const cancel = useCallback(() => { controller.current?.abort() }, [])
  return {query: settled, index, status, start, cancel}
}

/** 结果区顶部提示条：命中数、未加载库数、搜索全部入口与进度/取消。 */
export function ConnectionSearchNotice({query, index, status, onStart, onCancel}: {
  query: string
  index: ConnectionSearchIndex
  status: SearchAllStatus
  onStart(): void
  onCancel(): void
}): React.ReactElement | null {
  const trimmed = query.trim()
  if (!trimmed) return null
  if (status.running) {
    const detail = [status.current, status.large].filter(Boolean).join(' · ')
    return <div className="db-conn-search-notice is-progress" role="status" aria-live="polite">
      <span className="db-spinner" aria-hidden="true" />
      <span className="db-conn-search-text" title={detail || undefined}>正在查找 {status.done}/{status.total}{detail ? ` · ${detail}` : ''}</span>
      <button type="button" className="db-text-button" onClick={onCancel}>取消</button>
    </div>
  }
  const pending = index.pendingSchemas + index.pendingConnections
  const segments = [`已找到 ${index.found} 条`]
  if (index.pendingSchemas) segments.push(`还有 ${index.pendingSchemas} 个库未加载`)
  if (index.pendingConnections) segments.push(`${index.pendingConnections} 个连接未读取目录`)
  if (status.large) segments.push(status.large)
  if (pending && trimmed.length < SEARCH_ALL_MIN_LENGTH) segments.push(`输入 ${SEARCH_ALL_MIN_LENGTH} 个字符后可搜索全部`)
  return <div className="db-conn-search-notice" role="status" aria-live="polite">
    {segments.map(segment => <span key={segment} className="db-conn-search-seg">{segment}</span>)}
    {pending > 0 && trimmed.length >= SEARCH_ALL_MIN_LENGTH && <button type="button" className="db-text-button" onClick={onStart}>搜索全部</button>}
  </div>
}
