import test from 'node:test'
import assert from 'node:assert/strict'
import { executionStop, classifyOperationFailure } from '../../../src/shared/execution.ts'
import { ServiceError, CONNECTION_ERROR_CODES } from '../../../src/shared/connection-errors.ts'
import { cancelledError } from '../../../src/host/query-pool.mjs'
import { aiToolFailure } from '../../../src/host/ai-tool-contract.ts'

test('cancelledError carries a structured code', () => {
  const error = cancelledError()
  assert.equal(error.code, CONNECTION_ERROR_CODES.cancelled)
  assert.equal(error.cancelled, true)
})

test('executionStop prefers code over message wording', () => {
  // 消息不含「取消」，但 code 标明取消：仍按取消处理。
  assert.equal(executionStop({ aborted: false, dispatched: false, message: '操作中止', code: CONNECTION_ERROR_CODES.cancelled }).status, 'cancelled')
  assert.equal(executionStop({ aborted: false, dispatched: true, message: '操作中止', code: CONNECTION_ERROR_CODES.cancelled }).status, 'unknown')
  // 无 code 时正则兜底（历史持久化消息）。
  assert.equal(executionStop({ aborted: false, dispatched: false, message: '已取消。' }).status, 'cancelled')
  assert.equal(executionStop({ aborted: false, dispatched: false, message: '维护超时', code: CONNECTION_ERROR_CODES.timeout }).status, 'failed')
})

test('classifyOperationFailure maps structured codes to the ladder', () => {
  const timeout = classifyOperationFailure(new ServiceError('数据库响应过慢', CONNECTION_ERROR_CODES.timeout), { aborted: false, dispatched: true })
  assert.equal(timeout.status, 'unknown'); assert.equal(timeout.event, 'timeout')
  const closed = classifyOperationFailure(new ServiceError('载体已回收', CONNECTION_ERROR_CODES.closed), { aborted: false, dispatched: true })
  assert.equal(closed.status, 'unknown'); assert.equal(closed.event, 'disconnect')
  const carrier = classifyOperationFailure(new ServiceError('载体已回收', CONNECTION_ERROR_CODES.carrierDropped), { aborted: false, dispatched: true })
  assert.equal(carrier.event, 'disconnect')
})

test('aiToolFailure reads code before guessing from text', () => {
  const busy = JSON.parse(aiToolFailure('database_execute_sql', Object.assign(new Error('稍后再试'), { code: CONNECTION_ERROR_CODES.busy })))
  assert.equal(busy.category, 'busy')
  assert.equal(busy.retryable, true)
  const stale = JSON.parse(aiToolFailure('database_execute_sql', Object.assign(new Error('请刷新'), { code: CONNECTION_ERROR_CODES.stale })))
  assert.equal(stale.category, 'connection-changed')
})