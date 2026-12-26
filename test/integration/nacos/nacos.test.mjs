import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { NacosService } from '../../../src/host/nacos-service.ts'
import { applyPublicEdits, protectedConfig, aiProjection } from '../../../src/host/data-sources/nacos/config-protection.mjs'
import { NacosHttpClient } from '../../../src/host/data-sources/nacos/http-client.mjs'
import { createRequestScope } from '../../../src/client/workspace/parts/request-scope.ts'
import { createServer } from 'node:http'
import { Worker } from 'node:worker_threads'
import { nacosEndpoint } from '../../../src/shared/data-sources/nacos-endpoints.mjs'
import { nacosModule } from '../../../src/host/data-sources/nacos/module.ts'
import { canReuseSavedLogin, connectionFingerprint, passwordRequired, validateConnection } from '../../../src/shared/connection-input.ts'

// ---- nacos-service.test.mjs ----
{
const hash = text => createHash('md5').update(text).digest('hex')
const connection = {id:'c',generation:'g',name:'Nacos',dialect:'nacos',environment:'sit',live:true}
const target = {namespaceId:'',group:'G',dataId:'app.yaml'}
const input = {host:'127.0.0.1',port:8848,username:'admin',password:'secret'}
const reply = value => new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}})

test('preview distinguishes CAS updates from best-effort create and delete without changing approval binding', async () => {
  const service = new NacosService()
  const current = {content:'port: 80\n',type:'yaml',md5:'baseline'}
  for (const kind of ['create','update','delete']) {
    let writes = 0
    const send = async (action, _input, _signal, dispatched) => {
      if (action === 'nacos-config') {
        if (kind === 'create') throw Object.assign(Error('missing'), {category:'not-found'})
        return current
      }
      dispatched?.(); writes++; return {saved:true}
    }
    const change = {...target,kind,type:'yaml',content:'port: 81\n',...(kind === 'create' ? {} : {expectedMd5:'baseline'})}
    const preview = await service.request({ owner: 's', connection, action: 'nacos-preview', input: change, actor: 'user' }, send, ()=>{})
    assert.equal(preview.concurrencyProtection,kind === 'update' ? 'cas' : 'best-effort')
    if (kind !== 'update') assert.match(preview.warning,/不具备原子条件保护/)
    assert.equal(writes,0)
    const result = await service.request({ owner: 's', connection, action: 'nacos-write', input: {...change,previewToken:preview.previewToken}, actor: 'user' }, send, ()=>{})
    assert.equal(result.executionStatus,'succeeded')
    assert.equal(result.concurrencyProtection,preview.concurrencyProtection)
    assert.equal(writes,1)
    await assert.rejects(service.request({ owner: 's', connection, action: 'nacos-write', input: {...change,previewToken:preview.previewToken}, actor: 'user' }, send, ()=>{}))
    assert.equal(writes,1)
  }
})

test('readOnly lock refuses Nacos config and instance writes before dispatch', async () => {
  const service = new NacosService()
  let sends = 0
  const send = async () => { sends += 1; return {} }
  const readOnly = {...connection, settings: {readOnly: true}}
  await assert.rejects(
    service.request({ owner: 's', connection: readOnly, action: 'nacos-write',
      input: {...target, kind: 'update', expectedMd5: 'm', previewToken: 't'}, actor: 'user' }, send, () => {}),
    error => /只读锁/.test(error.message) && error.effect === 'none' && error.code === 'POLICY_DENIED',
  )
  await assert.rejects(
    service.request({ owner: 's', connection: readOnly, action: 'nacos-instance-write',
      input: {namespaceId: '', group: 'G', serviceName: 'svc', ip: '1.1.1.1', port: 80, enabled: true}, actor: 'ai' }, send, () => {}),
    /只读锁/,
  )
  assert.equal(sends, 0)
})

