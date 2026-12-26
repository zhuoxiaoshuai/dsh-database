import test from 'node:test'
import assert from 'node:assert/strict'
import { ensureActive } from '../../../../src/host/data-sources/nacos/request-cancel.mjs'

test('已中止的信号抛出取消错误并带 cancelled 码', () => {
  assert.throws(() => ensureActive({ aborted: true }), error => {
    assert.equal(error.code, 'cancelled')
    assert.equal(error.message, 'Nacos 请求已取消。')
    return true
  })
})

test('未中止或缺失的信号不抛错', () => {
  assert.doesNotThrow(() => ensureActive({ aborted: false }))
  assert.doesNotThrow(() => ensureActive(undefined))
})
