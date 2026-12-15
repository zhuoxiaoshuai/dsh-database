import test from 'node:test'
import assert from 'node:assert/strict'
import {connectionBridge} from '../src/client/connection-bridge.ts'

const base = {mode:'host',connections:[],tables:()=>[],execute:async()=>({})}
test('lost or malformed acceptance receipts reconcile through the operation ID', async t => {
  const previous = globalThis.fetch; t.after(() => {globalThis.fetch = previous})
  for (const failure of ['lost','malformed']) {
    let posts = 0, gets = 0
    globalThis.fetch = async (_url, options) => {
      if (options.method === 'POST') {posts++; if (failure === 'lost') throw new TypeError('network'); return new Response('{}',{status:202})}
      gets++; return Response.json({revision:7,structureRevision:3,connections:[{id:'accepted',lifecycle:{operationId:'nonce'}}]})
    }
    const receipt = await connectionBridge('owner','owner',base).startConnection({},'nonce')
    assert.deepEqual(receipt,{connectionId:'accepted',operationId:'nonce',revision:7,structureRevision:3})
    assert.deepEqual([posts,gets],[1,1])
  }
})

test('unknown acceptance survives a failed reconciliation, while definite rejection does not poll', async t => {
  const previous = globalThis.fetch; t.after(() => {globalThis.fetch = previous})
  globalThis.fetch = async () => {throw new TypeError('network')}
  await assert.rejects(connectionBridge('owner','owner',base).startConnection({},'nonce'), error => error.acceptanceUnknown === true)
  let requests = 0
  globalThis.fetch = async () => {requests++; return Response.json({error:'connection busy',code:'connection_busy'},{status:409})}
  await assert.rejects(connectionBridge('owner','owner',base).startConnection({},'nonce'), error => !error.acceptanceUnknown && error.code === 'connection_busy')
  assert.equal(requests,1)
})

test('a settled acceptance receipt carries the connection inline and skips reconciliation', async t => {
  const previous = globalThis.fetch; t.after(() => {globalThis.fetch = previous})
  let posts = 0, gets = 0
  globalThis.fetch = async (_url, options) => {
    if (options.method === 'POST') {posts++; return Response.json({connectionId:'fresh',operationId:'nonce',connection:{id:'fresh',live:true,health:'ready'}},{status:202})}
    gets++; return Response.json({connections:[]})
  }
  const receipt = await connectionBridge('owner','owner',base).startConnection({},'nonce')
  assert.equal(receipt.connection?.live,true)
  assert.deepEqual([posts,gets],[1,0])
})

test('a definite failure inside the wait window passes through without reconciliation', async t => {
  const previous = globalThis.fetch; t.after(() => {globalThis.fetch = previous})
  let posts = 0, gets = 0
  globalThis.fetch = async (_url, options) => {
    if (options.method === 'POST') {posts++; return Response.json({connectionId:'fresh',operationId:'nonce',failure:'拒绝访问，用户密码错误'},{status:202})}
    gets++; return Response.json({connections:[]})
  }
  const receipt = await connectionBridge('owner','owner',base).startConnection({},'nonce')
  assert.equal(receipt.failure,'拒绝访问，用户密码错误')
  assert.deepEqual([posts,gets],[1,0])
})