test('latest request cancels only its lane; identity invalidates all lanes', () => {
  const scope=createRequestScope('a'),first=scope.latest('detail'),child=scope.latest('child'),next=scope.latest('detail')
  assert.equal(first.signal.aborted,true); assert.equal(scope.isCurrent(child),true); assert.equal(scope.isCurrent(next),true)
  scope.invalidate('b');assert.equal(child.signal.aborted,true);assert.equal(next.signal.aborted,true)
})
test('format-aware public edits preserve secret bytes and reject field deletion, ambiguity, aliases and malformed content', () => {
  const text='password: "abc"\nport: 8080\n'
  assert.equal(applyPublicEdits(text,'yaml',[{oldText:'8080',newText:'9090'}]),'password: "abc"\nport: 9090\n')
  assert.doesNotMatch(protectedConfig(text,'yaml').text,/abc/)
  assert.throws(()=>applyPublicEdits(text,'yaml',[{oldText:'password: "abc"',newText:''}]))
  assert.throws(()=>applyPublicEdits('x: 1\ny: 1','yaml',[{oldText:'1',newText:'2'}]))
  assert.equal(protectedConfig('a: &a 1\nb: *a','yaml').safe,false)
  assert.equal(protectedConfig('{','json').safe,false)
  assert.throws(()=>applyPublicEdits('{"a":1}','json',[{oldText:'1',newText:'1,"token":"x"'}]))
  assert.equal(protectedConfig('password=x\nport=80','properties').text,'[REDACTED]\nport=80')
  assert.equal(aiProjection({metadata:{password:'x'},content:'{"token":"s"}',type:'json'}).metadata.password,'[REDACTED]')
})
test('same service enforces SIT, signed preview, version and exact changes before write', async () => {
  const service=new NacosService();let text='password: abc\nport: 80\n',writes=0
  const send=async(action,request,_signal,dispatched)=>{if(action==='nacos-config')return {content:text,md5:hash(text),type:'yaml'};dispatched?.();writes++;text=request.content;return {saved:true}}
  const change={...target,kind:'update',type:'yaml',expectedMd5:hash(text),edits:[{oldText:'80',newText:'81'}]}
  const preview=await service.request({ owner: 's', connection, action: 'nacos-preview', input: change, actor: 'ai' }, send, ()=>{})
  assert.doesNotMatch(preview.before,/abc/);assert.doesNotMatch(preview.after,/abc/)
  const uatPreview=await service.request({ owner: 's', connection: {...connection,environment:'uat'}, action: 'nacos-preview', input: change, actor: 'ai' }, send, ()=>{})
  assert.doesNotMatch(uatPreview.before,/abc/)
  const pvtPreview=await service.request({ owner: 's', connection: {...connection,environment:'pvt'}, action: 'nacos-preview', input: change, actor: 'ai' }, send, ()=>{})
  assert.doesNotMatch(pvtPreview.before,/abc/)
  await assert.rejects(service.request({ owner: 's', connection: {...connection,environment:'uat'}, action: 'nacos-write', input: {...change,previewToken:uatPreview.previewToken}, actor: 'ai' }, send, ()=>{}),/人工授权/)
  await assert.rejects(service.request({ owner: 'other', connection, action: 'nacos-write', input: {...change,previewToken:preview.previewToken}, actor: 'ai' }, send, ()=>{}),/变化/)
  await assert.rejects(service.request({ owner: 's', connection, action: 'nacos-write', input: {...change,edits:[{oldText:'80',newText:'82'}],previewToken:preview.previewToken}, actor: 'ai' }, send, ()=>{}),/变化/)
  assert.equal(writes,0)
  await service.request({ owner: 's', connection, action: 'nacos-write', input: {...change,previewToken:preview.previewToken}, actor: 'ai' }, send, ()=>{})
  assert.equal(text,'password: abc\nport: 81\n');assert.equal(writes,1)
  await assert.rejects(service.request({ owner: 's', connection, action: 'nacos-write', input: {...change,previewToken:preview.previewToken}, actor: 'ai' }, send, ()=>{}),/版本冲突/)
})
test('human UAT writes are allowed and post-dispatch missing acknowledgement is unknown without replay', async () => {
  const service=new NacosService(),current='a=1',change={...target,kind:'update',type:'properties',expectedMd5:hash(current),content:'a=2'}
  let sends=0
  const send=async(action,_request,_signal,dispatched)=>{if(action==='nacos-config')return {content:current,md5:hash(current),type:'properties'};sends++;dispatched();throw new Error('lost receipt')}
  const preview=await service.request({ owner: 's', connection: {...connection,environment:'uat'}, action: 'nacos-preview', input: change, actor: 'user' }, send, ()=>{})
  await assert.rejects(service.request({ owner: 's', connection: {...connection,environment:'uat'}, action: 'nacos-write', input: {...change,previewToken:preview.previewToken}, actor: 'user' }, send, ()=>{}),e=>e.executionStatus==='unknown')
  assert.equal(sends,1)
})
test('HTTP refresh is coalesced, reads retry once, writes and forbidden reads never retry', async () => {
  let logins=0,reads=0,writes=0
  const client=new NacosHttpClient(input,{fetch:async(url,init)=>{
    if(url.pathname.endsWith('/login')){logins++;await new Promise(r=>setTimeout(r,10));return reply({accessToken:'T'})}
    if(init.method==='POST'){writes++;return new Response('',{status:401})}
    reads++;return url.searchParams.has('accessToken')?reply({code:0,data:{ok:true}}):new Response('',{status:401})
  }})
  await Promise.all([client.request('/v2/cs/config'),client.request('/v2/cs/config')])
  assert.equal(logins,1);assert.equal(reads,4)
  await assert.rejects(client.request('/v2/cs/config',{method:'POST',body:{content:'x'}}),/401/);assert.equal(writes,1)
  const forbidden=new NacosHttpClient(input,{fetch:async()=>new Response('password=secret',{status:403})})
  await assert.rejects(forbidden.request('/v2/cs/config'),e=>e.code==='permission'&&!e.message.includes('secret'))
})
test('HTTP client rejects redirect, oversized body and timeout without exposing raw error content', async () => {
  await assert.rejects(new NacosHttpClient(input,{fetch:async()=>new Response('',{status:302})}).request('/v2/cs/config'),e=>e.code==='redirect')
  await assert.rejects(new NacosHttpClient(input,{fetch:async()=>new Response('x'.repeat(2*1024*1024+1))}).request('/v2/cs/config',{text:true}),e=>e.code==='too-large')
  // AbortSignal.timeout 的定时器是 unref 的：事件循环为空时会被直接丢弃，请求 promise 永不结算，
  // 本文件后续用例全部 cancelledByParent。用一个 ref 定时器保活到超时触发。
  const keepAlive = setTimeout(() => {}, 1000)
  try {
    await assert.rejects(new NacosHttpClient(input,{timeoutMs:10,fetch:(_url,init)=>new Promise((_r,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason)))}).request('/v2/cs/config'),e=>e.code==='timeout')
  } finally { clearTimeout(keepAlive) }
})

