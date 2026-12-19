import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { UI } from './lib/ui-contract.mjs'

const out = resolve('artifacts/ui/plugin-unification/after')
await mkdir(out, { recursive: true })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
  import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
  import {StandardSourceMount} from './test/fixtures/workspace-sources.tsx';import {clientModules} from './src/client/data-sources/registry.ts';
  import {useWorkbenchTheme} from './src/client/workspace/parts/theme/use-workbench-theme.ts';
  import {setWorkbenchTheme} from './src/client/workspace/parts/theme/workbench-theme.ts';import {workbenchThemes} from './src/client/workspace/parts/theme/theme-tokens.ts';
  import './src/client/style.css';
  import {WorkbenchShell} from './src/client/workspace/shell/workbench-shell.tsx';
  import {ResourceHeading} from './src/client/workspace/parts/layout/resource-list.tsx';
  import {ResourceMetrics} from './src/client/workspace/parts/layout/resource-metrics.tsx';
  import {ResourceFilters,ResourceFilter} from './src/client/workspace/parts/layout/resource-filters.tsx';
  import {ConnectionForm} from './src/client/workspace/connection/connection-form.tsx';
  import {ExecutionWorkbench} from './src/client/workspace/source/execution-workbench.tsx';
  import {AiQueryFrame} from './src/client/ai-executions.tsx';
  import {ObjectHome} from './src/client/object-home.tsx';import {SchemaCache} from './src/client/schema/schema-cache.ts';
  import {KnowledgeLayout} from './src/client/workspace/knowledge/knowledge-layout.tsx';
  const scenario=new URLSearchParams(location.search).get('scenario')||'ready';
  const initialSource=new URLSearchParams(location.search).get('source')||'kafka';
  const calls=[],data={content:'port: 8080\\nname: app\\n',md5:'baseline',type:'yaml'},documents={};let source='kafka';
  const connections=Object.fromEntries(['mysql','oracle','oceanbase-oracle','kafka','redis','nacos'].map(dialect=>[dialect,{id:dialect,generation:'g1',name:dialect,dialect,environment:'sit',database:dialect==='redis'?'0':'',live:scenario!=='offline',health:scenario==='recovering'?'degraded':'ready',...(scenario==='recovering'?{lifecycle:{kind:'recover',status:'running',operationId:'recover-fixture'},resources:[{id:'catalog',epoch:1,state:'recovering'}]}:{}),...(scenario==='long'?{name:dialect+' / '+('长连接名称'.repeat(12)),folderId:'nested'}:{})}]));
  const bridge={catalog:async(c,r)=>r.kind==='schemas'?{items:[{name:'app'}]}:r.kind==='tables'?{items:[{name:'demo',kind:'TABLE'}]}:{columns:[],indexes:[]},browse:async()=>({columns:['value'],rows:[['result']],elapsedMs:1}),testConnection:async()=>({version:'fixture',elapsedMs:1}),connect:async(input)=>({...connections[input.dialect],name:input.name}),tables:()=>[],execute:async()=>({}),executeText:async()=>({result:{type:'string',value:'PONG'}}),
    explorer:async(c,action,input)=>{calls.push({source:c.dialect,action,input});if(c.dialect==='redis'){if(action==='list')return {nodes:['sample:key','long:'+('resource-name-'.repeat(20))].map(title=>({ref:'key:'+encodeURIComponent(title),title,kind:'key'})),complete:true};return {keyType:'string',ttl:120,value:{result:{type:'string',value:'sample value'}}}}if(action==='list')return {nodes:[{ref:'topic:orders',title:'orders',kind:'topic'}],complete:true};return {kind:'topic',topic:'orders',partitions:[{partition:0,leader:1,replicas:[1,2],low:'0',high:'10'}]}},
    redis:async(c,action,input)=>{calls.push({source:c.dialect,action,input});if(action==='redis-scan')return {cursor:'0',keys:['sample:key','long:'+('resource-name-'.repeat(20))],complete:true};if(action==='redis-key')return {keyType:'string',ttl:120,value:{result:{type:'string',value:'sample value'}}};return {result:{type:'string',value:'OK'}}},
    executions:async(action,input)=>{if(action==='execution-wait'){await new Promise(r=>setTimeout(r,500));return {revision:0,items:[],events:[]}}if(action==='execution-document-get')return {document:documents[input.id]??={sourceId:source,text:'',context:source==='redis'?{database:'0'}:{},revision:1,controller:'ai'}};return {items:[]}},
    sourceRequest:async(c,action,input)=>{calls.push({source:c.dialect,action,input});switch(input.operation){case 'nacos-namespaces':return {items:[{namespace:'',namespaceShowName:'public'}]};case 'nacos-configs':return {items:[{dataId:'app.yaml',group:'G'}],total:1};case 'nacos-config':return {...data};case 'nacos-preview':return {kind:input.kind,before:data.content,after:input.content,previewToken:'fixture'};case 'nacos-services':return {items:[{name:'app',groupName:'G'}],total:1};case 'nacos-history':return {items:[],total:0};case 'nacos-listeners':return {listeners:{collectStatus:200,lisentersGroupkeyStatus:{}}};default:return {items:[]}}}}
  for(const method of ['catalog','explorer','redis','sourceRequest']){
    const original=bridge[method];bridge[method]=async(...args)=>{
      if(scenario==='loading')return new Promise(()=>{});
      if(scenario==='error')throw new Error('受控读取失败，保留当前工作区');
      if(scenario==='empty')return {items:[],nodes:[],columns:[],indexes:[],total:0,complete:true,cursor:'0',keys:[]};
      return original(...args);
    }
  }
  const cache=new SchemaCache(bridge.catalog);
  const record={events:[],dialect:'mysql',initiator:'user',type:'query',operation:'SELECT',executionId:'one',sourceId:'mysql',title:'执行记录',connectionId:'mysql',generation:'g1',connectionName:'mysql',status:'succeeded',createdAt:new Date().toISOString(),sql:'SELECT 1'};
  function App(){const theme=useWorkbenchTheme();const [dialect,setSource]=useState(initialSource),[form,setForm]=useState(false),[layout,setLayout]=useState('shell'),[key,setKey]=useState(''),[version,setVersion]=useState(0);source=dialect;
    window.fixture={calls,setSource,setForm,setLayout,setLive:live=>{connections[dialect]={...connections[dialect],live};setVersion(value=>value+1)},setResult:()=>setKey(String(Date.now())),setTheme:setWorkbenchTheme,custom:()=>{const base=workbenchThemes['mist-green'];workbenchThemes.test={...base,shared:{...base.shared,'--db-radius-control':'11px','--db-radius-panel':'12px','--db-radius-overlay':'14px','--db-border-width':'2px'},light:{...base.light,'--db-accent':'#1A5FA8','--db-shadow':'0 2px 12px #1A5FA840'},dark:{...base.dark}};setWorkbenchTheme({paletteId:'test',mode:'light'})}};
    return <div className={'db-workbench'+(theme.dark?' db-dark':'')} {...theme.attributes} style={theme.style} data-instance="main">
    {layout==='shell'&&<WorkbenchShell key={dialect} bridge={bridge} conversationId="fixture" connection={connections[dialect]} connections={Object.values(connections)} folders={scenario==='long'?[{id:'environment',name:'多层文件夹 / 测试环境'},{id:'nested',parentId:'environment',name:'第二层 / '+('长名称'.repeat(10))}]:[]} onPick={id=>setSource(id)} onAdd={()=>setForm(true)} onEdit={()=>setForm(true)}/>}
    {layout==='contract'&&<div className="db-source-workspace" style={{padding:16}}>
      <ResourceHeading title={'长对象名称 / '.repeat(14)} summary="辅助元信息" actionItems={[
       {id:'refresh',label:'刷新',onClick:()=>calls.push('refresh')},
       {id:'copy',label:'复制',onClick:()=>calls.push('copy')},
       {id:'extra',label:'其他操作',onClick:()=>calls.push('extra')},
       {id:'primary',label:'主要操作',priority:'primary',onClick:()=>calls.push('primary')},
       {id:'disabled',label:'不可用操作',priority:'overflow',disabledReason:'需要先选择对象',onClick:()=>calls.push('disabled')},
       {id:'busy',label:'正在处理',priority:'overflow',busy:true,onClick:()=>calls.push('busy')},
       {id:'delete',label:'删除对象',danger:true,onClick:()=>calls.push('delete')},
      ]}/>
      <ResourceFilters><ResourceFilter label="完整筛选标签"><input aria-label="测试筛选" defaultValue="draft"/></ResourceFilter><ResourceFilter label="状态"><select><option>全部</option></select></ResourceFilter></ResourceFilters>
      <ResourceMetrics items={[{id:'main',label:'重点指标',value:123,emphasis:true},{id:'count',label:'辅助数量',value:8}]}/>
    </div>}
    {layout==='split'&&<ExecutionWorkbench className="db-sql-run-workspace" resultKey={key} toolbar={<div className="db-catalog-tools">工具栏</div>} editor={<textarea aria-label="持久编辑内容" defaultValue="draft"/>} result={<div>执行结果</div>}/>}
    {layout==='ai'&&<AiQueryFrame label="AI布局" bridge={{...bridge,executions:async()=>record}} connection={connections.mysql} items={[record]} emptyNote="空"><textarea aria-label="AI内容" defaultValue="draft"/></AiQueryFrame>}
    {layout==='object'&&<ObjectHome schema="app" folder="table" objects={[{name:'demo',kind:'TABLE'}]} busy={false} highlight="demo" connection={connections.mysql} cache={cache} onHighlight={()=>{}} onOpen={()=>{}} onHint={()=>{}}/>}
    {layout==='knowledge'&&<KnowledgeLayout label="经验布局" className="db-knowledge-library" listHeader={<input aria-label="搜索经验"/>} listBody={<button className="db-template-list-main">经验一</button>}><textarea aria-label="经验内容" defaultValue="draft"/></KnowledgeLayout>}
    {form&&<ConnectionForm bridge={bridge} onClose={()=>setForm(false)} onConnected={()=>{}}/>}</div>}
  createRoot(document.getElementById('app')).render(<App/>);
