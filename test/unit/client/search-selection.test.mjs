import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeSearchSelection, searchShortcutCommand, selectedTextFromInput, selectedTextForSearch } from '../../../src/client/workspace/parts/controls/search-selection.ts'

function keyEvent(overrides = {}) {
  return { key: 'f', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, defaultPrevented: false, ...overrides }
}

test('searchShortcutCommand: recognizes plain Ctrl/Cmd+F and Ctrl/Cmd+R only', () => {
  assert.equal(searchShortcutCommand(keyEvent({ ctrlKey: true })), 'find')
  assert.equal(searchShortcutCommand(keyEvent({ metaKey: true })), 'find')
  assert.equal(searchShortcutCommand(keyEvent({ ctrlKey: true, key: 'R' })), 'replace')
  assert.equal(searchShortcutCommand(keyEvent({ metaKey: true, key: 'r' })), 'replace')
  assert.equal(searchShortcutCommand(keyEvent({ ctrlKey: true, shiftKey: true })), null)
  assert.equal(searchShortcutCommand(keyEvent({ ctrlKey: true, altKey: true })), null)
  assert.equal(searchShortcutCommand(keyEvent({ ctrlKey: true, defaultPrevented: true })), null)
  assert.equal(searchShortcutCommand(keyEvent({ ctrlKey: true, isComposing: true })), null)
  assert.equal(searchShortcutCommand(keyEvent({ ctrlKey: true, key: 'g' })), null)
  assert.equal(searchShortcutCommand(keyEvent()), null)
})

test('normalizeSearchSelection: trims outer whitespace and treats whitespace-only as empty', () => {
  assert.equal(normalizeSearchSelection('  customer_name  '), 'customer_name')
  assert.equal(normalizeSearchSelection('\n\t 订单 \n'), '订单')
  assert.equal(normalizeSearchSelection('   \n '), '')
  assert.equal(normalizeSearchSelection('one two'), 'one two')
})

test('selectedTextFromInput: returns the selected substring and ignores collapsed selections', () => {
  const input = { value: 'alpha beta gamma', selectionStart: 6, selectionEnd: 10 }
  assert.equal(selectedTextFromInput(input), 'beta')
  assert.equal(selectedTextFromInput({ ...input, selectionStart: 4, selectionEnd: 4 }), '')
  assert.equal(selectedTextFromInput({ ...input, selectionStart: 0, selectionEnd: 5 }), 'alpha')
  assert.equal(selectedTextFromInput(null), '')
})

test('selectedTextForSearch: returns empty without a browser document', () => {
  assert.equal(selectedTextForSearch(null), '')
})