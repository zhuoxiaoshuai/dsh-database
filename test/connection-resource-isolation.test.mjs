import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionManager } from '../src/host/session-manager.mjs'
import { connectionFailure } from '../src/host/connection-failure.mjs'
import { runDdlSteps } from '../src/host/maintenance.mjs'

test('catalog transport failure ends the request once; recovery never replays business work', async () => {
  let created = 0, runs = 0, probes = 0
  const sessions = createSessionManager({ dialect: 'mysql',
    createCatalog: async () => ({ id: ++created }), destroy: async () => {},
    probe: async () => { probes++; return { identity: 'reader' } },
  })
  await sessions.ensureCatalog()
  await assert.rejects(sessions.withCatalog(async () => {
    runs++; throw Object.assign(new Error('lost'), { code: 'ECONNRESET' })
  }), /lost/)
  assert.equal(runs, 1)
  assert.equal(created, 1)
  await sessions.recoverCatalog()
  assert.equal(created, 2)
  await sessions.recoverCatalog()
  assert.equal(probes, 2, 'a healthy physical session must not be initialized again')
  await sessions.close()
})

test('OceanBase permission failures preserve the usable catalog session', async () => {
  let destroyed = 0
  const sessions = createSessionManager({ dialect: 'oceanbase-oracle',
    createCatalog: async () => ({}), probe: async () => ({ identity: 'reader' }),
    destroy: async () => { destroyed++ },
  })
  await sessions.ensureCatalog()
  await assert.rejects(sessions.withCatalog(async () => {
    throw Object.assign(new Error('ORA-01031: insufficient privileges'), { vendorCode: 1031, category: 'permission' })
  }))
  assert.equal(sessions.health, 'ready')
  assert.equal(destroyed, 0)
  await sessions.close()
})

test('ordinary errors mentioning connection are not evidence of network failure', () => {
  assert.equal(connectionFailure(new Error('Connection metadata object not found')), 'operation')
  assert.equal(connectionFailure(Object.assign(new Error('lost'), { code: 'ECONNRESET' })), 'network')
  assert.equal(connectionFailure({ sqlState: '08006' }), 'network')
})

test('DDL cancellation preserves an acknowledged step and never dispatches the next statement', async () => {
  const controller=new AbortController(),sent=[]
  const result=await runDdlSteps({signal:controller.signal,steps:[{sql:'DDL A',state:'pending'},{sql:'DDL B',state:'pending'}],
    execute:async sql=>{sent.push(sql);controller.abort()},read:async()=>{throw new Error('cancelled read must not start')},dependencies:async()=>{}})
  assert.deepEqual(sent,['DDL A'])
  assert.equal(result.status,'partial')
  assert.equal(result.steps[0].state,'success')
  assert.equal(result.steps[1].state,'pending')
})
