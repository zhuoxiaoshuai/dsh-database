import test from 'node:test'
import assert from 'node:assert/strict'
import {ConnectionService} from '../../../src/host/connection-service.ts'
import {SavedDatabaseConnections} from '../../../src/host/saved-connections.ts'
import {createConnectionWorkspaceBridge} from '../../../src/client/workspace/connection-workspace-bridge.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import {memoryPasswordProtector} from '../../support/memory-password-protector.ts'

const other = { ...connectionInput({name:'B'}), id: undefined }

async function fixture(t) {
  const {directory, cleanup} = temporaryDirectory('connection-operation-isolation-')
  t.after(cleanup)
  new SavedDatabaseConnections(directory).save({connections:[
    {id:'a',settings:{...connectionInput({name:'A'}),password:''}},
    {id:'b',settings:{...other,password:''}},
  ]})
  const service = new ConnectionService(() => true, directory, undefined, memoryPasswordProtector)
  t.after(() => service.dispose())
  const [a,b] = service.list()
  service.organizeWorkspace({folders:[{id:'f1',name:'F1'},{id:'f2',name:'F2'}],connections:[{id:'a',folderId:'f1'},{id:'b',folderId:'f2'}]})
  return {service, a, b}
}

test('single connection move changes only that row and rejects stale full-tree payloads', async t => {
  const {service, a, b} = await fixture(t)
  const before = service.snapshot()
  const moved = service.moveConnection({id:a.id, revision:before.structureRevision, beforeId:null, folderId:'f2'})
  const after = service.snapshot()
  assert.deepEqual(after.connections.map(row => row.id), ['b','a'])
  assert.deepEqual(after.folders, before.folders)
  assert.deepEqual(after.connections.find(row => row.id === b.id), before.connections.find(row => row.id === b.id))
  assert.deepEqual(Object.keys(moved).sort(), ['connection','revision','structureRevision'])
  assert.equal(moved.connection.id, a.id)
  assert.equal(moved.connection.folderId, 'f2')
  assert.equal(moved.revision, after.revision)
  assert.equal(moved.structureRevision, after.structureRevision)
  assert.throws(() => service.moveConnection({id:a.id, revision:before.structureRevision, beforeId:b.id, folderId:'f1'}), /已变化|修订/)
  assert.throws(() => service.moveConnection({id:a.id, revision:after.structureRevision, beforeId:a.id, folderId:'f1'}), /自身|锚点/)
  assert.throws(() => service.moveConnection({id:a.id, revision:after.structureRevision, beforeId:null, folderId:'f2', connections:[{id:'b'}]}), /单连接|多余/)
})

test('single connection lifecycle receipts expose only the target row and monotonic revision', async t => {
  const {service, a, b} = await fixture(t)
  const before = service.snapshot()
  await service.stopRecovery(a.id)
  const paused = service.state(a.id)
  assert.deepEqual(Object.keys(paused).sort(), ['connection','revision','structureRevision'])
  assert.equal(paused.connection.id, a.id)
  assert.equal(paused.connection.recoveryPaused, true)
  assert.ok(paused.revision > before.revision)
  assert.equal(paused.structureRevision, before.structureRevision)
  assert.deepEqual(service.snapshot().connections.find(row => row.id === b.id), before.connections.find(row => row.id === b.id))
  service.resumeRecovery(a.id)
  const resumed = service.state(a.id)
  assert.ok(resumed.revision > paused.revision)
  assert.equal(resumed.structureRevision, paused.structureRevision)
  assert.equal(resumed.connection.recoveryPaused, false)
})

test('another connection lifecycle change cannot stale a single node move', async t => {
  const {service, a, b} = await fixture(t)
  const before = service.snapshot()
  await service.stopRecovery(b.id)
  assert.ok(service.snapshot().revision > before.revision)
  assert.equal(service.snapshot().structureRevision, before.structureRevision)
  const moved = service.moveConnection({id:a.id,revision:before.structureRevision,beforeId:null,folderId:'f2'})
  assert.equal(moved.connection.folderId,'f2')
  assert.equal(service.list().find(row=>row.id===b.id).recoveryPaused,true)
})

test('single connection state projects one row without building the whole snapshot', async t => {
  const {service, a} = await fixture(t)
  service.snapshot = () => { throw new Error('full snapshot is forbidden for scoped state') }
  const state = service.state(a.id)
  assert.equal(state.connection.id,a.id)
  assert.equal(typeof state.revision,'number')
  assert.equal(typeof state.structureRevision,'number')
  assert.deepEqual(service.state('missing'),{revision:state.revision,structureRevision:state.structureRevision})
})

