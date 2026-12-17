import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {build} from 'esbuild'
const out=resolve('artifacts/ui/nacos');await mkdir(out,{recursive:true})
await build({stdin:{resolveDir:resolve('.'),sourcefile:'nacos-fixture.tsx',loader:'tsx',contents:`
 import {RetainedWorkspaces} from './src/client/workspace/parts/retained-workspace.tsx';import {ConfirmationHost} from './src/client/workspace/parts/overlay/confirm.tsx';
 import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {SourceWorkspace} from './src/client/workspace/source/source-workspace.tsx';import {useWorkspaceNavigation} from './src/client/workspace/source/workspace-navigation.ts';import {useNacosBindings,NacosTree} from './src/client/nacos/workspace.tsx';import {allowNavigation} from './src/client/workspace/parts/navigation-guard.ts';import {setWorkbenchTheme} from './src/client/workspace/parts/theme/workbench-theme.ts';import './src/client/style.css';
 const calls=[],data={content:'password: keep-secret\\nport: 80\\n',md5:'m1',type:'yaml'};let configRows=[{dataId:'app.yaml',group:'G'}],serviceRows=[{name:'app',groupName:'G',ipCount:2,healthyInstanceCount:1}];let resolvePending;let delayed=false;let failDelete=false;let missingConfig=false;let lagReads=3;let instanceLag=0;let pendingInstance=null;const instanceList=[{ip:'127.0.0.1',port:8080,clusterName:'ALT',healthy:true,enabled:true,weight:1,metadata:{}}];
 const bridge={conversationId:'fixture',tables:()=>[],execute:async()=>{},sourceRequest:async(c,a,input,signal)=>{calls.push({connection:c.id,generation:c.generation,...input});if(delayed&&input.operation==='nacos-config'){return new Promise(resolve=>{resolvePending=()=>resolve({...data,content:'port: LATE'});signal?.addEventListener('abort',()=>{}, {once:true})})}
 switch(input.operation){case 'nacos-namespaces':return {items:[{namespace:'',namespaceShowName:'public'},{namespace:'other',namespaceShowName:'Other'}]};case 'nacos-configs':return {items:configRows,total:configRows.length};case 'nacos-config':if(missingConfig)throw Error('配置不存在或缺少完整版本信息。');return {...data};case 'nacos-preview':return {kind:input.kind,before:data.content,after:input.content,previewToken:'fixture',concurrencyProtection:input.kind==='update'?'cas':'best-effort',warning:'仅在执行前核对目标和版本；新增、删除不具备原子条件保护，检查后其他客户端仍可能修改配置。'};case 'nacos-write':if(input.kind==='delete'&&failDelete)throw Error('fixture delete rejected');data.content=input.content;data.md5='m2';return {saved:true,executionStatus:'succeeded'};case 'nacos-history':return input.historyId?{content:'port: 79',type:'yaml'}:{items:[{id:'1',md5:'old',lastModifiedTime:'2026'}],total:1};case 'nacos-listeners':return {listeners:{collectStatus:200,lisentersGroupkeyStatus:{'127.0.0.1':'md5'}}};case 'nacos-services':return {items:serviceRows,total:serviceRows.length};case 'nacos-service':return {clusters:[{name:'ALT'}]};case 'nacos-instances':if(pendingInstance){if(instanceLag>0){instanceLag--;if(instanceLag===0){Object.assign(instanceList[0],pendingInstance);pendingInstance=null}}else{Object.assign(instanceList[0],pendingInstance);pendingInstance=null}}return {list:instanceList.map(x=>({...x})),count:instanceList.length};case 'nacos-instance-write':pendingInstance={enabled:input.enabled};instanceLag=lagReads;return {serviceName:input.serviceName,group:input.group,clusterName:input.clusterName,ip:input.ip,port:input.port,enabled:input.enabled,executionStatus:'succeeded'};default:throw Error('unexpected '+input.operation)}}};
 function App(){const [id,setId]=useState('c1'),[generation,setGeneration]=useState('g1'),[mounted,setMounted]=useState(true),[live,setLive]=useState(true);window.fixture.pick=setId;const retained=location.search.includes('retained');return <><button id='switch' onClick={async()=>{if(await allowNavigation({connectionId:id}))setId(id==='c1'?'c2':'c1')}}>切换连接</button><button id='generation' onClick={()=>setGeneration(generation==='g1'?'g2':'g1')}>换代</button><button id='live' onClick={()=>setLive(value=>!value)}>连接状态</button><button id='unmount' onClick={()=>setMounted(false)}>卸载</button>{mounted&&(retained?<ConfirmationHost><RetainedWorkspaces scope={id} connectionId={id} knownIds={['c1','c2','c3']}><Mount key={id} connection={{id,generation,name:id,dialect:'nacos',environment:'sit',live,database:''}}/></RetainedWorkspaces></ConfirmationHost>:<Mount key={id} connection={{id,generation,name:id,dialect:'nacos',environment:'sit',live,database:''}}/>)}</>}
 function Mount({connection}){const [catalogRoot,setRoot]=useState('');const navigation=useWorkspaceNavigation();const bindings=useNacosBindings({host:bridge,connection,connections:[connection],conversationId:'fixture',navigation,catalogRoot,onCatalogRoot:setRoot});return <><aside><NacosTree bridge={bridge} connection={connection} onSelect={setRoot} selectedId={catalogRoot}/></aside><SourceWorkspace bridge={bridge} connection={connection} navigation={navigation} {...bindings}/></>}
 window.fixture={calls,data,setTheme:mode=>setWorkbenchTheme({paletteId:'mist-green',mode}),setDeleteFailure:value=>{failDelete=value},setConfigRows:rows=>{configRows=rows},setServiceRows:rows=>{serviceRows=rows},setMissingConfig:value=>{missingConfig=value},setInstanceLag:value=>{lagReads=value},delay:()=>{delayed=true},release:()=>resolvePending?.()};createRoot(document.getElementById('app')).render(<div className='db-workbench'><App/></div>);
`},bundle:true,platform:'browser',format:'esm',outfile:resolve(out,'fixture.js')})
const server=createServer(async(req,res)=>{res.setHeader('content-type',req.url.endsWith('.js')?'application/javascript':req.url.endsWith('.css')?'text/css':'text/html');res.end(req.url==='/fixture.js'?await readFile(resolve(out,'fixture.js')):req.url==='/fixture.css'?await readFile(resolve(out,'fixture.css')):'<html><body style="margin:0;height:100vh"><div id="app" style="height:100%"></div><link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script></body></html>')});await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
const browser=await launchBrowser({headless:true});const page=await browser.newPage({viewport:{width:1200,height:850}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
try{
 await page.goto('http://127.0.0.1:'+server.address().port);await page.getByRole('button',{name:'编辑',exact:true}).waitFor();
 // Repeated searches must request the server again even if criteria and page are unchanged.
 await page.getByRole('textbox',{name:'Group',exact:true}).fill('G');await page.getByRole('textbox',{name:'资源名称',exact:true}).fill('app');await page.getByRole('button',{name:'搜索',exact:true}).click();
 await page.waitForFunction(()=>window.fixture.calls.some(c=>c.operation==='nacos-configs'&&c.group==='G'&&c.dataId==='app'));
 const configCalls=await page.evaluate(()=>window.fixture.calls.filter(c=>c.operation==='nacos-configs').length);
 await page.evaluate(()=>window.fixture.setConfigRows([{dataId:'app-latest.yaml',group:'G'}]));await page.getByRole('button',{name:'搜索',exact:true}).click();await page.getByRole('cell',{name:'app-latest.yaml',exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>window.fixture.calls.filter(c=>c.operation==='nacos-configs').length),configCalls+1);
 await page.evaluate(()=>window.fixture.setConfigRows([{dataId:'app.yaml',group:'G'}]));await page.getByRole('textbox',{name:'资源名称',exact:true}).press('Enter');await page.getByRole('cell',{name:'app.yaml',exact:true}).waitFor();
 // Double-click opens the read-only detail view: body not editable, search available, no replace entry.
 await page.getByRole('cell',{name:'app.yaml',exact:true}).dblclick();
 await page.getByText('只读详情',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'详情',exact:true}).getAttribute('aria-pressed'),'true');
 const detailEditor=page.locator('.db-nacos-editor .cm-content:visible');await detailEditor.waitFor();assert.equal(await detailEditor.getAttribute('contenteditable'),'false');
 await detailEditor.click();await page.keyboard.type('SHOULD-NOT-APPEAR');assert.doesNotMatch(await detailEditor.innerText(),/SHOULD-NOT-APPEAR/);
 await page.getByRole('button',{name:'查找',exact:true}).click();const detailSearch=page.locator('.cm-search:visible');await detailSearch.waitFor();
 await detailSearch.locator('input[name=search]').click();await page.keyboard.type('port');await page.waitForFunction(()=>document.querySelector('.db-cm-search-count')?.textContent?.trim()==='1 / 1');
 assert.ok(await page.locator('.cm-searchMatch').count());assert.equal(await detailSearch.locator('button.db-cm-replace-toggle').count(),0);await page.screenshot({path:resolve(out,'detail-search.png')});
 await page.keyboard.press('Escape');await detailSearch.waitFor({state:'hidden'});
 // 正文拿到焦点后 Ctrl+F 同样能打开面板（只读正文补了 tabindex）。
 await detailEditor.click();await page.keyboard.press('Control+f');await detailSearch.waitFor();
 await page.keyboard.press('Escape');await detailSearch.waitFor({state:'hidden'});
 await page.getByRole('button',{name:'关闭页签',exact:true}).click();await page.getByRole('cell',{name:'app.yaml',exact:true}).waitFor();
 await page.screenshot({path:resolve(out,'overview.png')});await page.setViewportSize({width:560,height:850});await page.screenshot({path:resolve(out,'overview-narrow.png')});assert.equal(await page.locator('.db-nacos-overview').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);await page.setViewportSize({width:1200,height:850});await page.getByRole('button',{name:'新增配置',exact:true}).click();await page.getByRole('dialog',{name:'新增配置'}).getByLabel('Group',{exact:true}).fill('G');await page.getByRole('dialog',{name:'新增配置'}).getByLabel('Data ID',{exact:true}).fill('app.yaml');await page.getByRole('button',{name:'创建草稿',exact:true}).click();
 await page.getByRole('tab',{name:'总览',exact:true}).click();await page.getByRole('button',{name:'编辑',exact:true}).click();assert.equal(await page.getByRole('tab',{name:'app.yaml',exact:true}).count(),1);await page.getByRole('button',{name:'关闭页签',exact:true}).click();
 await page.getByRole('button',{name:'编辑',exact:true}).click();const editor=page.locator('.db-nacos-editor .cm-content:visible');
 // Toolbar button opens the panel with the replace row already expanded and visible.
 await page.getByRole('button',{name:'查找替换',exact:true}).click();await page.locator('.cm-search.db-replace-on:visible').waitFor();
 await page.waitForFunction(()=>{const el=document.querySelector('.cm-search.db-replace-on input[name=replace]');if(!el)return false;const r=el.getBoundingClientRect();return r.width>60&&r.height>10});
 await page.keyboard.press('Escape');await page.locator('.cm-search:visible').waitFor({state:'hidden'});
 // Edit view: Ctrl+F opens the shared panel, the replace switch expands it and replace-all really rewrites the draft.
 await editor.click();await page.keyboard.press('Control+f');const editSearch=page.locator('.cm-search:visible');await editSearch.waitFor();
 await editSearch.locator('input[name=search]').click();await page.keyboard.type('port');await editSearch.locator('button.db-cm-replace-toggle').click();
 await editSearch.locator('input[name=replace]').click();await page.keyboard.type('PORT');await page.screenshot({path:resolve(out,'replace-panel.png')});
 await editSearch.getByRole('button',{name:'全部替换',exact:true}).click();
 assert.match(await editor.innerText(),/PORT: 80/);await page.keyboard.press('Escape');await editSearch.waitFor({state:'hidden'});
 // Every supported format uses the same syntax highlighting and preview; only valid drafts request a token.
 const format=page.getByRole('combobox',{name:'配置格式',exact:true});assert.equal(await format.locator('option').count(),6);
 const examples=[['yaml','server:\n  port: 80\n  tls:\n    enabled: true','222\nkkk'],['json','{"port":80}','{"port":'],['properties','port=80','port=\\uBAD\\\n'],['xml','<root><port>80</port></root>','<root><port></root>'],['html','<ul><li>80<li>81</ul>','<p a="secret'],['text','plain text',null]];
 for(const [kind,valid,invalid] of examples){
   await format.selectOption(kind);await editor.fill(valid);await page.getByRole('button',{name:'预览发布',exact:true}).click();await page.getByRole('dialog',{name:'确认配置变更'}).waitFor();assert.equal(await page.getByRole('button',{name:'确认发布',exact:true}).isEnabled(),true);
   if(kind==='yaml'){await page.waitForFunction(()=>document.querySelectorAll('.db-nacos-editor .cm-line.db-indent-guide').length>=3);await page.waitForFunction(()=>document.querySelectorAll('.db-nacos-diff .cm-line.db-indent-guide').length>=1);const guide=await page.locator('.db-nacos-diff .cm-line.db-indent-guide').first().evaluate(el=>getComputedStyle(el,'::after').backgroundImage);assert.match(guide,/gradient/)}
   if(kind==='xml'||kind==='html'){assert.ok(await page.locator('.db-nacos-diff .cm-content span').count());await page.screenshot({path:resolve(out,kind+'-preview.png')})}
   if(kind==='text')await page.getByRole('dialog').getByText('纯文本不进行格式校验',{exact:true}).waitFor();
   await page.getByRole('button',{name:'取消',exact:true}).click();
   if(invalid){const calls=await page.evaluate(()=>window.fixture.calls.filter(c=>c.operation==='nacos-preview').length);await editor.fill(invalid);await page.getByRole('button',{name:'预览发布',exact:true}).click();await page.getByRole('alert').waitFor();assert.equal(await page.getByRole('button',{name:'确认发布',exact:true}).isDisabled(),true);assert.ok(await page.locator('.db-config-error-line').count());assert.equal(await page.evaluate(()=>window.fixture.calls.filter(c=>c.operation==='nacos-preview').length),calls);await page.getByRole('alert').getByRole('button').first().click();assert.ok(await page.locator('.db-nacos-diff .cm-content:focus').count());await page.getByRole('button',{name:'返回修改',exact:true}).click();await page.waitForFunction(()=>document.activeElement?.closest('.db-nacos-editor'));assert.equal((await editor.innerText()).trimEnd(),invalid.trimEnd())}
 }
 // A saved unknown type remains selectable and explicitly unvalidated, never changed by its filename.
 await editor.fill(await page.evaluate(()=>window.fixture.data.content));await format.selectOption('yaml');
 await page.evaluate(()=>window.fixture.data.type='customType');await page.getByRole('button',{name:'刷新核对',exact:true}).click();await format.locator('option[value="customType"]').waitFor({state:'attached'});assert.equal(await format.inputValue(),'customType');await page.getByText('此配置类型未校验，按原类型保存',{exact:true}).waitFor();
 await page.evaluate(()=>window.fixture.data.type='yaml');await page.getByRole('button',{name:'刷新核对',exact:true}).click();await page.waitForFunction(()=>document.querySelector('[aria-label="配置格式"]').value==='yaml');
 // Old preview is removed on disconnect/generation change, with dirty text preserved.
 await editor.fill('port: 9000');await page.getByRole('button',{name:'预览发布',exact:true}).click();await page.getByRole('dialog',{name:'确认配置变更'}).waitFor();await page.locator('#live').evaluate(node=>node.click());await page.getByRole('dialog').waitFor({state:'detached'});assert.match(await editor.textContent(),/9000/);assert.equal(await page.getByRole('button',{name:'预览发布',exact:true}).isDisabled(),true);
 await page.locator('#live').evaluate(node=>node.click());await page.getByRole('dialog',{name:'远端与草稿差异'}).waitFor();await page.getByRole('button',{name:'取消',exact:true}).click();await page.getByRole('button',{name:'预览发布',exact:true}).click();await page.getByRole('dialog',{name:'确认配置变更'}).waitFor();await page.locator('#generation').evaluate(node=>node.click());await page.getByRole('dialog',{name:'远端与草稿差异'}).waitFor();assert.equal(await page.getByRole('button',{name:'确认发布',exact:true}).count(),0);assert.match(await editor.textContent(),/9000/);await page.getByRole('button',{name:'取消',exact:true}).click();
 await page.getByRole('combobox',{name:'配置格式',exact:true}).selectOption('json');await editor.fill('{"port":');const previews=await page.evaluate(()=>window.fixture.calls.filter(c=>c.operation==='nacos-preview').length);await page.getByRole('button',{name:'预览发布',exact:true}).click();await page.getByRole('alert').filter({hasText:'JSON 格式错误'}).waitFor();assert.equal(await page.getByRole('button',{name:'确认发布',exact:true}).isDisabled(),true);assert.ok(await page.locator('.db-config-error-line').count());assert.equal(await page.evaluate(()=>window.fixture.calls.filter(c=>c.operation==='nacos-preview').length),previews);assert.match(await editor.textContent(),/port/);await page.getByRole('button',{name:'返回修改',exact:true}).click();
 await page.getByRole('combobox',{name:'配置格式',exact:true}).selectOption('yaml');await editor.fill(await page.evaluate(()=>window.fixture.data.content));await editor.click();await page.keyboard.press('Control+End');await page.keyboard.type('# local draft');
 await page.locator('#switch').click();await page.getByRole('dialog',{name:'放弃配置修改'}).getByRole('button',{name:'取消',exact:true}).click();assert.equal(await page.getByRole('tab',{name:/app.yaml/}).count(),1);
 await page.getByRole('button',{name:'关闭页签',exact:true}).click();await page.getByRole('dialog',{name:'关闭配置'}).getByRole('button',{name:'取消',exact:true}).click();assert.equal(await page.getByRole('tab',{name:/app.yaml/}).count(),1);
 const previewCalls=await page.evaluate(()=>window.fixture.calls.filter(c=>c.operation==='nacos-preview').length);
 await editor.click();await page.keyboard.press('Control+A');await page.keyboard.insertText('password: secret');await page.keyboard.press('Enter');await page.keyboard.type('[');
 await page.getByRole('button',{name:'预览发布',exact:true}).click();await page.getByRole('alert').filter({hasText:'格式错误'}).waitFor();
 assert.equal(await page.getByRole('dialog',{name:'确认配置变更'}).count(),1);assert.equal(await page.getByRole('button',{name:'确认发布',exact:true}).isDisabled(),true);assert.ok(await page.locator('.db-config-issue-inline').count());await page.getByRole('button',{name:'返回修改',exact:true}).click();
 assert.equal(await page.evaluate(()=>window.fixture.calls.filter(c=>c.operation==='nacos-preview').length),previewCalls);
 // Structured YAML errors stay in a non-submittable diff, preserving the original draft.
 await editor.fill('222\nkkk\nkkk kkk\n\n333');await page.getByRole('button',{name:'预览发布',exact:true}).click();
 await page.getByRole('alert').filter({hasText:'顶层键值对象'}).waitFor();assert.equal(await page.getByRole('button',{name:'确认发布',exact:true}).isDisabled(),true);
 await page.screenshot({path:resolve(out,'invalid-preview.png')});await page.evaluate(()=>window.fixture.setTheme('dark'));await page.waitForFunction(()=>document.querySelector('[data-db-scheme="dark"]'));await page.screenshot({path:resolve(out,'invalid-preview-dark.png')});await page.evaluate(()=>window.fixture.setTheme('light'));await page.waitForFunction(()=>document.querySelector('[data-db-scheme="light"]'));
 await page.setViewportSize({width:560,height:850});assert.equal(await page.getByRole('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);await page.screenshot({path:resolve(out,'invalid-preview-narrow.png')});await page.setViewportSize({width:1200,height:850});
 await page.getByRole('button',{name:'返回修改',exact:true}).click();assert.match(await editor.textContent(),/kkk/);
 // Three separated changes: unchanged ranges collapse, expand on click, first change is visible on open, keyboard and buttons navigate both sides, including a deleted final line.
 const previous=await page.evaluate(()=>({...window.fixture.data}));const original=Array.from({length:100},(_,i)=>'key'+i+': '+i).join('\n');
 await page.evaluate(content=>{window.fixture.data.content=content},original);
 const changed=original.split('\n');changed[1]='key1: 1001';changed[55]='key55: 5555';changed.pop();await editor.fill(changed.join('\n'));await page.getByRole('button',{name:'预览发布',exact:true}).click();
 const nav=page.getByRole('region',{name:'差异导航',exact:true});await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='差异导航');
 const collapsed=page.locator('.db-nacos-diff .cm-collapsedLines');
 await page.waitForFunction(()=>document.querySelectorAll('.db-nacos-diff .cm-collapsedLines').length===4);
 assert.match(await collapsed.first().textContent(),/行未修改.*点击展开/);
 const diffBox=await page.locator('.db-nacos-diff').boundingBox(),firstChange=await page.locator('.db-nacos-diff .cm-changedLine').first().boundingBox();
 assert.ok(diffBox&&firstChange&&firstChange.y>=diffBox.y&&firstChange.y<diffBox.y+diffBox.height,'first change is visible without scrolling');
 await collapsed.first().click();
 await page.waitForFunction(()=>[...document.querySelectorAll('.db-nacos-diff .cm-content')].every(node=>node.textContent.includes('key4: 4')));
 assert.equal(await page.locator('.db-nacos-diff .cm-collapsedLines').count(),1);
 await page.keyboard.press('ArrowDown');await nav.getByText('1 / 3 处变更',{exact:true}).waitFor();await page.keyboard.press('ArrowDown');await nav.getByText('2 / 3 处变更',{exact:true}).waitFor();
 await page.waitForFunction(()=>document.querySelector('.db-nacos-diff').scrollTop>0);
 await page.getByRole('button',{name:'下一处变更',exact:true}).click();await nav.getByText('3 / 3 处变更',{exact:true}).waitFor();await page.keyboard.press('ArrowUp');await nav.getByText('2 / 3 处变更',{exact:true}).waitFor();await page.getByRole('button',{name:'上一处变更',exact:true}).click();await nav.getByText('1 / 3 处变更',{exact:true}).waitFor();
 await page.getByRole('button',{name:'取消',exact:true}).click();
 // Empty-side changes and unchanged content use the same navigation and never publish.
 await format.selectOption('text');
 for(const [before,after] of [['','added'],['removed',''],['last line','last line changed'],['same','same']]){
   await page.evaluate(content=>{window.fixture.data.content=content},before);await editor.fill(after);await page.getByRole('button',{name:'预览发布',exact:true}).click();await page.getByRole('dialog').waitFor();
   await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='差异导航');
   if(before===after){await nav.getByText('无内容变更',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'下一处变更',exact:true}).isDisabled(),true)}
   else{await page.keyboard.press('ArrowDown');await nav.getByText('1 / 1 处变更',{exact:true}).waitFor();await page.keyboard.press('ArrowDown');await nav.getByText('1 / 1 处变更',{exact:true}).waitFor();await page.keyboard.press('ArrowUp');await nav.getByText('1 / 1 处变更',{exact:true}).waitFor()}
   await page.getByRole('button',{name:'取消',exact:true}).click();
 }
 await format.selectOption('yaml');await page.evaluate(data=>Object.assign(window.fixture.data,data),previous);
 await editor.click();await page.keyboard.press('Control+A');await page.keyboard.insertText('password: keep-secret');await page.keyboard.press('Enter');await page.keyboard.insertText('port: 80');await page.keyboard.press('Enter');await page.keyboard.insertText('# local draft');
 await page.getByRole('button',{name:'预览发布',exact:true}).click();await page.getByRole('dialog',{name:'确认配置变更'}).waitFor();await page.getByText('更新使用 CAS 核对审批版本。',{exact:true}).waitFor();await page.screenshot({path:resolve(out,'preview.png')});await page.getByRole('button',{name:'取消',exact:true}).click();assert.equal(await page.evaluate(()=>window.fixture.calls.filter(c=>c.operation==='nacos-write').length),0);
 await page.getByRole('button',{name:'预览发布',exact:true}).click();await page.getByRole('button',{name:'确认发布',exact:true}).click();await page.waitForFunction(()=>window.fixture.data.md5==='m2');await page.getByRole('button',{name:'预览发布',exact:true}).waitFor({state:'visible'});
 await page.getByRole('tab',{name:'总览',exact:true}).click();await page.getByRole('button',{name:'新增配置',exact:true}).click();await page.getByRole('dialog',{name:'新增配置'}).getByLabel('Group',{exact:true}).fill('G');await page.getByRole('dialog',{name:'新增配置'}).getByLabel('Data ID',{exact:true}).fill('app.yaml');await page.getByRole('button',{name:'创建草稿',exact:true}).click();assert.equal(await page.getByRole('tab',{name:'app.yaml',exact:true}).count(),1);assert.match(await editor.textContent(),/local draft/);
 // A successful delete closes a dirty page without a second leave confirmation; failed delete keeps it open.
 await editor.click();await page.keyboard.press('Control+End');await page.keyboard.type('# delete draft');
 await page.evaluate(()=>window.fixture.setDeleteFailure(true));await page.getByRole('button',{name:'更多配置操作',exact:true}).click();await page.getByRole('menuitem',{name:'预览删除',exact:true}).click();await page.getByText(/新增、删除不具备原子条件保护/).waitFor();await page.getByRole('button',{name:'确认删除',exact:true}).click();await page.getByText('fixture delete rejected',{exact:true}).waitFor();assert.equal(await page.getByRole('tab',{name:'app.yaml',exact:true}).count(),1);
 await page.evaluate(()=>window.fixture.setDeleteFailure(false));const deleteDialogs=[];const rejectUnexpected=d=>{deleteDialogs.push(d.message());void d.dismiss()};page.on('dialog',rejectUnexpected);await page.getByRole('button',{name:'确认删除',exact:true}).click();await page.getByRole('tab',{name:'app.yaml',exact:true}).waitFor({state:'detached'});page.off('dialog',rejectUnexpected);assert.deepEqual(deleteDialogs,[]);
 await page.getByRole('tab',{name:'总览',exact:true}).click();await page.getByRole('button',{name:'编辑',exact:true}).click();await editor.waitFor();
 assert.equal(await page.getByRole('tab',{name:'app.yaml',exact:true}).count(),1);
 await page.getByRole('tab',{name:'总览',exact:true}).click();await page.getByRole('button',{name:'历史',exact:true}).click();
 assert.equal(await page.getByRole('tab',{name:'app.yaml',exact:true}).count(),1);assert.equal(await page.getByRole('tab',{name:/app\.yaml ·/}).count(),0);
 await page.getByRole('button',{name:'编辑',exact:true}).click();await editor.click();await page.keyboard.press('Control+End');await page.keyboard.type(' DIRTY');
 await page.getByRole('button',{name:'历史',exact:true}).click();assert.equal(await page.getByRole('tab',{name:'app.yaml',exact:true}).count(),1);
 assert.match(await page.locator('.db-nacos-editor .cm-content').textContent(),/DIRTY/);
 await page.getByRole('button',{name:'编辑',exact:true}).click();await editor.click();await page.keyboard.press('Control+End');
 for (let i=0;i<' DIRTY'.length;i++) await page.keyboard.press('Backspace');
 await page.getByRole('tab',{name:'总览',exact:true}).click();
 // 左树只标识命名空间：没有「配置管理/服务发现」子节点。
 assert.equal(await page.locator('aside').getByText('配置管理',{exact:true}).count(),0);
 assert.equal(await page.locator('aside').getByText('服务发现',{exact:true}).count(),0);
 assert.equal(await page.locator('aside .db-schema-node').count(),0);
 await page.locator('aside').getByRole('button',{name:'Other',exact:true}).click();
 await page.getByRole('heading',{name:'Other',exact:true,level:3}).waitFor();
 assert.equal(await page.getByRole('combobox',{name:'Namespace',exact:true}).count(),0);
 assert.equal(await page.getByRole('combobox',{name:'功能',exact:true}).count(),0);
 const configFeatureTab=page.getByRole('tab',{name:'配置管理',exact:true}),namingFeatureTab=page.getByRole('tab',{name:'服务发现',exact:true});
 assert.equal(await configFeatureTab.getAttribute('aria-selected'),'true');
 // 服务发现页签：无新增配置、无三点菜单、无操作记录；列为 服务名/Group/实例数/健康实例/操作。
 await namingFeatureTab.click();
 await page.waitForFunction(()=>document.querySelector('.db-nacos-overview .db-grid thead')?.textContent?.includes('实例数'));
 assert.deepEqual(await page.locator('.db-nacos-overview .db-grid thead th').allTextContents(),['服务名','Group','实例数','健康实例','操作']);
 assert.equal(await page.getByRole('button',{name:'新增配置',exact:true}).count(),0);
 assert.equal(await page.getByRole('button',{name:'操作记录',exact:true}).count(),0);
 assert.equal(await page.locator('.db-nacos-overview .db-resource-heading .db-icon-button').count(),0);
 await page.getByRole('cell',{name:'app',exact:true}).waitFor();
 const appServiceRow=page.locator('.db-nacos-overview .db-grid tbody tr').filter({hasText:'app'}).first();
 assert.deepEqual((await appServiceRow.locator('td').allTextContents()).slice(0,4),['app','G','2','1']);
 await page.evaluate(()=>window.fixture.setServiceRows([{name:'app',groupName:'G'}]));
 await page.getByRole('button',{name:'搜索',exact:true}).click();
 await page.waitForFunction(()=>{const row=[...document.querySelectorAll('.db-nacos-overview .db-grid tbody tr')].find(tr=>tr.textContent.includes('app'));return row&&[...row.querySelectorAll('td')].slice(2,4).every(td=>td.textContent.trim()==='—')});
 await page.evaluate(()=>window.fixture.setServiceRows([{name:'app',groupName:'G',ipCount:2,healthyInstanceCount:1}]));
 await page.getByRole('textbox',{name:'资源名称',exact:true}).press('Enter');await page.getByRole('cell',{name:'app',exact:true}).waitFor();
 // 切换命名空间保留当前功能页签。
 await page.locator('aside').getByRole('button',{name:'public',exact:true}).click();await page.getByRole('heading',{name:'public',exact:true,level:3}).waitFor();
 assert.equal(await namingFeatureTab.getAttribute('aria-selected'),'true');
 await page.locator('aside').getByRole('button',{name:'Other',exact:true}).click();await page.getByRole('heading',{name:'Other',exact:true,level:3}).waitFor();
 await configFeatureTab.click();await page.waitForFunction(()=>document.querySelector('.db-nacos-overview .db-grid thead')?.textContent?.includes('Data ID'));
 assert.equal(await page.getByRole('button',{name:'新增配置',exact:true}).count(),1);
 // 历史列表行内直接「与当前比对」；详情按钮二态切换；当前配置缺失时就地提示且历史内容可读。
 await page.getByRole('button',{name:'历史',exact:true}).click();
 await page.getByRole('button',{name:'与当前比对',exact:true}).click();
 await page.getByLabel('配置差异',{exact:true}).waitFor();
 const compareToggle=page.getByRole('button',{name:'查看内容',exact:true});assert.equal(await compareToggle.getAttribute('aria-pressed'),'true');
 await compareToggle.click();
 await page.evaluate(()=>window.fixture.setMissingConfig(true));
 await page.getByRole('button',{name:'与当前配置比对',exact:true}).click();
 await page.getByText('当前配置不存在或缺少完整版本信息，无法与当前比对。历史版本内容仍可查看。',{exact:true}).waitFor();
 assert.ok(await page.locator('.db-tab-body:not([hidden]) .db-nacos-editor .cm-content').count()>=1);
 await page.evaluate(()=>window.fixture.setMissingConfig(false));
 await page.getByRole('button',{name:'查看内容',exact:true}).click();
 await page.getByRole('tab',{name:'总览',exact:true}).click();await page.getByRole('button',{name:'监听者',exact:true}).click();await page.getByRole('button',{name:'监听采样说明'}).click();await page.getByText(/空列表不代表/).waitFor();await page.keyboard.press('Escape');assert.equal(await page.evaluate(()=>window.fixture.calls.filter(c=>c.operation==='nacos-config'&&c.kind==='listeners').length),0);
 await page.getByRole('tab',{name:'总览',exact:true}).click();await namingFeatureTab.click();await page.waitForFunction(()=>document.querySelector('.db-nacos-overview .db-grid thead')?.textContent?.includes('实例数'));await page.getByRole('cell',{name:'app',exact:true}).waitFor();
 const serviceCalls=await page.evaluate(()=>window.fixture.calls.filter(c=>c.operation==='nacos-services').length);
 await page.evaluate(()=>window.fixture.setServiceRows([{name:'app-latest',groupName:'G'}]));await page.getByRole('button',{name:'搜索',exact:true}).click();await page.getByRole('cell',{name:'app-latest',exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>window.fixture.calls.filter(c=>c.operation==='nacos-services').length),serviceCalls+1);
 await page.evaluate(()=>window.fixture.setServiceRows([{name:'app',groupName:'G',ipCount:2,healthyInstanceCount:1}]));await page.getByRole('textbox',{name:'资源名称',exact:true}).press('Enter');await page.getByRole('cell',{name:'app',exact:true}).waitFor();await page.getByRole('button',{name:'详情',exact:true}).click();
 const servicePane=page.locator('.db-tab-body:not([hidden])');
 await servicePane.getByText('127.0.0.1',{exact:true}).waitFor();assert.equal(await page.evaluate(()=>window.fixture.calls.some(c=>c.operation==='nacos-instances'&&c.clusterName==='DEFAULT')),false);
 await page.screenshot({path:resolve(out,'service.png')});await page.evaluate(()=>window.fixture.setTheme('dark'));await page.waitForFunction(()=>document.querySelector('[data-db-scheme="dark"]'));await page.screenshot({path:resolve(out,'service-dark.png')});await page.evaluate(()=>window.fixture.setTheme('light'));await page.waitForFunction(()=>document.querySelector('[data-db-scheme="light"]'));
 // 实例上下线：确认一次即写一次；服务端列表约几百毫秒后才翻转，界面先按回执改行，再静默对账，行不消失不跳动。
 const instanceRow=servicePane.locator('.db-grid tbody tr').filter({hasText:'127.0.0.1'});
 await instanceRow.getByText('已启用',{exact:true}).waitFor();
 const rowBoxBefore=await instanceRow.boundingBox();
 await instanceRow.getByRole('button',{name:'下线',exact:true}).click();
 await page.getByRole('dialog',{name:'下线实例'}).getByRole('button',{name:'下线',exact:true}).click();
 await page.waitForFunction(()=>window.fixture.calls.filter(c=>c.operation==='nacos-instance-write').length===1);
 await instanceRow.getByText('已停用',{exact:true}).waitFor();
 assert.equal(await servicePane.getByText('正在读取…',{exact:true}).count(),0);
 const rowBoxAfter=await instanceRow.boundingBox();assert.ok(rowBoxBefore&&rowBoxAfter&&Math.abs(rowBoxAfter.y-rowBoxBefore.y)<=0.5,'instance row must not jump while reconciling');
 assert.equal(await servicePane.getByRole('button',{name:'处理中…',exact:true}).count(),1);
 await instanceRow.getByRole('button',{name:'上线',exact:true}).waitFor({timeout:6000});
 assert.equal(await page.evaluate(()=>window.fixture.calls.filter(c=>c.operation==='nacos-instance-write').length),1);
 assert.ok((await page.evaluate(()=>window.fixture.calls.filter(c=>c.operation==='nacos-instances').length))>=3,'reconcile polls silently until the server list reflects the change');
 assert.equal(await instanceRow.getByText('已停用',{exact:true}).count(),1);
 assert.equal(await servicePane.getByText(/服务端实例列表尚未反映本次变更/).count(),0);
 // 对账超时：保留本地状态并提示，不自动重发写请求。
 await page.evaluate(()=>window.fixture.setInstanceLag(999));
 await instanceRow.getByRole('button',{name:'上线',exact:true}).click();
 await page.getByRole('dialog',{name:'上线实例'}).getByRole('button',{name:'上线',exact:true}).click();
 await servicePane.getByText('服务端实例列表尚未反映本次变更，请稍后刷新核对。',{exact:true}).waitFor({timeout:9000});
 assert.equal(await page.evaluate(()=>window.fixture.calls.filter(c=>c.operation==='nacos-instance-write').length),2);
 assert.equal(await instanceRow.getByText('已启用',{exact:true}).count(),1);
 await instanceRow.getByRole('button',{name:'下线',exact:true}).waitFor();
 await page.getByRole('tab',{name:'app.yaml',exact:true}).first().click();await page.getByRole('button',{name:'编辑',exact:true}).click();assert.match(await editor.textContent(),/local draft/);await page.evaluate(()=>window.fixture.delay());await page.getByRole('button',{name:'刷新核对',exact:true}).click();await page.locator('#generation').evaluate(node=>node.click());await page.evaluate(()=>window.fixture.release());await page.locator('#unmount').click();assert.deepEqual(errors,[]);
 // Retained real Nacos editors keep drafts across three connection owners.
 await page.goto('http://127.0.0.1:'+server.address().port+'/?retained');
 await page.getByRole('button',{name:'编辑',exact:true}).click();
 const retainedEditor=page.locator('.db-nacos-editor:visible .cm-content');await retainedEditor.waitFor();
 await retainedEditor.click();await page.keyboard.press('Control+End');await page.keyboard.type('\n# owner-c1-draft');
 for(const id of ['c2','c3']){await page.evaluate(id=>window.fixture.pick(id),id);await page.getByRole('button',{name:'编辑',exact:true}).waitFor();assert.equal(await page.locator('[role=dialog]:visible').count(),0)}
 await page.evaluate(()=>window.fixture.pick('c1'));await retainedEditor.waitFor();assert.match(await retainedEditor.textContent(),/owner-c1-draft/);
 assert.equal(await page.locator('[role=dialog]:visible').count(),0);
 await page.getByRole('button',{name:'关闭页签',exact:true}).click();
 await page.getByRole('dialog',{name:'关闭配置',exact:true}).waitFor();await page.getByRole('button',{name:'取消',exact:true}).click();assert.match(await retainedEditor.textContent(),/owner-c1-draft/);
 await page.getByRole('button',{name:'关闭页签',exact:true}).click();await page.getByRole('button',{name:'放弃并关闭',exact:true}).click();await retainedEditor.waitFor({state:'hidden'});
 const result={status:'PASS',checks:['retained three-connection dirty draft preservation and scoped close discard','new and edit reuse one config tab and invalid JSON preserves draft without preview request','successful delete closes dirty tab without extra confirmation and failed delete preserves tab','one config tab for edit history and listeners','dirty draft survives in-tab history','invalid YAML and scalar configuration show inline errors in blocked diff; light dark narrow themes; arrows navigate separated changes and EOF deletion','repeated config and service searches fetch latest remote rows by click and Enter','double-click opens the read-only detail view: same page as edit, body locked, search works, no replace entry','ctrl+f opens the shared panel and replace-all rewrites the draft','narrow filters without horizontal overflow and light/dark screenshots','shared tree and workspace Namespace/feature navigation','dirty close and connection cancel','preview cancellation no write','six format preview validation, error locations, XML/HTML highlighting, Text/unknown notices, first-open keyboard focus and stale preview invalidation','confirmed publish','namespace-scoped history Diff','listeners without redundant config read','service instance fields','generation and unmount late read'],pageErrors:errors};await writeFile(resolve(out,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{await browser.close();await new Promise(ok=>server.close(ok))}
