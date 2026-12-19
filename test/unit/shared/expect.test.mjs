import test from 'node:test'
import assert from 'node:assert/strict'
import { assertDataExpectShape, evaluateDataExpect, evaluateExecutionExpect } from '../../../src/shared/expect.ts'

test('no criteria is unknown instead of a fake pass', () => {
  const result = evaluateDataExpect(undefined, { columns: ['id'], rows: [['1']], rowCount: 1 })
  assert.equal(result.verdict, 'unknown')
  assert.deepEqual(result.checks, [])
})

test('rowCount and firstRow decide pass or fail', () => {
  const passed = evaluateDataExpect(
    { rowCount: 1, firstRow: { id: 1, note: 'ok' } },
    { columns: ['id', 'note'], rows: [['1', 'ok']], rowCount: 1 },
  )
  assert.equal(passed.verdict, 'pass')
  assert.equal(passed.checks.length, 3)

  const failed = evaluateDataExpect(
    { rowCount: 2, firstRow: { id: 2 } },
    { columns: ['id'], rows: [['1']], rowCount: 1 },
  )
  assert.equal(failed.verdict, 'fail')
})

test('numeric text must be decimal, not hex or exponent', () => {
  const hex = evaluateDataExpect({ firstRow: { id: 16 } }, { columns: ['id'], rows: [['0x10']] })
  assert.equal(hex.verdict, 'fail')
  const exponent = evaluateDataExpect({ firstRow: { id: 1000 } }, { columns: ['id'], rows: [['1e3']] })
  assert.equal(exponent.verdict, 'fail')
  const decimal = evaluateDataExpect({ firstRow: { id: 16 } }, { columns: ['id'], rows: [['16']] })
  assert.equal(decimal.verdict, 'pass')
  const padded = evaluateDataExpect({ firstRow: { id: 1 } }, { columns: ['id'], rows: [['1.00']] })
  assert.equal(padded.verdict, 'pass')
  const fraction = evaluateDataExpect({ firstRow: { id: 1 } }, { columns: ['id'], rows: [['1.5']] })
  assert.equal(fraction.verdict, 'fail')
})

test('invalid criteria shapes stay unknown instead of throwing during evaluation', () => {
  const badCount = evaluateDataExpect({ rowCount: -1 }, { columns: ['id'], rows: [['1']] })
  assert.equal(badCount.verdict, 'unknown')
  assert.match(badCount.checks[0].reason, /非负整数/)
  const badCountType = evaluateDataExpect({ rowCount: 1.5 }, { columns: ['id'], rows: [['1']] })
  assert.equal(badCountType.verdict, 'unknown')
  const badFirstRow = evaluateDataExpect({ firstRow: 'id=1' }, { columns: ['id'], rows: [['1']] })
  assert.equal(badFirstRow.verdict, 'unknown')
  assert.match(badFirstRow.checks[0].reason, /firstRow/)
  const noRows = evaluateDataExpect({ firstRow: { id: 1 } }, { columns: ['id'], rows: 'nope' })
  assert.equal(noRows.verdict, 'unknown')
  const badRow = evaluateDataExpect({ firstRow: { id: 1 } }, { columns: ['id'], rows: ['not-an-array'] })
  assert.equal(badRow.verdict, 'unknown')
  assert.match(badRow.checks[0].reason, /首行不是单元格数组/)
})

test('empty rows and missing columns are decided, masked cells stay unknown', () => {
  const empty = evaluateDataExpect({ firstRow: { id: 1 } }, { columns: ['id'], rows: [] })
  assert.equal(empty.verdict, 'fail')
  assert.match(empty.checks[0].reason, /没有返回行/)

  const missing = evaluateDataExpect({ firstRow: { id: 1 } }, { columns: ['note'], rows: [['x']] })
  assert.equal(missing.verdict, 'fail')
  assert.match(missing.checks[0].reason, /没有这一列/)

  const masked = evaluateDataExpect(
    { firstRow: { note: 'x' } },
    { columns: ['note'], rows: [[{ masked: true, type: 'string', length: 3 }]] },
  )
  assert.equal(masked.verdict, 'unknown')
  assert.match(masked.checks[0].reason, /脱敏/)

  const omitted = evaluateDataExpect({ firstRow: { note: 'x' } }, { columns: ['note'], rows: [[undefined]] })
  assert.equal(omitted.verdict, 'unknown')
  assert.match(omitted.checks[0].reason, /已省略/)
})

test('too many criteria become unknown instead of hiding a dropped failure', () => {
  const firstRow = {}
  for (let index = 0; index < 40; index++) firstRow[`c${index}`] = index
  const columns = Object.keys(firstRow)
  const rows = [columns.map((_column, index) => String(index))]
  const result = evaluateDataExpect({ firstRow, rowCount: 99 }, { columns, rows, rowCount: 1 })
  assert.equal(result.verdict, 'unknown')
  assert.equal(result.checks.at(-1).name, 'expect.truncated')
})

test('a cancelled execution cannot be judged pass', () => {
  const cancelled = evaluateExecutionExpect('cancelled', { rowCount: 0 }, { columns: [], rows: [], rowCount: 0 })
  assert.equal(cancelled.verdict, 'unknown')
  assert.deepEqual(cancelled.checks, [])
  const second = evaluateExecutionExpect('cancelled', { firstRow: { id: 1 } }, { columns: ['id'], rows: [['1']], rowCount: 1 })
  assert.equal(second.verdict, 'unknown')
  const succeeded = evaluateExecutionExpect('succeeded', { rowCount: 0 }, { columns: [], rows: [], rowCount: 0 })
  assert.equal(succeeded.verdict, 'pass')
})

test('secret column values never echo plaintext in checks', () => {
  for (const column of ['password', 'credential', 'private_key', 'session_key', 'userPassword', 'clientSecret', 'loginToken']) {
    const result = evaluateDataExpect(
      { firstRow: { [column]: 'hunter2' } },
      { columns: [column], rows: [['hunter2']] },
    )
    assert.equal(result.verdict, 'pass', column)
    assert.equal(result.checks[0].expected, '***', column)
    assert.equal(result.checks[0].actual, '***', column)
    assert.doesNotMatch(JSON.stringify(result.checks), /hunter2/, column)
  }
})

test('an invalid expect shape is rejected', () => {
  assert.throws(() => assertDataExpectShape('rowCount=1'), /expect 必须是对象/)
  assert.throws(() => assertDataExpectShape([]), /expect 必须是对象/)
  assert.doesNotThrow(() => assertDataExpectShape({ rowCount: 1 }))
})
