/**
 * L4 结构守卫：验收入口脚本的装配不变量。
 *
 * 这些用例钉死入口层（region 汇总/退出码、模块 runner 夹具 DOM 自检、UI 闸门
 * 运行时诊断归因）的源码装配结构：属于守卫层静态核对，允许读取 scripts/ 源码文本。
 * 行为判定函数（如 `missingFixtureDom`）的合成输入测试在 `test/unit/scripts/`；
 * 本守卫不重复做行为断言，只保证入口把判定结果真正接进汇总与退出码。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve, dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const scriptsRoot = resolve(here, '../../scripts')
const read = rel => readFileSync(join(scriptsRoot, rel), 'utf8')

test('region verdict distinguishes FAIL, PASS, and N/A instead of collapsing N/A to PASS', () => {
  for (const path of ['region-ga08-09/measure-ga08.mjs', 'region-ga08-09/measure-ga09.mjs']) {
    const source = read(path)
    assert.doesNotMatch(
      source,
      /some\(section => section\.verdict === 'FAIL'\) \? 'FAIL' : 'PASS'/,
      `${path} 仍把零检查/全 N/A 汇总成 PASS`,
    )
    assert.match(source, /regionVerdict:[\s\S]*?'FAIL'[\s\S]*?'PASS'[\s\S]*?'N\/A'/, `${path} 区域判定必须含 N/A 分支`)
  }
})

test('region index exit code blocks N/A verdicts and runtime page errors', () => {
  const source = read('region-ga08-09/index.mjs')
  assert.match(source, /row\.verdict !== 'PASS'/, '退出码必须把 N/A 也算作不通过')
  assert.doesNotMatch(source, /summary\.some\(row => row\.verdict === 'FAIL'\) \? 1 : 0/, '退出码仍只看 FAIL，N/A 会假绿退出 0')
  assert.match(source, /pageErrorCount/, '汇总必须携带页面异常计数')
  assert.match(source, /runtimeFailed/, '退出码必须纳入页面运行时异常')
})

test('other region entries do not treat only FAIL as blocking', () => {
  for (const path of ['region-ga04-05/index.mjs', 'region-ga10-11/index.mjs', 'region-ga12-13/index.mjs']) {
    const source = read(path)
    assert.doesNotMatch(
      source,
      /regionVerdict === 'FAIL'\) process\.exitCode = 1/,
      `${path} 只有 FAIL 才阻断，N/A 会退出 0`,
    )
  }
})

test('module runner consumes the fixtureDom selector list instead of ignoring it', () => {
  const source = read('verify-modules/_runner.mjs')
  assert.match(source, /missingFixtureDom\(page, spec\.fixtureDom\)/, 'runner 必须校验 spec.fixtureDom')
  assert.match(source, /export async function missingFixtureDom/, '必须导出夹具 DOM 自检函数')
  assert.match(source, /夹具缺少必需节点/, '缺节点必须给出明确原因')
  assert.match(source, /missingDom\.length/, '缺节点必须阻断')
})

test('UI gate separates pageerror and approved console noise when collecting runtime diagnostics', () => {
  const source = read('ui-region-gate.mjs')
  assert.match(source, /kind: 'pageerror'/, '必须区分 pageerror 来源')
  assert.match(source, /kind: 'console\.error'/, '必须区分 console.error 来源')
  assert.match(source, /isApprovedConsoleNoise/, '必须走显式白名单判定')
  assert.match(source, /runtimeFailureItems\(runtimeDiagnostics/, '必须把运行时诊断转成失败项')
  assert.match(source, /const failed = results\.filter/, '失败集合必须包含运行时失败项')
  assert.match(source, /process\.exitCode = 1/, '退出码必须由失败项决定')
})

test('UI gate pushes runtime failures into result rows with locatable ids', () => {
  const source = read('ui-region-gate.mjs')
  assert.match(
    source,
    /for \(const item of runtimeFailures\)[\s\S]*?results\.push\(/,
    '运行时失败项必须被推入 results',
  )
  assert.match(source, /const runtimeFailures = runtimeFailureItems\(/, '必须先算出运行时失败项')
  const ids = [...source.matchAll(/id:\s*item\.id/g)].length
  assert.ok(ids > 0, '运行时失败项必须带可定位的 id')
})

test('region entry exit code counts page runtime errors', () => {
  const expectations = [
    { path: 'region-ga04-05/index.mjs', pattern: /exitCode = 1/ },
    { path: 'region-ga06-07/index.mjs', pattern: /exitCode = failed \|\| runtimeErrors > 0 \? 1 : 0/ },
    { path: 'region-ga08-09/index.mjs', pattern: /exitCode = regionFailed \|\| runtimeFailed \? 1 : 0/ },
  ]
  for (const { path, pattern } of expectations) {
    const source = read(path)
    assert.match(source, /pageError/, `${path} 必须读取页面运行时错误`)
    assert.match(source, pattern, `${path} 页面运行时错误必须进入退出码`)
  }
})