test('real 2.4.3 CAS code, empty show-all, expired 403 and unsupported errors are bounded and safe',async()=>{
 await assert.rejects(new NacosHttpClient(input,{fetch:async()=>new Response(JSON.stringify({code:20005,message:'secret'}),{status:500})}).request('/v2/cs/config',{method:'POST',body:{content:'x'}}),e=>e.code==='conflict'&&!e.message.includes('secret'))
 assert.equal(await new NacosHttpClient(input,{fetch:async()=>new Response('')}).request('/v1/cs/configs',{allowMissing:true}),null)
 let logins=0,reads=0;const client=new NacosHttpClient(input,{fetch:async(_url,init)=>{if(init.method==='POST'){logins++;return reply({accessToken:'new'})}reads++;return reads===1?new Response('token expired!',{status:403}):reply({ok:true})}})
 assert.deepEqual(await client.request('/v2/cs/config'),{ok:true});assert.equal(reads,2);assert.equal(logins,1)
 assert.equal(protectedConfig('{"port":1,"port":2}','json').safe,false)
})
test('signed preview expires, binds actor and generation; encrypted deletion stays an authorized operation',async()=>{
 const service=new NacosService(),before={content:'password: s',type:'yaml',md5:'m',encrypted:true},change={...target,kind:'delete',expectedMd5:'m'}
 const send=async(action,_input,_signal,dispatched)=>{if(action==='nacos-config')return before;dispatched?.();return {saved:true}}
 const preview=await service.request({ owner: 's', connection, action: 'nacos-preview', input: change, actor: 'ai' }, send, ()=>{})
 await assert.rejects(service.request({ owner: 's', connection: {...connection,generation:'next'}, action: 'nacos-write', input: {...change,previewToken:preview.previewToken}, actor: 'ai' }, send, ()=>{}),/变化/)
 await assert.rejects(service.request({ owner: 's', connection, action: 'nacos-write', input: {...change,previewToken:preview.previewToken}, actor: 'user' }, send, ()=>{}),/变化/)
 const clock=Date.now;Date.now=()=>clock()+300001;try{await assert.rejects(service.request({ owner: 's', connection, action: 'nacos-write', input: {...change,previewToken:preview.previewToken}, actor: 'ai' }, send, ()=>{}),/过期/)}finally{Date.now=clock}
 assert.equal((await service.request({ owner: 's', connection, action: 'nacos-write', input: {...change,previewToken:preview.previewToken}, actor: 'ai' }, send, ()=>{})).executionStatus,'succeeded')
})


