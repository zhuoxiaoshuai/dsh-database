import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule } from '../../../../test/support/tsx-harness.mjs'

const identity = JSON.stringify(['a', 'g1', 'app', 'tab-1'])
const snapshot = { identity, schema: 'app', seq: 1, connectionId: 'a', generation: 'g1', statements: ['SELECT 1'] }

async function loadHook() {
  const runtime = createHookRuntime()
  const mod = await loadTsxModule(new URL('../../../../src/client/sql/use-query-maintenance.ts', import.meta.url), runtime, {
    overrides: {
      '../../shared/maintenance-capability.ts': await import('../../../../src/shared/maintenance-capability.ts'),
    },
  })
  const connection = { id: 'a', generation: 'g1', live: true, dialect: 'mysql', environment: 'sit' }
  const owns = candidate => candidate?.identity === identity && candidate.seq === 1
  const calls = []
  const bridge = {
    maintenance: async (_connection, input) => {
      calls.push(input)
      if (input.kind === 'capability') return { canEnable: true, id: 'cap-1', reason: '' }
      return { enabled: true }
    },
  }
  const hook = runtime.render(mod.useQueryMaintenance, bridge, connection, identity, owns)
  return { runtime, hook, calls }
}

test('ensureMaintenance rejects missing or foreign snapshots before rebinding', async () => {
  const { hook } = await loadHook()

  const missing = await hook.ensureMaintenance(undefined)
  assert.equal(missing.ok, false, 'a missing snapshot cannot open maintenance')
  assert.match(missing.reason, /原结果已失效/)

  const foreign = { ...snapshot, identity: 'other', seq: 2 }
  const blocked = await hook.ensureMaintenance(foreign)
  assert.equal(blocked.ok, false, 'a snapshot owned by another target cannot open maintenance')
  assert.match(blocked.reason, /原结果已失效/)
})

test('detectEditable binds the owner snapshot and ensureMaintenance rebinds through it', async () => {
  const { hook, calls } = await loadHook()

  const capability = await hook.detectEditable('SELECT 1', { columns: ['v'] }, 'app', snapshot)
  assert.ok(capability, 'an owned editable result reports its maintenance capability')

  const gate = await hook.ensureMaintenance(snapshot)
  assert.equal(gate.ok, true, 'the owned snapshot passes the rebind gate')
  assert.equal(gate.reason, '')
  assert.equal(calls.at(-1).kind, 'enable', 'rebind goes through the host maintenance slot')

  const foreign = { ...snapshot, identity: 'other', seq: 2 }
  const blocked = await hook.ensureMaintenance(foreign)
  assert.equal(blocked.ok, false, 'a later foreign snapshot cannot revive the earlier capability owner')
})
