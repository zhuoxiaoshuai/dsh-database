import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createKnowledgeUiFixture } from './lib/knowledge-ui-fixture.mjs'

const out = resolve('artifacts/ui/knowledge-command-owner')
const { evidence, pageErrors, setup, select, title, browser, server } = await createKnowledgeUiFixture({ out, commands: 'command-owner' })
const commandEditor=(page,sourceId)=>page.getByLabel(sourceId==='redis'?'Redis 命令':'Kafka 命令',{exact:true});


try {
 for(const sourceId of ['redis','kafka']) {
  for(const change of [false,true]) {
   for(const outcome of ['success','failure']) {
    const {page}=await setup(sourceId);
    await commandEditor(page,sourceId).fill(sourceId==='redis'?'GET probe':'TOPICS');
    await title(page).fill('before');
    await page.evaluate(()=>window.nextRun='defer');
    await page.getByRole('button',{name:'试运行',exact:true}).click();await page.waitForFunction(()=>window.runs?.length===1);
    if(change)await title(page).fill('after');
    await page.evaluate(outcome=>outcome==='success'?window.runs[0].resolve():window.runs[0].reject(),outcome);
    await page.waitForFunction(()=>!window.current.busy);
    assert.equal(await title(page).inputValue(),change?'after':'before');
    const actual=await page.evaluate(()=>({result:window.current.result,runError:window.current.runError}));
    const visible=(await page.locator('body').innerText()).includes(outcome==='success'?'RECEIPT_MARKER_1':'Controlled partial unknown');
    evidence.push({sourceId,scenario:(change?'edit title during ':'control without edit ')+outcome,actual,visible,status:visible?'PASS':'FAIL'});await page.close();
   }
  }
 }

 for(const sourceId of ['redis','kafka']) {
  const {page,items,connectionId}=await setup(sourceId,true);
  const text=sourceId==='redis'?'GET probe':'TOPICS';
  for(const field of ['text','title','summary','tags','revert'])for(const outcome of ['success','failure','business-failure']){
   await select(page,'','');await commandEditor(page,sourceId).fill(text);await title(page).fill('before');
   await page.evaluate(()=>window.nextRun='defer');await page.getByRole('button',{name:'试运行',exact:true}).click();
   const index=await page.evaluate(()=>window.executions);
   if(field==='text')await commandEditor(page,sourceId).fill(sourceId==='redis'?'GET changed':'GROUPS');
   else if(field==='revert'){await title(page).fill('temporary');await title(page).fill('before');}
   else await page.getByLabel(field==='summary'?'简介':field==='tags'?'标签':'标题',{exact:true}).fill('after');
   await page.evaluate(outcome=>{const run=window.runs.at(-1);outcome==='success'?run.resolve():outcome==='failure'?run.reject():run.businessFailure()},outcome);
   await page.waitForFunction(()=>!window.current.busy);
   if(outcome==='success')assert.ok((await page.locator('body').innerText()).includes('RECEIPT_MARKER_'+index));
   else assert.ok((await page.locator('body').innerText()).includes(outcome==='failure'?'Controlled partial unknown':'Controlled business failure'));
   if(field==='text')assert.ok((await page.locator('body').innerText()).includes('结果来自修改前的内容'));
   else assert.equal(await page.getByText('结果来自修改前的内容',{exact:false}).count(),0);
   if(sourceId==='kafka'&&outcome==='failure')assert.ok((await page.locator('body').innerText()).includes('9007199254740993'),'partial Kafka receipt remains visible beside error');
   assert.equal(await commandEditor(page,sourceId).innerText(),field==='text'?(sourceId==='redis'?'GET changed':'GROUPS'):text);
   if(field!=='text')assert.equal(await page.getByLabel(field==='summary'?'简介':field==='tags'?'标签':'标题',{exact:true}).inputValue(),field==='revert'?'before':'after');
   evidence.push({sourceId,scenario:'production editor '+field+' during '+outcome,status:'PASS'});
  }
  await select(page,items[0].id,items[0].title);await commandEditor(page,sourceId).fill(text);
  await page.evaluate(()=>{window.nextRun='defer';window.current.tryRun();window.current.tryRun()});
  const index=await page.evaluate(()=>window.executions);await commandEditor(page,sourceId).press('Control+Enter');
  assert.equal(await page.evaluate(()=>window.executions),index,'reentrant click/shortcut cannot dispatch twice');
  await select(page,items[1].id,items[1].title);await title(page).fill('Other typing');
  await page.evaluate(()=>window.runs.at(-1).resolve());await page.waitForFunction(()=>!window.current.busy);
  assert.equal(await page.getByText('RECEIPT_MARKER_'+index,{exact:true}).count(),0);
  await select(page,items[0].id,items[0].title);assert.ok((await page.locator('body').innerText()).includes('RECEIPT_MARKER_'+index));
  evidence.push({sourceId,scenario:'background run, other draft edits, return and synchronous duplicate run',status:'PASS'});
  await select(page,'','');await commandEditor(page,sourceId).fill(text);await title(page).fill('Retained owner');
  await page.evaluate(()=>window.nextRun='defer');await page.getByRole('button',{name:'试运行',exact:true}).click();const retainedIndex=await page.evaluate(()=>window.executions);
  await select(page,'','');await title(page).fill('Intermediate');await select(page,'','');
  await page.evaluate(()=>window.runs.at(-1).resolve());await page.waitForFunction(()=>!window.current.busy);
  await page.getByLabel('保留的草稿',{exact:true}).locator('p').filter({hasText:'Retained owner'}).getByRole('button').click();
  assert.ok((await page.locator('body').innerText()).includes('RECEIPT_MARKER_'+retainedIndex));
  evidence.push({sourceId,scenario:'multiple new drafts retain original execution receipt and restore it',status:'PASS'});
  await page.evaluate(()=>window.nextRun='defer');await page.getByRole('button',{name:'试运行',exact:true}).click();const old=await page.evaluate(()=>window.runs.length-1);
  await page.evaluate(()=>window.changeExecutionContext('1'));await page.waitForFunction(()=>!window.current.busy);await page.evaluate(()=>window.changeExecutionContext('0'));await page.waitForFunction(()=>!window.current.busy);
  assert.equal(await page.evaluate(()=>window.current.result),undefined);assert.equal(await page.evaluate(()=>window.current.runError),'');
  await page.evaluate(()=>window.nextRun='defer');await page.getByRole('button',{name:'试运行',exact:true}).click();
  const newIndex=await page.evaluate(()=>window.executions);await page.evaluate(old=>window.runs[old].resolve(),old);await page.waitForTimeout(100);
  assert.equal(await page.evaluate(()=>window.current.busy),true);
  await page.evaluate(()=>window.runs.at(-1).resolve());await page.waitForFunction(()=>!window.current.busy);
  assert.ok((await page.locator('body').innerText()).includes('RECEIPT_MARKER_'+newIndex));
  evidence.push({sourceId,scenario:'execution context A to B to A clears results and stale cleanup cannot unlock current run',status:'PASS'});
  for(const kind of ['generation','connection']){
   await page.evaluate(()=>window.nextRun='defer');await page.getByRole('button',{name:'试运行',exact:true}).click();const old=await page.evaluate(()=>window.runs.length-1);
   await page.evaluate(({kind,id})=>kind==='generation'?window.changeGeneration('g2'):window.changeConnection(id+'-other'),{kind,id:connectionId});
   await page.waitForFunction(()=>!window.current.busy);assert.equal(await page.evaluate(()=>window.current.result),undefined);
   await commandEditor(page,sourceId).fill(text);await page.evaluate(()=>window.nextRun='defer');await page.getByRole('button',{name:'试运行',exact:true}).click();
   await page.evaluate(old=>window.runs[old].resolve(),old);await page.waitForTimeout(100);assert.equal(await page.evaluate(()=>window.current.busy),true);
   await page.evaluate(()=>window.runs.at(-1).resolve());await page.waitForFunction(()=>!window.current.busy);
   evidence.push({sourceId,scenario:kind+' switch rejects prior execution and keeps new execution locked',status:'PASS'});
  }
  await page.evaluate(()=>window.nextRun='defer');await page.getByRole('button',{name:'试运行',exact:true}).click();await page.evaluate(()=>{window.unmountApp();window.runs.at(-1).resolve()});await page.waitForTimeout(100);
  evidence.push({sourceId,scenario:'StrictMode and unmount discard late execution response',status:'PASS'});await page.close();
 }
 assert.deepEqual(pageErrors,[]);await writeFile(resolve(out,'result.json'),JSON.stringify({status:evidence.some(x=>x.status==='FAIL')?'FAIL':'PASS',evidence,pageErrors,scope:'real command Hook, production Redis/Kafka editors and result views; actual connectionBridge HTTP parser and knowledge Host store; execution responses controlled'},null,2));console.log(JSON.stringify(evidence,null,2));
 assert.deepEqual(evidence.filter(item=>item.status==='FAIL'),[], 'all execution-owner scenarios must satisfy correct behavior');
}catch(error){await writeFile(resolve(out,'result.json'),JSON.stringify({status:'FAIL',evidence,pageErrors,error:error.stack},null,2));throw error}
finally{await browser.close();await new Promise(done=>server.close(done))}
