import { useWorkbenchConfirm, type ConfirmOptions } from '../workspace/parts/overlay/confirm.tsx'
import React, { useMemo } from 'react'
import { kafkaSource } from '../../shared/data-sources/kafka.ts'
import { kafkaConnectionForm } from '../kafka/connection-fields.tsx'
import { KafkaOverview } from '../kafka/overview.tsx'
import { KafkaObjectList } from '../kafka/object-list.tsx'
import { KafkaCatalogTree } from '../kafka/catalog-tree.tsx'
import { KafkaCommandEditor } from '../kafka/editor.tsx'
import { KafkaConsole } from '../kafka/command-console.tsx'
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
import { CommandAiTab, CommandObjectListTab, createCommandQueryTab, type CommandResultProps, type CommandSourceConfig } from '../workspace/source/source-workspace.tsx'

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

function useKafkaConfig(connection: Connection, host: ConnectionWorkspaceBridge): { config: CommandSourceConfig; names: ReturnType<typeof useKafkaConnectionNames>['names']; onNames: ReturnType<typeof useKafkaConnectionNames>['onNames'] } {
  const { confirm, confirmation } = useWorkbenchConfirm()
  const { names, onNames } = useKafkaConnectionNames(host, connection)
  const identity = `${connection.id}\0${connection.generation || ''}`
  const identityRef = React.useRef(identity)
  identityRef.current = identity
  const Result = useMemo(() => function CachedKafkaResult(props: React.ComponentProps<typeof KafkaResultView>) {
    // Historical results remain visible but cannot seed the current generation name cache.
    if (props.onUse) queueMicrotask(() => onNames(namesFromKafkaResult(props.result)))
    return <KafkaResultView {...props} canWrite={connection.environment === 'sit' && !!props.onUse} />
  }, [onNames, connection.environment])
  const runText = async (text: string, signal?: AbortSignal, context?: Record<string, string>) => {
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
  }
  return { config: { ...config, extra: confirmation }, names, onNames }
}

export function KafkaCommandTab({ tab, connection, host, navigation, openCommandQuery, active }: {
  tab: NavigationItem
  connection: Connection
  host: ConnectionWorkspaceBridge
  navigation: WorkspaceNavigation
  openCommandQuery(connectionId: string, text?: string): void
  active: boolean
}) {
  const { config } = useKafkaConfig(connection, host)
  return <KafkaConsole tab={tab} connection={connection} bridge={host} navigation={navigation} openCommandQuery={openCommandQuery} config={config} active={active} />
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
  openCommandQuery?(connectionId: string, text?: string): void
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
    navigation.open(kafkaObjectTab(connection.id, kind, name))
  }
  const createQuery = openCommandQuery ?? ((_connectionId: string, text?: string) => { createCommandQueryTab(navigation, connection, text || '') })
  return <CommandObjectListTab connection={connection} host={host} config={config} active={active}
    openCommandQuery={createQuery}
    overview={(overviewActive) => <KafkaObjectList bridge={host} connection={connection} category={category} refreshToken={refreshToken} active={overviewActive}
      selectedName={homeList?.name} onCategory={next => patchList({ category: next })} onOpenTopic={name => openObject('topic', name)} onOpenGroup={name => openObject('group', name)} onUse={text => createQuery(connection.id, text || '')} />} />
}

export function KafkaObjectTab({ tab, connection, host, refreshToken, active, openCommandQuery }: {
  tab: NavigationItem
  connection: Connection
  host: ConnectionWorkspaceBridge
  refreshToken: number
  active: boolean
  openCommandQuery(connectionId: string, text?: string): void
}) {
  if (!tab.name) return null
  return tab.objectKind === 'group'
    ? <KafkaOverview key={tab.id} bridge={host} connection={connection} catalog="groups" group={tab.name} refreshToken={refreshToken} onUse={text => openCommandQuery(connection.id, text)} active={active} />
    : <KafkaOverview key={tab.id} bridge={host} connection={connection} catalog="topics" topic={tab.name} refreshToken={refreshToken} onUse={text => openCommandQuery(connection.id, text)} active={active} />
}

export const kafkaModule: ClientSourceModule = {
  id: 'kafka', descriptor: kafkaSource, connection: kafkaConnectionForm, history: kafkaHistory, logo,
  tree: { filterNoun: '分类', render: KafkaCatalogTree, roots: [{ id: 'topics', label: 'Topic' }, { id: 'groups', label: '消费组' }] },
}