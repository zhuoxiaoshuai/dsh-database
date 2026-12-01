import {useWorkbenchConfirm,type ConfirmOptions} from '../workspace/parts/overlay/confirm.tsx'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { kafkaSource } from '../../shared/data-sources/kafka.ts'
import { kafkaConnectionForm } from '../kafka/connection-fields.tsx'
import { KafkaOverview } from '../kafka/overview.tsx'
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
import type { ExplorerPage } from '../../shared/explorer.ts'

const logo = { viewBox: '0 0 32 32', artwork: (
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

function useKafkaBindings({ host, connection, catalogRoot, catalogSelection, refreshToken, onCatalogRoot, onCatalogObject }: WorkspaceSourceContext): StandardSourceBindings {
  const {confirm,confirmation}=useWorkbenchConfirm()
  const identity = `${connection.id}\0${connection.generation || ''}`
  const [jump, setJump] = useState<{ identity: string; groupId: string; topic: string; sequence: number }>()
  const [returnTopic, setReturnTopic] = useState(false)
  useEffect(() => { if (catalogRoot !== 'groups') setReturnTopic(false) }, [catalogRoot])
  const jumpSequence = useRef(0)
  const navigateGroup = (groupId: string, topic: string) => {
    setJump({ identity, groupId, topic, sequence: ++jumpSequence.current }); setReturnTopic(true); onCatalogRoot?.('groups')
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
  // 一套页面：Topic 与消费组共用同一个工作区实例，切分类只是换 catalog（=换数据），
  // 不再挂两份 overview 靠 display 切换——那样两边各有一份表格/搜索/滚动状态，切换就是换一屏。
  const root = catalogRoot === 'groups' ? 'groups' : 'topics'
  return { sourceName: 'Kafka', editorContext: names,
    overview: onUse => <KafkaOverview bridge={host} connection={connection} catalog={root} refreshToken={refreshToken} onUse={onUse}
      // 选中对象属于另一分类时不传：切分类的瞬间不能拿上一类的选择去打开详情
      selection={catalogSelection?.root === root ? catalogSelection : undefined}
      // 右侧列表双击同样走这条上报：让左树切分类、高亮并定位到该对象，和点左树是同一条链路
      onSelectObject={onCatalogObject}
      jump={jump?.identity === identity ? jump : undefined} onNavigate={navigateGroup}
      // 返回来源 Topic：单实例下切分类会清掉选中态，所以要顺势把来源 Topic 重新选中，回到它的详情
      onReturn={returnTopic && jump?.identity === identity ? () => {
        setReturnTopic(false)
        if (jump && onCatalogObject) onCatalogObject('topics', { ref: `topic:${encodeURIComponent(jump.topic)}`, title: jump.topic, kind: 'topic' })
        else onCatalogRoot?.('topics')
      } : undefined}/>,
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
  tree: { filterNoun: '分类', render: KafkaCatalogTree, roots: [{ id: 'topics', label: 'Topics' }, { id: 'groups', label: '消费组' }] },
  workspace: { mode: 'standard', useBindings: useKafkaBindings },
}
