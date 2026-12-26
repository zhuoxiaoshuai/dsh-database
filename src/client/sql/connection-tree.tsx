import React, {useEffect,useRef,useState} from 'react'
import {FilePlus2, GitCompare, List, PenLine, Pencil, Plus, RefreshCw, Trash2} from 'lucide-react'
import {SolidQuery, SolidQueryGroup} from '../workspace/tree/solid-icons.tsx'
import {SchemaTreeNode} from '../schema-tree-node.tsx'
import {TreeRetryHint} from '../workspace/tree/tree-loading-icon.tsx'
import {TreeBranch} from '../workspace/tree/tree-branch.tsx'
import {TreeMenu, TreeMenuSeparator} from '../workspace/tree/tree-menu.tsx'
import {HighlightText} from '../workspace/tree/highlight-text.tsx'
import type {MenuAnchor} from '../workspace/parts/overlay/floating-surface.tsx'
import {refreshCatalogLayer} from '../schema/refresh.ts'
import {catalogSchemaName, visibleCatalogChildren, type Connection, type WorkspaceBridge} from '../../shared/workbench.ts'
import {dialectCapabilities} from '../../shared/dialect-capabilities.ts'
import {sqlCatalogFilterCopy} from '../workspace/shell/catalog-filter-copy.ts'
import type {SchemaCache} from '../schema/schema-cache.ts'
import type {TreeFocus} from '../tree-focus.ts'
import {OBJECT_TREE_CAPABILITIES, TreeCapabilitiesProvider, useTreeCapabilities} from '../workspace/tree/tree-capabilities.tsx'
import type {ConnectionSearchHit} from '../workspace/shell/connection-search.tsx'
import type {KnowledgeTreeAction, QueriesScope} from '../workspace/workspace-action.ts'
import {useKnowledgeRevision} from '../workspace/knowledge/knowledge-revision.ts'
import {InlineRenameInput} from '../workspace/parts/controls/inline-rename.tsx'

type Kind='table'|'view'

/** 树上只展示必要字段；完整条目在列表页与绑定页签里看。 */
type QueryRow = {
  id:string
  title:string
  version:number
  updatedAt:string
  /** 保存时所在的库；历史条目可能缺失，树里不归属任何库。 */
  schema?:string
  tags?:string[]
  features?:{tables?:string[]}
}

const STALE_MS = 30_000

function errText(caught: unknown): string {
  return caught instanceof Error && caught.message ? caught.message : '读取失败'
}

/** 树内查询条目搜索：标题、表名、标签任一命中；分组与库过滤共用同一口径。 */
function queryMatches(row: QueryRow, needle: string): boolean {
  return !needle
    || row.title.toLocaleLowerCase().includes(needle)
    || (row.features?.tables || []).some(table => table.toLocaleLowerCase().includes(needle))
    || (row.tags || []).some(tag => tag.toLocaleLowerCase().includes(needle))
}

/**
 * 左树「查询」分组：只挂在所属库节点下；连接级不再有查询节点（含历史兜底）。
 * 点分组切到对象页签的查询分类；子项单点选中、双击打开。
 */