test('single connection move validates folder and anchor before writing', async t => {
  const {service, a, b} = await fixture(t)
  const revision = service.snapshot().structureRevision
  assert.throws(() => service.moveConnection({id:a.id,revision,beforeId:null,folderId:'missing'}), /文件夹/)
  assert.throws(() => service.moveConnection({id:a.id,revision,beforeId:'missing',folderId:'f1'}), /锚点|连接/)
  assert.equal(service.snapshot().structureRevision, revision)
  assert.deepEqual(service.snapshot().connections.map(row => [row.id,row.folderId]), [['a','f1'],['b','f2']])
})

test('right workspace bridge omits management and forces the owning connection', async () => {
  const calls = []
  const full = {
    mode:'host', connections:[], tables:()=>[],
    organizeWorkspace:async()=>{throw new Error('forbidden')},
    removeConnection:async()=>{throw new Error('forbidden')},
    execute:async(row,text)=>{calls.push(['execute',row.id,text]);return {columns:[]}},
    catalog:async(row,input)=>{calls.push(['catalog',row.id,input.kind]);return {}},
    templates:async(action,body)=>{calls.push(['templates',action,body.connectionId,body.generation]);return {}},
    sourceRequest:async(row,action,input)=>{calls.push(['sourceRequest',row.id,action,input]);return {}},
    redis:async(row,action,input)=>{calls.push(['redis',row.id,action,input]);return {}},
    executions:async(action,body)=>{
      calls.push(['executions',action,body.id,body.connectionId])
      if (action === 'execution-get' || action === 'execution-cancel') return {connectionId:body.executionId === 'owned' ? 'a' : 'b'}
      if (action === 'execution-wait' || action === 'execution-list') return {revision:4,items:[{connectionId:'a',executionId:'owned'},{connectionId:'b',executionId:'foreign'}],events:[{connectionId:'a',type:'EXECUTION_FINISHED'},{connectionId:'b',type:'EXECUTION_FINISHED'}]}
      return {}
    },
  }
  const scoped = createConnectionWorkspaceBridge(full, {id:'a',generation:'ga',name:'A'})
  for (const key of ['organizeWorkspace','removeConnection','disconnectConnection','updateConnection','activate','importConnections','listWorkspace','connections']) assert.equal(key in scoped, false, key)
  await scoped.execute({id:'b'}, 'SELECT 1', new AbortController().signal)
  await scoped.catalog({id:'b'}, {kind:'schemas'})
  await scoped.templates('template-get', {connectionId:'b',generation:'gb',id:'t1'})
  await scoped.executions('execution-document-run', {id:'b',connectionId:'b',generation:'gb'})
  await scoped.executions('execution-latest', {id:'b'})
  await assert.rejects(scoped.executions('execution-get', {executionId:'foreign'}), /不属于当前连接/)
  await assert.rejects(scoped.executions('execution-cancel', {executionId:'foreign'}), /不属于当前连接/)
  await scoped.executions('execution-cancel', {executionId:'owned'})
  const page = await scoped.executions('execution-wait', {revision:1,connectionId:'b'})
  assert.deepEqual(page.items.map(item => item.executionId), ['owned'])
  assert.deepEqual(page.events.map(event => event.connectionId), ['a'])
  await scoped.sourceRequest({id:'b'}, 'catalog', {kind:'schemas'})
  await scoped.redis({id:'b'}, 'redis-key', {key:'k'})
  await assert.rejects(scoped.sourceRequest({id:'b'}, 'remove', {}), /不支持/)
  await assert.rejects(scoped.redis({id:'b'}, 'update', {}), /不支持/)
  await assert.rejects(scoped.templates('remove', {connectionId:'b'}), /不支持/)
  await assert.rejects(scoped.executions('execution-persistence-retry', {}), /不支持/)
  assert.deepEqual(calls, [
    ['execute','a','SELECT 1'],['catalog','a','schemas'],['templates','knowledge-template-get','a','ga'],
    ['executions','execution-document-run','a','a'],['executions','execution-latest','a','a'],
    ['executions','execution-get','a','a'],['executions','execution-cancel','a','a'],
    ['executions','execution-cancel','a','a'],['executions','execution-wait',undefined,'a'],
    ['sourceRequest','a','catalog',{kind:'schemas'}],['redis','a','redis-key',{key:'k'}],
  ])
})

test('an offline owner cannot inherit a foreign generation through generic transports', async () => {
  const calls = []
  const full = {
    mode:'host', connections:[], tables:()=>[],
    templates:async(action,body)=>{calls.push(['templates',body]);return {}},
    executions:async(action,body)=>{calls.push(['executions',body]);return {}},
  }
  const scoped = createConnectionWorkspaceBridge(full, {id:'a',generation:undefined})
  await scoped.templates('knowledge-get', {connectionId:'b',generation:'gb'})
  await scoped.executions('execution-document-get', {id:'b',connectionId:'b',generation:'gb'})
  assert.equal(calls[0][1].connectionId,'a')
  assert.equal(calls[0][1].generation,undefined)
  assert.equal(calls[1][1].id,'a')
  assert.equal(calls[1][1].connectionId,'a')
  assert.equal(calls[1][1].generation,undefined)
})
