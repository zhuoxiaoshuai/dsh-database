// 门禁自检：合成文本必须能证明 check-doc-truth 会红、也会绿，避免「永远通过」的假门禁。
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluateReadmes } from '../scripts/check-doc-truth.mjs'

const limits = await import('../src/shared/limits.mjs')

const LINK = '\n详见 [能力矩阵](docs/能力矩阵.md)。\n'
const goodZh = `默认返回 500 行，上限是 500 行或 1 MiB。最多执行 8 条语句，每条最多 500 行。${LINK}`
const goodEn = `with 500 rows by default and a cap of 500 rows or 1 MiB. runs up to 8 statements, 500 rows each.${LINK}`

const run = (zh, en) => evaluateReadmes([
  { name: 'README.zh.md', text: zh, language: 'zh' },
  { name: 'README.md', text: en, language: 'en' },
], limits)

test('一致的文档通过', () => {
  const { failures, assertions } = run(goodZh, goodEn)
  assert.deepEqual(failures, [])
  assert.equal(assertions, 8)
})

test('默认行数与语句行数不一致时报错，并定位到行', () => {
  const bad = goodZh.replace('默认返回 500 行', '默认返回 100 行').replace('每条最多 500 行', '每条最多 100 行')
  const { failures } = run(bad, goodEn)
  assert.equal(failures.length, 2)
  assert.match(failures[0], /README\.zh\.md:1 默认返回行数 写的是 100，代码是 500/)
  assert.match(failures[1], /AI 单语句行数 写的是 100，代码是 500/)
})

test('写死版本号或下载链接被拒绝', () => {
  const bad = `${goodZh}\ndsh plugin add ./dsh-database-0.1.0-alpha.12.431.tgz\nhttps://example.test/releases/download/v0.1.0-alpha.12.15/dsh-database.tgz\n`
  const { failures } = run(bad, goodEn)
  assert.equal(failures.length, 2)
  assert.match(failures[0], /安装包文件名写死了具体版本/)
  assert.match(failures[1], /下载链接写死了具体版本/)
})

test('缺少能力矩阵链接会失败', () => {
  const { failures } = run('默认返回 500 行，上限是 500 行或 1 MiB。最多执行 8 条语句，每条最多 500 行。', goodEn)
  assert.equal(failures.length, 1)
  assert.match(failures[0], /缺少 docs\/能力矩阵\.md 链接/)
})

test('英文文档缺断言点会失败，不会被静默跳过', () => {
  const { failures } = run(goodZh, `${LINK}`)
  assert.equal(failures.length, 4)
  for (const failure of failures) assert.match(failure, /未找到/)
})