function QueriesGroupNode({label,schema,unassignedCount,items,status,search,onRetry,onQueries,onNewQuery,onKnowledge,onRename}:{
  label:string
  schema?:string
  /** 历史未记录库归属的条数；只在列表页以「未归属」筛选暴露，树里不认领。 */
  unassignedCount?:number
  items:QueryRow[]
  status:'idle'|'loading'|'ready'|'error'
  search:string
  onRetry():void
  onQueries():void
  onNewQuery(schema?:string):void
  onKnowledge(id:string,action:KnowledgeTreeAction):void
  onRename?(id:string,title:string):Promise<void>
}) {
  const [open,setOpen] = useState(false)
  const [selectedId,setSelectedId] = useState<string>()
  const [editingId,setEditingId] = useState<string>()
  const [renameError,setRenameError] = useState('')
  const [menu,setMenu] = useState<(MenuAnchor & {entry?:QueryRow})>()
  const capabilities = useTreeCapabilities()
  const needle = search.trim().toLocaleLowerCase()
  const scoped = items.filter(row => !!schema && row.schema === schema)
  const matched = scoped.filter(row => queryMatches(row, needle))
  // 「查询」标题本身命中时保留空分组，方便用户确认分组存在。
  if (needle && !label.toLocaleLowerCase().includes(needle) && !matched.length) return null
  const expanded = open || (!!needle && matched.length > 0)
  const openMenu = (event:React.MouseEvent,entry?:QueryRow) => {
    if (!capabilities.menu) return
    if (entry && (event.target as Element).closest('.db-tree-row') !== event.currentTarget) return
    event.preventDefault()
    setMenu({element:event.currentTarget as HTMLElement,x:event.clientX,y:event.clientY,entry})
  }
  const startRename = (entry:QueryRow) => {
    if (!onRename) return
    setMenu(undefined)
    setSelectedId(entry.id)
    setRenameError('')
    setEditingId(entry.id)
  }
  const commitRename = async (id:string,title:string):Promise<boolean> => {
    if (!onRename) return false
    setRenameError('')
    try {
      await onRename(id,title)
      setEditingId(undefined)
      return true
    } catch (error) {
      setRenameError(errText(error))
      return false
    }
  }

  return <><TreeBranch
    className="db-queries-node"
    expanded={expanded}
    twistLabel={expanded ? `折叠${label}` : `展开${label}`}
    onToggle={() => setOpen(value => !value)}
    onSelect={() => { setSelectedId(undefined); setEditingId(undefined); setRenameError(''); onQueries() }}
    onContextMenu={event => openMenu(event)}
    row={<>
      <span className="db-tree-mark"><SolidQueryGroup size={14} className="db-tree-icon db-tree-icon-query"/></span>
      <span className="db-tree-label">{label}</span>
      {!expanded && !needle && !!unassignedCount && <span className="db-tree-warn-note" title="历史查询保存时未记录所属库；在列表里勾选「未归属」查看，再次保存会归入当前库">未归属 {unassignedCount}</span>}
      {!expanded && !needle && status === 'ready' && <span className="db-tree-meta db-tree-meta-group" title={`${scoped.length} 条查询（折叠计数）`}>{scoped.length}</span>}
    </>}
  >
    {matched.map(row => <TreeBranch
      key={row.id}
      className="db-query-node"
      expanded={false}
      showTwist={false}
      selected={selectedId === row.id}
      twistLabel={row.title || '未命名查询'}
      onToggle={() => {}}
      onSelect={() => setSelectedId(row.id)}
      onDoubleClick={() => onKnowledge(row.id,'open')}
      onContextMenu={event => openMenu(event,row)}
      row={<>
        <span className="db-tree-mark"><SolidQuery size={13} className="db-tree-icon db-tree-icon-query"/></span>
        {editingId === row.id && onRename
          ? <span className="db-tree-label db-tree-label-edit">
            <InlineRenameInput initialValue={row.title || '未命名查询'} ariaLabel="重命名查询" maxLength={40}
              onCommit={title => commitRename(row.id,title)} onCancel={() => { setEditingId(undefined); setRenameError('') }} />
          </span>
          : <span className="db-tree-label" title={row.title} onDoubleClick={onRename ? event => { event.preventDefault(); event.stopPropagation(); startRename(row) } : undefined}><HighlightText text={row.title || '未命名查询'} query={search}/></span>}
        <span className="db-tree-ver" title={`版本 v${row.version}`}>v{row.version}</span>
      </>}
    />)}
    {renameError && <p className="db-error db-tree-hint" role="alert">{renameError}</p>}
    {status === 'loading' && !matched.length && <p className="db-muted db-tree-hint">正在读取查询…</p>}
    {status === 'ready' && !matched.length && <p className="db-muted db-tree-hint">{needle ? '没有匹配的查询' : '还没有查询'}</p>}
  </TreeBranch>
  {menu && capabilities.menu && <TreeMenu anchor={menu} label={`${menu.entry ? menu.entry.title || '未命名查询' : label} 操作`} close={() => setMenu(undefined)}>
    {menu.entry
      ? <>
        <button type="button" role="menuitem" onClick={() => { setMenu(undefined); onKnowledge(menu.entry!.id,'open') }}><PenLine size={14}/>打开查询</button>
        <button type="button" role="menuitem" onClick={() => { setMenu(undefined); onKnowledge(menu.entry!.id,'insert') }}><FilePlus2 size={14} aria-hidden="true"/>插入到当前 SQL 页签</button>
        <button type="button" role="menuitem" onClick={() => { setMenu(undefined); onKnowledge(menu.entry!.id,'similar') }}><GitCompare size={14}/>查看相似…</button>
        {onRename && <><TreeMenuSeparator /><button type="button" role="menuitem" onClick={() => startRename(menu.entry!)}><Pencil size={14}/>重命名</button></>}
        <TreeMenuSeparator />
        <button type="button" role="menuitem" onClick={() => { setMenu(undefined); onRetry() }}><RefreshCw size={14}/>刷新</button>
        <TreeMenuSeparator />
        <button type="button" role="menuitem" className="db-stop" onClick={() => { setMenu(undefined); onKnowledge(menu.entry!.id,'archive') }}><Trash2 size={14}/>删除…</button>
      </>
      : <>
        <button type="button" role="menuitem" onClick={() => { setMenu(undefined); onQueries() }}><List size={14} aria-hidden="true"/>打开查询列表</button>
        <button type="button" role="menuitem" onClick={() => { setMenu(undefined); onNewQuery(schema) }}><Plus size={14}/>新建查询</button>
        <TreeMenuSeparator />
        <button type="button" role="menuitem" onClick={() => { setMenu(undefined); onRetry() }}><RefreshCw size={14}/>刷新</button>
      </>}
  </TreeMenu>}
  </>}

