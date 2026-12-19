import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule } from '../../../../test/support/tsx-harness.mjs'

const connection = (generation = 'g1') => ({ id: 'k1', generation, dialect: 'kafka', environment: 'sit', live: true })

async function loadSaveHook() {
  const runtime = createHookRuntime()
  const mod = await loadTsxModule(new URL('../../../../src/client/workspace/knowledge/command-query-save.tsx', import.meta.url), runtime, {
    overrides: {
      '../parts/overlay/dialog-frame.tsx': { DialogFrame: () => null },
      '../parts/controls/button.tsx': { Button: () => null },
      '../parts/feedback/resource-error.tsx': { ResourceError: () => null },
    },
  })
  return { runtime, mod }
}

test('bound query save publishes in place with the previous version', async () => {
  const { runtime, mod } = await loadSaveHook()
  const calls = []
  const bridge = {
    templates: async (action, input) => {
      calls.push({ action, input })
      return { id: input.id, text: input.text, title: input.title || '订单查询', version: 2, updatedAt: '2026-12-18T00:00:00.000Z' }
    },
  }
  const saved = []
  let state = runtime.render(mod.useCommandQuerySave, bridge, connection(), item => saved.push(item))

  const result = await state.updateBound({ text: '  TOPICS\nGROUPS  ', entryId: 'q1', version: 1 })
  assert.deepEqual(calls, [{ action: 'knowledge-publish', input: { connectionId: 'k1', generation: 'g1', text: 'TOPICS\nGROUPS', id: 'q1', expectedVersion: 1 } }])
  assert.equal(result.version, 2)

  state = runtime.render(mod.useCommandQuerySave, bridge, connection(), item => saved.push(item))
  assert.equal(state.boundBusy, false)
  assert.equal(state.boundError, '')
  assert.equal(saved.length, 0)
})

test('bound query save surfaces version conflicts and clears them on request or connection switch', async () => {
  const { runtime, mod } = await loadSaveHook()
  let fail = true
  const bridge = {
    templates: async () => {
      if (fail) throw new Error('查询已在别处更新，请先刷新。')
      return { id: 'q1', text: 'TOPICS', title: '订单查询', version: 2 }
    },
  }
  let state = runtime.render(mod.useCommandQuerySave, bridge, connection())

  await assert.rejects(() => state.updateBound({ text: 'TOPICS', entryId: 'q1', version: 1 }), /已在别处更新/)
  state = runtime.render(mod.useCommandQuerySave, bridge, connection())
  assert.equal(state.boundError, '查询已在别处更新，请先刷新。')

  state.clearBoundError()
  state = runtime.render(mod.useCommandQuerySave, bridge, connection())
  assert.equal(state.boundError, '')

  fail = true
  await assert.rejects(() => state.updateBound({ text: 'TOPICS', entryId: 'q1', version: 1 }), /已在别处更新/)
  state = runtime.render(mod.useCommandQuerySave, bridge, connection())
  assert.notEqual(state.boundError, '')
  runtime.render(mod.useCommandQuerySave, bridge, connection('g2'))
  await new Promise(resolve => setImmediate(resolve))
  state = runtime.render(mod.useCommandQuerySave, bridge, connection('g2'))
  assert.equal(state.boundError, '', 'switching connection drops the previous binding error')
  assert.equal(state.boundBusy, false)
})