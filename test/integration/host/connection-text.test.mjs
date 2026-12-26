import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mysqlText,oracleText,redisText,obText,obMysqlText,postgresText,sqlserverText,kafkaText,nacosText,applyConnectionText,formatConnectionText,connectionImportMessage,connectionImportError} from '../../../src/shared/connection-text.ts'
import {sameLogin} from '../../../src/host/connection-settings.ts'
import { connectionInput } from '../../support/connection.mjs'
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
test('postgres jdbc urls map sslmode and reject unknown parameters',()=>{
 const pg=postgresText.parse('jdbc:postgresql://app:p%40ss@pg.test:5433/appdb?sslmode=require&connectTimeout=15&ApplicationName=demo').fields
 assert.equal(pg.host,'pg.test')
 assert.equal(pg.port,5433)
 assert.equal(pg.username,'app')
 assert.equal(pg.password,'p@ss')
 assert.equal(pg.database,'appdb')
 assert.equal(pg.sslmode,'require')
 assert.equal(postgresText.parse('postgresql://pg.test/appdb?sslmode=verify-full').fields.sslmode,'verify-full')
 for(const t of ['jdbc:postgresql://pg.test/appdb?sslmode=prefer','jdbc:postgresql://pg.test/appdb?bogus=1','jdbc:postgresql://pg.test/appdb?sslmode=require&sslmode=disable'])assert.throws(()=>postgresText.parse(t))
})
test('mysql jdbc urls accept non-tls options and reject tls or unknown keys',()=>{
 const mysql=mysqlText.parse('jdbc:mysql://db:3307/name?useSSL=false&serverTimezone=Asia/Shanghai&characterEncoding=utf-8&useInformationSchema=true').fields
 assert.equal(mysql.host,'db')
 assert.equal(mysql.port,3307)
 assert.equal(mysql.database,'name')
 assert.equal(mysqlText.parse('jdbc:mysql://db/name?sslMode=DISABLED').fields.database,'name')
 for(const t of ['jdbc:mysql://db/name?useSSL=true','jdbc:mysql://db/name?sslMode=REQUIRED','jdbc:mysql://db/name?sslMode=PREFERRED','jdbc:mysql://db/name?bogus=1','jdbc:mysql://db/name?useSSL=false&useSSL=false'])assert.throws(()=>mysqlText.parse(t))
})
test('oceanbase accepts odc mysql command form with tenant identity',()=>{
 const ob=obMysqlText.parse("mysql -h ob.test -P2883 -u app@t1#c1 -p'p%ss' -D app").fields
 assert.equal(ob.host,'ob.test')
 assert.equal(ob.port,2883)
 assert.equal(ob.username,'app')
 assert.equal(ob.tenant,'t1')
 assert.equal(ob.cluster,'c1')
 assert.equal(ob.password,'p%ss')
 assert.equal(ob.database,'app')
 assert.equal(obText.parse('mysql -h ob.test -u app@t1 -p').fields.tenant,'t1')
 assert.throws(()=>obText.parse('mysql -h ob.test -u app -p'))
})
test('oceanbase jdbc urls split tenant and cluster with a parameter whitelist',()=>{
 const jdbc=obText.parse('jdbc:oceanbase://ob.test:2883/APP?user=app%40t1%23c1&password=p%40ss&useSSL=false&useUnicode=true&characterEncoding=utf-8&pool=false').fields
 assert.equal(jdbc.host,'ob.test')
 assert.equal(jdbc.port,2883)
 assert.equal(jdbc.username,'app')
 assert.equal(jdbc.tenant,'t1')
 assert.equal(jdbc.cluster,'c1')
 assert.equal(jdbc.password,'p@ss')
 assert.equal(jdbc.database,'APP')
 const bare=obMysqlText.parse('jdbc:oceanbase://ob.test/app?user=app@t1').fields
 assert.equal(bare.port,2881)
 assert.equal(bare.cluster,'')
 for(const t of ['jdbc:oceanbase://ob.test/app?user=app@t1&useSSL=true','jdbc:oceanbase://ob.test/app?user=app@t1&bogus=1','jdbc:oceanbase://ob.test/app?password=x'])assert.throws(()=>obText.parse(t))
})
test('jdbc apply carries sslmode into postgres connection fields',()=>{
 const base=connectionInput({dialect:'postgresql'})
 const applied=applyConnectionText(base,base,postgresText.parse('jdbc:postgresql://app@pg.test/appdb?sslmode=verify-ca'))
 assert.equal(applied.sslmode,'verify-ca')
})
test('parsers reject ambiguity, unsupported settings and wrong sources',()=>{
 for(const t of ['mysql -hdb --ssl','mysql -hdb -P1 -P2','mysql -hdb a b','mysql -hdb ; echo x','mysql -hdb | echo x','mysql://db/name?ssl=true','mysql://db/name#frag','redis-cli -hdb'])assert.throws(()=>mysqlText.parse(t))
 for(const t of ['redis-cli -c','redis-cli -u redis://db -h other','redis-cli --cacert file','redis://db/0?tls=true'])assert.throws(()=>redisText.parse(t))
 for(const t of ['sqlplus / as sysdba','sqlplus a@ALIAS','sqlplus a/b@//db/s @script','jdbc:oracle:thin:@(DESCRIPTION=...)'])assert.throws(()=>oracleText.parse(t))
})
test('sql server importers fill identity, instance and encryption without dropping settings',()=>{
 const jdbc=sqlserverText.parse('jdbc:sqlserver://db:1433;databaseName=app;user=sa;password=p@ss;instanceName=SQLEXPRESS;encrypt=true;trustServerCertificate=false').fields
 assert.equal(jdbc.host,'db');assert.equal(jdbc.port,1433);assert.equal(jdbc.database,'app');assert.equal(jdbc.username,'sa');assert.equal(jdbc.password,'p@ss')
 assert.equal(jdbc.instanceName,'SQLEXPRESS');assert.equal(jdbc.encrypt,true);assert.equal(jdbc.trustServerCertificate,false)
 const ado=sqlserverText.parse('Server=db,1444;Database=app;User Id=sa;Password=x;Encrypt=Mandatory;TrustServerCertificate=Yes').fields
 assert.equal(ado.host,'db');assert.equal(ado.port,1444);assert.equal(ado.database,'app');assert.equal(ado.encrypt,true);assert.equal(ado.trustServerCertificate,true)
 const cmd=sqlserverText.parse('sqlcmd -S db\\SQLEXPRESS,1445 -U sa -P -d app -N -C').fields
 assert.equal(cmd.host,'db');assert.equal(cmd.port,1445);assert.equal(cmd.instanceName,'SQLEXPRESS');assert.equal(cmd.password,'');assert.equal(cmd.encrypt,true);assert.equal(cmd.trustServerCertificate,true)
 assert.deepEqual(sqlserverText.parse('sqlcmd -S db -U sa -P x').missing,['数据库'])
 for(const text of ['jdbc:sqlserver://db;integratedSecurity=true','Server=db;Authentication=ActiveDirectoryPassword','Server=db;User Id=sa;MultipleActiveResultSets=False;Connect Timeout=15;Unknown=1','sqlcmd -S a -S b','sqlcmd -S a;rm -rf /'])assert.throws(()=>sqlserverText.parse(text))
})
test('saved settings export commands that parse back to the same target',()=>{
 const cases=[
  [{dialect:'mysql',host:'db.test',port:3306,username:'reader',database:'app'},'mysql -h db.test -P3306 -u reader -p -D app',mysqlText],
  [{dialect:'redis',host:'cache.test',port:6379,username:'',database:'2',redisMode:'standalone',tls:false},'redis-cli -h cache.test -p 6379 -n 2',redisText],
  [{dialect:'oracle',host:'ora.test',port:1521,username:'app',database:'ORCLPDB1',oracleMode:'service'},'sqlplus app@//ora.test:1521/ORCLPDB1',oracleText],
  [{dialect:'postgresql',host:'pg.test',port:5432,username:'app',database:'appdb'},'psql -h pg.test -p 5432 -U app -d appdb',postgresText],
  [{dialect:'sqlserver',host:'ms.test',port:1433,username:'sa',database:'app',authentication:'sql',encrypt:true,trustServerCertificate:true},'sqlcmd -S ms.test,1433 -U sa -P -d app -N -C',sqlserverText],
  // 命名实例走 host\instance,port；关闭信任证书时只留 -N，不补 -C。
  [{dialect:'sqlserver',host:'ms.test',port:1444,username:'sa',database:'app',instanceName:'SQLEXPRESS',encrypt:true,trustServerCertificate:false},'sqlcmd -S ms.test\\SQLEXPRESS,1444 -U sa -P -d app -N',sqlserverText],
  [{dialect:'oceanbase-oracle',host:'ob.test',port:2883,username:'app',tenant:'t1',cluster:'c1',database:'APP'},'obclient -h ob.test -P2883 -u app@t1#c1 -p -D APP',obText],
  // Kafka / Nacos 没有通用命令行，自签 URI 既是导出格式也是导入格式。
  [{dialect:'kafka',brokers:['b1.test:9092','b2.test:9094'],tls:true,saslMechanism:'scram-sha-256',username:'app',environment:'sit'},'kafka://app@b1.test:9092,b2.test:9094?tls=true&sasl=scram-sha-256',kafkaText],
  [{dialect:'kafka',brokers:['b1.test:9092'],tls:false,saslMechanism:'none',username:'',environment:'sit'},'kafka://b1.test:9092',kafkaText],
  [{dialect:'nacos',host:'nc.test',port:8848,database:'public',protocol:'https',contextPath:'/nacos',username:'app'},'nacos://app@nc.test:8848/public?protocol=https',nacosText],
  [{dialect:'nacos',host:'nc.test',port:8848,database:'',protocol:'http',contextPath:'/nacos',username:''},'nacos://nc.test:8848',nacosText],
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
 const cases=[
  [{dialect:'mysql',username:"o'reilly",database:'app db'},mysqlText],
  [{dialect:'mysql',username:'a b"$;&|<>`\\c',database:"d'rop;$(x)"},mysqlText],
  [{dialect:'redis',database:'0',redisMode:'standalone'},redisText],
  [{dialect:'oracle',username:"o'reilly",oracleMode:'service'},oracleText],
  [{dialect:'postgresql',port:5432,username:"o'reilly",sslmode:'disable'},postgresText],
  [{dialect:'oceanbase-oracle',username:"o'reilly",tenant:"t'1",database:'APP'},obText],
 ]
 const commands=cases.map(([overrides])=>formatConnectionText(connectionInput({...overrides,host:'db.test'})))
 for(const command of commands) assert.ok(command)
 // 校验只走 stdin：Windows 上 bash 常解析到 WSL 启动器（system32\bash.exe），
 // 它把 `-n -c <script>` 的 argc 用空格重拼成一条命令行再交给 Linux bash，
 // 脚本里混排的单双引号与反引号会在二次拼接中被破坏（假报引号错位）。
 // 所有命令合并成一次 bash -n，避免每条命令都冷启动一次 WSL。
 execFileSync('bash',['-n'],{input:commands.join('\n')})
 for(const [[overrides,importer],text] of cases.map((item,index)=>[item,commands[index]])){
  const settings=connectionInput({...overrides,host:'db.test'})
  const parsed=importer.parse(text).fields
  assert.equal(parsed.host,settings.host)
  if(settings.dialect!=='redis')assert.equal(parsed.username,settings.username)
  if('tenant' in settings)assert.equal(parsed.tenant,settings.tenant)
 }
})
test('kafka and nacos import commands round-trip the same endpoint',()=>{
 const kafka=kafkaText.parse('kafka://app@B1.Example:9092,b2.example:9094?tls=true&sasl=scram-sha-256').fields
 assert.deepEqual(kafka.brokers,['b1.example:9092','b2.example:9094'])
 assert.equal(kafka.tls,true);assert.equal(kafka.saslMechanism,'scram-sha-256');assert.equal(kafka.username,'app')
 // Broker 省略端口按 9092 归一；无认证时不允许夹带账号。
 assert.deepEqual(kafkaText.parse('kafka://b1.example').fields.brokers,['b1.example:9092'])
 assert.deepEqual(kafkaText.parse('kafka://[::1]:9092').fields.brokers,['[::1]:9092'])
 assert.equal(kafkaText.parse('kafka://app@b1:9092?sasl=plain&tls=1').fields.tls,true)
 assert.ok(kafkaText.parse('kafka://b1:9092').fields.username==='')
 const nacos=nacosText.parse('nacos://app@nc.example:8848/ns-1?protocol=https&path=/nacos2').fields
 assert.equal(nacos.host,'nc.example');assert.equal(nacos.port,8848);assert.equal(nacos.database,'ns-1')
 assert.equal(nacos.protocol,'https');assert.equal(nacos.contextPath,'/nacos2');assert.equal(nacos.username,'app')
 const bare=nacosText.parse('nacos://nc.example').fields
 assert.equal(bare.port,8848);assert.equal(bare.protocol,'http');assert.equal(bare.contextPath,'/nacos');assert.equal(bare.database,'')
 for(const text of ['kafka://app:pw@b1:9092','kafka://b1:9092?bogus=1','kafka://b1:9092?tls=maybe','kafka://b1;rm -rf /','nacos://h1,h2','nacos://h:1?protocol=ftp','nacos://h/a/b','nacos://h?path=bad','mysql -h db'])assert.throws(()=>text.startsWith('kafka')?kafkaText.parse(text):nacosText.parse(text))
})
test('settings that a command cannot express are not copied',()=>{
 assert.equal(formatConnectionText(connectionInput({dialect:'redis',redisMode:'sentinel',sentinelMaster:'m'})),undefined)
 assert.equal(formatConnectionText(connectionInput({dialect:'redis',redisMode:'cluster'})),undefined)
 assert.equal(formatConnectionText(connectionInput({dialect:'mysql',tls:true})),undefined)
 assert.equal(formatConnectionText(connectionInput({dialect:'oceanbase-oracle',tenant:''})),undefined)
 // 非默认 SSL 档位无法写进 psql 单条命令；NTLM 域身份在 sqlcmd 里没有等价参数。
 assert.equal(formatConnectionText(connectionInput({dialect:'postgresql',port:5432,sslmode:'require'})),undefined)
 assert.equal(formatConnectionText(connectionInput({dialect:'sqlserver',port:1433,authentication:'ntlm',domain:'CORP'})),undefined)
 // 自定义 CA 是多行 PEM，单条 URI 装不下；SASL 缺账号的连接不留半截身份。
 assert.equal(formatConnectionText({dialect:'kafka',name:'k',brokers:['b:9092'],tls:true,saslMechanism:'plain',username:'app',caPem:'-----BEGIN CERTIFICATE-----',environment:'sit'}),undefined)
 assert.equal(formatConnectionText({dialect:'kafka',name:'k',brokers:['b:9092'],tls:true,saslMechanism:'plain',username:'',environment:'sit'}),undefined)
 // 命名空间只能占单段路径，含斜杠时无法写回 URI。
 assert.equal(formatConnectionText(connectionInput({dialect:'nacos',port:8848,database:'a/b'})),undefined)
 assert.equal(formatConnectionText(connectionInput({dialect:'nacos',port:8848,contextPath:'bad'})),undefined)
 // 文件型来源没有命令形态，始终不出现复制项。
 assert.equal(formatConnectionText(connectionInput({dialect:'sqlite',port:0,filePath:'/tmp/app.db'})),undefined)
})
test('kafka and nacos import fills the fields their forms render',()=>{
 const kafkaBase={name:'k',dialect:'kafka',brokers:[],tls:false,saslMechanism:'none',username:'',password:'',environment:'sit',rememberPassword:true}
 const kafka=applyConnectionText(kafkaBase,kafkaBase,kafkaText.parse('kafka://app@b1:9092,b2:9092?tls=true&sasl=scram-sha-256'))
 assert.deepEqual(kafka.brokers,['b1:9092','b2:9092']);assert.equal(kafka.tls,true)
 assert.equal(kafka.saslMechanism,'scram-sha-256');assert.equal(kafka.username,'app');assert.equal(kafka.name,'k')
 const nacosBase=connectionInput({dialect:'nacos',port:8848,database:'',protocol:'http',contextPath:'/nacos',username:'',password:''})
 const nacos=applyConnectionText(nacosBase,nacosBase,nacosText.parse('nacos://app@nc.test:8850/ns?protocol=https&path=/nacos2'))
 assert.equal(nacos.host,'nc.test');assert.equal(nacos.port,8850);assert.equal(nacos.database,'ns')
 assert.equal(nacos.protocol,'https');assert.equal(nacos.contextPath,'/nacos2');assert.equal(nacos.username,'app')
})
test('atomic apply resets old fields and preserves user preferences',()=>{
 const old=connectionInput({dialect:'redis',name:'keep',environment:'uat',redisMode:'sentinel',sentinelMaster:'old',tls:true,caPem:'old',password:'old',rememberPassword:false})
 const base=connectionInput({dialect:'redis',redisMode:'standalone',tls:false,database:'0',caPem:''})
 const next=applyConnectionText(old,base,redisText.parse('redis-cli -h new'))
 assert.equal(next.host,'new');assert.equal(next.password,'');assert.equal(next.tls,false);assert.equal(next.sentinelMaster,'');assert.equal(next.name,'keep');assert.equal(next.environment,'uat');assert.equal(next.rememberPassword,false)
 assert.throws(()=>applyConnectionText(old,base,mysqlText.parse('mysql -hdb')))
})
test('connection identity rejects changed params while CA flags stay outside identity',()=>{
 for(const dialect of ['mysql','oracle','oceanbase-oracle','redis']){
 const saved=connectionInput({dialect,tenant:'t',cluster:'c'})
 assert.equal(sameLogin(saved,saved),true)
 for(const change of [{host:'other'},{username:'other'},{database:'other'}])assert.equal(sameLogin(saved,{...saved,...change}),false)
 assert.equal(sameLogin(saved,{...saved,caPem:'new'}),true)
 }
})
test('obclient commands fill mysql and oracle fields while ignoring tenant and cluster',()=>{
 const mysql=mysqlText.parse('obclient -h ob.test -P2883 -u app@t1#c1 -psecret -D appdb')
 assert.equal(mysql.fields.host,'ob.test')
 assert.equal(mysql.fields.port,2883)
 assert.equal(mysql.fields.username,'app')
 assert.equal(mysql.fields.password,'secret')
 assert.equal(mysql.fields.database,'appdb')
 assert.equal('tenant' in mysql.fields,false)
 assert.equal(mysql.notice,'obclient 的租户与集群已忽略。')
 assert.deepEqual(connectionImportMessage(mysql),{text:'已填入连接信息。obclient 的租户与集群已忽略。',tone:'warn'})
 const ora=oracleText.parse('obclient -h ob.test -P2883 -u app@t1 -ppass -D ORCLPDB1')
 assert.equal(ora.fields.oracleMode,'service')
 assert.equal(ora.fields.database,'ORCLPDB1')
 assert.equal(ora.fields.username,'app')
 assert.equal(ora.fields.password,'pass')
 assert.equal(ora.notice,'obclient 的租户与集群已忽略。')
 const plain=mysqlText.parse('mysql -h db.test -u app -ppass -D appdb')
 assert.deepEqual(connectionImportMessage(plain),{text:'已填入连接信息。',tone:'ok'})
 const missing=mysqlText.parse('mysql -u app -p')
 assert.equal(connectionImportMessage(missing).text,'请补充：主机、密码')
})
test('mysql URI accepts explicit tls=false and rejects enabling tls or cross-dialect commands',()=>{
 assert.equal(mysqlText.parse('jdbc:mysql://db/name?tls=false').fields.host,'db')
 assert.equal(mysqlText.parse('jdbc:mysql://db/name?ssl-mode=DISABLED').fields.database,'name')
 assert.throws(()=>mysqlText.parse('jdbc:mysql://db/name?tls=true'),/MySQL TLS/)
 assert.throws(()=>mysqlText.parse('jdbc:mysql://db/name?ssl-mode=REQUIRED'),/MySQL TLS/)
 assert.throws(()=>mysqlText.parse('postgresql://pg.test/appdb'),/请切换数据源/)
 const error=connectionImportError(new Error('第一行错误\n    at stack'))
 assert.equal(error,'第一行错误')
})

import {SavedDatabaseConnections} from '../../../src/host/saved-connections.ts'
import {ConnectionService} from '../../../src/host/connection-service.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
test('Host reuses saved password when only connection params changed',async t=>{
 for(const dialect of ['mysql','oracle','oceanbase-oracle','redis']){
  const {directory,cleanup}=temporaryDirectory('connection-text-host-');t.after(cleanup)
  const protector={available:true,protect:async value=>`c:${value}`,unprotect:async value=>String(value).slice(2),unprotectBatch:async values=>values.map(value=>String(value).slice(2))}
  const settings=connectionInput({dialect,tenant:'test',cluster:'route',database:dialect==='oracle'?'service':'0'})
  const store=new SavedDatabaseConnections(directory,protector)
  const protectedPassword=await store.protectPassword('saved','secret')
  store.save({connections:[{id:'saved',settings,protectedPassword}],lastActiveId:'saved'})
  let spawned=0
  const service=new ConnectionService(()=>true,directory,undefined,protector,undefined,undefined,()=>{spawned++;throw new Error('worker spawn attempted')})
  t.after(()=>service.dispose())
  // 身份参数变了但没重填密码：不再拦截为「登录身份已修改」，而是带已保存密码继续建连。
  await assert.rejects(service.open({...settings,host:'changed',password:'',useSavedPassword:true},true,'saved'),/worker spawn attempted/)
  assert.equal(spawned,1)
 }
})
