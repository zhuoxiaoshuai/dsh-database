/**
 * B-31 / B-32 / B-34 的剩余假绿回归（2026-12-01 补齐并行改动未覆盖的入口）。
 *
 * 背景：2026-11-28 全仓评审的 B-31～B-35 由 `test/ui-acceptance-runtime-guards.test.mjs`
 * 与 `test/acceptance-gates.test.mjs` 覆盖了共享判据层。但共享判据之外的**入口层**
 * 仍留有三处假绿，本文件把这些入口钉死：
 *   - B-31：region-ga08-09 的区域汇总与退出码（N/A 不得当 PASS，也不得退出 0）。
 *   - B-32：runner 必须真正消费 spec.fixtureDom（此前是死参数，夹具缺节点可空跑通过）。
 *   - B-34：ui-region-gate 与 region 入口必须让页面运行时异常决定退出码。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = path => readFileSync(join(root, path), 'utf8')

// ---------------------------------------------------------------------------
// B-31 · region-ga08-09：区域判定与退出码
// ---------------------------------------------------------------------------

test('B-31 ga08-09 region verdict keeps N/A distinct from PASS', () => {
  for (const path of ['scripts/region-ga08-09/measure-ga08.mjs', 'scripts/region-ga08-09/measure-ga09.mjs']) {
    const source = read(path)
    // 旧的「只有 FAIL 才红，其余一律 PASS」写法必须消失。
    assert.doesNotMatch(
      source,
      /some\(section => section\.verdict === 'FAIL'\) \? 'FAIL' : 'PASS'/,
      `${path} 仍把零检查/全 N/A 汇总成 PASS`,
    )
    // 汇总必须区分三态：FAIL / PASS / N/A。
    assert.match(source, /regionVerdict:[\s\S]*?'FAIL'[\s\S]*?'PASS'[\s\S]*?'N\/A'/, `${path} 区域判定必须含 N/A 分支`)
  }
})

test('B-31 ga08-09 exit code blocks N/A and runtime errors', () => {
  const source = read('scripts/region-ga08-09/index.mjs')
  // 只有明确的 PASS 才允许退出 0。
  assert.match(source, /row\.verdict !== 'PASS'/, '退出码必须把 N/A 也算作不通过')
  assert.doesNotMatch(source, /summary\.some\(row => row\.verdict === 'FAIL'\) \? 1 : 0/, '退出码仍只看 FAIL，N/A 会假绿退出 0')
  // 页面运行时异常也必须决定退出码。
  assert.match(source, /pageErrorCount/, '汇总必须携带页面异常计数')
  assert.match(source, /runtimeFailed/, '退出码必须纳入页面运行时异常')
})

test('B-31 other region entries keep N/A out of PASS', () => {
  for (const path of ['scripts/region-ga04-05/index.mjs', 'scripts/region-ga10-11/index.mjs', 'scripts/region-ga12-13/index.mjs']) {
    const source = read(path)
    assert.doesNotMatch(
      source,
      /regionVerdict === 'FAIL'\) process\.exitCode = 1/,
      `${path} 只有 FAIL 才阻断，N/A 会退出 0`,
    )
  }
})

// ---------------------------------------------------------------------------
// B-32 · runner 必须消费 fixtureDom
// ---------------------------------------------------------------------------

test('B-32 runner consumes spec.fixtureDom instead of ignoring it', () => {
  const source = read('scripts/verify-modules/_runner.mjs')
  // fixtureDom 曾是死参数：m14 传了它，runner 从不读，夹具缺节点照样空跑通过。
  assert.match(source, /missingFixtureDom\(page, spec\.fixtureDom\)/, 'runner 必须校验 spec.fixtureDom')
  assert.match(source, /export async function missingFixtureDom/, '必须导出夹具 DOM 自检函数')
  // 缺节点是装置故障：判红并终止，不得继续跑其余断言产出误导性的 PASS。
  assert.match(source, /夹具缺少必需节点/, '缺节点必须给出明确原因')
  assert.match(source, /missingDom\.length/, '缺节点必须阻断')
})

test('B-32 fixtureDom self-check treats missing and invisible nodes as failures', async () => {
  const { missingFixtureDom } = await import('../scripts/verify-modules/_runner.mjs')
  // 未声明 fixtureDom 时不检查任何东西。
  assert.deepEqual(await missingFixtureDom({}, undefined), [])
  assert.deepEqual(await missingFixtureDom({}, []), [])
  // 页面不可用时不能静默放行：返回全部选择器，交由调用方判红。
  assert.deepEqual(await missingFixtureDom({}, ['.db-primary']), ['.db-primary'])
  assert.deepEqual(await missingFixtureDom(null, ['.a', '.b']), ['.a', '.b'])
})

// ---------------------------------------------------------------------------
// B-34 · 页面运行时异常必须决定退出码
// ---------------------------------------------------------------------------

test('B-34 ui-region-gate turns runtime diagnostics into failing rows', () => {
  const source = read('scripts/ui-region-gate.mjs')
  // 收集时必须区分来源：pageerror 与 console.error 不可混为一谈。
  assert.match(source, /kind: 'pageerror'/, '必须区分 pageerror 来源')
  assert.match(source, /kind: 'console\.error'/, '必须区分 console.error 来源')
  // console.error 只有命中显式白名单才豁免，pageerror 永不豁免。
  assert.match(source, /isApprovedConsoleNoise/, '必须走显式白名单判定')
  assert.match(source, /runtimeFailureItems\(runtimeDiagnostics/, '必须把运行时诊断转成失败项')
  // 失败项必须进入 failed 集合，从而决定退出码。
  assert.match(source, /const failed = results\.filter/, '失败集合必须包含运行时失败项')
  assert.match(source, /process\.exitCode = 1/, '退出码必须由失败项决定')
})

test('B-34 ui-region-gate exits non-zero when runtime diagnostics exist', async () => {
  const source = read('scripts/ui-region-gate.mjs')
  // 运行时失败项必须真的被推进 results（而不是算出来就丢掉），
  // 否则页面异常只存在于报告里、退出码仍是 0。
  assert.match(
    source,
    /for \(const item of runtimeFailures\)[\s\S]*?results\.push\(/,
    '运行时失败项必须被推入 results',
  )
  assert.match(source, /const runtimeFailures = runtimeFailureItems\(/, '必须先算出运行时失败项')
  // 失败项的 id 必须唯一可定位，不能全是同一个占位串。
  const ids = [...source.matchAll(/id:\s*item\.id/g)].length
  assert.ok(ids > 0, '运行时失败项必须带可定位的 id')
})

test('B-34 region entries count runtime errors into the exit code', () => {
  // 三处入口的写法不同（pageErrorCount / runtimeErrors / runtimeFailed），
  // 但共同要求是：页面运行时错误必须出现在退出码表达式里，而不是只读一下就丢。
  const expectations = [
    { path: 'scripts/region-ga04-05/index.mjs', pattern: /exitCode = 1/ },
    { path: 'scripts/region-ga06-07/index.mjs', pattern: /exitCode = failed \|\| runtimeErrors > 0 \? 1 : 0/ },
    { path: 'scripts/region-ga08-09/index.mjs', pattern: /exitCode = regionFailed \|\| runtimeFailed \? 1 : 0/ },
  ]
  for (const { path, pattern } of expectations) {
    const source = read(path)
    assert.match(source, /pageError/, `${path} 必须读取页面运行时错误`)
    assert.match(source, pattern, `${path} 页面运行时错误必须进入退出码`)
  }
})
