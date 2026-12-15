import { launchBrowser } from './browser.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { SqlTemplateStore } from '../../src/host/sql-template-store.ts'
import { KnowledgeService } from '../../src/host/knowledge-service.ts'

// Actual Hooks, production metadata fields and durable Host stores; only timing/failures are controlled.
export function fixtureSource({ owner }) {
  const runFailure = owner ? "fail:()=>reject(Object.assign(Error('Controlled execution failure'),{effect:'none',phase:'check'}))," : ''
  const fixtureConnection = owner ? 'window.fixtureConnection=id;' : ''
  const mount = owner
    ? "const appRoot=createRoot(document.getElementById('app'));window.unmountApp=()=>appRoot.unmount();appRoot.render"
    : "createRoot(document.getElementById('app')).render"
  return `
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
import {useKnowledgeLibrary} from './src/client/workspace/knowledge/use-knowledge-library.ts';
import './src/client/style.css';
import {KnowledgeLibrary} from './src/client/workspace/knowledge/knowledge-library.tsx';
const params=new URLSearchParams(location.search), sourceId=params.get('source');
const bridge={catalog:async()=>({items:[]}), execute:async(connection,sql,signal)=>{
 const mode=window.nextRun||'success';window.nextRun='success';
 const index=window.executions=(window.executions||0)+1;
 const result={columns:['proof'],rows:[['RECEIPT_MARKER_'+index]],elapsedMs:1,truncated:false};
 const wide={...result,columns:['engine_name','device_type','cost_name','cost_value','last_update','comment','default_value','max_size','min_size','enabled','created_at','updated_at'],rows:[Array.from({length:12},(_,cell)=>'engine_cost_long_value_'+index+'_'+cell)]};
 if(mode==='wide')return wide;
 if(mode==='defer-wide')return new Promise((resolve,reject)=>{
   (window.runs||=[]).push({resolve:()=>resolve(wide),reject,index,sql});
 });
 if(mode==='missing-preview')return {...result,columns:[],rows:[],truncated:true,resultMissing:true,message:'执行成功，预览已释放。',executionStatus:'succeeded'};
 const partial=()=>{const error=Object.assign(Error('Controlled partial unknown'),{effect:'unknown',steps:[{index:0,sql:'INSERT INTO a VALUES (1)',status:'succeeded',affectedRows:1},{index:1,sql:'INSERT INTO b VALUES (2)',status:'unknown'},{index:2,sql:'INSERT INTO c VALUES (3)',status:'not-run'}],batch:[{columns:[],rows:[],elapsedMs:1,truncated:false,affectedRows:1}]});window.lastPartialReceipt={steps:error.steps,batch:error.batch};return error;};
 if(mode==='failure')throw Object.assign(Error('Controlled execution failure'),{effect:'none',phase:'check'});
 if(mode==='partial')throw partial();
 if(mode==='defer'||mode==='stop-partial')return new Promise((resolve,reject)=>{
   (window.runs||=[]).push({resolve:()=>resolve(result),reject:()=>reject(partial()),${runFailure}index,sql});
   if(mode==='stop-partial')signal.addEventListener('abort',()=>reject(partial()),{once:true});
 });
 return result;
},templates:async(action,body)=>{
 if(action.endsWith('-get')&&!action.includes('tidy')&&window.failGet){window.failGet=false;throw Error('Controlled read failure');}
 const response=await fetch('/api',{method:'POST',body:JSON.stringify({sourceId,action,...body})});
 const data=await response.json();if(!response.ok){if(window.delayFailure){window.delayFailure=false;window.failurePending=true;await new Promise(resolve=>window.releaseFailure=resolve);window.failurePending=false;}throw Error(data.error);}
 if(action.endsWith('-get')&&!action.includes('tidy')&&window.delayGet){window.delayGet=false;window.loadPending=true;await new Promise(resolve=>window.releaseLoad=resolve);window.loadPending=false;}
 if(action.endsWith('-publish')&&window.delaySave){window.delaySave=false;window.savePending=true;await new Promise(resolve=>window.releaseSave=resolve);window.savePending=false;}
 if(action.endsWith('-archive')&&window.delayArchive){window.delayArchive=false;window.archivePending=true;await new Promise(resolve=>window.releaseArchive=resolve);window.archivePending=false;}
 return data;
}};
function Controls({view}){window.current=view;return <>
 <KnowledgeLibrary sourceName={sourceId} items={view.items.map(item=>({...item,subtitle:item.subtitle||''}))} selectedId={view.selectedId} onSelect={view.select}
 search={view.search||''} onSearch={view.onSearch||view.setSearch} title={view.title} onTitle={view.setTitle} summary={view.summary} onSummary={view.setSummary}
 tags={view.tags} onTags={view.setTags} busy={view.busy} editorDisabled={view.editorDisabled} error={view.error} analysis={view.analysis} actions={view.actions} note={view.note} draftLabel="新建草稿" archiveLabel={view.archiveLabel||'归档'}
 onSave={view.save} onRun={view.onRun||view.tryRun} onUse={view.onUse||view.useForQuery} onArchive={view.onArchive||view.archive}/>
 <span id="error">{view.error}</span>
 </>}
function Command({connection}){const [context,setContext]=useState('0');window.changeExecutionContext=setContext;const view=useKnowledgeLibrary(bridge,connection,true,async()=>({}),()=>{},context);return <><select aria-label="执行 DB" value={context} onChange={e=>setContext(e.target.value)}><option>0</option><option>1</option></select><textarea aria-label="text" disabled={view.editorDisabled} value={view.text} onChange={e=>view.setText(e.target.value)}/><Controls view={view}/></>}
function App(){const [id,setId]=useState(params.get('connection'));const [generation,setGeneration]=useState('g1');window.changeGeneration=value=>flushSync(()=>setGeneration(value));${fixtureConnection}window.changeConnection=value=>flushSync(()=>setId(value));const connection={id,generation,dialect:sourceId,live:params.get('run')==='1',environment:'sit'};return <Command key={id} connection={connection}/>}
${mount}(params.get('strict')==='1'?<React.StrictMode><App/></React.StrictMode>:<App/>);
`
}

