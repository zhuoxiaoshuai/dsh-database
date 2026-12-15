import type { Connection, Result } from '../shared/workbench.ts'
import type { ExecutionDocument } from '../shared/execution-document.ts'
import type { DocumentExecutionIdentity } from '../shared/execution.ts'
import type { PreparedTextOperation, StandardTextExecution, AuthorizedTextOperation } from './data-sources/module-types.ts'
import type { TextOperationPort, TextExecutionRequest } from './text-operation-runner.ts'
import { authorizeTextOperation } from './text-execution.ts'
import { runOperation } from './operation-runtime.ts'
import { sqlOperationBinding, sqlOperationMetadata, sqlCompletion, sqlModel, sqlFailureMessage } from './sql-operation.ts'

type Context = {port:TextOperationPort;request:TextExecutionRequest;connection:Connection;execution:StandardTextExecution;
  normalized:Record<string,string>;document?:ExecutionDocument;identity?:DocumentExecutionIdentity;validate():void}
type SqlPrepared=Extract<PreparedTextOperation,{sourceKind:'sql'}>
type CommandPrepared=Exclude<PreparedTextOperation,SqlPrepared>

/** 抛给调用方前用执行记录里的权威文案覆盖错误消息，避免两条路径各写一遍。 */
function adoptStoredMessage(port:TextOperationPort,error:unknown):void {
  if(error instanceof Error&&(error as {executionId?:string}).executionId){const message=port.executions?.get((error as Error&{executionId:string}).executionId)?.message;if(message)error.message=message}
}

/** SQL owns its metadata, lease, workbench projection and knowledge receipt. */
export async function runSqlTextOperation(c:Context,prepared:SqlPrepared):Promise<Record<string,unknown>> {
  const {port,request:r,connection,execution,normalized,document,identity,validate}=c
  const {owner,taskId,connectionId:id,generation,signal,options,callId,rootCallId,queryRevision,initiator='user'}=r
  const knowledge=options?.sql?.entry==='knowledge'
  if(knowledge&&!port.executions)throw new Error('执行回执服务不可用，未派发。')
  let authorized:AuthorizedTextOperation|undefined
  const authorize=async(workSignal?:AbortSignal)=>authorized=await authorizeTextOperation(execution,prepared,initiator,connection,options?.sql,workSignal)
  const send=(plan:AuthorizedTextOperation,workSignal?:AbortSignal,onDispatched?:()=>void)=>port.send(owner,id,generation,plan,workSignal,{beforeDispatch:validate,onDispatched})
  if(prepared.record==='none')return send(await authorize(signal),signal)
  let tables:string[]=[],kind:'query'|'write'|'explain'=options?.type==='explain'?'explain':'query'
  const show=options?.type!=='verify',lease=show?port.acquireRun(id):undefined
  const metadata=sqlOperationMetadata({schema:normalized.schema,sql:prepared.text,revision:queryRevision!,initiator,type:options?.type||'query',taskId,callId,rootCallId,documentText:r.draftSnapshot?.text ?? document?.text,explain:options?.type==='explain'})
  try {
    const response=await runOperation(port.executions,sqlOperationBinding(owner,connection),{...metadata,...(knowledge?{operation:'knowledge_sql_execute',historyVisible:false,reason:'用户在经验库执行当前 SQL。'}:{}),identity,context:normalized},async(workSignal,onDispatched,operation)=>{
      const plan=await authorize(workSignal)
      if(plan.sourceKind!=='sql')throw new Error('SQL 授权计划无效。')
      const analysis=plan.authorization
      if(analysis){tables=analysis.tables;kind=analysis.kind==='write'?'write':analysis.kind==='explain'?'explain':kind}
      if(identity)identity.executedSql=plan.text
      if(operation.executionId)port.executions?.annotate(operation.executionId,{identity,sql:plan.text,executedSql:plan.text,tables,type:kind==='query'?options?.type||'query':kind})
      operation.markChecked();validate()
      if(identity&&show)port.executions?.emitWorkbench(owner,{type:'EXECUTION_STARTED',...identity,identity,executionId:operation.executionId})
      const result=await send(plan,workSignal,onDispatched)
      if(initiator==='user'&&result.affectedRows!==undefined){kind='write';if(operation.executionId)port.executions?.annotate(operation.executionId,{type:'write'})}
      return result
    },prepared.summarize,signal,prepared.classifyResult,{
      onCreated:options?.onCreated,deferCheckPassed:true,
      classifyInterruption:(error,lifecycle)=>(authorized||prepared).classifyInterruption?.(error,lifecycle)??(lifecycle.dispatched?'unknown':lifecycle.aborted?'cancelled':'failed'),
      completedResultIsDefinitive:prepared.completedResultIsDefinitive,recoverPartialResult:prepared.recoverPartialResult,summarizeFailure:sqlFailureMessage,
      projectCompletion:result=>sqlCompletion(result as unknown as Result,kind,options?.type==='explain'),
      onFinished:(executionId,status,result,message)=>{
        if(!identity||!show||!executionId)return
        try{validate()}catch{return}
        const stored=port.executions?.get(executionId,true)
        port.executions?.emitWorkbench(owner,{type:status==='succeeded'?'EXECUTION_FINISHED':'EXECUTION_FAILED',...identity,identity,executionId,status,kind,message,
          result:status==='unknown'?(stored?.result||{columns:[],rows:[],elapsedMs:0,truncated:false,message}):(initiator==='user'?result:stored?.result||result) as Result})
      },
    })
    const {executionStatus:status,...result}=response
    const receipt=knowledge?port.executions?.get(result.executionId as string,true)?.result:result
    if(status==='unknown')throw Object.assign(new Error(port.executions?.get(result.executionId as string)?.message||'执行结果未知，请核验，勿重复提交。'),{effect:'unknown',phase:'receipt',executionId:result.executionId,executionStatus:status,steps:receipt?.steps,batch:receipt?.batch})
    return {...(identity||{}),...(identity?{identity}:{}),...(identity&&port.document(id).revision!==identity.queryRevision?{controlLost:true}:{}),tables,executionId:result.executionId,status,kind,sql:authorized?.text||prepared.text,result,model:sqlModel(result as unknown as Result,result.executionId as string,!!document&&port.document(id).revision!==document.revision)}
  }catch(error){
    if(error&&typeof error==='object')Object.assign(error,{...(identity||{}),...(identity?{identity}:{}),kind})
    adoptStoredMessage(port,error)
    throw error
  }finally{if(lease!==undefined)port.releaseRun(id,lease)}
}

