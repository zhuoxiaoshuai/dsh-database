import {workerData} from 'node:worker_threads'
if(workerData?.source==='nacos')globalThis.fetch=async()=>new Response('UP',{status:200})
import {registerHooks} from 'node:module'
const fixture=new URL('./connection-native.mjs',import.meta.url)
registerHooks({resolve(specifier,context,next){
  const native = specifier === '@redis/client' || specifier.startsWith('@redis/client/') ? '@redis/client' : specifier
  if(['mysql2','mysql2/promise','oracledb','redis','kafkajs','@redis/client'].includes(native))return {url:fixture.href+'?driver='+encodeURIComponent(native),shortCircuit:true}
  if(specifier.endsWith('/oceanbase-oracle/bridge.mjs')||specifier==='./bridge.mjs'&&context.parentURL?.includes('/oceanbase-oracle/'))return {url:new URL('./connection-jdbc-native.mjs',import.meta.url).href,shortCircuit:true}
  return next(specifier,context)
}})
