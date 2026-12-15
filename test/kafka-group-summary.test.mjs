import test from 'node:test'
import assert from 'node:assert/strict'
import { kafkaGroupSummary, kafkaLagState, kafkaLagStateLabel, kafkaPartitionLagOverZero } from '../src/client/kafka/group-summary.ts'

test('消费组标题带分配策略和人数，空策略不占一段', () => {
  assert.equal(kafkaGroupSummary({ state: 'Stable', protocolType: 'consumer', protocol: 'range', members: [{}, {}] }), 'Stable · consumer · range · 2 个成员')
  assert.equal(kafkaGroupSummary({ state: 'Empty', protocolType: 'consumer', protocol: '', members: [] }), 'Empty · consumer · 0 个成员')
  assert.equal(kafkaGroupSummary({ state: '', protocolType: '', protocol: '', members: [] }), '未知状态 · 0 个成员')
})

test('Lag 三态：已知积压优先，零积压只有完整汇总才判定无排队', () => {
  assert.equal(kafkaLagState({ totalLag: '12', knownLag: '12', complete: true }), 'queued')
  assert.equal(kafkaLagState({ totalLag: null, knownLag: '12', complete: false }), 'queued')
  assert.equal(kafkaLagState({ totalLag: '0', knownLag: '0', complete: true }), 'clear')
  assert.equal(kafkaLagState({ totalLag: null, knownLag: '0', complete: false }), 'unknown')
  assert.equal(kafkaLagState({ totalLag: '0', knownLag: '0', complete: false }), 'unknown')
  assert.equal(kafkaLagState({ totalLag: null, knownLag: '非法', complete: true }), 'unknown')
  assert.equal(kafkaLagState(undefined), 'unknown')
  assert.equal(kafkaLagStateLabel('queued'), '有排队')
  assert.equal(kafkaLagStateLabel('clear'), '无排队')
  assert.equal(kafkaLagStateLabel('unknown'), '状态待确认')
})

test('大整数 Lag 不丢精度，分区筛选只认正数', () => {
  assert.equal(kafkaLagState({ totalLag: '9007199254740993000', knownLag: '9007199254740993000', complete: true }), 'queued')
  assert.equal(kafkaPartitionLagOverZero('1'), true)
  assert.equal(kafkaPartitionLagOverZero('0'), false)
  assert.equal(kafkaPartitionLagOverZero(null), false)
  assert.equal(kafkaPartitionLagOverZero('非法'), false)
})
