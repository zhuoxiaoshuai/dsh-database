import { useWorkbenchConfirm, type ConfirmOptions } from '../workspace/parts/overlay/confirm.tsx'
import React, { useMemo } from 'react'
import { kafkaSource } from '../../shared/data-sources/kafka.ts'
import { kafkaConnectionForm } from '../kafka/connection-fields.tsx'
import { KafkaOverview } from '../kafka/overview.tsx'
import { KafkaObjectList } from '../kafka/object-list.tsx'
import { KafkaCatalogTree } from '../kafka/catalog-tree.tsx'
import { KafkaCommandEditor } from '../kafka/editor.tsx'
import { KafkaCommandToolbar } from '../kafka/quick-create.tsx'
import { KafkaShellExportTrigger } from '../kafka/shell-export.tsx'
import { KafkaResultView } from '../kafka/results.tsx'
import { kafkaParameterHint } from '../kafka/completion.ts'
import { namesFromKafkaResult } from '../kafka/name-cache.ts'
import type { ClientSourceModule } from './types.ts'
import { kafkaHistory } from '../kafka/history-view.tsx'
import { kafkaObjectTab } from '../kafka/object-tab.ts'
import { patchHomeList, readHomeList } from '../workspace/source/object-list.ts'
import type { Connection } from '../../shared/workbench.ts'
import type { ConnectionWorkspaceBridge } from '../workspace/connection-workspace-bridge.ts'
import type { NavigationItem, WorkspaceNavigation } from '../workspace/source/workspace-navigation.ts'
import { useKafkaConnectionNames } from '../workspace/connection-resources.ts'
import { CommandAiTab, CommandObjectListTab, CommandQueryTab, createCommandQueryTab, type CommandQueryOpen, type CommandResultProps, type CommandSourceConfig } from '../workspace/source/source-workspace.tsx'
import { createKafkaBatch, kafkaStepLabel, kafkaWriteSummary, runKafkaBatch, type KafkaStep, type KafkaStepStatus } from '../../shared/kafka-batch.ts'
import { nextConnectionTabSequence } from '../../shared/workbench-tabs.ts'

/* 三个圆点 + 连线的实际外框是 3..28 × 3..29，32 画布留白会让图标缩水到 78%，这里裁到墨迹。 */
const logo = { viewBox: '2.5 2.5 26 27', artwork: (
<><circle cx="7" cy="16" r="4" fill="currentColor"/><circle cx="24" cy="7" r="4" fill="currentColor"/><circle cx="24" cy="25" r="4" fill="currentColor"/><path d="M10 14 21 8M10 18l11 6" stroke="currentColor" strokeWidth="2"/></>
) }

const writeCommand = /^\s*(PRODUCE|PRODUCE_BATCH|TOMBSTONE|CREATE_TOPIC|CREATE_PARTITIONS|CREATE_ACLS|DELETE_TOPIC|SET_GROUP_OFFSETS)\s+/i

function confirmPublish(text: string, confirm: (options: ConfirmOptions) => Promise<boolean>): boolean | Promise<boolean> {
  const match = writeCommand.exec(text)
  if (!match) return true
  let detail = '目标待校验'
  try {
    const input = JSON.parse(text.slice(match[0].length)) as { topic?: string; groupId?: string; expected?: Record<string, string | null>; offsets?: Record<string, string>; timestamp?: number; messages?: unknown[] }
    detail = `${input.topic || '未知 Topic'}${input.groupId ? ` / 消费组 ${input.groupId}` : ''}`
    if (match[1].toUpperCase() === 'PRODUCE_BATCH') detail += ` / ${input.messages?.length || 0} 条`
    if (match[1].toUpperCase() === 'SET_GROUP_OFFSETS') detail += `\n旧位置 ${JSON.stringify(input.expected)}\n目标 ${input.offsets ? JSON.stringify(input.offsets) : `时间 ${input.timestamp}`}`
  } catch { /* Host validates the command. */ }
  return confirm({ title: `确认 ${match[1].toUpperCase()}`, body: `在 SIT 执行 ${match[1].toUpperCase()}：${detail}？\n写入结果未知时请先核对，勿直接重试。`, confirmLabel: `执行 ${match[1].toUpperCase()}`, danger: true })
}

