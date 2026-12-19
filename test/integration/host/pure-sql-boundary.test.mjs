import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { OracleValueResources } from '../../../src/host/data-sources/oracle/resources.mjs'
import { bundleWithMetafile } from '../../support/tsx-harness.mjs'
import { quoteIdentifier } from '../../../src/host/query-policy.mjs'
import { verifyHostBoundary } from '../../../scripts/runtime-output-map.mjs'
import { assertNoWorkerAssembly, inputPaths } from '../../support/dependency-boundaries.mjs'

test('SQL policy dependency closure excludes native execution assembly', async () => {
  const result=await bundleWithMetafile({entryPoints:['src/host/query-policy.mjs'],bundle:true,write:false,metafile:true,platform:'node',format:'esm',packages:'external'})
  const inputs=inputPaths(result.metafile)
  assert.ok(inputs.length)
  assert.deepEqual(inputs.filter(value=>/\/(?:driver|catalog|maintenance|resources|bridge)\.(?:mjs|ts)$/.test(value)),[])
  verifyHostBoundary(result.metafile)
  assertNoWorkerAssembly(result.metafile)
  assert.equal(quoteIdentifier('mysql','a`b'),'`a``b`')
  assert.equal(quoteIdentifier('oracle','a"b'),'"a""b"')
  assert.equal(quoteIdentifier('oceanbase-oracle','a"b'),'"a""b"')
})

test('pure SQL rules and individual SQL modules import without resource timers', () => {
  for (const entry of ['src/host/query-policy.mjs', ...['mysql','oracle','oceanbase-oracle'].map(id=>`src/host/data-sources/${id}/module.ts`)]) {
    const child=spawnSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',`let timers=0;const original=globalThis.setInterval;globalThis.setInterval=(...args)=>{timers++;return original(...args)};await import(${JSON.stringify(new URL('../../../' +entry,import.meta.url).href)});if(timers)throw new Error('Import started '+timers+' timers')`],{encoding:'utf8',timeout:30000})
    assert.equal(child.status,0,entry+'\n'+child.stderr)
  }
})

test('Oracle sweep is explicitly started and survives reset until close', async () => {
  const resource=new OracleValueResources({sweepMs:10})
  assert.equal(resource.timer,undefined)
  resource.start()
  const timer=resource.timer
  assert.ok(timer)
  resource.start()
  assert.equal(resource.timer,timer)
  await resource.reset()
  assert.equal(resource.timer,timer)
  await resource.close()
  await resource.close()
  assert.equal(resource.timer,undefined)
})
