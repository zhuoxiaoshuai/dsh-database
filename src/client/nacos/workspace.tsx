import { memo } from 'react'
import { useLiveCallbacks, sameDisplayProps } from '../workspace/parts/hooks/live-render.ts'
import {ResourceStatus} from '../workspace/parts/feedback/resource-status.tsx'
import {ResourceFilter,ResourceFilters} from '../workspace/parts/layout/resource-filters.tsx'
import {useTabMemory,useTabUsage,useTabVisible} from '../workspace/tab-host.tsx'
import { TabBackButton, useTabBackLocation } from '../workspace/tab-back.tsx'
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
import {DbTable} from '../workspace/parts/layout/db-table.tsx'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type {Connection} from '../../shared/workbench.ts'
import type {ConnectionWorkspaceBridge} from '../workspace/connection-workspace-bridge.ts'
import type {NavigationItem, WorkspaceNavigation} from '../workspace/source/workspace-navigation.ts'
import {createRequestScope, type RequestTicket} from '../workspace/parts/request-scope.ts'
import {ResourceError, ResourceList, ResourceHeading} from '../workspace/parts/layout/resource-list.tsx'
import {DialogFrame} from '../workspace/parts/overlay/dialog-frame.tsx'
import {useNavigationGuard} from '../workspace/parts/navigation-guard.ts'
import {ConfigEditor, ConfigDiff, type ConfigEditorHandle} from './config-editor.tsx'

type Target = {namespaceId: string; group: string; dataId?: string; serviceName?: string}
/** 配置页签内的四个视图：详情与编辑共用一份页面，历史/监听者各自渲染。 */
type ConfigView = 'detail' | 'config' | 'history' | 'listeners'
type Feature = 'config' | 'naming'
type Page = Target & {id: string; kind: 'objects' | ConfigView | 'service'; create?: boolean; dirty?: boolean}
// 页签 id 一律带连接前缀：多个 Nacos 连接共用一条页签条时，同 namespace/group/dataId 不能互相覆盖。
const configTabId = (connectionId: string, namespaceId: string, group: string, dataId: string | undefined) => JSON.stringify([connectionId, namespaceId, group, dataId])
const serviceTabId = (connectionId: string, namespaceId: string, group: string, serviceName: string | undefined) => JSON.stringify([connectionId, namespaceId, group, serviceName, 'service'])
// detail（配置详情）只在 ConfigResourcePage 的页签里出现，不进 DetailPage 标题；
// 补键是为满足 Page.kind 联合的完备索引，运行时 DetailPage 不会被 detail 调用。
const pageLabels={objects:'对象',detail:'详情',config:'配置',history:'历史',listeners:'监听者',service:'服务详情'}
function parseCatalogRoot(value: string | undefined): { namespaceId?: string; feature?: string } {
  try { return value ? JSON.parse(value) : {} } catch { return {} }
}
const api = (bridge: ConnectionWorkspaceBridge, connection: Connection, operation: string, input: object, signal?: AbortSignal): Promise<any> => {
  if (!connection.live || !bridge.sourceRequest) return Promise.reject(new Error('请先连接 Nacos。'))
  return bridge.sourceRequest(connection,'nacos-request',{operation,...input},signal)
}
function useRead(bridge: ConnectionWorkspaceBridge, connection: Connection, operation: string, input: object, enabled = true) {
  const identity = JSON.stringify([connection.id,connection.generation,connection.live,operation,input]), scope = useRef(createRequestScope(identity))
  const active=useRef(identity);active.current=identity
  const alive=useRef(true)
  useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[])
  const isCurrent=(ticket:Parameters<typeof scope.current.isCurrent>[0])=>active.current===identity&&scope.current.isCurrent(ticket)
  const [value,setValue] = useState<any>(), [error,setError] = useState(''), [busy,setBusy] = useState(false), [refresh,setRefresh] = useState({token:0,silent:false})
  const memory=useTabMemory<{identity?:string;executionId?:string}>('nacos:'+JSON.stringify([operation,input]))
  const restored=useRef({identity,saved:memory.value,consumed:false})
  useTabUsage(value,busy)
  useEffect(() => {
    scope.current.invalidate(identity); if (!enabled) {setValue(undefined);setBusy(false);return}
    const ticket = scope.current.latest('read')
    // 静默刷新（对账/手动刷新实例列表）：保留上一份数据、不置 busy，表格不出现空档和加载行。
    const silent=refresh.token>0&&refresh.silent
    const snapshot=restored.current
    // 只有留存结果确实带 executionId 时才走补取；否则直接正常读取。
    // 之前先把「结果已释放」写进 UI，Nacos 读取没有 executionId 时会永久卡在报错 + 空表。
    const saved=!snapshot.consumed&&snapshot.identity===identity&&refresh.token===0?snapshot.saved:undefined
    snapshot.consumed=true
    if(silent)setError('')
    else{setBusy(true);setError('');setValue(undefined)}
    const readNow=()=>{
      void api(bridge,connection,operation,input,ticket.signal).then(v => {if (isCurrent(ticket)){setValue(v);memory.save({identity,executionId:v?.executionId})}})
        .catch(e => {if (isCurrent(ticket)) setError(e.message)})
        .finally(() => {if (isCurrent(ticket)) setBusy(false); scope.current.finish(ticket)})
    }
    if(saved?.identity===identity&&saved.executionId&&bridge.executions){
      void bridge.executions('execution-get',{executionId:saved.executionId},ticket.signal).then(record => {
        if(!isCurrent(ticket))return
        const result=record as {resultEnvelope?:{payload?:unknown}}
        // 补取不到结果就回落到一次正常读取，切换页签不需要用户手点刷新。
        if(result.resultEnvelope?.payload){setValue(result.resultEnvelope.payload);setError('');setBusy(false);scope.current.finish(ticket)}
        else readNow()
      }).catch(()=>{if(isCurrent(ticket))readNow()})
    }else readNow()
    return () => scope.current.cancel(ticket)
  },[bridge,identity,refresh,enabled])
  const bump=(silent:boolean)=>setRefresh(current=>({token:current.token+1,silent}))
  const reload=()=>bump(false)
  const reloadSilent=()=>bump(true)
  // 供对账轮询直读一次：不经过 busy/清空，只在该读取仍然有效时写回 value。
  const poll=(signal?:AbortSignal)=>api(bridge,connection,operation,input,signal).then(v=>{
    if(alive.current&&active.current===identity){setValue(v);setError('')}
    return v
  })
  return {value,error,busy,reload,reloadSilent,poll}
}
const instanceCountText=(value:unknown)=>{
  if(typeof value==='number'&&Number.isFinite(value))return String(value)
  if(typeof value==='string'&&/^\d+$/.test(value))return value
  return '—'
}
/** 标题行内联元信息：Namespace/Group（只读详情加格式/MD5）紧跟标题，不再单独占一行小字。 */
function InlineMeta({items}:{items:{label:string;value:ReactNode}[]}) {
  return <span className="db-nacos-inline-meta">{items.map(item=><span key={item.label}><span className="db-nacos-inline-label">{item.label}</span><b>{item.value}</b></span>)}</span>
}