/** 结果列表里的对象操作与 Topic/消费组页共用同一个页签构造与去重逻辑；只带一个页内定位参数。 */
function openKafkaObject(navigation: WorkspaceNavigation, connection: Connection, kind: 'topic' | 'group', name: string, sub?: string): void {
  const base = kafkaObjectTab(connection.id, kind, name)
  const fromTabId = navigation.currentActive()
  const tabs = navigation.currentTabs()
  const existing = tabs.find(tab => tab.id === base.id)
  if (existing) {
    if (sub && existing.sub !== sub) navigation.patchTab(base.id, tab => ({ ...tab, sub }))
    navigation.activateFromPage(base.id, fromTabId)
    return
  }
  const sequence = nextConnectionTabSequence(tabs, { connectionId: connection.id, connectionName: connection.name }, id => id === connection.id ? connection.name : undefined)
  navigation.open({ ...base, sequence, ...(sub ? { sub } : {}) }, { fromTabId })
}

function useKafkaConfig(connection: Connection, host: ConnectionWorkspaceBridge, options?: { openObject?(kind: 'topic' | 'group', name: string, sub?: string): void }): { config: CommandSourceConfig; names: ReturnType<typeof useKafkaConnectionNames>['names']; onNames: ReturnType<typeof useKafkaConnectionNames>['onNames'] } {
  const { confirm, confirmation } = useWorkbenchConfirm()
  const { names, onNames } = useKafkaConnectionNames(host, connection)
  const identity = `${connection.id}\0${connection.generation || ''}`
  const identityRef = React.useRef(identity)
  identityRef.current = identity
  const openObjectRef = React.useRef(options?.openObject)
  openObjectRef.current = options?.openObject
  const Result = useMemo(() => function CachedKafkaResult(props: CommandResultProps) {
    // Historical results remain visible but cannot seed the current generation name cache.
    if (props.onUse && props.result) queueMicrotask(() => onNames(namesFromKafkaResult(props.result)))
    return <KafkaResultView {...props} bridge={host} connection={connection} canWrite={connection.environment === 'sit' && !!props.onUse} onOpenObject={openObjectRef.current} />
  }, [onNames, connection.environment, host, connection])
  const runText = async (text: string, signal?: AbortSignal, context?: { source?: string }) => {
    if (!host.executeText) throw new Error('Kafka 执行通道不可用。')
    if (writeCommand.test(text) && connection.environment !== 'sit') throw new Error('Kafka 写操作仅在 SIT 开放。')
    if (!await confirmPublish(text, confirm)) throw new Error('已取消发布。')
    if (identityRef.current !== identity || signal?.aborted) throw new Error('执行目标已改变。')
    return host.executeText(connection, text, context || {}, signal)
  }
  const config: CommandSourceConfig = {
    sourceName: 'Kafka', editorContext: names, Editor: KafkaCommandEditor,
    Result: Result as React.ComponentType<CommandResultProps>,
    hint: kafkaParameterHint,
    confirmDocumentRun: text => confirmPublish(text, confirm),
    runText,
    toolbarActions: KafkaCommandToolbar,
    batch: {
      plan: text => {
        const steps = createKafkaBatch(text)
        if (kafkaWriteSummary(steps).length && connection.environment !== 'sit') throw new Error('Kafka 写操作仅在 SIT 开放。')
        return steps
      },
      run: input => runKafkaBatch({
        steps: input.steps as unknown as KafkaStep[],
        signal: input.signal,
        execute: (command, signal) => input.execute(command, signal),
        onChange: next => input.onChange(next as unknown as Parameters<typeof input.onChange>[0]),
      }) as unknown as ReturnType<NonNullable<CommandSourceConfig['batch']>['run']>,
      stepLabel: step => `结果 ${Number(step.index) + 1} · ${String(step.text).split(/\s/, 1)[0].toUpperCase()} · ${kafkaStepLabel(String(step.status) as KafkaStepStatus)}`,
    },
    resultHeaderActions: ({ text, busy, live }) => <KafkaShellExportTrigger text={text} connection={connection} disabled={busy || !live} label="导出命令" />,
  }
  return { config: { ...config, extra: confirmation }, names, onNames }
}