/** Command adapters own their bounded live projection and partial receipts. */
export async function runCommandTextOperation(c:Context,prepared:CommandPrepared):Promise<Record<string,unknown>> {
  const {port,request:r,connection,execution,normalized,identity,validate}=c
  const {owner,taskId,connectionId:id,generation,signal,options,callId,rootCallId,queryRevision,initiator='user'}=r
  const project=(result:Record<string,unknown>)=>prepared.projectLiveResult?prepared.projectLiveResult(result):result
  try{
    const response=await runOperation(port.executions,sqlOperationBinding(owner,connection),{operation:prepared.operation,title:prepared.title,initiator,taskId,callId,queryRevision,rootCallId,type:options?.type,identity,context:normalized},async(workSignal,onDispatched,operation)=>{
      const plan=await authorizeTextOperation(execution,prepared,initiator,connection,options?.sql,workSignal)
      operation.markChecked();validate()
      if(identity)port.executions?.emitWorkbench(owner,{type:'EXECUTION_STARTED',...identity,identity,executionId:operation.executionId})
      return port.send(owner,id,generation,plan,workSignal,{beforeDispatch:validate,onDispatched})
    },prepared.summarize,signal,prepared.classifyResult,{
      onCreated:options?.onCreated,deferCheckPassed:true,classifyInterruption:prepared.classifyInterruption,completedResultIsDefinitive:prepared.completedResultIsDefinitive,recoverPartialResult:prepared.recoverPartialResult,
      summarizeFailure:(error,_state,status)=>status==='unknown'?(connection.dialect==='kafka'?'执行结果未知，请核对目标 Topic，勿重复提交。':'Redis 执行结果未知，请核验，勿重复提交。'):error instanceof Error?error.message:'执行失败。',
      projectCompletion:(result,status)=>({message:prepared.summarize(result),resultEnvelope:{sourceId:connection.dialect,kind:prepared.sourceKind,status,truncated:result.truncated===true,payload:project({...result,executionStatus:status})}}),
      onFinished:(executionId,status,result,message)=>{
        if(!identity||options?.type==='verify'||!executionId)return
        try{validate()}catch{return}
        port.executions?.emitWorkbench(owner,{type:'EXECUTION_FINISHED',...identity,identity,executionId,status,kind:'query',message,sourceResult:result?project({...result,executionStatus:status}):{kind:'error',message,executionStatus:status}})
      },
    })
    if(response.executionStatus==='unknown')throw Object.assign(new Error(port.executions?.get(response.executionId as string)?.message||'执行结果未知，请核验，勿重复提交。'),{effect:'unknown',phase:'receipt',executionId:response.executionId,executionStatus:'unknown',sourceResult:project(response)})
    const result=project(response)
    return {...result,...(identity?{...identity,identity,result}:{})}
  }catch(error){
    adoptStoredMessage(port,error)
    const partial=prepared.recoverPartialResult?.(error)
    if(error&&typeof error==='object')Object.assign(error,{...(identity||{}),...(identity?{identity}:{}),kind:'query',...(partial?{sourceResult:{...partial,executionStatus:(error as {executionStatus?:string}).executionStatus||'unknown'}}:{})})
    throw error
  }
}
