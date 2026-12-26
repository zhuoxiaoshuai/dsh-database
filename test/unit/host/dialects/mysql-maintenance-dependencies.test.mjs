import test from 'node:test'
import assert from 'node:assert/strict'
import { dependencies } from '../../../../src/host/data-sources/mysql/maintenance.mjs'
import { MaintenanceError } from '../../../../src/host/data-sources/maintenance-error.mjs'

function scriptDb(handler) {
  const calls = []
  const run = async (statement, params) => {
    const text = typeof statement === 'string' ? statement : String(statement?.sql || '')
    calls.push(text)
    return handler(text, params)
  }
  return { calls, execute(statement, params) { return run(statement, params) }, query(statement, params) { return run(statement, params) } }
}

const missingViewUsage = () => Object.assign(new Error("Table 'information_schema.VIEW_TABLE_USAGE' doesn't exist"), { code: 'ER_NO_SUCH_TABLE', errno: 1146 })

test('mysql dependencies: missing VIEW_TABLE_USAGE falls back to VIEWS definitions', async () => {
  const db = scriptDb(text => {
    if (text.includes('VIEW_TABLE_USAGE')) throw missingViewUsage()
    if (text.includes('KEY_COLUMN_USAGE')) return [[], []]
    if (text.includes('information_schema.VIEWS')) return [[], []]
    if (text.includes('information_schema.ROUTINES')) return [[], []]
    throw new Error(`unexpected statement: ${text}`)
  })

  assert.deepEqual(await dependencies(db, 'app', 'orders'), [])
  assert.ok(db.calls.some(text => text.includes('information_schema.VIEWS')))
})

test('mysql dependencies: fallback VIEWS definition referencing the table blocks maintenance', async () => {
  const db = scriptDb(text => {
    if (text.includes('VIEW_TABLE_USAGE')) throw missingViewUsage()
    if (text.includes('KEY_COLUMN_USAGE')) return [[], []]
    if (text.includes('information_schema.VIEWS')) return [[{ name: 'v_orders', definition: 'select `id` from `app`.`orders`' }], []]
    if (text.includes('information_schema.ROUTINES')) return [[], []]
    throw new Error(`unexpected statement: ${text}`)
  })

  await assert.rejects(() => dependencies(db, 'app', 'orders'), error => error instanceof MaintenanceError && /存在外键、视图/.test(error.message))
})

test('mysql dependencies: VIEW_TABLE_USAGE hit blocks without scanning VIEWS', async () => {
  const db = scriptDb(text => {
    if (text.includes('KEY_COLUMN_USAGE')) return [[], []]
    if (text.includes('VIEW_TABLE_USAGE')) return [[{ VIEW_NAME: 'v_orders' }], []]
    if (text.includes('information_schema.VIEWS')) throw new Error('fallback should not run')
    if (text.includes('ROUTINES')) return [[], []]
    throw new Error(`unexpected statement: ${text}`)
  })

  await assert.rejects(() => dependencies(db, 'app', 'orders'), MaintenanceError)
})

test('mysql dependencies: VIEW_TABLE_USAGE permission errors are not treated as missing table', async () => {
  const denied = Object.assign(new Error("SELECT command denied to user 'bench'@'%' for table 'VIEW_TABLE_USAGE'"), { code: 'ER_TABLEACCESS_DENIED_ERROR', errno: 1142 })
  const db = scriptDb(text => {
    if (text.includes('KEY_COLUMN_USAGE')) return [[], []]
    if (text.includes('VIEW_TABLE_USAGE')) throw denied
    if (text.includes('information_schema.VIEWS')) throw new Error('fallback should not run')
    if (text.includes('ROUTINES')) return [[], []]
    throw new Error(`unexpected statement: ${text}`)
  })

  await assert.rejects(() => dependencies(db, 'app', 'orders'), error => error === denied)
})