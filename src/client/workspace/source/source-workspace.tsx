import {ResourceActions} from '../parts/controls/resource-actions.tsx'
import {useWorkspaceMemory,useWorkspaceUsage,useWorkspaceVisible} from '../parts/retained-workspace.tsx'
import {WorkbenchTooltips} from '../parts/overlay/tooltip.tsx'
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Play, Square } from 'lucide-react'
import type { Connection, WorkspaceBridge } from '../../../shared/workbench.ts'
import type { WorkspaceTab } from '../parts/layout/workspace-tabs.tsx'
import { useNavigationConfiguration, useWorkspaceNavigation, type NavigationConfig, type NavigationItem, type WorkspaceNavigation } from './workspace-navigation.ts'
import { correctActiveTab, mergeDefaultTabs } from './navigation-policy.ts'
import { ExecutionWorkbench } from './execution-workbench.tsx'
import { usePanelSize } from '../parts/hooks/use-panel-size.ts'
import { QueryResultFrame } from '../parts/layout/query-result-frame.tsx'
import { StorageNotice } from './storage-notice.tsx'
import { AiQueryFrame } from '../../ai-executions.tsx'
import { AiControlBar } from './ai-control-bar.tsx'
import { useExecutionDocument } from './use-execution-document.ts'
import { useDocumentResultBus } from '../../ai-query-bus.ts'
import { useKnowledgeLibrary } from '../knowledge/use-knowledge-library.ts'
import { KnowledgeLibrary } from '../knowledge/knowledge-library.tsx'
import { useWorkbenchTheme } from '../parts/theme/use-workbench-theme.ts'
import { ResourceError } from '../parts/feedback/resource-error.tsx'
import { OBJECT_LIST_TAB_ID, OBJECT_LIST_TAB_KIND, aiTabId, newQueryTabId } from './object-list.ts'
import { nextQueryTabName } from '../../../shared/workbench-tabs.ts'

type EditorProps = { value: string; disabled?: boolean; onChange(value: string): void; onRun(value: string): void; editorContext?: unknown }
type ResultProps = { result?: any; onUse?(text: string): void }

/** Optional source-owned manual query behavior; navigation and draft stay shared. */
export type ManualQueryProps = {
  bridge: WorkspaceBridge
  connection: Connection
  value: string
  onChange(text: string): void
  onUse(text: string): void
  Result: React.ComponentType<ResultProps>
  editorContext?: unknown
}

export type SourcePages = NavigationConfig & {
  describe(item: NavigationItem): WorkspaceTab
  content(item: NavigationItem, active: boolean): React.ReactNode
  keepMounted?: boolean | 'visited'
  /** 状态行由工作台按活跃页签的目标渲染。 */
  hideStatus?: boolean
  /** 无主默认页签（对象页签等）的归属白名单：不在名单里的别源页签不参与本工作区渲染。 */
  keepTab?(item: NavigationItem): boolean
  /** 关闭页签走工作台的统一确认（脏态、保存并关闭）；缺省直接关。 */
  requestClose?(id: string): void
  toolbar?: React.ReactNode
  notice?: React.ReactNode
  extra?: React.ReactNode
  status?: React.ReactNode
  /** 工作区级右侧 dock；参数为行容器宽度，供宿主持有同一套 <760 抽屉判定。 */
  side?(containerWidth: number): React.ReactNode
}

export type CommandWorkspaceProps = {
  sourceName: string
  overview(onUse: (text: string) => void, active: boolean): React.ReactNode
  /** 首页签（对象列表）的固定 id 与标题；缺省 overview/总览。 */
  homeTab?: { id: string; label: string; ownerConnectionId?: string }
  /** 额外页签（如对象详情）：返回 undefined 表示不属于本扩展。 */
  extraTabs?: {
    describe(item: NavigationItem): WorkspaceTab | undefined
    content(item: NavigationItem, active: boolean, onUse: (text: string) => void): React.ReactNode | undefined
  }
  /** 无主默认页签的归属过滤；Kafka 用对象页签后需排除别源遗留的 overview。 */
  keepTab?(item: NavigationItem): boolean

  Editor: React.ComponentType<EditorProps>
  ManualQuery?: React.ComponentType<ManualQueryProps>
  Result: React.ComponentType<ResultProps>
  runText(text: string, signal?: AbortSignal): Promise<unknown>
  confirmDocumentRun?(text: string): boolean | Promise<boolean>
  extra?: React.ReactNode
  hint?(text: string): string | undefined
  queryTabLabel?: string
  initialQuery?: string
  queryFooter?(setText: (value: string) => void): React.ReactNode
  status?: string
  editorContext?: unknown
  executionContext?: Record<string, string>
  executionContextKey?: string
  executionContextLabel?: string
  /** 对象页签的分类（对象 / 查询）；由数据源（如 Redis 左树）受控时传外部值。 */
  objectScope?: 'objects' | 'queries'
  onObjectScope?(scope: 'objects' | 'queries'): void
}

