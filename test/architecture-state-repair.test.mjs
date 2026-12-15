import test from 'node:test'
import assert from 'node:assert/strict'
import {emptyExecutionDocument,updateExecutionDocument,controlExecutionDocument,sanitizeExecutionDocument} from '../src/shared/execution-document.ts'
test('accepted long document survives control, sanitization and system context changes',()=>{const text='x'.repeat(70014);const a=updateExecutionDocument(emptyExecutionDocument('mysql'),text,'user',1);const b=controlExecutionDocument(a,'ai');assert.equal(sanitizeExecutionDocument(b,'mysql').text,text);assert.equal(updateExecutionDocument(a,text,'system',a.revision,{schema:'other'}).text,text)})
test('AI over-limit write rejects without changing accepted document',()=>{const a=emptyExecutionDocument('mysql');assert.throws(()=>updateExecutionDocument(a,'x'.repeat(65537),'ai',1),/上限/);assert.equal(a.revision,1);assert.equal(a.text,'')})
import { ExecutionStore } from '../src/host/execution-store.ts'
import { runOperation } from '../src/host/operation-runtime.ts'
import { executeKnowledgeRequest } from '../src/client/knowledge-sql-request.ts'
import { temporaryDirectory } from './helpers.mjs'
import { RESULT_PREVIEW_MAX_ROWS } from '../src/shared/limits.ts'

test('actual lifecycle keeps unknown pending until deferred worker receipt settles', async t => {
  const store=new ExecutionStore(temporaryDirectory(t,'state-lifecycle-'));t.after(()=>store.dispose())
  let release,start;const started=new Promise(r=>start=r), gate=new Promise(r=>release=r);let id,dispatches=0
  const run=runOperation(store,{owner:'owner',connectionId:'a',generation:'g1',sourceId:'mysql',connectionName:'fixture',environment:'sit'},
    {operation:'knowledge_sql_execute',initiator:'user',sql:'SELECT 1'},async(signal,dispatched)=>{dispatched();dispatches++;start();await gate;throw Object.assign(Error('late'),{effect:'unknown',phase:'receipt',steps:[{index:0,sql:'SELECT 1',status:'succeeded'},{index:1,sql:'SELECT 2',status:'unknown'}]})},()=> 'Done',undefined,undefined,{onCreated:value=>id=value})
  const settled=run.catch(error=>error);await started;store.cancel(id,true)
  assert.equal(store.get(id,true).receiptPending,true)
  release();await settled
  assert.equal(store.get(id,true).receiptPending,false)
  assert.equal(store.get(id,true).status,'unknown');assert.equal(dispatches,1)
  assert.equal(store.get(id,true).result.steps.length,2)
})
for(const preview of ['clipped','missing'])test(`successful response-loss recovery preserves success with ${preview} preview`,async t=>{
  const store=new ExecutionStore(temporaryDirectory(t,'state-recovery-'));t.after(()=>store.dispose());let record,dispatches=0
  const connection={id:'a',generation:'g1',database:'app',dialect:'mysql'}
  t.mock.method(globalThis,'fetch',async(endpoint,options)=>{const body=JSON.parse(options.body);dispatches++;
    record=store.create({conversationId:'owner',connectionId:'a',generation:'g1',schema:'app',dialect:'mysql',operation:'knowledge_sql_execute',callId:body.requestId})
    store.complete(record.executionId,'succeeded','Done',preview==='clipped'?{columns:['id'],rows:Array.from({length:RESULT_PREVIEW_MAX_ROWS * 2},(_,i)=>[String(i)]),truncated:false,elapsedMs:1}:undefined)
    return new Response(JSON.stringify({type:'accepted',executionId:record.executionId,requestId:body.requestId,connectionId:'a',generation:'g1',schema:'app'})+'\n',{headers:{'Content-Type':'application/x-ndjson'}})
  })
  const result=await executeKnowledgeRequest('fixture',async()=>store.get(record.executionId,true),connection,'SELECT 1',{signal:new AbortController().signal,stopSignal:new AbortController().signal})
  assert.equal(result.executionStatus,'succeeded');assert.equal(dispatches,1);assert.equal(result.truncated,true)
  if(preview==='missing'){assert.equal(result.resultMissing,true);assert.match(result.message,/预览已释放/)}else assert.equal(result.rows.length,RESULT_PREVIEW_MAX_ROWS)
})
