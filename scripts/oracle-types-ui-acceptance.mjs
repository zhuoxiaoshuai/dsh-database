import { launchBrowser } from './lib/browser.mjs'
import {build} from 'esbuild'
import {mkdir,writeFile,readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createServer} from 'node:http'
import assert from 'node:assert/strict'

const outdir=resolve('artifacts/oracle-types-ui');await mkdir(outdir,{recursive:true})
await build({stdin:{resolveDir:process.cwd(),sourcefile:'oracle-types-fixture.tsx',loader:'tsx',contents:`
import React,{useState} from 'react';import{createRoot}from'react-dom/client';
import{QueryResultGrid}from './src/client/query-result-grid.tsx';import './src/client/style.css';
const result={columns:['ID','TXT','C','R'],rows:[['1',' 2024-01-02T03:04:05.1200Z ','preview','0x0041ff']],elapsedMs:1,truncated:false,valueProtocol:1,
columnMeta:[{name:'ID',type:'NUMBER',kind:'number'},{name:'TXT',type:'VARCHAR2',kind:'text'},{name:'C',type:'CLOB',kind:'lob'},{name:'R',type:'RAW',kind:'binary',binary:true}],binaryColumns:[3],
cellStates:[{row:0,column:2,status:'partial',ref:'lob-ref',group:'group-1',length:12,unit:'characters'}]};
const capability={canUpdate:true,canInsert:false,primaryKeys:['ID'],columns:result.columns.map(name=>({resultColumn:name,sourceColumn:name,editable:name!=='ID'}))};
const connection={id:'oracle-fixture',generation:'g1',dialect:'oracle',environment:'sit',live:true};
window.calls=[];const bridge={sourceRequest:async(_c,_a,input)=>{window.calls.push(input);if(input.operation==='read')return {data:input.offset?'last':'first',encoding:'utf8',next:input.offset?12:5,done:!!input.offset,unit:'characters'};if(input.operation==='digest')return {sha256:'b'.repeat(64)};if(input.operation==='upload-begin')return {id:'upload-1',chunkBytes:3};if(input.operation==='upload-finish')return {kind:'upload',id:'upload-1',sha256:'a'.repeat(64)};return{}},maintenance:async(_c,input)=>{window.calls.push(input);if(input.kind==='preview')return {id:'approval-1',sql:'UPDATE fixture SET C=:1',params:[input.operation.values.C]};if(input.kind==='execute')return{status:'unknown',message:'提交回执未知，请刷新核验。'};return{}}};
function App(){const[selected,setSelected]=useState({row:0,col:2});const[locked,setLocked]=useState(false);window.lockGrid=setLocked;return <div className="db-workbench" style={{height:900}}><QueryResultGrid result={result} selected={selected} onSelect={setSelected} readOnly={locked} primaryKeys={['ID']} changed={{}} draftRows={[]} onEditStart={()=>{}} onEditCommit={()=>{}} onEditCancel={()=>{}} onRowSelect={()=>{}} detailColumn={result.columns[selected.col]} detailValue={result.rows[selected.row][selected.col]} detailEditable={true} valueContext={{bridge,connection,schema:'HR',table:'T',capability}}/></div>};
createRoot(document.getElementById('app')).render(<App/>);
`},bundle:true,format:'esm',outdir,entryNames:'fixture'})
await writeFile(resolve(outdir,'index.html'),'<html><head><link rel="stylesheet" href="/fixture.css"/><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')
const server=createServer(async(req,res)=>{try{const name=req.url==='/'?'index.html':req.url==='/fixture.js'?'fixture.js':req.url==='/fixture.css'?'fixture.css':undefined;if(!name){res.writeHead(404);res.end();return}res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html');res.end(await readFile(resolve(outdir,name)))}catch{res.writeHead(500);res.end()}})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const report={status:'RUNNING',fixture:'controlled-browser-no-real-database',checks:[],oracle19c:'NOT_RUN'}
let browser
try{
  browser=await launchBrowser({headless:true});const page=await browser.newPage({viewport:{width:1100,height:950}});const errors=[];page.on('pageerror',error=>errors.push(error.message))
  await page.goto('http://127.0.0.1:'+server.address().port);await page.getByRole('button',{name:'展开字段详情'}).click()
  const panel=page.getByLabel('Oracle 字段类型操作')
  // 滚动续读：首屏不足一屏时自动补到结束，界面不出现任何分块按钮。
  await page.getByText('已全部加载',{exact:false}).waitFor()
  assert.ok((await page.locator('.db-cell-detail').innerText()).includes('firstlast'))
  for(const name of ['读取下一块','释放完整值','展开全部'])assert.equal(await page.getByRole('button',{name,exact:false}).count(),0)
  assert.equal(await page.getByRole('button',{name:'下载完整值'}).count(),1)
  report.checks.push('长文本滚动续读：正文自动补全，无下一块/展开按钮，下载收进工具行')
  await panel.locator('input[type=file]').setInputFiles({name:'replace.txt',mimeType:'text/plain',buffer:Buffer.from('new-content')})
  await page.getByLabel('Oracle 类型写入确认').waitFor()
  const calls=await page.evaluate(()=>window.calls)
  assert.equal(calls.filter(call=>call.kind==='execute').length,0)
  assert.ok(calls.filter(call=>call.operation==='upload-chunk').length>1)
  const preview=calls.find(call=>call.kind==='preview');assert.equal(preview.operation.values.C.sha256,'a'.repeat(64));assert.equal(preview.operation.values.C.originalSha256,'b'.repeat(64))
  report.checks.push('分块上传、审批前不写入、绑定新旧内容摘要')
  await page.evaluate(()=>window.lockGrid(true));await page.waitForFunction(()=>document.querySelector('[aria-label="Oracle 类型写入确认"] button:last-child')?.disabled)
  assert.equal((await page.evaluate(()=>window.calls)).filter(call=>call.kind==='execute').length,0)
  report.checks.push('原结果转为只读后阻止确认旧审批')
  await page.evaluate(()=>window.lockGrid(false));await page.waitForFunction(()=>document.querySelector('[aria-label="Oracle 类型写入确认"] button:last-child')?.disabled===false)
  await page.getByRole('button',{name:'确认并执行',exact:true}).click();await page.getByText('提交回执未知，请刷新核验。',{exact:true}).waitFor()
  assert.equal(await page.getByRole('button',{name:'确认并执行',exact:true}).count(),0)
  assert.equal(await panel.locator('input[type=file]').count(),0)
  report.checks.push('unknown 回执消费审批并阻止原结果重复提交')
  await page.locator('td[data-row="0"][data-col="1"]').click()
  await page.waitForFunction(()=>document.querySelector('[aria-label="编辑 TXT"]')?.value===' 2024-01-02T03:04:05.1200Z ')
  const editor=page.getByLabel('编辑 TXT');assert.equal(await editor.inputValue(),' 2024-01-02T03:04:05.1200Z ')
  report.checks.push('普通时间样式文本的编辑原值保真')
  await page.screenshot({path:resolve(outdir,'oracle-types.png'),fullPage:true});assert.deepEqual(errors,[]);report.status='PASS'
}catch(error){report.status='FAIL';report.error=error.stack;process.exitCode=1}
finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await writeFile(resolve(outdir,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2))}