export type SourceWorkspaceProps = { bridge: WorkspaceBridge; connection: Connection; navigation?: WorkspaceNavigation } & (
  { sourceName: string; pages: SourcePages } | CommandWorkspaceProps
)

/** Sources supply page content; the shared frame owns navigation and containers. */
export function SourceWorkspace(props: SourceWorkspaceProps): React.ReactElement {
  // 外部（工作台）注入 navigation 时，页签状态由工作台持有：源侧只出内容和浮层。
  return props.navigation ? <SourceWorkspaceBody {...props} navigation={props.navigation} externalNavigation /> : <LocalSourceWorkspace {...props} />
}

function LocalSourceWorkspace(props: SourceWorkspaceProps): React.ReactElement {
  const navigation = useWorkspaceNavigation()
  return <SourceWorkspaceBody {...props} navigation={navigation} />
}

function SourceWorkspaceBody(props: SourceWorkspaceProps & { navigation: WorkspaceNavigation; externalNavigation?: boolean }): React.ReactElement {
  const { navigation } = props
  return <><WorkbenchTooltips/><StorageNotice bridge={props.bridge} />{'pages' in props ? <ComposedWorkspace {...props} navigation={navigation} externalNavigation={props.externalNavigation} /> : <CommandWorkspace {...props} navigation={navigation} externalNavigation={props.externalNavigation} />}</>
}

function ComposedWorkspace({ connection, sourceName, pages, navigation, externalNavigation }: { connection: Connection; sourceName: string; pages: SourcePages; navigation: WorkspaceNavigation; externalNavigation?: boolean }) {
  // 外部持有页签时不重配导航：initialize 会把工作台的页签集合按本连接重置。
  return externalNavigation
    ? <ExternalComposedWorkspace connection={connection} sourceName={sourceName} pages={pages} navigation={navigation} />
    : <LocalComposedWorkspace connection={connection} sourceName={sourceName} pages={pages} navigation={navigation} />
}

function LocalComposedWorkspace({ connection, sourceName, pages, navigation }: { connection: Connection; sourceName: string; pages: SourcePages; navigation: WorkspaceNavigation }) {
  useNavigationConfiguration(navigation, pages, connection.id)
  return <WorkspaceFrame connection={connection} sourceName={sourceName} pages={pages} navigation={navigation} />
}

function ExternalComposedWorkspace({ connection, sourceName, pages, navigation }: { connection: Connection; sourceName: string; pages: SourcePages; navigation: WorkspaceNavigation }) {
  navigation.configure(pages)
  return <WorkspaceFrame connection={connection} sourceName={sourceName} pages={pages} navigation={navigation} />
}

