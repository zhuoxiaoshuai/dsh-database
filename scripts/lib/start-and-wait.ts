import type {WorkspaceBridge,SourceConnectionInput,Connection} from '../../src/shared/workbench.ts'
/** Fixture/internal helper: reconcile only the accepted operation, never replay it. */
export async function startAndWait(bridge:WorkspaceBridge,input:SourceConnectionInput,id?:string):Promise<Connection> {
 if(!bridge.startConnection || !bridge.listWorkspace)throw new Error('连接服务不可用。')
 const started=await bridge.startConnection(input,crypto.randomUUID(),id)
 for(let i=0;i<600;i++){
  const row=(await bridge.listWorkspace()).connections.find(row=>row.id===started.connectionId && row.lifecycle?.operationId===started.operationId)
  if(row?.live && row.lifecycle?.status==='succeeded')return row
  if(row && ['failed','cancelled'].includes(row.lifecycle?.status || ''))throw new Error(row.lifecycle?.message || '连接失败。')
  await new Promise(done=>setTimeout(done,50))
 }
 throw new Error('等待连接结果超时，请核对原操作。')
}
