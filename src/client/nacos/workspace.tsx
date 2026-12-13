import { memo } from 'react'
import { useLiveCallbacks, sameDisplayProps } from '../workspace/parts/hooks/live-render.ts'
import {ResourceStatus} from '../workspace/parts/feedback/resource-status.tsx'
import {ResourceFilter,ResourceFilters} from '../workspace/parts/layout/resource-filters.tsx'
import {useWorkspaceMemory,useWorkspaceUsage,useWorkspaceVisible} from '../workspace/parts/retained-workspace.tsx'
import {Pagination} from '../workspace/parts/layout/pagination.tsx'
import {useWorkbenchConfirm} from '../workspace/parts/overlay/confirm.tsx'
import { RefreshCw, Search, WandSparkles } from 'lucide-react'
import { SolidFolder } from '../workspace/tree/solid-icons.tsx'
import { ResourceHelp } from '../workspace/parts/overlay/action-menu.tsx'
import {IconButton} from '../workspace/parts/controls/button.tsx'
import {diagnoseNacosConfigFormat, validateNacosConfigFormat} from '../../shared/nacos-config-format.mjs'
import {formatNacosConfigText} from '../../shared/nacos-config-text.mjs'
import {NACOS_CONFIG_TYPES,resolveNacosConfigType,isSupportedNacosConfigType,nacosConfigValidationNote} from '../../shared/nacos-config-types.mjs'
import {SearchTreeNode} from '../workspace/tree/search-tree.tsx'
import {CatalogRootNode} from '../workspace/shell/catalog-root-node.tsx'
import {DbTable} from '../workspace/parts/layout/db-table.tsx'
import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import type {Connection, WorkspaceBridge} from '../../shared/workbench.ts'
import type {WorkspaceSourceContext} from '../workspace-sources.tsx'
import type {StandardSourceBindings} from '../data-sources/types.ts'
import {OBJECT_LIST_TAB_ID} from '../workspace/source/object-list.ts'
import {createRequestScope} from '../workspace/parts/request-scope.ts'
import {ResourceError, ResourceList, ResourceHeading, ResourceMetadata} from '../workspace/parts/layout/resource-list.tsx'
import {DialogFrame} from '../workspace/parts/overlay/dialog-frame.tsx'
import {useNavigationGuard} from '../workspace/parts/navigation-guard.ts'
import {ConfigEditor, ConfigDiff, type ConfigEditorHandle} from './config-editor.tsx'
import {AiQueryFrame} from '../ai-executions.tsx'

type Target = {namespaceId: string; group: string; dataId?: string; serviceName?: string}
/** 配置页签内的四个视图：详情与编辑共用一份页面，历史/监听者各自渲染。 */
type ConfigView = 'detail' | 'config' | 'history' | 'listeners'
type Page = Target & {id: string; kind: 'objects' | ConfigView | 'service' | 'activity'; create?: boolean}
// 页签 id 一律带连接前缀：多个 Nacos 连接共用一条页签条时，同 namespace/group/dataId 不能互相覆盖。
const configTabId = (connectionId: string, namespaceId: string, group: string, dataId: string | undefined) => JSON.stringify([connectionId, namespaceId, group, dataId])
const serviceTabId = (connectionId: string, namespaceId: string, group: string, serviceName: string | undefined) => JSON.stringify([connectionId, namespaceId, group, serviceName, 'service'])
const activityTabId = (connectionId: string) => `activity:${connectionId}`
// detail（配置详情）只在 ConfigResourcePage 的页签里出现，不进 DetailPage 标题；
// 补键是为满足 Page.kind 联合的完备索引，运行时 DetailPage 不会被 detail 调用。
const pageLabels={objects:'对象',detail:'详情',config:'配置',history:'历史',listeners:'监听者',service:'服务详情',activity:'操作记录'}
function parseCatalogRoot(value: string | undefined): { namespaceId?: string; feature?: string } {
  try { return value ? JSON.parse(value) : {} } catch { return {} }
}
const api = (bridge: WorkspaceBridge, connection: Connection, operation: string, input: object, signal?: AbortSignal): Promise<any> => {
  if (!connection.live || !bridge.sourceRequest) return Promise.reject(new Error('请先连接 Nacos。'))
  return bridge.sourceRequest(connection,'nacos-request',{operation,...input},signal)
}
function useRead(bridge: WorkspaceBridge, connection: Connection, operation: string, input: object, enabled = true) {
  const identity = JSON.stringify([connection.id,connection.generation,connection.live,operation,input]), scope = useRef(createRequestScope(identity))
  const active=useRef(identity);active.current=identity
  const isCurrent=(ticket:Parameters<typeof scope.current.isCurrent>[0])=>active.current===identity&&scope.current.isCurrent(ticket)
  const [value,setValue] = useState<any>(), [error,setError] = useState(''), [busy,setBusy] = useState(false), [refresh,setRefresh] = useState(0)
  const memory=useWorkspaceMemory<{identity?:string;executionId?:string}>('nacos:'+JSON.stringify([operation,input]))
  const restored=useRef({identity,saved:memory.value,consumed:false})
  useWorkspaceUsage(value,busy)
  useEffect(() => {
    scope.current.invalidate(identity); if (!enabled) {setValue(undefined);setBusy(false);return}
    const ticket = scope.current.latest('read')
    const snapshot=restored.current
    // 只有留存结果确实带 executionId 时才走补取；否则直接正常读取。
    // 之前先把「结果已释放」写进 UI，Nacos 读取没有 executionId 时会永久卡在报错 + 空表。
    const saved=!snapshot.consumed&&snapshot.identity===identity&&refresh===0?snapshot.saved:undefined
    snapshot.consumed=true
    setBusy(true); setError(''); setValue(undefined)
    const readNow=()=>{
      void api(bridge,connection,operation,input,ticket.signal).then(v => {if (isCurrent(ticket)){setValue(v);memory.save({identity,executionId:v?.executionId})}})
        .catch(e => {if (isCurrent(ticket)) setError(e.message)})
        .finally(() => {if (isCurrent(ticket)) setBusy(false); scope.current.finish(ticket)})
    }
    if(saved?.identity===identity&&saved.executionId&&bridge.executions){
      void bridge.executions('execution-get',{executionId:saved.executionId},ticket.signal).then(record=>{
        if(!isCurrent(ticket))return
        const result=record as {resultEnvelope?:{payload?:unknown}}
        // 补取不到结果就回落到一次正常读取，切换页签不需要用户手点刷新。
        if(result.resultEnvelope?.payload){setValue(result.resultEnvelope.payload);setError('');setBusy(false);scope.current.finish(ticket)}
        else readNow()
      }).catch(()=>{if(isCurrent(ticket))readNow()})
    }else readNow()
    return () => scope.current.cancel(ticket)
  },[bridge,identity,refresh,enabled])
  return {value,error,busy,reload:() => setRefresh(v => v+1)}
}

