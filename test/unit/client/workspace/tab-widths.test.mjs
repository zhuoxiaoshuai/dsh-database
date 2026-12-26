import test from 'node:test'
import assert from 'node:assert/strict'
import { allocateTabWidths } from '../../../../src/client/workspace/parts/layout/tab-widths.ts'

const near = (actual, expected, label = '') => {
  assert.ok(Math.abs(actual - expected) < 0.02, `${label} expected ${expected}, got ${actual}`)
}
const contentWidth = (widths, gap) => widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, widths.length - 1)
const plain = widths => widths.map(width => ({ width, textWidth: width }))

test('tab widths keep natural widths when every tab fits', () => {
  const widths = allocateTabWidths(plain([60, 120, 180, 260]), 650, 4, { grace: 12 })
  assert.deepEqual(widths, [60, 120, 180, 260])
})

test('overflow only shrinks the long tabs, short names stay untouched', () => {
  const widths = allocateTabWidths(plain([100, 120, 400]), 500, 4, { grace: 0 })
  near(widths[0], 100, 'short A')
  near(widths[1], 120, 'short B')
  near(widths[2], 272, 'long tab shares remaining budget')
  near(contentWidth(widths, 4), 500, 'fills but never exceeds available width')
})

test('a moderately long tab stays untouched while a longer tab absorbs the reduction', () => {
  const widths = allocateTabWidths(plain([100, 200, 400]), 600, 4, { grace: 0 })
  near(widths[0], 100)
  near(widths[1], 200)
  near(widths[2], 292)
  near(contentWidth(widths, 4), 600)
})

test('multiple long tabs converge to the same cap instead of shrinking short tabs first', () => {
  const widths = allocateTabWidths(plain([90, 300, 420, 420]), 800, 4, { grace: 0 })
  near(widths[0], 90, 'short tab untouched')
  const cap = widths[1]
  near(widths[2], cap)
  near(widths[3], cap)
  assert.ok(widths[1] < 300)
  near(contentWidth(widths, 4), 800)
})

test('cap applies to text area so different chrome widths keep the same text budget', () => {
  const metrics = [
    { width: 100, textWidth: 80 },
    { width: 250, textWidth: 200 },
    { width: 260, textWidth: 200 },
  ]
  const widths = allocateTabWidths(metrics, 460, 0, { grace: 0 })
  near(widths[0], 100, 'short tab unchanged')
  near(widths[1] - 50, 125, 'long tab B text cap')
  near(widths[2] - 60, 125, 'long tab C text cap')
  near(widths.reduce((sum, width) => sum + width, 0), 460)
})

test('a near-cap tab keeps its full width when a much longer tab can absorb the extra', () => {
  const widths = allocateTabWidths(plain([120, 132, 420]), 360, 0, { grace: 12 })
  near(widths[0], 120, 'short tab full')
  near(widths[1], 132, 'one-character overflow is protected')
  near(widths[2], 108, 'longest tab absorbs the protected width')
  near(contentWidth(widths, 0), 360)
})

test('protection still works when the available width is slightly larger', () => {
  const widths = allocateTabWidths(plain([120, 132, 420]), 371, 0, { grace: 12 })
  near(widths[0], 120)
  near(widths[1], 132)
  near(widths[2], 119)
  near(contentWidth(widths, 0), 371)
})

test('nearly equal long tabs are not arbitrarily protected against each other', () => {
  const widths = allocateTabWidths(plain([130, 130, 130]), 360, 0, { grace: 12 })
  for (const width of widths) near(width, 120)
})

test('one screen of ten long tabs fits exactly without horizontal scrolling', () => {
  const metrics = Array.from({ length: 10 }, () => ({ width: 400, textWidth: 340 }))
  const widths = allocateTabWidths(metrics, 741, 4, { grace: 12 })
  for (const width of widths) near(width, 70.5)
  near(contentWidth(widths, 4), 741)
})

test('ten short tabs fit naturally and do not get stretched to the one-screen floor', () => {
  const natural = Array(10).fill(60)
  const widths = allocateTabWidths(plain(natural), 741, 4, { grace: 12 })
  assert.deepEqual(widths, natural)
  assert.ok(contentWidth(widths, 4) <= 741)
})

test('more than ten tabs fall back to the floor width so the strip can scroll', () => {
  const metrics = Array.from({ length: 11 }, () => ({ width: 400, textWidth: 340 }))
  const widths = allocateTabWidths(metrics, 741, 4, { grace: 12 })
  for (const width of widths) near(width, 70.5)
  assert.ok(contentWidth(widths, 4) > 741)
})

test('a very narrow container still compresses tabs rather than overflowing when count is within ten', () => {
  const widths = allocateTabWidths(plain([100, 120, 400]), 200, 4, { grace: 12 })
  for (const width of widths) near(width, 64)
  near(contentWidth(widths, 4), 200)
})

test('empty and non-positive available widths are handled safely', () => {
  assert.deepEqual(allocateTabWidths([], 500, 4, { grace: 12 }), [])
  assert.deepEqual(allocateTabWidths(plain([100, 200]), 0, 4, { grace: 12 }), [100, 200])
})