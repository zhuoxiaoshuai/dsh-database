import { randomUUID, createHash } from 'node:crypto'
import { mkdtemp, open, rm, stat } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeOracleScalar, oracleObjectParts, digestOracleObject, readOracleTextChunk } from './values.mjs'
import { oracleType } from '../../../shared/oracle-types.mjs'

export const ORACLE_VALUE_LIMITS = Object.freeze({preview:4096,chunk:256*1024,file:256*1024*1024,uploads:1024*1024*1024,groups:2,idle:300000})
export class OracleValueResources {
  #groups = new Map(); #handles = new Map(); #uploads = new Map(); #root; #rootPromise; #reserved = 0
  constructor(limits = {}) {this.limits={...ORACLE_VALUE_LIMITS,...limits}}
  start() {if(this.timer)return;this.timer=setInterval(()=>void this.sweep(),this.limits.sweepMs || 10000);this.timer.unref()}
  group(connectionId) {return {id:randomUUID(),connectionId,handles:new Set(),touched:Date.now(),lease:undefined,tail:Promise.resolve()}}
  hasGroup(group) {return group.handles.size > 0}
  async encode(value,meta,group,signal) {
    if(signal?.aborted) throw new Error('读取已取消。')
    if(value==null) return {value:null}
    if((typeof value==='string'||value instanceof Uint8Array) && (typeof value==='string'?Buffer.byteLength(value):value.byteLength)>this.limits.preview) {
      const data=typeof value==='string'?value:Buffer.from(value)
      return this.encode({length:data.length,getData:async(offset,count)=>data.slice(offset-1,offset-1+count),close:async()=>{}},meta,group,signal)
    }
    if(typeof value.getData !== 'function' && typeof value.getRows !== 'function') {
      if(value && typeof value==='object' && !(value instanceof Uint8Array) && oracleType(meta).kind==='object') {
        const nested=[]
        const visit=async(item,path,depth)=>{
          if(depth>12)throw new Error('对象嵌套超过 12 层。')
          if(item==null||typeof item!=='object')return typeof item==='number'||typeof item==='bigint'?String(item):item
          if(item instanceof Uint8Array)return {$bytes:Buffer.from(item).toString('hex')}
          if(item instanceof Date){nested.push({path,status:'unavailable',reason:'对象时间属性需要显式 SQL 投影以保留数据库精度。'});return {$unavailable:'时间属性需要显式投影'}}
          if(typeof item.getData==='function'){
            const type=item.type?.columnTypeName||'CLOB', encoded=await this.encode(item,{type,keepLocator:true},group,signal)
            nested.push({path,...encoded.state});return {$lob:encoded.value}
          }
          if(item.isCollection&&typeof item.getKeys==='function')return {$type:item.fqn,$collection:await Promise.all(item.getKeys().map(async index=>({index,value:await visit(item.getElement(index),path+'['+index+']',depth+1)})))}
          if(Array.isArray(item))return Promise.all(item.map((entry,index)=>visit(entry,path+'['+index+']',depth+1)))
          const keys=Object.keys(item.attributes||item)
          const entries=[];for(const key of keys)entries.push([key,await visit(item[key],path+'.'+key,depth+1)])
          return Object.fromEntries(entries)
        }
        const encoded=JSON.stringify(await visit(value,'$',0))
        let ref
        if(nested.length&&group.connectionId&&(this.#groups.has(group.id)||this.#groups.size<this.limits.groups)){
          ref=randomUUID();this.#groups.set(group.id,group);group.handles.add(ref);this.#handles.set(ref,{value,meta,group,kind:'object'})
        }
        return {value:encoded,...(nested.length?{state:{status:nested.some(item=>item.status==='unavailable')?'unavailable':nested.some(item=>item.status!=='complete')?'partial':'complete',kind:'object',nested,...(ref?{ref,group:group.id}:{}),reason:'包含独立的大字段或需显式投影的属性。'}}:{})}
      }
      return {value:encodeOracleScalar(value,meta)}
    }
    if(typeof value.getRows === 'function') {
      try {
        const rows=await value.getRows(21), columns=(value.metaData||[]).map(m=>m.name)
        const result={columns,rows:rows.slice(0,20).map(row=>row.map((v,i)=>encodeOracleScalar(v,value.metaData[i]))),truncated:rows.length>20}
        return {value:JSON.stringify(result),state:{status:result.truncated?'truncated':'complete',kind:'cursor'}}
      } finally {await value.close()}
    }
    if(meta.type==='BFILE') {
      const reference=value.getDirFileName(),preview=JSON.stringify(reference),length=Number(value.length)
      const state={status:'partial',kind:'BFILE',length,unit:'bytes',encoding:'hex',external:true,reference}
      if(!group.connectionId||!this.#groups.has(group.id)&&this.#groups.size>=this.limits.groups){await value.close().catch(()=>{});return {value:preview,state:{...state,status:'unavailable',reason:'BFILE 内容读取未保留，目录引用仍可查看。'}}}
      const id=randomUUID();this.#groups.set(group.id,group);group.handles.add(id);this.#handles.set(id,{value,meta,group,binary:true,length})
      return {value:preview,state:{...state,ref:id,group:group.id}}
    }
    const binary=oracleType(meta).binary, length=Number(value.length), amount=binary?Math.max(1,Math.floor((this.limits.preview-2)/2)):Math.floor(this.limits.preview/4)
    const count = Math.max(1, Math.min(length || amount, amount))
    const part = length === 0 ? (binary ? Buffer.alloc(0) : '') : binary ? await value.getData(1, count) : await readOracleTextChunk(value, 1, count)
    const preview=binary?'0x'+Buffer.from(part||[]).toString('hex'):String(part??'')
    const complete=Number.isFinite(length)&&length<=amount
    const state={status:complete?'complete':'partial',kind:meta.type,length,unit:binary?'bytes':'characters',encoding:binary?'hex':'utf8',...(meta.type==='BFILE'?{external:true,...value.getDirFileName?.()}: {})}
    if(complete&&!meta.keepLocator) {await value.close().catch(()=>{});return {value:preview,state}}
    if(!group.connectionId || !this.#groups.has(group.id)&&this.#groups.size>=this.limits.groups) {
      await value.close().catch(()=>{});return {value:preview,state:{...state,status:'unavailable',reason:'大字段会话已达上限或不属于当前连接；仅保留预览。'}}
    }
    const id=randomUUID();this.#groups.set(group.id,group);group.handles.add(id);this.#handles.set(id,{value,meta,group,binary,length})
    return {value:preview,state:{...state,ref:id,group:group.id}}
  }
  retain(group,lease) {group.lease=lease}
  #handle(id,connectionId) {
    const item=this.#handles.get(id)
    if(!item || item.group.connectionId!==connectionId || Date.now()-item.group.touched>this.limits.idle) throw new Error('大字段引用已过期或不属于当前连接，请重新查询。')
    item.group.touched=Date.now();return item
  }
  async read(id,connectionId,offset=0,signal) {
    const item=this.#handle(id,connectionId)
    if(!Number.isSafeInteger(offset)||offset<0) throw new Error('分块偏移无效。')
    const run=async()=>{
      if(signal?.aborted) throw new Error('读取已取消。')
      if(item.kind==='object'){
        if(offset===0)item.stream={iterator:oracleObjectParts(item.value),pending:'',done:false,offset:0}
        const stream=item.stream
        if(!stream||offset!==stream.offset)throw new Error('对象分块偏移已失效，请从头读取。')
        const count=Math.floor(this.limits.chunk/4)
        while(stream.pending.length<count&&!stream.done){const part=await stream.iterator.next();stream.done=part.done;if(!part.done)stream.pending+=part.value}
        let take=Math.min(count,stream.pending.length)
        if(take<stream.pending.length&&/[\uD800-\uDBFF]/.test(stream.pending[take-1]))take--
        const data=stream.pending.slice(0,take);stream.pending=stream.pending.slice(take);stream.offset+=data.length
        return {data,encoding:'utf8',next:stream.offset,done:stream.done&&!stream.pending,unit:'characters'}
      }
      // CLOB offsets are Oracle characters; wire chunks stay below 256 KiB including UTF-8/Base64.
      const count=Math.max(1,item.binary?Math.floor(this.limits.chunk*3/4):Math.floor(this.limits.chunk/4))
      const value=offset>=item.length?(item.binary?Buffer.alloc(0):''):item.binary?await item.value.getData(offset+1,Math.min(count,item.length-offset)):await readOracleTextChunk(item.value,offset+1,count)
      if (!value.length && offset < item.length) throw new Error('大字段读取未完成。')
      const next=offset+value.length
      return {data:item.binary?Buffer.from(value).toString('base64'):value,encoding:item.binary?'base64':'utf8',next,done:next>=item.length,length:item.length,unit:item.binary?'bytes':'characters'}
    }
    const task=item.group.tail.then(run,run);item.group.tail=task.then(()=>{},()=>{});return task
  }
  async digest(id,connectionId,signal) {
    const item=this.#handle(id,connectionId)
    if(item.kind==='object')return this.withObject(id,connectionId,value=>digestOracleObject(value,signal,this.limits.file))
    const hash=createHash('sha256');let offset=0,bytes=0
    while(true) {const part=await this.read(id,connectionId,offset,signal);const data=Buffer.from(part.data,part.encoding==='base64'?'base64':'utf8');bytes+=data.length;if(bytes>this.limits.file)throw new Error('大字段超过单文件上限。');hash.update(data);offset=part.next;if(part.done)break}
    return {sha256:hash.digest('hex'),bytes}
  }
  async withObject(id,connectionId,work){const item=this.#handle(id,connectionId);if(item.kind!=='object')throw new Error('引用不是对象原值。');const task=item.group.tail.then(()=>work(item.value));item.group.tail=task.then(()=>{},()=>{});return task}
  async releaseGroup(group) {
    if(typeof group==='string') group=this.#groups.get(group)
    if(!group)return
    this.#groups.delete(group.id)
    await group.tail
    for(const id of group.handles) {const item=this.#handles.get(id);this.#handles.delete(id);if(typeof item?.value.close==='function')await item.value.close().catch(()=>{})}
    group.handles.clear();await group.lease?.discard()
  }
  async release(id,connectionId) {const item=this.#handle(id,connectionId);await this.releaseGroup(item.group);return {released:true}}
  async beginUpload(connectionId,size) {
    if(!connectionId||!Number.isSafeInteger(size)||size<0||size>this.limits.file||this.#reserved+size>this.limits.uploads)throw new Error('上传文件或暂存总量超过上限。')
    this.#reserved+=size
    try {
      this.#root ||= await (this.#rootPromise ||= mkdtemp(join(tmpdir(),'dsh-oracle-')))
      const id=randomUUID(),path=join(this.#root,id),file=await open(path,'wx',0o600)
      this.#uploads.set(id,{id,path,file,connectionId,size,received:0,hash:createHash('sha256'),touched:Date.now(),busy:false})
      return {id,chunkBytes:Math.floor(this.limits.chunk*3/4),storageRoot:this.#root}
    } catch(error){this.#reserved-=size;throw error}
  }
  #upload(id,connectionId) {const item=this.#uploads.get(id);if(!item||item.connectionId!==connectionId||Date.now()-item.touched>this.limits.idle)throw new Error('上传已过期或不属于当前连接。');item.touched=Date.now();return item}
  async appendUpload(id,connectionId,offset,data) {
    const item=this.#upload(id,connectionId)
    if(item.busy||item.sha256||offset!==item.received||typeof data!=='string'||data.length>this.limits.chunk||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data))throw new Error('上传分块顺序或编码无效。')
    const bytes=Buffer.from(data,'base64');if(item.received+bytes.length>item.size)throw new Error('上传内容超过声明大小。')
    item.busy=true
    try {let done=0;while(done<bytes.length){const result=await item.file.write(bytes,done,bytes.length-done,item.received+done);if(!result.bytesWritten)throw new Error('文件写入未完成。');done+=result.bytesWritten}item.hash.update(bytes);item.received+=bytes.length;return {received:item.received}}finally{item.busy=false}
  }
  async finishUpload(id,connectionId) {
    const item=this.#upload(id,connectionId);if(item.busy||item.received!==item.size)throw new Error('上传内容尚未完成。')
    if(!item.sha256){await item.file.sync();await item.file.close();item.sha256=item.hash.digest('hex')}
    return {kind:'upload',id,sha256:item.sha256,bytes:item.size}
  }
  async uploadFile(id,sha256,connectionId) {
    const item=this.#upload(id,connectionId);if(!item.sha256||item.sha256!==sha256||(await stat(item.path)).size!==item.size)throw new Error('上传摘要已变化，请重新上传和审批。')
    const hash=createHash('sha256');for await(const bytes of createReadStream(item.path))hash.update(bytes)
    if(hash.digest('hex')!==sha256)throw new Error('上传文件完整性校验失败。')
    return item
  }
  async removeUpload(id,connectionId) {const item=this.#upload(id,connectionId);if(item.busy)throw new Error('上传分块正在写入。');this.#uploads.delete(id);this.#reserved-=item.size;await item.file.close().catch(()=>{});await rm(item.path,{force:true});return {removed:true}}
  async request(input,signal) {
    if(signal?.aborted)throw new Error('操作已取消。')
    const connectionId=input.connectionId
    switch(input.operation){
      case 'read':return this.read(input.ref,connectionId,input.offset,signal)
      case 'digest':return this.digest(input.ref,connectionId,signal)
      case 'release':return this.release(input.ref,connectionId)
      case 'upload-begin':return this.beginUpload(connectionId,input.size)
      case 'upload-chunk':return this.appendUpload(input.id,connectionId,input.offset,input.data)
      case 'upload-finish':return this.finishUpload(input.id,connectionId)
      case 'upload-remove':return this.removeUpload(input.id,connectionId)
      default:throw new Error('大字段操作无效。')
    }
  }
  async sweep() {for(const group of this.#groups.values())if(Date.now()-group.touched>this.limits.idle)await this.releaseGroup(group);for(const item of this.#uploads.values())if(!item.busy&&Date.now()-item.touched>this.limits.idle)await this.removeUpload(item.id,item.connectionId).catch(()=>{})}
  async close() {clearInterval(this.timer);this.timer=undefined;await this.reset()}
  async reset() {for(const group of [...this.#groups.values()])await this.releaseGroup(group);for(const item of [...this.#uploads.values()])await this.removeUpload(item.id,item.connectionId).catch(()=>{});if(this.#root)await rm(this.#root,{recursive:true,force:true});this.#root=undefined;this.#rootPromise=undefined}
}
export const oracleValues = new OracleValueResources()
