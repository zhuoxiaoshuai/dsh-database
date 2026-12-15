import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {kafkaTarget,authenticationRequired} from '../src/shared/connection-rules.mjs'
import {kafkaFingerprint} from '../src/host/data-sources/kafka/connection.mjs'
import {reusableLogin} from '../src/shared/connection-login.ts'
import {submitConnection} from '../src/client/workspace/connection/submit-connection.ts'
test('Kafka target normalization preserves Host fingerprints and credential boundaries',()=>{
 const a={dialect:'kafka',brokers:['B:09092','a:9092','b:9092'],tls:true,saslMechanism:'plain',username:' user '}
 const b={...a,brokers:['a:9092','b:9092'],username:'user'}
 assert.deepEqual(kafkaTarget(a),kafkaTarget(b));assert.equal(kafkaFingerprint(a),'kafka\0a:9092\0b:9092\0true\0plain\0user\0')
 assert.equal(reusableLogin(a,b),true);assert.equal(reusableLogin(a,{...b,resetSavedCa:true}),false);assert.equal(reusableLogin(a,{...b,caPem:'new'}),false)
 assert.equal(reusableLogin(a,{...b,tls:false}),false)
})
test('authentication requirements match all six source families',()=>{
 for(const dialect of ['mysql','oracle','oceanbase-oracle'])assert.deepEqual(authenticationRequired({dialect}),{username:true,password:true})
 for(const dialect of ['sqlite','redis','nacos','kafka'])assert.deepEqual(authenticationRequired({dialect}),{username:false,password:false})
 assert.equal(authenticationRequired({dialect:'kafka',saslMechanism:'plain'}).password,true)
})
test('unknown dialects are not forced to carry credentials',()=>{
 assert.deepEqual(authenticationRequired({dialect:'not-a-dialect'}),{username:false,password:false})
})
test('credential rules carry no hardcoded dialect list',()=>{
 // 只允许出现 kafka：其余来源必须读自己的连接声明，避免每加一个库就回来改这张名单。
 const code=readFileSync(new URL('../src/shared/connection-rules.mjs',import.meta.url),'utf8')
 assert.doesNotMatch(code,/'(?:mysql|oracle|oceanbase-oracle|sqlite|redis|nacos)'/,/connection-rules.mjs 不得硬编码方言名单/)
})
test('legacy submission adapter preserves create, update and failures',async()=>{
 const input={dialect:'mysql'},calls=[],bridge={connect:async body=>{calls.push(body);return {id:'new'}},updateConnection:async(id,body)=>({id,body})}
 assert.equal((await submitConnection(bridge,input)).id,'new');assert.equal(calls[0],input)
 assert.deepEqual(await submitConnection(bridge,input,'old'),{id:'old',body:input})
 await assert.rejects(submitConnection({connect:async()=>{throw new Error('failed')}},input),/failed/)
})
