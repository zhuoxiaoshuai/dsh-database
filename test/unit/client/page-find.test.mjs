import test from 'node:test'
import assert from 'node:assert/strict'
import { findMatchPositions, isPageFindShortcut, matchCountLabel, scrollDelta, stepMatchIndex } from '../../../src/client/workspace/page-find/model.ts'

function keyEvent(overrides = {}) {
  return { key: 'f', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, defaultPrevented: false, ...overrides }
}

test('isPageFindShortcut: only plain Ctrl/Cmd+F triggers fallback', () => {
  assert.equal(isPageFindShortcut(keyEvent({ ctrlKey: true })), true)
  assert.equal(isPageFindShortcut(keyEvent({ metaKey: true })), true)
  assert.equal(isPageFindShortcut(keyEvent({ ctrlKey: true, shiftKey: true })), false)
  assert.equal(isPageFindShortcut(keyEvent({ ctrlKey: true, altKey: true })), false)
  assert.equal(isPageFindShortcut(keyEvent({ ctrlKey: true, defaultPrevented: true })), false)
  assert.equal(isPageFindShortcut(keyEvent({ ctrlKey: true, isComposing: true })), false)
  assert.equal(isPageFindShortcut(keyEvent({ key: 'g', ctrlKey: true })), false)
  assert.equal(isPageFindShortcut(keyEvent()), false)
})

test('findMatchPositions: matches case-insensitively without overlaps and honors limit', () => {
  assert.deepEqual(findMatchPositions('Order order ORDER', 'order'), [0, 6, 12])
  assert.deepEqual(findMatchPositions('aaaa', 'aa'), [0, 2])
  assert.deepEqual(findMatchPositions('aaaa', 'aa', 1), [0])
  assert.deepEqual(findMatchPositions('abc', ''), [])
  assert.deepEqual(findMatchPositions('abc', 'zzz'), [])
})

test('stepMatchIndex: cycles in both directions and handles empty result sets', () => {
  assert.equal(stepMatchIndex(-1, 3, 1), 0)
  assert.equal(stepMatchIndex(-1, 3, -1), 2)
  assert.equal(stepMatchIndex(2, 3, 1), 0)
  assert.equal(stepMatchIndex(0, 3, -1), 2)
  assert.equal(stepMatchIndex(5, 3, 1), 0)
  assert.equal(stepMatchIndex(0, 0, 1), -1)
})

test('matchCountLabel: distinguishes empty query, no result, position and truncation', () => {
  assert.equal(matchCountLabel(0, 6, ''), '')
  assert.equal(matchCountLabel(0, 0, '订单'), '无结果')
  assert.equal(matchCountLabel(1, 6, '订单'), '2 / 6')
  assert.equal(matchCountLabel(99, 6, '订单'), '6 / 6')
  assert.equal(matchCountLabel(0, 1000, '订单', true), '1 / 1000+')
})

test('scrollDelta: returns zero for visible hit and adjusts in four directions', () => {
  const container = { top: 100, bottom: 300, left: 50, right: 450 }
  assert.deepEqual(scrollDelta(container, { top: 140, bottom: 160, left: 100, right: 180 }, 16), { top: 0, left: 0 })
  assert.deepEqual(scrollDelta(container, { top: 102, bottom: 122, left: 100, right: 180 }, 16), { top: -14, left: 0 })
  assert.deepEqual(scrollDelta(container, { top: 288, bottom: 308, left: 100, right: 180 }, 16), { top: 24, left: 0 })
  assert.deepEqual(scrollDelta(container, { top: 140, bottom: 160, left: 40, right: 120 }, 16), { top: 0, left: -26 })
  assert.deepEqual(scrollDelta(container, { top: 140, bottom: 160, left: 420, right: 500 }, 16), { top: 0, left: 66 })
})

test('scrollDelta: respects asymmetric padding and oversized hits', () => {
  const container = { top: 100, bottom: 300, left: 50, right: 450 }
  assert.deepEqual(scrollDelta(container, { top: 120, bottom: 140, left: 100, right: 180 }, { top: 52, bottom: 16, left: 16, right: 16 }), { top: -32, left: 0 })
  assert.deepEqual(scrollDelta(container, { top: 110, bottom: 290, left: 100, right: 180 }, { top: 52, bottom: 16, left: 16, right: 16 }), { top: -42, left: 0 })
})