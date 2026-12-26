import {EventEmitter} from 'node:events'
import {parentPort} from 'node:worker_threads'
export class JdbcBridge extends EventEmitter{
  closed=false;next=0;sessions=new Map()
  async ready(){}
  async request(op,input={}){
    if(op==='open'){const session=String(++this.next);parentPort.postMessage({fixtureEvent:{kind:'open',driver:'jdbc'}});this.sessions.set(session,{});return {session,serverVersion:'4-fixture'}}
    const state=this.sessions.get(input.session)
    if(op==='execute'){state.sql=input.sql;parentPort.postMessage({fixtureEvent:{kind:'sql',driver:'jdbc',sql:input.sql}});return {columns:['VALUE'],binaryColumns:[]}}
    if(op==='fetch')return {rows:[[state.sql?.startsWith('SELECT * FROM')?'9007199254740993':state.sql?.startsWith('SHOW VARIABLES')?'ORACLE':state.sql?.includes("'CURRENT_SCHEMA'")?'APP':'READER']],done:true}
    if(op==='close')this.sessions.delete(input.session)
    return {ok:true}
  }
  async close(){this.closed=true;this.sessions.clear()}
  async waitClosed(){}
}
export const jdbcBindings=(sql,params=[])=>({sql,params})
