import test from 'node:test'
import assert from 'node:assert/strict'
import {
  LAGD_PAGE, kafkaBytesSize, kafkaBytesText, lagdEmptyMeta, lagdNextCursor, lagdParsePeek, lagdReplayCommand, lagdSortDedupe,
  lagdStatusKind, lagdWindow, parseOffset,
} from '../../../../src/client/kafka/lagd-model.ts'

test('parseOffset keeps BigInt precision and rejects invalid values', () => {
  assert.equal(parseOffset('9007199254740993'), 9007199254740993n)
  assert.equal(parseOffset(' 0 '), 0n)
  for (const bad of ['', '-1', '01', '1.5', null, undefined]) assert.equal(parseOffset(bad), null)
})

test('lag window is ascending [current,end), history is descending [earliest,current)', () => {
  const current = 57n, earliest = 0n, end = 73n
  const first = lagdWindow('lag', current, earliest, end)
  assert.deepEqual(first, { fromOffset: '57', limit: 16, total: 16, remaining: 16 })
  assert.equal(lagdWindow('lag', current, earliest, end, 73n), null)
  assert.deepEqual(lagdWindow('lag', 57n, 0n, 100n), { fromOffset: '57', limit: LAGD_PAGE, total: 43, remaining: 43 })
  assert.deepEqual(lagdWindow('history', 57n, 0n, 73n), { fromOffset: '37', limit: 20, total: 57, remaining: 57 })
  const next = lagdWindow('history', 57n, 0n, 73n, 37n)
  assert.deepEqual(next, { fromOffset: '17', limit: 20, total: 57, remaining: 37 })
  assert.equal(lagdWindow('history', 57n, 0n, 73n, 0n), null)
  assert.equal(lagdWindow('lag', 5n, 0n, 5n), null)
})

test('zero lag and zero history produce null windows', () => {
  assert.equal(lagdWindow('lag', 10n, 0n, 10n), null)
  assert.equal(lagdWindow('history', 0n, 0n, 10n), null)
})

test('BigInt offsets beyond 2^53 survive window math and cursor advance', () => {
  const base = 9007199254740993n
  const win = lagdWindow('lag', base, 0n, base + 45n)
  assert.equal(win?.fromOffset, '9007199254740993')
  assert.equal(win?.limit, 20)
  assert.equal(lagdNextCursor('lag', base, [{ offset: '9007199254741012' }]), 9007199254741013n)
})

test('sortDedupe orders by tab direction and removes duplicate offsets', () => {
  const rows = [{ offset: '5' }, { offset: '2' }, { offset: '5' }, { offset: '9007199254740993' }]
  assert.deepEqual(lagdSortDedupe('lag', rows).map(r => r.offset), ['2', '5', '9007199254740993'])
  assert.deepEqual(lagdSortDedupe('history', rows).map(r => r.offset), ['9007199254740993', '5', '2'])
})

test('non-normal partition and invalid ranges yield null meta / non-normal status', () => {
  assert.equal(lagdStatusKind('normal'), 'normal')
  assert.equal(lagdStatusKind('Empty'), 'non-normal')
  assert.equal(lagdEmptyMeta({ partition: 1, current: '5', end: '9', earliest: '0', status: 'Offline' }), null)
  assert.equal(lagdEmptyMeta({ partition: 1, current: '9', end: '9', earliest: '0', status: 'normal' })?.hasLag, false)
  assert.equal(lagdEmptyMeta({ partition: 1, current: '9', end: '10', earliest: '0', status: 'normal' })?.hasHistory, true)
})

test('parsePeek accepts raw result and wrappers, rejects failed envelope', () => {
  const raw = lagdParsePeek({ messages: [{ offset: '1' }] })
  assert.deepEqual(raw.messages, [{ offset: '1' }])
  assert.equal(raw.complete, true)
  assert.equal(raw.reason, undefined)
  const wrapped = lagdParsePeek({ executionStatus: 'succeeded', payload: { kind: 'peek', messages: [{ offset: '2' }], complete: false, reason: 'limit' } })
  assert.equal(wrapped.messages[0].offset, '2')
  assert.equal(wrapped.complete, false)
  assert.equal(wrapped.reason, 'limit')
  assert.throws(() => lagdParsePeek({ executionStatus: 'failed', error: { message: 'Broker 断开' } }), /Broker 断开/)
  assert.throws(() => lagdParsePeek(null), /读取结果为空/)
})

test('bytes helpers and replay command skip truncated or null values', () => {
  assert.equal(kafkaBytesText({ kind: 'text', text: 'hello' }), 'hello')
  assert.equal(kafkaBytesText({ kind: 'binary', base64: 'AQID' }), 'base64:AQID')
  assert.equal(kafkaBytesSize({ kind: 'text', text: 'abc' }), 3)
  assert.equal(lagdReplayCommand('orders', 0, { offset: '7', value: { kind: 'text', text: '{}' } }), 'PRODUCE {"topic":"orders","value":"{}","replayFrom":{"topic":"orders","partition":0,"offset":"7"}}')
  assert.equal(lagdReplayCommand('orders', 0, { offset: '7', value: { kind: 'text', text: '{}', truncated: true } }), undefined)
  assert.equal(lagdReplayCommand('orders', 0, { offset: '7', value: { kind: 'null' } }), undefined)
})