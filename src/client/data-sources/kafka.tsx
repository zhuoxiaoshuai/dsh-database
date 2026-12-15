import {useWorkbenchConfirm,type ConfirmOptions} from '../workspace/parts/overlay/confirm.tsx'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { kafkaSource } from '../../shared/data-sources/kafka.ts'
import { kafkaConnectionForm } from '../kafka/connection-fields.tsx'
import { KafkaOverview } from '../kafka/overview.tsx'
import { KafkaObjectList } from '../kafka/object-list.tsx'
import { KafkaCatalogTree } from '../kafka/catalog-tree.tsx'
import { KafkaCommandEditor } from '../kafka/editor.tsx'
import { KafkaQueryWorkspace } from '../kafka/query-workspace.tsx'
import { KafkaResultView } from '../kafka/results.tsx'
import { kafkaParameterHint } from '../kafka/completion.ts'
import type { KafkaNames } from '../kafka/completion.ts'
import { mergeKafkaNames, namesFromKafkaResult } from '../kafka/name-cache.ts'
import type { WorkspaceSourceContext } from '../workspace-sources.tsx'
import type { StandardSourceBindings } from './types.ts'
import type { ClientSourceModule } from './types.ts'
import { kafkaHistory } from '../kafka/history-view.tsx'
import { kafkaObjectTab } from '../kafka/object-tab.ts'
import type { ExplorerPage } from '../../shared/explorer.ts'
import { OBJECT_LIST_TAB_ID, readHomeList } from '../workspace/source/object-list.ts'

/* 三个圆点 + 连线的实际外框是 3..28 × 3..29，32 画布留白会让图标缩水到 78%，这里裁到墨迹。 */
const logo = { viewBox: '2.5 2.5 26 27', artwork: (
<><circle cx="7" cy="16" r="4" fill="currentColor"/><circle cx="24" cy="7" r="4" fill="currentColor"/><circle cx="24" cy="25" r="4" fill="currentColor"/><path d="M10 14 21 8M10 18l11 6" stroke="currentColor" strokeWidth="2"/></>
) }

const writeCommand = /^\s*(PRODUCE|PRODUCE_BATCH|TOMBSTONE|CREATE_TOPIC|CREATE_PARTITIONS|CREATE_ACLS|DELETE_TOPIC|SET_GROUP_OFFSETS)\s+/i

function confirmPublish(text: string,confirm:(options:ConfirmOptions)=>Promise<boolean>): boolean|Promise<boolean> {
  const match = writeCommand.exec(text)
  if (!match) return true
  let detail = '目标待校验'
  try {
    const input = JSON.parse(text.slice(match[0].length)) as { topic?: string; groupId?: string; expected?: Record<string, string | null>; offsets?: Record<string, string>; timestamp?: number; messages?: unknown[] }
    detail = `${input.topic || '未知 Topic'}${input.groupId ? ` / 消费组 ${input.groupId}` : ''}`
    if (match[1].toUpperCase() === 'PRODUCE_BATCH') detail += ` / ${input.messages?.length || 0} 条`
    if (match[1].toUpperCase() === 'SET_GROUP_OFFSETS') detail += `\n旧位置 ${JSON.stringify(input.expected)}\n目标 ${input.offsets ? JSON.stringify(input.offsets) : `时间 ${input.timestamp}`}`
  } catch { /* Host validates the command. */ }
  return confirm({title:`确认 ${match[1].toUpperCase()}`,body:`在 SIT 执行 ${match[1].toUpperCase()}：${detail}？\n写入结果未知时请先核对，勿直接重试。`,confirmLabel:`执行 ${match[1].toUpperCase()}`,danger:true})
}

