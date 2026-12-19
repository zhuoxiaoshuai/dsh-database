import test from 'node:test'
import assert from 'node:assert/strict'
import { trapDialogTabKey } from '../../../src/client/kafka/dialog-focus.ts'

function withDocument(activeElement, run) {
  const previous = globalThis.document
  globalThis.document = { activeElement }
  try {
    return run()
  } finally {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  }
}

function fakeContainer(nodes) {
  return { querySelectorAll: () => nodes }
}

function fakeEvent(key, shiftKey) {
  const event = { key, shiftKey, prevented: 0, preventDefault() { event.prevented += 1 } }
  return event
}

test('Tab on the last focusable wraps to the first', () => {
  const first = { focused: 0, focus() { this.focused += 1 } }
  const last = { focused: 0, focus() { this.focused += 1 } }
  const event = fakeEvent('Tab', false)
  withDocument(last, () => trapDialogTabKey(event, fakeContainer([first, last])))
  assert.equal(event.prevented, 1)
  assert.equal(first.focused, 1)
  assert.equal(last.focused, 0)
})

test('Shift+Tab on the first focusable wraps to the last', () => {
  const first = { focused: 0, focus() { this.focused += 1 } }
  const last = { focused: 0, focus() { this.focused += 1 } }
  const event = fakeEvent('Tab', true)
  withDocument(first, () => trapDialogTabKey(event, fakeContainer([first, last])))
  assert.equal(event.prevented, 1)
  assert.equal(last.focused, 1)
  assert.equal(first.focused, 0)
})

test('Tab in the middle, non-Tab keys and empty containers are ignored', () => {
  const first = { focused: 0, focus() { this.focused += 1 } }
  const middle = { focused: 0, focus() { this.focused += 1 } }
  const last = { focused: 0, focus() { this.focused += 1 } }
  const nodes = [first, middle, last]
  for (const [event, container] of [[fakeEvent('Tab', false), fakeContainer(nodes)], [fakeEvent('Escape', false), fakeContainer(nodes)], [fakeEvent('Tab', false), fakeContainer([])]]) {
    withDocument(middle, () => trapDialogTabKey(event, container))
    assert.equal(event.prevented, 0)
  }
  assert.deepEqual([first.focused, middle.focused, last.focused], [0, 0, 0])
})
