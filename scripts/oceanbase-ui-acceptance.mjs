import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile, mkdtemp } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { buildObFixtureWorker } from '../test/helpers/ob-jdbc-fixture.mjs'

const root=resolve('artifacts/oceanbase/ui');await mkdir(root,{recursive:true})
const run=await mkdtemp(join(root,'run-'))
await buildObFixtureWorker(join(run,'worker.mjs'))
await build({entryPoints:['src/host/register.ts'],bundle:true,platform:'node',format:'esm',packages:'external',outfile:join(run,'host.mjs')})
await build({stdin:{resolveDir:resolve('.'),loader:'tsx',contents:`
import React,{useState} from 'react'; import {createRoot} from 'react-dom/client';
import {connectionBridge} from './src/client/connection-bridge.ts';
import {ConnectionForm} from './src/client/workspace/connection/connection-form.tsx';
import {StandardSourceMount} from './src/client/workspace-sources.tsx';
import {clientModules} from './src/client/data-sources/registry.ts';
import {useSqlCatalogController} from './src/client/sql/catalog-controller.ts';
import {useWorkspaceCatalogs} from './src/client/sql/workspace-catalogs.ts'
import './src/client/style.css';
const host=connectionBridge('owner',{mode:'host',connections:[],tables:()=>[],execute:async()=>({})});
window.fixture={host};
function Workspace({connection}){const connections=[connection];const sql=useSqlCatalogController(connection,useWorkspaceCatalogs(host,connections).cache);return <StandardSourceMount module={clientModules.get('oceanbase-oracle')} context={{host,connection,connections,sql,refreshToken:0,catalogRoot:sql.schema,onPick:()=>{}}}/>}
function App(){const [connection,setConnection]=useState();return <div className="db-workbench">{connection?<Workspace connection={connection}/>:<ConnectionForm bridge={host} onClose={()=>{}} onStarted={async started=>{for(let i=0;i<100;i++){const items=(await host.listWorkspace()).connections;const c=items.find(c=>c.id===started.connectionId && c.lifecycle?.operationId===started.operationId && c.live);if(c){window.fixture.connection=c;setConnection(c);return}await new Promise(r=>setTimeout(r,50))}}} onConnected={c=>{window.fixture.connection=c;setConnection(c)}}/>}</div>}
createRoot(document.getElementById('app')).render(<App/>);
`},bundle:true,format:'esm',outdir:run,entryNames:'fixture'})
await writeFile(join(run,'index.html'),'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app,.db-workbench{height:100%;margin:0}</style><div id="app"></div><script type="module" src="/fixture.js"></script>')
const oldHome=process.env.DSH_HOME;process.env.DSH_HOME=join(run,'home')
const routes=new Map(),{registerDatabase}=await import(pathToFileURL(join(run,'host.mjs')).href)
const registration=registerDatabase({sessions:{get:id=>id==='owner'?{id}:undefined},connection:{admit:req=>req.headers.cookie==='dsh-ob-test=1'?{peer:{principal:{kind:'owner'}}}:{rejection:401}},webServer:{register:r=>{routes.set(r.path,r);return()=>routes.delete(r.path)}},tools:{register(){}},on:()=>()=>{}},pathToFileURL(join(run,'worker.mjs')))
const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://fixture').pathname
  if(routes.has(path)){
    const route=routes.get(path)
    if(route.auth===undefined&&req.headers.cookie!=='dsh-ob-test=1'){res.writeHead(401);res.end();return}
    route.handler(req,res,{principal:{kind:'owner'}});return
  }
  const file=path==='/fixture.js'?'fixture.js':path==='/fixture.css'?'fixture.css':'index.html'
  res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html');res.end(await readFile(join(run,file)))
})
await new Promise(r=>server.listen(0,'127.0.0.1',r))
const origin=`http://127.0.0.1:${server.address().port}`
let browser
const errors=[]
try{
  browser=await launchBrowser({headless:true})
  const page=await browser.newPage();page.on('pageerror',e=>errors.push(e.message))
  await page.context().addCookies([{name:'dsh-ob-test',value:'1',url:origin}]);await page.goto(origin)
  for(const [source,command,expected] of [['MySQL','mysql -h mysqlhost -u app -p','mysqlhost'],['Oracle','sqlplus app@//orahost:1521/service','orahost'],['Redis','redis-cli -h redishost -n2','redishost']]) {
    await page.getByRole('button',{name:source,exact:true}).click()
    let requests=0;const count=()=>requests++;page.on('request',count)
    await page.getByLabel('连接命令或连接串 · 可选',{exact:true}).fill(command)
    await page.getByRole('button',{name:'解析填入',exact:true}).click()
    if(await page.getByLabel('主机地址',{exact:true}).inputValue()!==expected)throw new Error('unified fill failed')
    if(await page.getByLabel('连接命令或连接串 · 可选',{exact:true}).inputValue()!=='')throw new Error('raw command retained')
    page.off('request',count);if(requests)throw new Error('parser initiated network')
    await page.getByRole('button',{name:'返回选择连接类型',exact:true}).click()
  }
  await page.getByRole('button',{name:'OceanBase Oracle',exact:true}).click()
  await page.getByLabel('租户',{exact:true}).fill('test')
  await page.getByLabel('连接命令或连接串 · 可选',{exact:true}).fill('obclient -h127.0.0.1 -P2883 -uAPP@test#Chaos_ENV:1667309712 -psecret')
  await page.getByRole('button',{name:'解析填入',exact:true}).click()
  if(await page.getByLabel('集群名 · 可选',{exact:true}).inputValue()!=='Chaos_ENV:1667309712')throw new Error('cluster parse failed')
  assert.equal(await page.getByText('Service Name',{exact:true}).count(),0)
  const labels=await page.locator('label').allTextContents()
  const hostLabel=labels.find(x=>/主机|地址/.test(x))
  await page.getByLabel(hostLabel,{exact:true}).fill('localhost')
  await page.getByLabel('用户名',{exact:true}).fill('APP')
  await page.getByLabel('密码',{exact:true}).fill('secret')
  await page.getByLabel('用户名',{exact:true}).fill('FAIL_NLS_TIMESTAMP_FORMAT')
  await page.getByRole('button',{name:'测试连接',exact:true}).click()
  await page.getByText(/会话初始化失败.*NLS_TIMESTAMP_FORMAT.*900.*42000/).waitFor()
  await page.getByLabel('用户名',{exact:true}).fill('APP')
  await page.getByRole('button',{name:'测试连接',exact:true}).click()
  await page.getByText(/连接测试成功/).waitFor()
  await page.getByRole('button',{name:'连接',exact:true}).click()
  await page.getByRole('button',{name:'新建任务',exact:true}).waitFor()
  for(const width of [420,768,1200]){
    await page.setViewportSize({width,height:850})
    await page.getByRole('button',{name:'新建任务',exact:true}).click()
    await page.getByRole('menuitem',{name:'新建查询',exact:true}).click()
    const visible=page.locator('.db-tab-body:not([hidden])')
    const editView=page.getByRole('tablist',{name:'编辑与结果',exact:true}).getByRole('tab',{name:'编辑',exact:true});if(await editView.isVisible())await editView.click()
    const editor=visible.locator('.cm-content[contenteditable=true]').first()
    await editor.fill('SELECT * FROM OB_FIXTURE')
    await visible.getByRole('button',{name:'运行',exact:true}).filter({visible:true}).first().click()
    const resultView=page.getByRole('tablist',{name:'编辑与结果',exact:true}).getByRole('tab',{name:'结果',exact:true});if(await resultView.isVisible())await resultView.click()
    await visible.getByText('中文',{exact:true}).first().waitFor()
    assert.equal(await page.getByRole('button',{name:'新建表',exact:true}).count(),0)
  }
  assert.deepEqual(errors,[])
  await page.screenshot({path:join(root,'workbench.png'),fullPage:true})
  const report={status:'PASS',scope:'controlled browser/Host/Worker/Java fixture',liveOceanBase:'NOT_RUN',checks:['MySQL/Oracle/Redis unified local parser without network','local obclient conversion with cluster and empty schema','OB connection form/test/connect','Oracle editor','HTTP SQL execution','420/768/1200 widths','DDL controls absent','no pageerror']}
  await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report))
}finally{
  await browser?.close();await registration.dispose();server.closeAllConnections();await new Promise(r=>server.close(r));
  if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome
}
