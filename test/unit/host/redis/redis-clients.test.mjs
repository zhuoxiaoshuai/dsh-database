import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRedisClients } from '../../../../src/host/data-sources/redis/clients.mjs'
const tick = () => new Promise(resolve => setImmediate(resolve))
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const gate = () => { let resolve; const promise = new Promise(done => { resolve = done }); return {promise, resolve} }

function fixture() {
  const events = []
  const provider = { driver: {
    async open({ database }) { const client = new EventEmitter(); client.database = database; client.destroy = () => { if (client.closed) return; client.closed = true; events.push(`close:${database}`); client.emit('end') }; events.push(`open:${database}`); return client },
    async close(client) { client?.destroy() },
  } }
  return { provider, events }
}

test('repair swaps Redis generations without closing a leased client', async () => {
  const { provider, events } = fixture(), reports = []
  const clients = createRedisClients({ provider, credentials: {}, homeDatabase: '0', report: (...args) => reports.push(args) })
  await clients.initializeHome()
  const first = await clients.acquire('0')
  await clients.repairHome()
  assert.equal(events.includes('close:0'), false)
  assert.ok(reports.some(([id, state]) => id === 'transport' && state === 'ready'))
  const second = await clients.acquire('0')
  assert.notEqual(first.client, second.client)
  first.release()
  await tick()
  assert.equal(events.includes('close:0'), true)
  second.release()
  await clients.close()
})

test('an unexpected Redis socket end degrades the generation and the next acquire replaces it', async () => {
  const { provider, events } = fixture(), reports = []
  const clients = createRedisClients({ provider, credentials: {}, homeDatabase: '0', report: (...args) => reports.push(args) })
  await clients.initializeHome()
  const first = await clients.acquire('0')
  first.client.emit('end')
  assert.equal(clients.isReady('0'), false)
  assert.ok(reports.some(([id, state]) => id === 'transport' && state === 'degraded'))
  first.release()
  const second = await clients.acquire('0')
  assert.equal(clients.isReady('0'), true)
  assert.equal(events.filter(event => event === 'open:0').length, 2)
  second.release()
  await clients.close()
})

test('should degrade sentinel state on a master client error but ignore replica errors', async () => {
  const events = [], reports = []
  const provider = { driver: {
    async open({ database }) {
      const client = new EventEmitter()
      client.database = database
      // 哨兵门面：没有 end/disconnect，只能靠 client-error 感知主节点损失。
      client.redisMode = 'sentinel'
      client.destroy = () => { if (client.closed) return; client.closed = true; events.push(`close:${database}`) }
      events.push(`open:${database}`)
      return client
    },
    async close(client) { client?.destroy() },
  } }
  const clients = createRedisClients({ provider, credentials: {}, homeDatabase: '0', report: (...args) => reports.push(args) })
  await clients.initializeHome()
  const first = await clients.acquire('0')
  first.client.emit('client-error', { type: 'REPLICA', error: new Error('replica down') })
  assert.equal(clients.isReady('0'), true)
  assert.equal(reports.some(([id, state]) => id === 'transport' && state === 'degraded'), false)
  first.client.emit('client-error', { type: 'MASTER', error: new Error('master down') })
  assert.equal(clients.isReady('0'), false)
  assert.ok(reports.some(([id, state]) => id === 'transport' && state === 'degraded'))
  first.release()
  const second = await clients.acquire('0')
  assert.notEqual(first.client, second.client)
  assert.equal(events.filter(event => event === 'open:0').length, 2)
  second.release()
  await clients.close()
})

test('extra Redis databases are evicted only when idle', async () => {
  const { provider, events } = fixture()
  const clients = createRedisClients({ provider, credentials: {}, homeDatabase: '0', maxExtras: 1 })
  await clients.initializeHome()
  const lease = await clients.acquire('1')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20)
  await assert.rejects(clients.acquire('2', controller.signal), error => error.cancelled === true)
  clearTimeout(timer)
  assert.equal(events.includes('close:1'), false)
  lease.release()
  const next = await clients.acquire('2')
  await tick()
  assert.equal(events.includes('close:1'), true)
  next.release()
  await clients.close()
})

test('concurrent extra opens reserve capacity before the native login settles', async () => {
  const login = gate(), calls = []
  let physical = 0, peak = 0
  const provider = {driver:{
    async open({database}) { calls.push(database); peak = Math.max(peak, ++physical); await login.promise; return {database} },
    async close() { physical-- },
  }}
  const clients = createRedisClients({provider,homeDatabase:'0',maxExtras:2})
  try {
    const a = clients.acquire('1'), b = clients.acquire('2'), controller = new AbortController()
    const c = clients.acquire('3',controller.signal)
    const cancelled = assert.rejects(c,error=>error.cancelled)
    await tick()
    assert.deepEqual(calls,['1','2'])
    login.resolve()
    const leases = await Promise.all([a,b])
    await pause(20)
    assert.equal(peak,2)
    controller.abort(); await cancelled
    leases.forEach(lease=>lease.release())
  } finally { login.resolve(); await clients.close() }
  assert.equal(physical,0)
})

