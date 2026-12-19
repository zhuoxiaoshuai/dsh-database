/**
 * v2 回执字节预算门禁（上下文封顶策略 · 批次 B）。
 *
 * 代表场景按固定上限卡住：单条回执不能无限撑大模型上下文；
 * help / next.note 单条 ≤ 120 字符，避免文案本身成为新的上下文负担。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { connectionOf, createControlledService, createSurface } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'

const LIMITS = {
  failure: 1536,
  status: 4096,
  list: 12288,
  describe: 12288,
  fanout: 12288,
  ambiguous: 4096,
  text: 120,
}

function surfaceOf(options = {}) {
  const control = createControlledService({
    connections: options.connections ?? [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a' })],
    catalog: options.catalog,
    queryOutcome: options.queryOutcome,
  })
  return createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
}

const bytesOf = receipt => Buffer.byteLength(JSON.stringify(receipt), 'utf8')

function assertTexts(receipt, label) {
  const visit = value => {
    if (Array.isArray(value)) { value.forEach(visit); return }
    if (!value || typeof value !== 'object') return
    for (const [key, child] of Object.entries(value)) {
      if ((key === 'help' || key === 'note') && typeof child === 'string') {
        assert.ok([...child].length <= LIMITS.text, `${label}.${key} 文案 ${[...child].length} 字符 > ${LIMITS.text}：${child}`)
      }
      visit(child)
    }
  }
  visit(receipt)
}

test('失败信封 ≤1.5 KB（参数校验、未知类型、执行失败、目标不存在）', async () => {
  const surface = surfaceOf({ queryOutcome: () => { throw Object.assign(new Error('Table orders does not exist'), { code: 'ER_NO_SUCH_TABLE' }) } })
  const receipts = [
    await surface.invoke('db_execute', {}),
    await surface.invoke('db_read', { kind: 'nope' }),
    await surface.invoke('db_execute', { kind: 'command', command: 'SELECT * FROM nope' }),
    await surface.invoke('db_list', { kind: 'table', connectionId: 'missing-id' }),
  ]
  for (const receipt of receipts) {
    assert.equal(receipt.ok, false)
    assert.ok(bytesOf(receipt) <= LIMITS.failure, `失败信封 ${bytesOf(receipt)} 字节 > ${LIMITS.failure}（${receipt.code}）`)
    assertTexts(receipt, receipt.code)
  }
})

test('db_status 默认（16 个连接）≤4 KB', async () => {
  const connections = Array.from({ length: 16 }, (_, index) => connectionOf({
    id: `sql-${index}`,
    name: `业务库-${index}`,
    generation: `gen-${index}`,
    environment: ['sit', 'uat', 'pvt'][index % 3],
    family: index % 4 === 3 ? 'redis' : 'sql',
    dialect: index % 4 === 3 ? 'redis' : 'mysql',
    live: index % 5 !== 0,
    lastActive: index === 3,
  }))
  const receipt = await surfaceOf({ connections }).invoke('db_status', {})
  assert.equal(receipt.targets.length, 16)
  assert.ok(bytesOf(receipt) <= LIMITS.status, `db_status ${bytesOf(receipt)} 字节 > ${LIMITS.status}`)
  assertTexts(receipt, 'db_status')
})

test('db_list 默认页、db_describe 宽表 ≤12 KB', async () => {
  const listCatalog = () => ({
    items: Array.from({ length: 100 }, (_, index) => ({ name: `biz_table_${String(index).padStart(3, '0')}_with_long_suffix` })),
    more: true,
    source: 'stub',
    collectedAt: '2026-12-12T00:00:00.000Z',
    sql: 'SHOW TABLES',
  })
  const listReceipt = await surfaceOf({ catalog: listCatalog }).invoke('db_list', { kind: 'table' })
  assert.ok(bytesOf(listReceipt) <= LIMITS.list, `db_list ${bytesOf(listReceipt)} 字节 > ${LIMITS.list}`)

  const columns = Array.from({ length: 40 }, (_, index) => ({
    name: `column_${String(index).padStart(2, '0')}_name`,
    type: 'varchar(255)',
    nullable: true,
    comment: '字段说明'.repeat(3),
  }))
  const describeCatalog = () => ({
    items: [{ name: 'orders', columns }],
    more: false,
    source: 'stub',
    collectedAt: '2026-12-12T00:00:00.000Z',
    sql: 'SHOW TABLES',
  })
  const describeReceipt = await surfaceOf({ catalog: describeCatalog }).invoke('db_describe', { kind: 'table', name: 'orders' })
  assert.ok(bytesOf(describeReceipt) <= LIMITS.describe, `db_describe ${bytesOf(describeReceipt)} 字节 > ${LIMITS.describe}`)
})

test('fanout 空命中与 50 命中 ≤12 KB', async () => {
  const empty = await surfaceOf({ catalog: () => ({ items: [], more: false, source: 'stub', collectedAt: '2026-12-12T00:00:00.000Z', sql: 'SHOW TABLES' }) })
    .invoke('db_list', { kind: 'table', target: 'auto', search: 'orders' })
  assert.equal(empty.ok, true)
  assert.equal(empty.complete, true)
  assert.ok(bytesOf(empty) <= LIMITS.fanout, `fanout 空命中 ${bytesOf(empty)} 字节 > ${LIMITS.fanout}`)
  assertTexts(empty, 'fanout-empty')

  const many = () => ({
    items: Array.from({ length: 60 }, (_, index) => ({ name: `orders_${String(index).padStart(2, '0')}_very_long_table_name_suffix` })),
    more: true,
    source: 'stub',
    collectedAt: '2026-12-12T00:00:00.000Z',
    sql: 'SHOW TABLES',
  })
  const connections = Array.from({ length: 8 }, (_, index) => connectionOf({ id: `sql-${index}`, name: `业务库-${index}`, generation: `gen-${index}`, environment: 'sit' }))
  const full = await surfaceOf({ connections, catalog: many }).invoke('db_list', { kind: 'table', target: 'auto', search: 'orders' })
  assert.equal(full.results.length, 50)
  assert.equal(full.truncated, true)
  assert.ok(bytesOf(full) <= LIMITS.fanout, `fanout 50 命中 ${bytesOf(full)} 字节 > ${LIMITS.fanout}`)
  assertTexts(full, 'fanout-full')
})

test('10 候选 AMBIGUOUS_TARGET ≤4 KB，且带 suggested 时 help 指向它', async () => {
  const connections = Array.from({ length: 12 }, (_, index) => connectionOf({ id: `sql-${index}`, name: `业务库-${index}`, generation: `gen-${index}`, environment: 'sit', lastActive: index === 3 }))
  const receipt = await surfaceOf({ connections }).invoke('db_list', { kind: 'table' })
  assert.equal(receipt.code, 'AMBIGUOUS_TARGET')
  assert.ok(bytesOf(receipt) <= LIMITS.ambiguous, `AMBIGUOUS ${bytesOf(receipt)} 字节 > ${LIMITS.ambiguous}`)
  assert.equal(receipt.suggested?.connectionId, 'sql-3')
  assert.match(receipt.help, /suggested/)
  assert.match(receipt.help, /target:"auto"\+search/)
  assertTexts(receipt, 'ambiguous')
})