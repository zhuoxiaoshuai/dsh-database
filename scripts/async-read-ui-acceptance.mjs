import {build} from 'esbuild'
import {readFile,writeFile} from 'node:fs/promises'
import {launchBrowser} from './lib/browser.mjs'
import assert from 'node:assert/strict'
const result=await build({entryPoints:['test/fixtures/async-read-ui.tsx'],bundle:true,write:false,format:'iife',platform:'browser',define:{'process.env.NODE_ENV':'"production"'},logLevel:'silent',plugins:[{
 name:'expose-existing-private-hook',setup(b){b.onLoad({filter:/src[\\/]client[\\/]nacos[\\/]workspace\.tsx$/},async args=>({contents:await readFile(args.path,'utf8')+'\nexport {useRead as __auditUseRead};',loader:'tsx'}))}
}]})
const browser=await launchBrowser({channel:'msedge'})
const page=await browser.newPage()
const errors=[];page.on('pageerror',error=>errors.push(error.message))
const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
const evidence={scope:'Real React 18 and Chromium; actual production hooks and retained-workspace component. Mock remote I/O only, no HTTP server or real service.'}
try{
 await page.setContent('<div id="kafka"></div><div id="nacos"></div>')
 await page.addScriptTag({content:result.outputFiles[0].text})
 await page.evaluate(()=>window.mountKafka(true))
 await page.waitForFunction(()=>window.kafkaState.busy&&window.kafkaCalls.length===1)
 await page.evaluate(()=>window.mountKafka(false))
 await page.waitForFunction(()=>!window.kafkaState.busy)
 await page.evaluate(()=>window.mountKafka(true))
 await frame()
 evidence.kafkaSameGenerationReentry=await page.evaluate(()=>({calls:window.kafkaCalls.length,state:window.kafkaState,firstAborted:window.kafkaCalls[0].signal.aborted}))
 assert.equal(evidence.kafkaSameGenerationReentry.calls,2)
 assert.equal(evidence.kafkaSameGenerationReentry.firstAborted,true)
 await page.evaluate(()=>window.mountKafka(true,0,'bridge'))
 await page.waitForFunction(()=>window.kafkaState.busy&&window.kafkaCalls.length===3)
 await page.evaluate(()=>window.mountKafka(true,1,'bridge'))
 await frame()
 evidence.kafkaTransportReplacement=await page.evaluate(()=>({calls:window.kafkaCalls.length,state:window.kafkaState,lastRequestAborted:window.kafkaCalls.at(-1).signal.aborted}))
 assert.equal(evidence.kafkaTransportReplacement.calls,4)
 assert.equal(evidence.kafkaTransportReplacement.state.busy,true)
 assert.equal(evidence.kafkaTransportReplacement.lastRequestAborted,false)

 await page.evaluate(()=>{window.kafkaCalls[2].resolve({label:'stale'});window.kafkaCalls[3].resolve({label:'fresh'})})
 await page.waitForFunction(()=>!window.kafkaState.busy&&window.kafkaState.value?.label==='fresh')
 evidence.kafkaSettled=await page.evaluate(()=>window.kafkaState)
 assert.equal(evidence.kafkaSettled.busy,false)
 assert.equal(evidence.kafkaSettled.value.label,'fresh')
 for(let i=0;i<21;i++){
  await page.evaluate(i=>window.mountNacos('scope-'+i),i)
  await page.waitForFunction(i=>window.nacosStates?.['scope-'+i]?.value!==undefined&&!window.nacosStates['scope-'+i].busy,i)
 }
 const callsBeforeRestore=await page.evaluate(()=>window.nacosCalls.length)
 await page.evaluate(()=>window.mountNacos('scope-0'))
 await page.waitForFunction(()=>window.nacosStates['scope-0'].error.includes('结果已释放'))
 await page.evaluate(()=>window.mountNacos('scope-0','new-target'))
 await frame()
 evidence.nacosTargetAfterEviction=await page.evaluate(before=>({callsBeforeRestore:before,callsAfterTargetChange:window.nacosCalls.length,
   newTargetRequests:window.nacosCalls.filter(call=>call.namespaceId==='new-target').length,state:window.nacosStates['scope-0']}),callsBeforeRestore)
 assert.equal(evidence.nacosTargetAfterEviction.newTargetRequests,1)
 assert.deepEqual(errors,[])
 evidence.pageErrors=errors
 evidence.status='PASS'
 await page.evaluate(()=>window.unmount())
 await writeFile('artifacts/architecture-repair-2026-11-05/async-read-ui.json',JSON.stringify(evidence,null,2))
 console.log(JSON.stringify(evidence,null,2))
}finally{await browser.close()}