test('idle eviction holds its slot until delayed close confirms release', async () => {
  const closing = gate(), calls = []
  const provider = {driver:{
    async open({database}) { calls.push(database); return {database} },
    async close(client) { if(client.database==='1')await closing.promise },
  }}
  const clients = createRedisClients({provider,homeDatabase:'0',maxExtras:1})
  try {
    const first=await clients.acquire('1');first.release()
    const pending=clients.acquire('2')
    await pause(20)
    assert.deepEqual(calls,['1'])
    closing.resolve()
    const next=await pending;next.release()
    assert.deepEqual(calls,['1','2'])
  } finally {closing.resolve();await clients.close()}
})

test('same DB creation is shared and one cancelled waiter cannot cancel another', async () => {
  const login=gate();let opens=0
  const provider={driver:{async open(){opens++;await login.promise;return {}},async close(){}}}
  const clients=createRedisClients({provider,homeDatabase:'0',maxExtras:1})
  try {
    const controller=new AbortController()
    const cancelled=assert.rejects(clients.acquire('1',controller.signal),error=>error.cancelled)
    const other=clients.acquire('1')
    await tick();controller.abort();await cancelled
    login.resolve()
    const lease=await other
    assert.equal(opens,1);lease.release()
  } finally {login.resolve();await clients.close()}
})

test('failed opens release reserved capacity and a cancelled late open is closed', async () => {
  const late=gate(), closed=[];let attempts=0
  const provider={driver:{
    async open({database}){attempts++;if(attempts===1)throw new Error('login failed');if(database==='1')await late.promise;return {database}},
    async close(client){closed.push(client.database)},
  }}
  const clients=createRedisClients({provider,homeDatabase:'0',maxExtras:1})
  try {
    await assert.rejects(clients.acquire('1'),/login failed/)
    const controller=new AbortController()
    const cancelled=assert.rejects(clients.acquire('1',controller.signal),error=>error.cancelled)
    await tick();controller.abort();await cancelled
    const next=clients.acquire('2')
    await tick();assert.equal(attempts,2)
    late.resolve()
    const lease=await next
    assert.ok(closed.includes('1'));assert.equal(attempts,3);lease.release()
  } finally {late.resolve();await clients.close()}
})

test('extra force repair waits for old leases and confirmed close before replacement', async () => {
  const {provider,events}=fixture(),closing=gate(),close=provider.driver.close
  provider.driver.close=async client=>{await closing.promise;await close(client)}
  const clients=createRedisClients({provider,homeDatabase:'0',maxExtras:1})
  try {
    const lease=await clients.acquire('1'),repair=clients.repair('1')
    await tick();assert.equal(events.filter(event=>event==='open:1').length,1)
    lease.release()
    await pause(20);assert.equal(events.filter(event=>event==='open:1').length,1)
    closing.resolve();await repair
    assert.deepEqual(events,['open:1','close:1','open:1'])
  } finally {closing.resolve();await clients.close()}
})

test('close cancels slot waiters and force-repair lease waits without a dependency cycle', async () => {
  for (const repair of [false,true]) {
    const {provider}=fixture(),clients=createRedisClients({provider,homeDatabase:'0',maxExtras:1})
    const lease=await clients.acquire('1')
    const waiting=repair?clients.repair('1'):clients.acquire('2')
    const rejected=assert.rejects(waiting,error=>error.cancelled)
    await tick()
    await clients.close()
    await rejected
    lease.release()
  }
})

test('close retains ownership of an uninterruptible opening until late resource cleanup', async () => {
  const login=gate();let closed=false,settled=false
  const provider={driver:{async open(){await login.promise;return {}},async close(){closed=true}}}
  const clients=createRedisClients({provider,homeDatabase:'0',maxExtras:1})
  const rejected=assert.rejects(clients.acquire('1'),error=>error.cancelled)
  await tick()
  const shutdown=clients.close().then(()=>{settled=true})
  await tick();assert.equal(settled,false)
  login.resolve();await shutdown;await rejected
  assert.equal(closed,true)
})

test('a failed close does not release physical capacity for another extra login', async () => {
  let opens=0
  const provider={driver:{async open(){opens++;return {}},async close(){throw new Error('cleanup failed')}}}
  const clients=createRedisClients({provider,homeDatabase:'0',maxExtras:1})
  const lease=await clients.acquire('1');lease.release()
  await assert.rejects(clients.acquire('2'),/cleanup failed/)
  assert.equal(opens,1)
  await assert.rejects(clients.close(),/cleanup failed/)
})
