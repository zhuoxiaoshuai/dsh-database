import test from 'node:test'
import assert from 'node:assert/strict'
import { estimatedRowsTitle, formatEstimatedRows } from '../../../src/client/workspace/tree/estimated-rows.ts'

test('表估算行数按 k/m 紧凑展示并去掉多余小数', () => {
  const cases = [
    [0, '0'], [820, '820'], [999, '999'], [999.4, '999'], [1000, '1k'], [1200, '1.2k'],
    [1234, '1.2k'], [3400, '3.4k'], [12345, '12.3k'], [999_499, '999.5k'],
    [1_000_000, '1m'], [1_200_000, '1.2m'],
  ]
  for (const [input, expected] of cases) assert.equal(formatEstimatedRows(input), expected, `输入 ${input}`)
})

test('表估算行数对未知与非法输入返回空，不冒充 0', () => {
  for (const input of [null, undefined, '', NaN, Infinity, -1, 'abc']) {
    assert.equal(formatEstimatedRows(input), null, `输入 ${String(input)}`)
  }
})

test('表估算行数标题保留完整数值与估算声明', () => {
  const title = estimatedRowsTitle(1234)
  assert.match(title, /1,234/)
  assert.match(title, /非精确/)
  assert.match(title, /COUNT\(\*\)/)
  assert.doesNotMatch(estimatedRowsTitle(undefined), /NaN|undefined/)
})