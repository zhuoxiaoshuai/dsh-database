import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {build} from 'esbuild'

const out=resolve('artifacts/ui/nacos-diff');await mkdir(out,{recursive:true})
await build({stdin:{resolveDir:resolve('.'),sourcefile:'nacos-diff-fixture.tsx',loader:'tsx',contents:`
 import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
 import {ConfigEditor,ConfigDiff} from './src/client/nacos/config-editor.tsx';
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
 function App(){const theme=useWorkbenchTheme();const [editorValue,setEditorValue]=useState(nestedEditor);return <div className={'db-workbench'+(theme.dark?' db-dark':'')} {...theme.attributes} style={{...theme.style,minHeight:'100%',display:'flex',flexDirection:'column',gap:12,padding:12,boxSizing:'border-box'}}>
   <div data-case='editor' style={{display:'flex',flexDirection:'column',height:170,minHeight:0,flexShrink:0}}><ConfigEditor value={editorValue} type='yaml' onChange={setEditorValue}/></div>
   <div data-case='long' style={{display:'flex',flexDirection:'column',minHeight:0,flexShrink:0}}><ConfigDiff before={original} after={changed} type='text' autoFocus/></div>
   <div data-case='nested' style={{display:'flex',flexDirection:'column',minHeight:0,flexShrink:0}}><ConfigDiff before={nestedBefore} after={nestedAfter} type='yaml'/></div>
   <div data-case='wide' style={{display:'flex',flexDirection:'column',minHeight:0,flexShrink:0}}><ConfigDiff before={wideBefore} after={wideAfter} type='text'/></div>
   <div data-case='dialog' className='db-dialog db-dialog-wide' style={{width:880,maxWidth:'100%',height:680,position:'relative',left:'auto',top:'auto',transform:'none',flexShrink:0}}><div className='db-dialog-body'><ConfigDiff before={wideBefore} after={wideAfter} type='text'/></div></div>
 </div>}
 window.fixture={setTheme:mode=>setWorkbenchTheme({paletteId:'mist-green',mode})};createRoot(document.getElementById('app')).render(<App/>);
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

 // 超长行：纵向滚轮可滚（内层不再吞滚轮），横向有共享滚动条并两列同步，下一处定位后变更起点后 ≥5 个字符可见。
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
 // 下一处 → 第二处变更（长行中部），起点之后至少 5 个字符可见，且变更行垂直居中。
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
     const start=line.textContent.indexOf('CHANGE_MARKER_line30');
     const a=pointAt(line,start),b=pointAt(line,start+5);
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
   assert.ok(col.afterFiveRight<=col.viewportRight+0.5,`five chars after change start visible (${col.afterFiveRight} <= ${col.viewportRight})`);
   assert.ok(Math.abs(col.lineCenter-col.rootCenter)<=col.rootHeight*0.25,`changed line centered vertically (${col.lineCenter} vs ${col.rootCenter})`);
 }
 assert.ok(Math.abs(reveal[0].scrollLeft-reveal[1].scrollLeft)<=1,'two columns stay horizontally aligned');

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
 const result={status:'PASS',checks:['editor indent guides with levels/step and rendered gradient','diff indent guides on nested YAML','unchanged ranges collapse to 4 localized bars and first change opens visible','click expands collapsed range on both columns','keyboard/button navigation and scroll still work','wheel scrolls diff vertically over content','shared horizontal scrollbar appears for long lines and syncs both columns (wheel + bar)','reveal keeps change start + next 5 chars visible and centers the change row','dialog diff scrolls vertically and keeps horizontal bar in bounds','dark scheme']};await writeFile(resolve(out,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{await browser.close();await new Promise(ok=>server.close(ok))}