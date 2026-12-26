import test from 'node:test'
import assert from 'node:assert/strict'
import { clamp, lineStartAt } from '../../../src/client/workspace/parts/controls/textarea-edit-utils.ts'

for (const [value, length, expected] of [
  [-3, 10, 0],
  [12, 10, 10],
  [4, 10, 4],
  [Number.NaN, 10, 10],
]) test(`clamp(${value}, ${length}) → ${expected}`, () => {
  assert.equal(clamp(value, length), expected)
})

for (const [value, index, expected] of [
  ['one\ntwo\nthree', 0, 0],
  ['one\ntwo\nthree', 2, 0],
  ['one\ntwo\nthree', 4, 4],
  ['one\ntwo\nthree', 8, 8],
  ['one\ntwo\nthree', -1, 0],
  ['', 0, 0],
]) test(`lineStartAt at index ${index} in ${JSON.stringify(value)} → ${expected}`, () => {
  assert.equal(lineStartAt(value, index), expected)
})