test('cancelled refresh waiter does not abort a concurrent reader login',async()=>{
 const controller=new AbortController();let logins=0,release
 const client=new NacosHttpClient(input,{fetch:async(url)=>{if(url.pathname.endsWith('/login')){logins++;await new Promise(r=>release=r);return reply({accessToken:'T'})}return reply({ok:true})}})
 const cancelled=client.login(controller.signal),other=client.login()
 controller.abort();await assert.rejects(cancelled,e=>e.code==='cancelled');release();await other
 assert.equal(logins,1);assert.deepEqual(await client.request('/v2/cs/config'),{ok:true})
})

test('unknown write consumes its preview in the existing execution ledger without replay',async()=>{
 const {ExecutionStore}=await import('../../../src/host/execution-store.ts')
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path')
 const directory=await mkdtemp(join(tmpdir(),'nacos-replay-')),store=new ExecutionStore(directory),service=new NacosService(store)
 const change={...target,kind:'update',content:'a=2',type:'properties',expectedMd5:hash('a=1')};let sends=0
 const send=async(action,_input,_signal,dispatched)=>{if(action==='nacos-config')return {content:'a=1',type:'properties',md5:hash('a=1')};sends++;dispatched();throw Error('lost receipt')}
 try{const preview=await service.request({ owner: 's', connection, action: 'nacos-preview', input: change, actor: 'user' }, send, ()=>{})
 await assert.rejects(service.request({ owner: 's', connection, action: 'nacos-write', input: {...change,previewToken:preview.previewToken}, actor: 'user' }, send, ()=>{}),e=>e.executionStatus==='unknown')
 await assert.rejects(service.request({ owner: 's', connection, action: 'nacos-write', input: {...change,previewToken:preview.previewToken}, actor: 'user' }, send, ()=>{}),/已执行/)
 assert.equal(sends,1);assert.equal(store.list('s')[0].status,'unknown')
 }finally{await store.dispose();await rm(directory,{recursive:true,force:true})}
})


test('serialized UTF-8 size guard refuses large changes before reads or writes',async()=>{
 const service=new NacosService();let sends=0;const send=async()=>{sends++;return {}}
 await assert.rejects(service.request({ owner: 's', connection, action: 'nacos-preview', input: {...target,kind:'create',type:'yaml',content:'汉'.repeat(180000)}, actor: 'user' }, send, ()=>{}),/512 KiB/)
 assert.equal(sends,0)
 const {nacosModule}=await import('../../../src/host/data-sources/nacos/module.ts')
 await assert.rejects(async()=>nacosModule.connection.validate({name:'n',dialect:'nacos',host:'localhost',port:8848,database:'',username:'',password:'',protocol:'ftp'}),/协议/)
})