export function SqlConnectionTree({item,cache,selected,schema,search,searchHit,treeFocus,bridge,onPick,onFocus,onOpen,onMenu,onQueries,onNewQuery,onKnowledge,onRenameKnowledge}: {
 item:Connection;cache:SchemaCache;selected:boolean;schema:string;search:string;searchHit?:ConnectionSearchHit;treeFocus?:TreeFocus;bridge:WorkspaceBridge;onPick():void;
 onFocus(focus:TreeFocus):void;
 onOpen(schema:string,name:string,kind:Kind):void;
 onMenu(event:React.MouseEvent,schema:string,name:string,kind:Kind):void;
 onQueries(scope:QueriesScope):void;
 onNewQuery(schema?:string):void;
 onKnowledge(id:string,action:KnowledgeTreeAction):void;
 onRenameKnowledge?(id:string,title:string):Promise<void>
}) {
 const current = cache.schemasSnapshot(item)
 const last = useRef(current)
 if (current) last.current = current
 const schemas = current ?? last.current ?? []
 const historical = !current && !!last.current
 const status=cache.schemasStatus(item)
 const schemasBusy=status?.status==='loading'||!!status?.refreshing, schemasStale=!!status?.stale
 // 有缓存时失败只代表“没刷上”，明确提示可能过期并保留重试入口。
 const schemasError=status?.status==='error'?(status.value?`未能刷新，以下内容可能已过期。${status.error||''}`:status.error||''):''
 const [cancelled,setCancelled]=useState(false)
 const controllerRef=useRef<AbortController|null>(null)
 // 连接、库或代次变化时复位取消态，避免上一次的取消提示串到新目录。
 useEffect(()=>{setCancelled(false)},[item.id,item.generation,schema])
 // 外部重新加载（如连接刷新）一进入读取态即清除取消态；点击取消不会触发（busy 未变化）。
 useEffect(()=>{if(schemasBusy)setCancelled(false)},[schemasBusy])
 // 折叠连接不取消在途读取：重新展开直接命中同一任务，不会重新发起目录请求。
 useEffect(()=>{if(!item.live)return;const controller=new AbortController();controllerRef.current=controller;void cache.loadSchemas(item,{signal:controller.signal}).catch(()=>{})},[cache,item.id,item.generation,item.live])
 // 落盘快照/代次搬移的目录虽可先渲染，但连接已在线时静默刷新一次，避免每次打开都挂着「可能已过期」。
 const autoRefreshed = useRef('')
 useEffect(()=>{
   if(!item.live){autoRefreshed.current='';return}
   if(!schemasStale||schemasBusy||schemasError||historical)return
   const token=`${item.id}\0${item.generation||''}`
   if(autoRefreshed.current===token)return
   autoRefreshed.current=token
   void refreshCatalogLayer(cache,item,{layer:'connection'}).catch(()=>{})
 },[cache,item,item.id,item.generation,item.live,schemasStale,schemasBusy,schemasError,historical])
 const cancelLoad=()=>{controllerRef.current?.abort();setCancelled(true)}
 // 取消后重试：新的 controller 显式刷新；AbortError 只用于取消本轮，不透出给用户。
 const retryLoad=()=>{setCancelled(false);const controller=new AbortController();controllerRef.current=controller;void cache.loadSchemas(item,{signal:controller.signal,refresh:true}).catch(()=>{})}
 // 查询按连接取一次再按库分桶：树只做分组，不在每个库节点重复请求。
 const [queryRows,setQueryRows] = useState<QueryRow[]>([])
 const [queryStatus,setQueryStatus] = useState<'idle'|'loading'|'ready'|'error'>('idle')
 const [queryError,setQueryError] = useState('')
 const [queryTick,setQueryTick] = useState(0)
 const revision = useKnowledgeRevision(item.id)
 const loadedRevision = useRef(-1)
 const loadedAt = useRef(0)
 const querySeq = useRef(0)
 useEffect(() => {
   if (!item.live) return
   if (loadedRevision.current === revision && Date.now() - loadedAt.current < STALE_MS) return
   if (!bridge.templates) { setQueryStatus('error'); setQueryError('当前工作台不支持查询操作。'); return }
   const id = ++querySeq.current
   setQueryStatus('loading')
   setQueryError('')
   void bridge.templates('knowledge-template-search',{query:'',dialect:item.dialect,connectionId:item.id}).then(raw => {
     if (id !== querySeq.current) return
     setQueryRows(((raw as {items?:QueryRow[]}).items || []).slice().sort((left,right) => (right.updatedAt || '').localeCompare(left.updatedAt || '')))
     setQueryStatus('ready')
     loadedRevision.current = revision
     loadedAt.current = Date.now()
   }).catch(caught => {
     if (id !== querySeq.current) return
     setQueryStatus('error')
     setQueryError(errText(caught))
   })
 },[item.id,item.dialect,item.live,bridge,revision,queryTick])
 const retryQueries = () => { loadedAt.current = 0; setQueryTick(value => value + 1) }
 const children=schemas.flatMap(row=>{const name=catalogSchemaName(row);return name?[{id:name,label:name}]:[]})
 const visible=visibleCatalogChildren(children,item.workbench?.visibleSchemas,{currentId:schema,caseInsensitive:dialectCapabilities(item.dialect).namespaceCaseInsensitive})
 // 搜索时保留「库名命中」或「库内已加载对象/查询命中」的库，其它库在即时层隐藏。
 const needle=search.trim().toLocaleLowerCase()
 const querySchemas=new Set(queryRows.filter(row=>queryMatches(row,needle)).map(row=>row.schema).filter((name):name is string => !!name))
 const visibleSchemas=needle
   ? visible.filter(row=>row.label.toLocaleLowerCase().includes(needle) || !!searchHit?.schemas.has(row.id) || querySchemas.has(row.id))
   : visible
 // 连接级不放任何查询节点：历史未记录库归属的条目只计数，列表页里以「未归属」筛选暴露。
 const unassignedCount=queryRows.filter(row=>!row.schema).length
 return <TreeCapabilitiesProvider value={OBJECT_TREE_CAPABILITIES}><>
      {visibleSchemas.map(row => {
        const name = row.id
        const isActiveLibrary = schema === name
        // 查询分组常驻：库内没有查询也保留入口，展开后提示「还没有查询」。
        return <SchemaTreeNode
          key={name}
          name={name}
          connection={item}
          cache={cache}
          historical={historical}
          active={selected && isActiveLibrary}
          search={search}
          treeFocus={treeFocus}
          queryGroup={<QueriesGroupNode
            label="查询"
            schema={name}
            unassignedCount={isActiveLibrary ? unassignedCount : 0}
            items={queryRows}
            status={queryStatus}
            search={search}
            onRetry={retryQueries}
            onQueries={() => onQueries({schema:name})}
            onNewQuery={nextSchema => onNewQuery(nextSchema ?? name)}
            onKnowledge={onKnowledge}
            onRename={onRenameKnowledge}
          />}
          onFocus={onFocus}
          onOpen={onOpen}
          onMenu={onMenu}
          onNewQuery={nextSchema => onNewQuery(nextSchema ?? name)}
        />
      })}
      {historical && <p className="db-muted db-tree-hint">显示上次目录</p>}
      {/* 在线连接的 stale 快照会自动刷新一次；只有离线仍复用上次目录时才保留提示。 */}
      {schemasStale && !schemasBusy && !schemasError && !historical && !item.live && <TreeRetryHint text="显示上次读取的数据库列表，可能已过期。" onRetry={() => { onPick(); void refreshCatalogLayer(cache, item, { layer: 'connection' }).catch(() => {}) }} action="刷新" />}
      {schemasBusy && !visibleSchemas.length && <p className="db-muted db-tree-hint">{schemasStale ? '显示缓存数据，正在刷新…' : '正在读取数据库…'} <button type="button" className="db-text-button" onClick={event => { event.preventDefault(); event.stopPropagation(); cancelLoad() }}>取消</button></p>}
      {cancelled && !schemasBusy && !schemasError && !status && <TreeRetryHint text="已取消读取数据库。" onRetry={retryLoad} />}
      {schemasError && <TreeRetryHint text={schemasError} onRetry={() => { onPick(); void refreshCatalogLayer(cache, item, { layer: 'connection' }).catch(() => {}) }} />}
      {queryStatus === 'error' && <TreeRetryHint text={queryError} onRetry={retryQueries}/>}
      {!schemasBusy && !schemasError && !cancelled && !visibleSchemas.length && <p className="db-muted db-tree-hint">{needle ? '没有匹配的库或表' : sqlCatalogFilterCopy.emptyTree}</p>}
  </></TreeCapabilitiesProvider>
}
