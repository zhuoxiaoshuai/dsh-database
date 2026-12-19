import React, { useEffect } from 'react'
import type { Connection } from '../../shared/workbench.ts'
import type { ConnectionWorkspaceBridge } from '../workspace/connection-workspace-bridge.ts'
import { redisKeySlot, redisParameterHint } from './completion.ts'
import type { RedisCommandMetadata } from './completion.ts'
import { RedisCommandEditor } from './command-editor.tsx'
import { RedisOverview } from './overview.tsx'
import { RedisResultView } from './result.tsx'
import type { RedisKeySuggestResult } from '../../shared/redis-result.ts'
import { redisCommandDatabase, redisSelectedDatabase } from '../../shared/data-sources/redis.ts'
import { useRedisConnectionResource } from '../workspace/connection-resources.ts'
import { CommandAiTab, CommandObjectListTab, CommandQueryTab, createCommandQueryTab, type CommandEditorProps, type CommandResultProps, type CommandSourceConfig } from '../workspace/source/source-workspace.tsx'
import type { NavigationItem, WorkspaceNavigation } from '../workspace/source/workspace-navigation.ts'
import { readHomeList } from '../workspace/source/object-list.ts'
import { redisDangerPrompt } from '../../shared/redis-danger.ts'
import { redisResourceIdentity } from './resource-identity.ts'

type Suggestion = 'loading' | 'partial' | 'complete' | 'failed'
type EditorContext = { bridge: ConnectionWorkspaceBridge; connection: Connection; database: string; keys: readonly string[]; metadata?: RedisCommandMetadata; ensureMetadata?(): Promise<RedisCommandMetadata>; onSuggestion(status: Suggestion): void }

export function RedisQueryEditor({ value, onChange, onRun, editorContext, disabled }: CommandEditorProps): React.ReactElement {
  const ctx = editorContext as EditorContext | undefined
  if (!ctx) throw new Error('Redis 命令编辑器缺少工作区上下文。')
  useEffect(() => { void ctx.ensureMetadata?.().catch(() => {}) }, [ctx.ensureMetadata])
  return <RedisCommandEditor disabled={disabled} value={value} onChange={onChange} onRun={onRun} onCursorChange={() => {}} keys={ctx.keys} metadata={ctx.metadata}
    identity={redisResourceIdentity(ctx.connection, ctx.database)}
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

export function redisStatus(connection: Connection): string {
  const settings = connection.settings && 'redisMode' in connection.settings ? connection.settings : undefined
  if (settings?.redisMode === 'cluster') return '集群'
  if (settings?.redisMode === 'sentinel') return `哨兵 · ${settings.sentinelMaster || ''}`
  return '单机'
}

/** Redis 命令源配置：所有页签共享连接缓存桶（Keys 按 database 分桶，元数据/历史/补全共享）。 */
function useRedisCommandConfig(connection: Connection, host: ConnectionWorkspaceBridge): { config: CommandSourceConfig; resource: ReturnType<typeof useRedisConnectionResource> } {
  const database = redisCommandDatabase(connection, '')
  const resource = useRedisConnectionResource(host, connection, database)
  const identity = redisResourceIdentity(connection, database)
  const identityRef = React.useRef(identity)
  identityRef.current = identity
  const config: CommandSourceConfig = {
    sourceName: 'Redis',
    queryTabLabel: '命令台',
    initialQuery: 'PING',
    executionContext: { database },
    executionContextKey: database,
    executionContextLabel: `Redis · DB ${database}`,
    editorContext: { bridge: host, connection, database, keys: resource.keys, metadata: resource.metadata, ensureMetadata: resource.ensureMetadata, onSuggestion: resource.onSuggestion },
    Editor: RedisQueryEditor,
    Result: RedisResultView as React.ComponentType<CommandResultProps>,
    hint: text => hintFor(text, resource.suggestion, resource.metadata),
    queryFooter: setText => resource.history.length > 0 ? <details className="db-redis-command-history" onKeyDown={event => {
      const panel = event.currentTarget as HTMLDetailsElement
      if (event.key !== 'Escape' || !panel.open) return
      if ((event.target as HTMLElement | null)?.closest('input,textarea,select,[contenteditable="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      panel.open = false
    }}><summary>本页命令历史</summary>{resource.history.map((item, index) => <button key={`${item}:${index}`} type="button" className="db-text-button" title={'原样回填；带 \\xNN 的参数按字节执行'} onClick={() => setText(item)}>{item.slice(0, 100)}</button>)}</details> : null,
    runText: async (text, signal) => {
      if (!host.executeText || !connection.live) throw new Error('请先连接 Redis。')
      const result = await host.executeText(connection, text, { database }, signal)
      if (identityRef.current === identity && !signal?.aborted) resource.addHistory(text)
      return result
    },
    confirmRun: text => redisDangerPrompt(text, { connectionName: connection.name, database }),
  }
  return { config, resource }
}

export function RedisCommandTab({ tab, connection, host, navigation, openCommandQuery, active }: {
  tab: NavigationItem
  connection: Connection
  host: ConnectionWorkspaceBridge
  navigation: WorkspaceNavigation
  openCommandQuery(connectionId: string, text?: string): void
  active: boolean
}) {
  const { config } = useRedisCommandConfig(connection, host)
  return <CommandQueryTab tab={tab} connection={connection} host={host} config={config} navigation={navigation} openCommandQuery={openCommandQuery} active={active} />
}

export function RedisAiTab({ connection, host, createCommandQuery }: {
  connection: Connection
  host: ConnectionWorkspaceBridge
  createCommandQuery(connectionId: string, text?: string): void
}) {
  const { config } = useRedisCommandConfig(connection, host)
  return <CommandAiTab connection={connection} host={host} config={config} createCommandQuery={createCommandQuery} />
}

export function RedisObjectListTab({ connection, host, refreshToken, active, navigation, root, openCommandQuery, onOpenConnection }: {
  connection: Connection
  host: ConnectionWorkspaceBridge
  refreshToken: number
  active: boolean
  navigation: WorkspaceNavigation
  root?: string
  openCommandQuery?(connectionId: string, text?: string): void
  onOpenConnection?(): void
}) {
  const { config } = useRedisCommandConfig(connection, host)
  const homeList = readHomeList(navigation.tabs, connection.id)
  const catalogRoot = root || homeList?.schema || connection.workbench?.schema || ''
  const selectedDatabase = redisSelectedDatabase(connection, catalogRoot)
  const database = selectedDatabase || connection.database || '0'
  const resource = useRedisConnectionResource(host, connection, database)
  const createQuery = openCommandQuery ?? ((_connectionId: string, text?: string) => { createCommandQueryTab(navigation, connection, text || '') })
  return <CommandObjectListTab connection={connection} host={host} config={config} active={active}
    showQueries={false} onOpenConnection={onOpenConnection}
    openCommandQuery={createQuery}
    overview={() => <RedisOverview bridge={host} connection={connection} refreshToken={refreshToken} database={database}
      onKeys={found => { resource.onKeys(found) }}
      onKeyChange={change => { resource.onKeyChange(change) }} />} />
}