test('pre-dispatch version conflicts supply a definite no-write HTTP receipt',async()=>{
 const service=new NacosService();let writes=0
 const send=async(action)=>{if(action==='nacos-config')return {content:'a=1',md5:'new',type:'properties'};writes++}
 await assert.rejects(service.request({ owner: 's', connection, action: 'nacos-write', input: {...target,kind:'update',type:'properties',content:'a=2',expectedMd5:'old',previewToken:'invalid'}, actor: 'user' }, send, ()=>{}),e=>e.effect==='none'&&e.phase==='check')
 assert.equal(writes,0)
 const {connectionBridge}=await import('../../../src/client/connection-bridge.ts')
 const original=globalThis.fetch;globalThis.fetch=async()=>new Response(JSON.stringify({error:'配置版本冲突',effect:'none',phase:'check'}),{status:400})
 try{await assert.rejects(connectionBridge('s',{}).sourceRequest(connection,'nacos-request',{operation:'nacos-write'}),e=>e.effect==='none'&&e.trustedReceipt===true)}finally{globalThis.fetch=original}
})

test('credential values protect their fields while independent nonsecret edits remain available',()=>{
 for(const[type,text]of [['yaml','endpoint: redis://:keep-private@localhost:6379\nport: 80\n'],['json','{"endpoint":"redis://:keep-private@localhost:6379","port":80}'],['properties','endpoint=redis://:keep-private@localhost:6379\nport=80']]){
  assert.doesNotMatch(protectedConfig(text,type).text,/keep-private/)
  assert.match(applyPublicEdits(text,type,[{oldText:'80',newText:'81'}]),/keep-private/)
  assert.throws(()=>applyPublicEdits(text,type,[{oldText:'keep-private',newText:'changed'}]))
 }
 assert.equal(protectedConfig('!!str port: 80','yaml').safe,false)
 assert.equal(protectedConfig('port=80\nport=81','properties').safe,false)
 assert.doesNotMatch(protectedConfig('authorization: Bearer abcdefgh\nport: 80','yaml').text,/abcdefgh/)
})

test('publish checks JSON, YAML and Properties before preview or write and skips text and delete', async () => {
  const service = new NacosService()
  let writes = 0
  const missing = async action => { if (action === 'nacos-config') throw Object.assign(new Error('missing'), {category: 'not-found'}); writes++; return {saved: true} }
  const samples = [['json', '{'], ['json', '{"a":1,"a":2}'], ['yaml', 'password: secret\n['], ['yml', 'password: secret\n['], ['properties', 'key=\\u12']]
  for (const [type, content] of samples) {
    for (const actor of ['user', 'ai']) {
      const change = {...target, kind: 'create', type, content}
      await assert.rejects(service.request({ owner: 's', connection, action: 'nacos-preview', input: change, actor }, missing, () => {}), error => /格式错误/.test(error.message) && !error.message.includes('secret'))
      await assert.rejects(service.request({ owner: 's', connection, action: 'nacos-write', input: {...change, previewToken: 'bad'}, actor }, missing, () => {}), /格式错误/)
    }
  }
  assert.equal(writes, 0)
  const text = await service.request({ owner: 's', connection, action: 'nacos-preview', input: {...target, kind: 'create', type: 'text', content: '{'}, actor: 'user' }, missing, () => {})
  assert.ok(text.previewToken)
  const current = 'not json {'
  const existing = async action => { if (action === 'nacos-config') return {content: current, md5: hash(current), type: 'json'}; writes++; return {saved: true} }
  const deletion = {...target, kind: 'delete', type: 'json', content: '{', expectedMd5: hash(current)}
  const preview = await service.request({ owner: 's', connection, action: 'nacos-preview', input: deletion, actor: 'user' }, existing, () => {})
  assert.ok(preview.previewToken)
  assert.equal(writes, 0)
})
}

