import type {WorkspaceBridge,SourceConnectionInput} from '../../../shared/workbench.ts'
/** Compatibility for embedders that have not adopted asynchronous connection acceptance. */
export async function submitConnection(bridge:WorkspaceBridge,input:SourceConnectionInput,id?:string,folderId?:string) {
 if(id){if(!bridge.updateConnection)throw new Error('连接服务不可用。');return bridge.updateConnection(id,input)}
 if(!bridge.connect)throw new Error('连接服务不可用。')
 return bridge.connect(input,folderId)
}
