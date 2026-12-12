import type { ConnectionInput, SourceConnectionInput, SourceConnectionSettings } from './workbench.ts'
import { parseObclientCommand } from './obclient-command.ts'
export type ImportResult = { dialect: ConnectionInput['dialect']; fields: Partial<ConnectionInput>; missing: string[] }
export type ConnectionTextImporter = { example: string; parse(text:string): ImportResult }
function tokens(text:string) {
  if(text.length>16384 || /[\r\n]/.test(text))throw new Error('仅支持单条导入命令。')
  let q='',v='',active=false;const out:string[]=[]
  for(let i=0;i<text.length;i++) {const c=text[i]
    if(q){if(c===q)q='';else if(c==='\\' && text[i+1]===q){v+=text[++i]}else v+=c;active=true;continue}
    if(c==='\\'&&i+1<text.length){v+=text[++i];active=true;continue}
    if(c==='"'||c==="'"){q=c;active=true;continue}
    if(/[;|&<>`$]/.test(c))throw new Error('不支持脚本、变量、管道或重定向。')
    if(/\s/.test(c)){if(active){out.push(v);v='';active=false}}else{v+=c;active=true}
  }
  if(q)throw new Error('引号未闭合。');if(active)out.push(v);return out
}
function port(v:string|undefined,fallback:number){if(v===undefined)return fallback;if(!/^\d+$/.test(v)||+v<1||+v>65535)throw new Error('端口无效。');return +v}
function result(dialect:ImportResult['dialect'],fields:Partial<ConnectionInput>):ImportResult {
  const missing=[];if(!fields.host)missing.push('主机');if(!fields.username&&dialect!=='redis')missing.push('用户名');if(!fields.password&&dialect!=='redis')missing.push('密码')
  if(dialect==='oracle'&&!fields.database)missing.push('Service Name/SID')
  if(dialect==='sqlserver'&&!fields.database)missing.push('数据库')
  return {dialect,fields,missing}
}
function uri(text:string,dialect:'mysql'|'redis') {
  let u:URL;try{u=new URL(text)}catch{throw new Error('导入命令格式不正确。')}
  if(!(dialect==='mysql'?u.protocol==='mysql:':['redis:','rediss:'].includes(u.protocol)))throw new Error('输入与当前数据源不匹配。')
  if(u.search||u.hash)throw new Error('不支持导入命令中的查询参数或片段。')
  if(!u.hostname)throw new Error('导入命令缺少主机。')
  try{return {host:u.hostname.replace(/^\[|\]$/g,''),port:port(u.port||undefined,dialect==='mysql'?3306:6379),username:decodeURIComponent(u.username),password:decodeURIComponent(u.password),database:decodeURIComponent(u.pathname.slice(1))||(dialect==='redis'?'0':''),...(dialect==='redis'?{tls:u.protocol==='rediss:',redisMode:'standalone' as const,caPem:'',sentinelMaster:''}:{})}}catch{throw new Error('导入命令端口或编码无效。')}
}
function cli(text:string,source:'mysql'|'redis') {
  const list=tokens(text),exe=(list.shift()||'').split(/[\\/]/).pop()?.replace(/\.exe$/i,'').toLowerCase()
  if(exe!==(source==='mysql'?'mysql':'redis-cli'))throw new Error('输入与当前数据源不匹配。')
  const values:Record<string,string>={},pos:string[]=[]
  const names:Record<string,string>=source==='mysql'?{h:'host',P:'port',u:'username',p:'password',D:'database',host:'host',port:'port',user:'username',password:'password',database:'database'}:{h:'host',p:'port',a:'password',n:'database',u:'uri',host:'host',port:'port',user:'username',pass:'password',tls:'tls'}
  for(let i=0;i<list.length;i++) {const t=list[i];if(source==='mysql'&&['-A','--no-auto-rehash'].includes(t))continue
    if(!t.startsWith('-')){pos.push(t);continue}
    const m=t.startsWith('--')?t.match(/^--([^=]+)(?:=(.*))?$/):t.match(/^-([A-Za-z])(.*)$/)
    if(!m||!names[m[1]])throw new Error('包含未支持的连接参数。')
    const key=names[m[1]];if(key in values)throw new Error('连接参数重复。')
    let value=m[2]
    if(key==='tls'){if(value!==undefined)throw new Error('TLS 参数格式无效。');value='true'}
    else if(source==='mysql'&&key==='password'&&!value&&!t.includes('='))value=''
    else if(value===undefined||(!t.startsWith('--')&&value==='')){value=list[++i];if(value===undefined||value.startsWith('-'))throw new Error('连接参数缺少值。')}
    values[key]=value!
  }
  if(pos.length && (source!=='mysql'||pos.length!==1||'database' in values))throw new Error('不支持位置参数或重复数据库。')
  if(values.uri){if(Object.keys(values).length!==1)throw new Error('URI 与独立连接参数冲突。');return uri(values.uri,'redis')}
  return {host:values.host||'',port:port(values.port,source==='mysql'?3306:6379),username:values.username||'',password:values.password||'',database:values.database||pos[0]||(source==='redis'?'0':''),...(source==='redis'?{tls:values.tls==='true',redisMode:'standalone' as const,caPem:'',sentinelMaster:''}:{})}
}
function oracle(text:string) {
  let target=text.trim(),username='',password=''
  if(/^jdbc:oracle:thin:@/i.test(target))target=target.replace(/^jdbc:oracle:thin:@/i,'')
  else if(!target.startsWith('//')) {
    const parts=tokens(target);const exe=(parts.shift()||'').split(/[\\/]/).pop()?.toLowerCase()
    if(!['sqlplus','sqlplus.exe'].includes(exe||''))throw new Error('输入与当前数据源不匹配。')
    const login=parts.filter(p=>!['-L','-S','-l','-s'].includes(p))
    if(login.length!==1)throw new Error('仅支持简单 SQLPlus 登录串。')
    const m=login[0].match(/^([^/@]+)(?:\/([^@/]*))?@(\/\/.*)$/)
    if(!m)throw new Error('登录串有歧义，请使用 //host:port/service 并手填账号密码。')
    username=m[1];password=m[2]||'';target=m[3]
  }
  const service=target.match(/^\/\/(\[[0-9a-fA-F:]+\]|[A-Za-z0-9._-]+)(?::(\d+))?\/([A-Za-z0-9._$#-]+)$/)
  const sid=target.match(/^(\[[0-9a-fA-F:]+\]|[A-Za-z0-9._-]+):(\d+):([A-Za-z0-9._$#-]+)$/)
  const m=service||sid;if(!m)throw new Error('仅支持单地址 Service Name/SID 的导入命令。')
  return {host:m[1].replace(/^\[|\]$/g,''),port:port(m[2],1521),database:m[3],oracleMode:service?'service' as const:'sid' as const,username,password}
}
export const mysqlText:ConnectionTextImporter={example:'mysql -h dbhost -P3306 -u app -p database',parse:t=>result('mysql',/^jdbc:mysql:\/\//i.test(t)?uri(t.slice(5),'mysql'):/^mysql:\/\//i.test(t)?uri(t,'mysql'):cli(t,'mysql'))}
export const redisText:ConnectionTextImporter={example:'redis-cli -h dbhost -p6379 -n0',parse:t=>result('redis',/^rediss?:\/\//i.test(t)?uri(t,'redis'):cli(t,'redis'))}
export const oracleText:ConnectionTextImporter={example:'sqlplus app@//dbhost:1521/service',parse:t=>result('oracle',oracle(t))}
export const obText:ConnectionTextImporter={example:'obclient -h dbhost -P2883 -u app@tenant#cluster -p',parse:t=>result('oceanbase-oracle',parseObclientCommand(t))}
export const obMysqlText:ConnectionTextImporter={example:'obclient -h dbhost -P2883 -u app@tenant#cluster -p',parse:t=>result('oceanbase-mysql',parseObclientCommand(t))}

/** PostgreSQL 导入命令只接受 postgres:// 与 postgresql://；查询参数（含 sslmode）不解析，避免静默改变加密语义。 */
function postgresUri(text:string) {
  let u:URL;try{u=new URL(text.replace(/^postgres:\/\//i,'postgresql://'))}catch{throw new Error('导入命令格式不正确。')}
  if(u.protocol!=='postgresql:')throw new Error('输入与当前数据源不匹配。')
  if(u.search||u.hash)throw new Error('不支持导入命令中的查询参数或片段。')
  if(!u.hostname)throw new Error('导入命令缺少主机。')
  try{return {host:u.hostname.replace(/^\[|\]$/g,''),port:port(u.port||undefined,5432),username:decodeURIComponent(u.username),password:decodeURIComponent(u.password),database:decodeURIComponent(u.pathname.slice(1))||''}}catch{throw new Error('导入命令端口或编码无效。')}
}
function psql(text:string) {
  const list=tokens(text),exe=(list.shift()||'').split(/[\\/]/).pop()?.replace(/\.exe$/i,'').toLowerCase()
  if(exe!=='psql')throw new Error('输入与当前数据源不匹配。')
  const names:Record<string,string>={h:'host',p:'port',U:'username',d:'database',host:'host',port:'port',username:'username',dbname:'database'}
  const values:Record<string,string>={}
  for(let i=0;i<list.length;i++){const t=list[i]
    if(!t.startsWith('-'))throw new Error('不支持位置参数。')
    const m=t.startsWith('--')?t.match(/^--([^=]+)(?:=(.*))?$/):t.match(/^-([A-Za-z])(.*)$/)
    if(!m||!names[m[1]])throw new Error('包含未支持的连接参数。')
    const key=names[m[1]];if(key in values)throw new Error('连接参数重复。')
    let value=m[2]
    if(value===undefined||(!t.startsWith('--')&&value==='')){value=list[++i];if(value===undefined||value.startsWith('-'))throw new Error('连接参数缺少值。')}
    values[key]=value
  }
  return {host:values.host||'',port:port(values.port,5432),username:values.username||'',password:'',database:values.database||''}
}
export const postgresText:ConnectionTextImporter={example:'psql -h dbhost -p 5432 -U app -d appdb',parse:t=>result('postgresql',/^postgres(?:ql)?:\/\//i.test(t.trim())?postgresUri(t.trim()):psql(t))}
/** SQL Server 服务器地址：host[\instance][,port]，允许 tcp: 前缀；只接受单地址。 */
function sqlServerAddress(value:string) {
  const m=value.replace(/^tcp:/i,'').trim().match(/^(\[[0-9a-fA-F:]+\]|[^\\,]+)(?:\\([^,]+))?(?:,(\d+))?$/)
  if(!m)throw new Error('仅支持单地址 SQL Server 服务器。')
  return {host:m[1].replace(/^\[|\]$/g,''),port:port(m[3],1433),...(m[2]?{instanceName:m[2]}:{})}
}
/** JDBC / ADO.NET 的 key=value; 导入命令：只认影响连接身份的键，未知键直接报错，避免静默丢参数。 */
function sqlServerOptions(text:string,requireServer=true):Partial<ConnectionInput> {
  const values:Record<string,string>={}
  for(const part of text.split(';')) {const item=part.trim();if(!item)continue
    const at=item.indexOf('=');if(at<1)throw new Error('导入命令参数必须是 key=value。')
    const key=item.slice(0,at).trim().toLowerCase().replace(/[\s_-]/g,'');let value=item.slice(at+1).trim()
    if(value.startsWith('{')&&value.endsWith('}'))value=value.slice(1,-1).trim()
    if(key in values)throw new Error('连接参数重复。')
    values[key]=value
  }
  const known=new Set(['server','servername','datasource','address','addr','networkaddress','database','databasename','initialcatalog','user','username','userid','uid','password','pwd','encrypt','trustservercertificate','trustservercert','instancename','integratedsecurity','trustedconnection','authentication','authtype','connecttimeout','commandtimeout','applicationname','applicationintent','multipleresultsets','pooling','maxpoolsize','minpoolsize','packetsize','workstationid'])
  const unknown=Object.keys(values).find(key=>!known.has(key));if(unknown)throw new Error(`不支持的连接参数：${unknown}`)
  const pick=(...keys:string[])=>{for(const key of keys)if(values[key])return values[key];return undefined}
  const flag=(value:string,name:string)=>{const normalized=value.toLowerCase();if(['true','yes','1','mandatory','strict'].includes(normalized))return true;if(['false','no','0','optional'].includes(normalized))return false;throw new Error(`${name} 取值无效。`)}
  if(['true','yes','sspi'].includes((values.integratedsecurity??values.trustedconnection??'').toLowerCase()))throw new Error('不支持 Windows 集成认证。')
  if(pick('authentication','authtype'))throw new Error('不支持该认证方式。')
  const server=pick('server','servername','datasource','address','addr','networkaddress')
  if(requireServer&&!server)throw new Error('导入命令缺少服务器地址。')
  const instance=pick('instancename'),encrypt=pick('encrypt'),trust=pick('trustservercertificate','trustservercert')
  return {...(server?sqlServerAddress(server):{}),...(instance?{instanceName:instance}:{}),database:pick('database','databasename','initialcatalog')??'',username:pick('user','username','userid','uid')??'',password:pick('password','pwd')??'',...(encrypt?{encrypt:flag(encrypt,'encrypt')}:{}),...(trust?{trustServerCertificate:flag(trust,'trustServerCertificate')}:{})}
}
/** sqlcmd 参数切分：保留反斜杠（实例名 host\instance 是合法写法），其余限制与 tokens() 一致。 */
function sqlcmdArgs(text:string):string[] {
  const out:string[]=[];let value='',quote='',active=false
  for(let i=0;i<text.length;i++){const c=text[i]
    if(quote){if(c===quote)quote='';else value+=c;active=true;continue}
    if(c==='"'||c==="'"){quote=c;active=true;continue}
    if(/[;|&<>`$]/.test(c))throw new Error('不支持脚本、变量、管道或重定向。')
    if(/\s/.test(c)){if(active){out.push(value);value='';active=false}}else{value+=c;active=true}
  }
  if(quote)throw new Error('引号未闭合。');if(active)out.push(value);return out
}
/** sqlcmd：-S 服务器、-U 用户名、-P 密码（省略表示交互输入）、-d 数据库；-N/-C 映射加密开关。 */
function sqlcmd(text:string):Partial<ConnectionInput> {
  const list=sqlcmdArgs(text),exe=(list.shift()||'').split(/[\\/]/).pop()?.replace(/\.exe$/i,'').toLowerCase()
  if(exe!=='sqlcmd')throw new Error('输入与当前数据源不匹配。')
  const values:Record<string,string>={};let encrypt:boolean|undefined,trust:boolean|undefined
  for(let i=0;i<list.length;i++) {const t=list[i]
    if(!t.startsWith('-'))throw new Error('不支持位置参数。')
    const m=t.match(/^-([A-Za-z])(.*)$/);if(!m)throw new Error('包含未支持的连接参数。')
    const key=m[1];let value=m[2].replace(/^=/,'')
    if(key==='E')throw new Error('不支持 Windows 集成认证。')
    if(key==='N'){encrypt=true;continue}
    if(key==='C'){trust=true;continue}
    if(!['S','U','P','d','l','t'].includes(key))throw new Error('包含未支持的连接参数。')
    if(key==='l'||key==='t'){if(!value)i++;continue}
    if(key in values)throw new Error('连接参数重复。')
    if(!value){const next=list[i+1];if(key==='P'&&(next===undefined||next.startsWith('-')))value='';else{value=list[++i]??'';if(!value)throw new Error('连接参数缺少值。')}}
    values[key]=value
  }
  if(!values.S)throw new Error('缺少服务器地址（-S）。')
  return {...sqlServerAddress(values.S),username:values.U??'',password:values.P??'',database:values.d??'',...(encrypt!==undefined?{encrypt}:{}),...(trust!==undefined?{trustServerCertificate:trust}:{})}
}
function sqlServer(text:string):Partial<ConnectionInput> {
  const trimmed=text.trim()
  if(/^jdbc:sqlserver:\/\//i.test(trimmed)) {
    const body=trimmed.slice('jdbc:sqlserver://'.length),cut=body.indexOf(';')
    const authority=(cut<0?body:body.slice(0,cut)).replace(/\/$/,''),props=cut<0?'':body.slice(cut+1)
    const m=authority.match(/^(\[[0-9a-fA-F:]+\]|[A-Za-z0-9._-]+)(?::(\d+))?$/)
    if(!m)throw new Error('仅支持单地址 SQL Server 的导入命令。')
    return {...sqlServerOptions(props,false),host:m[1].replace(/^\[|\]$/g,''),port:port(m[2],1433)}
  }
  if(/^(server|data source|address|addr|network address)\s*=/i.test(trimmed))return sqlServerOptions(trimmed)
  return sqlcmd(trimmed)
}
export const sqlserverText:ConnectionTextImporter={example:'sqlcmd -S dbhost,1433 -U sa -P secret -d master',parse:t=>result('sqlserver',sqlServer(t))}
type CommandSettings=Omit<ConnectionInput,'password'|'rememberPassword'|'useSavedPassword'>
/** 命令行取值：含空白、引号或脚本字符时用单引号包裹，转义方式与 tokens() 保持一致。 */
function arg(value:string):string{return /^[\w.:@#%+\-[\]/]+$/u.test(value)?value:`'${value.replace(/'/g,"'\\''")}'`}
function mysqlCommand(s:CommandSettings):string|undefined {
  // 命令行语法无法表达 TLS，降级复制会静默丢掉加密，宁可不提供命令。
  if(s.tls)return undefined
  return `mysql -h ${arg(s.host)} -P${s.port} -u ${arg(s.username)} -p${s.database?` -D ${arg(s.database)}`:''}`
}
function redisCommand(s:CommandSettings):string|undefined {
  // 哨兵/集群要靠 Master 名或节点列表，单条命令无法完整表达。
  if(s.redisMode&&s.redisMode!=='standalone')return undefined
  return `redis-cli${s.tls?' --tls':''} -h ${arg(s.host)} -p ${s.port} -n ${arg(s.database||'0')}`
}
function oracleCommand(s:CommandSettings):string|undefined {
  if(s.tls)return undefined
  const host=s.host.includes(':')?`[${s.host}]`:s.host
  // SID 只能借 JDBC 串表达；sqlplus 语法里的 SID 形式解析器并不接受。
  return s.oracleMode==='sid'
    ? `jdbc:oracle:thin:@${host}:${s.port}:${s.database}`
    : `sqlplus ${arg(s.username)}@//${host}:${s.port}/${s.database}`
}
function obCommand(s:CommandSettings):string|undefined {
  if(s.tls||!s.tenant)return undefined
  const identity=`${s.username}@${s.tenant}${s.cluster?`#${s.cluster}`:''}`
  return `obclient -h ${arg(s.host)} -P${s.port} -u ${arg(identity)} -p${s.database?` -D ${arg(s.database)}`:''}`
}
function obMysqlCommand(s:CommandSettings):string|undefined {
  if(s.tls||!s.tenant)return undefined
  const identity=`${s.username}@${s.tenant}${s.cluster?`#${s.cluster}`:''}`
  return `obclient -h ${arg(s.host)} -P${s.port} -u ${arg(identity)} -p${s.database?` -D ${arg(s.database)}`:''}`
}
/** 复制出去的命令必须能被本文件的解析器读回同一目标，否则视为无法表达。 */
function roundTrips(text:string,s:CommandSettings):boolean {
  const importer=s.dialect==='mysql'?mysqlText:s.dialect==='oceanbase-mysql'?obMysqlText:s.dialect==='redis'?redisText:s.dialect==='oracle'?oracleText:obText
  try {
    const fields=importer.parse(text).fields
    if(fields.host!==s.host||fields.port!==s.port)return false
    if(s.dialect==='redis')return (fields.database||'0')===(s.database||'0')&&!!fields.tls===!!s.tls
    if(s.dialect==='oracle')return fields.database===s.database&&(s.oracleMode==='sid'||fields.username===s.username)
    if(s.dialect==='oceanbase-oracle'||s.dialect==='oceanbase-mysql')return fields.username===s.username&&fields.tenant===s.tenant&&(fields.cluster||'')===(s.cluster||'')&&(fields.database||'')===(s.database||'')
    return fields.username===s.username&&(fields.database||'')===(s.database||'')
  } catch { return false }
}
/** 把已保存的连接设置还原成可解析的连接命令；无法完整表达时返回 undefined，不复制降级命令。 */
export function formatConnectionText(settings:SourceConnectionSettings):string|undefined {
  if(settings.dialect==='kafka')return undefined
  const s=settings
  const text=s.dialect==='mysql'?mysqlCommand(s):s.dialect==='oceanbase-mysql'?obMysqlCommand(s):s.dialect==='redis'?redisCommand(s):s.dialect==='oracle'?oracleCommand(s):s.dialect==='oceanbase-oracle'?obCommand(s):undefined
  return text&&roundTrips(text,s)?text:undefined
}
export function applyConnectionText(current:SourceConnectionInput,base:SourceConnectionInput,parsed:ImportResult):SourceConnectionInput {
  if(current.dialect!==parsed.dialect||base.dialect!==parsed.dialect)throw new Error('输入与当前数据源不匹配。')
  const fields:Record<string,unknown>={};for(const key of ['host','port','username','password','database','tenant','cluster','oracleMode','redisMode','tls','caPem','sentinelMaster','instanceName','encrypt','trustServerCertificate'])if(key in parsed.fields)fields[key]=(parsed.fields as Record<string,unknown>)[key]
  return {...base,...fields,resetSavedCa:true,name:current.name,environment:current.environment,rememberPassword:current.rememberPassword,...(current.dialect==='oracle'?{oracleDriverMode:current.oracleDriverMode,oracleClientPath:current.oracleClientPath}:{})} as SourceConnectionInput
}
