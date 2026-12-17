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
 function App(){const theme=useWorkbenchTheme();const [editorValue,setEditorValue]=useState(nestedEditor);return <div className={'db-workbench'+(theme.dark?' db-dark':'')} {...theme.attributes} style={{...theme.style,height:'100%',display:'flex',flexDirection:'column',gap:12,padding:12,boxSizing:'border-box'}}>
   <div data-case='editor' style={{display:'flex',flexDirection:'column',height:170,minHeight:0}}><ConfigEditor value={editorValue} type='yaml' onChange={setEditorValue}/></div>
   <div data-case='long' style={{display:'flex',flexDirection:'column',minHeight:0}}><ConfigDiff before={original} after={changed} type='text' autoFocus/></div>
   <div data-case='nested' style={{display:'flex',flexDirection:'column',minHeight:0}}><ConfigDiff before={nestedBefore} after={nestedAfter} type='yaml'/></div>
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
 await page.evaluate(()=>window.fixture.setTheme('dark'));await page.waitForFunction(()=>document.querySelector('[data-db-scheme=dark]'));
 assert.ok(await page.locator('[data-case=long] .db-nacos-diff .cm-collapsedLines').count()>=1);
 await page.screenshot({path:resolve(out,'collapsed-expanded-dark.png')});
 assert.deepEqual(errors,[]);
 const result={status:'PASS',checks:['editor indent guides with levels/step and rendered gradient','diff indent guides on nested YAML','unchanged ranges collapse to 4 localized bars and first change opens visible','click expands collapsed range on both columns','keyboard/button navigation and scroll still work','dark scheme']};await writeFile(resolve(out,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{await browser.close();await new Promise(ok=>server.close(ok))}