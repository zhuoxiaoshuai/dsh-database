import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule } from '../../../../test/support/tsx-harness.mjs'

test('workspace usage counts current and archived results exactly once', async () => {
  const runtime = createHookRuntime()
  const policy = await import('../../../../src/client/workspace/source/navigation-policy.ts')
  const tabHost = await loadTsxModule(new URL('../../../../src/client/workspace/tab-host.tsx', import.meta.url), runtime, {
    overrides: { './source/navigation-policy.ts': policy },
  })
  const runtimeScope = { memory: new Map(), usage: new Map(), touched: 0 }
  runtime.react.useContext = () => ({ runtime: runtimeScope, visible: true, notifyBudget() {}, tabId: 'tab' })
  const steps = [{ result: { rows: [['x'.repeat(1024)]] } }]
  const archived = [{ steps: [{ result: { rows: [['y'.repeat(2048)]] } }] }]
  runtime.render(tabHost.useTabUsage, [steps, archived], true, true)
  assert.equal(runtimeScope.usage.size, 1, 'current and archived results share one usage record')
  const usage = [...runtimeScope.usage.values()][0]
  assert.equal(usage.pending, true)
  assert.equal(usage.dirty, true)
  assert.ok(usage.bytes > 2048, `archived payload must contribute to the reported byte budget: ${JSON.stringify(usage)}`)
})

test('execution hook does not register its own usage record', async () => {
  const runtime = createHookRuntime()
  const usageCalls = []
  const execMod = await loadTsxModule(new URL('../../../../src/client/sql/use-tab-execution.ts', import.meta.url), runtime, {
    overrides: {
      '../workspace/tab-host.tsx': {
        useTabMemory: () => ({ value: undefined, save: () => {} }),
        useTabUsage: (...args) => { usageCalls.push(args) },
      },
      '../../shared/sql-batch.ts': await import('../../../../src/shared/sql-batch.ts'),
      './run-snapshot.ts': await import('../../../../src/client/sql/run-snapshot.ts'),
    },
  })
  const identity = JSON.stringify(['a', 'g1', 'app', 'tab-1'])
  runtime.render(execMod.useTabExecution, identity, () => {})
  assert.equal(usageCalls.length, 0, 'execution hook must not double-count current steps')
})
