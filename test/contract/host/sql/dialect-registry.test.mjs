import { registeredDataSources } from '../../../../src/host/data-sources/sql-registry.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { getDialect, getSqlDialect } from '../../../../src/host/dialects/registry.mjs'
import * as queryPolicy from '../../../../src/host/query-policy.mjs'

// ---- dialect-registry.test.mjs ----
{
test('dialect registry exposes stable driver and SQL contracts', () => {
  assert.deepEqual(registeredDataSources(), ['mysql', 'oceanbase-mysql', 'oracle', 'oceanbase-oracle', 'sqlite', 'sqlserver', 'postgresql'])
  for (const id of registeredDataSources()) {
    const adapter = getDialect(id)
    assert.equal(adapter.id, id)
    assert.equal(adapter.sql, getSqlDialect(id))
    for (const method of ['openCatalog', 'openQuery', 'openMaintenance', 'destroy', 'cancel', 'probe', 'prepareReadonly', 'reset']) {
      assert.equal(typeof adapter[method], 'function', `${id}.${method}`)
    }
  }
  assert.equal(getSqlDialect('mysql').limitClause(10, 20), 'LIMIT 10 OFFSET 20')
  assert.equal(getSqlDialect('oracle').limitClause(10, 20), 'OFFSET 20 ROWS FETCH NEXT 10 ROWS ONLY')
  assert.throws(() => getDialect('unknown'), /不支持/)
})
}

// ---- query-policy-surface.test.mjs ----
{
/**
 * `query-policy.mjs` 现在由自身的 `// @ts-check` 与 `tsc -p tsconfig.host.json` 守护，
 * 手写的 `query-policy.d.ts` 已删除（它把 dialect 放宽成 string，反而挡住实现侧的 Dialect）。
 * 这条用例只钉导出面：名字被删/被改名时，调用方要到运行期才炸，这里提前失败。
 */
test('query-policy keeps its exported surface', () => {
  assert.deepEqual(Object.keys(queryPolicy).sort(), [
    'authorizeSelect',
    'authorizeStatement',
    'quoteIdentifier',
    'splitStatements',
  ])
})

test('query-policy rejects an unknown dialect instead of silently passing it through', async () => {
  await assert.rejects(() => queryPolicy.authorizeSelect('postgres', 'select 1', 'app'), /不支持此数据库方言/)
})
}
