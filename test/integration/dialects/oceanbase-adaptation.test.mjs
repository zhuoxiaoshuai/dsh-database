import test from 'node:test'
import assert from 'node:assert/strict'
import {parseObclientCommand as parse} from '../../../src/shared/obclient-command.ts'
import {config} from '../../../src/host/data-sources/oceanbase-oracle/connection.mjs'
import {validateConnection,connectionFingerprint} from '../../../src/shared/connection-input.ts'
import {Worker} from 'node:worker_threads'
import {join} from 'node:path'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import {buildObFixtureWorker} from '../../support/ob-jdbc-fixture.mjs'
import {ConnectionService} from '../../../src/host/connection-service.ts'
test('obclient local conversion preserves route, password and empty schema',()=>{
 const parsed=parse('obclient -h127.0.0.1 -P2883 -uaaa@als#Chaos_ENV:1667309712 -pbbb')
 assert.deepEqual(parsed,{host:'127.0.0.1',port:2883,username:'aaa',tenant:'als',cluster:'Chaos_ENV:1667309712',password:'bbb',database:''})
 const c=validateConnection({...connectionInput(),dialect:'oceanbase-oracle',...parsed})
 assert.equal(config(c).user,'aaa@als#Chaos_ENV:1667309712')
 assert.notEqual(connectionFingerprint(c),connectionFingerprint({...c,cluster:''}))
 assert.equal(parse('"C:\\Program Files\\obclient.exe" --host localhost --user="a@t" --password="a b" -D APP -A').password,'a b')
 assert.equal(parse("obclient -h localhost -u 'a@t' -p").password,'')
 for(const tail of ['; echo x',' | echo x',' --ssl',' -P1 -P2',' --port',' -pX --password=Y'])assert.throws(()=>parse('obclient -h localhost -u a@t'+tail))
})
test('real Java initialization resolves schema and reports each 900 stage',async t=>{
 const dir=temporaryDirectory(t,'ob-adaptation-'),file=join(dir,'worker.mjs');await buildObFixtureWorker(file)
 const service=new ConnectionService(()=>true,dir,undefined,undefined,undefined,undefined,()=>new Worker(file));t.after(()=>service.dispose())
 const input=connectionInput({dialect:'oceanbase-oracle',host:'localhost',port:2883,tenant:'test',cluster:'Chaos_ENV:1667309712',username:'APP',database:''})
 const c=await service.open(input,false)
 assert.equal(c.database,'APP');assert.equal(c.settings.database,'');assert.equal(c.settings.cluster,input.cluster)
 const failures=[['FAIL_LOGIN','jdbc-login'],['FAIL_CURRENT_SCHEMA','schema'],['FAIL_SELECT 1','probe'],['FAIL_NLS_NUMERIC_CHARACTERS','session'],['FAIL_TIME_ZONE','session'],['FAIL_NLS_DATE_FORMAT','session'],['FAIL_NLS_TIMESTAMP_FORMAT','session'],['FAIL_NLS_TIMESTAMP_TZ_FORMAT','session'],['FAIL_SHOW','mode']]
 for(let i=0;i<failures.length;i+=3){
  await Promise.all(failures.slice(i,i+3).map(([username,stage])=>assert.rejects(service.open({...input,username},true),e=>e.stage===stage && e.vendorCode===900 && e.sqlState==='42000' && !e.message.includes('secret'))))
 }
})