function useKafkaBindings({ host, connection, navigation, refreshToken, onHomeList, onCatalogRoot, connections, hostFor }: WorkspaceSourceContext): StandardSourceBindings {
  // 工作台页签条跨连接共用：页签正文必须回到它打开时的那个连接。
  const ownerOf = (id?: string) => (id && connections?.find(row => row.id === id)) || connection
  const {confirm,confirmation}=useWorkbenchConfirm()
  const identity = `${connection.id}\0${connection.generation || ''}`
  const homeList = readHomeList(navigation?.tabs ?? [], connection.id)
  const category = homeList?.category === 'groups' ? 'groups' : 'topics'
  // 对象列表页签全工作台唯一（方案 A），内容跟随当前浏览连接。
  const homeId = OBJECT_LIST_TAB_ID
  /** 列表状态只写 home 页签；根分类同步给左树高亮。 */
  const patchList = (list: { category: 'topics' | 'groups'; name?: string }) => {
    onHomeList?.(list)
    onCatalogRoot?.(list.category)
  }
  const openTopic = (topic: string) => {
    patchList({ category: 'topics', name: topic })
    navigation?.open(kafkaObjectTab(connection.id, 'topic', topic) as { id: string })
  }
  // 消费组与 Topic 同等对待：双击/点选都打开详情页签，避免“点了没反应”。
  const openGroup = (group: string) => {
    patchList({ category: 'groups', name: group })
    navigation?.open(kafkaObjectTab(connection.id, 'group', group) as { id: string })
  }
  const currentIdentity = useRef(identity)
  currentIdentity.current = identity
  const [cache, setCache] = useState<{ identity: string; names: KafkaNames }>({ identity, names: { topics: [], groups: [] } })
  const names = cache.identity === identity ? cache.names : { topics: [], groups: [] }
  const onNames = useCallback((incoming: Partial<KafkaNames>) => {
    if (currentIdentity.current !== identity) return
    setCache(previous => {
      const before = previous.identity === identity ? previous.names : { topics: [], groups: [] }
      const next = mergeKafkaNames(before, incoming)
      return previous.identity === identity && before === next ? previous : { identity, names: next }
    })
  }, [identity])
  // 对象列表已移到左侧目录树；编辑器补全仍需在进入工作区时拿到首批名称，失败不影响页面。
  const prefetched = useRef('')
  useEffect(() => {
    const explorer = host.explorer
    // 同一代连接只补一次：live 短暂掉线再恢复不应重复拉取，避免与面板刷新互相放大请求。
    if (!connection.live || !explorer || prefetched.current === identity) return
    prefetched.current = identity
    const controller = new AbortController()
    let alive = true
    const collect = async () => {
      try {
        const [topicPage, groupPage] = await Promise.all([
          explorer(connection, 'list', {}, controller.signal) as Promise<ExplorerPage>,
          explorer(connection, 'list', { parent: 'folder:groups' }, controller.signal) as Promise<ExplorerPage>,
        ])
        if (!alive) return
        onNames({ topics: topicPage.nodes.map(node => node.title), groups: groupPage.nodes.map(node => node.title) })
      } catch { /* 名称只服务于补全，失败不打断工作区 */ }
    }
    void collect()
    return () => { alive = false; controller.abort() }
  }, [identity, connection.live, onNames])
  const Result = useMemo(() => function CachedKafkaResult(props: React.ComponentProps<typeof KafkaResultView>) {
    useEffect(() => {
      // Historical results remain visible but cannot seed the current generation name cache.
      if(!props.onUse)return
      const timer = window.setTimeout(() => onNames(namesFromKafkaResult(props.result)), 0)
      return () => window.clearTimeout(timer)
    }, [props.result])
    return <KafkaResultView {...props} canWrite={connection.environment === 'sit' && !!props.onUse} />
  }, [onNames, connection.environment])
  // 对象页签只放列表；Topic / 消费组详情都另开 object 页签。
  return { sourceName: 'Kafka', editorContext: names,
    homeTab: { id: homeId, label: '对象' },
    // 命令源的共享 overview 属于 Redis/Nacos；Kafka 的对象列表是全局唯一的对象页签。
    keepTab: item => item.id !== 'overview',
    overview: (_onUse, active) => <KafkaObjectList bridge={host} connection={connection} category={category} refreshToken={refreshToken} active={active}
      selectedName={homeList?.name} onCategory={next => patchList({ category: next })} onOpenTopic={openTopic}
      onOpenGroup={openGroup}/>,
    extraTabs: {
      // 页签按打开时的连接解析：不同 Kafka 连接存在同名 Topic/消费组时，详情各读各的。
      describe: item => {
        if (item.kind !== 'object') return undefined
        const tab = item as { id: string; schema?: string; name?: string; objectKind?: string; ownerConnectionId?: string }
        const group = tab.objectKind === 'group'
        const owner = ownerOf(tab.ownerConnectionId)
        return { id: tab.id, label: group ? `消费组 · ${tab.name || ''}` : `${tab.schema || 'topics'}.${tab.name || ''}`, title: `${owner.name} · ${tab.name || ''}`, closable: true, kind: 'object' }
      },
      content: (item, active, onUse) => {
        if (item.kind !== 'object') return undefined
        const tab = item as { id: string; name?: string; objectKind?: string; ownerConnectionId?: string }
        if (!tab.name) return undefined
        const owner = ownerOf(tab.ownerConnectionId)
        const ownerHost = (tab.ownerConnectionId && hostFor?.(tab.ownerConnectionId)) || host
        if (tab.objectKind === 'group') return <KafkaOverview key={tab.id} bridge={ownerHost} connection={owner} catalog="groups" group={tab.name} refreshToken={refreshToken} onUse={onUse} active={active}/>
        return <KafkaOverview key={tab.id} bridge={ownerHost} connection={owner} catalog="topics" topic={tab.name} refreshToken={refreshToken} onUse={onUse} active={active}/>
      },
    },
    Editor: KafkaCommandEditor, ManualQuery: KafkaQueryWorkspace, Result, hint: kafkaParameterHint, confirmDocumentRun:text=>confirmPublish(text,confirm), extra:confirmation,
    runText: async (text, signal) => {
      if (!host.executeText) throw new Error('Kafka 执行通道不可用。')
      if (writeCommand.test(text) && connection.environment !== 'sit') throw new Error('Kafka 写操作仅在 SIT 开放。')
      if(!await confirmPublish(text,confirm))throw new Error('已取消发布。')
      if(currentIdentity.current!==identity||signal?.aborted)throw new Error('执行目标已改变。')
      return host.executeText(connection, text, {}, signal)
    } }
}

export const kafkaModule: ClientSourceModule = {
  id: 'kafka', descriptor: kafkaSource, connection: kafkaConnectionForm, history: kafkaHistory, logo,
  tree: { filterNoun: '分类', render: KafkaCatalogTree, roots: [{ id: 'topics', label: 'Topic' }, { id: 'groups', label: '消费组' }] },
  workspace: { mode: 'standard', useBindings: useKafkaBindings },
}
