import {useEffect,useRef,useState} from 'react'
import type {CellState,ColumnValueMeta,Connection,Result,WorkspaceBridge} from '../shared/workbench.ts'
import type { DmlPreviewReceipt, MaintenanceRequest } from '../shared/maintenance-contract.ts'
import type {MaintenanceCapability} from '../shared/maintenance-capability.ts'
import {downloadBlob} from './workspace/parts/feedback/download.ts'
import { base64FromBytes, bytesFromBase64 } from '../shared/base64-bytes.ts'
import { sha256Hex } from '../shared/sha256.ts'
import { assistNativeInputKeyDown } from './workspace/parts/controls/native-input-assist.ts'

export type OracleValueContext={bridge:WorkspaceBridge;connection:Connection;schema?:string;table?:string;capability?:MaintenanceCapability;onApplied?():void}
const hexBytes=(text:string)=>Uint8Array.from((text.replace(/^0x/,'').match(/../g)||[]).map(v=>parseInt(v,16)))
/**
 * 滚动预览硬上限：200 万字符约等于一个长篇文档，超过后继续渲染只会拖慢界面；
 * 到达上限即停，底部提示改用「下载完整值」拿全量。
 */
export const ORACLE_PREVIEW_LIMIT=2_000_000
const STATUS_TEXT:Record<string,string>={complete:'完整值',partial:'仅预览',truncated:'已截断',unavailable:'读取受限'}
const unitText=(unit?:string)=>unit==='characters'?'字符':unit==='bytes'?'字节':unit||''

export function oracleResultRefs(results: readonly Result[]): Set<string> {
  const refs = new Set<string>()
  for (const result of results) for (const parent of result.cellStates || []) {
    for (const state of [parent, ...(parent.nested || [])]) if (state.ref) refs.add(state.ref)
  }
  return refs
}

/** The workspace owns Oracle refs for as long as any current or archived result retains them. */
export function useOracleResultRefs(context: OracleValueContext | undefined, results: readonly Result[]): void {
  const owned = useRef<{ key: string; refs: Set<string>; context?: OracleValueContext }>({ key: '', refs: new Set() })
  const key = context ? `${context.connection.id}\0${context.connection.generation || ''}` : ''
  useEffect(() => {
    const previous = owned.current
    const next = oracleResultRefs(results)
    if (previous.key === key) {
      for (const ref of previous.refs) if (!next.has(ref)) void context?.bridge.sourceRequest?.(context.connection, 'oracle-value', { operation: 'release', ref }).catch(() => {})
    } else {
      for (const ref of previous.refs) void previous.context?.bridge.sourceRequest?.(previous.context.connection, 'oracle-value', { operation: 'release', ref }).catch(() => {})
    }
    owned.current = { key, refs: next, context }
  }, [context?.connection.id, context?.connection.generation, results])
  useEffect(() => () => {
    const previous = owned.current
    owned.current = { key: '', refs: new Set() }
    for (const ref of previous.refs) void previous.context?.bridge.sourceRequest?.(previous.context.connection, 'oracle-value', { operation: 'release', ref }).catch(() => {})
  }, [])
}

export type OracleValueActions={
  /** 是否展示预览区状态行：LOB/XML/对象列或存在单元格读取状态。 */
  visible:boolean
  /** 正文当前应显示的文本：续读进度超过首批后再整体替换，避免开头跳动。 */
  text?:string
  /** 正文末尾那一行轻量状态：加载中 / 已全部加载 / 已到预览上限。 */
  status:string
  loading:boolean
  /** 是否正在下载完整值：与加载状态分开，避免两个入口互相禁用。 */
  downloading:boolean
  /** 是否正在执行「到底部」的连续加载：按钮据此显示进度态。 */
  loadingAll:boolean
  done:boolean
  canLoad:boolean
  canDownload:boolean
  /** 滚到底或键盘翻页到底时调用；无更多内容时为空操作。 */
  loadMore():void
  /** 「到底部」：连续读取到全部内容或预览上限，读完由调用方滚到正文末尾。 */
  loadAll():void
  download():void
}

