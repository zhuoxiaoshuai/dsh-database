import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import { redisKeySlot, redisParameterHint } from './completion.ts'
import type { RedisCommandMetadata } from './completion.ts'
import { RedisCommandEditor } from './command-editor.tsx'
import { RedisOverview } from './overview.tsx'
import { RedisResultView } from './result.tsx'
import type { RedisKeySuggestResult } from '../../shared/redis-result.ts'
import { mergeCachedKeys, removeCachedKey } from './key-cache.ts'
import { redisCommandDatabase, redisQueryRoot, redisRootIsQueries, redisSelectedDatabase } from '../../shared/data-sources/redis.ts'
import type { StandardSourceBindings } from '../data-sources/types.ts'

type Suggestion = 'loading' | 'partial' | 'complete' | 'failed'
type EditorContext = { bridge: WorkspaceBridge; connection: Connection; database: string; keys: readonly string[]; metadata?: RedisCommandMetadata; ensureMetadata?(): Promise<RedisCommandMetadata>; onSuggestion(status: Suggestion): void }

export function RedisQueryEditor({ value, onChange, onRun, editorContext, disabled }: { value: string; onChange(value: string): void; onRun(value: string): void; editorContext?: unknown; disabled?: boolean }): React.ReactElement {
  const ctx = editorContext as EditorContext | undefined
  if (!ctx) throw new Error('Redis 命令编辑器缺少工作区上下文。')
  useEffect(() => { void ctx.ensureMetadata?.().catch(() => {}) }, [ctx.ensureMetadata])
  return <RedisCommandEditor disabled={disabled} value={value} onChange={onChange} onRun={onRun} onCursorChange={() => {}} keys={ctx.keys} metadata={ctx.metadata}
    identity={`${ctx.connection.id}:${ctx.connection.generation ?? ''}:${ctx.database}`}
    onKeySuggestionStatus={ctx.onSuggestion}
    suggestKeys={async (prefix, signal) => {
      if (!ctx.bridge.redis || !ctx.connection.live) throw new Error('请先连接 Redis。')
      return ctx.bridge.redis(ctx.connection, 'redis-key-suggest', { prefix, database: ctx.database }, signal) as unknown as RedisKeySuggestResult
    }} />
}

function hintFor(text: string, status: Suggestion, metadata?: RedisCommandMetadata): string | undefined {
  const base = redisParameterHint(text, metadata)
  if (!base) return undefined
  if (!redisKeySlot(text, text.length, metadata)) return base
  const note = status === 'loading' ? '正在限量查找 Key，候选可能不完整'
    : status === 'failed' ? '查找失败，仍可手工输入 Key'
    : status === 'complete' ? '本轮 Key 扫描已完成'
    : 'Key 候选可能不完整'
  return `${base} · ${note}`
}

function redisStatus(connection: Connection): string {
  const settings = connection.settings && 'redisMode' in connection.settings ? connection.settings : undefined
  if (settings?.redisMode === 'cluster') return '集群'
  if (settings?.redisMode === 'sentinel') return `哨兵 · ${settings.sentinelMaster || ''}`
  return '单机'
}

