import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

/**
 * `src/host/shared/*.mjs` 是 raw copy 解析路径下的门面：worker 与 host 的模块图
 * 各自解析，门面必须与 `src/shared/<name>.mjs` 的导出集合完全一致。
 *
 * 2026-12-05：`limits.mjs` 新增 `QUERY_RESULT_BUDGET_BYTES` 时漏改门面，
 * `host/query.mjs` 在运行期直接 SyntaxError（不是类型错误，是模块解析失败）。
 * 这条用例把「门面漏一个导出」变成测试期失败，而不是等到某个 worker 起不来。
 */
test('host shared facades mirror the shared module export sets', async () => {
  const facadeDirectory = path.resolve('src/host/shared')
  const sharedDirectory = path.resolve('src/shared')
  const names = (await readdir(facadeDirectory)).filter(name => name.endsWith('.mjs'))
  assert.ok(names.length > 0, 'expected at least one host shared facade')
  for (const name of names) {
    const facade = await import(pathToFileURL(path.join(facadeDirectory, name)).href)
    const source = await import(pathToFileURL(path.join(sharedDirectory, name)).href)
    const facadeKeys = Object.keys(facade).sort()
    const sourceKeys = Object.keys(source).sort()
    assert.deepEqual(facadeKeys, sourceKeys, `src/host/shared/${name} 与 src/shared/${name} 的导出集合不一致`)
  }
})
