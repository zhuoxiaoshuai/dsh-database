import assert from 'node:assert/strict'
import test from 'node:test'

import { redisTypeFamily, redisTypeLabel } from '../src/client/redis/type-model.ts'

test('redisTypeLabel 收敛模块类型为常见名', () => {
  assert.equal(redisTypeLabel('ReJSON-RL'), 'json')
  assert.equal(redisTypeLabel('json'), 'json')
  assert.equal(redisTypeLabel('TSDB-TYPE'), 'timeseries')
  assert.equal(redisTypeLabel('timeseries'), 'timeseries')
  assert.equal(redisTypeLabel('MBbloom--'), 'bloom')
  assert.equal(redisTypeLabel('bloom'), 'bloom')
  assert.equal(redisTypeLabel('geospatial'), 'geo')
})

test('redisTypeLabel 保留原生类型原样小写', () => {
  for (const value of ['string', 'list', 'hash', 'set', 'zset', 'stream', 'bitmap', 'hyperloglog']) {
    assert.equal(redisTypeLabel(value), value)
    assert.equal(redisTypeLabel(value.toUpperCase()), value)
  }
  assert.equal(redisTypeLabel('none'), 'none')
  assert.equal(redisTypeLabel(''), '')
  assert.equal(redisTypeLabel(undefined), '')
})

test('redisTypeFamily 只为已知类型给出图标族', () => {
  assert.equal(redisTypeFamily('string'), 'string')
  assert.equal(redisTypeFamily('zset'), 'zset')
  assert.equal(redisTypeFamily('ReJSON-RL'), 'json')
  assert.equal(redisTypeFamily('TSDB-TYPE'), 'timeseries')
  assert.equal(redisTypeFamily('MBbloom--'), 'bloom')
  // 未知模块类型与缺失类型都回退中性图标，不猜。
  assert.equal(redisTypeFamily('search'), undefined)
  assert.equal(redisTypeFamily('none'), undefined)
  assert.equal(redisTypeFamily(''), undefined)
  assert.equal(redisTypeFamily(undefined), undefined)
})