function WorkspaceFrame({ connection, sourceName, pages, navigation }: { connection: Connection; sourceName: string; pages: SourcePages; navigation: WorkspaceNavigation; tabsLabel?: string }) {
  const theme = useWorkbenchTheme()
  const visited = useRef(new Set<string>())
  visited.current.add(navigation.active)
  // 工作台持有全局页签集：本源默认页签（SQL home / Nacos home 等）可能尚未登记，先补缺。
  // 合并时原样追加：带 ownerConnectionId 的默认项保持归属；命令源的裸 { id } 不伪造归属。
  useLayoutEffect(() => {
    if (!pages.initialItems.length) return
    navigation.setTabs(previous => mergeDefaultTabs(previous, pages.initialItems))
  }, [navigation.setTabs, connection.id, pages.initialItems])
  // 行容器宽度：右侧 dock 与中栏共用同一套 <760 抽屉判定，量的是行容器而不是窗口。
  const rowRef = useRef<HTMLDivElement>(null)
  const { width: rowWidth } = usePanelSize(rowRef)
  // <760：右栏在行内退化为贴右抽屉，不再挤压中栏（与 useObjectDetailState 同一断点）。
  const detailCompact = rowWidth > 0 && rowWidth < 760
  // 保留挂载的工作区同时存在于 DOM：状态行只由当前可见工作区渲染，
  // 否则隐藏页签的状态行会跟着留在 DOM 里，被读到「上一个连接」的状态（真机 F5 的误读来源）。
  const workspaceVisible = useWorkspaceVisible()
  // 共享 navigation 只有一个 active：本工作区可见时，若 active 不属于本源（例如刚从 Redis/Nacos 切过来），
  // 切回本源的默认页签，避免工作区出现“页签都在、正文空白”。
  useLayoutEffect(() => {
    if (!workspaceVisible || !pages.initialItems.length) return
    const own = new Set(pages.initialItems.map(item => item.id))
    // 命令源默认把无主页签（query 等按需打开的页签）都算本源，切回来不能被抢回总览；有 keepTab 时按它过滤。
    for (const tab of navigation.tabs) if (!tab.ownerConnectionId && (!pages.keepTab || pages.keepTab(tab))) own.add(tab.id)
    navigation.setActive(current => {
      // 查询页签跨连接常驻：它是工作台级的前台内容，点别的连接不能把它抢回本源的默认页。
      const currentTab = navigation.tabs.find(item => item.id === current) as { kind?: string } | undefined
      if (currentTab?.kind === 'sql' || currentTab?.kind === 'query') return current
      return correctActiveTab({
        current, tabs: navigation.tabs, ownIds: own,
        initialActive: pages.initialActive, ownerConnectionId: connection.id,
      })
    })
    // 只在“本工作区变为可见”时校正一次：页签增删（如打开 Nacos 配置页）不应把 active 抢回默认页。
  }, [workspaceVisible, navigation.setActive, connection.id, pages.initialActive])
  // 工作台级页签条下，同一个 navigation 里混有其它连接的页签：只渲染归属本连接的那几条。
  // 无主页签（对象页签）按本源的 keepTab 判定，避免被其它源挂载出空正文。
  const ownedTabs = navigation.tabs.filter(item => {
    const owner = (item as { ownerConnectionId?: string }).ownerConnectionId
    if (owner) return owner === connection.id
    return !pages.keepTab || pages.keepTab(item)
  })
  return <div className="db-source-workspace" {...theme.attributes} style={theme.attributes['data-db-theme-mode'] === 'host' && theme.attributes['data-db-palette'] === 'mist-green' ? undefined : theme.style} aria-label={`${sourceName} 工作区`}>
    {pages.toolbar && <header className="db-shell-top">{pages.toolbar}</header>}
    <div className="db-shell-main">
      {/* 页签条只有一条，且由工作台渲染：源侧只出内容，不再画自己的条（否则一屏两行）。 */}
      {pages.notice}
      <div className={`db-shell-row${detailCompact ? ' is-detail-compact' : ''}`} ref={rowRef}>
        <div className="db-shell-panes">
      {ownedTabs.filter(item => pages.keepMounted === true || item.id === navigation.active || (pages.keepMounted === 'visited' && visited.current.has(item.id))).map(item =>
        <div key={item.id} hidden={item.id !== navigation.active} className="db-tab-body">{pages.content(item, item.id === navigation.active)}</div>)}
        </div>
        {pages.side?.(rowWidth)}
      </div>
    </div>
    {/* 状态行（设计 main-v2 L913）：[点] 已连接 · <连接名> / 环境 + 当前活动页签的结果信息 + 耗时。 */}
    {!pages.hideStatus && workspaceVisible && <footer className="db-shell-status">
      <span className="db-shell-status-conn">
        <span className={`db-shell-status-dot${connection.live ? ' is-live' : ''}`} aria-hidden="true"/>
        <span className="db-shell-status-state">{connection.live ? '已连接' : '未连接'}</span>
        <span className="db-shell-status-sep" aria-hidden="true">·</span>
        <b className="db-shell-status-name" title={connection.name}>{connection.name}</b>
        <span className="db-shell-status-env">/ {connection.environment.toUpperCase()}</span>
      </span>
      {pages.status && <><span className="db-shell-status-vsep" aria-hidden="true"/><span className="db-shell-status-detail">{pages.status}</span></>}
    </footer>}
    {pages.extra}
  </div>
}