export function KafkaCommandTab({ tab, connection, host, navigation, openCommandQuery, active }: {
  tab: NavigationItem
  connection: Connection
  host: ConnectionWorkspaceBridge
  navigation: WorkspaceNavigation
  openCommandQuery: CommandQueryOpen
  active: boolean
}) {
  const openObject = (kind: 'topic' | 'group', name: string, sub?: string) => openKafkaObject(navigation, connection, kind, name, sub)
  const { config } = useKafkaConfig(connection, host, { openObject })
  return <CommandQueryTab tab={tab} connection={connection} host={host} config={config} navigation={navigation} openCommandQuery={openCommandQuery} active={active} />
}

export function KafkaAiTab({ connection, host, createCommandQuery }: {
  connection: Connection
  host: ConnectionWorkspaceBridge
  createCommandQuery(connectionId: string, text?: string): void
}) {
  const { config } = useKafkaConfig(connection, host)
  return <CommandAiTab connection={connection} host={host} config={config} createCommandQuery={createCommandQuery} />
}

export function KafkaObjectListTab({ connection, host, refreshToken, active, navigation, onCatalogRoot, openCommandQuery }: {
  connection: Connection
  host: ConnectionWorkspaceBridge
  refreshToken: number
  active: boolean
  navigation: WorkspaceNavigation
  onCatalogRoot?(root: string): void
  openCommandQuery?: CommandQueryOpen
}) {
  const { config } = useKafkaConfig(connection, host)
  const homeList = readHomeList(navigation.tabs, connection.id)
  const category = homeList?.category === 'groups' ? 'groups' : 'topics'
  const patchList = (list: { category: 'topics' | 'groups'; name?: string }) => {
    navigation.setTabs(previous => patchHomeList(previous, connection.id, { ...(homeList || { category: list.category }), ...list } as never))
    onCatalogRoot?.(list.category)
  }
  const openObject = (kind: 'topic' | 'group', name: string) => {
    patchList({ category: kind === 'group' ? 'groups' : 'topics', name })
    openKafkaObject(navigation, connection, kind, name)
  }
  const createQuery: CommandQueryOpen = openCommandQuery ?? ((_connectionId, text) => { createCommandQueryTab(navigation, connection, text || '') })
  return <CommandObjectListTab connection={connection} host={host} config={config} active={active}
    openCommandQuery={createQuery} showQueries={false} hideScopeHead
    overview={(overviewActive) => <KafkaObjectList bridge={host} connection={connection} category={category} refreshToken={refreshToken} active={overviewActive}
      selectedName={homeList?.name} onOpenTopic={name => openObject('topic', name)} onOpenGroup={name => openObject('group', name)} onUse={text => createQuery(connection.id, text || '')} />} />
}

export function KafkaObjectTab({ tab, connection, host, refreshToken, active, openCommandQuery }: {
  tab: NavigationItem
  connection: Connection
  host: ConnectionWorkspaceBridge
  refreshToken: number
  active: boolean
  openCommandQuery: CommandQueryOpen
}) {
  if (!tab.name) return null
  const initialTab = tab.sub
  return tab.objectKind === 'group'
    ? <KafkaOverview key={tab.id} bridge={host} connection={connection} catalog="groups" group={tab.name} initialTab={initialTab} refreshToken={refreshToken} onUse={text => openCommandQuery(connection.id, text)} active={active} />
    : <KafkaOverview key={tab.id} bridge={host} connection={connection} catalog="topics" topic={tab.name} initialTab={initialTab} refreshToken={refreshToken} onUse={text => openCommandQuery(connection.id, text)} active={active} />
}

export const kafkaModule: ClientSourceModule = {
  id: 'kafka', descriptor: kafkaSource, connection: kafkaConnectionForm, history: kafkaHistory, logo,
  tree: { filterNoun: '分类', render: KafkaCatalogTree, roots: [{ id: 'topics', label: 'Topic' }, { id: 'groups', label: '消费组' }] },
}