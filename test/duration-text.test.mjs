import test from 'node:test'
import assert from 'node:assert/strict'
import { durationText } from '../src/shared/duration-text.ts'

/**
 * 刻画用例：这里钉的是 Host 卡片与客户端卡片共用的现状文案，
 * 不是「更合理」的格式。改格式必须先确认两侧同时变，否则会出现
 * 同一次执行在两边显示不同耗时。
 */
test('durationText keeps the shared rounding rules', () => {
  assert.equal(durationText(0), '0ms')
  assert.equal(durationText(1), '1ms')
  assert.equal(durationText(999.4), '999ms')
  assert.equal(durationText(999.6), '1000ms')
  assert.equal(durationText(1_000), '1.0s')
  assert.equal(durationText(1_500), '1.5s')
  assert.equal(durationText(59_949), '59.9s')
  // 60000 以下仍走秒：59999 会显示 60.0s，这是现状，不是四舍五入错误。
  assert.equal(durationText(59_999), '60.0s')
  assert.equal(durationText(60_000), '1m0s')
  assert.equal(durationText(366_1000), '61m1s')
})

test('durationText stays total for extreme inputs', () => {
  assert.equal(durationText(0.4), '0ms')
  assert.equal(durationText(24 * 60 * 60 * 1000), '1440m0s')
  assert.equal(durationText(Number.MAX_SAFE_INTEGER), `${Math.floor(Number.MAX_SAFE_INTEGER / 60_000)}m${Math.round((Number.MAX_SAFE_INTEGER % 60_000) / 1_000)}s`)
})