export function useRedisBindings(bridge: WorkspaceBridge, connection: Connection, refreshToken = 0, catalogRoot = '', onCatalogRoot?: (id: string) => void): StandardSourceBindings {
  const selectedDatabase = redisSelectedDatabase(connection, catalogRoot)
  const commandDatabase = redisCommandDatabase(connection, catalogRoot)
  // 左树「查询」节点与对象页签的分类共用 catalogRoot：有外部通道时受控，独立面板退回本地状态。
  const objectScope = redisRootIsQueries(catalogRoot) ? 'queries' : 'objects'
  const onObjectScope = (scope: 'objects' | 'queries') => onCatalogRoot?.(scope === 'queries' ? redisQueryRoot(commandDatabase) : commandDatabase)
  const [history, setHistory] = useState<string[]>([])
  const [suggestion, setSuggestion] = useState<Suggestion>('partial')
  const [keys, setKeys] = useState<string[]>([])
  const identity = `${connection.id}\0${connection.generation || ''}\0${selectedDatabase}`
  const identityRef = React.useRef(identity)
  identityRef.current = identity
  const metadataKey = `${connection.id}\0${connection.generation || ''}`
  const metadataKeyRef = useRef(metadataKey)
  metadataKeyRef.current = metadataKey
  const [metadata, setMetadata] = useState<RedisCommandMetadata>()
  const metadataCache = useRef(new Map<string, Promise<RedisCommandMetadata>>())
  useEffect(() => { setMetadata(undefined) }, [metadataKey])
  const ensureMetadata = useCallback(() => {
    let pending = metadataCache.current.get(metadataKey)
    if (!pending) {
      if (!bridge.redis) return Promise.reject(new Error('Redis 对象读取通道不可用。'))
      pending = bridge.redis(connection, 'redis-metadata', {}).then(result => result as unknown as RedisCommandMetadata)
      metadataCache.current.set(metadataKey, pending)
      pending.then(value => { if (metadataKeyRef.current === metadataKey) setMetadata(value) }).catch(() => { metadataCache.current.delete(metadataKey) })
    }
    return pending
  }, [bridge, connection, metadataKey])
  useEffect(() => { setHistory([]); setSuggestion('partial'); setKeys([]) }, [connection.id, connection.generation])
  useEffect(() => { setKeys([]); setSuggestion('partial') }, [selectedDatabase])
  const onKeys = (found: readonly string[]) => { if (identityRef.current === identity) setKeys(previous => mergeCachedKeys(previous, found)) }
  const onKeyChange = (change: { operation: 'add' | 'remove' | 'rename'; name: string; next?: string }) => {
    if (identityRef.current !== identity) return
    setKeys(previous => change.operation === 'add' ? mergeCachedKeys(previous, [change.name])
      : change.operation === 'rename' ? mergeCachedKeys(removeCachedKey(previous, change.name), change.next ? [change.next] : [])
        : removeCachedKey(previous, change.name))
  }
  return { sourceName: 'Redis', queryTabLabel: '命令台', initialQuery: 'PING', status: redisStatus(connection),
    ...(onCatalogRoot ? { objectScope, onObjectScope } : {}),
    executionContext: { database: commandDatabase }, executionContextKey: commandDatabase, executionContextLabel: `Redis · DB ${commandDatabase}`,
    editorContext: { bridge, connection, database: commandDatabase, keys, metadata, ensureMetadata, onSuggestion: (value: Suggestion) => { if (identityRef.current === identity) setSuggestion(value) } },
    overview: () => <RedisOverview bridge={bridge} connection={connection} refreshToken={refreshToken} database={selectedDatabase || commandDatabase} onKeys={onKeys} onKeyChange={onKeyChange} />,
    Editor: RedisQueryEditor, Result: RedisResultView, hint: text => hintFor(text, suggestion, metadata),
    queryFooter: setText => history.length > 0 ? <details className="db-redis-command-history" onKeyDown={event => {
      const panel = event.currentTarget as HTMLDetailsElement
      // 冒泡阶段挂在本 <details> 上（非 window/document）。仅当面板已展开、且焦点不在输入类元素时生效，
      // 避免与网格查找条、编辑器自身的 Esc 语义互相抢键。
      if (event.key !== 'Escape' || !panel.open) return
      if ((event.target as HTMLElement | null)?.closest('input,textarea,select,[contenteditable="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      panel.open = false
    }}><summary>本页命令历史</summary>{history.map((item, index) => <button key={`${item}:${index}`} type="button" className="db-text-button" title={'原样回填；带 \\xNN 的参数按字节执行'} onClick={() => setText(item)}>{item.slice(0, 100)}</button>)}</details> : null,
    runText: async (text, signal) => {
        if (!bridge.executeText || !connection.live) throw new Error('请先连接 Redis。')
        const result = await bridge.executeText(connection, text, { database: commandDatabase }, signal)
        if (identityRef.current === identity && !signal?.aborted) setHistory(previous => [text, ...previous.filter(item => item !== text)].slice(0, 30))
        return result
      } }
}
