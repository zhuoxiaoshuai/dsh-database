import test from 'node:test'
import assert from 'node:assert/strict'
import { DRIVER_TIMEOUTS, HOST_TIMEOUTS, connectTimeoutMessage, hostDeadlineFor, hostTimeoutMessage } from '../../../src/host/request-timeouts.mjs'

test('host deadlines cover probe/catalog/query stages separately', () => {
  assert.equal(hostDeadlineFor('catalog'), HOST_TIMEOUTS.catalog)
  assert.equal(hostDeadlineFor('query'), HOST_TIMEOUTS.query)
  // 人工 SQL 不注入插件执行超时（见 README「Human SQL goes directly to the driver without ...
  // plugin execution timeouts」）。代价是配额会被长查询持续占用，取消或断开后才回收。
  assert.equal(hostDeadlineFor('manual-query'), Infinity)
  assert.equal(hostDeadlineFor('browse'), HOST_TIMEOUTS.query)
  assert.equal(hostDeadlineFor('maintenance'), HOST_TIMEOUTS.maintenance)
  assert.equal(hostDeadlineFor('connect'), HOST_TIMEOUTS.connect)
  assert.equal(hostDeadlineFor('reconnect'), HOST_TIMEOUTS.connect)
  assert.equal(hostDeadlineFor('revive'), HOST_TIMEOUTS.connect)
  assert.ok(HOST_TIMEOUTS.catalog < HOST_TIMEOUTS.query)
  assert.ok(HOST_TIMEOUTS.query < HOST_TIMEOUTS.maintenance)
  assert.ok(DRIVER_TIMEOUTS.metadata < HOST_TIMEOUTS.catalog)
  assert.ok(DRIVER_TIMEOUTS.query < HOST_TIMEOUTS.query)
  assert.ok(DRIVER_TIMEOUTS.write < HOST_TIMEOUTS.query)
  assert.ok(DRIVER_TIMEOUTS.write > DRIVER_TIMEOUTS.query)
  assert.ok(DRIVER_TIMEOUTS.connectProbe < HOST_TIMEOUTS.connectTest)
  assert.ok(DRIVER_TIMEOUTS.connect < HOST_TIMEOUTS.connect)
  assert.match(hostTimeoutMessage('catalog'), /元数据/)
  assert.match(hostTimeoutMessage('query'), /查询/)
  assert.match(hostTimeoutMessage('query'), /已超时/)
  assert.equal(/已取消/.test(hostTimeoutMessage('query')), false)
  assert.match(hostTimeoutMessage('maintenance'), /维护超时/)
  assert.match(connectTimeoutMessage(true), /10 秒/)
  assert.match(connectTimeoutMessage(false), /15 秒/)
  assert.notEqual(hostTimeoutMessage('catalog'), hostTimeoutMessage('query'))
  assert.notEqual(hostTimeoutMessage('query'), hostTimeoutMessage('maintenance'))
})

test('table statistics use their own timeout and message', () => {
  assert.equal(hostDeadlineFor('table-stats'), HOST_TIMEOUTS.tableStats)
  assert.match(hostTimeoutMessage('table-stats'), /表统计/)
})
