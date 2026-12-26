import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {build} from 'esbuild'
import {createServer} from 'node:http'
import {readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
const out=resolve('artifacts/ui/workspace-isolation')
await mkdir(out,{recursive:true})
await build({stdin:{resolveDir:resolve('.'),loader:'tsx',contents:`
import React from 'react';import {createRoot} from 'react-dom/client';import {DatabaseWorkspace} from './src/client/workspace/shell/database-workspace.tsx';
createRoot(document.getElementById('app')).render(<DatabaseWorkspace conversationId="double-click" preview onActive={id=>document.body.dataset.active=id}/>);
`},bundle:true,format:'esm',outfile:out+'/double-fixture.js'})
const snapshot={revision:1,lastActiveId:'oracle',folders:[{id:'r',name:'redis'},{id:'k',name:'kafka'}],connections:[
{id:'mysql',name:'111',dialect:'mysql'}, {id:'oracle',name:'127.0.0.1:1521',dialect:'oracle'}, {id:'kafka',name:'Kafka · 127.0.0.1',dialect:'kafka',folderId:'k'},
].map(c=>({...c,live:false,environment:'sit',database:'app'}))}
const tableReads = []
const server=createServer(async(req,res)=>{
 if(req.url.startsWith('/api/')){
  res.setHeader('Content-Type','application/json')
  if(req.method==='GET'){res.end(JSON.stringify(snapshot));return}
  let raw='';for await(const chunk of req)raw+=chunk
  const body=JSON.parse(raw||'{}');let value={}
  if(body.action==='catalog')value={items:body.input.kind==='schemas'?[{name:'app'},{name:'other'}]:body.input.kind==='tables'?[{name:body.input.schema==='other'?'other_orders':'orders',kind:'BASE TABLE',dataBytes:body.input.refresh?4096:0}]:body.input.kind==='indexes'?[{name:'idx_orders',columnName:'id'}]:[{name:'id',type:'INT'}],more:false,collectedAt:'fixture',source:'fixture'}
  if(body.action==='catalog' && ['table','columns'].includes(body.input.kind))value={columns:[{name:'id',type:'INT'}],collectedAt:'fixture',source:'fixture'}
  if(body.action==='catalog' && body.input.kind==='indexes')value={indexes:{status:'actual',values:[{name:'idx_orders',type:'BTREE',unique:false,columns:['id']}]},collectedAt:'fixture',source:'fixture'}
  if(body.action==='catalog'&&body.input.kind==='tables')tableReads.push([body.input.schema, !!body.input.refresh])
  if(body.action==='browse')value={columns:['id'],rows:[[1]],elapsedMs:1,truncated:false}
  if(body.action==='execution-wait'){await new Promise(done=>setTimeout(done,100));value={revision:1,items:[]}}
  res.end(JSON.stringify(value));return
 }
 res.setHeader('Content-Type',req.url==='/fixture.js'?'text/javascript':'text/html')
 res.end(req.url==='/fixture.js'?await readFile(out+'/double-fixture.js'):'<!doctype html><meta charset="utf-8"><style>html,body,#app{height:100%;margin:0}</style><div id="app"></div><script type="module" src="/fixture.js"></script>')
})
await new Promise(done=>server.listen(0,'127.0.0.1',done))
let browser
try{
 browser=await launchBrowser({headless:true})
 const findings=[]
 console.log('fixture ready')
 for(const scenario of ['first-collapsed','first-open','already-selected']){
  console.log(scenario)
  const page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(7000)
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const tree=()=>page.locator('.db-conn-tree:visible')
  const mysql=()=>tree().locator('.db-tree-label').getByText('111',{exact:true})
  await mysql().waitFor()
  if(scenario==='already-selected'){await mysql().click();await page.waitForFunction(()=>document.body.dataset.active==='mysql')}
  if(scenario==='first-collapsed'){
   await tree().getByRole('button',{name:'折叠 redis',exact:true}).click()
   await tree().getByRole('button',{name:'折叠 kafka',exact:true}).click()
  }
  await page.evaluate(()=>{window.events=[];let seq=0;const ids=new WeakMap();for(const type of ['mousedown','mouseup','click','dblclick'])document.addEventListener(type,e=>{const row=e.target.closest('.db-tree-row');if(row&&!ids.has(row))ids.set(row,++seq);window.events.push({type,detail:e.detail,row:row?.querySelector('.db-tree-label')?.textContent||null,node:row?ids.get(row):null,active:document.body.dataset.active})},true)})
  const box=await mysql().boundingBox()
  await page.mouse.dblclick(box.x+Math.min(15,box.width/2),box.y+box.height/2,{delay:100})
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
  findings.push({scenario,events:await page.evaluate(()=>window.events),dialogs:await page.getByRole('dialog').allTextContents(),selected:await page.evaluate(()=>document.body.dataset.active),folders:await tree().locator('.db-tree-folder > .db-tree-row').evaluateAll(rows=>rows.map(r=>({name:r.querySelector('.db-tree-label').textContent,open:r.querySelector('button').getAttribute('aria-expanded')})))})
  const last=findings.at(-1)
  assert.equal(last.selected,'mysql')
  assert.ok(last.events.every(event=>!event.row || event.row==='111'))
  assert.equal(new Set(last.events.filter(event=>event.row).map(event=>event.node)).size,1)
  assert.ok(last.dialogs.every(text=>!text.includes('Broker')))
  if(scenario==='first-collapsed')assert.ok(last.folders.every(folder=>folder.open==='false'))
  await page.close()
 }
 const page=await browser.newPage({viewport:{width:1440,height:900}})
 await page.goto(`http://127.0.0.1:${server.address().port}`)
 const tree=page.locator('.db-conn-tree:visible')
 await tree.locator('.db-tree-label').getByText('Kafka · 127.0.0.1',{exact:true}).hover()
 await tree.getByRole('button',{name:'更多 Kafka · 127.0.0.1 操作',exact:true}).click()
 await page.getByRole('menuitem',{name:'显示的分类',exact:true}).click()
 await page.getByRole('dialog',{name:'配置显示的分类',exact:true}).waitFor()
 assert.equal(await page.evaluate(()=>document.body.dataset.active),'oracle')
 findings.push({scenario:'filter-target-without-switch',passed:true})
 await page.close()
 console.log('SQL target routing')
 snapshot.connections[0]={...snapshot.connections[0],live:true,generation:'g1'}
 const sqlPage=await browser.newPage({viewport:{width:1440,height:900}});sqlPage.setDefaultTimeout(10000)
 await sqlPage.goto(`http://127.0.0.1:${server.address().port}`)
 const sqlTree=sqlPage.locator('.db-conn-tree:visible')
 await sqlTree.getByRole('button',{name:'展开 app',exact:true}).click()
 const orders=sqlTree.locator('.db-tree-label').getByText('orders',{exact:true});await orders.waitFor()
 await orders.click()
 await sqlPage.waitForFunction(()=>[...document.querySelectorAll('.db-conn-tree .db-tree-row')].some(row=>row.textContent.includes('orders') && row.classList.contains('is-selected')))
 await sqlTree.getByRole('button',{name:'展开 orders',exact:true}).click()
 await sqlTree.getByRole('button',{name:'展开字段',exact:true}).click()
 const column=sqlTree.locator('.db-tree-leaf').filter({hasText:'id'}).first()
 await column.click()
 await sqlPage.waitForFunction(()=>[...document.querySelectorAll('.db-tree-leaf.is-selected')].some(row=>row.textContent==='id'))
 await sqlTree.getByRole('button',{name:'展开索引',exact:true}).click()
 await sqlTree.locator('.db-tree-leaf').filter({hasText:'idx_orders'}).click()
 await sqlPage.waitForFunction(()=>[...document.querySelectorAll('.db-tree-leaf.is-selected')].some(row=>row.textContent==='idx_orders'))
 await sqlTree.locator('.db-tree-label').getByText('表',{exact:true}).click()
 await sqlPage.waitForFunction(()=>[...document.querySelectorAll('.db-object-group > .db-tree-row.is-selected')].some(row=>row.textContent==='表'))
 findings.push({scenario:'table-column-index-and-folder-focus',passed:true})
 console.log('open orders')
 await orders.dblclick({delay:100})
 await sqlPage.getByRole('tab',{name:'app.orders',exact:true}).waitFor()
 assert.equal(await sqlPage.evaluate(()=>document.body.dataset.active),'mysql')
 await sqlTree.locator('.db-tree-label').getByText('127.0.0.1:1521',{exact:true}).click()
 console.log('open orders')
 await orders.dblclick({delay:100})
 await sqlPage.getByRole('tab',{name:'app.orders',exact:true}).waitFor()
 assert.equal(await sqlPage.getByRole('tab',{name:'app.orders',exact:true}).count(),1)
 findings.push({scenario:'cross-connection-object-first-and-retained-open',passed:true})
 const database = name => sqlTree.locator('.db-schema-node > .db-tree-row .db-tree-label').getByText(name,{exact:true})
 const objectList = sqlPage.locator('.db-tab-body:not([hidden]) .db-object-list')
 await database('other').click()
 await objectList.getByRole('button',{name:'other_orders',exact:true}).waitFor()
 assert.equal(await objectList.getByRole('cell',{name:'0 B',exact:true}).count(),1)
 const readsBeforeReturn = tableReads.filter(([schema])=>schema==='other').length
 await database('app').click()
 await objectList.getByRole('button',{name:'orders',exact:true}).waitFor()
 await database('other').click()
 await objectList.getByRole('button',{name:'other_orders',exact:true}).waitFor()
 assert.equal(tableReads.filter(([schema])=>schema==='other').length,readsBeforeReturn)
 await sqlPage.locator('.db-tab-body:not([hidden])').getByRole('button',{name:'刷新',exact:true}).click()
 await objectList.getByRole('cell',{name:'4 KB',exact:true}).waitFor()
 assert.equal(tableReads.filter(([schema,refresh])=>schema==='other'&&refresh).length,1)
 findings.push({scenario:'schema-click-loads-right-pane-and-reuses-cache-until-refresh',passed:true})
 await sqlPage.close()
 await writeFile(out+'/double-click-report.json' ,JSON.stringify(findings,null,2))
 console.log(JSON.stringify(findings,null,2))
}catch(error){console.error(error);throw error}finally{await browser?.close();server.closeAllConnections();await new Promise(done=>server.close(done))}