export async function createKnowledgeUiFixture({ out, owner = false, commands, contents, run = true }) {
  await mkdir(out, { recursive: true })
  const store = new SqlTemplateStore(await mkdtemp(resolve(out, 'store-'))), service = new KnowledgeService(store)
  const sqlSources = new Set(['mysql', 'oracle']), sources = ['mysql', 'oracle', 'redis', 'kafka']
  const calls = [], evidence = [], pageErrors = []
  await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: contents ?? (commands ? commandFixtureSource(commands) : fixtureSource({ owner })) }, bundle: true, format: 'esm', outfile: resolve(out, 'fixture.js') })
  const server = createServer(async (request, response) => {
    try {
      if(commands && request.url.startsWith('/execution')){
      const params=new URL(request.url,'http://localhost').searchParams,source=params.get('source'),index=params.get('index'),outcome=params.get('outcome');
      const chunks=[];for await(const chunk of request)chunks.push(chunk);const input=JSON.parse(Buffer.concat(chunks).toString());
      const step={index:0,sql:input.input.text,status:outcome==='failure'?'unknown':outcome==='business-failure'?'failed':'succeeded'};
      const result=source==='redis'?{result:{type:'string',value:'RECEIPT_MARKER_'+index},elapsedMs:1,truncated:false,executionStatus:'succeeded',executionId:'run-'+index,steps:[step]}
       :{kind:'topics',topics:['RECEIPT_MARKER_'+index],executionStatus:'succeeded',executionId:'run-'+index,steps:[step]};
      if(outcome==='cancelled'){
        response.writeHead(409,{'Content-Type':'application/json'});response.end(JSON.stringify({error:'Controlled cancellation',effect:'none',phase:'check',status:'cancelled',executionId:'run-'+index}));return;
      }
      if(outcome==='empty'){
        response.setHeader('Content-Type','application/json');response.end(JSON.stringify({...result,...(source==='redis'?{result:{type:'string',value:''}}:{topics:[]}),message:'EMPTY_RECEIPT_'+index}));return;
      }
      if(outcome==='failure'){
        response.writeHead(409,{'Content-Type':'application/json'});
        response.end(JSON.stringify({error:'Controlled partial unknown',effect:'unknown',phase:'receipt',status:'unknown',executionId:'run-'+index,steps:[step],sourceResult:source==='kafka'?{kind:'produce-batch',topic:'probe',status:'unknown',executionStatus:'unknown',receipts:[{index:0,partition:0,baseOffset:'9007199254740993',valueBytes:1,acknowledged:true}],failedIndex:1,notSent:1}:undefined}));return;
      }
      response.setHeader('Content-Type','application/json');response.end(JSON.stringify(outcome==='business-failure'?{...result,executionStatus:'failed',message:'Controlled business failure'}:result));return;
    }
      if (request.method === 'POST') {
        const chunks = []; for await (const chunk of request) chunks.push(chunk)
        const body = JSON.parse(Buffer.concat(chunks).toString()); calls.push(structuredClone(body))
        const result = await service.dispatch(body.sourceId, body.connectionId, body)
        response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(result)); return
      }
      if (request.url.startsWith('/fixture.css')) {
        response.setHeader('Content-Type', 'text/css')
        response.end(await readFile(resolve(out, 'fixture.css')))
        return
      }
      response.setHeader('Content-Type', request.url.startsWith('/fixture.js') ? 'application/javascript' : 'text/html')
      response.end(request.url.startsWith('/fixture.js')
        ? await readFile(resolve(out, 'fixture.js'))
        : '<link rel="stylesheet" href="/fixture.css"><div id="app" class="db-workbench"></div><script type="module" src="/fixture.js"></script>')
    } catch (error) { response.writeHead(409, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ error: error.message })) }
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  let browser
  try { browser = await launchBrowser() }
  catch (error) { await new Promise(done => server.close(done)); throw error }
  let serial = 0
  const rows = (sourceId, connectionId) => store.searchKnowledge(sourceId, connectionId)
  async function setup(sourceId, strict = false, initial = '') {
    const connectionId = `async-${sourceId}-${++serial}`, items = []
    for (const title of ['Original', 'Other']) items.push(
      store.publishKnowledge({ sourceId, connectionId, title, text: sourceId === 'redis' ? `GET ${title}` : title === 'Original' ? 'TOPICS' : 'GROUPS' }))
    await store.whenIdle()
    const page = await browser.newPage(); page.setDefaultTimeout(12000); page.on('pageerror', error => pageErrors.push(error.message))
    // 草稿恢复条会随场景累积，默认 720 高的视口会把工作台压进紧凑模式并隐藏结果页；给足高度保持稳定。
    await page.setViewportSize({ width: 1280, height: 1400 })
    console.log(`START ${connectionId}`)
    await page.goto(`http://127.0.0.1:${server.address().port}/?source=${sourceId}&connection=${connectionId}&run=${run ? '1' : '0'}&strict=${strict ? '1' : '0'}&initial=${encodeURIComponent(initial)}`)
    await page.waitForFunction(() => window.current?.items.length === 2)
    return { page, connectionId, items }
  }
  async function select(page, id, expectedTitle) {
    if (id) await (await entry(page, id)).locator('.db-template-list-main').click()
    else await page.getByRole('button', { name: '新建草稿', exact: true }).click()
    if (expectedTitle !== undefined) await page.waitForFunction(title => window.current.title === title && !window.current.editorDisabled, expectedTitle)
  }
  async function entry(page, id) {
    const index = await page.evaluate(id => window.current.items.findIndex(item => item.id === id), id)
    assert.ok(index >= 0, 'entry remains in the visible list: ' + id)
    return page.locator('.db-template-list-row').nth(index)
  }
  const title = page => page.getByLabel('标题', { exact: true })
  async function save(page) {
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await page.waitForFunction(() => !window.current.busy)
  }
  async function holdSave(page) {
    await page.evaluate(() => { window.delaySave = true })
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await page.waitForFunction(() => window.savePending === true)
  }
  async function releaseSave(page) { await page.evaluate(() => window.releaseSave()); await page.waitForFunction(() => !window.current.busy) }
  const editor=page=>page.getByLabel('SQL 编辑器',{exact:true});
  const runButton=page=>page.getByRole('button',{name:'运行',exact:true});
  async function run(page,sql='SELECT 1',mode='success'){
   const dispatched=await page.evaluate(()=>window.executions||0);
   // Identity changes reset the draft before CodeMirror's controlled-text effect.
   // Wait for that real UI synchronization before entering the next request.
   await page.waitForFunction(()=>{const expected=window.current.execution?.props?.sql;const editor=document.querySelector('[aria-label="SQL 编辑器"]');return typeof expected==='string'&&editor&&Array.from(editor.querySelectorAll('.cm-line'),line=>line.textContent).join('\n')===expected});
   await editor(page).fill(sql);await page.waitForFunction(sql=>window.current.execution?.props?.sql===sql,sql);await page.evaluate(mode=>window.nextRun=mode,mode);
   await runButton(page).click();
   assert.equal(await page.evaluate(()=>window.executions),dispatched+1,'one explicit run dispatches the whole script once');
   if(mode!=='defer'&&mode!=='stop-partial')await page.waitForFunction(()=>!window.current.busy);
  }
  // 标题语义：重名时由 store 追加「 序号」，验收只断言“基准名 + 可选序号”，不写死原始名。
  const titlePattern = base => new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: \\d+)?$`)
  const assertTitle = (actual, base, message) => { assert.match(actual, titlePattern(base), message ?? `${actual} should be ${base} or ${base} <n>`); return actual }
  return {
    store, service, sqlSources, sources, calls, evidence, pageErrors, rows, titlePattern, assertTitle,
    edit: (page, source) => page.getByLabel(sqlSources.has(source) ? 'SQL 编辑器' : source === 'redis' ? 'Redis 命令' : 'Kafka 命令', { exact: true }),
    start: (page, source) => sqlSources.has(source) ? page.getByRole('button', { name: /^(运行|执行选中)$/ }).click() : page.getByRole('button', { name: '试运行', exact: true }).click(),
    saveCurrent: async (page, source) => {
      if (sqlSources.has(source)) { await page.getByRole('button', { name: '更多查询操作', exact: true }).click(); await page.getByRole('menuitem', { name: '保存', exact: true }).click() }
      else await page.getByRole('button', { name: '保存', exact: true }).click()
      await page.waitForFunction(() => !window.current.busy)
    },
    setup, select, entry, title, save, holdSave, releaseSave, editor, runButton, run,
    browser, server,
  }
}

export function commandFixtureSource(variant) {
  return [
    `
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
import {useKnowledgeLibrary} from './src/client/workspace/knowledge/use-knowledge-library.ts';
import './src/client/style.css';
import {KnowledgeLibrary} from './src/client/workspace/knowledge/knowledge-library.tsx';
import {RedisCommandEditor} from './src/client/redis/command-editor.tsx';
import {KafkaCommandEditor} from './src/client/kafka/editor.tsx';
import {RedisResultView} from './src/client/redis/result.tsx';
import {KafkaResultView} from './src/client/kafka/results.tsx';
import {connectionBridge} from './src/client/connection-bridge.ts';
const params=new URLSearchParams(location.search), sourceId=params.get('source');
const bridge={catalog:async()=>({items:[]}), execute:async(connection,sql,signal)=>{
 const mode=window.nextRun||'success';window.nextRun='success';
 const index=window.executions=(window.executions||0)+1;
 const result={columns:['proof'],rows:[['RECEIPT_MARKER_'+index]],elapsedMs:1,truncated:false};
 const partial=()=>{const error=Object.assign(Error('Controlled partial unknown'),{effect:'unknown',steps:[{index:0,sql:'INSERT INTO a VALUES (1)',status:'succeeded',affectedRows:1},{index:1,sql:'INSERT INTO b VALUES (2)',status:'unknown'},{index:2,sql:'INSERT INTO c VALUES (3)',status:'not-run'}],batch:[{columns:[],rows:[],elapsedMs:1,truncated:false,affectedRows:1}]});window.lastPartialReceipt={steps:error.steps,batch:error.batch};return error;};
`,
    variant === `terminal-retention` ? ` if(mode==='empty')return {...result,columns:[],rows:[],message:'EMPTY_RECEIPT_'+index};
 if(mode==='cancelled')throw Object.assign(Error('Controlled cancellation'),{effect:'none',requestPhase:'before-fetch'});
` : ``,
    ` if(mode==='failure')throw Object.assign(Error('Controlled execution failure'),{effect:'none',phase:'check'});
 if(mode==='partial')throw partial();
 if(mode==='defer'||mode==='stop-partial')return new Promise((resolve,reject)=>{
`,
    variant === `terminal-retention` ? `   (window.runs||=[]).push({resolve:()=>resolve(result),reject:()=>reject(Object.assign(Error('Controlled partial unknown'),{effect:'unknown'})),index,sql});
` : `   (window.runs||=[]).push({resolve:()=>resolve(result),reject:()=>reject(partial()),index,sql});
`,
    `   if(mode==='stop-partial')signal.addEventListener('abort',()=>reject(partial()),{once:true});
 });
 return result;
},templates:async(action,body)=>{
 if(action.endsWith('-get')&&!action.includes('tidy')&&window.failGet){window.failGet=false;throw Error('Controlled read failure');}
 const response=await fetch('/api',{method:'POST',body:JSON.stringify({sourceId,action,...body})});
 const data=await response.json();if(!response.ok){if(window.delayFailure){window.delayFailure=false;window.failurePending=true;await new Promise(resolve=>window.releaseFailure=resolve);window.failurePending=false;}throw Error(data.error);}
 if(action.endsWith('-get')&&!action.includes('tidy')&&window.delayGet){window.delayGet=false;window.loadPending=true;await new Promise(resolve=>window.releaseLoad=resolve);window.loadPending=false;}
 if(action.endsWith('-publish')&&window.delaySave){window.delaySave=false;window.savePending=true;await new Promise(resolve=>window.releaseSave=resolve);window.savePending=false;}
 if(action.endsWith('-archive')&&window.delayArchive){window.delayArchive=false;window.archivePending=true;await new Promise(resolve=>window.releaseArchive=resolve);window.archivePending=false;}
 return data;
}};
`,
    variant === `terminal-retention` ? `function Controls({view}){window.current=view;window.getSnapshot=()=>view.executionInfo?.props?.children?.[1]?.props?.snapshot;return <>
` : `function Controls({view}){window.current=view;return <>
`,
    ` <KnowledgeLibrary sourceName={sourceId} items={view.items.map(item=>({...item,subtitle:item.subtitle||''}))} selectedId={view.selectedId} onSelect={view.select}
 search={view.search||''} onSearch={view.onSearch||view.setSearch} title={view.title} onTitle={view.setTitle} summary={view.summary} onSummary={view.setSummary}
`,
    variant !== 'command-owner' ? ` tags={view.tags} onTags={view.setTags} busy={view.busy} editorDisabled={view.editorDisabled} error={view.error} analysis={view.analysis} actions={view.actions} tidy={view.tidy} onSearchSubmit={view.onSearchSubmit} draftLabel="新建草稿"
` : ` tags={view.tags} onTags={view.setTags} busy={view.busy} editorDisabled={view.editorDisabled} error={view.error} analysis={view.analysis} actions={view.actions} draftLabel="新建草稿"
`,
    ` editor={view.editor} executionInfo={view.executionInfo} canRun={!!view.text} result={view.result?(sourceId==='redis'?<RedisResultView result={view.result}/>:<KafkaResultView result={view.result}/>):undefined} runError={view.runError} onSave={view.save} onRun={view.onRun||view.tryRun} onUse={view.onUse||view.useForQuery} onArchive={view.onArchive||view.archive}/>
 <span id="error">{view.error}</span>
 </>}
const nativeFetch=window.fetch.bind(window);
window.fetch=(url,options)=>{
 if(!String(url).startsWith('/api/database/connections'))return nativeFetch(url,options);
 const mode=window.nextRun||'success';window.nextRun='success';const index=window.executions=(window.executions||0)+1;
 const request=outcome=>nativeFetch('/execution?source='+sourceId+'&index='+index+'&outcome='+outcome,options);
 if(mode==='defer')return new Promise(resolve=>(window.runs||=[]).push({resolve:()=>resolve(request('success')),reject:()=>resolve(request('failure')),businessFailure:()=>resolve(request('business-failure'))}));
 return request(mode);
};
const commandBridge=connectionBridge('fixture','fixture',bridge,true);
`,
    variant !== 'command-owner' ? `function Command({connection,active}){
` : `function Command({connection}){
`,
    ` const [context,setContext]=useState('0');window.changeExecutionContext=setContext;
`,
    variant !== 'command-owner' ? ` const view=useKnowledgeLibrary(bridge,connection,active,(text,signal)=>commandBridge.executeText(connection,text,{database:context},signal),()=>{},context);
 const props={disabled:view.editorDisabled,value:view.text,onChange:view.setText,onRun:()=>void view.tryRun()};
` : ` const view=useKnowledgeLibrary(bridge,connection,true,(text,signal)=>commandBridge.executeText(connection,text,{database:context},signal),()=>{},context);
 const props={value:view.text,onChange:view.setText,onRun:()=>void view.tryRun()};
`,
    ` return <><select aria-label="执行 DB" value={context} onChange={e=>setContext(e.target.value)}><option>0</option><option>1</option></select>
 <Controls view={{...view,editor:sourceId==='redis'?<RedisCommandEditor {...props} onCursorChange={()=>{}}/>:<KafkaCommandEditor {...props}/>}}/></>
}
`,
    `function App(){const [active,setActive]=useState(true);window.fixtureActive=active;window.changeActive=setActive;const [id,setId]=useState(params.get('connection'));const [generation,setGeneration]=useState('g1');window.changeGeneration=setGeneration;window.changeConnection=setId;const connection={id,generation,dialect:sourceId,live:params.get('run')==='1',environment:'sit'};return <Command connection={connection} active={active}/>}
`,
    `const appRoot=createRoot(document.getElementById('app'));window.unmountApp=()=>appRoot.unmount();appRoot.render(params.get('strict')==='1'?<React.StrictMode><App/></React.StrictMode>:<App/>);
`
  ].join('')
}