// ---- nacos.test.mjs ----
{
const base = { name: '', dialect: 'nacos', host: '127.0.0.1', port: 8848, database: '', oracleMode: 'service', username: '', password: '', environment: 'sit' }

test('Nacos connection allows an empty account and rejects a password without a username', async () => {
  const open = nacosModule.connection.validate(base)
  assert.equal(open.dialect, 'nacos')
  assert.equal(open.port, 8848)
  assert.equal(open.username, '')
  assert.equal(open.password, '')
  assert.equal(open.name, 'Nacos · 127.0.0.1:8848')
  assert.equal(passwordRequired('nacos'), false)
  assert.equal(canReuseSavedLogin({ dialect: 'nacos', hasPassword: false }), true)
  const named = nacosModule.connection.validate({ ...base, database: 'team-a', username: 'nacos', password: 'secret' })
  assert.equal(named.database, 'team-a')
  assert.equal(nacosModule.connection.fingerprint(named), nacosModule.connection.fingerprint({ ...named, password: 'other' }))
  assert.equal(nacosModule.connection.fingerprint(named), nacosModule.connection.fingerprint({ ...named, database: '' }))
  assert.throws(() => nacosModule.connection.validate({ ...base, password: 'secret' }), /请填写用户名/)
  assert.throws(() => validateConnection({ ...base, dialect: 'kafka' }), /请选择 MySQL、Oracle、Redis 或 Nacos/)
  assert.equal('brokers' in nacosModule.connection.validate({ ...base, brokers: ['127.0.0.1:8848'] }), false)
  assert.throws(() => nacosModule.connection.validate({ ...base, database: 'bad\nspace' }), /命名空间无效/)
  const stored = nacosModule.connection.normalizeStoredSettings({ ...open, password: 'x' })
  assert.equal(stored.password, undefined)
  assert.equal(stored.dialect, 'nacos')
  assert.equal(nacosModule.explorer, undefined)
  assert.equal(nacosModule.execution, undefined)
})

test('Nacos endpoint defaults and custom protocol/path are validated', () => {
  assert.equal(nacosEndpoint({host:'nacos.internal',port:8848}), 'http://nacos.internal:8848/nacos')
  assert.equal(nacosEndpoint({host:'[::1]',port:443,protocol:'https',contextPath:'/custom/nacos'}), 'https://[::1]:443/custom/nacos')
  assert.throws(() => nacosEndpoint({host:'http://evil',port:8848}), /主机/)
})

test('Nacos connection fingerprint distinguishes protocol and contextPath', () => {
  const plain = { dialect: 'nacos', host: '127.0.0.1', port: 8848, username: '' }
  const http = connectionFingerprint({ ...plain, protocol: 'http', contextPath: '/nacos' })
  const https = connectionFingerprint({ ...plain, protocol: 'https', contextPath: '/nacos' })
  const custom = connectionFingerprint({ ...plain, protocol: 'http', contextPath: '/nacos-prod' })
  assert.notEqual(http, https)
  assert.notEqual(http, custom)
  assert.notEqual(https, custom)
  assert.equal(http, connectionFingerprint({ ...plain, protocol: 'http', contextPath: '/nacos' }))
  // 缺省时与 connectionExtras 的默认值（http + /nacos）一致。
  assert.equal(http, connectionFingerprint(plain))
})

test('production Nacos HTTP client handles health and login without exposing credentials', async () => {
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method, body: init.body instanceof URLSearchParams ? init.body.toString() : '' })
    if (init.method === 'GET') return { ok: true, status: 200, text: async () => 'OK', json: async () => ({}) }
    return { ok: true, status: 200, text: async () => JSON.stringify({accessToken:'token-1'}), json: async () => ({ accessToken: 'token-1' }) }
  }
  const health = new NacosHttpClient({ host: '127.0.0.1', port: 8848, username: '', password: '', database: 'public' }, { fetch });await health.request('/v1/console/health/liveness',{text:true})
  assert.equal(health.token, '')
  assert.equal(health.input.database, 'public')
  assert.equal(calls[0].method, 'GET')
  assert.equal(calls[0].url, 'http://127.0.0.1:8848/nacos/v1/console/health/liveness')
  const login = new NacosHttpClient({ host: '127.0.0.1', port: 8848, username: 'nacos', password: 'secret' }, { fetch });await login.login()
  assert.equal(login.token, 'token-1')
  assert.equal(calls[1].method, 'POST')
  assert.equal(calls[1].body, 'username=nacos&password=secret')
  assert.equal(calls[1].url.includes('secret'), false)
  const denied = async (_url, init) => ({ ok: false, status: 403, text: async () => `denied secret ${init.body}`, json: async () => ({}) })
  await assert.rejects(new NacosHttpClient({ host: '127.0.0.1', port: 8848, username: 'nacos', password: 'secret' }, { fetch: denied }).login(), error => {
    assert.match(error.message, /登录失败/)
    assert.equal(error.message.includes('secret'), false)
    return true
  })
})

