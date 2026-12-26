import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule, findNodes } from '../../support/tsx-harness.mjs'

function textOf(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.props?.children)
}

test('failed and unknown SQL receipt steps show only the real error text', async () => {
  const runtime = createHookRuntime()
  const sqlBatch = await import('../../../src/shared/sql-batch.ts')
  const sqlReceipts = await import('../../../src/shared/sql-receipts.ts')
  const mod = await loadTsxModule(new URL('../../../src/client/sql/sql-receipts.tsx', import.meta.url), runtime, {
    overrides: { '../../shared/sql-batch.ts': sqlBatch, '../../shared/sql-receipts.ts': sqlReceipts },
  })
  const tree = runtime.render(mod.SqlReceipts, { localSteps: [
    { index: 0, sql: 'INSERT INTO t VALUES (1)', kind: 'insert', status: 'failed', error: "Unknown column 'x' in 'field list'", scope: 'statement' },
    { index: 1, sql: 'SELECT bad', kind: 'select', status: 'unknown', result: { columns: [], rows: [], elapsedMs: 0, message: 'Lost connection to MySQL server during query' } },
    { index: 2, sql: 'SELECT ok', kind: 'select', status: 'skipped' },
    { index: 3, sql: 'UPDATE t SET a = 1', kind: 'update', status: 'failed', scope: 'script' },
  ] })
  const alerts = findNodes(tree, node => String(node.props?.className || '').split(' ').includes('db-sql-step-error'))
  assert.deepEqual(alerts.map(textOf), [
    "Unknown column 'x' in 'field list'",
    'Lost connection to MySQL server during query',
    '未收到该步骤的执行结果。',
  ])
  assert.equal(findNodes(tree, node => String(node.props?.className || '').includes('warnbar')).length, 0)
  const allText = textOf(tree)
  for (const phrase of ['数据库效果未知', '请到原目标核验', '不要重复提交', '结果未知，请']) {
    assert.equal(allText.includes(phrase), false, phrase)
  }
  const items = findNodes(tree, node => String(node.props?.className || '').startsWith('db-sql-step-item'))
  assert.equal(items.length, 4)
  assert.match(textOf(items[2]), /未执行/)
  assert.equal(findNodes(items[2], node => node.props?.role === 'alert').length, 0)
})

test('receipt projections preserve statement and script scopes', async () => {
  const { sqlReceiptSteps, sqlBatchReceiptSteps, sqlStepCanRetry } = await import('../../../src/shared/sql-receipts.ts')
  const projected = sqlReceiptSteps({ steps: [
    { index: 0, sql: 'INSERT 1', status: 'succeeded', affectedRows: 1, scope: 'statement' },
    { index: 1, sql: 'BAD SCRIPT', status: 'failed', message: 'syntax error', scope: 'script' },
  ] })
  assert.deepEqual(projected.map(step => step.scope), ['statement', 'script'])
  assert.equal(projected[1].error, 'syntax error')
  const selected = [{ index: 0, sql: 'BAD SCRIPT', kind: 'other', status: 'pending', scope: 'script' }]
  const batch = sqlBatchReceiptSteps(selected, {
    effect: 'unknown', phase: 'execute', message: 'syntax error',
    steps: [{ index: 0, sql: 'BAD SCRIPT', status: 'failed', message: 'syntax error', scope: 'script' }],
  }, true)
  assert.equal(batch[0].status, 'failed')
  assert.equal(batch[0].error, 'syntax error')
  assert.equal(batch[0].scope, 'script')
  assert.equal(sqlStepCanRetry({ status: 'failed', scope: 'script' }), false)
  assert.equal(sqlStepCanRetry({ status: 'failed', scope: 'statement' }), true)
  assert.equal(sqlStepCanRetry({ status: 'failed' }), true)
  assert.equal(sqlStepCanRetry({ status: 'ok', scope: 'statement' }), false)
})