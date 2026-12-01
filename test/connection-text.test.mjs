import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mysqlText,oracleText,redisText,obText,applyConnectionText,formatConnectionText} from '../src/shared/connection-text.ts'
import {reusableLogin} from '../src/shared/connection-login.ts'
import {connectionInput} from './helpers.mjs'
test('source parsers preserve connection meaning',()=>{
 assert.equal(mysqlText.parse('mysql -h db -u app -p"a b" name').fields.password,'a b')
 assert.equal(mysqlText.parse('mysql://app:a%2540b@db/name').fields.password,'a%40b')
 assert.equal(mysqlText.parse('jdbc:mysql://db:3307/name').fields.port,3307)
 assert.equal(mysqlText.parse('mysql -u app -p').fields.host,'')
 assert.equal(oracleText.parse('sqlplus -L app/pass@//db/service').fields.oracleMode,'service')
 assert.equal(oracleText.parse('jdbc:oracle:thin:@db:1522:SID').fields.oracleMode,'sid')
 assert.equal(oracleText.parse('//db/service').fields.port,1521)
 assert.equal(redisText.parse('rediss://user:p%40ss@db/2').fields.tls,true)
 assert.equal(redisText.parse('redis-cli -h db -p6380 --user a -a "x & y" -n2').fields.password,'x & y')
 assert.equal(redisText.parse('redis-cli -u redis://db/3').fields.database,'3')
 assert.equal(obText.parse('obclient -hdb -ua@t#C:123 -p').fields.cluster,'C:123')
})
test('parsers reject ambiguity, unsupported settings and wrong sources',()=>{
 for(const t of ['mysql -hdb --ssl','mysql -hdb -P1 -P2','mysql -hdb a b','mysql -hdb ; echo x','mysql -hdb | echo x','mysql://db/name?ssl=true','mysql://db/name#frag','redis-cli -hdb'])assert.throws(()=>mysqlText.parse(t))
 for(const t of ['redis-cli -c','redis-cli -u redis://db -h other','redis-cli --cacert file','redis://db/0?tls=true'])assert.throws(()=>redisText.parse(t))
 for(const t of ['sqlplus / as sysdba','sqlplus a@ALIAS','sqlplus a/b@//db/s @script','jdbc:oracle:thin:@(DESCRIPTION=...)'])assert.throws(()=>oracleText.parse(t))
})
test('saved settings export commands that parse back to the same target',()=>{
 const cases=[
  [{dialect:'mysql',host:'db.test',port:3306,username:'reader',database:'app'},'mysql -h db.test -P3306 -u reader -p -D app',mysqlText],
  [{dialect:'redis',host:'cache.test',port:6379,username:'',database:'2',redisMode:'standalone',tls:false},'redis-cli -h cache.test -p 6379 -n 2',redisText],
  [{dialect:'oracle',host:'ora.test',port:1521,username:'app',database:'ORCLPDB1',oracleMode:'service'},'sqlplus app@//ora.test:1521/ORCLPDB1',oracleText],
  [{dialect:'oceanbase-oracle',host:'ob.test',port:2883,username:'app',tenant:'t1',cluster:'c1',database:'APP'},'obclient -h ob.test -P2883 -u app@t1#c1 -p -D APP',obText],
 ]
 for(const [overrides,expected,importer] of cases){
  const text=formatConnectionText(connectionInput(overrides))
  assert.equal(text,expected)
  const parsed=importer.parse(text)
  assert.equal(parsed.fields.host,overrides.host)
  assert.equal(parsed.fields.port,overrides.port)
 }
 const sid=formatConnectionText(connectionInput({dialect:'oracle',oracleMode:'sid',database:'ORCL',port:1521}))
 assert.equal(sid,'jdbc:oracle:thin:@db.test:1521:ORCL')
 assert.equal(oracleText.parse(sid).fields.oracleMode,'sid')
})
test('saved settings shell-quote arguments without changing connection meaning',()=>{
 for(const [overrides,importer] of [
  [{dialect:'mysql',username:"o'reilly",database:'app db'},mysqlText],
  [{dialect:'mysql',username:'a b"$;&|<>`\\c',database:"d'rop;$(x)"},mysqlText],
  [{dialect:'redis',database:'0',redisMode:'standalone'},redisText],
  [{dialect:'oracle',username:"o'reilly",oracleMode:'service'},oracleText],
  [{dialect:'oceanbase-oracle',username:"o'reilly",tenant:"t'1",database:'APP'},obText],
 ]){
  const settings=connectionInput({...overrides,host:'db.test'})
  const text=formatConnectionText(settings)
  assert.ok(text,settings.dialect)
  // 校验只走 stdin：Windows 上 bash 常解析到 WSL 启动器（system32\bash.exe），
  // 它把 `-n -c <script>` 的 argc 用空格重拼成一条命令行再交给 Linux bash，
  // 脚本里混排的单双引号与反引号会在二次拼接中被破坏（假报引号错位）。
  execFileSync('bash',['-n'],{input:text})
  const parsed=importer.parse(text).fields
  assert.equal(parsed.host,settings.host)
  if(settings.dialect!=='redis')assert.equal(parsed.username,settings.username)
  if('tenant' in settings)assert.equal(parsed.tenant,settings.tenant)
 }
})
test('settings that a command cannot express are not copied',()=>{
 assert.equal(formatConnectionText(connectionInput({dialect:'redis',redisMode:'sentinel',sentinelMaster:'m'})),undefined)
 assert.equal(formatConnectionText(connectionInput({dialect:'redis',redisMode:'cluster'})),undefined)
 assert.equal(formatConnectionText(connectionInput({dialect:'mysql',tls:true})),undefined)
 assert.equal(formatConnectionText(connectionInput({dialect:'oceanbase-oracle',tenant:''})),undefined)
 assert.equal(formatConnectionText({dialect:'kafka',name:'k',brokers:['b:9092'],tls:false,saslMechanism:'none',username:'',environment:'sit'}),undefined)
})
test('atomic apply resets old fields and preserves user preferences',()=>{
 const old=connectionInput({dialect:'redis',name:'keep',environment:'uat',redisMode:'sentinel',sentinelMaster:'old',tls:true,caPem:'old',password:'old',rememberPassword:false})
 const base=connectionInput({dialect:'redis',redisMode:'standalone',tls:false,database:'0',caPem:''})
 const next=applyConnectionText(old,base,redisText.parse('redis-cli -h new'))
 assert.equal(next.host,'new');assert.equal(next.password,'');assert.equal(next.tls,false);assert.equal(next.sentinelMaster,'');assert.equal(next.name,'keep');assert.equal(next.environment,'uat');assert.equal(next.rememberPassword,false)
 assert.throws(()=>applyConnectionText(old,base,mysqlText.parse('mysql -hdb')))
})
test('saved credentials require unchanged identity and security fields',()=>{
 for(const dialect of ['mysql','oracle','oceanbase-oracle','redis']){
 const saved=connectionInput({dialect,tenant:'t',cluster:'c'})
 assert.equal(reusableLogin(saved,saved),true)
 for(const change of [{host:'other'},{username:'other'},{database:'other'},{caPem:'new'}])assert.equal(reusableLogin(saved,{...saved,...change}),false)
 }
})

import {SavedDatabaseConnections} from '../src/host/saved-connections.ts'
import {ConnectionService} from '../src/host/connection-service.ts'
import {temporaryDirectory} from './helpers.mjs'
test('Host refuses saved password reuse before creating a worker for changed identity',async t=>{
 for(const dialect of ['mysql','oracle','oceanbase-oracle','redis']){
  const {directory,cleanup}=temporaryDirectory('connection-text-host-');t.after(cleanup)
  const settings=connectionInput({dialect,tenant:'test',cluster:'route',database:dialect==='oracle'?'service':'0'})
  const store=new SavedDatabaseConnections(directory);store.save({connections:[{id:'saved',settings}],lastActiveId:'saved'})
  let spawned=0;const service=new ConnectionService(()=>true,directory,undefined,undefined,undefined,undefined,()=>{spawned++;throw new Error('must not spawn')});t.after(()=>service.dispose())
  await assert.rejects(service.open({...settings,host:'changed',password:'',useSavedPassword:true},true,'saved'),/登录身份已修改/)
  assert.equal(spawned,0)
 }
})