test('production Nacos HTTP client reports timeout without hanging', async t => {
  const fetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
  })
  const armed = []
  const realTimeout = AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal, 'timeout', ms => { armed.push(ms); return realTimeout(ms) })
  const pending = new NacosHttpClient(base, { fetch, timeoutMs: 30 }).request('/v1/console/health/liveness',{text:true})
  assert.deepEqual(armed, [30], '必须按配置的 30 毫秒启动超时')
  // AbortSignal.timeout 的定时器是 unref 的：事件循环为空时会被直接丢弃，
  // 断言就会在超时触发前结束（ERR_TEST_FAILURE: Promise resolution is still pending）。
  const keepAlive = setTimeout(() => {}, 1000)
  try { await assert.rejects(pending, /超时/) } finally { clearTimeout(keepAlive) }
})

function listen(handler) {
  const server = createServer(handler)
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)))
}

function openWorker(input, testOnly = false) {
  const worker = new Worker(new URL('../../../src/host/nacos-worker.mjs', import.meta.url))
  const ready = new Promise((resolve, reject) => {
    const finish = message => (message.ready || message.ok) ? resolve(message) : reject(new Error(message.error || '连接失败。'))
    worker.once('message', finish)
    worker.once('error', reject)
  })
  worker.postMessage({ input, testOnly })
  return { worker, ready }
}

test('Nacos worker health, login and rejected login do not echo the password', async () => {
  let loginBody = ''
  const healthServer = await listen((request, response) => {
    assert.equal(request.method, 'GET')
    assert.equal(request.url, '/nacos/v1/console/health/liveness')
    response.end('OK')
  })
  const healthPort = healthServer.address().port
  const health = openWorker({ ...base, port: healthPort })
  try {
    const message = await health.ready
    assert.equal(message.result.version, '2.4.3 API')
    assert.equal(message.result.database, '')
    assert.equal(JSON.stringify(message).includes('password'), false)
  } finally {
    await health.worker.terminate()
    healthServer.close()
  }

  const loginServer = await listen((request, response) => {
    if (request.method === 'GET') {
      const url = new URL(request.url, 'http://127.0.0.1')
      assert.equal(url.pathname, '/nacos/v1/console/health/liveness')
      assert.equal(url.searchParams.get('accessToken'), 'token-1')
      response.end('OK')
      return
    }
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      loginBody = Buffer.concat(chunks).toString()
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ accessToken: 'token-1' }))
    })
  })
  const login = openWorker({ ...base, port: loginServer.address().port, username: 'nacos', password: 'secret' })
  try {
    const message = await login.ready
    assert.equal(message.result.health, 'ready')
    assert.equal(loginBody, 'username=nacos&password=secret')
    assert.equal(JSON.stringify(message).includes('secret'), false)
    assert.equal(JSON.stringify(message).includes('token-1'), false)
    const checked = new Promise((resolve, reject) => {
      login.worker.once('message', reply => reply.error ? reject(new Error(reply.error)) : resolve(reply))
    })
    login.worker.postMessage({ requestId: 'health', action: 'nacos-health' })
    const reply = await checked
    assert.equal(reply.result.ok, true)
    assert.equal(JSON.stringify(reply).includes('token-1'), false)
  } finally {
    await login.worker.terminate()
    loginServer.close()
  }

  const deniedServer = await listen((_request, response) => {
    response.writeHead(401, { 'content-type': 'text/plain' })
    response.end('bad secret')
  })
  const denied = openWorker({ ...base, port: deniedServer.address().port, username: 'nacos', password: 'secret' })
  try {
    await assert.rejects(denied.ready, error => {
      assert.match(error.message, /登录失败/)
      assert.equal(error.message.includes('secret'), false)
      return true
    })
  } finally {
    await denied.worker.terminate()
    deniedServer.close()
  }
})
}
