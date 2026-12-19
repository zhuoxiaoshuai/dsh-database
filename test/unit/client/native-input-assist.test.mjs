import test from 'node:test'
import assert from 'node:assert/strict'
import { assistNativeInputKey } from '../../../src/client/workspace/parts/controls/native-input-assist.ts'

const key = (key, selectionStart, selectionEnd = selectionStart, extra = {}) => ({ key, selectionStart, selectionEnd, ...extra })

test('native assist auto-closes brackets and quotes when the cursor is at a valid insertion point', () => {
  assert.deepEqual(assistNativeInputKey('', key('(', 0)), { value: '()', selectionStart: 1, selectionEnd: 1 })
  assert.deepEqual(assistNativeInputKey('SELECT ', key("'", 7)), { value: "SELECT ''", selectionStart: 8, selectionEnd: 8 })
  assert.deepEqual(assistNativeInputKey('a', key('(', 1)), { value: 'a()', selectionStart: 2, selectionEnd: 2 })
  assert.deepEqual(assistNativeInputKey('a ', key('(', 1)), { value: 'a() ', selectionStart: 2, selectionEnd: 2 })
})

test('native assist wraps a selection with matching open and close symbols', () => {
  assert.deepEqual(assistNativeInputKey('name', key("'", 0, 4)), { value: "'name'", selectionStart: 1, selectionEnd: 5 })
  assert.deepEqual(assistNativeInputKey('name', key('(', 0, 4)), { value: '(name)', selectionStart: 1, selectionEnd: 5 })
})

test('native assist skips an existing closing symbol and deletes an empty pair together', () => {
  assert.deepEqual(assistNativeInputKey('()', key(')', 1)), { value: '()', selectionStart: 2, selectionEnd: 2 })
  assert.deepEqual(assistNativeInputKey("''", key("'", 1)), { value: "''", selectionStart: 2, selectionEnd: 2 })
  assert.deepEqual(assistNativeInputKey('()', key('Backspace', 1)), { value: '', selectionStart: 0, selectionEnd: 0 })
  assert.deepEqual(assistNativeInputKey("''", key('Backspace', 1)), { value: '', selectionStart: 0, selectionEnd: 0 })
})

test('native assist leaves modified keys, IME composition and invalid contexts to the browser', () => {
  assert.equal(assistNativeInputKey('', key('(', 0, 0, { ctrlKey: true })), null)
  assert.equal(assistNativeInputKey('', key('(', 0, 0, { isComposing: true })), null)
  assert.equal(assistNativeInputKey('abc', key('(', 2)), null)
  assert.equal(assistNativeInputKey('a()', key('Backspace', 3)), null)
  assert.equal(assistNativeInputKey('abc', key('Enter', 3)), null)
})