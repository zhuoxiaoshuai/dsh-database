/** Parse data only; never invoke a shell or a remote service. */
export function parseObclientCommand(command: string) {
  if(/`|\$\(|[\r\n]/.test(command))throw new Error('不支持命令替换或多行脚本。')
  if(command.length>16384)throw new Error('连接命令过长。')
  const tokens:string[]=[];let value='',quote='',started=false
  for(let i=0;i<command.length;i++) {
    const c=command[i]
    if(quote){if(c===quote)quote='';else value+=c;started=true;continue}
    if(c==='\\'&&i+1<command.length){value+=command[++i];started=true;continue}
    if(c===String.fromCharCode(39)||c==='"'){quote=c;started=true;continue}
    if(/[;|&<>`$\r\n]/.test(c))throw new Error('仅支持单条连接命令，不支持脚本、变量或重定向。')
    if(/\s/.test(c)){if(started){tokens.push(value);value='';started=false}}else{value+=c;started=true}
  }
  if(quote)throw new Error('命令引号未闭合。')
  if(started)tokens.push(value)
  const exe=(tokens.shift()||'').split(/[\\/]/).pop()?.replace(/\.exe$/i,'').toLowerCase()
  if(exe!=='obclient'&&exe!=='mysql')throw new Error('请输入 obclient 或 mysql 连接命令。')
  const values:Record<string,string>={};const names:Record<string,string>={h:'host',P:'port',u:'user',p:'password',D:'database',host:'host',port:'port',user:'user',password:'password',database:'database'}
  for(let i=0;i<tokens.length;i++){
    const token=tokens[i];if(token==='-A'||token==='--no-auto-rehash')continue
    const match=token.startsWith('--')?token.match(/^--([^=]+)(?:=(.*))?$/):token.match(/^-([hPupD])(.*)$/)
    if(!match||!names[match[1]])throw new Error('连接命令包含不支持的参数。')
    const key=names[match[1]];if(key in values)throw new Error('连接参数重复，请保留一项。')
    let v=match[2]
    if(key==='password'&&(v===undefined||v==='')&&!token.includes('=')){v=''}
    else if(v===undefined||(!token.startsWith('--')&&v==='')){v=tokens[++i];if(v===undefined||v.startsWith('-'))throw new Error('连接参数缺少值。')}
    values[key]=v!
  }
  const identity=(values.user||'').match(/^([^@#]+)@([^@#]+)(?:#([^@#]+))?$/)
  if(!identity||!values.host)throw new Error('命令须包含主机及 用户名@租户[#集群]。')
  const port=values.port===undefined?2881:Number(values.port)
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error('端口无效。')
  return {host:values.host,port,username:identity[1],tenant:identity[2],cluster:identity[3]||'',password:values.password||'',database:values.database||''}
}
