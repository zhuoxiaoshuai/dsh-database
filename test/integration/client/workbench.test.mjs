import test from 'node:test'
import assert from 'node:assert/strict'
import { catalogObjectKind, exportResult, pageOrderTail, quoteIdentifier, quoteWith, selectOwner, selectTable, unavailableBridge } from '../../../src/shared/workbench.ts'
import { previewBridge, connections } from '../../../preview/fixture.ts'
const result = { columns: ['id', 'note'], rows: [['9007199254740993', '客户, "备注"'], [null, '=1+1']], elapsedMs: 1, truncated: true }
test('catalog listing treats MySQL SYSTEM VIEW objects as tables', () => {
  const cases = [
    ['SYSTEM VIEW', 'table'],
    ['system  view', 'table'],
    [' VIEW ', 'view'],
    ['BASE TABLE', 'table'],
    ['', 'table'],
    [undefined, 'table'],
  ]
  for (const [kind, expected] of cases) assert.equal(catalogObjectKind(kind), expected, String(kind))
})
test('CSV escapes separators/quotes and neutralizes formulas without losing large integer digits', () => {
  const csv = exportResult(result, 'csv')
  assert.ok(csv.includes('9007199254740993')); assert.ok(csv.includes('"客户, ""备注"""')); assert.ok(csv.includes("'=1+1"))
})
test('JSON preserves null, string values and truncation metadata', () => assert.deepEqual(JSON.parse(exportResult(result, 'json')), { truncated: true, columns: result.columns, rows: result.rows }))
test('Markdown escapes pipes and newlines and identifies truncated results', () => {
  const text = exportResult({ ...result, rows: [['1', 'a|b\nc']] }, 'markdown')
  assert.ok(text.includes('a\\|b<br>c')); assert.ok(text.includes('结果已截断'))
})
test('identifier escaping keeps each target a single identifier for both dialects', () => {
  assert.equal(quoteIdentifier('mysql', 'a`b'), '`a``b`'); assert.equal(quoteIdentifier('oracle', 'a"b'), '"a""b"')
})
test('bracket quoting doubles only the closing bracket and leaves the rest intact', () => {
  assert.equal(quoteWith('[]', 'a]b'), '[a]]b]')
  assert.equal(quoteWith('[]', 'a[b'), '[a[b]')
  assert.equal(quoteWith('"', 'a"b'), '"a""b"')
  assert.equal(quoteWith('`', 'a`b'), '`a``b`')
})
test('page order tail is only added for dialects that need ORDER BY', () => {
  assert.equal(pageOrderTail({ pageClauseNeedsOrder: true }, false), '\nORDER BY (SELECT NULL)')
  assert.equal(pageOrderTail({ pageClauseNeedsOrder: true }, true), '')
  assert.equal(pageOrderTail({}, false), '')
  assert.equal(pageOrderTail({ pageClauseNeedsOrder: false }, false), '')
})
test('select owner falls back to the connection database unless the dialect declares schema ownership', () => {
  assert.equal(selectOwner({ ownerFromSchema: true }, 'public', 'appdb'), 'public')
  assert.equal(selectOwner({ ownerFromSchema: true }, '', 'appdb'), 'appdb')
  assert.equal(selectOwner({}, 'public', 'appdb'), 'appdb')
})
test('both demo dialects load explicit fixtures, arbitrary SQL is never falsely reported as executed', async () => {
  for (const c of connections) {
    const table = previewBridge.tables(c)[0], sql = selectTable(c, table)
    const out = await previewBridge.execute(c, sql, new AbortController().signal)
    assert.equal(out.rows.length, 12); assert.ok(out.message.includes('未连接数据库'))
    await assert.rejects(previewBridge.execute(c, 'DELETE FROM orders;', new AbortController().signal), /原型/)
  }
})
test('real host bridge has no fixture connections or executor', async () => {
  assert.equal(unavailableBridge.mode, 'host'); assert.equal('connections' in unavailableBridge, false)
  await assert.rejects(unavailableBridge.execute(), /未执行任何 SQL/)
})
