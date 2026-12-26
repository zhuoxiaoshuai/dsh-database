import {currentSourceContext} from '../../source-runtime.mjs'
import { JdbcBridge, jdbcBindings } from './bridge.mjs'
import { config } from './connection.mjs'
import { sql } from './sql.mjs'
export { sql }
import { initialize, step } from './session.mjs'
import { formatByteValue } from '../../cell-value.mjs'
import { DRIVER_TIMEOUTS } from '../../request-timeouts.mjs'
import { appendManualRow, MANUAL_TRUNCATED_MESSAGE } from '../result-budget.mjs'

/** 单次切换；ORA-01435 用返回错误表示“这个名字不是有效用户”，其它错误照旧抛出。 */
async function switchSchema(db, name) {
  try {
    await db.execute('ALTER SESSION SET CURRENT_SCHEMA = ' + sql.quote(name))
    return true
  } catch (error) {
    if (error?.vendorCode !== 1435 && !/ORA-01435/.test(String(error?.message || ''))) throw error
    return error
  }
}

/** 与 Oracle 一致：未引号标识符按大写存储，第一次失败后按大写再试一次；两次都失败
 *  必须中止，避免业务 SQL 静默执行在登录默认 Schema；错误正文保持数据库原文。 */
async function applyCurrentSchema(db, schema) {
  const name = typeof schema === 'string' ? schema.trim() : ''
  if (!name) return
  const first = await switchSchema(db, name)
  if (first === true) return
  const upper = name.toUpperCase()
  const last = upper !== name ? await switchSchema(db, upper) : first
  if (last === true) return
  const failure = last instanceof Error ? last : new Error('ORA-01435')
  if (!failure.message) failure.message = 'ORA-01435'
  throw Object.assign(failure, { code: failure.code || 'ORA-01435', ...(failure.vendorCode === undefined ? { vendorCode: 1435 } : {}) })
}

let bridge
async function getBridge() {
  if (!bridge || bridge.closed) bridge = new JdbcBridge()
  await bridge.ready()
  return bridge
}
export async function shutdownBridge() { const b=bridge; bridge=undefined; await b?.close() }

