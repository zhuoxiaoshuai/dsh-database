import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {EventEmitter} from 'node:events'
import {mkdir, readFile, writeFile, mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {build} from 'esbuild'
import {ConnectionService} from '../src/host/connection-service.ts'
import {ExecutionStore} from '../src/host/execution-store.ts'
import {connectionApi} from '../src/host/connection-api.ts'
import { memoryPasswordProtector } from '../test/support/memory-password-protector.ts'
import { waitForCondition } from '../test/support/wait-for.mjs'

// Actual workbench, HTTP handlers and lifecycle service; only database handshakes are controlled.
const outdir = resolve('artifacts/ui/connection-isolation')
await mkdir(outdir, {recursive:true})
await build({stdin:{resolveDir:resolve('.'),sourcefile:'connection-isolation.tsx',loader:'tsx',contents:`
  import React, {useState} from 'react'
  import {createRoot} from 'react-dom/client'
  import {DatabaseWorkspace} from './src/client/workspace/shell/database-workspace.tsx'
  import {WorkspaceErrorBoundary} from './src/client/workspace/parts/feedback/workspace-boundary.tsx'
  import {databaseCss} from './src/client/style-css.ts'
  document.head.appendChild(Object.assign(document.createElement('style'), {textContent:databaseCss}))
  function Broken() { throw new Error('controlled render failure') }
  function App() {const [active,setActive] = useState(''); const [owner,setOwner] = useState('fixture'); const [broken,setBroken] = useState(false); const [reset,setReset] = useState(0); return <><button onClick={()=>setOwner('fixture')}>对话 A</button><button onClick={()=>setOwner('other')}>对话 B</button><button onClick={()=>setBroken(true)}>破坏工作区</button><button onClick={()=>{setBroken(false);setReset(value=>value+1)}}>恢复工作台</button><output id="active">{active}</output><div style={{height:760}}><WorkspaceErrorBoundary resetKey={owner+':'+reset}>{broken ? <Broken/> : <DatabaseWorkspace conversationId={owner} preview onActive={setActive}/>}</WorkspaceErrorBoundary></div></>}
  createRoot(document.getElementById('app')).render(<App/>)
`},bundle:true,format:'esm',outdir,entryNames:'fixture'})
await writeFile(join(outdir,'index.html'), '<!doctype html><meta charset="utf-8"><div id="app"></div><script type="module" src="/fixture.js"></script>')
const directory = await mkdtemp(join(tmpdir(),'dsh-connection-ui-'))
const workers = [], gates = new Map(), dispatched = [], moves = [], workspaceWrites = []
let releaseMove, moveGate, staleMove = false, trackMoves = false
class FixtureWorker extends EventEmitter {
  terminated = false
  postMessage(message) {
    if (message.cancel) {this.emit('message',{requestId:message.requestId,cancelled:true,error:'读取已取消。'}); return}
    if (!message.requestId) {
      this.name = message.input.name
      const reply = () => this.emit('message', {ready:true,result:{version:'controlled-fixture',database:'0',databases:['0'],elapsedMs:1}})
      if (this.name.startsWith('slow')) gates.set(this.name,reply)
      else if (this.name === 'failed') queueMicrotask(() => this.emit('message',{ready:false,error:'WRONGPASS',category:'authentication'}))
      else queueMicrotask(reply)
    } else {
      dispatched.push({name:this.name, action:message.action})
      queueMicrotask(() => this.emit('message',{requestId:message.requestId,health:'ready',result:message.action === 'redis-command' ? {result:{type:'string',value:'PONG'},elapsedMs:1} : {keys:[],items:[],cursor:'0',more:false,elapsedMs:1}}))
    }
  }
  async terminate() {if (!this.terminated) {this.terminated = true; this.emit('exit',0)} return 0}
}
const executions = new ExecutionStore(directory)
const service = new ConnectionService(() => true,directory,undefined,memoryPasswordProtector,executions,undefined,() => {const worker = new FixtureWorker(); workers.push(worker); return worker})
let staleSnapshot
const server = createServer(async (request,response) => {
  try {
    if (request.url.startsWith('/fixture-release/')) {gates.get(decodeURIComponent(request.url.split('/').at(-1)))?.(); response.end('{}'); return}
    if (request.url === '/fixture-release-move') {releaseMove?.(); response.end('{}'); return}
    if (request.url.startsWith('/api/database/connections')) {
      if (request.method === 'GET' && staleSnapshot) {response.setHeader('Content-Type','application/json'); response.end(JSON.stringify(staleSnapshot)); staleSnapshot = undefined; return}
      await connectionApi(service,executions,new URL(request.url,'http://127.0.0.1').searchParams.get('conversationId') || 'fixture',request,response); return
    }
    const name = request.url === '/fixture.js' ? 'fixture.js' : 'index.html'
    response.setHeader('Content-Type',name.endsWith('.js') ? 'text/javascript' : 'text/html')
    response.end(await readFile(join(outdir,name)))
  } catch (error) {response.statusCode = 500; response.end(JSON.stringify({error:error.message}))}
})
await new Promise(ok => server.listen(0,'127.0.0.1',ok))
const browser = await launchBrowser({headless:true})
const page = await browser.newPage({viewport:{width:1440,height:900}})
page.setDefaultTimeout(7000)
const errors = []; page.on('pageerror',error => errors.push(error.message))
await page.route('**/api/database/connections?*', async route => {
  const body = route.request().postDataJSON()
  if (body?.action) workspaceWrites.push({action:body.action,input:body.input,folderId:body.folderId})
  if (trackMoves && body?.action === 'connection-move') {
    moves.push(body.input)
    if (staleMove) {
      const current = service.snapshot()
      service.organizeWorkspace({folders:current.folders,connections:current.connections.map(item => ({id:item.id,folderId:item.folderId}))})
    }
    if (moves.length === 1) await moveGate
  }
  await route.continue()
})
const row = name => page.locator('.db-tree-conn-row:visible').filter({has:page.locator('.db-tree-label',{hasText:new RegExp('^'+name+'$')})})
const fillConnectForm = async name => {
  const dialog = page.getByRole('dialog',{name:'新建数据库连接'})
  await dialog.locator('.db-connection-pick-item[title="Redis"]').click()
  await dialog.getByLabel('连接名称 · 可选').fill(name)
  await dialog.getByLabel('主机地址').fill('127.0.0.1')
  await dialog.getByLabel('权限',{exact:true}).selectOption('sit')
  await dialog.getByRole('button',{name:'连接',exact:true}).click()
}
const connectForm = async name => {
  await fillConnectForm(name)
  await page.getByRole('dialog',{name:'新建数据库连接'}).waitFor({state:'hidden'})
  await row(name).waitFor()
}
const add = async name => {
  const button = page.getByRole('button',{name:'新建连接',exact:true})
  if (await button.count()) await button.click(); else await page.getByRole('button',{name:'添加连接',exact:true}).click()
  await connectForm(name)
}
const release = name => page.evaluate(name => fetch('/fixture-release/'+name),name)
try {
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await add('slow-a')
  assert.equal(service.list()[0].lifecycle.status,'running')
  const a = service.list().find(row => row.name === 'slow-a')
  await page.evaluate(id => { window.initialNode = document.querySelector(`[data-connection-id="${id}"]`) },a.id)
  await add('fast-b')
  await page.locator('.db-tree-conn-row.is-live:visible').filter({has:page.locator('.db-tree-label',{hasText:/^fast-b$/})}).waitFor()
  assert.equal(await page.evaluate(id => document.querySelector(`[data-connection-id="${id}"]`) === window.initialNode,a.id),true,'fast-b success must not remove or remount slow-a')
  await row('fast-b').getByText('fast-b',{exact:true}).click()
  const b = service.list().find(row => row.name === 'fast-b')
  await page.waitForFunction(id => document.getElementById('active').textContent === id,b.id)
  await page.getByText('没有匹配的 Key。',{exact:true}).waitFor()
  assert.ok(dispatched.some(item => item.name === 'fast-b' && item.action === 'redis-scan'))
  await release('slow-a')
  await page.locator('.db-tree-conn-row.is-live:visible').filter({has:page.locator('.db-tree-label',{hasText:/^slow-a$/})}).waitFor()
  assert.equal(await page.locator('#active').textContent(),b.id,'late A cannot steal selection from B')
  await page.getByLabel('新建文件夹').click()
  await page.getByLabel('文件夹名称').fill('隔离组')
  await page.getByLabel('文件夹名称').press('Enter')
  const group = page.locator('[data-tree-kind="folder"]').filter({has:page.locator(':scope > .db-tree-branch > .db-tree-row > .db-tree-label',{hasText:/^隔离组$/})})
  await group.waitFor()
  const groupRow = group.locator(':scope > .db-tree-branch > .db-tree-row')
  const groupId = await group.getAttribute('data-tree-id')
  const unrelatedBefore = structuredClone(service.list().find(item => item.id === b.id))
  const folderWriteStart = workspaceWrites.length
  await groupRow.hover()
  await groupRow.getByRole('button',{name:'在 隔离组 中新建'}).click()
  await page.getByRole('menuitem',{name:'新建子连接'}).click()
  await connectForm('folder-child')
  await waitForCondition(() => service.list().find(item => item.name === 'folder-child')?.folderId === groupId,{timeoutMs:7000,message:'new connection was not placed in its folder'})
  const placementWrites = workspaceWrites.slice(folderWriteStart).filter(item => item.action === 'connection-move' || item.action === 'organize')
  assert.deepEqual(placementWrites, [], 'new connection must be written into its folder directly without a follow-up move')
  const startWrite = workspaceWrites.slice(folderWriteStart).find(item => item.action === 'connection-start')
  assert.equal(startWrite?.folderId,groupId,'folder id must travel with connection-start')
  assert.deepEqual(service.list().find(item => item.id === b.id),unrelatedBefore,'folder placement leaves unrelated rows unchanged')
  assert.equal(await page.getByLabel('折叠 隔离组').getAttribute('aria-expanded'),'true','folder placement preserves expansion')
  // 慢连接：握手未完成（界面仍停留表单且行已出现在树里）时，也必须从头到尾只在目标文件夹内，不得先在根目录露头。
  const slowFolderStart = workspaceWrites.length
  await groupRow.hover()
  await groupRow.getByRole('button',{name:'在 隔离组 中新建'}).click()
  await page.getByRole('menuitem',{name:'新建子连接'}).click()
  await page.evaluate(() => {
    window.__slowRootFlash = []
    const sample = () => {
      const roots = [...document.querySelectorAll('.db-object-tree.db-conn-tree > [data-tree-kind="connection"] .db-tree-label')]
      if (roots.some(el => el.textContent === 'slow-folder-child') && window.__slowRootFlash.length === 0) window.__slowRootFlash.push('root')
    }
    window.__slowRootFlashObserver = new MutationObserver(sample)
    window.__slowRootFlashObserver.observe(document.getElementById('app') || document.body, {subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','style','hidden']})
    window.__slowRootFlashTimer = setInterval(sample, 16)
    sample()
  })
  await fillConnectForm('slow-folder-child')
  const slowInFolder = group.locator('[data-tree-kind="connection"] .db-tree-label',{hasText:/^slow-folder-child$/})
  await slowInFolder.waitFor({timeout:8000})
  const rootSlow = page.locator('.db-object-tree.db-conn-tree > [data-tree-kind="connection"] .db-tree-label',{hasText:/^slow-folder-child$/})
  assert.equal(await rootSlow.count(),0,'pending connection has no root row')
  await waitForCondition(() => gates.has('slow-folder-child'),{timeoutMs:7000,message:'slow worker was not started'})
  await release('slow-folder-child')
  await page.getByRole('dialog',{name:'新建数据库连接'}).waitFor({state:'hidden'})
  await waitForCondition(() => service.list().find(item => item.name === 'slow-folder-child')?.live === true,{timeoutMs:7000,message:'slow folder child did not connect'})
  await waitForCondition(() => service.list().find(item => item.name === 'slow-folder-child')?.folderId === groupId,{timeoutMs:7000,message:'slow new connection was not placed in its folder'})
  assert.deepEqual(workspaceWrites.slice(slowFolderStart).filter(item => item.action === 'connection-move' || item.action === 'organize'),[],'slow new connection also skips follow-up move')
  const slowRootFlash = await page.evaluate(() => { clearInterval(window.__slowRootFlashTimer); window.__slowRootFlashObserver.disconnect(); return window.__slowRootFlash })
  assert.deepEqual(slowRootFlash,[],'pending connection inside a folder must never render at root')
  assert.equal(await page.locator('.db-object-tree.db-conn-tree > [data-tree-kind="connection"] .db-tree-label',{hasText:/^slow-folder-child$/}).count(),0,'connected row stays inside folder only')
  await waitForCondition(async () => await slowInFolder.count() > 0 && await slowInFolder.first().isVisible(),{timeoutMs:7000,message:'slow row is not visible inside folder'})
  moveGate = new Promise(resolve => { releaseMove = resolve })
  trackMoves = true
  await row('slow-a').hover()
  await row('slow-a').getByRole('button',{name:'更多 slow-a 操作'}).click()
  await page.getByRole('menuitem',{name:'移动到文件夹',exact:true}).click()
  const moveDialog = page.getByRole('dialog',{name:'移动到文件夹',exact:true})
  await moveDialog.getByRole('radio',{name:'隔离组',exact:true}).check()
  await moveDialog.getByRole('button',{name:'移动',exact:true}).click()
  await waitForCondition(() => moves.length === 1,{timeoutMs:7000,message:'single move was not dispatched'})
  assert.deepEqual(Object.keys(moves[0]).sort(), ['beforeId','folderId','id','revision'])
  assert.equal(moves[0].id,a.id)
  assert.equal(moves[0].folderId,groupId)
  assert.equal('connections' in moves[0] || 'folders' in moves[0],false)
  await row('fast-b').hover()
  await row('fast-b').getByRole('button',{name:'更多 fast-b 操作'}).click()
  await page.getByRole('menuitem',{name:'编辑',exact:true}).waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('#active').textContent(),b.id,'moving A cannot activate B or reset selection')
  assert.equal(await page.getByLabel('折叠 隔离组').getAttribute('aria-expanded'),'true','single move preserves folder expansion')
  await page.evaluate(() => fetch('/fixture-release-move'))
  await waitForCondition(() => service.list().find(item => item.id === a.id)?.folderId === groupId,{timeoutMs:7000,message:'single move did not commit'})
  assert.deepEqual(service.list().find(item => item.id === b.id),unrelatedBefore,'single move leaves B unchanged')
  staleMove = true
  await row('slow-a').hover()
  await row('slow-a').getByRole('button',{name:'更多 slow-a 操作'}).click()
  await page.getByRole('menuitem',{name:'移动到文件夹',exact:true}).click()
  await moveDialog.getByRole('radio',{name:'根目录',exact:true}).check()
  await moveDialog.getByRole('button',{name:'移动',exact:true}).click()
  await waitForCondition(() => moves.length === 2,{timeoutMs:7000,message:'stale move was not dispatched'})
  await page.getByText('连接树已变化，请刷新后重试。',{exact:true}).waitFor()
  assert.equal(service.list().find(item => item.id === a.id).folderId,groupId,'stale move keeps authoritative placement')
  assert.deepEqual(service.list().find(item => item.id === b.id),unrelatedBefore,'stale recovery leaves B unchanged')
  const deleteUnrelatedBefore = structuredClone(service.list().find(item => item.id === b.id))
  const retainedNode = await row('fast-b').elementHandle()
  await row('folder-child').hover()
  await row('folder-child').getByRole('button',{name:'更多 folder-child 操作'}).click()
  await page.getByRole('menuitem',{name:'删除',exact:true}).click()
  await page.getByRole('button',{name:'删除连接',exact:true}).click()
  await row('folder-child').waitFor({state:'detached'})
  assert.equal(service.list().some(item => item.name === 'folder-child'),false)
  assert.equal(await page.evaluate(node => document.contains(node),retainedNode),true,'delete keeps unrelated tree nodes mounted')
  assert.deepEqual(service.list().find(item => item.id === b.id),deleteUnrelatedBefore,'delete leaves B unchanged')
  assert.equal(await page.locator('#active').textContent(),b.id,'delete cannot reset the active connection')
  await page.unroute('**/api/database/connections?*')
  await add('slow-cancel')
  assert.equal(await row('slow-cancel').getByRole('button',{name:'取消连接 slow-cancel',exact:true}).isVisible(),true,'取消常驻：不悬停也可见')
  await row('slow-cancel').getByRole('button',{name:'取消连接 slow-cancel',exact:true}).click()
  await row('slow-cancel').locator('.is-off').waitFor()
  await release('slow-cancel')
  assert.equal(service.list().find(row => row.name === 'slow-cancel').lifecycle.status,'cancelled')
  assert.equal(service.list().find(row => row.name === 'slow-cancel').live,false)
  assert.equal(await page.locator('#active').textContent(),b.id)
  await page.route('**/api/database/connections?*', async route => {
    const input = route.request().postDataJSON()
    if (input?.action === 'connection-start' && input.input?.name === 'slow-receipt') {await route.fetch(); await route.abort('failed')}
    else await route.continue()
  })
  await add('slow-receipt')
  assert.equal(workers.filter(worker => worker.name === 'slow-receipt').length,1,'lost receipt must be reconciled without another start')
  await page.unroute('**/api/database/connections?*')
  await row('slow-receipt').getByRole('button',{name:'取消连接 slow-receipt',exact:true}).click()
  await row('fast-b').getByRole('button',{name:'更多 fast-b 操作'}).click()
  await page.getByRole('menuitem',{name:'编辑',exact:true}).click()
  const editing = page.getByRole('dialog',{name:'编辑数据库连接'})
  await editing.getByLabel('连接名称 · 可选').fill('slow-update')
  await editing.getByRole('button',{name:'保存并重连',exact:true}).click()
  await editing.waitFor({state:'hidden'})
  await row('fast-b').getByRole('button',{name:'取消连接 fast-b',exact:true}).click()
  await release('slow-update')
  assert.equal(service.list().find(row => row.id === b.id).generation,b.generation)
  assert.equal(service.list().find(row => row.id === b.id).live,true)
  await add('failed')
  await row('failed').getByRole('img',{name:/^连接失败/}).waitFor()
  await row('failed').hover()
  await row('failed').getByRole('button',{name:'更多 failed 操作'}).click()
  await page.getByRole('menuitem',{name:'编辑',exact:true}).click()
  await page.getByRole('dialog',{name:'编辑数据库连接'}).waitFor()
  await page.getByRole('button',{name:'关闭连接窗口'}).click()
  staleSnapshot = {...service.snapshot(),revision:0,connections:[]}
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.waitForTimeout(150)
  assert.equal(await row('fast-b').count(),1,'an old snapshot cannot erase current rows')
  await row('fast-b').getByText('fast-b',{exact:true}).click()
  // 连接与激活态不再按会话隔离：切换对话仍共享同一个 lastActiveId。
  service.activate(b.id)
  await page.getByRole('button',{name:'对话 B',exact:true}).click()
  await page.waitForFunction(id => document.getElementById('active').textContent === id,b.id)
  await page.getByRole('button',{name:'对话 A',exact:true}).click()
  await page.waitForFunction(id => document.getElementById('active').textContent === id,b.id)
  assert.equal(service.snapshot().lastActiveId,b.id,'连接激活态跨对话共享')
  await row('fast-b').getByRole('button',{name:'更多 fast-b 操作'}).click()
  await page.getByRole('menuitem',{name:'断开',exact:true}).click()
  await page.getByRole('button',{name:'断开共享连接',exact:true}).click()
  await row('fast-b').locator('.is-off').waitFor()
  assert.equal(service.list().find(row => row.id === b.id).desiredState,'offline')
  for (const [index, resource, label] of [[1,'catalog','目录恢复中'],[2,'query','查询资源恢复中'],[3,undefined,'连接重建中']]) {
    const snapshot = service.snapshot()
    staleSnapshot = {...snapshot, revision:snapshot.revision+index, connections:snapshot.connections.map(item=>item.id!==a.id ? item : {
      ...item, live:!!resource, health:resource?'degraded':'offline',
      generation:resource?item.generation:undefined,
      resources:resource?[{id:resource,epoch:index,state:'degraded',category:'network'}]:[],
      lifecycle:{operationId:'recovery-'+index,kind:'recover',status:'running'},
    })}
    await row('slow-a').locator('[aria-label="'+label+'"]').waitFor()
  }
  await row('slow-a').getByRole('button',{name:'停止自动恢复 slow-a',exact:true}).click()
  await row('slow-a').getByRole('img',{name:'自动恢复已暂停',exact:true}).waitFor()
  assert.equal(service.state(a.id).connection.recoveryPaused,true)
  assert.equal(await page.locator('#active').textContent(),b.id,'pausing recovery cannot reset selection')
  await row('slow-a').hover()
  await row('slow-a').getByRole('button',{name:'更多 slow-a 操作'}).click()
  await page.getByRole('menuitem',{name:'继续自动恢复',exact:true}).click()
  await waitForCondition(() => service.state(a.id).connection.recoveryPaused === false,{timeoutMs:7000,message:'recovery was not resumed'})
  assert.equal(await page.locator('#active').textContent(),b.id,'resuming recovery cannot reset selection')
  await page.getByRole('button',{name:'破坏工作区',exact:true}).click()
  await page.getByText('数据库工作台渲染失败：controlled render failure',{exact:true}).waitFor()
  assert.equal(await page.locator('#active').textContent(),b.id,'render failure remains inside the database pane')
  await page.getByRole('button',{name:'恢复工作台',exact:true}).click()
  await row('fast-b').waitFor()
  await page.waitForFunction(id => document.getElementById('active').textContent === id,b.id)
  assert.deepEqual(errors.filter(message => !message.includes('controlled render failure')),[])
  await page.screenshot({path:join(outdir,'workbench.png')})
  await writeFile(join(outdir,'acceptance.json'),JSON.stringify({scope:'controlled real workbench + HTTP + Host, simulated database Workers',passed:['background form closes','A and B handshakes overlap','B independently reads','connection success keeps unrelated row mounted','late A preserves B selection','new connection folder placement submits only node delta','single move submits only node delta','other node menu works during move','move preserves expansion and active connection','stale move reloads without changing unrelated rows','delete keeps unrelated rows mounted and selection stable','recovery pause and resume stay scoped','cancel ignores late success','lost receipt reconciled without redispatch','cancelled update preserves login','failed profile editable','stale snapshot rejected','independent disconnect','conversation switching shares one active connection','three recovery labels reflect the failing scope','render failure contained and recoverable'],liveDatabase:'NOT_RUN',installedDesktop:'NOT_RUN'},null,2))
  console.log('PASS: 22 controlled connection isolation browser checks')
} finally {
  await page.close(); await browser.close(); await service.dispose(); executions.dispose(); server.closeAllConnections(); await new Promise(ok => server.close(ok)); await rm(directory,{recursive:true,force:true})
}