export function NacosTree({bridge,connection,onSelect,selectedId,refreshToken=0}: {bridge:ConnectionWorkspaceBridge;connection:Connection;onSelect(id:string):void;selectedId?:string;refreshToken?:number}) {
  const read = useRead(bridge,connection,'nacos-namespaces',{refreshToken})
  const namespaces = read.value?.items || []
  // 左树只标识命名空间：选中项只带 namespaceId，功能切换在右侧页签里完成。
  const fallback=JSON.stringify({namespaceId:connection.database || ''})
  const activeNamespace=parseCatalogRoot(selectedId===undefined ? fallback : selectedId || fallback).namespaceId || ''
  return <div className="db-nacos-tree">{read.error && <p role="alert">{read.error}<button onClick={read.reload}>重试</button></p>}{read.busy && <p>正在读取 Namespace…</p>}
    {namespaces.slice(0,200).map((n:any) => {
      const namespaceId=n.namespace || ''
      return <SearchTreeNode key={namespaceId || 'public'} icon={<SolidFolder size={14} className={`db-tree-icon db-tree-icon-schema${activeNamespace===namespaceId?' is-current':''}`}/>} text={n.namespaceShowName || n.namespace || 'public'} selected={activeNamespace===namespaceId} onSelect={()=>onSelect(JSON.stringify({namespaceId}))}/>
    })}
    {namespaces.length>200 && <p>仅展示前 200 个 Namespace。</p>}
  </div>
}
function OverviewContents({bridge,connection,root,open,openConfig}: {bridge:ConnectionWorkspaceBridge;connection:Connection;root:string;open(page:Page):void;openConfig(page:Page):void}) {
  const chosen = parseCatalogRoot(root)
  const namespaceId=chosen.namespaceId ?? connection.database ?? ''
  // 功能不再来自左树：命名空间内用右侧两个页签切换；旧 root 若带 feature:'naming' 仍兼容为初始页签。
  const [feature,setFeature]=useState<Feature>(chosen.feature==='naming'?'naming':'config')
  const [group,setGroup] = useState(''),[search,setSearch] = useState(''),[query,setQuery] = useState({group:'',search:''}),[page,setPage] = useState(1),[adding,setAdding] = useState(false),[newId,setNewId] = useState(''),[newGroup,setNewGroup] = useState('DEFAULT_GROUP')
  useEffect(() => {setPage(1);setAdding(false)},[root])
  useEffect(() => {setPage(1)},[feature])
  const namespaces=useRead(bridge,connection,'nacos-namespaces',{})
  const allNamespaces=namespaces.value?.items || [{namespace:'',namespaceShowName:'public'}]
  const selectedNamespace=allNamespaces.find((n:any)=>(n.namespace || '')===namespaceId)
  // 命名空间是标题主体；功能页签标明当前列表所属的管理面。
  const namespaceLabel=selectedNamespace?.namespaceShowName || namespaceId || 'public'
  const sectionLabel=feature==='config'?'配置管理':'服务发现'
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
  const switchFeature=(next:Feature)=>{
    if(next===feature)return
    setFeature(next);setPage(1);setSearch('');setQuery(current=>current.search?{...current,search:''}:current)
  }
  useTabBackLocation('nacos-overview:feature', {
    key: feature,
    data: { namespaceId, feature },
    label: feature === 'config' ? '配置管理' : '服务发现',
  }, data => {
    const next = data as { namespaceId?: unknown; feature?: unknown } | undefined
    if (next?.namespaceId !== namespaceId) return false
    if (next.feature !== 'config' && next.feature !== 'naming') return false
    switchFeature(next.feature)
    return true
  })
  const select = (row:any,kind:Page['kind']) => {
    const group=row.group || row.groupName || 'DEFAULT_GROUP'
    const target={namespaceId,group,dataId:row.dataId,serviceName:row.name || row.serviceName}
    if (kind==='config'||kind==='detail'||kind==='history'||kind==='listeners') openConfig({...target,kind,id:configTabId(connection.id,namespaceId,group,target.dataId)})
    else open({...target,kind,id:serviceTabId(connection.id,namespaceId,group,target.serviceName)})
  }
  const actionItems=feature==='config'
    ? [{id:'refresh',label:'刷新',icon:<RefreshCw size={14}/>,onClick:read.reload},{id:'create',label:'新增配置',priority:'primary' as const,onClick:()=>setAdding(true)}]
    : [{id:'refresh',label:'刷新',icon:<RefreshCw size={14}/>,onClick:read.reload}]
  const featureTab=(id:Feature,label:string)=><button key={id} type="button" role="tab" aria-selected={feature===id} tabIndex={feature===id?0:-1} className={feature===id?'is-active':''} onClick={()=>switchFeature(id)}>{label}</button>
  const columns=feature==='config'
    ? [
      {key:'name',title:'Data ID',render:(row:any)=>row.dataId || row.name || row.serviceName},
      {key:'group',title:'Group',render:(row:any)=>row.group || row.groupName},
      {key:'actions',title:'操作',render:(row:any)=><><button className="db-text-button" disabled={staleRows} onClick={()=>select(row,'config')}>编辑</button><button className="db-text-button" disabled={staleRows} onClick={()=>select(row,'history')}>历史</button><button className="db-text-button" disabled={staleRows} onClick={()=>select(row,'listeners')}>监听者</button></>},
    ]
    : [
      {key:'name',title:'服务名',render:(row:any)=>row.name || row.serviceName},
      {key:'group',title:'Group',render:(row:any)=>row.group || row.groupName},
      {key:'ipCount',title:'实例数',width:84,align:'right' as const,className:'db-num',render:(row:any)=>instanceCountText(row.ipCount)},
      {key:'healthyInstanceCount',title:'健康实例',width:92,align:'right' as const,className:'db-num',render:(row:any)=>instanceCountText(row.healthyInstanceCount)},
      {key:'actions',title:'操作',render:(row:any)=><button className="db-text-button" disabled={staleRows} onClick={()=>select(row,'service')}>详情</button>},
    ]
  return <ResourceList className="db-resource-list db-nacos-overview" title={`${namespaceLabel} · ${sectionLabel}`} bodyClassName="db-resource-body" loading={read.busy} loadingContent={null} error={read.error || namespaces.error}
    header={<><ResourceHeading title={namespaceLabel} leading={<TabBackButton />} actionItems={actionItems}/><div className="db-nacos-feature-tabs" role="tablist" aria-label="命名空间视图">{featureTab('config','配置管理')}{featureTab('naming','服务发现')}</div><ResourceFilters onSubmit={e=>{e.preventDefault();setQuery({group,search});setPage(1);read.reload()}}><ResourceFilter label={feature==='config'?'Data ID':'服务名'}><input aria-label="资源名称" placeholder={feature==='config'?'Data ID':'服务名'} value={search} onChange={e=>setSearch(e.target.value)}/></ResourceFilter><ResourceFilter label="Group"><input aria-label="Group" placeholder="Group" value={group} onChange={e=>setGroup(e.target.value)}/></ResourceFilter>
      <button className="db-btn" type="submit">搜索</button></ResourceFilters></>}
    paging={<Pagination pageSize={50} page={page} total={total} onPage={setPage}/>}>
    <DbTable rows={rows} rowKey={(row:any,i)=>JSON.stringify([row.group,row.dataId,row.name,i])} loading={read.busy&&!rows.length} onRowDoubleClick={(row:any)=>{if(staleRows)return;select(row,feature==='config'?'detail':'service')}} columns={columns}/>

    {adding&&feature==='config'&&<DialogFrame title="新增配置" close={()=>setAdding(false)} footer={<button className="db-primary" disabled={!newId||!newGroup} onClick={()=>{openConfig({id:configTabId(connection.id,namespaceId,newGroup,newId),kind:'config',namespaceId,group:newGroup,dataId:newId,create:true});setAdding(false)}}>创建草稿</button>}><div className="db-resource-form"><label>Data ID<input value={newId} onChange={e=>setNewId(e.target.value)}/></label><label>Group<input value={newGroup} onChange={e=>setNewGroup(e.target.value)}/></label></div></DialogFrame>}
  </ResourceList>
}
/** 编辑与详情共用同一份页面：readOnly 只是收掉发布类操作并把正文锁住，读取、草稿和布局都走同一条路径。 */
function ConfigPage({bridge,connection,page,readOnly=false,onDirty,onDeleted}: {bridge:ConnectionWorkspaceBridge;connection:Connection;page:Page;readOnly?:boolean;onDirty(dirty:boolean):void;onDeleted():void}) {
  const [baseline,setBaseline]=useState<any>(),[text,setText]=useState(''),[type,setType]=useState('yaml'),[error,setError]=useState(''),[busy,setBusy]=useState(false),[preview,setPreview]=useState<any>(),[unknown,setUnknown]=useState(false),[creating,setCreating]=useState(!!page.create),[deleted,setDeleted]=useState(false)
  const [rechecking,setRechecking]=useState(false)
  // 草稿是否偏离远端与「当前视图是否算脏」分开：详情只读时正文锁定，但仍要知道草稿存在，避免刷新覆盖它。
  const draftDirty=creating ? !!text : !!baseline && (text!==baseline.content || type!==(baseline.type || 'text'))
  const dirty=!readOnly && draftDirty
  // 详情展示远端快照，编辑展示本地草稿；两者共用同一个编辑器实例。
  const shown=readOnly ? (baseline?.content ?? '') : text
  useTabUsage([baseline,preview],busy,dirty)
  const [focusEditor,setFocusEditor]=useState(0)
  const editorRef=useRef<ConfigEditorHandle>(null)
  // 比对弹窗右侧编辑后的防抖复核：改内容立即清掉旧 previewToken，复核请求回来前禁止确认发布。
  const recheckRef=useRef<{timer?:ReturnType<typeof setTimeout>;ticket?:RequestTicket}>({})
  const stopRecheck=()=>{const pending=recheckRef.current;if(pending.timer)clearTimeout(pending.timer);if(pending.ticket)requestScope.current.cancel(pending.ticket);recheckRef.current={}}
  const cancelRecheck=()=>{stopRecheck();setRechecking(false)}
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
  const closePreview=()=>{cancelRecheck();setPreview(undefined);setFocusEditor(value=>value+1)}
  const current=useRef({dirty:draftDirty,text,creating});current.current={dirty:draftDirty,text,creating}
  const scopeIdentity=JSON.stringify([connection.id,connection.generation,connection.live])
  const activeScope=useRef(scopeIdentity);activeScope.current=scopeIdentity
  const requestScope=useRef(createRequestScope(scopeIdentity))
  const isCurrent=(ticket:Parameters<typeof requestScope.current.isCurrent>[0])=>activeScope.current===scopeIdentity&&requestScope.current.isCurrent(ticket)
  const {confirm,confirmation}=useWorkbenchConfirm()
  const confirmLeave=useCallback(()=>confirm({title:'放弃配置修改',body:'配置有未保存更改，确定离开？',confirmLabel:'放弃修改'}),[confirm])
  useNavigationGuard(JSON.stringify([connection.id,page.id]),draftDirty,confirmLeave,connection.id)
  useEffect(()=>{onDirty(dirty)},[dirty,onDirty])
  useEffect(()=>()=>{stopRecheck()},[])
  const load=async (discard = false) => {
    cancelRecheck()
    const ticket=requestScope.current.latest('config');setBusy(true);setError('')
    try {const value=await api(bridge,connection,'nacos-config',page,ticket.signal);if (!isCurrent(ticket)) return
      const configType=resolveNacosConfigType(value.type,page.dataId)
      // 只读视图换的是远端快照；本地草稿只在没有改动（或明确丢弃）时同步，避免刷新把编辑中的草稿冲掉。
      if (readOnly) {setBaseline({...value,type:configType});setType(configType);setUnknown(false);setDeleted(false);if(!current.current.dirty||discard)setText(value.content)}
      else if (current.current.dirty && !discard) {setError('当前有未保存更改，已保留草稿。请通过差异核对远端版本。');setPreview({before:value.content,after:current.current.text,conflict:true})}
      else {setBaseline({...value,type:configType});setText(value.content);setType(configType);setUnknown(false);setDeleted(false);setCreating(false)}
    } catch(e) {if(isCurrent(ticket)) setError((e as Error).message)} finally {if(isCurrent(ticket))setBusy(false);requestScope.current.finish(ticket)}
  }
  useEffect(()=>{requestScope.current.invalidate(scopeIdentity);cancelRecheck();setPreview(undefined);setBusy(false);if(connection.live&&!current.current.creating)void load();return()=>requestScope.current.invalidate('closed')},[connection.id,connection.generation,connection.live])
  const prepare=async(kind:string)=>{
    cancelRecheck()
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
  // 比对弹窗右侧直接编辑：同步草稿，先本地校验格式；格式通过后防抖重新向服务端申请预览令牌。
  const onPreviewEdit=(next:string)=>{
    if(!preview||preview.conflict||preview.kind==='delete'||readOnly)return
    const previewType=preview.type||type
    const nextChange={...preview.change,content:next,type:previewType}
    const issues=diagnoseNacosConfigFormat(next,previewType)
    setError('')
    setText(next)
    setPreview((current:any)=>current&&!current.conflict&&current.kind!=='delete'?{...current,after:next,type:previewType,issues,change:nextChange,previewToken:undefined}:current)
    stopRecheck()
    if(issues.length){setRechecking(false);return}
    const ticket=requestScope.current.latest('change')
    setRechecking(true)
    const timer=setTimeout(()=>{
      recheckRef.current.timer=undefined
      api(bridge,connection,'nacos-preview',nextChange,ticket.signal).then((value:any)=>{
        if(recheckRef.current.ticket!==ticket)return
        recheckRef.current={}
        if(!isCurrent(ticket)){setRechecking(false);return}
        requestScope.current.finish(ticket)
        setPreview((current:any)=>current&&!current.conflict&&current.kind!=='delete'?{...value,type:previewType,issues,change:nextChange,scopeIdentity:current.scopeIdentity}:current)
        setRechecking(false)
      }).catch((e:any)=>{
        if(recheckRef.current.ticket!==ticket)return
        recheckRef.current={}
        requestScope.current.finish(ticket)
        setRechecking(false)
        setError(e instanceof Error?e.message:'核对远端版本失败。')
      })
    },300)
    recheckRef.current={timer,ticket}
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
  const configMeta=[{label:'Namespace',value:page.namespaceId || 'public'},{label:'Group',value:page.group},...(readOnly?[{label:'格式',value:type},{label:'MD5',value:baseline?.md5 || '—'}]:[])]
  const validationNote=!readOnly?nacosConfigValidationNote(type):''
  const editor=<ConfigEditor ref={editorRef} value={shown} type={type} onChange={value=>{if(!readOnly)setText(value)}} focusRequest={focusEditor} readOnly={readOnly||busy||unknown||deleted}/>
  return <section className="db-nacos-config">
    {confirmation}
    <ResourceHeading actionLabel="更多配置操作" title={page.dataId} summary={<><ResourceStatus tone={readOnly?'idle':unknown||dirty?'warn':'idle'}>{readOnly?'只读详情':deleted?'已删除':unknown?'待核对':dirty?'未保存':creating?'新草稿':'已同步'}</ResourceStatus><InlineMeta items={configMeta}/></>}
      actionItems={readOnly
        ? [{id:'search',label:'查找',icon:<Search size={14}/>,onClick:()=>editorRef.current?.openSearch()},
           {id:'refresh',label:'刷新',disabled:busy||!connection.live,onClick:()=>void load()}]
        : [{id:'publish',label:'预览发布',priority:'primary',busy,disabled:unknown||deleted||!connection.live||(!creating&&!baseline),onClick:()=>void prepare(creating?'create':'update')},
           {id:'refresh',label:'刷新核对',disabled:busy||!connection.live,onClick:()=>void load()},
           {id:'delete',label:'预览删除',danger:true,visible:!!baseline,disabled:busy||unknown||deleted||!connection.live,onClick:()=>void prepare('delete')}]}/>
    {error&&<ResourceError message={error}/>} {!readOnly&&unknown&&<p className="db-warning-note">结果需核对，已禁止重新提交。确认远端内容后可丢弃草稿并重新读取。</p>}
    {!readOnly&&unknown&&<button className="db-text-button" onClick={()=>{void load(true)}}>丢弃草稿并读取</button>}
    {!readOnly
      ? <div className="db-nacos-editor-card">
        <ResourceFilters label="配置格式与详情"><label className="db-resource-inline-field" onClick={event=>{if(event.target===formatSelect.current)return;event.preventDefault();formatSelect.current?.showPicker?.()}}>格式<select ref={formatSelect} aria-label="配置格式" style={{width:160,flex:'0 0 160px'}} value={type} disabled={busy} onChange={e=>{setType(e.target.value);setFormatNotice(null)}}>{!isSupportedNacosConfigType(type)&&<option value={type}>{type}（未校验）</option>}{NACOS_CONFIG_TYPES.map(item=><option key={item.type} value={item.type}>{item.label}</option>)}</select></label>
          <button type="button" className="db-text-button" aria-expanded={showDetails} onClick={()=>setShowDetails(value=>!value)}>详情</button>
          <IconButton label="查找替换" disabled={busy||deleted||!connection.live} onClick={()=>editorRef.current?.openSearch(true)}><Search size={15}/></IconButton>
          <IconButton label="格式化全文" disabled={busy||unknown||deleted||!connection.live} onClick={format}><WandSparkles size={15}/></IconButton>
        </ResourceFilters>
        {(showDetails||formatNotice||validationNote)&&<div className="db-nacos-editor-notes">
          {showDetails&&<p className="db-info-note db-mono">MD5：{baseline?.md5 || '尚未发布'}</p>}
          {formatNotice&&<p className={formatNotice.ok?'db-info-note':'db-warning-note'} role={formatNotice.ok?undefined:'alert'}>{formatNotice.text}</p>}
          {validationNote&&<p className="db-info-note">{validationNote}</p>}
        </div>}
        {editor}
      </div>
      : editor}
    {!readOnly&&preview&&<DialogFrame title={preview.conflict?'远端与草稿差异':'确认配置变更'} busy={busy} size="wide" close={closePreview} footer={<><button className="db-text-button" disabled={busy} onClick={closePreview}>{preview.issues?.length?'返回修改':'取消'}</button>{preview.conflict&&<button className="db-text-button" disabled={busy} onClick={()=>{closePreview();void load(true)}}>丢弃草稿并读取</button>}{!preview.conflict&&<button className="db-primary" disabled={busy||rechecking||unknown||!connection.live||preview.scopeIdentity!==scopeIdentity||!!preview.issues?.length||!preview.previewToken} onClick={()=>void submit()}>确认{preview.kind==='delete'?'删除':'发布'}</button>}</>}><p className="db-config-preview-target">{page.namespaceId || 'public'} / {page.group} / {page.dataId}</p>{error&&<ResourceError message={error}/>}{!!preview.issues?.length&&<p className="db-info-note">草稿格式检查；尚未核对远端版本。</p>}{preview.concurrencyProtection === 'cas' ? <p className="db-info-note">更新使用 CAS 核对审批版本。</p> : preview.concurrencyProtection === 'best-effort' && preview.warning ? <p className="db-warning-note">{preview.warning}</p> : null}{rechecking&&<p className="db-info-note">正在核对修改后的内容…</p>}<ConfigDiff before={preview.before} after={preview.after} type={preview.kind==='delete'?'text':preview.type||type} issues={preview.issues} autoFocus editable={!preview.conflict&&preview.kind!=='delete'} onChange={onPreviewEdit}/></DialogFrame>}
  </section>
}
// 历史列表接口不返回 md5（实测 Nacos 2.5.1 列表为 null，只有版本详情带 md5），
// 因此对当前页缺 md5 的行逐条补取详情。
// 上限取 16：面板表格可视高度约 450px、行高 28–32px，一屏约 14 行，16 条足够填满首屏；
// 整页 50 行时最多只发 16 个详情请求（并发 4），超出的行保留 “—”，不会随页大小线性放大。
const HISTORY_MD5_LIMIT = 16
function useHistoryMd5(bridge:ConnectionWorkspaceBridge,connection:Connection,page:Page,rows:any[]){
  const visible=useTabVisible()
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
// Nacos 实例上下线：写接口立即回执，但 catalog 实例列表要过几百毫秒才翻转（实测约 0.6s）。
// 写成功后先本地生效，再静默轮询对账，避免用户以为没生效而重复点击、也避免列表清空导致跳动。
const INSTANCE_RECONCILE_ATTEMPTS = 10
const INSTANCE_RECONCILE_INTERVAL_MS = 300
const INSTANCE_RECONCILE_NOTE = '服务端实例列表尚未反映本次变更，请稍后刷新核对。'
function wait(ms:number, signal:AbortSignal) {
  return new Promise<void>((resolve,reject)=>{
    if(signal.aborted){reject(new DOMException('Aborted','AbortError'));return}
    let timer: ReturnType<typeof setTimeout>
    const onAbort=()=>{clearTimeout(timer);reject(new DOMException('Aborted','AbortError'))}
    signal.addEventListener('abort',onAbort,{once:true})
    timer=setTimeout(()=>{signal.removeEventListener('abort',onAbort);resolve()},ms)
  })
}
function DetailPage({bridge,connection,page,showBack=false}: {bridge:ConnectionWorkspaceBridge;connection:Connection;page:Page;showBack?:boolean}) {
  const [pageNo,setPage]=useState(1),[historyId,setHistory]=useState(''),[cluster,setCluster]=useState('DEFAULT'),[showDiff,setDiff]=useState(false)
  useTabBackLocation('nacos-history:row', page.kind === 'history' ? {
    key: JSON.stringify([historyId, showDiff]),
    data: { historyId, diff: showDiff },
    label: historyId ? (showDiff ? `版本 ${historyId} · 比对` : `版本 ${historyId}`) : '历史列表',
  } : undefined, data => {
    if (page.kind !== 'history') return false
    const next = data as { historyId?: unknown; diff?: unknown } | undefined
    if (typeof next?.historyId !== 'string' || typeof next.diff !== 'boolean') return false
    setHistory(next.historyId)
    setDiff(next.diff)
    return true
  })
  const operation=page.kind==='history'?'nacos-history':page.kind==='listeners'?'nacos-listeners':'nacos-service'
  const read=useRead(bridge,connection,operation,{...page,pageNo,pageSize:50,...(historyId?{historyId}:{})})
  useEffect(()=>{if(page.kind==='service'&&read.value?.clusters?.length&&!read.value.clusters.some((c:any)=>c.name===cluster)){setCluster(read.value.clusters[0].name);setPage(1)}},[read.value,cluster,page.kind])
  const instances=useRead(bridge,connection,page.kind==='service'?'nacos-instances':'nacos-config',{...page,clusterName:cluster,pageNo,pageSize:50},(page.kind==='service'&&!!read.value&&(read.value.clusters?.length ? read.value.clusters.some((c:any)=>c.name===cluster) : true))||(page.kind==='history'&&showDiff))
  const value=read.value
  const {confirm,confirmation}=useWorkbenchConfirm()
  const [instanceError,setInstanceError]=useState(''),[toggling,setToggling]=useState('')
  const [overrides,setOverrides]=useState<Record<string,boolean>>({}),[pendingKey,setPendingKey]=useState(''),[reconcileNote,setReconcileNote]=useState('')
  const busyRef=useRef(false)
  const pendingRef=useRef('')
  const reconcileRef=useRef<{controller:AbortController}|null>(null)
  const instanceKey=(i:any)=>`${i.ip}:${i.port}:${i.clusterName||'DEFAULT'}`
  const markPending=(key:string)=>{pendingRef.current=key;setPendingKey(key)}
  // 切集群/切服务/卸载时中止对账并清空本地覆盖，旧服务状态不会串到新列表。
  useEffect(()=>()=>{
    busyRef.current=false
    reconcileRef.current?.controller.abort();reconcileRef.current=null
  },[cluster,page.id,page.kind,connection.id,connection.generation])
  useEffect(()=>{
    setOverrides({});markPending('');setReconcileNote('');setInstanceError('');setToggling('')
  },[cluster,page.id,page.kind])
  // 服务端列表已与本地覆盖一致、或对账已结束后的下一次读取，都以服务端数据为准。
  useEffect(()=>{
    const list=instances.value?.list
    if(!Array.isArray(list)||!Object.keys(overrides).length)return
    setOverrides(prev=>{
      let changed=false;const next={...prev}
      for(const item of list){const key=instanceKey(item);if(!(key in next))continue;if(!!item.enabled===next[key]||pendingRef.current!==key){delete next[key];changed=true}}
      return changed?next:prev
    })
  },[instances.value])
  // 上下线只切 enabled、不删实例；临时实例由心跳维护，确认框里把这条限制说清楚。
  const toggleInstance=async (instance:any)=>{
    if(busyRef.current)return
    const key=instanceKey(instance)
    const enabled=!instance.enabled
    const clusterName=instance.clusterName||'DEFAULT'
    const ok=await confirm({
      title:enabled?'上线实例':'下线实例',
      body:<>{instance.ip}:{instance.port}（{clusterName}）{enabled?'恢复接收流量':'停止接收流量'}。{instance.ephemeral?'临时实例由客户端心跳维护，客户端继续注册时状态可能被覆盖。':'持久实例状态写入注册中心，刷新后可核对。'}</>,
      confirmLabel:enabled?'上线':'下线',danger:!enabled,
    })
    if(!ok||busyRef.current)return
    busyRef.current=true
    reconcileRef.current?.controller.abort();reconcileRef.current=null
    setToggling(key);setInstanceError('');setReconcileNote('');markPending('')
    try{
      const result=await api(bridge,connection,'nacos-instance-write',{
        namespaceId:page.namespaceId||'',group:page.group,serviceName:page.serviceName,
        ip:instance.ip,port:instance.port,clusterName,
        ...(typeof instance.ephemeral==='boolean'?{ephemeral:instance.ephemeral}:{}),
        ...(instance.weight!==undefined?{weight:instance.weight}:{}),
        ...(instance.metadata!==undefined?{metadata:instance.metadata}:{}),enabled,
      })
      if(result?.executionStatus&&result.executionStatus!=='succeeded')throw new Error('实例状态变更结果未知，请刷新核对，勿重试。')
      const expected=typeof result?.enabled==='boolean'?result.enabled:enabled
      // 回执成功立即改这一行；随后静默对账直到服务端列表与期望一致。
      setOverrides(prev=>({...prev,[key]:expected}))
      setToggling('');markPending(key);busyRef.current=false
      const controller=new AbortController()
      reconcileRef.current={controller}
      void (async()=>{
        let confirmed=false
        try{
          for(let attempt=0;attempt<INSTANCE_RECONCILE_ATTEMPTS;attempt++){
            await wait(INSTANCE_RECONCILE_INTERVAL_MS,controller.signal)
            try{
              const latest=await instances.poll(controller.signal)
              if(controller.signal.aborted)return
              const row=(latest?.list||[]).find((item:any)=>instanceKey(item)===key)
              if(row&&!!row.enabled===expected){confirmed=true;break}
            }catch{if(controller.signal.aborted)return}
          }
        }catch{return}
        if(controller.signal.aborted)return
        if(reconcileRef.current?.controller===controller)reconcileRef.current=null
        // 超时后保留本地状态：pendingRef 继续指向本次实例（只收掉按钮的 pending 文案），
        // 否则最后一次轮询的 setValue 会与这里的状态更新合批，同步副作用误以为对账已结束而清掉覆盖值。
        if(confirmed){markPending('');setOverrides(prev=>{if(!(key in prev))return prev;const next={...prev};delete next[key];return next})}
        else{pendingRef.current=key;setPendingKey('');setReconcileNote(INSTANCE_RECONCILE_NOTE)}
      })()
    }catch(e){setInstanceError(e instanceof Error?e.message:'实例状态变更失败');setToggling('');busyRef.current=false}
  }
  const historyRows=page.kind==='history'&&!historyId&&Array.isArray(value?.items)?value.items:[]
  const historyMd5=useHistoryMd5(bridge,connection,page,historyRows)
  const listenerEntries=Object.entries(value?.listeners?.lisentersGroupkeyStatus || {}).slice(0,200).map(([client,status])=>({client,md5:typeof status==='string'?status:JSON.stringify(status)}))
  // Nacos 的 collectStatus 是采集结果码（成功为 200），不是可直接展示的文案；
  // 读取完成前也不再用 “未知” 占位，避免把加载中间态当成真实状态留在页面上。
  const collectStatus=value?.listeners?.collectStatus
  const collectText=collectStatus==null?'—':String(collectStatus)==='200'?'正常':`异常（${collectStatus}）`
  const refresh=()=>{
    if(page.kind==='service'){
      // 手动刷新以服务端为准：中止进行中的对账并清掉本地覆盖和超时提示。
      reconcileRef.current?.controller.abort();reconcileRef.current=null
      busyRef.current=false;pendingRef.current='';setPendingKey('');setToggling('');setOverrides({});setReconcileNote('');setInstanceError('')
    }
    read.reload()
    if(page.kind==='service'||(page.kind==='history'&&showDiff))instances.reloadSilent()
  }
  const serverInstances=Array.isArray(instances.value?.list)?instances.value.list:[]
  const instanceRows=serverInstances.map((item:any)=>{
    const key=instanceKey(item)
    return key in overrides?{...item,enabled:overrides[key]}:item
  })
  const openHistory=(id:any)=>{setHistory(String(id));setDiff(false)}
  const compareHistory=(id:any)=>{setHistory(String(id));setDiff(true)}
  // 列表壳的加载文案会挤占表头之上的空间（切换时表体下移约 40px）。这里只用 aria-busy 告知读屏，
  // 表头始终保留、行区加载期间为空，DOM 里不再出现可见的 “正在加载” 文案与 spinner。
  return <ResourceList title={`${page.group}/${page.dataId||page.serviceName} · ${pageLabels[page.kind]}`} bodyClassName="db-resource-body" header={<><ResourceHeading title={page.dataId||page.serviceName} leading={showBack?<TabBackButton/>:undefined} summary={<InlineMeta items={[{label:'Namespace',value:page.namespaceId || 'public'},{label:'Group',value:page.group}]}/>} actionItems={[{id:'refresh',label:'刷新',onClick:refresh}]}/></>} loading={read.busy} loadingContent={null} error={read.error || (page.kind==='service'?instances.error:'')} paging={page.kind==='history'&&!historyId?<Pagination pageSize={50} page={pageNo} total={value?.total} onPage={setPage}/>:undefined}>
    {page.kind==='history'&&<>
      {!!historyId&&<div className="db-resource-actions"><button type="button" className="db-text-button" onClick={()=>{setHistory('');setDiff(false)}}>返回历史列表</button><button type="button" className="db-text-button" aria-pressed={showDiff} onClick={()=>setDiff(v=>!v)}>{showDiff?'查看内容':'与当前配置比对'}</button></div>}
      {historyId
        ? (showDiff
          ? (!value ? null : <>
              {instances.error
                ? <><p className={/不存在/.test(instances.error)?'db-info-note':'db-warning-note'} role={/不存在/.test(instances.error)?'status':'alert'}>{/不存在/.test(instances.error)?'当前配置不存在或缺少完整版本信息，无法与当前比对。历史版本内容仍可查看。':`读取当前配置失败：${instances.error}`}</p><ConfigEditor key={`history-${historyId}`} value={value.content||''} type={value.type||'text'} readOnly onChange={()=>{}}/></>
                : !instances.value ? <p className="db-info-note" role="status">正在读取当前配置…</p>
                : <ConfigDiff before={value.content||''} after={instances.value.content||''} type={value.type||instances.value.type||'text'}/>}
            </>)
          : <ConfigEditor key={historyId} value={value?.content||''} type={value?.type||'text'} readOnly onChange={()=>{}}/>)
        : <DbTable rows={historyRows} rowKey={(row:any)=>String(row.id)} columns={[{key:'id',title:'版本',width:80,render:(row:any)=><button type="button" className="db-text-button" onClick={()=>openHistory(row.id)}>{row.id}</button>},{key:'lastModifiedTime',title:'修改时间',width:190,render:(row:any)=><span title={row.lastModifiedTime}>{shortHistoryTime(row.lastModifiedTime)}</span>},{key:'srcUser',title:'操作者',width:110,render:(row:any)=>row.srcUser||row.lastModifiedUser||'—'},{key:'md5',title:'MD5',render:(row:any)=>row.md5||historyMd5[String(row.id)]||'—'},{key:'actions',title:'操作',render:(row:any)=><button type="button" className="db-text-button" onClick={()=>compareHistory(row.id)}>与当前比对</button>}]}/>}
    </>}
    {page.kind==='listeners'&&<><div className="db-resource-actions"><span className="db-resource-summary" title={collectStatus==null?undefined:`collectStatus=${collectStatus}`}>采样状态：{collectText}</span><ResourceHelp label="监听采样说明">监听状态是采样结果；空列表不代表配置未生效。</ResourceHelp></div><DbTable rows={listenerEntries} rowKey={row=>row.client} columns={[{key:'client',title:'客户端'},{key:'md5',title:'报告 MD5 / 状态'}]}/>{Object.keys(value?.listeners?.lisentersGroupkeyStatus || {}).length>200&&<p>仅展示前 200 个监听者；接口没有远端分页。</p>}</>}
    {page.kind==='service'&&<>{confirmation}<div className="db-resource-actions"><ResourceHelp label="健康状态说明">健康状态由注册中心报告，不等同于业务实际可用性。</ResourceHelp><label className="db-resource-inline-field">集群<select aria-label="集群" value={cluster} onChange={e=>{setCluster(e.target.value);setPage(1)}}>{(value?.clusters?.map((c:any)=>c.name)||['DEFAULT']).map((name:string)=><option key={name}>{name}</option>)}</select></label></div>{instanceError&&<p role="alert" className="db-warning-note">{instanceError}</p>}{reconcileNote&&<p className="db-info-note" role="status">{reconcileNote}</p>}<DbTable rows={instanceRows} rowKey={instanceKey} loading={instances.busy} columns={[{key:'ip',title:'IP'},{key:'port',title:'端口'},{key:'clusterName',title:'集群'},{key:'healthy',title:'健康',render:(i:any)=><span className={`db-resource-badge ${i.healthy?'is-ok':'is-warn'}`}>{i.healthy?'健康':'异常'}</span>},{key:'enabled',title:'启用',render:(i:any)=><span className="db-resource-badge">{i.enabled?'已启用':'已停用'}</span>},{key:'weight',title:'权重'},{key:'metadata',title:'Metadata',render:(i:any)=><pre>{JSON.stringify(i.metadata)}</pre>},{key:'actions',title:'操作',render:(i:any)=>{const key=instanceKey(i);const pending=toggling===key||pendingKey===key;return <button type="button" className="db-text-button" disabled={!!toggling||!!pendingKey||!connection.live} onClick={()=>void toggleInstance(i)}>{pending?'处理中…':i.enabled?'下线':'上线'}</button>}}]}/><footer className="db-resource-pagination"><Pagination pageSize={50} page={pageNo} total={instances.value?.count} onPage={setPage}/></footer></>}
  </ResourceList>
}
function ConfigResourcePage({bridge,connection,page,onDirty,onDeleted,onKind}: {bridge:ConnectionWorkspaceBridge;connection:Connection;page:Page;onDirty(dirty:boolean):void;onDeleted():void;onKind(kind:ConfigView):void}) {
  const [editorMounted,setEditorMounted]=useState(false)
  useTabBackLocation('nacos-config:view', {
    key: page.kind,
    data: { kind: page.kind },
    label: page.kind === 'config' ? '编辑' : page.kind === 'history' ? '历史' : page.kind === 'listeners' ? '监听者' : '详情',
  }, data => {
    const next = (data as { kind?: unknown } | undefined)?.kind
    if (next !== 'detail' && next !== 'config' && next !== 'history' && next !== 'listeners') return false
    onKind(next)
    return true
  })
  // 详情与编辑共用同一个 ConfigPage 实例，只切换 readOnly；切走不卸载，草稿和已读内容都保留。
  const configView=page.kind==='config'||page.kind==='detail'
  const showEditor=editorMounted || configView
  if (showEditor && !editorMounted) setEditorMounted(true)
  const view=(kind:ConfigView,label:string)=><button type="button" className={page.kind===kind?'is-active':''} aria-pressed={page.kind===kind} onClick={()=>onKind(kind)}>{label}</button>
  return <div className="db-nacos-config-resource">
    <div className="db-nacos-config-head">
      <TabBackButton />
      <div className="db-result-tabs" aria-label="配置视图">{view('detail','详情')}{view('config','编辑')}{view('history','历史')}{view('listeners','监听者')}</div>
    </div>
    {showEditor && <div hidden={!configView}><ConfigPage bridge={bridge} connection={connection} page={page} readOnly={page.kind==='detail'} onDirty={onDirty} onDeleted={onDeleted}/></div>}
    {page.kind==='history' && <DetailPage bridge={bridge} connection={connection} page={{...page,kind:'history'}}/>}
    {page.kind==='listeners' && <DetailPage bridge={bridge} connection={connection} page={{...page,kind:'listeners'}}/>}
  </div>
}
export function NacosObjectListTab({connection,host,root,navigation}:{connection:Connection;host:ConnectionWorkspaceBridge;root:string;active:boolean;navigation:WorkspaceNavigation}){
  const openConfig=(page:Page)=>{
    const fromTabId=navigation.currentActive()
    const id=configTabId(connection.id,page.namespaceId,page.group,page.dataId)
    navigation.setTabs(previous=>previous.some(tab=>tab.id===id)
      ? previous.map(tab=>tab.id===id?{...tab,...page,id,ownerConnectionId:connection.id}:tab)
      : [...previous,{...page,id,ownerConnectionId:connection.id}])
    navigation.activateFromPage(id,fromTabId)
  }
  const open=(page:Page)=>{
    const fromTabId=navigation.currentActive()
    const existing=navigation.currentTabs().some(tab=>tab.id===page.id)
    if(existing){navigation.setTabs(previous=>previous.map(tab=>tab.id===page.id?{...tab,...page,ownerConnectionId:connection.id}:tab));navigation.activateFromPage(page.id,fromTabId);return}
    navigation.open({...page,ownerConnectionId:connection.id},{fromTabId})
  }
  return <Overview bridge={host} connection={connection} root={root} open={open} openConfig={openConfig}/>
}

export function NacosPageTab({tab,connection,host,navigation}:{tab:NavigationItem;connection:Connection;host:ConnectionWorkspaceBridge;navigation:WorkspaceNavigation}){
  const page:Page={
    id:tab.id,
    kind:(tab.kind||'detail') as Page['kind'],
    namespaceId:tab.namespaceId||'',
    group:tab.group||'',
    dataId:tab.dataId,
    serviceName:tab.serviceName,
    create:tab.create,
    dirty:tab.dirty,
  }
  if(page.kind==='service')return <DetailPage bridge={host} connection={connection} page={page} showBack/>
  return <ConfigResourcePage bridge={host} connection={connection} page={page}
    onDirty={value=>navigation.patchTab(tab.id,tab=>!!tab.dirty===value?tab:{...tab,dirty:value} as NavigationItem)}
    onDeleted={()=>{navigation.patchTab(tab.id,{dirty:false});navigation.close(tab.id)}}
    onKind={kind=>navigation.patchTab(tab.id,{kind})}/>
}

const MemoOverview = memo(OverviewContents, sameDisplayProps)
function Overview(props: Parameters<typeof OverviewContents>[0]) {
  return <MemoOverview {...useLiveCallbacks(props)} />
}