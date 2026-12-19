import test from 'node:test'
import assert from 'node:assert/strict'
import { installRuntimeCompat } from '../../../src/client/runtime-compat.ts'

const PATCHED = [
  [Array.prototype, 'at'],
  [Array.prototype, 'findLast'],
  [Array.prototype, 'findLastIndex'],
  [String.prototype, 'at'],
  [String.prototype, 'replaceAll'],
  [Object, 'hasOwn'],
  [Promise, 'withResolvers'],
  [AbortSignal, 'any'],
  [AbortSignal, 'timeout'],
]

/** 摘掉所有原生实现，模拟旧版 Chromium；同步块结束后立即恢复，避免影响测试进程。 */
function onLegacyBrowser(run) {
  const saved = PATCHED.map(([target, name]) => [target, name, Object.getOwnPropertyDescriptor(target, name)])
  for (const [target, name] of PATCHED) delete target[name]
  const cryptoApi = globalThis.crypto
  const uuidDescriptor = Object.getOwnPropertyDescriptor(cryptoApi, 'randomUUID')
  Object.defineProperty(cryptoApi, 'randomUUID', { value: undefined, configurable: true })
  try { return run() } finally {
    for (const [target, name, descriptor] of saved) if (descriptor) Object.defineProperty(target, name, descriptor)
    if (uuidDescriptor) Object.defineProperty(cryptoApi, 'randomUUID', uuidDescriptor)
    else delete cryptoApi.randomUUID
  }
}

test('compat layer never overrides implementations the browser already has', () => {
  const at = Array.prototype.at
  installRuntimeCompat()
  assert.equal(Array.prototype.at, at)
})

test('compat layer restores the APIs the workbench calls on old Chromium', () => {
  const captured = onLegacyBrowser(() => {
    installRuntimeCompat()
    return {
      last: [1, 2, 3].at(-1),
      first: [1, 2, 3].at(0),
      truncated: [1, 2, 3].at(1.9),
      outOfRange: [1, 2, 3].at(-9),
      lastString: 'abc'.at(-1),
      replaced: 'a-b-c'.replaceAll('-', '_'),
      hasOwn: Object.hasOwn({ a: 1 }, 'a'),
      inherited: Object.hasOwn(Object.create({ a: 1 }), 'a'),
      uuid: globalThis.crypto.randomUUID(),
      combined: (() => {
        const first = new AbortController(), second = new AbortController()
        const bound = AbortSignal.any([first.signal, second.signal])
        first.abort('目录读取已取消')
        return { aborted: bound.aborted, reason: bound.reason }
      })(),
      timeout: AbortSignal.timeout(5),
      resolvers: Promise.withResolvers(),
    }
  })
  assert.equal(captured.last, 3)
  assert.equal(captured.first, 1)
  assert.equal(captured.truncated, 2)
  assert.equal(captured.outOfRange, undefined)
  assert.equal(captured.lastString, 'c')
  assert.equal(captured.replaced, 'a_b_c')
  assert.equal(captured.hasOwn, true)
  assert.equal(captured.inherited, false)
  assert.match(captured.uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(captured.combined.aborted, true)
  assert.equal(captured.combined.reason, '目录读取已取消')
  assert.equal(typeof captured.resolvers.resolve, 'function')
  return new Promise(resolve => setTimeout(() => {
    assert.equal(captured.timeout.aborted, true)
    assert.equal(captured.timeout.reason?.name, 'TimeoutError')
    resolve()
  }, 30))
})

test('compat layer finds by predicate from the end', () => {
  const captured = onLegacyBrowser(() => {
    installRuntimeCompat()
    const rows = [{ status: 'ok' }, { status: 'failed' }, { status: 'ok' }]
    return {
      last: rows.findLast(row => row.status === 'ok'),
      index: rows.findLastIndex(row => row.status !== 'ok'),
      missing: rows.findLastIndex(row => row.status === 'unknown'),
    }
  })
  assert.deepEqual(captured.last, { status: 'ok' })
  assert.equal(captured.index, 1)
  assert.equal(captured.missing, -1)
})
