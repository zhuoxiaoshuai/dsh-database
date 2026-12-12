import { clientWorkspaceDescriptor, isDataSourceId } from './data-sources/registry.ts'

/** Pure target rules shared by browser and Host; native validation remains at each boundary. */
export function kafkaTarget(input) {
 const brokers=Array.isArray(input.brokers)?input.brokers:String(input.brokers||'').split(/[\s,]+/).filter(Boolean)
 const normalized=[...new Set(brokers.map(value=>{const text=String(value).trim().toLowerCase();const split=text.lastIndexOf(':');return split<0?text:text.slice(0,split)+':'+Number(text.slice(split+1))}))].sort()
 const mechanism=input.saslMechanism??'none'
 return ['kafka',...normalized,String(input.tls===true),mechanism,mechanism==='none'?'':String(input.username||'').trim()]
}
export function authenticationRequired(input) {
 // Kafka 没有连接描述符，必填性由 SASL 机制决定。
 if(input.dialect==='kafka'){const required=(input.saslMechanism??'none')!=='none';return {username:required,password:required}}
 // 其余来源一律读自己的连接声明，避免每加一个库就回来改这张名单。
 if(!isDataSourceId(input.dialect))return {username:false,password:false}
 const source=clientWorkspaceDescriptor(input.dialect)
 if(!source.connection)return {username:false,password:false}
 return {username:source.connection.requiresUsername,password:source.connection.requiresPassword}
}
