import {rm} from 'node:fs/promises'
import {resolve,dirname,basename} from 'node:path'
import {tmpdir} from 'node:os'
import type {Worker} from 'node:worker_threads'

/** Host-wide reservations include in-flight requests across all Oracle workers. */
export class OracleResourceBudget {
  private roots=new Map<Worker,string>()
  private groups=new Map<string,{worker:Worker;refs:Set<string>;time:number}>()
  private uploads=new Map<string,{worker:Worker;size:number;time:number}>()
  private pending=new Map<string,{worker:Worker;slots:number;bytes:number}>()
  begin(worker:Worker,requestId:string,action:string,input:Record<string,unknown>) {
    const now=Date.now()
    for(const [key,item] of this.groups)if(now-item.time>330000)this.groups.delete(key)
    for(const [key,item] of this.uploads)if(now-item.time>300000)this.uploads.delete(key)
    for(const item of this.groups.values())if(item.worker===worker&&item.refs.has(String(input.ref)))item.time=now
    const existing=this.uploads.get(String(input.id));if(existing?.worker===worker)existing.time=now
    const reading=['query','manual-query','browse'].includes(action)
    const used=this.groups.size+[...this.pending.values()].reduce((n,p)=>n+p.slots,0)
    const slots=reading&&used+2<=8?2:0
    let bytes=0
    if(action==='oracle-value'&&input.operation==='upload-begin') {
      if(!Number.isSafeInteger(input.size)||Number(input.size)<0||Number(input.size)>256*1024*1024)throw new Error('上传文件超过 256 MiB 上限。')
      bytes=Number(input.size)
      const usedBytes=[...this.uploads.values()].reduce((n,p)=>n+p.size,0)+[...this.pending.values()].reduce((n,p)=>n+p.bytes,0)
      if(usedBytes+bytes>1024*1024*1024)throw new Error('Host 上传暂存总量超过 1 GiB。')
    }
    this.pending.set(requestId,{worker,slots,bytes})
    return {retention:!reading||slots>0,
      finish:(result:Record<string,unknown>)=>{
        const sets=Array.isArray(result.batch)?result.batch:[result]
        for(const set of sets)for(const parent of Array.isArray(set.cellStates)?set.cellStates:[])for(const state of [parent,...(parent.nested || [])])if(state.group&&state.ref) {
          let group=this.groups.get(state.group)
          if(!group){group={worker,refs:new Set(),time:Date.now()};this.groups.set(state.group,group)}
          group.refs.add(state.ref)
        }
        if(action==='oracle-value'&&input.operation==='release')for(const [id,group]of this.groups)if(group.worker===worker&&group.refs.has(String(input.ref)))this.groups.delete(id)
        if(action==='oracle-value'&&input.operation==='upload-begin'&&typeof result.id==='string'){this.uploads.set(result.id,{worker,size:bytes,time:Date.now()});if(typeof result.storageRoot==='string'){const path=resolve(result.storageRoot);if(dirname(path)===resolve(tmpdir())&&/^dsh-oracle-[A-Za-z0-9]+$/.test(basename(path)))this.roots.set(worker,path)}delete result.storageRoot}
        if(action==='oracle-value'&&input.operation==='upload-remove')this.uploads.delete(String(input.id))
      },close:()=>{this.pending.delete(requestId)}}
  }
  drop(worker:Worker){const root=this.roots.get(worker);this.roots.delete(worker);if(root)void rm(root,{recursive:true,force:true}).catch(()=>{});for(const [id,item]of this.groups)if(item.worker===worker)this.groups.delete(id);for(const [id,item]of this.uploads)if(item.worker===worker)this.uploads.delete(id);for(const [id,item]of this.pending)if(item.worker===worker)this.pending.delete(id)}
}
