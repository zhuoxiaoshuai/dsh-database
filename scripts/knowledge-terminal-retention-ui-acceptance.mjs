import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createKnowledgeUiFixture } from './lib/knowledge-ui-fixture.mjs'

const out = resolve('artifacts/ui/knowledge-terminal-retention')
const { edit, start, saveCurrent, store, sqlSources, calls, evidence, pageErrors, rows, setup, select, title, browser, server } = await createKnowledgeUiFixture({ out, commands: 'terminal-retention' })

// MySQL/Oracle 的下线理由：SQL 经验编辑页（src/client/sql/use-sql-knowledge.tsx）已随「查询」
// 迁移到 QueriesPage 被删除，审批、脏草稿、unknown 后审批与「停止后分步回执」都只存在于该编辑器。
// 等价覆盖改由宿主层 test/knowledge-tidy.test.mjs、test/knowledge-concurrency.test.mjs 等与
// sql-workspace / queries-tree 套件承担；QueriesPage 的审批入口与单条审阅由
// scripts/queries-approval-ui-acceptance.mjs（test:queries-approval）覆盖。

try {
 for(const sourceId of ['redis','kafka']) for(const background of [false,true]) {
  const {page,connectionId,items}=await setup(sourceId,true);
  await select(page,items[0].id,items[0].title);
  const originalSummary=await page.evaluate(()=>window.current.summary);
  await page.evaluate(()=>window.nextRun='defer');await start(page,sourceId);
  const index=await page.evaluate(()=>window.executions);
  store.proposeTidy({connectionId,sourceId,changes:[{id:items[0].id,kind:'update',summary:'Approved while running'}]});
  await page.evaluate(()=>window.changeActive(false));await page.waitForFunction(()=>window.fixtureActive===false&&window.current.tidy.changes.length===0);
  await page.evaluate(()=>window.changeActive(true));await page.waitForFunction(()=>window.fixtureActive===true&&window.current.tidy.changes.length>0);
  await page.getByRole('button',{name:'全部通过',exact:true}).click();await page.waitForFunction(()=>window.current.tidy.notice.includes('已通过'));
  await page.waitForFunction(id=>window.current.items.some(x=>x.id===id&&x.summary==='Approved while running'),items[0].id);
  assert.equal(await page.evaluate(()=>window.current.summary),originalSummary);
  if(background)await select(page,items[1].id,items[1].title);
  await page.evaluate(()=>window.runs.at(-1).resolve());await page.waitForFunction(()=>!window.current.busy);
  if(!background)assert.ok((await page.locator('body').innerText()).includes('RECEIPT_MARKER_'+index));
  await select(page,items[0].id,items[0].title);
  const retained=(await page.locator('body').innerText()).includes('RECEIPT_MARKER_'+index);
  const summary=await page.evaluate(()=>window.current.summary);
  const recovery=await page.getByLabel('保留的草稿',{exact:true}).count();
  const record={sourceId,background,scenario:'approval during clean execution, reselect after terminal',retained,originalSummary,summary,recovery,status:retained?'PASS':'FAIL'};
  evidence.push(record);console.log(JSON.stringify(record));
  await page.close();
 }
 // 「停止后分步回执 + 重选保留」只由 SQL 编辑器的停止按钮触发；该编辑器随 QueriesPage 迁移下线，
 // 命令编辑器没有停止入口，因此不再保留这条断言（详见文件头的下线理由）。

 for(const sourceId of ['redis','kafka']) for(const scenario of ['no approval','dirty draft','unknown after approval']) {
  const {page,connectionId,items}=await setup(sourceId,true);
  await select(page,items[0].id,items[0].title);
  await page.evaluate(()=>window.nextRun='defer');await start(page,sourceId);
  const index=await page.evaluate(()=>window.executions);
  if(scenario!=='no approval'){
   store.proposeTidy({connectionId,sourceId,changes:[{id:items[0].id,kind:'update',summary:'Approved while running'}]});
   await page.evaluate(()=>window.changeActive(false));await page.waitForFunction(()=>window.fixtureActive===false&&window.current.tidy.changes.length===0);
   await page.evaluate(()=>window.changeActive(true));await page.waitForFunction(()=>window.fixtureActive===true&&window.current.tidy.changes.length>0);
   await page.getByRole('button',{name:'全部通过',exact:true}).click();await page.waitForFunction(()=>window.current.tidy.notice.includes('已通过'));
   await page.waitForFunction(id=>window.current.items.some(x=>x.id===id&&x.summary==='Approved while running'),items[0].id);
  }
  if(scenario==='dirty draft')await title(page).fill('Edited');
  await page.evaluate(unknown=>unknown?window.runs.at(-1).reject():window.runs.at(-1).resolve(),scenario==='unknown after approval');
  await page.waitForFunction(()=>!window.current.busy);
  const marker=scenario==='unknown after approval'?'Controlled partial unknown':'RECEIPT_MARKER_'+index;
  assert.ok((await page.locator('body').innerText()).includes(marker),'receipt must be displayed before reselect');
  await select(page,items[1].id,items[1].title);await select(page,items[0].id,scenario==='dirty draft'?'Edited':items[0].title);
  const retained=(await page.locator('body').innerText()).includes(marker);
  if(sourceId==='kafka'&&scenario==='unknown after approval'&&retained)assert.ok((await page.locator('body').innerText()).includes('9007199254740993'),'retain confirmed partial offsets alongside unknown');
  const record={sourceId,scenario,retained,status:retained?'PASS':'FAIL'};
  evidence.push(record);console.log(JSON.stringify(record));await page.close();
 }


 for(const sourceId of ['redis','kafka']) {
  const {page,connectionId,items}=await setup(sourceId,true);
  const original=items[0];await select(page,original.id,original.title);
  const snapshot=()=>page.evaluate(()=>window.getSnapshot());
  const visible=()=>page.locator('body').innerText();
  const record=scenario=>{const item={sourceId,scenario,status:'PASS'};evidence.push(item);console.log(JSON.stringify(item));};
  async function approve(summary){
   store.proposeTidy({connectionId,sourceId,changes:[{id:original.id,kind:'update',summary}]});
   await page.evaluate(()=>window.changeActive(false));await page.waitForFunction(()=>window.fixtureActive===false&&window.current.tidy.changes.length===0);
   await page.evaluate(()=>window.changeActive(true));await page.waitForFunction(()=>window.fixtureActive===true&&window.current.tidy.changes.length>0);
   await page.getByRole('button',{name:'全部通过',exact:true}).click();
   await page.waitForFunction(summary=>window.current.items.some(x=>x.summary===summary),summary);
   await page.waitForFunction(()=>!window.current.tidy.busy);
  }
  for(const [outcome,expected] of [['success','succeeded'],['failure','failed'],['cancelled','cancelled'],['empty','succeeded']]){
   await page.evaluate(mode=>window.nextRun=mode,outcome==='failure'&&!sqlSources.has(sourceId)?'business-failure':outcome);
   await start(page,sourceId);await page.waitForFunction(()=>!window.current.busy);
   assert.equal((await snapshot()).status,expected);
   await page.evaluate(()=>window.savedSnapshot=window.getSnapshot());
   const oldSummary=await page.evaluate(()=>window.current.summary);
   await approve('After terminal '+outcome);
   await select(page,items[1].id,items[1].title);await select(page,original.id,original.title);
   assert.equal(await page.evaluate(()=>window.getSnapshot()===window.savedSnapshot),true);
   assert.equal(await page.evaluate(()=>window.current.summary),oldSummary);
   assert.ok((await page.locator('#error').innerText()).includes('执行结果已保留'));
   const stem=original.title.replace(/ \d+$/,'');
   await page.getByLabel('搜索经验库',{exact:true}).fill(stem);await page.getByLabel('搜索经验库',{exact:true}).press('Enter');
   await page.waitForFunction(()=>window.current.items.length===1);await select(page,original.id,original.title);
   assert.equal(await page.evaluate(()=>window.getSnapshot()===window.savedSnapshot),true);
   await page.getByLabel('搜索经验库',{exact:true}).fill('');await page.getByLabel('搜索经验库',{exact:true}).press('Enter');await page.waitForFunction(()=>window.current.items.length===2);
   record('terminal '+outcome+' survives later approval, filter and return without baseline change');
  }
  await saveCurrent(page,sourceId);assert.ok((await page.locator('#error').innerText()).includes('更新'));
  const publication=calls.filter(x=>x.connectionId===connectionId&&x.action.endsWith('-publish')).at(-1);
  assert.equal(publication.expectedVersion,original.version);record('retained clean execution keeps original save baseline and reports conflict');
  const retained=page.getByLabel('保留的草稿',{exact:true});
  await page.evaluate(()=>window.failGet=true);await page.getByRole('button',{name:/^重新加载/}).click();
  await page.waitForFunction(()=>window.current.editorDisabled&&window.current.error);
  assert.equal(await snapshot(),undefined);await retained.getByRole('button',{name:'恢复草稿与执行结果',exact:true}).waitFor();
  await page.evaluate(()=>window.delayGet=true);await page.getByRole('button',{name:'重新读取',exact:true}).click();await page.waitForFunction(()=>window.loadPending);
  await select(page,original.id);assert.equal(await page.evaluate(()=>window.current.editorDisabled),true,'reselect cannot bypass pending reload');
  await select(page,items[1].id,items[1].title);await page.evaluate(()=>window.releaseLoad());
  await page.waitForFunction(()=>!window.loadPending);assert.equal(await title(page).inputValue(),items[1].title);assert.equal(await snapshot(),undefined);
  await select(page,original.id,original.title);await page.waitForFunction(()=>!window.current.editorDisabled);
  assert.equal(await snapshot(),undefined);assert.equal(await retained.locator('p').count(),1);
  await retained.getByRole('button',{name:'恢复草稿与执行结果',exact:true}).click();
  assert.deepEqual(await snapshot(),await page.evaluate(()=>window.savedSnapshot));
  await saveCurrent(page,sourceId);assert.ok((await page.locator('#error').innerText()).includes('更新'));
  record('failed reload, delayed retry and navigation retain original execution and conflict baseline');
  for(let index=0;index<3;index++){
   await page.getByRole('button',{name:/^重新加载/}).click();await page.waitForFunction(()=>!window.current.editorDisabled);
   assert.equal(await snapshot(),undefined);assert.equal(await retained.locator('p').count(),1);
   await retained.getByRole('button',{name:'恢复草稿与执行结果',exact:true}).click();
   assert.equal((await snapshot()).status,'succeeded');
  }
  record('repeated clean reload and recovery keep one original token and its terminal snapshot');
  await title(page).fill('Dirty executed draft');await page.getByRole('button',{name:/^重新加载/}).click();await page.waitForFunction(()=>!window.current.editorDisabled);
  await retained.getByRole('button',{name:'恢复未保存草稿',exact:true}).click();
  assert.equal(await title(page).inputValue(),'Dirty executed draft');assert.equal((await snapshot()).status,'succeeded');
  record('dirty executed draft restores both metadata and execution result');
  await page.getByRole('button',{name:/^重新加载/}).click();await page.waitForFunction(()=>!window.current.editorDisabled);
  await approve('Clean automatic refresh');await select(page,original.id,original.title);
  assert.equal(await page.evaluate(()=>window.current.summary),'Clean automatic refresh');assert.equal(await snapshot(),undefined);
  record('clean unexecuted cached draft still refreshes to latest stored content');
  await select(page,items[1].id,items[1].title);await start(page,sourceId);await page.waitForFunction(()=>!window.current.busy);assert.ok(await snapshot());
  await page.evaluate(source=>source==='mysql'||source==='oracle'?window.changeSchema('other'):window.changeExecutionContext('1'),sourceId);
  await page.waitForFunction(()=>!window.getSnapshot());
  await page.evaluate(source=>source==='mysql'||source==='oracle'?window.changeSchema('app'):window.changeExecutionContext('0'),sourceId);
  await page.waitForFunction(()=>!window.current.busy);
  await retained.getByRole('button',{name:'恢复未保存草稿',exact:true}).click();
  assert.equal(await title(page).inputValue(),'Dirty executed draft');assert.equal(await snapshot(),undefined);
  assert.equal(await page.getByLabel('本次执行内容',{exact:true}).count(),0);
  record('target A to B to A clears active cached and retained execution facts while preserving text');
  await select(page,'','');await edit(page,sourceId).fill(sqlSources.has(sourceId)?'SELECT 7':sourceId==='redis'?'  GET new  ':'  TOPICS  ');await title(page).fill('  Normalized  ');await page.getByLabel('标签',{exact:true}).fill('tag, tag');
  await start(page,sourceId);await page.waitForFunction(()=>!window.current.busy);const firstIndex=await page.evaluate(()=>window.executions);
  const firstSnapshot=await snapshot();await saveCurrent(page,sourceId);
  assert.deepEqual(await snapshot(),firstSnapshot);const savedId=await page.evaluate(()=>window.current.selectedId);assert.ok(savedId);
  const stored=rows(sourceId,connectionId).find(x=>x.id===savedId);assert.ok(stored);await select(page,savedId,stored.title);assert.deepEqual(await snapshot(),firstSnapshot);assert.equal(await page.getByLabel('标签',{exact:true}).inputValue(),stored.tags.join(', '));assert.equal(stored.tags.filter(x=>x==='tag').length,1);assert.equal(await edit(page,sourceId).innerText(),stored.originalSql??stored.text);
  record('first save normalization and actual saved ID retain the same execution snapshot');
  await start(page,sourceId);await page.waitForFunction(()=>!window.current.busy);const nextIndex=await page.evaluate(()=>window.executions);
  assert.equal(nextIndex,firstIndex+1);assert.ok((await visible()).includes('RECEIPT_MARKER_'+nextIndex));
  assert.equal((await visible()).includes('RECEIPT_MARKER_'+firstIndex),false);
  record('next execution replaces only its draft previous result');await page.close();
 }


 assert.deepEqual(pageErrors,[]);
 const failures=evidence.filter(x=>x.status==='FAIL');
 await writeFile(resolve(out,'result.json'),JSON.stringify({status:failures.length?'FAIL':'PASS',checks:evidence.length,evidence,pageErrors},null,2));
 assert.equal(failures.length,0,'execution facts must survive refreshed selection');
} catch(error) {
 await writeFile(resolve(out,'result.json'),JSON.stringify({status:'FAIL',checks:evidence.length,evidence,pageErrors,error:error.stack},null,2));throw error;
} finally {await browser.close();await new Promise(done=>server.close(done))}
