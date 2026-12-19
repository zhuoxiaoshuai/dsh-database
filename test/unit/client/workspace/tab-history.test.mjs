import test from 'node:test'
import assert from 'node:assert/strict'
import {
  backSnapshot,
  backTitle,
  beginBackTransition,
  canGoBack,
  clearOriginsFor,
  clearPendingBack,
  endBackTransition,
  finalizeBackTransition,
  newTabBackRuntime,
  popBackEntry,
  pushBackEntry,
  registerBackProvider,
  setPendingBack,
  setTabOrigin,
  stableLocationKey,
  syncBackSnapshot,
  unregisterBackProvider,
} from '../../../../src/client/workspace/source/tab-history.ts'

function snapshot(key, data = key, label) {
  return { key, data, label }
}

test('tab history keeps adjacent dedupe and does not cap length', () => {
  const runtime = newTabBackRuntime()
  const provider = 'page'
  registerBackProvider(runtime, provider, () => true)
  for (let index = 0; index <= 120; index += 1) {
    syncBackSnapshot(runtime, provider, snapshot(`k${index}`))
  }
  assert.equal(runtime.history.length, 120)
  assert.equal(runtime.history[0].key, 'k0')
  assert.equal(runtime.history.at(-1).key, 'k119')
  assert.equal(runtime.providers.get(provider).last.key, 'k120')
  const repeated = syncBackSnapshot(runtime, provider, snapshot('k120', { detail: 1 }))
  assert.equal(repeated.changed, false)
  assert.equal(runtime.history.length, 120)
  const pushed = pushBackEntry(runtime, { provider, key: 'k119', data: 'dup' })
  assert.equal(pushed, false)
})

test('tab history collapses multi-frame transitions into one prior snapshot', () => {
  const runtime = newTabBackRuntime()
  registerBackProvider(runtime, 'page', () => true)
  syncBackSnapshot(runtime, 'page', snapshot('a'))
  beginBackTransition(runtime)
  syncBackSnapshot(runtime, 'page', snapshot('b'))
  syncBackSnapshot(runtime, 'page', snapshot('c'))
  assert.equal(runtime.history.length, 0)
  assert.equal(endBackTransition(runtime), true)
  const closing = syncBackSnapshot(runtime, 'page', snapshot('d'))
  assert.equal(closing.scheduledFinalize, true)
  assert.equal(finalizeBackTransition(runtime), true)
  assert.equal(runtime.history.length, 1)
  assert.equal(runtime.history[0].key, 'a')
  assert.equal(runtime.providers.get('page').last.key, 'd')
})

test('tab history pending restore consumes target snapshot without pushing history', () => {
  const runtime = newTabBackRuntime()
  registerBackProvider(runtime, 'page', () => true)
  syncBackSnapshot(runtime, 'page', snapshot('a'))
  syncBackSnapshot(runtime, 'page', snapshot('b'))
  const popped = popBackEntry(runtime)
  assert.equal(popped.key, 'a')
  const { token } = setPendingBack(runtime, 'page', 'a')
  assert.equal(runtime.applying, true)
  const intermediate = syncBackSnapshot(runtime, 'page', snapshot('middle'))
  assert.equal(intermediate.changed, false)
  assert.equal(runtime.applying, true)
  const consumed = syncBackSnapshot(runtime, 'page', snapshot('a'))
  assert.equal(consumed.consumed, token)
  assert.equal(runtime.applying, false)
  assert.equal(runtime.pending, undefined)
  assert.equal(runtime.history.length, 0)
  assert.equal(clearPendingBack(runtime, token), false)
})

test('tab history keeps history across provider unregister and remount baseline', () => {
  const runtime = newTabBackRuntime()
  const handler = () => true
  registerBackProvider(runtime, 'page', handler)
  syncBackSnapshot(runtime, 'page', snapshot('a'))
  syncBackSnapshot(runtime, 'page', snapshot('b'))
  unregisterBackProvider(runtime, 'page', handler)
  assert.equal(runtime.history.length, 1)
  assert.equal(canGoBack(runtime), false)
  registerBackProvider(runtime, 'page', handler)
  assert.equal(canGoBack(runtime), true)
  syncBackSnapshot(runtime, 'page', snapshot('b'))
  assert.equal(runtime.history.length, 1)
})

test('tab history origin drives availability and is cleared with removed tabs', () => {
  const runtime = newTabBackRuntime()
  registerBackProvider(runtime, 'page', () => true)
  syncBackSnapshot(runtime, 'page', snapshot('a'))
  setTabOrigin(runtime, { tabId: 'source', label: '来源页' })
  assert.equal(canGoBack(runtime), true)
  assert.equal(backTitle(runtime), '返回：来源页')
  assert.match(backSnapshot(runtime), /^[0-9]+:1:0$/)
  const other = newTabBackRuntime()
  setTabOrigin(other, { tabId: 'gone' })
  const affected = clearOriginsFor(new Map([['a', { back: runtime }], ['b', { back: other }]]), new Set(['gone']))
  assert.deepEqual(affected, ['b'])
  assert.equal(other.origin, undefined)
  assert.equal(runtime.origin?.tabId, 'source')
})

test('stable location key ignores object key order', () => {
  const left = stableLocationKey({ schema: 'app', category: 'tables', connectionId: 'c1' })
  const right = stableLocationKey({ connectionId: 'c1', category: 'tables', schema: 'app' })
  assert.equal(left, right)
  assert.notEqual(left, stableLocationKey({ connectionId: 'c2', category: 'tables', schema: 'app' }))
})