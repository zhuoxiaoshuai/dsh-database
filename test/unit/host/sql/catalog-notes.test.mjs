import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareCatalogTool } from '../../../../src/host/sql-catalog-operation.ts'

const NOW = '2026-12-10T00:00:00.000Z'

/** 最小连接夹具：prepareCatalogTool 只读 name 与 dialect。 */
const connection = { name: 'fixture', dialect: 'mysql' }

const COLUMNS = [
  { name: 'id', type: 'bigint', nullable: false, columnKey: 'PRI', comment: '主键', precision: 20, scale: 0, extra: 'auto_increment' },
]

/** 按 input.kind 返回固定结构的假 catalog；mysql 的表详情会额外取一次 indexes。 */
function fakeCatalog(extra = {}) {
  return async input => {
    if (input.kind === 'indexes') {
      return { indexes: { status: 'actual', values: [{ name: 'IX_USERS' }] }, collectedAt: NOW, source: 'cache' }
    }
    if (input.kind === 'table') {
      return {
        columns: COLUMNS,
        indexes: { status: 'actual', values: [{ name: 'PRIMARY' }] },
        constraints: { status: 'actual', values: [{ name: 'PRIMARY' }] },
        collectedAt: NOW,
        source: 'cache',
        ...extra,
      }
    }
    if (input.kind === 'tables') {
      return {
        items: [{ name: 'users', kind: 'BASE TABLE' }, { name: 'orders', kind: 'BASE TABLE' }, { name: 'audit', kind: 'BASE TABLE' }],
        collectedAt: NOW,
        source: 'cache',
        ...extra,
      }
    }
    throw new Error(`未预期的 catalog 请求：${input.kind}`)
  }
}

/** 跑一次工具 read，返回回执 value。 */
async function run(toolInput, notes, extra) {
  const tool = prepareCatalogTool(connection, toolInput, notes)
  const outcome = await tool.read(fakeCatalog(extra), () => {})
  assert.equal(outcome.status, 'succeeded')
  return outcome.value
}

test('should add note on brief table receipt when a table note matches', async () => {
  const value = await run({ kind: 'table', schema: 'app', table: 'users' }, [{ table: 'users', summary: '用户表' }])
  assert.equal(value.note, '用户表')
  assert.equal(value.columns.length, 1)
  assert.deepEqual(value.columns[0], {
    name: 'id', type: 'bigint', nullable: false, columnKey: 'PRI', comment: '主键', defaultValue: undefined,
    // 精度/标度是类型细节：精简回执也要保留（本批 B2 修复），不能再只放进 omitted。
    precision: 20, scale: 0,
  })
  assert.deepEqual(value.indexes, { status: 'actual', count: 1, names: ['IX_USERS'] })
  assert.deepEqual(value.constraints, { status: 'actual', count: 1, names: ['PRIMARY'] })
  assert.equal(value.omitted.includes('precision'), false)
  assert.equal(value.omitted.includes('extra'), true, 'extra 仍只在完整结构里给')
  assert.equal(typeof value.sql, 'string')
})

test('should add note on full table receipt when brief is false', async () => {
  const value = await run({ kind: 'table', schema: 'app', table: 'users', brief: false }, [{ table: 'users', summary: '用户表' }])
  assert.equal(value.note, '用户表')
  assert.deepEqual(value.columns, COLUMNS)
  assert.deepEqual(value.indexes, { status: 'actual', values: [{ name: 'IX_USERS' }] })
  assert.equal(typeof value.sql, 'string')
})

test('should add note on full table receipt when detailScope is full', async () => {
  const value = await run({ kind: 'table', schema: 'app', table: 'users', detailScope: 'full' }, [{ table: 'users', summary: '用户表' }])
  assert.equal(value.note, '用户表')
})

test('should keep only matched notes keyed by returned table names when listing tables', async () => {
  const value = await run({ kind: 'tables', schema: 'app' }, [
    { table: 'users', summary: '用户表' },
    { schema: 'app', table: 'orders', summary: '订单表' },
  ])
  assert.equal(value.items.length, 3)
  assert.deepEqual(value.notes, { users: '用户表', orders: '订单表' })
  assert.equal(Object.keys(value.notes).length, 2)
})

test('should omit note and notes keys when no notes are configured', async () => {
  const tableValue = await run({ kind: 'table', schema: 'app', table: 'users' })
  assert.equal('note' in tableValue, false)
  const listValue = await run({ kind: 'tables', schema: 'app' })
  assert.equal('notes' in listValue, false)
})

test('should omit note and notes keys when configured notes do not match', async () => {
  const notes = [{ schema: 'app', table: 'missing', summary: '缺失表' }]
  const tableValue = await run({ kind: 'table', schema: 'app', table: 'users' }, notes)
  assert.equal('note' in tableValue, false)
  const listValue = await run({ kind: 'tables', schema: 'app' }, notes)
  assert.equal('notes' in listValue, false)
  assert.equal(listValue.items.length, 3)
})

test('should apply a schema-scoped note only to the matching schema', async () => {
  const notes = [{ schema: 'app', table: 'orders', summary: '应用订单' }]
  const matched = await run({ kind: 'table', schema: 'app', table: 'orders' }, notes)
  assert.equal(matched.note, '应用订单')
  const other = await run({ kind: 'table', schema: 'other', table: 'orders' }, notes)
  assert.equal('note' in other, false)
})

test('should treat damaged note config as unconfigured without throwing', async () => {
  const value = await run({ kind: 'table', schema: 'app', table: 'users' }, [{ table: 'users' }])
  assert.equal('note' in value, false)
  assert.equal(value.columns.length, 1)
})
