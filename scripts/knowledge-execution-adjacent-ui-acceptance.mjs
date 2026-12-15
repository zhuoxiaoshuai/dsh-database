import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createKnowledgeUiFixture } from './lib/knowledge-ui-fixture.mjs'

const out = resolve('artifacts/ui/knowledge-execution-adjacent')
const { edit, start, saveCurrent, store, sqlSources, calls, evidence, pageErrors, setup, select, title, browser, server } = await createKnowledgeUiFixture({ out, commands: 'execution-adjacent' })

// MySQL/Oracle 的下线理由：SQL 经验编辑页（src/client/sql/use-sql-knowledge.tsx）已随「查询」
// 迁移到 QueriesPage 被删除，审批、脏草稿、unknown 后审批等场景都只存在于该编辑器。
// 等价覆盖改由宿主层 test/knowledge-tidy.test.mjs、test/knowledge-concurrency.test.mjs 等与
// sql-workspace / queries-tree 套件承担；QueriesPage 的审批入口与单条审阅由
// scripts/queries-approval-ui-acceptance.mjs（test:queries-approval）覆盖。

try{
 for(const sourceId of ['redis','kafka']){
  const {page,connectionId,items}=await setup(sourceId,true);await select(page,items[0].id,items[0].title);
  const originalSummary=await page.evaluate(()=>window.current.summary);
  await page.evaluate(()=>window.nextRun='defer');await start(page,sourceId);const index=await page.evaluate(()=>window.executions);
  store.proposeTidy({connectionId,sourceId,changes:[{id:items[0].id,kind:'update',summary:'Approved while running'}]});
  await page.evaluate(()=>window.changeActive(false));await page.waitForFunction(()=>window.fixtureActive===false&&window.current.tidy.changes.length===0);await page.evaluate(()=>window.changeActive(true));await page.waitForFunction(()=>window.fixtureActive===true&&window.current.tidy.changes.length>0);
  await page.getByRole('button',{name:'全部通过',exact:true}).click();await page.waitForFunction(()=>window.current.tidy.notice.includes('已通过'));
  assert.equal(await page.evaluate(()=>window.current.summary),originalSummary);assert.equal(await page.evaluate(()=>window.current.busy),true);
  await page.getByLabel('搜索经验库',{exact:true}).fill('Original');await page.getByLabel('搜索经验库',{exact:true}).press('Enter');await select(page,items[0].id,items[0].title);
  assert.equal(await page.evaluate(()=>window.current.editorDisabled),false,'reselect pending run must retain its owner');
  await page.evaluate(()=>window.runs.at(-1).resolve());await page.waitForFunction(()=>!window.current.busy);
  assert.ok((await page.locator('body').innerText()).includes('RECEIPT_MARKER_'+index));
  await saveCurrent(page,sourceId);assert.ok((await page.locator('#error').innerText()).includes('更新'),'approval cannot advance editor save baseline');
  evidence.push({sourceId,scenario:'approval/filter/reselect during execution preserve owner receipt and original save baseline',status:'PASS'});
  await page.evaluate(()=>window.delayGet=true);await page.getByRole('button',{name:/^重新加载/}).click();await page.waitForFunction(()=>window.loadPending);
  assert.equal(await page.getByLabel('标题',{exact:true}).isDisabled(),true);
  const count=await page.evaluate(()=>window.executions);
  await page.evaluate(()=>{window.current.setTitle('forbidden');(window.current.onRun||window.current.tryRun)()});assert.equal(await page.evaluate(()=>window.executions),count);
  if(sqlSources.has(sourceId))assert.equal(await edit(page,sourceId).count(),0);
  else assert.equal(await edit(page,sourceId).getAttribute('contenteditable'),'false','production command editor must be read-only during load');
  await page.evaluate(()=>window.releaseLoad());await page.waitForFunction(()=>!window.current.editorDisabled);
  assert.equal(await page.evaluate(()=>window.current.summary),'Approved while running');
  evidence.push({sourceId,scenario:'explicit reload disables metadata/editor/run until content and baseline are loaded together',status:'PASS'});
  await page.evaluate(()=>window.failGet=true);await page.getByRole('button',{name:/^重新加载/}).click();await page.waitForFunction(()=>window.current.editorDisabled&&window.current.error);
  await page.getByRole('button',{name:'重新读取',exact:true}).click();await page.waitForFunction(()=>!window.current.editorDisabled);
  assert.equal(await page.getByLabel('标题',{exact:true}).isDisabled(),false);
  evidence.push({sourceId,scenario:'load failure and retry retain loading guard and restore editing on success',status:'PASS'});
  await title(page).fill('Save request title');await page.evaluate(()=>window.delaySave=true);
  if(sqlSources.has(sourceId)){await page.getByRole('button',{name:'更多查询操作',exact:true}).click();await page.getByRole('menuitem',{name:'保存',exact:true}).click();}else await page.getByRole('button',{name:'保存',exact:true}).click();
  await page.waitForFunction(()=>window.savePending);
  assert.equal(await edit(page,sourceId).getAttribute('contenteditable'),'true','saving must not make production editors read-only');
  const continued=sqlSources.has(sourceId)?'SELECT id FROM native_edit':sourceId==='redis'?'GET during_save':'GROUPS';
  await edit(page,sourceId).fill(continued);await title(page).fill('Continued during save');
  await page.evaluate(()=>window.releaseSave());await page.waitForFunction(()=>!window.current.busy);
  assert.equal(await edit(page,sourceId).innerText(),continued);assert.equal(await title(page).inputValue(),'Continued during save');
  const firstPublish=calls.filter(x=>x.connectionId===connectionId&&x.action.endsWith('-publish')).at(-1);
  await saveCurrent(page,sourceId);const secondPublish=calls.filter(x=>x.connectionId===connectionId&&x.action.endsWith('-publish')).at(-1);
  assert.equal(secondPublish.expectedVersion,firstPublish.expectedVersion+1);
  assert.equal(await page.locator('#error').innerText(),'');
  evidence.push({sourceId,scenario:'native editor remains editable during delayed save; input survives acknowledgement and next save advances correctly',status:'PASS'});
  if(sqlSources.has(sourceId)){
   await edit(page,sourceId).fill('SELECT 1;\nSELECT 2');await edit(page,sourceId).press('Control+Home');await edit(page,sourceId).press('Shift+End');
   await page.evaluate(()=>window.nextRun='defer');await start(page,sourceId);
   const dispatched=await page.evaluate(()=>window.runs.at(-1).sql);assert.equal(dispatched,'SELECT 1;','native execution preserves the exact selected SQL including its semicolon');
   await edit(page,sourceId).fill('SELECT 3');await page.evaluate(()=>window.runs.at(-1).resolve());await page.waitForFunction(()=>!window.current.busy);
   assert.equal(await page.getByLabel('本次执行内容',{exact:true}).locator('pre').textContent(),dispatched);
   assert.ok((await page.locator('body').innerText()).includes('结果来自修改前的内容'));
   await page.evaluate(()=>window.nextRun='defer');await page.getByRole('button',{name:'解释',exact:true}).click();
   const explained=await page.evaluate(()=>window.runs.at(-1).sql);assert.ok(/EXPLAIN/i.test(explained));
   await page.evaluate(()=>window.runs.at(-1).resolve());await page.waitForFunction(()=>!window.current.busy);
   assert.equal(await page.getByLabel('本次执行内容',{exact:true}).locator('pre').textContent(),explained);
   evidence.push({sourceId,scenario:'selection and explain snapshots show the actual dispatched SQL and preserve later editor input',status:'PASS'});
  }
  await page.close();
 }
 assert.deepEqual(pageErrors,[]);await writeFile(resolve(out,'result.json'),JSON.stringify({status:'PASS',checks:evidence.length,evidence,pageErrors,scope:'real Hooks, production editors/results/approval controls, actual KnowledgeService/Store and command HTTP parser; execution responses controlled'},null,2));console.log(JSON.stringify({status:'PASS',evidence,pageErrors}));
}catch(error){await writeFile(resolve(out,'result.json'),JSON.stringify({status:'FAIL',evidence,pageErrors,error:error.stack},null,2));throw error}
finally{await browser.close();await new Promise(done=>server.close(done))}
