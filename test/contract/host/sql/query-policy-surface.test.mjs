import test from 'node:test'
import assert from 'node:assert/strict'
import * as queryPolicy from '../../../../src/host/query-policy.mjs'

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