/**
 * 长文本滚动预览：首屏用查询返回的首批内容，滚到底自动续读下一批。
 * 界面上没有任何「下一块 / 展开全部」入口，分块与上限都在内部处理。
 */
export function useOracleValue(input:{context?:OracleValueContext;result:Result;row:number;column:number;value:string|null|undefined;meta?:ColumnValueMeta;state?:CellState}):OracleValueActions {
  const {context,result,row,column,value,meta,state}=input
  const [loaded,setLoaded]=useState('')
  const [done,setDone]=useState(false)
  const [loading,setLoading]=useState(false)
  const [downloading,setDownloading]=useState(false)
  const [loadingAll,setLoadingAll]=useState(false)
  const [notice,setNotice]=useState('')
  const controller=useRef<AbortController>(new AbortController())
  const epoch=useRef(0)
  const offset=useRef(0)
  const loadedRef=useRef('')
  const busyRef=useRef(false)
  const doneRef=useRef(false)
  // 「到底部」把 allRef 打开：同一条读取循环会一直读到结束或预览上限。
  const allRef=useRef(false)
  useEffect(()=>{
    epoch.current++;controller.current.abort();controller.current=new AbortController()
    offset.current=0;loadedRef.current='';busyRef.current=false;doneRef.current=false;allRef.current=false
    setLoaded('');setDone(false);setLoading(false);setDownloading(false);setLoadingAll(false);setNotice('')
    return()=>{epoch.current++;controller.current.abort()}
  },[result,row,column,context?.connection.id,context?.connection.generation])
  const bridgeReady=!!context?.bridge.sourceRequest
  const request=async(input:object)=>{const token=epoch.current,signal=controller.current.signal;const reply=await context!.bridge.sourceRequest!(context!.connection,'oracle-value',input,signal) as any;if(token!==epoch.current||signal.aborted)throw new Error('字段或连接已变化，已丢弃迟到结果。');return reply}
  const status=state?.status||'complete'
  const length=state?.length
  const unit=unitText(state?.unit)
  const reason=state?.reason||meta?.reason
  const canLoad=bridgeReady&&!!state?.ref&&!done&&loaded.length<ORACLE_PREVIEW_LIMIT
  const canDownload=bridgeReady&&value!==null&&status!=='unavailable'&&!(status==='partial'&&!state?.ref)
  // 单批读取：滚到底调用一次；「到底部」把 allRef 打开后，同一条循环会一直读到结束。
  const pull=():void=>{
    // 用 ref 守卫：滚动事件可能在同一帧内连发，避免重复请求同一批。
    if(!bridgeReady||!state?.ref||busyRef.current||doneRef.current)return
    busyRef.current=true
    const token=epoch.current
    setLoading(true)
    void (async()=>{
      try{
        do{
          const part=await request({operation:'read',ref:state.ref,offset:offset.current})
          if(token!==epoch.current)return
          const chunk=part.encoding==='base64'?'0x'+Array.from(bytesFromBase64(part.data),byte=>byte.toString(16).padStart(2,'0')).join(''):String(part.data??'')
          const next=loadedRef.current+chunk
          // 上限保护：到达 200 万字符立即停，不会无限循环。
          if(next.length>=ORACLE_PREVIEW_LIMIT){loadedRef.current=next.slice(0,ORACLE_PREVIEW_LIMIT);setLoaded(loadedRef.current);doneRef.current=true;setDone(true);setNotice('已到预览上限，可下载完整值');return}
          loadedRef.current=next
          setLoaded(next)
          if(part.done){doneRef.current=true;setDone(true);return}
          if(typeof part.next!=='number'||part.next<=offset.current){doneRef.current=true;setDone(true);setNotice('读取偏移未推进，已停止续读');return}
          offset.current=part.next
        }while(allRef.current&&!doneRef.current)
      }catch(error){if(token===epoch.current){setNotice(error instanceof Error?error.message:'续读失败，可下载完整值。');doneRef.current=true;setDone(true)}}
      finally{if(token===epoch.current){busyRef.current=false;allRef.current=false;setLoading(false);setLoadingAll(false)}}
    })()
  }
  const loadAll=():void=>{
    // canLoad 同时覆盖了无引用、已读完、到达上限三种情况；重复点击在 allRef 上被幂等吸收。
    if(!canLoad||doneRef.current||allRef.current)return
    allRef.current=true
    setLoadingAll(true)
    pull()
  }
  const download=():void=>{
    if(!meta||downloading)return
    const token=epoch.current
    setDownloading(true);setNotice('')
    void (async()=>{
      try{
        const chunks:BlobPart[]=[];let total=0
        if(state?.ref){let at=0;while(true){const part=await request({operation:'read',ref:state.ref,offset:at});if(token!==epoch.current)return;const bytes=part.encoding==='base64'?bytesFromBase64(part.data):new TextEncoder().encode(part.data);total+=bytes.length;if(total>256*1024*1024)throw new Error('下载超过 256 MiB 上限。');chunks.push(bytes as Uint8Array<ArrayBuffer>);at=part.next;if(part.done)break}}
        else {if(state&&state.status!=='complete')throw new Error('预览不完整，请重新查询后下载。');chunks.push(meta.binary?hexBytes(value||''):value||'')}
        downloadBlob(new Blob(chunks),`${meta.name}.${meta.binary?'bin':meta.kind==='xml'?'xml':'txt'}`,meta.binary?'application/octet-stream':'text/plain;charset=utf-8',1000)
      }catch(error){if(token===epoch.current)setNotice(error instanceof Error?error.message:'下载失败。')}
      finally{if(token===epoch.current)setDownloading(false)}
    })()
  }
  const metaText=meta?`${meta.type} · ${STATUS_TEXT[status]||status}${length!==undefined?` · ${length}${unit?` ${unit}`:''}`:''}${reason?` · ${reason}`:''}${meta.type.includes('LOCAL TIME ZONE')?' · 会话时区 UTC':''}`:''
  const visible=!!meta&&(!!state||['lob','xml','object'].includes(meta.kind))
  const total=length!==undefined?`${length}${unit?` ${unit}`:''}`:''
  // 自动续读与「到底部」共用同一条状态行，进行中给出已读/总量。
  const progress=length!==undefined?`${loaded.length}/${length}${unit?` ${unit}`:''}`:`${loaded.length}${unit?` ${unit}`:''}`
  const statusText=notice?`${metaText} · ${notice}`
    :loadingAll?`${metaText} · 加载中 ${progress}`
    :downloading?`${metaText} · 下载中…`
    :loading?`${metaText} · 加载中…`
    :done&&loaded?`${metaText} · 已全部加载 · ${total||progress}`
    :canLoad?`${metaText} · 继续滚动加载${total?` · ${total}`:''}`
    :metaText
  // 续读内容未追平首批预览时继续显示查询返回的预览，避免正文开头变短。
  const text=loaded&&loaded.length>=(value?.length??0)?loaded:undefined
  return {visible,text,status:statusText,loading,downloading,loadingAll,done,canLoad,canDownload,loadMore:pull,loadAll,download}
}