` }, bundle: true, format: 'esm', outfile: resolve(out,'fixture.js') })

const html='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>'
await writeFile(resolve(out,'index.html'),html)
const server=createServer(async(req,res)=>{const path=new URL(req.url,'http://fixture').pathname;const file=path==='/fixture.js'?'fixture.js':path==='/fixture.css'?'fixture.css':'index.html';res.setHeader('content-type',file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html');res.end(await readFile(resolve(out,file)))})
await new Promise(done=>server.listen(0,'127.0.0.1',done))
const browser=await launchBrowser({headless:true}),page=await browser.newPage({viewport:{width:1200,height:850}}),errors=[],checks=[]
page.on('pageerror',e=>errors.push(e.message))
const root=page.locator('[data-instance=main]')
const resize=async width=>{await root.evaluate((el,width)=>el.style.width=width+'px',width);await page.waitForTimeout(70)}
const theme=async mode=>{await page.evaluate(mode=>window.fixture.setTheme({paletteId:'mist-green',mode}),mode);await page.waitForFunction(()=>document.getAnimations().every(a=>a.playState!=='running'))}
const overflow=async()=>assert.equal(await root.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,'no outside horizontal overflow')
const layout=async name=>{await page.evaluate(name=>window.fixture.setLayout(name),name);await page.waitForTimeout(70)}
try{
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  for(const dialect of ['mysql','oracle','oceanbase-oracle','redis','kafka','nacos']){
    await page.evaluate(d=>window.fixture.setSource(d),dialect);await root.locator('.db-task-strip').waitFor()
    for(const width of [420,768,944,1200]){
      await resize(width)
      for(const mode of ['light','dark']){await theme(mode);await overflow();await root.screenshot({animations:'disabled',path:resolve(out,`${dialect}-${width}-${mode}.png`)})}
    }
  }
  for(const dialect of ['redis','kafka']){
    await resize(1200);await page.evaluate(d=>window.fixture.setSource(d),dialect)
    const heading=root.locator('.db-resource-heading:visible h3')
    if(dialect==='redis'){
      await root.locator('.db-search-tree:visible').waitFor()
      await root.locator('button[data-title="sample:key"]').click()
      await heading.waitFor()
    }else{
      await heading.filter({hasText:'Topic 列表'}).waitFor()
      const topic=root.locator('.db-table tbody tr').filter({hasText:'orders'})
      await topic.dblclick();await heading.filter({hasText:'orders'}).waitFor()
      await root.getByRole('button',{name:'展开 kafka',exact:true}).click()
      await root.locator('.db-object-sidebar .db-tree-label[data-title="orders"]').waitFor()
    }
    await page.waitForTimeout(250)
    const text=await heading.textContent(),calls=await page.evaluate(()=>window.fixture.calls.length)
    await page.evaluate(()=>window.fixture.setLive(false));await page.waitForTimeout(80)
    assert.equal(await heading.textContent(),text)
    await page.evaluate(()=>window.fixture.setLive(true));await page.waitForTimeout(80)
    assert.equal(await heading.textContent(),text)
    if(dialect==='redis'){
      await root.getByRole('button',{name:'收起 Key 列表',exact:true}).click()
      await root.getByRole('button',{name:'打开 Key 列表',exact:true}).first().click()
    }
    await resize(944);await theme('dark')
    assert.equal(await page.evaluate(()=>window.fixture.calls.length),calls,dialect+' layout and same-generation live projection must not read again: '+JSON.stringify(await page.evaluate(start=>window.fixture.calls.slice(start),calls)))
    if(dialect==='kafka'){
      await root.getByRole('button',{name:'返回列表',exact:true}).click();await heading.filter({hasText:'Topic 列表'}).waitFor()
      await root.locator('.db-table tbody tr').filter({hasText:'orders'}).dblclick();await heading.filter({hasText:'orders'}).waitFor()
    }
  }
  checks.push('Redis and Kafka retain selected content through same-generation offline/online, resize and theme without extra reads; list/detail navigation stays usable')
  for(const dialect of ['mysql','oracle','oceanbase-oracle','redis','kafka','nacos']){
    await page.evaluate(d=>window.fixture.setSource(d),dialect);await resize(944)
    await root.evaluate(el=>{el.style.zoom='1.5';el.style.width='629px'})
    await page.waitForTimeout(80);await overflow();await root.screenshot({path:resolve(out,`${dialect}-zoom150.png`)})
    await root.evaluate(el=>{el.style.zoom=''})
  }
  checks.push('six source mounts remain bounded at 150 percent browser-content zoom')
  for(const width of [639,640]){await resize(width);assert.equal(await root.getByRole('button',{name:'打开连接导航'}).isVisible(),width<640)}
  await resize(420);const trigger=root.getByRole('button',{name:'打开连接导航'});await trigger.click();await root.getByRole('button',{name:'关闭连接导航',exact:true}).last().waitFor();await page.keyboard.press('Escape');assert.equal(await trigger.evaluate(el=>el===document.activeElement),true)
  checks.push('six source mounts and shared shell at 420/768/944/1200, both modes; 639/640 container breakpoint and drawer focus')
  await resize(1200);await page.evaluate(()=>window.fixture.setSource('kafka'));await root.getByRole('button',{name:'新建任务',exact:true}).click()
  const editor=root.getByRole('textbox',{name:'Kafka 命令',exact:true});await editor.fill('TOPICS draft');const identity=await editor.evaluate(el=>{window.editorNode=el;return true});await root.getByRole('tab',{name:'总览',exact:true}).click();await root.getByRole('tab',{name:'查询',exact:true}).click();assert.equal(await editor.evaluate(el=>el===window.editorNode),identity);assert.equal(await editor.innerText(),'TOPICS draft')
  await root.getByRole('tab',{name:'查询',exact:true}).press('Home');assert.equal(await root.getByRole('tab',{name:'总览',exact:true}).getAttribute('aria-selected'),'true')
  assert.equal(await root.getByRole('button',{name:'任务列表',exact:true}).count(),0)
  await root.locator('.db-query-tabs').evaluate(el=>{el.style.maxWidth='100px'})
  await root.getByRole('button',{name:'任务列表',exact:true}).click();await page.getByRole('menuitem',{name:'查询',exact:true}).click();await root.getByRole('tab',{name:'查询',exact:true}).waitFor()
  await root.locator('.db-query-tabs').evaluate(el=>{el.style.maxWidth=''})
  checks.push('task plus/overflow menus, keyboard activation and mounted command draft identity across task switches')
  await layout('split');const draft=root.getByLabel('持久编辑内容');await draft.fill('preserved text');await draft.evaluate(el=>window.draftNode=el)
  for(const width of [479,480]){await resize(width);assert.equal(await root.getByRole('tablist',{name:'编辑与结果'}).isVisible(),width<480)}
  await resize(1200);for(const height of [419,420]){await root.locator('.db-sql-split').evaluate((el,height)=>{el.style.height=height+'px';el.style.flex='none'},height);await page.waitForTimeout(70);assert.equal(await root.getByRole('tablist',{name:'编辑与结果'}).isVisible(),height<420)}
  await root.locator('.db-sql-split').evaluate(el=>{el.style.height='';el.style.flex=''});await resize(420);await page.evaluate(()=>window.fixture.setResult());await root.getByText('执行结果',{exact:true}).waitFor();await root.getByRole('tablist',{name:'编辑与结果'}).getByRole('tab',{name:'编辑',exact:true}).click();await resize(1200);await theme('dark');assert.equal(await draft.evaluate(el=>el===window.draftNode),true);assert.equal(await draft.inputValue(),'preserved text')
  checks.push('479/480 and 419/420 split breakpoints; execution selects result; return to edit preserves node and text')
  await layout('ai');await resize(1200);await root.locator('.db-ai-item-main').click()
  for(const width of [1119,1120]){await resize(width);assert.equal(await root.locator('.db-ai-executions').evaluate(el=>el.classList.contains('is-detail-overlay')),width<1120)}
  await resize(768);await page.keyboard.press('Escape');await resize(420);await root.getByRole('button',{name:'打开执行历史'}).click();await root.locator('.db-ai-item-main').click();await root.getByRole('button',{name:'关闭详情',exact:true}).waitFor();await page.keyboard.press('Escape');await overflow();await root.screenshot({path:resolve(out,'ai-420-dark.png')})
  checks.push('AI history drawer at narrow width and detail overlay at 1119/1120, Escape dismissal')
  await layout('object');for(const width of [759,760]){await resize(width);assert.equal(await root.getByRole('button',{name:'打开对象详情'}).isVisible(),width<760)}
  await resize(420);await root.getByRole('button',{name:'打开对象详情'}).click();await page.keyboard.press('Escape');assert.equal(await root.getByRole('button',{name:'打开对象详情'}).evaluate(el=>el===document.activeElement),true);await overflow();await root.screenshot({path:resolve(out,'object-420-dark.png')});checks.push('SQL object details remain available in a narrow drawer, focus restored, 759/760 breakpoint')
  await layout('knowledge');for(const width of [759,760]){await resize(width);assert.equal(await root.getByRole('button',{name:'打开经验列表'}).isVisible(),width<760)}
  await resize(420);await root.getByRole('button',{name:'打开经验列表'}).click();await root.getByRole('button',{name:'经验一',exact:true}).click();assert.equal(await root.getByRole('button',{name:'打开经验列表'}).getAttribute('aria-expanded'),'false');await overflow()
  checks.push('knowledge 759/760 container breakpoint and selection closes drawer')
  await layout('contract');await resize(1200);await root.getByRole('button',{name:'主要操作',exact:true}).click()
  assert.equal(await root.locator('.db-primary').count(),1)
  await root.getByRole('button',{name:'更多操作',exact:true}).click()
  await page.getByRole('menuitem',{name:'不可用操作',exact:true}).waitFor()
  assert.equal(await page.getByRole('menuitem',{name:'不可用操作',exact:true}).isDisabled(),true)
  assert.equal(await page.getByRole('menuitem',{name:'不可用操作',exact:true}).getAttribute('title'),'需要先选择对象')
  assert.equal(await page.getByRole('menuitem',{name:'正在处理',exact:true}).isDisabled(),true)
  await page.keyboard.press('End');assert.equal(await page.getByRole('menuitem',{name:'删除对象',exact:true}).evaluate(el=>el===document.activeElement),true)
  await page.keyboard.press('ArrowUp');assert.equal(await page.getByRole('menuitem',{name:'正在处理',exact:true}).evaluate(el=>el===document.activeElement),true)
  await page.keyboard.press('ArrowUp');assert.equal(await page.getByRole('menuitem',{name:'不可用操作',exact:true}).evaluate(el=>el===document.activeElement),true)
  assert.equal(await page.getByRole('menuitem',{name:'不可用操作',exact:true}).getAttribute('aria-description'),'需要先选择对象')
  await page.keyboard.press('Escape');assert.equal(await root.getByRole('button',{name:'更多操作',exact:true}).evaluate(el=>el===document.activeElement),true)
  for(const width of [420,768,944,1200]){await resize(width);for(const mode of ['light','dark']){await theme(mode);await overflow();assert.equal(await root.getByRole('button',{name:'主要操作',exact:true}).isVisible(),true);await root.screenshot({path:resolve(out,`shared-contract-${width}-${mode}.png`)})}}
  assert.equal(await root.getByLabel('测试筛选').inputValue(),'draft')
  assert.equal(await page.evaluate(()=>window.fixture.calls.some(c=>c==='disabled'||c==='busy')),false)
  checks.push('source-independent public heading, priority, disabled reason, busy, danger overflow, keyboard and focus restoration; long title, filters and metrics at four widths and both themes')
  await layout('shell');await resize(768);await page.evaluate(()=>window.fixture.setForm(true));const dialog=page.getByRole('dialog',{name:'新建数据库连接'});await dialog.waitFor()
  for(const dialect of ['MySQL','Oracle','Redis','Kafka','Nacos']){
    await dialog.getByRole('button',{name:dialect,exact:true}).click();await dialog.getByRole('button',{name:'连接',exact:true}).waitFor();assert.equal(await dialog.locator('.db-primary').count(),1)
    for(const width of [420,768,944,1200]){await resize(width);for(const mode of ['light','dark']){await theme(mode);await overflow();assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);await root.screenshot({path:resolve(out,`connection-${dialect}-${width}-${mode}.png`),animations:'disabled'})}}
    if(['Redis','Kafka','Nacos'].includes(dialect)){assert.equal(await dialog.locator('details').getAttribute('open'),null);await dialog.locator('summary').click();assert.notEqual(await dialog.locator('details').getAttribute('open'),null)}
    assert.equal(await dialog.locator('.db-connection-form-nav').count(),0,'导航行已并入标题栏')
    assert.equal(await dialog.locator('.db-dialog-badge').innerText(),dialect,'类型徽章与标题同行')
    assert.equal(await dialog.locator('.db-dialog-heading').evaluate(el=>Math.round(el.getBoundingClientRect().height)),44,'连接弹窗标题栏 44px（exec 对齐定稿）')
    assert.equal(await dialog.locator('.db-dialog-heading .db-dialog-context').count(),0,'标题只占一行')
    await dialog.getByRole('button',{name:'返回选择连接类型'}).click()
  }
  await dialog.getByRole('button',{name:'Redis',exact:true}).click();await dialog.getByLabel('主机地址',{exact:true}).fill('localhost');await dialog.getByRole('button',{name:'测试连接',exact:true}).click();await dialog.getByText(/连接测试成功/).waitFor();await dialog.getByRole('button',{name:'密码保存说明'}).click();await page.evaluate(()=>window.fixture.custom());assert.equal(await page.getByRole('dialog',{name:'密码保存说明'}).evaluate(el=>getComputedStyle(el).borderRadius),'14px');assert.equal(await dialog.getByRole('button',{name:'连接',exact:true}).evaluate(el=>getComputedStyle(el).borderRadius),'11px');assert.equal(await dialog.evaluate(el=>getComputedStyle(el).borderTopWidth),'2px')
  checks.push('five stepped forms at three sizes and both modes; one primary action, collapsed advanced settings, test flow and custom geometry on open help/dialog/button')
  const matrix=[]
  for(const source of ['mysql','oracle','oceanbase-oracle','redis','kafka','nacos'])for(const scenario of ['empty','loading','error','recovering','offline','long']){
    const statePage=await browser.newPage({viewport:{width:1200,height:850}})
    statePage.on('pageerror',e=>errors.push(e.message))
    await statePage.goto(`http://127.0.0.1:${server.address().port}/?source=${source}&scenario=${scenario}`)
    const stateRoot=statePage.locator('[data-instance=main]');await stateRoot.locator('.db-task-strip').waitFor()
    if(scenario==='error')await statePage.getByText('受控读取失败，保留当前工作区',{exact:false}).first().waitFor({state:'attached'})
    for(const width of [420,768,944,1200])for(const mode of ['light','dark']){
      await stateRoot.evaluate((el,w)=>el.style.width=w+'px',width)
      await statePage.evaluate(mode=>window.fixture.setTheme({paletteId:'mist-green',mode}),mode)
      await statePage.waitForTimeout(40)
      assert.equal(await stateRoot.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,source+' '+scenario+' '+width+' '+mode)
      assert.equal(await stateRoot.locator('.db-object-sidebar .db-object-tree').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,'connection tree never scrolls horizontally')
      assert.equal(await stateRoot.locator('.db-shell-status').evaluate(el=>el.getBoundingClientRect().height<=32),true,'status stays one row')
      assert.equal(await stateRoot.locator('.db-task-strip').evaluate((el,h)=>Math.abs(el.getBoundingClientRect().height-h)<1,UI.tabs.strip),true,`task strip is ${UI.tabs.strip}px full height`)
      assert.equal(await stateRoot.locator('.db-tree-conn-row').evaluateAll(rows=>rows.every(row=>{
        const name=row.querySelector('.db-tree-conn>.db-tree-row>.db-tree-label'),actions=row.querySelector('.db-tree-conn-actions');
        if(!name||!actions||getComputedStyle(name).visibility==='hidden')return true;
        return name.getBoundingClientRect().right<=actions.getBoundingClientRect().left+1;
      })),true,'connection names never overlap reserved actions')
      await stateRoot.screenshot({animations:'disabled',path:resolve(out,`${source}-${scenario}-${width}-${mode}.png`)})
      matrix.push({source,scenario,width,mode,status:'PASS'})
    }
    await statePage.close()
  }
  await writeFile(resolve(out,'state-matrix.json'),JSON.stringify(matrix,null,2))
  checks.push('six source mounts x six states x four widths x two themes: 288 bounded real-component screenshots; controlled read failures remain visible')
  assert.deepEqual(errors,[]);const report={status:'PASS',checks,pageErrors:errors,realServices:'NOT_RUN',installedDesktop:'NOT_RUN'};await writeFile(resolve(out,'result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report))
}catch(error){console.error(JSON.stringify({pageErrors:errors}));await page.screenshot({path:resolve(out,'failure.png')});throw error}finally{await browser.close();await new Promise(done=>server.close(done))}