export function CommandWorkspace({ navigation, bridge, connection, sourceName, overview, homeTab, extraTabs, keepTab, Editor, ManualQuery, Result, runText, confirmDocumentRun, hint, queryTabLabel = '查询', initialQuery = '', queryFooter, status, editorContext, executionContext = {}, executionContextKey = '', executionContextLabel, objectScope: controlledScope, onObjectScope, extra, externalNavigation }: CommandWorkspaceProps & { bridge: WorkspaceBridge; connection: Connection; navigation: WorkspaceNavigation; externalNavigation?: boolean }): React.ReactElement {
  const { active } = navigation
  // 统一页签模型：对象 / AI 归工作台级页签条，命令源只负责内容，以及按需打开的服务页签。
  const homeId = OBJECT_LIST_TAB_ID
  // 对象页签的两个分类：对象（各源的列表/概览）与查询（已保存的命令）。
  // 经验库不再单独占页签——它和 SQL 的「查询」分类一样，是对象页签下的一栏。
  // Redis 左树的「查询」节点通过 objectScope 受控，其余源保持本地切换。
  const [localScope, setLocalScope] = useState<'objects' | 'queries'>('objects')
  const objectScope = controlledScope ?? localScope
  const setObjectScope = (scope: 'objects' | 'queries') => {
    setLocalScope(scope)
    onObjectScope?.(scope)
  }
  // 归属过滤只管「无主页签」：对象页签全局唯一，必须由本源的帧渲染内容。
  const ownTab = keepTab ?? (() => true)
  // 稳定引用：initialItems 每次渲染新建数组会让帧层合并 effect 反复执行，关掉的页签立刻被补回。
  const commandNavigation = useMemo<NavigationConfig>(() => ({
    initialItems: [
      { id: OBJECT_LIST_TAB_ID, kind: OBJECT_LIST_TAB_KIND },
      { id: aiTabId(connection.id), kind: 'ai', ownerConnectionId: connection.id },
    ],
    initialActive: OBJECT_LIST_TAB_ID,
    fallback: OBJECT_LIST_TAB_ID,
  }), [connection.id])
  navigation.configure(commandNavigation)
  useLayoutEffect(() => {
    if (!externalNavigation) { navigation.initialize(); return }
    // 工作台持有共享页签：只补本条连接缺失的默认项，绝不整表替换、删除或改活动页签。
    navigation.setTabs(previous => mergeDefaultTabs(previous, commandNavigation.initialItems))
    navigation.setActive(current => current || OBJECT_LIST_TAB_ID)
  }, [navigation.initialize, navigation.setTabs, navigation.setActive, connection.id, externalNavigation, commandNavigation])
  const requestIdentity = `${connection.id}\0${connection.generation || ''}\0${executionContextKey}`
  const requestIdentityRef = useRef(requestIdentity)
  requestIdentityRef.current = requestIdentity
  const [aiResultOpen, setAiResultOpen] = useState(true)
  const document = useExecutionDocument(bridge, connection, executionContext, executionContextKey)
  const results = useDocumentResultBus({ bridge, connection, document: document.document, unsaved: document.unsaved })
  const currentDocument=useRef(document);currentDocument.current=document
  const runDocument = async () => {
    const text=document.text,owner=requestIdentity
    if(confirmDocumentRun&&!await confirmDocumentRun(text))return
    if(requestIdentityRef.current!==owner||currentDocument.current.text!==text)return
    setAiResultOpen(true)
    void currentDocument.current.run().then(results.accept)
  }
  // 命令源的查询页签与 SQL 查询同壳：同样的命名口径、同样一次新建一个，只是内容组件不同。
  const querySequence = useRef(1)
  const openCommandQuery = (text = '') => {
    const { name, nextSequence } = nextQueryTabName(connection.name, querySequence.current, navigation.tabs.map(item => (item as { name?: string }).name || ''))
    querySequence.current = nextSequence
    navigation.open({ id: newQueryTabId(), kind: 'query', name, text, ownerConnectionId: connection.id } as { id: string })
  }
  const useForQuery = (text: string) => openCommandQuery(text)
  /** 命令台文本存在页签自己身上：同一连接可以同时开多个查询页签，各自独立。 */
  const patchQueryText = (id: string, text: string) =>
    navigation.setTabs(previous => previous.map(item => item.id === id ? { ...item, text } : item))
  const knowledge = useKnowledgeLibrary(bridge, connection, active === OBJECT_LIST_TAB_ID && objectScope === 'queries', (text, signal) => runText(text, signal), useForQuery, executionContextKey)
  useEffect(() => { if (document.error) setAiResultOpen(true) }, [document.error])
  const editor = (value: string, onChange: (text: string) => void, onRun: (text: string) => void, disabled = false) => <div className="db-command-row"><Editor disabled={disabled} value={value} onChange={onChange} onRun={onRun} editorContext={editorContext} /></div>
  const result = (value: unknown, readOnly = false) => <Result result={value} onUse={readOnly ? undefined : useForQuery} />
  const alert = (text: string) => <ResourceError message={text}/>
  /**
   * 对象页签的「查询」分类：已保存的命令列表与编辑区。
   * 原先是独立的「经验库」页签，现在和 SQL 一样落在对象页签里，不再单占一条。
   */
  const savedQueries = () => <KnowledgeLibrary sectionTitle="查询" sourceName={sourceName} items={knowledge.items.map(item => ({ id: item.id, title: item.title, summary: item.summary, subtitle: `${item.analysis.operation} · v${item.version}` }))} selectedId={knowledge.selectedId} onSelect={knowledge.select}
    analysis={knowledge.analysis}
    actions={knowledge.actions}
    contextLabel={executionContextLabel}
    onRefresh={knowledge.onRefresh}
    note={<p className="db-info-note db-knowledge-note" title="未完成语义分析；当前仅按命令及参数原文指纹去重。保存不会执行，试运行时重新检查权限。">未完成语义分析；当前仅按命令及参数原文指纹去重。保存不会执行，试运行时重新检查权限。</p>}
    search={knowledge.search} onSearch={knowledge.setSearch} title={knowledge.title} onTitle={knowledge.setTitle} summary={knowledge.summary} onSummary={knowledge.setSummary}
    tags={knowledge.tags} onTags={knowledge.setTags} busy={knowledge.busy} editorDisabled={knowledge.editorDisabled} error={knowledge.error} runError={knowledge.runError} canRun={!!knowledge.text.trim() && !!connection.live}
    onRun={() => void knowledge.tryRun()} onSave={() => void knowledge.save()} onArchive={id => void knowledge.archive(id)} onUse={knowledge.useForQuery} tidy={knowledge.tidy}
    executionInfo={knowledge.executionInfo} editor={editor(knowledge.text, knowledge.setText, () => void knowledge.tryRun(), knowledge.editorDisabled)} result={knowledge.result ? result(knowledge.result) : null} />
  return <WorkspaceFrame connection={connection} sourceName={sourceName} navigation={navigation} tabsLabel={`${sourceName} 页签`} pages={{
    // 交给帧层登记/激活：切回本源时知道哪些 id 属于自己（避免沿用上一个源的 active）。
    initialItems: commandNavigation.initialItems, initialActive: OBJECT_LIST_TAB_ID, fallback: OBJECT_LIST_TAB_ID,
    keepMounted: 'visited', keepTab: ownTab,
    describe: item => extraTabs?.describe(item) || (() => {
      const kind = (item as { kind?: string }).kind
      const label = kind === 'ai' ? 'AI'
        : kind === 'query' ? ((item as { name?: string }).name || queryTabLabel)
        : kind === 'objects' ? (homeTab?.label || '对象')
        : item.id
      return { id: item.id, label, closable: kind !== 'ai' && kind !== 'objects' }
    })(),
    status,
    extra,
    content: item => {
      const extended = extraTabs?.content(item, item.id === navigation.active, useForQuery)
      if (extended !== undefined) return extended
      // 页签按 kind 分派：对象 / AI 是统一常驻页签，query / knowledge 是按需服务页签。
      const kind = (item as { kind?: string }).kind
      return <>
      {item.id !== homeId && executionContextLabel && <p className="db-context-line" aria-label="当前执行目标">{executionContextLabel}</p>}
      {item.id === homeId && <div className="db-source-overview">
        <div className="db-object-scope">
          <div className="db-object-scope-tabs" role="tablist" aria-label="对象分类">
            <button type="button" role="tab" aria-selected={objectScope === 'objects'} className={objectScope === 'objects' ? 'db-text-button is-active' : 'db-text-button'} onClick={() => setObjectScope('objects')}>{homeTab?.label || '对象'}</button>
            <button type="button" role="tab" aria-selected={objectScope === 'queries'} className={objectScope === 'queries' ? 'db-text-button is-active' : 'db-text-button'} onClick={() => setObjectScope('queries')}>查询</button>
          </div>
          <div className="db-object-scope-body">
            {objectScope === 'queries' ? savedQueries() : overview(useForQuery, item.id === navigation.active)}
          </div>
        </div>
      </div>}
      {kind === 'query' && (ManualQuery
        ? <ManualQuery key={item.id} bridge={bridge} connection={connection} value={(item as { text?: string }).text ?? initialQuery} onChange={text => patchQueryText(item.id, text)} onUse={useForQuery} Result={Result} editorContext={editorContext} />
        : <DefaultManualQuery key={item.id} memoryKey={'command:' + item.id} bridge={bridge} connection={connection} value={(item as { text?: string }).text ?? initialQuery} onChange={text => patchQueryText(item.id, text)} onUse={useForQuery}
          Result={Result} Editor={Editor} runText={runText} hint={hint} queryFooter={queryFooter} editorContext={editorContext} executionContextKey={executionContextKey} resetVersion={0} />)}
      {kind === 'ai' && <AiQueryFrame bridge={bridge} connection={connection} subject="ai">
        <div className="db-catalog-tools db-sql-toolbar"><AiControlBar saveState={document.saveState} pending={document.controlling} controller={document.confirmedController} connectionName={connection.name} target={sourceName}
          onTakeover={() => void document.takeOver().catch(() => {})} onReturnAi={() => void document.returnToAi().catch(() => {})} />{document.saveFailed && <button type="button" onClick={document.retrySave}>重试保存</button>}</div>
        <ExecutionWorkbench className="db-sql-run-workspace db-command-console" resultKey={results.current?.executionId} resultOpen={aiResultOpen} onResultOpenChange={setAiResultOpen}
           toolbar={<div className="db-catalog-tools db-sql-toolbar"><ResourceActions items={[{id:'run',label:'执行当前内容',icon:<Play size={14}/>,priority:'primary',disabled:document.busy||!connection.live,onClick:runDocument}]}/></div>}
           editor={editor(document.text, document.edit, runDocument)}
          result={<QueryResultFrame secondaryHeader={<>{document.error && alert(document.error)}{results.stale && results.current && <details className="db-result-snapshot"><summary>上次执行结果 · {Object.values(results.current.identity.context).join(' · ') || sourceName}</summary><pre>{results.current.identity.executedSql}</pre></details>}</>}>{results.current ? result(results.current.result, results.stale) : undefined}</QueryResultFrame>} />
      </AiQueryFrame>}
      </>
    },
  }} />
}