export function NacosTree({bridge,connection,onSelect,selectedId,refreshToken=0}: {bridge:WorkspaceBridge;connection:Connection;onSelect(id:string):void;selectedId?:string;refreshToken?:number}) {
  const read = useRead(bridge,connection,'nacos-namespaces',{refreshToken})
  const namespaces = read.value?.items || []
  const activeId=selectedId===undefined ? undefined : selectedId || JSON.stringify({namespaceId:connection.database || '',feature:'config'})
  return <div className="db-nacos-tree">{read.error && <p role="alert">{read.error}<button onClick={read.reload}>重试</button></p>}{read.busy && <p>正在读取 Namespace…</p>}
    {namespaces.slice(0,200).map((n:any) => <SearchTreeNode key={n.namespace || 'public'} folder icon={<SolidFolder size={14} className="db-tree-icon db-tree-icon-schema"/>} text={n.namespaceShowName || n.namespace || 'public'}>{['config','naming'].map(feature => <CatalogRootNode key={feature} label={feature==='config'?'配置管理':'服务发现'} selected={activeId===JSON.stringify({namespaceId:n.namespace || '',feature})} onSelect={() => onSelect(JSON.stringify({namespaceId:n.namespace || '',feature}))}/>)}</SearchTreeNode>)}
    {namespaces.length>200 && <p>仅展示前 200 个 Namespace。</p>}
  </div>
}
function OverviewContents({bridge,connection,root,open,openConfig}: {bridge:WorkspaceBridge;connection:Connection;root:string;open(page:Page):void;openConfig(page:Page):void}) {
  const chosen = parseCatalogRoot(root)
  const namespaceId=chosen.namespaceId ?? connection.database ?? '',feature=chosen.feature || 'config'
  const [group,setGroup] = useState(''),[search,setSearch] = useState(''),[query,setQuery] = useState({group:'',search:''}),[page,setPage] = useState(1),[adding,setAdding] = useState(false),[newId,setNewId] = useState(''),[newGroup,setNewGroup] = useState('DEFAULT_GROUP')
  useEffect(() => {setPage(1)},[root])
  const namespaces=useRead(bridge,connection,'nacos-namespaces',{})
  const allNamespaces=namespaces.value?.items || [{namespace:'',namespaceShowName:'public'}]
  const selectedNamespace=allNamespaces.find((n:any)=>(n.namespace || '')===namespaceId)
  // Namespace 与功能只作标题里的范围说明，查询条只留 Group 和资源名；切换范围走左侧目录树。
  const namespaceLabel=selectedNamespace?.namespaceShowName || namespaceId || 'public'
  const read=useRead(bridge,connection,feature==='config'?'nacos-configs':'nacos-services',{namespaceId,group:query.group,...(feature==='config'?{dataId:query.search}:{serviceName:query.search}),pageNo:page,pageSize:50})
  // 切换功能时表头立即换列，行要等请求返回；先留上一份行占位，避免表格先清空再回填把下方内容顶来顶去。
  const placeholderRows=useRef<any[]>([])
  const items=Array.isArray(read.value?.items)?read.value.items:null
  if(items) placeholderRows.current=items
  const rows=items ?? (read.busy?placeholderRows.current:[])
  // 分页文案同样沿用上一份总数，加载期不让「共 N 条」忽隐忽现改变分页器宽度。
  const placeholderTotal=useRef<number|undefined>(undefined)
  if(typeof read.value?.total==='number') placeholderTotal.current=read.value.total
  const total=typeof read.value?.total==='number'?read.value.total:(read.busy?placeholderTotal.current:undefined)
  // 占位行来自上一次读取的列表，加载期间禁止按行操作，避免被当成新列表的数据。
  const staleRows=items===null&&read.busy
  const select = (row:any,kind:Page['kind']) => {
    const group=row.group || row.groupName || 'DEFAULT_GROUP'
    const target={namespaceId,group,dataId:row.dataId,serviceName:row.name || row.serviceName}
    if (kind==='config'||kind==='detail'||kind==='history'||kind==='listeners') openConfig({...target,kind,id:configTabId(connection.id,namespaceId,group,target.dataId)})
    else open({...target,kind,id:serviceTabId(connection.id,namespaceId,group,target.serviceName)})
  }
  const title=`${feature==='config'?'配置管理':'服务发现'} · ${namespaceLabel}`
  return <ResourceList className="db-resource-list db-nacos-overview" title={title} bodyClassName="db-resource-body" loading={read.busy} loadingContent={null} error={read.error || namespaces.error}
    header={<><ResourceHeading title={title} actionItems={[
      {id:'refresh',label:'刷新',icon:<RefreshCw size={14}/>,onClick:read.reload},
      // 功能切换时保留同一个按钮槽位（服务发现下禁用），避免操作区宽度来回变化。
      {id:'create',label:'新增配置',priority:'primary',disabled:feature!=='config',disabledReason:feature!=='config'?'服务发现不提供新增配置。':undefined,onClick:()=>setAdding(true)},
      {id:'activity',label:'操作记录',priority:'overflow',onClick:()=>open({id:activityTabId(connection.id),kind:'activity',namespaceId:'',group:''})},
    ]}/><ResourceFilters onSubmit={e=>{e.preventDefault();setQuery({group,search});setPage(1);read.reload()}}><ResourceFilter label={feature==='config'?'Data ID':'服务名'}><input aria-label="资源名称" placeholder={feature==='config'?'Data ID':'服务名'} value={search} onChange={e=>setSearch(e.target.value)}/></ResourceFilter><ResourceFilter label="Group"><input aria-label="Group" placeholder="Group" value={group} onChange={e=>setGroup(e.target.value)}/></ResourceFilter>
      <button className="db-btn" type="submit">搜索</button></ResourceFilters></>}
    paging={<Pagination pageSize={50} page={page} total={total} onPage={setPage}/>}>
    <DbTable rows={rows} rowKey={(row:any,i)=>JSON.stringify([row.group,row.dataId,row.name,i])} loading={read.busy&&!rows.length} onRowDoubleClick={(row:any)=>{if(staleRows)return;select(row,feature==='config'?'detail':'service')}} columns={[
      {key:'name',title:feature==='config'?'Data ID':'服务名',render:(row:any)=>row.dataId || row.name || row.serviceName},
      {key:'group',title:'Group',render:(row:any)=>row.group || row.groupName},
      {key:'actions',title:'操作',render:(row:any)=>feature==='config'?<><button className="db-text-button" disabled={staleRows} onClick={()=>select(row,'config')}>编辑</button><button className="db-text-button" disabled={staleRows} onClick={()=>select(row,'history')}>历史</button><button className="db-text-button" disabled={staleRows} onClick={()=>select(row,'listeners')}>监听者</button></>:<button className="db-text-button" disabled={staleRows} onClick={()=>select(row,'service')}>详情</button>}
    ]}/>

    {adding&&<DialogFrame title="新增配置" close={()=>setAdding(false)} footer={<button className="db-primary" disabled={!newId||!newGroup} onClick={()=>{openConfig({id:configTabId(connection.id,namespaceId,newGroup,newId),kind:'config',namespaceId,group:newGroup,dataId:newId,create:true});setAdding(false)}}>创建草稿</button>}><div className="db-resource-form"><label>Data ID<input value={newId} onChange={e=>setNewId(e.target.value)}/></label><label>Group<input value={newGroup} onChange={e=>setNewGroup(e.target.value)}/></label></div></DialogFrame>}
  </ResourceList>
}
/** 编辑与详情共用同一份页面：readOnly 只是收掉发布类操作并把正文锁住，读取、草稿和布局都走同一条路径。 */
function ConfigPage({bridge,connection,page,readOnly=false,onDirty,onDeleted}: {bridge:WorkspaceBridge;connection:Connection;page:Page;readOnly?:boolean;onDirty(dirty:boolean):void;onDeleted():void}) {
  const [baseline,setBaseline]=useState<any>(),[text,setText]=useState(''),[type,setType]=useState('yaml'),[error,setError]=useState(''),[busy,setBusy]=useState(false),[preview,setPreview]=useState<any>(),[unknown,setUnknown]=useState(false),[creating,setCreating]=useState(!!page.create),[deleted,setDeleted]=useState(false)
  // 草稿是否偏离远端与「当前视图是否算脏」分开：详情只读时正文锁定，但仍要知道草稿存在，避免刷新覆盖它。
  const draftDirty=creating ? !!text : !!baseline && (text!==baseline.content || type!==(baseline.type || 'text'))
  const dirty=!readOnly && draftDirty
  // 详情展示远端快照，编辑展示本地草稿；两者共用同一个编辑器实例。
  const shown=readOnly ? (baseline?.content ?? '') : text
  useWorkspaceUsage([baseline,preview],busy,dirty)
  const [focusEditor,setFocusEditor]=useState(0)
  const editorRef=useRef<ConfigEditorHandle>(null)
  const [formatNotice,setFormatNotice]=useState<{ok:boolean;text:string}|null>(null)
  const [showDetails,setShowDetails]=useState(false)
  const formatSelect=useRef<HTMLSelectElement>(null)
  // 格式化只重排空白；非法内容由格式化模块拒绝，原文保持不变。
  const format=()=>{
    const result=formatNacosConfigText(text,type)
    if(!result.ok){setFormatNotice({ok:false,text:`无法格式化：${result.reason}原文未修改。`});return}
    if(!result.changed){setFormatNotice({ok:true,text:'当前已是规范格式。'});return}
    editorRef.current?.applyFormat(result.text)
    setFormatNotice({ok:true,text:'已重排空白；Ctrl+Z 可撤销。'})
  }
  const closePreview=()=>{setPreview(undefined);setFocusEditor(value=>value+1)}
  const current=useRef({dirty:draftDirty,text,creating});current.current={dirty:draftDirty,text,creating}
  const scopeIdentity=JSON.stringify([connection.id,connection.generation,connection.live])
  const activeScope=useRef(scopeIdentity);activeScope.current=scopeIdentity
  const requestScope=useRef(createRequestScope(scopeIdentity))
  const isCurrent=(ticket:Parameters<typeof requestScope.current.isCurrent>[0])=>activeScope.current===scopeIdentity&&requestScope.current.isCurrent(ticket)
  const {confirm,confirmation}=useWorkbenchConfirm()
  const confirmLeave=useCallback(()=>confirm({title:'放弃配置修改',body:'配置有未保存更改，确定离开？',confirmLabel:'放弃修改'}),[confirm])
  useNavigationGuard(JSON.stringify([connection.id,page.id]),draftDirty,confirmLeave,connection.id)
  useEffect(()=>{onDirty(dirty)},[dirty,onDirty])
  const load=async (discard = false) => {
    const ticket=requestScope.current.latest('config');setBusy(true);setError('')
    try {const value=await api(bridge,connection,'nacos-config',page,ticket.signal);if (!isCurrent(ticket)) return
      const configType=resolveNacosConfigType(value.type,page.dataId)
      // 只读视图换的是远端快照；本地草稿只在没有改动（或明确丢弃）时同步，避免刷新把编辑中的草稿冲掉。
      if (readOnly) {setBaseline({...value,type:configType});setType(configType);setUnknown(false);setDeleted(false);if(!current.current.dirty||discard)setText(value.content)}
      else if (current.current.dirty && !discard) {setError('当前有未保存更改，已保留草稿。请通过差异核对远端版本。');setPreview({before:value.content,after:current.current.text,conflict:true})}
      else {setBaseline({...value,type:configType});setText(value.content);setType(configType);setUnknown(false);setDeleted(false);setCreating(false)}
    } catch(e) {if(isCurrent(ticket)) setError((e as Error).message)} finally {if(isCurrent(ticket))setBusy(false);requestScope.current.finish(ticket)}
  }
  useEffect(()=>{requestScope.current.invalidate(scopeIdentity);setPreview(undefined);setBusy(false);if(connection.live&&!current.current.creating)void load();return()=>requestScope.current.invalidate('closed')},[connection.id,connection.generation,connection.live])
  const prepare=async(kind:string)=>{
    const ticket=requestScope.current.latest('change');setBusy(true);setError('')
    try {
      const change={...page,kind,content:text,type,expectedMd5:baseline?.md5}
      const issues=kind==='delete'?[]:diagnoseNacosConfigFormat(text,type)
      if(issues.length){setPreview({kind,before:baseline?.content||'',after:text,type,issues,change,scopeIdentity});return}
      const value=await api(bridge,connection,'nacos-preview',change,ticket.signal)
      if(isCurrent(ticket))setPreview({...value,type,issues,change,scopeIdentity})
    }
    catch(e){if(isCurrent(ticket))setError((e as Error).message)}
    finally{if(isCurrent(ticket))setBusy(false);requestScope.current.finish(ticket)}
  }
  const submit=async()=>{
    if(!preview?.previewToken||preview.issues?.length||!connection.live||preview.scopeIdentity!==scopeIdentity)return
    const ticket=requestScope.current.latest('change');const change=preview;setBusy(true);setError('')
    try{
      if(change.kind!=='delete')validateNacosConfigFormat(change.change.content,change.change.type)
      const result=await api(bridge,connection,'nacos-write',{...change.change,previewToken:change.previewToken},ticket.signal)
      if(!isCurrent(ticket))return
      if(result.executionStatus && result.executionStatus!=='succeeded'){setUnknown(true);throw new Error('配置结果未知，请读取核对，勿重试。')}
      setPreview(undefined)
      if(change.kind==='delete'){setBaseline(undefined);setText('');setDeleted(true);onDeleted()}
      else{setCreating(false);current.current.dirty=false;await load(true)}
    }catch(e){if(isCurrent(ticket)){if((e as any).executionStatus==='unknown'||(e as any).effect==='unknown')setUnknown(true);setError((e as Error).message)}}
    finally{if(isCurrent(ticket))setBusy(false);requestScope.current.finish(ticket)}
  }
  return <section className="db-nacos-config">
    {confirmation}
    <ResourceHeading actionLabel="更多配置操作" title={page.dataId} summary={<ResourceStatus tone={readOnly?'idle':unknown||dirty?'warn':'idle'}>{readOnly?'只读详情':deleted?'已删除':unknown?'待核对':dirty?'未保存':creating?'新草稿':'已同步'}</ResourceStatus>}
      actionItems={readOnly
        ? [{id:'search',label:'查找',icon:<Search size={14}/>,onClick:()=>editorRef.current?.openSearch()},
           {id:'refresh',label:'刷新',disabled:busy||!connection.live,onClick:()=>void load()}]
        : [{id:'publish',label:'预览发布',priority:'primary',busy,disabled:unknown||deleted||!connection.live||(!creating&&!baseline),onClick:()=>void prepare(creating?'create':'update')},
           {id:'refresh',label:'刷新核对',disabled:busy||!connection.live,onClick:()=>void load()},
           {id:'delete',label:'预览删除',danger:true,visible:!!baseline,disabled:busy||unknown||deleted||!connection.live,onClick:()=>void prepare('delete')}]}/>
    <ResourceMetadata items={[{label:'Namespace',value:page.namespaceId || 'public'},{label:'Group',value:page.group},...(readOnly?[{label:'格式',value:type},{label:'MD5',value:baseline?.md5 || '—'}]:[])]}/>
    {!readOnly&&<ResourceFilters label="配置格式与详情"><label className="db-resource-inline-field" onClick={event=>{if(event.target===formatSelect.current)return;event.preventDefault();formatSelect.current?.showPicker?.()}}>格式<select ref={formatSelect} aria-label="配置格式" style={{width:160,flex:'0 0 160px'}} value={type} disabled={busy} onChange={e=>{setType(e.target.value);setFormatNotice(null)}}>{!isSupportedNacosConfigType(type)&&<option value={type}>{type}（未校验）</option>}{NACOS_CONFIG_TYPES.map(item=><option key={item.type} value={item.type}>{item.label}</option>)}</select></label>
      <button type="button" className="db-text-button" aria-expanded={showDetails} onClick={()=>setShowDetails(value=>!value)}>详情</button>
      <IconButton label="查找替换" disabled={busy||deleted||!connection.live} onClick={()=>editorRef.current?.openSearch(true)}><Search size={15}/></IconButton>
      <IconButton label="格式化全文" disabled={busy||unknown||deleted||!connection.live} onClick={format}><WandSparkles size={15}/></IconButton>
    </ResourceFilters>}
    {!readOnly&&showDetails&&<p className="db-info-note db-mono">MD5：{baseline?.md5 || '尚未发布'}</p>}
    {!readOnly&&formatNotice&&<p className={formatNotice.ok?'db-info-note':'db-warning-note'} role={formatNotice.ok?undefined:'alert'}>{formatNotice.text}</p>}
    {!readOnly&&nacosConfigValidationNote(type)&&<p className="db-info-note">{nacosConfigValidationNote(type)}</p>}

    {error&&<ResourceError message={error}/>} {!readOnly&&unknown&&<p className="db-warning-note">结果需核对，已禁止重新提交。确认远端内容后可丢弃草稿并重新读取。</p>}
    {!readOnly&&unknown&&<button className="db-text-button" onClick={()=>{void load(true)}}>丢弃草稿并读取</button>}
    <ConfigEditor ref={editorRef} value={shown} type={type} onChange={value=>{if(!readOnly)setText(value)}} focusRequest={focusEditor} readOnly={readOnly||busy||unknown||deleted}/>
    {!readOnly&&preview&&<DialogFrame title={preview.conflict?'远端与草稿差异':'确认配置变更'} busy={busy} size="wide" close={closePreview} footer={<><button className="db-text-button" disabled={busy} onClick={closePreview}>{preview.issues?.length?'返回修改':'取消'}</button>{preview.conflict&&<button className="db-text-button" disabled={busy} onClick={()=>{closePreview();void load(true)}}>丢弃草稿并读取</button>}{!preview.conflict&&<button className="db-primary" disabled={busy||unknown||!connection.live||preview.scopeIdentity!==scopeIdentity||!!preview.issues?.length||!preview.previewToken} onClick={()=>void submit()}>确认{preview.kind==='delete'?'删除':'发布'}</button>}</>}><p className="db-config-preview-target">{page.namespaceId || 'public'} / {page.group} / {page.dataId}</p>{!!preview.issues?.length&&<p className="db-info-note">草稿格式检查；尚未核对远端版本。</p>}{preview.concurrencyProtection === 'cas' ? <p className="db-info-note">更新使用 CAS 核对审批版本。</p> : preview.concurrencyProtection === 'best-effort' && preview.warning ? <p className="db-warning-note">{preview.warning}</p> : null}<ConfigDiff before={preview.before} after={preview.after} type={preview.kind==='delete'?'text':preview.type||type} issues={preview.issues} autoFocus/></DialogFrame>}
  </section>
}
// 历史列表接口不返回 md5（实测 Nacos 2.5.1 列表为 null，只有版本详情带 md5），
// 因此对当前页缺 md5 的行逐条补取详情。
// 上限取 16：面板表格可视高度约 450px、行高 28–32px，一屏约 14 行，16 条足够填满首屏；
// 整页 50 行时最多只发 16 个详情请求（并发 4），超出的行保留 “—”，不会随页大小线性放大。
const HISTORY_MD5_LIMIT = 16
function useHistoryMd5(bridge:WorkspaceBridge,connection:Connection,page:Page,rows:any[]){
  const visible=useWorkspaceVisible()
  // 缓存与行集合绑定：翻页/换配置即新 key，旧页补到的值直接作废，不会串到新页。
  const pageKey=rows.map(row=>String(row.id)).join(',')
  const [cache,setCache]=useState<{key:string;values:Record<string,string>}>({key:'',values:{}})
  const values=cache.key===pageKey?cache.values:{}
  const valuesRef=useRef(values);valuesRef.current=values
  useEffect(()=>{
    // 面板不可见（切到别的页签/来源，pane 被隐藏）时不发补取请求。
    if(!visible||!connection.live||!bridge.sourceRequest)return
    const queue=rows.filter(row=>row.id!=null&&!row.md5&&!valuesRef.current[String(row.id)])
      .map(row=>String(row.id)).slice(0,HISTORY_MD5_LIMIT)
    if(!queue.length)return
    const controller=new AbortController()
    const take=async()=>{
      while(queue.length&&!controller.signal.aborted){
        const historyId=queue.shift()!
        try{
          const detail=await api(bridge,connection,'nacos-history',{namespaceId:page.namespaceId,group:page.group,dataId:page.dataId,historyId},controller.signal)
          if(!controller.signal.aborted&&detail?.md5)setCache(old=>old.key===pageKey
            ?(old.values[historyId]?old:{key:pageKey,values:{...old.values,[historyId]:detail.md5}})
            :{key:pageKey,values:{[historyId]:detail.md5}})
        }catch{
          // 单行补取失败不影响列表其余内容，保留 “—” 占位。
        }
      }
    }
    void Promise.all(Array.from({length:Math.min(4,queue.length)},take))
    // 翻页、切视图、关闭面板或面板隐藏时中止在途请求并丢弃剩余队列。
    return ()=>{controller.abort()}
  },[visible,pageKey,bridge,connection.id,connection.generation,connection.live,page.namespaceId,page.group,page.dataId])
  return values
}
// 毫秒与时区对历史列表没有信息量，压缩成 “YYYY-MM-DD HH:mm:ss”，完整值保留在悬停标题里。
function shortHistoryTime(value:unknown){
  const text=typeof value==='string'?value:''
  const match=/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/.exec(text)
  return match?`${match[1]} ${match[2]}`:text
}
function DetailPage({bridge,connection,page}: {bridge:WorkspaceBridge;connection:Connection;page:Page}) {
  const [pageNo,setPage]=useState(1),[historyId,setHistory]=useState(''),[cluster,setCluster]=useState('DEFAULT'),[showDiff,setDiff]=useState(false)
  const operation=page.kind==='history'?'nacos-history':page.kind==='listeners'?'nacos-listeners':'nacos-service'
  const read=useRead(bridge,connection,operation,{...page,pageNo,pageSize:50,...(historyId?{historyId}:{})})
  useEffect(()=>{if(page.kind==='service'&&read.value?.clusters?.length&&!read.value.clusters.some((c:any)=>c.name===cluster)){setCluster(read.value.clusters[0].name);setPage(1)}},[read.value,cluster,page.kind])
  const instances=useRead(bridge,connection,page.kind==='service'?'nacos-instances':'nacos-config',{...page,clusterName:cluster,pageNo,pageSize:50},(page.kind==='service'&&!!read.value&&(read.value.clusters?.length ? read.value.clusters.some((c:any)=>c.name===cluster) : true))||(page.kind==='history'&&showDiff))
  const value=read.value
  const {confirm,confirmation}=useWorkbenchConfirm()
  const [instanceError,setInstanceError]=useState(''),[toggling,setToggling]=useState('')
  const instanceKey=(i:any)=>`${i.ip}:${i.port}:${i.clusterName||'DEFAULT'}`
  // 上下线只切 enabled、不删实例；临时实例由心跳维护，确认框里把这条限制说清楚。
  const toggleInstance=async (instance:any)=>{
    const enabled=!instance.enabled
    const cluster=instance.clusterName||'DEFAULT'
    const ok=await confirm({
      title:enabled?'上线实例':'下线实例',
      body:<>{instance.ip}:{instance.port}（{cluster}）{enabled?'恢复接收流量':'停止接收流量'}。{instance.ephemeral?'临时实例由客户端心跳维护，客户端继续注册时状态可能被覆盖。':'持久实例状态写入注册中心，刷新后可核对。'}</>,
      confirmLabel:enabled?'上线':'下线',danger:!enabled,
    })
    if(!ok)return
    setToggling(instanceKey(instance));setInstanceError('')
    try{
      await api(bridge,connection,'nacos-instance-write',{
        namespaceId:page.namespaceId||'',group:page.group,serviceName:page.serviceName,
        ip:instance.ip,port:instance.port,clusterName:cluster,
        ...(typeof instance.ephemeral==='boolean'?{ephemeral:instance.ephemeral}:{}),
        ...(instance.weight!==undefined?{weight:instance.weight}:{}),
        ...(instance.metadata!==undefined?{metadata:instance.metadata}:{}),enabled,
      })
      instances.reload()
    }catch(e){setInstanceError(e instanceof Error?e.message:'实例状态变更失败')}
    finally{setToggling('')}
  }
  const historyRows=page.kind==='history'&&!historyId&&Array.isArray(value?.items)?value.items:[]
  const historyMd5=useHistoryMd5(bridge,connection,page,historyRows)
  const listenerEntries=Object.entries(value?.listeners?.lisentersGroupkeyStatus || {}).slice(0,200).map(([client,status])=>({client,md5:typeof status==='string'?status:JSON.stringify(status)}))
  // Nacos 的 collectStatus 是采集结果码（成功为 200），不是可直接展示的文案；
  // 读取完成前也不再用 “未知” 占位，避免把加载中间态当成真实状态留在页面上。
  const collectStatus=value?.listeners?.collectStatus
  const collectText=collectStatus==null?'—':String(collectStatus)==='200'?'正常':`异常（${collectStatus}）`
  // 历史/监听者已由上方页签标明当前视图，标题行不再重复同一个词；服务详情没有页签独立承载，仍保留。
  const viewLabel=page.kind==='service'?pageLabels[page.kind]:undefined
  // 列表壳的加载文案会挤占表头之上的空间（切换时表体下移约 40px）。这里只用 aria-busy 告知读屏，
  // 表头始终保留、行区加载期间为空，DOM 里不再出现可见的 “正在加载” 文案与 spinner。
  return <ResourceList title={`${page.group}/${page.dataId||page.serviceName} · ${pageLabels[page.kind]}`} bodyClassName="db-resource-body" header={<><ResourceHeading title={page.dataId||page.serviceName} summary={viewLabel} actionItems={[{id:'refresh',label:'刷新',onClick:()=>{read.reload();instances.reload()}}]}/><ResourceMetadata items={[{label:'Namespace',value:page.namespaceId || 'public'},{label:'Group',value:page.group}]}/></>} loading={read.busy} loadingContent={null} error={read.error || instances.error} paging={page.kind==='history'&&!historyId?<Pagination pageSize={50} page={pageNo} total={value?.total} onPage={setPage}/>:undefined}>
    {page.kind==='history'&&<>{historyId?<><div className="db-resource-actions"><button className="db-text-button" onClick={()=>{setHistory('');setDiff(false)}}>返回历史列表</button><button className="db-text-button" onClick={()=>setDiff(v=>!v)}>与当前配置 Diff</button></div>{showDiff&&instances.value?<ConfigDiff before={value?.content||''} after={instances.value.content} type={value?.type||instances.value.type||'text'}/>:<ConfigEditor key={historyId} value={value?.content||''} type={value?.type||'text'} readOnly onChange={()=>{}}/>}</>:<DbTable rows={historyRows} rowKey={(row:any)=>String(row.id)} columns={[{key:'id',title:'版本',width:80,render:(row:any)=><button className="db-text-button" onClick={()=>setHistory(String(row.id))}>{row.id}</button>},{key:'lastModifiedTime',title:'修改时间',width:190,render:(row:any)=><span title={row.lastModifiedTime}>{shortHistoryTime(row.lastModifiedTime)}</span>},{key:'srcUser',title:'操作者',width:110,render:(row:any)=>row.srcUser||row.lastModifiedUser||'—'},{key:'md5',title:'MD5',render:(row:any)=>row.md5||historyMd5[String(row.id)]||'—'}]}/>}</>}
    {page.kind==='listeners'&&<><div className="db-resource-actions"><span className="db-resource-summary" title={collectStatus==null?undefined:`collectStatus=${collectStatus}`}>采样状态：{collectText}</span><ResourceHelp label="监听采样说明">监听状态是采样结果；空列表不代表配置未生效。</ResourceHelp></div><DbTable rows={listenerEntries} rowKey={row=>row.client} columns={[{key:'client',title:'客户端'},{key:'md5',title:'报告 MD5 / 状态'}]}/>{Object.keys(value?.listeners?.lisentersGroupkeyStatus || {}).length>200&&<p>仅展示前 200 个监听者；接口没有远端分页。</p>}</>}
    {page.kind==='service'&&<>{confirmation}<div className="db-resource-actions"><ResourceHelp label="健康状态说明">健康状态由注册中心报告，不等同于业务实际可用性。</ResourceHelp><label className="db-resource-inline-field">集群<select aria-label="集群" value={cluster} onChange={e=>{setCluster(e.target.value);setPage(1)}}>{(value?.clusters?.map((c:any)=>c.name)||['DEFAULT']).map((name:string)=><option key={name}>{name}</option>)}</select></label></div>{instanceError&&<p role="alert" className="db-warning-note">{instanceError}</p>}<DbTable rows={instances.value?.list || []} rowKey={instanceKey} loading={instances.busy} columns={[{key:'ip',title:'IP'},{key:'port',title:'端口'},{key:'clusterName',title:'集群'},{key:'healthy',title:'健康',render:(i:any)=><span className={`db-resource-badge ${i.healthy?'is-ok':'is-warn'}`}>{i.healthy?'健康':'异常'}</span>},{key:'enabled',title:'启用',render:(i:any)=><span className="db-resource-badge">{i.enabled?'已启用':'已停用'}</span>},{key:'weight',title:'权重'},{key:'metadata',title:'Metadata',render:(i:any)=><pre>{JSON.stringify(i.metadata)}</pre>},{key:'actions',title:'操作',render:(i:any)=><button type="button" className="db-text-button" disabled={!!toggling||!connection.live} onClick={()=>void toggleInstance(i)}>{toggling===instanceKey(i)?'处理中…':i.enabled?'下线':'上线'}</button>}]}/><footer className="db-resource-pagination"><Pagination pageSize={50} page={pageNo} total={instances.value?.count} onPage={setPage}/></footer></>}
  </ResourceList>
}
function ConfigResourcePage({bridge,connection,page,onDirty,onDeleted,onKind}: {bridge:WorkspaceBridge;connection:Connection;page:Page;onDirty(dirty:boolean):void;onDeleted():void;onKind(kind:ConfigView):void}) {
  const [editorMounted,setEditorMounted]=useState(false)
  // 详情与编辑共用同一个 ConfigPage 实例，只切换 readOnly；切走不卸载，草稿和已读内容都保留。
  const configView=page.kind==='config'||page.kind==='detail'
  const showEditor=editorMounted || configView
  if (showEditor && !editorMounted) setEditorMounted(true)
  const view=(kind:ConfigView,label:string)=><button type="button" className={page.kind===kind?'is-active':''} aria-pressed={page.kind===kind} onClick={()=>onKind(kind)}>{label}</button>
  return <div className="db-nacos-config-resource">
    <div className="db-result-tabs" aria-label="配置视图">{view('detail','详情')}{view('config','编辑')}{view('history','历史')}{view('listeners','监听者')}</div>
    {showEditor && <div hidden={!configView}><ConfigPage bridge={bridge} connection={connection} page={page} readOnly={page.kind==='detail'} onDirty={onDirty} onDeleted={onDeleted}/></div>}
    {page.kind==='history' && <DetailPage bridge={bridge} connection={connection} page={{...page,kind:'history'}}/>}
    {page.kind==='listeners' && <DetailPage bridge={bridge} connection={connection} page={{...page,kind:'listeners'}}/>}
  </div>
}
export function useNacosBindings({host:bridge,connection,navigation,catalogRoot,connections,hostFor}:WorkspaceSourceContext):StandardSourceBindings {
  const {confirm,confirmation}=useWorkbenchConfirm()
  // 工作台页签条跨连接共用：配置/服务页签按打开时的连接渲染，不能跟着当前浏览连接走。
  const ownerOf=(id?:string)=>(id&&connections?.find(row=>row.id===id))||connection
  const hostOf=(id?:string)=>(id&&hostFor?.(id))||bridge
  const [dirty,setDirty]=useState<Record<string,boolean>>({})
  const dirtyRef=useRef(dirty);dirtyRef.current=dirty
  const updateDirty=useCallback((id:string,value:boolean)=>setDirty(old=>old[id]===value?old:{...old,[id]:value}),[])
  // 统一页签模型：Nacos 的家是全局「对象」页签（内容跟随当前浏览连接），不再自建 home 页签。
  const homeId = OBJECT_LIST_TAB_ID
  const initialItems = useMemo(() => [{ id: OBJECT_LIST_TAB_ID, kind: 'objects' as const }], [])
  const open=(page:Page)=>navigation!.open({...page, ownerConnectionId: connection.id})
  const openConfig=(page:Page)=>{
    const id=configTabId(connection.id,page.namespaceId,page.group,page.dataId)
    navigation!.setTabs(previous=>previous.some(tab=>tab.id===id)
      // 同 id 只会在同一连接内命中；owner 仍显式刷新，避免旧页签带着别的连接归属留在共享条上。
      ? previous.map(tab=>tab.id===id?{...(tab as Page),kind:page.kind,create:(tab as Page).create,ownerConnectionId:connection.id}:tab)
      : [...previous,{...page,id,ownerConnectionId:connection.id}])
    navigation!.setActive(id)
  }
  const showConfigView=(id:string,kind:ConfigView)=>navigation!.setTabs(previous=>previous.map(tab=>tab.id===id?{...(tab as Page),kind}:tab))
  return {sourceName:'Nacos',pages:{initialItems,initialActive:homeId,fallback:homeId,keepMounted:true,
    // 只认领 Nacos 自己的页签：对象页签（全局唯一）+ 配置/服务/操作记录。
    keepTab:item=>['objects','detail','config','history','listeners','service','activity'].includes((item as Page).kind),
    beforeClose:item=>!dirtyRef.current[item.id]||confirm({title:'关闭配置',body:'配置有未保存更改，确定关闭？',confirmLabel:'放弃并关闭'}),
    extra:confirmation,
    onClose:item=>setDirty(old=>{const next={...old};delete next[item.id];return next}),
    describe:item=>{const page=item as Page;const label=page.kind==='objects'?'对象':page.kind==='activity'?'操作记录':page.kind==='service'?`${page.serviceName} · ${pageLabels.service}`:page.dataId||page.serviceName;return {id:page.id,label,closable:page.kind!=='objects',dirty:!!dirty[page.id]}},
    content:item=>{const page=item as Page
      const pageOwner=(page as Page&{ownerConnectionId?:string}).ownerConnectionId
      const owner=ownerOf(pageOwner), ownerBridge=hostOf(pageOwner)
      if(page.kind==='objects')return <Overview bridge={ownerBridge} connection={owner} root={catalogRoot} open={open} openConfig={openConfig}/>
      if(page.kind==='activity')return <AiQueryFrame bridge={ownerBridge} connection={owner}><p>配置变更与 AI 操作记录。正文不保存到执行历史。</p></AiQueryFrame>
      if(page.kind==='service')return <DetailPage bridge={ownerBridge} connection={owner} page={page}/>
      return <ConfigResourcePage bridge={ownerBridge} connection={owner} page={page} onDirty={value=>updateDirty(page.id,value)} onDeleted={()=>{dirtyRef.current={...dirtyRef.current,[page.id]:false};updateDirty(page.id,false);void navigation!.close(page.id)}} onKind={kind=>showConfigView(page.id,kind)}/>}
  }}
}

const MemoOverview = memo(OverviewContents, sameDisplayProps)
function Overview(props: Parameters<typeof OverviewContents>[0]) {
  return <MemoOverview {...useLiveCallbacks(props)} />
}