/** Oracle 类型写入面板：只保留维护能力，预览与下载入口统一在字段详情里。 */
export function OracleValuePanel({context,result,row,column,value,meta,state,writable}:{context:OracleValueContext;result:Result;row:number;column:number;value:string|null|undefined;meta:ColumnValueMeta;state?:CellState;writable:boolean}) {
  const [text,setText]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[review,setReview]=useState<DmlPreviewReceipt>(),[draft,setDraft]=useState(''),[writeBlocked,setWriteBlocked]=useState(false)
  const controller=useRef<AbortController>(new AbortController()),upload=useRef<string>(),epoch=useRef(0)
  const request=async(input:object)=>{const token=epoch.current,signal=controller.current.signal;const reply=await context.bridge.sourceRequest!(context.connection,'oracle-value',input,signal) as any;if(token!==epoch.current||signal.aborted)throw new Error('字段或连接已变化，已丢弃迟到结果。');return reply}
  const maintenance=async<R extends MaintenanceRequest,>(input:R)=>{const token=epoch.current;const reply=await context.bridge.maintenance!(context.connection,input);if(token!==epoch.current)throw new Error('字段或连接已变化，请核验维护回执。');return reply}
  useEffect(()=>{
    epoch.current++;controller.current.abort();controller.current=new AbortController();setText('');setMessage('');setReview(undefined);setDraft(value||'');setWriteBlocked(false)
    return()=>{epoch.current++;controller.current.abort()}
  },[result,row,column,context.connection.id,context.connection.generation])
  const task=async(work:()=>Promise<void>)=>{const token=epoch.current;setBusy(true);setMessage('');try{await work()}catch(error){if(token===epoch.current)setMessage(error instanceof Error?error.message:'操作未完成。')}finally{if(token===epoch.current)setBusy(false)}}
  const oldDigest=async()=>{
    if(value===null)return undefined
    if(meta.type==='BFILE'){const bytes=new TextEncoder().encode(value||'');return sha256Hex(bytes)}
    if(state?.ref)return (await request({operation:'digest',ref:state.ref})).sha256
    if(state&&state.status!=='complete')throw new Error('旧值不完整，不能覆盖。请重新查询。')
    const bytes=meta.binary?hexBytes(value||''):new TextEncoder().encode(value||'')
    return sha256Hex(bytes)
  }
  const prepare=async(tagged:Record<string,unknown>)=>{
    const cap=context.capability,source=cap?.columns.find(c=>c.resultColumn===meta.name)
    if(!writable||!source?.editable||!source.sourceColumn||!context.table||!context.schema)throw new Error('当前字段未获得维护能力。')
    const original:Record<string,string|null>={}
    for(const item of cap!.columns){const i=result.columns.indexOf(item.resultColumn);if(item.sourceColumn&&i>=0)original[item.sourceColumn]=result.rows[row][i]}
    const originalSha256=await oldDigest()
    const resultReview=await maintenance({kind:'preview',schema:context.schema,table:context.table,operation:{kind:'update',values:{[source.sourceColumn]:{...tagged,originalSha256,...(meta.kind==='object'&&state?.ref?{sourceRef:state.ref}:{})}},original}})
    if(!controller.current.signal.aborted)setReview(resultReview)
  }
  const uploadFile=(file:File)=>task(async()=>{
    if(file.size>256*1024*1024)throw new Error('上传超过 256 MiB 上限。')
    if(upload.current)await request({operation:'upload-remove',id:upload.current})
    const begun=await request({operation:'upload-begin',size:file.size});upload.current=begun.id
    for(let offset=0;offset<file.size;offset+=begun.chunkBytes){const bytes=new Uint8Array(await file.slice(offset,offset+begun.chunkBytes).arrayBuffer());await request({operation:'upload-chunk',id:begun.id,offset,data:base64FromBytes(bytes)})}
    const completed=await request({operation:'upload-finish',id:begun.id});await prepare(completed);setMessage(`${file.name} · ${file.size} bytes · SHA-256 ${completed.sha256}`)
  })
  const cancelReview=()=>task(async()=>{if(review?.id)await maintenance({kind:'reject',id:review.id});setReview(undefined);if(upload.current){await request({operation:'upload-remove',id:upload.current});upload.current=undefined}})
  const confirm=()=>task(async()=>{
    if(!writable)throw new Error('原结果已不可维护，请刷新后重新预览。')
    const id=review!.id;setReview(undefined);setWriteBlocked(true)
    const reply=await maintenance({kind:'execute',id,confirmed:true})
    setReview(undefined)
    if(reply.status!=='success'){setMessage(reply.message||'结果未知，请核验，勿重复提交。');return}
    setMessage('变更已提交，请刷新结果。');context.onApplied?.()
  })
  const canWrite=!writeBlocked&&writable&&!!context.table&&!!context.capability?.columns.find(c=>c.resultColumn===meta.name)?.editable
  const canUpload=canWrite&&['lob','xml'].includes(meta.kind)&&meta.type!=='BFILE'
  const canEditRaw=canWrite&&(['binary','object'].includes(meta.kind)||meta.type==='BFILE'||!!state?.ref&&['text','long'].includes(meta.kind))
  const canLoad=canWrite&&!!state?.ref&&['text','long','binary'].includes(meta.kind)
  const canEmpty=canWrite&&['CLOB','NCLOB','BLOB'].includes(meta.type)
  const nested=state?.nested||[]
  // 没有写入能力、没有属性明细也没有消息时整块不渲染，避免留下空白操作行。
  if(!canUpload&&!canEditRaw&&!canLoad&&!canEmpty&&!nested.length&&!message&&!review&&!busy&&!text)return null
  return <div className="db-oracle-value-panel" aria-label="Oracle 字段类型操作">
    {canUpload&&<label>上传替换<input type="file" disabled={busy||!!review} onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void uploadFile(file)}}/></label>}
    {canEditRaw&&<><textarea aria-label="Oracle 类型原值编辑" value={draft} onChange={event=>setDraft(event.target.value)} onKeyDown={event=>{assistNativeInputKeyDown(event,draft,setDraft)}} disabled={busy||!!review}/><button disabled={busy||!!review} onClick={()=>void task(()=>prepare(meta.kind==='binary'?{kind:'bytes',value:draft}:meta.type==='BFILE'?{kind:'bfile',directory:JSON.parse(draft).dirName,filename:JSON.parse(draft).fileName}:meta.kind==='object'?{kind:'object',value:JSON.parse(draft)}:{kind:'text',value:draft}))}>预览类型写入</button></>}
    {canLoad&&<button disabled={busy||!!review} onClick={()=>void task(async()=>{let offset=0,raw='';while(true){const part=await request({operation:'read',ref:state!.ref,offset});raw+=part.encoding==='base64'?Array.from(bytesFromBase64(part.data),byte=>byte.toString(16).padStart(2,'0')).join(''):part.data;if(raw.length>16384)throw new Error('文本编辑超过 16 KiB，请使用文件替换或显式 SQL。');offset=part.next;if(part.done)break}setDraft(meta.binary?'0x'+raw:raw)})}>载入编辑原值</button>}
    {canEmpty&&<button disabled={busy||!!review} onClick={()=>void task(()=>prepare({kind:'empty-lob'}))}>预览设置为空 LOB</button>}
    {nested.map(item=><div key={item.path}><span>{item.path} · {item.status} {item.reason}</span>{item.ref&&<button disabled={busy} onClick={()=>void task(async()=>{const part=await request({operation:'read',ref:item.ref,offset:0});setText(part.encoding==='base64'?'0x'+Array.from(bytesFromBase64(part.data),byte=>byte.toString(16).padStart(2,'0')).join(''):part.data);setMessage(part.done?'属性内容已完整读取':'当前为属性首块；完整下载需单独投影该属性。')})}>查看属性内容</button>}</div>)}
    {text&&<pre className="db-oracle-attr-text">{text}</pre>}
    {message&&<p role="status">{message}</p>}
    {busy&&<button onClick={()=>{controller.current.abort();controller.current=new AbortController();setMessage('操作已取消；已提交写入须核验回执。')}}>取消操作</button>}
    {review&&<div role="region" aria-label="Oracle 类型写入确认"><pre>{review.sql}</pre><pre>{JSON.stringify(review.params,null,2)}</pre><button disabled={busy} onClick={()=>void cancelReview()}>取消变更</button><button disabled={busy||!writable} onClick={()=>void confirm()}>确认并执行</button></div>}
  </div>
}
