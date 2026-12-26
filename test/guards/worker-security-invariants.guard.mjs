/**
 * L4 结构不变量：connection-worker 的凭据装配与结果路由。
 * 这些约束只能通过源码结构证明（worker 内部分发在无数据库的进程内没有可注入接缝），
 * 因此按 docs/testing-strategy.md §8 登记为守卫；合成故障注入见用例内断言。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const worker = readFileSync(new URL('../../src/host/connection-worker.mjs', import.meta.url), 'utf8')

test('worker only serializes catalog and maintenance results for the outer size guard', () => {
  assert.ok(worker.includes("message.action === 'catalog' || message.action === 'maintenance'"))
  assert.ok(worker.includes('维护结果超过 1 MiB'))
  assert.equal(worker.includes("if (Buffer.byteLength(JSON.stringify(result))"), false)
})

test('table statistics use their own timeout and the query pool lane', () => {
  const actions = readFileSync(new URL('../../src/shared/database-actions.ts', import.meta.url), 'utf8')
  assert.ok(actions.includes("'table-stats'"))
  assert.match(worker, /executeTableStats\([^)]*sessions\.queryPool\(\)/)
  // 统计不进入 catalog 的 exclusive 通道，也不按 catalog 资源归属清理。
  assert.equal(worker.includes("inCatalog(() => tableStats"), false)
  assert.equal(/resourceFor:[^\n]*\['catalog', 'revive', 'reconnect'\][^\n]*table-stats/.test(worker), false)
})

test('session factories keep credentials after input.password is cleared', () => {
  const start = worker.indexOf('const sessions = createSessionManager')
  const end = worker.indexOf('let catalogActive = false')
  assert.ok(start >= 0 && end > start)
  const block = worker.slice(start, end)
  assert.equal(block.includes('openMysql(input'), false)
  assert.equal(block.includes('openOracle(input'), false)
  assert.equal(block.includes('probeCatalog(input.dialect, input'), false)
  assert.equal(block.includes('destroySession(input.dialect'), false)
  assert.ok(block.includes('dialect.openCatalog(credentials)'))
  assert.ok(block.includes('dialect.openMaintenance(credentials)'))
  assert.ok(block.includes('dialect.probe(conn, credentials)'))
  assert.ok(block.includes('createQueryPool: () => createDatabaseQueryPool(credentials,'))
  assert.ok(worker.includes("input.password = ''"))
})