/** Only mounted for sources using the default manual query UI. */
function DefaultManualQuery({ bridge, connection, value: queryText, onChange: setQueryText, onUse, Result, Editor, runText, hint, queryFooter, editorContext, executionContextKey, memoryKey, resetVersion }: ManualQueryProps & {
  Editor: React.ComponentType<EditorProps>
  runText: CommandWorkspaceProps['runText']
  hint?: CommandWorkspaceProps['hint']
  queryFooter?: CommandWorkspaceProps['queryFooter']
  executionContextKey: string
  /** 结果缓存键：按页签区分，同一连接多个查询页签各自保留自己的结果。 */
  memoryKey: string
  resetVersion: number
}) {
  const memory=useWorkspaceMemory<{text:string;executionId?:string;generation?:string}>(memoryKey)
  const [resultGeneration,setResultGeneration]=useState<string|undefined>(memory.value?.generation)
  const [queryResult, setQueryResult] = useState<unknown>()
  const [queryError, setQueryError] = useState('')
  const [busy, setBusy] = useState(false)
  useWorkspaceUsage(queryResult,busy)
  const pending = useRef<{ controller: AbortController; sequence: number } | null>(null)
  const sequence = useRef(0)
  const requestIdentity = `${connection.id}\0${connection.generation || ''}\0${executionContextKey}`
  const requestIdentityRef = useRef(requestIdentity)
  requestIdentityRef.current = requestIdentity
  const [resultOpen, setResultOpen] = useState(true)
  const run = async (text: string) => {
    if (!connection.live || busy) return
    const controller = new AbortController()
    const current = ++sequence.current
    const owner = requestIdentity
    pending.current = { controller, sequence: current }
    setBusy(true); setQueryError(''); setResultOpen(true)
    try {
      const reply = await runText(text, controller.signal)
      if (current === sequence.current && requestIdentityRef.current === owner && !controller.signal.aborted) {setQueryResult(reply);setResultGeneration(connection.generation)}
    } catch (caught) {
      if (current === sequence.current && requestIdentityRef.current === owner) {
        setQueryError(controller.signal.aborted ? '已停止本次请求；服务端操作可能仍在结束中。' : caught instanceof Error ? caught.message : '执行失败。')
        setQueryResult(undefined)
      }
    } finally {
      if (current === sequence.current && requestIdentityRef.current === owner) { pending.current = null; setBusy(false) }
    }
  }
  const stop = () => {
    if (!pending.current) return
    pending.current.controller.abort()
    pending.current = null
    ++sequence.current
    setBusy(false)
    setQueryError('已停止本次请求；服务端操作可能仍在结束中。')
  }
  useEffect(() => {
    return () => { pending.current?.controller.abort(); pending.current = null; ++sequence.current }
  }, [connection.id, connection.generation, executionContextKey])
  useEffect(()=>{if(queryResult)memory.save({text:queryText,generation:resultGeneration,executionId:(queryResult as {executionId?:string}).executionId})},[queryResult,queryText,resultGeneration])
  useEffect(()=>{const saved=memory.value;if(!saved)return;let alive=true;setQueryError('结果已释放；请手动执行。');if(saved.executionId&&bridge.executions)void bridge.executions('execution-get',{executionId:saved.executionId}).then(record=>{const value=record as {resultEnvelope?:{payload?:unknown}};if(alive&&value.resultEnvelope?.payload){setQueryResult(value.resultEnvelope.payload);setQueryError('')}}).catch(()=>{});return()=>{alive=false}},[])
  useEffect(() => { setQueryResult(undefined); setQueryError(''); setBusy(false) }, [executionContextKey])
  useEffect(() => { setQueryResult(undefined); setQueryError('') }, [resetVersion])


  const hintText = hint?.(queryText)
  return <><ExecutionWorkbench className="db-sql-run-workspace db-command-console" resultKey={queryResult ? String(sequence.current) : queryError || undefined} resultOpen={resultOpen} onResultOpenChange={setResultOpen}
    toolbar={<div className="db-catalog-tools db-sql-toolbar"><ResourceActions items={[
      {id:'run',label:'执行',icon:<Play size={14}/>,priority:'primary',disabled:busy||!connection.live,onClick:()=>void run(queryText)},
      {id:'stop',label:'停止',icon:<Square size={14}/>,visible:busy,onClick:stop},
    ]}/></div>}
    editor={<div className="db-command-row"><Editor value={queryText} onChange={setQueryText} onRun={text=>void run(text)} editorContext={editorContext}/></div>}
    result={<QueryResultFrame>{queryError ? <ResourceError message={queryError}/> : queryResult ? <Result result={queryResult} onUse={resultGeneration===connection.generation?onUse:undefined}/> : undefined}</QueryResultFrame>} />
    {hintText && <p className="db-command-hint">{hintText}</p>}
    {queryFooter?.(setQueryText)}</>
}
