import test from 'node:test'
import assert from 'node:assert/strict'
import { createLatestSaveScheduler } from '../../../src/client/workspace/source/latest-save.ts'

function fixture() {
  let now = 0, sequence = 0
  const timers = new Map()
  const scheduler = createLatestSaveScheduler({ now: () => now, set: (fn, ms) => { const id = ++sequence; timers.set(id, { fn, at: now + ms }); return id }, clear: id => timers.delete(id) })
  const tick = async ms => { now += ms; for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.fn() }; await new Promise(setImmediate) }
  return { scheduler, tick }
}
test('idle debounce sends only the latest unsent snapshot', async () => {
  const { scheduler, tick } = fixture(), sent = []
  for (let i = 0; i < 5; i++) { scheduler.schedule(async () => { sent.push(i) }); await tick(30) }
  await tick(269); assert.deepEqual(sent, [])
  await tick(1); assert.deepEqual(sent, [4])
})
test('continuous input triggers the maximum wait', async () => {
  const { scheduler, tick } = fixture(), sent = []
  for (let i = 0; i < 20; i++) { scheduler.schedule(async () => { sent.push(i) }); await tick(100) }
  assert.deepEqual(sent, [19])
})
test('slow save keeps one latest successor and flush drains it', async () => {
  const { scheduler, tick } = fixture(), sent = []; let release
  scheduler.schedule(() => new Promise(resolve => { sent.push(0); release = resolve }), true)
  await tick(0)
  for (let i = 1; i < 30; i++) scheduler.schedule(async () => { sent.push(i) })
  await tick(300); assert.deepEqual(sent, [0])
  const flush = scheduler.flush(); release(); await flush
  assert.deepEqual(sent, [0, 29]); assert.equal(scheduler.phase, 'saved')
})
test('cancel invalidates timers and an old in-flight completion', async () => {
  const { scheduler, tick } = fixture(), sent = []; let release
  scheduler.schedule(() => new Promise(resolve => { release = resolve }), true); await tick(0)
  scheduler.schedule(async () => { sent.push('old') }); scheduler.cancel()
  scheduler.schedule(async () => { sent.push('new') }); release(); await tick(300)
  assert.deepEqual(sent, ['new'])
})

test('an old flush cannot force or clear the new owner debounce', async () => {
  const { scheduler, tick } = fixture(), sent = []; let release
  scheduler.schedule(() => new Promise(resolve => { release = resolve }), true)
  await tick(0)
  const oldFlush = scheduler.flush()
  scheduler.cancel()
  scheduler.schedule(async () => { sent.push('new owner') })
  release(); await oldFlush
  assert.deepEqual(sent, [])
  assert.equal(scheduler.phase, 'scheduled')
  await tick(299); assert.deepEqual(sent, [])
  await tick(1); assert.deepEqual(sent, ['new owner'])
})

test('cancel before the send microtask prevents an unsent immediate save', async () => {
  const { scheduler, tick } = fixture(), sent = []
  scheduler.schedule(async () => { sent.push('cancelled') }, true)
  scheduler.cancel()
  await tick(0)
  assert.deepEqual(sent, [])
  scheduler.schedule(async () => { sent.push('current') }, true)
  await scheduler.flush()
  assert.deepEqual(sent, ['current'])
})
