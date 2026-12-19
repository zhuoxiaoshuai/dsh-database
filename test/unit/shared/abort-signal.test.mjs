import test from 'node:test'
import assert from 'node:assert/strict'
import { abortable, anySignal } from '../../../src/shared/abort-signal.ts'

/** 模拟「浏览器没有 AbortSignal.any」的旧环境：只在这一小段同步代码里摘掉原生实现。 */
function withoutNativeAny(run) {
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, 'any')
  Object.defineProperty(AbortSignal, 'any', { value: undefined, configurable: true, writable: true })
  try { return run() } finally { if (descriptor) Object.defineProperty(AbortSignal, 'any', descriptor) }
}

test('anySignal never calls a missing AbortSignal.any', () => {
  const first = new AbortController(), second = new AbortController()
  withoutNativeAny(() => {
    assert.equal(typeof AbortSignal.any, 'undefined')
    const bound = anySignal([first.signal, second.signal])
    assert.equal(bound.aborted, false)
    first.abort(new Error('目录读取已取消'))
    assert.equal(bound.aborted, true)
    assert.equal(bound.reason?.message, '目录读取已取消')
  })
})

test('anySignal fallback forwards the first abort and ignores later ones', () => {
  const first = new AbortController(), second = new AbortController(), third = new AbortController()
  withoutNativeAny(() => {
    const bound = anySignal([first.signal, second.signal, undefined, third.signal])
    assert.equal(bound.aborted, false)
    second.abort('first')
    assert.equal(bound.reason, 'first')
    first.abort('ignored')
    third.abort('ignored')
    assert.equal(bound.reason, 'first')
  })
})

test('anySignal fallback aborts immediately for an already aborted input', () => {
  const live = new AbortController(), dead = new AbortController()
  dead.abort('gone')
  withoutNativeAny(() => {
    const bound = anySignal([live.signal, dead.signal])
    assert.equal(bound.aborted, true)
    assert.equal(bound.reason, 'gone')
  })
})

test('anySignal keeps single and empty inputs usable', () => {
  const only = new AbortController()
  assert.equal(anySignal([only.signal]), only.signal)
  assert.equal(anySignal([]).aborted, false)
  assert.equal(anySignal([undefined, null]).aborted, false)
})

test('anySignal still honors the native implementation when present', () => {
  const first = new AbortController(), second = new AbortController()
  const bound = anySignal([first.signal, second.signal])
  second.abort('native')
  assert.equal(bound.aborted, true)
  assert.equal(bound.reason, 'native')
})

test('abortable stops waiting without cancelling the underlying operation', async () => {
  let finish
  const operation = new Promise(resolve => { finish = resolve })
  const controller = new AbortController(), reason = new Error('caller left')
  const waiting = abortable(operation, controller.signal)
  controller.abort(reason)
  await assert.rejects(waiting, error => error === reason)
  finish('completed')
  assert.equal(await operation, 'completed')
})

test('abortable forwards settlement and removes its abort listener', async t => {
  const controller = new AbortController()
  const signal = controller.signal
  const remove = t.mock.method(signal, 'removeEventListener')
  assert.equal(await abortable(Promise.resolve('ok'), signal), 'ok')
  assert.equal(remove.mock.callCount(), 1)
  await assert.rejects(abortable(Promise.reject(new Error('failed')), signal), /failed/)
  assert.equal(remove.mock.callCount(), 2)
  const dead = new AbortController(); dead.abort('already gone')
  await assert.rejects(abortable(Promise.resolve('ignored'), dead.signal), error => error === 'already gone')
})