export class JdbcSession {
  constructor(client, session, version) { this.client=client; this.session=session; this.version=version; this.callTimeout=DRIVER_TIMEOUTS.query; this.closed=false }
  request(op, data = {}, timeout = this.callTimeout === 0 ? Infinity : this.callTimeout + 1500) {
    if (this.closed && op !== 'close') return Promise.reject(new Error('JDBC session closed'))
    return this.client.request(op,{ ...data, session:this.session },timeout)
  }
  async execute(text, params = [], options = {}) {
    const context=currentSourceContext()
    options={signal:context?.signal,...options}
    const deadline=Math.min(options.deadline ?? Infinity,context?.deadline ?? Infinity,this.callTimeout ? Date.now()+this.callTimeout : Infinity)
    const call=(op,data={})=>{
      if(options.signal?.aborted)return Promise.reject(Object.assign(new Error('读取已取消。'),{cancelled:true}))
      const remaining=deadline-Date.now()
      if(remaining<=0)return Promise.reject(Object.assign(new Error('JDBC 操作超时'),{code:'ETIMEDOUT',category:'network'}))
      return this.request(op,data,remaining)
    }
    const bound=jdbcBindings(text,params)
    const result=await call('execute',{ ...bound, manual: !!this.manual, timeout:Number.isFinite(deadline)?Math.max(1,Math.ceil((deadline-Date.now())/1000)):0 })
    if (!result.columns) return { rowsAffected:result.affectedRows, rows:[] }
    let finished=false
    const binary=result.binaryColumns || []
    const close=async()=>{if(!finished){finished=true;await this.request('finish')}}
    const getRows=async count=>{
      if(finished)return []
      const page=await call('fetch',{count})
      const rows=page.rows.map(row=>row.map((v,i)=>v==null?null:binary.includes(i)?formatByteValue(Buffer.from(v,'base64')):v))
      if(page.done) await close()
      return rows
    }
    const metaData=result.columns.map((name,i)=>({name,...result.columnMeta?.[i],binary:binary.includes(i)}))
    if(options.resultSet) return {metaData,resultSet:{getRows,close}}
    const rows=[]; let bytes=0
    try {
      while(!finished) {
        const page=await getRows(50)
        bytes+=Buffer.byteLength(JSON.stringify(page))
        if(rows.length+page.length>501 || bytes>1024*1024-16384) throw new Error('元数据或结果超过显示上限，请缩小范围。')
        rows.push(...page)
      }
      return {rows,metaData,binaryColumns:binary}
    } finally {await close()}
  }
  commit(){return this.request('commit')}
  rollback(){return this.request('rollback')}
  autoCommit(value){return this.request('autoCommit',{value})}
  close() {
    if(this.closing)return this.closing
    this.closed=true
    this.closing=(async()=>{
      try {if(!this.client.closed)await this.request('close',{},2000)}
      catch(error) {if(!(error?.code==='OB_JDBC' && error.sqlState==='08003'))await this.client.close()}
      finally {if(this.client.closed)await this.client.waitClosed()}
    })()
    return this.closing
  }
}
async function open(credentials,timeout,manual = false) {
  const client=await step('java-start','BRIDGE_READY',()=>getBridge())
  const context=currentSourceContext()
  const r=await step('jdbc-login','OPEN',()=>client.request('open',{...config(credentials),manual},Math.min(DRIVER_TIMEOUTS.connect,context?.remaining?.() ?? Infinity),{signal:context?.signal}))
  const db=new JdbcSession(client,r.session,r.serverVersion); db.callTimeout=timeout
  try { await initialize(db,credentials); return db } catch(e){await db.close().catch(()=>{});throw e}
}
export function writeError(error) {
  const sqlState = String(error?.sqlState || '')
  const vendorCode = Number(error?.vendorCode || 0)
  const definitive = error?.code === 'OB_JDBC' && (/^(?:22|23|42)/.test(sqlState) || vendorCode > 0 && ![1013, 3113, 3114, 3135].includes(vendorCode))
  return Object.assign(error, { category: definitive ? 'database-rejection' : error.category || 'transport-or-interruption', effect: definitive ? 'none' : 'unknown', phase: 'execute', databaseCode: vendorCode ? String(vendorCode) : sqlState || error.code })
}
export const oceanbaseOracleDialect=Object.freeze({
  id:'oceanbase-oracle', sql, closeRuntime:shutdownBridge,
  isHealthy(db){return !db.closed && !db.retired},
  explainMessage:'OceanBase EXPLAIN · 未发送 AI',
  openCatalog:c=>open(c,DRIVER_TIMEOUTS.connectProbe),
  openMaintenance:c=>open(c,DRIVER_TIMEOUTS.maintenanceCall),
  async openQuery(c, options = {}) {
    const db=await open(c,DRIVER_TIMEOUTS.query,options.manual === true)
    try { if(c.identity && (await this.probe(db,c)).identity!==c.identity)throw new Error('数据库实例或账号身份发生变化，请重新连接。');if(options.manual){db.callTimeout=0;db.manual=true}return db }
    catch(e){await db.close().catch(()=>{});throw e}
  },
  async probe(db,c) {
    return {version:String(db.version).slice(0,120),database:db.effectiveSchema,identity:JSON.stringify([c.tenant,c.cluster||'',db.sessionUser,db.effectiveSchema])}
  },
  async ping(db) {
    await db.execute('SELECT 1 FROM DUAL')
  },
  async prepareReadonly(db,schema) {
    await applyCurrentSchema(db,schema)
    await db.autoCommit(false)
    await db.execute('SET TRANSACTION READ ONLY')
  },
  async prepareManual(db,schema){await applyCurrentSchema(db,schema);await db.autoCommit(false)},
  async executeManual(db,text,params,context = {}) {
    try {
      const result=await db.execute(text,params,{resultSet:true})
      if(!result.resultSet)return {columns:[],binaryColumns:[],rows:[],truncated:false,...(result.rowsAffected===undefined?{}:{affectedRows:result.rowsAffected})}
      let rows=[]
      let bytes=0,truncated=false
      try {while(true){const page=await result.resultSet.getRows(50);if(!page.length)break;for(const row of page){const next=appendManualRow(rows,bytes,Infinity,row);rows=next.rows;bytes=next.bytes;if(next.truncated){truncated=true;break}}if(truncated)break}}finally{await result.resultSet.close()}
      return {columns:result.metaData.map(meta=>meta.name),binaryColumns:result.metaData.flatMap((meta,index)=>meta.binary?[index]:[]),rows,truncated,...(truncated?{warning:MANUAL_TRUNCATED_MESSAGE}:{})}
    }catch(error){throw writeError(error)}
  },
  async reset(db){await db.rollback();await db.autoCommit(true)},
  async prepareWrite(db,schema){await applyCurrentSchema(db,schema);await db.autoCommit(true)},
  async runSelect(db,text,params,limit,appendRow) {
    const r=await db.execute(text,params,{resultSet:true}); let rows=[],bytes=0,truncated=false
    try {
      while(true){const page=await r.resultSet.getRows(Math.min(limit+1,50));if(!page.length)break
        for(const row of page){const next=appendRow(rows,bytes,limit,row);rows=next.rows;bytes=next.bytes;if(next.truncated){truncated=true;break}}
        if(truncated)break
      }
      return {columns:r.metaData.map(m=>m.name),binaryColumns:r.metaData.flatMap((m,i)=>m.binary?[i]:[]),rows,truncated}
    }finally{await r.resultSet.close()}
  },
  async executeExplain(db,text){const r=await db.execute(text);return {columns:r.metaData.map(m=>m.name),rows:r.rows,binaryColumns:r.binaryColumns}},
  async executeShow(db,text){const r=await db.execute(text);return {columns:r.metaData.map(m=>m.name),rows:r.rows,binaryColumns:r.binaryColumns}},
  async verifyWritableTargets(db,targets,assertTargets){return assertTargets('oceanbase-oracle',targets,async(text,params)=>(await db.execute(text,params)).rows)},
  async executeWrite(db,text){
    try {
      const result=await db.execute(text)
      const affected=result.rowsAffected
      // ALTER SESSION / CALL 维护语句可能没有更新计数或返回结果集，驱动正常返回即视为已执行。
      if(/^\s*(?:ALTER\s+SESSION|CALL)\b/i.test(text))return Number.isSafeInteger(affected)&&affected>=0?affected:0
      if(!Number.isSafeInteger(affected) || affected<0)throw new Error('写入缺少可靠的影响行数回执，请核验数据库。')
      return affected
    }catch(e){throw writeError(e)}
  },
  cancel(db){if(db && !db.closed)return db.request('cancel',{},1500).finally(()=>db.close())},
  async destroy(db){await db?.close()},
  watchConnection(db,listener){const lost=()=>listener();db.client.on('lost',lost);if(db.client.closed)queueMicrotask(lost);return()=>db.client.off('lost',lost)},
})
