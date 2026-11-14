import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {build} from 'esbuild'
const out=resolve('artifacts/ui/workbench-comparison');await mkdir(out,{recursive:true})
await copyFile('D:/dev-cache/temp/codex-clipboard-fd8112e8-cd85-4634-b27f-e61024d98a17.png',resolve(out,'before-944.png'))
await build({stdin:{resolveDir:resolve('.'),loader:'tsx',contents:`
import React from 'react';import {createRoot} from 'react-dom/client';
import {WorkbenchShell} from './src/client/workspace/shell/workbench-shell.tsx';
import {useWorkbenchTheme} from './src/client/workspace/parts/theme/use-workbench-theme.ts';
import './src/client/style.css';
const names={redis:'127.0.0.1:6379',kafka:'Kafka · 127.0.0.1:9092',mysql:'111',oracle:'127.0.0.1:1521',nacos:'nacos'};
const connections=Object.entries(names).map(([dialect,name])=>({id:dialect,dialect,name,generation:'g1',environment:'sit',live:false,health:'offline',database:dialect==='redis'?'0':'',...(['redis','kafka'].includes(dialect)?{folderId:dialect+'-folder'}:{})}));
const bridge={mode:'host',tables:()=>[],execute:async()=>{throw new Error('This visual fixture must not execute SQL')},executions:async(action)=>action==='execution-document-get'?{document:{sourceId:'kafka',text:'',context:{},revision:1,controller:'ai'}}:action==='execution-wait'?new Promise(r=>setTimeout(()=>r({revision:0,items:[],events:[]}),500)):{items:[]},templates:async()=>({items:[]})};
function App(){const theme=useWorkbenchTheme();return <div className={'db-workbench'+(theme.dark?' db-dark':'')} {...theme.attributes} style={theme.style}><WorkbenchShell bridge={bridge} conversationId="comparison" connection={connections.find(c=>c.id==='kafka')} connections={connections} folders={[{id:'redis-folder',name:'redis'},{id:'kafka-folder',name:'kafka'}]} onPick={()=>{}} onAdd={()=>{}} onEdit={()=>{}}/></div>}
createRoot(document.getElementById('app')).render(<App/>);
`},bundle:true,format:'esm',outfile:resolve(out,'fixture.js')})
await writeFile(resolve(out,'index.html'),'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app,.db-workbench{height:100%;margin:0}</style><div id="app"></div><script type="module" src="/fixture.js"></script>')
const server=createServer(async(req,res)=>{const name=req.url==='/fixture.js'?'fixture.js':req.url==='/fixture.css'?'fixture.css':'index.html';res.setHeader('content-type',name.endsWith('.js')?'application/javascript':name.endsWith('.css')?'text/css':'text/html');res.end(await readFile(resolve(out,name)))})
await new Promise(done=>server.listen(0,'127.0.0.1',done))
const browser=await launchBrowser({headless:true});const page=await browser.newPage({viewport:{width:944,height:434}});const errors=[];page.on('pageerror',e=>errors.push(e.message))
try{
 await page.goto(`http://127.0.0.1:${server.address().port}`);await page.getByRole('tab',{name:'总览',exact:true}).waitFor()
 for(const label of ['查询','AI 查询'])if(!await page.getByRole('tab',{name:label,exact:true}).count()){
  await page.getByRole('button',{name:'新建任务',exact:true}).click();await page.getByRole('menuitem',{name:label,exact:true}).click()
 }
 await page.getByRole('tab',{name:'总览',exact:true}).click();await page.mouse.move(930,420);await page.waitForTimeout(200)
 assert.equal(await page.locator('.db-shell').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
 assert.deepEqual(errors,[]);await page.screenshot({path:resolve(out,'after-944.png')})
 await writeFile(resolve(out,'result.json'),JSON.stringify({status:'PASS',viewport:{width:944,height:434},before:'original user image',after:'real public components with isolated profiles, empty Kafka state; no live database read',pageErrors:errors},null,2));console.log('PASS: same-size Kafka empty-state comparison')
}finally{await browser.close();await new Promise(done=>server.close(done))}
