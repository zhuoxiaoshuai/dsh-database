import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {build} from 'esbuild'

const out=resolve('artifacts/ui/nacos-diff');await mkdir(out,{recursive:true})
await build({stdin:{resolveDir:resolve('.'),sourcefile:'nacos-diff-fixture.tsx',loader:'tsx',contents:`
 import React,{useMemo,useState} from 'react';import {createRoot} from 'react-dom/client';
 import {ConfigEditor,ConfigDiff} from './src/client/nacos/config-editor.tsx';
 import {diagnoseNacosConfigFormat} from './src/shared/nacos-config-format.mjs';
 import {useWorkbenchTheme} from './src/client/workspace/parts/theme/use-workbench-theme.ts';
 import {setWorkbenchTheme} from './src/client/workspace/parts/theme/workbench-theme.ts';
 import './src/client/style.css';
 const original=Array.from({length:100},(_,i)=>'key'+i+': '+i).join('\\n');
 const changedLines=original.split('\\n');changedLines[1]='key1: 1001';changedLines[55]='key55: 5555';changedLines.pop();
 const changed=changedLines.join('\\n');
 const nestedEditor='server:\\n  port: 8080\\n  tls:\\n    enabled: true';
 const nestedBefore='server:\\n  port: 79\\n  tls:\\n    enabled: false';
 const nestedAfter='server:\\n  port: 80\\n  tls:\\n    enabled: true';
 const wideLine=tag=>tag+'-'+'abcdefghij'.repeat(26)+(tag==='line10'||tag==='line30'||tag==='line50'?' OLD_CHANGE_MARKER_'+tag+'_xxxxxxxxxxxxxxxxxxxx':' OLD_TAIL_'+tag)+' tail-'.repeat(8);
 const isChangedLine=i=>(i>=10&&i<=19)||(i>=30&&i<=39)||(i>=50&&i<=59);
 const wideBefore=Array.from({length:80},(_,i)=>isChangedLine(i)?wideLine('line'+i):'k'+i+': '+'x'.repeat(150+(i%4)*20)).join('\\n');
 const wideAfter=wideBefore.split('\\n').map((line,i)=>{if(!isChangedLine(i))return line;if(i===10||i===30||i===50)return line.replace('OLD_CHANGE_MARKER_','NEW_CHANGE_MARKER_');return line.replace('OLD_TAIL_','NEW_TAIL_')}).join('\\n');
 const multiBefore='x: 1 | mid: 2 | y: 3';
 const multiAfter='x: 9 | mid: 2 | y: 8';
 const nearBefore='NEAR_OLD '+'q'.repeat(420);
 const nearAfter='NEAR_NEW '+'q'.repeat(420);
 const tailBefore='z'.repeat(320)+'OLD'+'tail'+'\\n'+'w'.repeat(500);
 const tailAfter='z'.repeat(320)+'NEW'+'tail'+'\\n'+'w'.repeat(500);
 const editBefore='a: 1\\nb: 2\\nc: 3';
 const editAfter='a: 9\\nb: 2\\nc: 8';
 const makeIssue=line=>({from:0,to:0,line,column:1,message:'模拟格式问题',code:'E_TEST'});
 const issueLong=makeIssue(15),issueSame=makeIssue(70);
 const issueEditBase=Array.from({length:40},(_,i)=>'key'+i+': '+i);issueEditBase[14]='bad: @x';
 const issueEditBefore=issueEditBase.map((line,i)=>i===1?'key1: 1':i===24?'key24: 24':line).join('\\n');
 const issueEditAfter=issueEditBase.map((line,i)=>i===1?'key1: 9':i===24?'key24: 99':line).join('\\n');
 let editValueRef=editAfter,editChanges=0,setDynamicIssuesRef=()=>{};
 function IssueEditCase(){const [value,setValue]=useState(issueEditAfter);const issues=useMemo(()=>diagnoseNacosConfigFormat(value,'yaml'),[value]);return <div data-case='issue-edit' style={{display:'flex',flexDirection:'column',minHeight:0,flexShrink:0}}><ConfigDiff before={issueEditBefore} after={value} type='yaml' issues={issues} editable onChange={setValue}/></div>}
 function App(){const theme=useWorkbenchTheme();const [editorValue,setEditorValue]=useState(nestedEditor);const [editValue,setEditValue]=useState(editAfter);const [dynamicIssues,setDynamicIssues]=useState([]);setDynamicIssuesRef=setDynamicIssues;return <div className={'db-workbench'+(theme.dark?' db-dark':'')} {...theme.attributes} style={{...theme.style,minHeight:'100%',display:'flex',flexDirection:'column',gap:12,padding:12,boxSizing:'border-box'}}>
   <div data-case='editor' style={{display:'flex',flexDirection:'column',height:170,minHeight:0,flexShrink:0}}><ConfigEditor value={editorValue} type='yaml' onChange={setEditorValue}/></div>
   <div data-case='long' style={{display:'flex',flexDirection:'column',minHeight:0,flexShrink:0}}><ConfigDiff before={original} after={changed} type='text' autoFocus/></div>
   <div data-case='issue-long' style={{display:'flex',flexDirection:'column',minHeight:0,flexShrink:0}}><ConfigDiff before={original} after={changed} type='text' issues={[issueLong]}/></div>
   <div data-case='issue-same' style={{display:'flex',flexDirection:'column',minHeight:0,flexShrink:0}}><ConfigDiff before={original} after={original} type='text' issues={[issueSame]}/></div>
   <div data-case='same-clean' style={{display:'flex',flexDirection:'column',minHeight:0,flexShrink:0}}><ConfigDiff before={original} after={original} type='text'/></div>
   <div data-case='issue-dynamic' style={{display:'flex',flexDirection:'column',minHeight:0,flexShrink:0}}><ConfigDiff before={original} after={changed} type='text' issues={dynamicIssues}/></div>
   <IssueEditCase/>
   <div data-case='nested' style={{display:'flex',flexDirection:'column',minHeight:0,flexShrink:0}}><ConfigDiff before={nestedBefore} after={nestedAfter} type='yaml'/></div>
   <div data-case='wide' style={{display:'flex',flexDirection:'column',minHeight:0,flexShrink:0}}><ConfigDiff before={wideBefore} after={wideAfter} type='text'/></div>
   <div data-case='multi' style={{display:'flex',flexDirection:'column',minHeight:0,flexShrink:0}}><ConfigDiff before={multiBefore} after={multiAfter} type='text'/></div>
   <div data-case='near' style={{display:'flex',flexDirection:'column',minHeight:0,flexShrink:0}}><ConfigDiff before={nearBefore} after={nearAfter} type='text'/></div>
   <div data-case='tail' style={{display:'flex',flexDirection:'column',minHeight:0,flexShrink:0}}><ConfigDiff before={tailBefore} after={tailAfter} type='text'/></div>
   <div data-case='edit' style={{display:'flex',flexDirection:'column',minHeight:0,flexShrink:0}}><ConfigDiff before={editBefore} after={editValue} type='text' editable onChange={value=>{editValueRef=value;editChanges++;setEditValue(value)}}/></div>
   <div data-case='readonly-edit' style={{display:'flex',flexDirection:'column',minHeight:0,flexShrink:0}}><ConfigDiff before={editBefore} after={editAfter} type='text'/></div>
   <div data-case='dialog' className='db-dialog db-dialog-wide' style={{width:880,maxWidth:'100%',height:680,position:'relative',left:'auto',top:'auto',transform:'none',flexShrink:0}}><div className='db-dialog-body'><ConfigDiff before={wideBefore} after={wideAfter} type='text'/></div></div>
 </div>}
 window.fixture={setTheme:mode=>setWorkbenchTheme({paletteId:'mist-green',mode}),getEdit:()=>editValueRef,getEditChanges:()=>editChanges,setDynamicIssue:on=>setDynamicIssuesRef(on?[issueLong]:[])};createRoot(document.getElementById('app')).render(<App/>);
`},bundle:true,platform:'browser',format:'esm',outfile:resolve(out,'fixture.js')})
const server=createServer(async(req,res)=>{res.setHeader('content-type',req.url.endsWith('.js')?'application/javascript':req.url.endsWith('.css')?'text/css':'text/html');res.end(req.url==='/fixture.js'?await readFile(resolve(out,'fixture.js')):req.url==='/fixture.css'?await readFile(resolve(out,'fixture.css')):'<html><body style="margin:0;height:100vh"><div id="app" style="height:100%"></div><link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script></body></html>')});await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
const browser=await launchBrowser({headless:true});const page=await browser.newPage({viewport:{width:1200,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
try{
 await page.goto('http://127.0.0.1:'+server.address().port);await page.locator('[data-case=long] .db-nacos-diff').waitFor();
 // 编辑器缩进对齐线：server 行无装饰；两个 2 空格行 1 级；4 空格行 2 级；实际渲染 ::after 渐变线。
 const editorGuides=await page.locator('[data-case=editor] .cm-line.db-indent-guide').evaluateAll(nodes=>nodes.map(node=>({text:node.textContent,levels:getComputedStyle(node).getPropertyValue('--db-indent-levels').trim(),step:getComputedStyle(node).getPropertyValue('--db-indent-step').trim(),background:getComputedStyle(node,'::after').backgroundImage})));
 assert.equal(editorGuides.length,3);assert.deepEqual(editorGuides.map(item=>item.text),['  port: 8080','  tls:','    enabled: true']);assert.deepEqual(editorGuides.map(item=>item.levels),['1','1','2']);assert.ok(editorGuides.every(item=>item.step==='2'&&/gradient/.test(item.background)));
 // 差异区同样有对齐线。
 const nestedGuides=await page.locator('[data-case=nested] .cm-line.db-indent-guide').count();assert.ok(nestedGuides>=6);
 const nestedBackground=await page.locator('[data-case=nested] .cm-line.db-indent-guide').first().evaluate(node=>getComputedStyle(node,'::after').backgroundImage);assert.match(nestedBackground,/gradient/);
 // 长 diff：未修改段落折叠成栏（左右各 2 段），文案本地化，首处变更直接可见。
 const longPanel=page.locator('[data-case=long] .db-config-diff-panel'),longDiff=page.locator('[data-case=long] .db-nacos-diff');
 const collapsed=longDiff.locator('.cm-collapsedLines');await page.waitForFunction(()=>document.querySelectorAll('[data-case=long] .cm-collapsedLines').length===4);
 assert.match(await collapsed.first().textContent(),/行未修改.*点击展开/);
 const diffBox=await longDiff.boundingBox(),firstChange=await longDiff.locator('.cm-changedLine').first().boundingBox();
 assert.ok(diffBox&&firstChange&&firstChange.y>=diffBox.y&&firstChange.y<diffBox.y+diffBox.height,'first change is visible without scrolling');
 await collapsed.first().click();await page.waitForFunction(()=>[...document.querySelectorAll('[data-case=long] .cm-content')].every(node=>node.textContent.includes('key4: 4')));
 assert.equal(await longDiff.locator('.cm-collapsedLines').count(),1);
 await page.waitForFunction(()=>[...document.querySelectorAll('[data-case=long] .cm-content')].every(node=>node.textContent.includes('key4: 4')));
 // 键盘/按钮导航保持：1/3 -> 2/3，定位第二处变更产生滚动。
 await page.keyboard.press('ArrowDown');await longPanel.getByText('1 / 3 处变更',{exact:true}).waitFor();
 await page.keyboard.press('ArrowDown');await longPanel.getByText('2 / 3 处变更',{exact:true}).waitFor();
 await page.waitForFunction(()=>document.querySelector('[data-case=long] .db-nacos-diff').scrollTop>0);
 await longPanel.getByRole('button',{name:'下一处变更',exact:true}).click();await longPanel.getByText('3 / 3 处变更',{exact:true}).waitFor();

 // 诊断行默认展开：含异常行的未修改段自动展开，其他未修改段继续折叠；问题列表可定位并聚焦。
 const issueLong=page.locator('[data-case=issue-long]');
 await issueLong.scrollIntoViewIfNeeded();
 await page.waitForFunction(()=>document.querySelectorAll('[data-case=issue-long] .cm-collapsedLines').length===2);
 const issueLongBars=await issueLong.locator('.cm-collapsedLines').allTextContents();
 assert.equal(issueLongBars.length,2);
 assert.ok(issueLongBars.every(text=>/38 行未修改/.test(text)),`only trailing unchanged block stays collapsed: ${issueLongBars.join('|')}`);
 assert.ok((await issueLong.locator('.db-diff-b .cm-content').innerText()).includes('key14: 14'),'issue line is visible without clicking');
 assert.ok((await issueLong.locator('.db-diff-a .cm-content').innerText()).includes('key14: 14'),'left column expands the matching gap');
 assert.match(await issueLong.locator('.db-diff-b .db-config-error-line').innerText(),/key14: 14/);
 await issueLong.getByRole('button',{name:/第 15 行，第 1 列/}).click();
 await page.waitForFunction(()=>document.activeElement?.closest('[data-case=issue-long] .db-diff-b'));
 assert.match(await issueLong.locator('.db-diff-b .cm-activeLine').innerText(),/key14: 14/);

 // 两侧正文相同：带异常行时不再整篇折叠，仍可直接定位到深层异常行。
 const issueSame=page.locator('[data-case=issue-same]');
 await issueSame.scrollIntoViewIfNeeded();
 await page.waitForFunction(()=>document.querySelector('[data-case=issue-same] .cm-editor'));
 assert.equal(await issueSame.locator('.cm-collapsedLines').count(),0,'identical invalid text keeps the full document expanded');
 await issueSame.getByRole('button',{name:/第 70 行，第 1 列/}).click();
 await page.waitForFunction(()=>{const line=document.querySelector('[data-case=issue-same] .db-diff-b .cm-activeLine');return !!line&&line.textContent.includes('key69: 69')});
 assert.match(await issueSame.locator('.db-diff-b .db-config-error-line').innerText(),/key69: 69/);

 // 两侧正文相同且无异常：也不把全文折成一条折叠栏。
 const sameClean=page.locator('[data-case=same-clean]');
 await sameClean.scrollIntoViewIfNeeded();
 await page.waitForFunction(()=>document.querySelector('[data-case=same-clean] .cm-editor'));
 assert.equal(await sameClean.locator('.cm-collapsedLines').count(),0,'identical clean text is not collapsed');
 assert.ok((await sameClean.locator('.db-diff-b .cm-content').innerText()).includes('key14: 14'));

 // 新增诊断：异常行所在折叠段立即展开；异常消除后已展开段不回缩。
 const issueDynamic=page.locator('[data-case=issue-dynamic]');
 await issueDynamic.scrollIntoViewIfNeeded();
 await page.waitForFunction(()=>document.querySelectorAll('[data-case=issue-dynamic] .cm-collapsedLines').length===4);
 await page.evaluate(()=>window.fixture.setDynamicIssue(true));
 await page.waitForFunction(()=>document.querySelectorAll('[data-case=issue-dynamic] .cm-collapsedLines').length===2);
 assert.ok((await issueDynamic.locator('.db-diff-b .cm-content').innerText()).includes('key14: 14'),'newly diagnosed line expands its collapsed gap');
 await page.evaluate(()=>window.fixture.setDynamicIssue(false));
 await page.waitForFunction(()=>!document.querySelector('[data-case=issue-dynamic] .db-config-issues'));
 assert.equal(await issueDynamic.locator('.cm-collapsedLines').count(),2,'expanded gap does not auto-collapse when the issue is removed');

 // 可编辑比对：修复异常后中间已展开段不回缩，尾部未修改段仍保持折叠。
 const issueEdit=page.locator('[data-case=issue-edit]');
 await issueEdit.scrollIntoViewIfNeeded();
 await page.waitForFunction(()=>document.querySelectorAll('[data-case=issue-edit] .cm-collapsedLines').length===2);
 const issueEditBars=await issueEdit.locator('.cm-collapsedLines').allTextContents();
 assert.ok(issueEditBars.every(text=>/13 行未修改/.test(text)),`only trailing unchanged block collapses while the issue exists: ${issueEditBars.join('|')}`);
 await issueEdit.getByRole('button',{name:/第 15 行，第 6 列/}).click();
 await page.waitForFunction(()=>{const line=document.querySelector('[data-case=issue-edit] .db-diff-b .cm-activeLine');return !!line&&line.textContent.includes('bad: @x')});
 await page.keyboard.press('Shift+End');
 await page.keyboard.type('ok');
 await page.waitForFunction(()=>!document.querySelector('[data-case=issue-edit] .db-config-issues'));
 assert.equal(await issueEdit.locator('.db-diff-b .db-config-error-line').count(),0);
 await page.waitForFunction(()=>document.querySelectorAll('[data-case=issue-edit] .cm-collapsedLines').length===2);
 assert.ok((await issueEdit.locator('.db-diff-b .cm-content').innerText()).includes('bad: ok'),'middle gap stays expanded after fixing the issue');

 // 超长行：定位时统一让变更块末尾距视口右缘保留 5 个字符宽，且变更行垂直居中。
 const wideCase=page.locator('[data-case=wide]'),widePanel=wideCase.locator('.db-config-diff-panel'),wideDiff=wideCase.locator('.db-nacos-diff'),wideBar=wideCase.locator('.db-diff-xbar');
 await wideCase.scrollIntoViewIfNeeded();
 await wideDiff.evaluate(el=>{el.scrollTop=0});
 const wideDiffBox=await wideDiff.boundingBox();assert.ok(wideDiffBox);
 await page.mouse.move(wideDiffBox.x+wideDiffBox.width/2,wideDiffBox.y+Math.min(40,wideDiffBox.height/2));
 await page.mouse.wheel(0,260);
 await page.waitForFunction(()=>document.querySelector('[data-case=wide] .db-nacos-diff').scrollTop>0);
 assert.ok(await wideBar.isVisible(),'shared horizontal scrollbar visible while lines overflow');
 // 先把共享条拖回最左，再验证横向滚轮（deltaX）滚动两列并按比例同步底部代理条。
 await wideBar.evaluate(el=>{el.scrollLeft=0;el.dispatchEvent(new Event('scroll'))});
 await page.waitForFunction(()=>{const root=document.querySelector('[data-case=wide] .db-nacos-diff');const bar=root.parentElement.querySelector('.db-diff-xbar');return bar.scrollLeft===0&&[...root.querySelectorAll('.cm-scroller')].every(col=>col.scrollLeft===0)});
 await page.mouse.wheel(240,0);
 await page.waitForFunction(()=>{const root=document.querySelector('[data-case=wide] .db-nacos-diff');const cols=[...root.querySelectorAll('.cm-scroller')];const bar=root.parentElement.querySelector('.db-diff-xbar');if(cols.length!==2||!(cols[0].scrollLeft>0)||Math.abs(cols[0].scrollLeft-cols[1].scrollLeft)>1)return false;const colMax=cols[0].scrollWidth-cols[0].clientWidth,barMax=bar.scrollWidth-bar.clientWidth;return colMax>0&&barMax>0&&bar.scrollLeft>0&&Math.abs(bar.scrollLeft/barMax-cols[0].scrollLeft/colMax)<=0.01});
 // 拖共享条到中点也要按比例同步两列。
 await wideBar.evaluate(el=>{const max=el.scrollWidth-el.clientWidth;el.scrollLeft=max*0.5;el.dispatchEvent(new Event('scroll'))});
 await page.waitForFunction(()=>{const root=document.querySelector('[data-case=wide] .db-nacos-diff');const cols=[...root.querySelectorAll('.cm-scroller')];return cols.length===2&&cols.every(col=>{const max=col.scrollWidth-col.clientWidth;return Math.abs(col.scrollLeft/max-0.5)<=0.01})});
 // 下一处 → 第二处变更（长行中部）：变更块末尾距视口右缘保留 5 个字符宽，且变更行垂直居中。
 await widePanel.getByRole('button',{name:'下一处变更',exact:true}).click();
 await widePanel.getByText('1 / 3 处变更',{exact:true}).waitFor();
 await widePanel.getByRole('button',{name:'下一处变更',exact:true}).click();
 await widePanel.getByText('2 / 3 处变更',{exact:true}).waitFor();
 await page.waitForFunction(()=>[...document.querySelectorAll('[data-case=wide] .db-nacos-diff .cm-content')].some(node=>node.textContent.includes('NEW_CHANGE_MARKER_line30')));
 const reveal=await page.evaluate(()=>{
   const root=document.querySelector('[data-case=wide] .db-nacos-diff');
   const scrollers=[...root.querySelectorAll('.cm-scroller')];
   const pointAt=(line,index)=>{const walker=document.createTreeWalker(line,NodeFilter.SHOW_TEXT);let seen=0,node;while(node=walker.nextNode()){const len=node.textContent.length;if(index<=seen+len)return {node,offset:index-seen};seen+=len}return null};
   return scrollers.map(scroller=>{
     const sr=scroller.getBoundingClientRect();
     const line=[...scroller.querySelectorAll('.cm-line')].find(el=>el.textContent.includes('CHANGE_MARKER_line30'));
     if(!line)return null;
     const start=line.textContent.indexOf('CHANGE_MARKER_line30')-4;
     const blockEnd=start+3;
     const a=pointAt(line,blockEnd),b=pointAt(line,blockEnd+5);
     const range=document.createRange();range.setStart(a.node,a.offset);range.setEnd(b.node,b.offset);
     const rects=[...range.getClientRects()];
     const left=Math.min(...rects.map(r=>r.left)),right=Math.max(...rects.map(r=>r.right));
     const lineRect=line.getBoundingClientRect(),rootRect=root.getBoundingClientRect();
     return {scrollLeft:scroller.scrollLeft,viewportLeft:sr.left,viewportRight:sr.right,markerLeft:left,afterFiveRight:right,lineCenter:(lineRect.top+lineRect.bottom)/2,rootCenter:(rootRect.top+rootRect.bottom)/2,rootHeight:rootRect.height};
   });
 });
 assert.equal(reveal.length,2);
 for(const col of reveal){
   assert.ok(col,'changed line rendered in each column');
   assert.ok(col.markerLeft>=col.viewportLeft-0.5,`change start visible in viewport (${col.markerLeft} >= ${col.viewportLeft})`);
   assert.ok(col.afterFiveRight<=col.viewportRight+0.5,`five chars after change block visible (${col.afterFiveRight} <= ${col.viewportRight})`);
   assert.ok(col.viewportRight-col.afterFiveRight<=14,`only five trailing chars plus tiny pad remain after change block (${col.afterFiveRight} vs ${col.viewportRight})`);
   assert.ok(col.markerLeft>=col.viewportLeft+(col.viewportRight-col.viewportLeft)*0.5,`change block sits near right edge (${col.markerLeft})`);
   assert.ok(Math.abs(col.lineCenter-col.rootCenter)<=col.rootHeight*0.25,`changed line centered vertically (${col.lineCenter} vs ${col.rootCenter})`);
 }
 assert.ok(Math.abs(reveal[0].scrollLeft-reveal[1].scrollLeft)<=1,'two columns stay horizontally aligned');

 // 同一行两处不相连改动：按字符级变更块计数为 2 块，可逐块切换。
 const multi=page.locator('[data-case=multi]'),multiPanel=multi.locator('.db-config-diff-panel');
 await multi.scrollIntoViewIfNeeded();
 await multiPanel.getByText('— / 2 处变更',{exact:true}).waitFor();
 await multiPanel.click({position:{x:12,y:10}});
 await page.keyboard.press('ArrowDown');
 await multiPanel.getByText('1 / 2 处变更',{exact:true}).waitFor();
 await page.keyboard.press('ArrowDown');
 await multiPanel.getByText('2 / 2 处变更',{exact:true}).waitFor();

 // 变更靠近行首：虽然整行横向溢出，定位时左列始终顶头（scrollLeft 保持 0），不提前横向滚动。
 const near=page.locator('[data-case=near]'),nearPanel=near.locator('.db-config-diff-panel');
 await near.scrollIntoViewIfNeeded();
 await near.locator('.db-diff-xbar:not([hidden])').waitFor();
 assert.deepEqual(await near.evaluate(el=>[...el.querySelectorAll('.cm-scroller')].map(col=>col.scrollLeft)),[0,0]);
 await nearPanel.getByRole('button',{name:'下一处变更',exact:true}).click();
 await nearPanel.getByText('1 / 1 处变更',{exact:true}).waitFor();
 assert.deepEqual(await near.evaluate(el=>[...el.querySelectorAll('.cm-scroller')].map(col=>col.scrollLeft)),[0,0],'near-start change keeps both columns pinned to line start');
 assert.equal(await near.locator('.db-diff-xbar').evaluate(el=>el.scrollLeft),0);

 // 变更块之后不足 5 个字符：仍保持块末尾距右缘约 5 个字符留白，不再改回块起点顶头。
 const tail=page.locator('[data-case=tail]'),tailPanel=tail.locator('.db-config-diff-panel');
 await tail.scrollIntoViewIfNeeded();
 await page.waitForFunction(()=>[...document.querySelectorAll('[data-case=tail] .cm-scroller')].every(col=>col.scrollLeft>0));
 const tailReveal=await page.evaluate(()=>{
   const root=document.querySelector('[data-case=tail] .db-nacos-diff');
   return [...root.querySelectorAll('.cm-scroller')].map(scroller=>{
     const sr=scroller.getBoundingClientRect();
     const line=[...scroller.querySelectorAll('.cm-line')].find(el=>el.textContent.startsWith('zzz')&&el.textContent.endsWith('tail'));
     if(!line)return null;
     const start=line.textContent.indexOf('NEW')>=0?line.textContent.indexOf('NEW'):line.textContent.indexOf('OLD');
     const walker=document.createTreeWalker(line,NodeFilter.SHOW_TEXT);let seen=0,node,a=null,b=null;
     while(node=walker.nextNode()){const len=node.textContent.length;if(!a&&start<=seen+len)a={node,offset:start-seen};if(!b&&start+3<=seen+len){b={node,offset:start+3-seen};break}seen+=len}
     if(!a||!b)return null;
     const range=document.createRange();range.setStart(a.node,a.offset);range.setEnd(b.node,b.offset);
     const right=Math.max(...[...range.getClientRects()].map(r=>r.right));
     const style=getComputedStyle(line);
     const probe=document.createElement('span');
     probe.style.cssText=`position:absolute;visibility:hidden;white-space:pre;font-family:${style.fontFamily};font-size:${style.fontSize};font-weight:${style.fontWeight}`;
     probe.textContent='0'.repeat(20);document.body.appendChild(probe);
     const charWidth=probe.getBoundingClientRect().width/20;probe.remove();
     return {scrollLeft:scroller.scrollLeft,viewportRight:sr.left+scroller.clientWidth,markerRight:right,charWidth};
   });
 });
 assert.equal(tailReveal.length,2);
 for(const col of tailReveal){
   assert.ok(col,'tail changed line rendered in each column');
   assert.ok(col.scrollLeft>0,'long line is scrolled to the change block by default');
   const gap=col.viewportRight-col.markerRight;
   assert.ok(Math.abs(gap-5*col.charWidth)<=10,`tail block keeps five-char right margin by default (gap ${gap} vs ${5*col.charWidth})`);
 }
 await tailPanel.getByRole('button',{name:'下一处变更',exact:true}).click();
 await tailPanel.getByText('1 / 1 处变更',{exact:true}).waitFor();

 // 可编辑比对：右侧直接编辑并回调，方向键归右列光标；左列只读，点击左列只选中块，点击两列中间按钮才覆盖右列，可撤销。
 const edit=page.locator('[data-case=edit]'),editPanel=edit.locator('.db-config-diff-panel');
 await edit.scrollIntoViewIfNeeded();
 const leftContent=edit.locator('.db-diff-a .cm-content'),rightContent=edit.locator('.db-diff-b .cm-content');
 assert.equal(await leftContent.getAttribute('contenteditable'),'false');
 assert.equal(await rightContent.getAttribute('contenteditable'),'true');
 const applyButton=edit.locator('.db-diff-rail-button');
 await applyButton.waitFor({state:'attached'});
 assert.equal(await applyButton.getAttribute('aria-label'),'用左侧覆盖右侧');
 assert.equal(await applyButton.isVisible(),false,'apply button waits for a selected block');
 await edit.locator('.db-diff-a .cm-line').filter({hasText:'a: 1'}).click();
 await editPanel.getByText('1 / 2 处变更',{exact:true}).waitFor();
 assert.equal(await edit.evaluate(()=>window.fixture.getEdit()),['a: 9','b: 2','c: 8'].join(String.fromCharCode(10)),'left click selects the block without overwriting right');
 await applyButton.waitFor({state:'visible'});
 const [leftColBox,rightColBox,buttonBox,changedLineBox]=await Promise.all([edit.locator('.cm-mergeViewEditor').nth(0).boundingBox(),edit.locator('.cm-mergeViewEditor').nth(1).boundingBox(),applyButton.boundingBox(),edit.locator('.db-diff-a .cm-line').filter({hasText:'a: 1'}).boundingBox()]);
 assert.ok(leftColBox&&rightColBox&&buttonBox&&changedLineBox);
 assert.ok(buttonBox.x>=leftColBox.x+leftColBox.width-1&&buttonBox.x+buttonBox.width<=rightColBox.x+1,'apply button sits between the two columns');
 assert.ok(Math.abs((buttonBox.y+buttonBox.height/2)-(changedLineBox.y+changedLineBox.height/2))<changedLineBox.height,'apply button aligns vertically with selected block');
 const changeColors=await edit.evaluate(el=>{
   const read=selector=>{const node=el.querySelector(selector);return node?{bg:getComputedStyle(node).backgroundColor,color:getComputedStyle(node).color,text:node.textContent}:null};
   const line=el.querySelector('.db-diff-a .cm-line');
   return {left:read('.db-diff-a .cm-changedText'),right:read('.db-diff-b .cm-changedText'),lineBg:line?getComputedStyle(line).backgroundColor:null};
 });
 assert.ok(changeColors.left&&changeColors.right,'inline changed characters are wrapped on both sides');
 assert.equal(changeColors.left.bg,changeColors.right.bg,'both columns use the same inline change background');
 assert.ok(!['rgba(0, 0, 0, 0)','transparent'].includes(changeColors.left.bg),'inline change has a visible background');
 assert.notEqual(changeColors.left.bg,changeColors.lineBg,'inline change background differs from the line background');
 await applyButton.click();
 await editPanel.getByText('— / 1 处变更',{exact:true}).waitFor();
 assert.equal(await applyButton.isVisible(),false,'apply button hides after the block is overwritten');
 await page.keyboard.press('Control+z');
 await page.waitForFunction(()=>window.fixture.getEdit()==='a: 9\nb: 2\nc: 8');
 await editPanel.getByText('— / 2 处变更',{exact:true}).waitFor();
 await rightContent.click();
 await page.keyboard.press('Control+End');
 await page.keyboard.type('!');
 await page.waitForFunction(()=>window.fixture.getEdit().endsWith('c: 8!'));
 assert.ok(await edit.evaluate(()=>window.fixture.getEditChanges()>0));
 await page.keyboard.press('ArrowUp');
 assert.equal((await edit.locator('.db-diff-b .cm-activeLine').textContent()).trim(),'b: 2');
 // 左列拖选复制不触发选中/覆盖。
 const leftBox=await edit.locator('.db-diff-a .cm-line').first().boundingBox();
 assert.ok(leftBox);
 await page.mouse.move(leftBox.x+leftBox.width-12,leftBox.y+leftBox.height/2);
 await page.mouse.down();
 await page.mouse.move(leftBox.x+4,leftBox.y+leftBox.height/2,{steps:5});
 await page.mouse.up();
 assert.equal(await edit.evaluate(()=>window.fixture.getEdit()),'a: 9\nb: 2\nc: 8!');
 // 只读比对：左右都不可编辑，没有中间覆盖栏，点击左列不改变右列内容。
 const readonly=page.locator('[data-case=readonly-edit]');
 await readonly.scrollIntoViewIfNeeded();
 assert.equal(await readonly.locator('.db-diff-b .cm-content').getAttribute('contenteditable'),'false');
 assert.equal(await readonly.locator('.db-diff-rail').count(),0);
 await readonly.locator('.db-diff-a .cm-line').filter({hasText:'a: 1'}).click();
 await page.waitForTimeout(80);
 assert.match(await readonly.locator('.db-diff-b .cm-content').innerText(),/a: 9/);

 // 弹窗内的差异区：横向代理条落在弹窗可见范围内，纵向滚轮可滚。
 const dialog=page.locator('[data-case=dialog]'),dialogDiff=dialog.locator('.db-nacos-diff'),dialogBar=dialog.locator('.db-diff-xbar');
 await dialog.scrollIntoViewIfNeeded();
 const dialogBox=await dialog.boundingBox(),dialogBarBox=await dialogBar.boundingBox();
 assert.ok(dialogBox&&dialogBarBox,'dialog diff has shared horizontal bar');
 assert.ok(dialogBarBox.y+dialogBarBox.height<=dialogBox.y+dialogBox.height+1,'horizontal scrollbar visible inside dialog bounds');
 await dialogDiff.evaluate(el=>{el.scrollTop=0});
 const dialogDiffBox=await dialogDiff.boundingBox();assert.ok(dialogDiffBox);
 await page.mouse.move(dialogDiffBox.x+dialogDiffBox.width/2,dialogDiffBox.y+Math.min(30,dialogDiffBox.height/2));
 await page.mouse.wheel(0,220);
 await page.waitForFunction(()=>document.querySelector('[data-case=dialog] .db-nacos-diff').scrollTop>0);

 await page.locator('[data-case=long]').scrollIntoViewIfNeeded();
 await page.evaluate(()=>window.fixture.setTheme('dark'));await page.waitForFunction(()=>document.querySelector('[data-db-scheme=dark]'));
 assert.ok(await page.locator('[data-case=long] .db-nacos-diff .cm-collapsedLines').count()>=1);
 await page.screenshot({path:resolve(out,'collapsed-expanded-dark.png')});
 assert.deepEqual(errors,[]);
 const result={status:'PASS',checks:['editor indent guides with levels/step and rendered gradient','diff indent guides on nested YAML','unchanged ranges collapse to 4 localized bars and first change opens visible','click expands collapsed range on both columns','diagnosed rows expand their collapsed unchanged gap by default while other gaps stay collapsed','identical invalid and clean documents are not collapsed','new diagnostics expand immediately and removing them does not auto-collapse','editable fix keeps the expanded gap open while the trailing gap stays collapsed','keyboard/button navigation and scroll still work','wheel scrolls diff vertically over content','shared horizontal scrollbar appears for long lines and syncs both columns (wheel + bar)','reveal keeps five chars to the right edge after the change block and centers the change row','short tail keeps five-char right margin instead of pinning change start to left edge','same-line disconnected changes count as separate blocks','near-start change keeps both columns pinned to line start without scrolling','editable right column with middle apply button + undo and shared inline change background','readonly diff has no apply rail and ignores left click','dialog diff scrolls vertically and keeps horizontal bar in bounds','dark scheme']};await writeFile(resolve(out,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{await browser.close();await new Promise(ok=>server.close(ok))}