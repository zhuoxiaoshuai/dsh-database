/**
 * L4 结构守卫：包清单脚本、引擎策略、CI 改动集基线与 CSS 生成链的打包/发布闸门。
 *
 * 这些用例覆盖：策略期望与脚本/清单属结构性
 * 不变量，守卫层允许读取 package.json、lockfile、CI 工作流与 scripts/ 源码做静态校验。
 * 故障注入：改动 verify:modules 命令、把引擎版本写死在 closure 脚本、或让 CSS 检查
 * 改写生成物，对应用例即报红。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { EXPECTED_NODE_ENGINES } from '../../scripts/lib/package-policy.mjs'

const ROOT = resolve(import.meta.dirname, '../..')
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

test('package runtime policy has one canonical engine expectation', () => {
  assert.equal(EXPECTED_NODE_ENGINES, '>=24')
  assert.equal(pkg.engines.node, EXPECTED_NODE_ENGINES)
  const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'))
  assert.equal(lock.packages[''].engines.node, EXPECTED_NODE_ENGINES)
  const closure = readFileSync(join(ROOT, 'scripts/package-closure.mjs'), 'utf8')
  assert.match(closure, /import \{ EXPECTED_NODE_ENGINES \} from '\.\/lib\/package-policy\.mjs'/)
  assert.doesNotMatch(closure, /engines\.node, '>=24'/)
})

test('package scripts keep verify:modules canonical and map generated maps non-duplicative', () => {
  assert.equal(pkg.scripts['verify:modules'], 'node scripts/verify-modules/_runner.mjs --all --skip-migration')
  assert.equal(pkg.scripts['verify:all'], 'npm run verify:modules')
  assert.ok(pkg.files.includes('lib/**/*.js.map'))
  assert.ok(!pkg.files.includes('lib/index.js.map'))
  assert.ok(!pkg.files.includes('lib/client.js.map'))
})

test('CI gives changed-files a real diff base and rechecks generated CSS artifacts', () => {
  const workflow = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8')
  assert.match(workflow, /DIFF_BASE:.*pull_request\.base\.sha.*github\.event\.before/)
  assert.match(workflow, /git diff --exit-code -- src\/client\/style\.css src\/client\/style-css\.ts src\/client\/theme\.css/)
  assert.match(workflow, /4\.2\.0-alpha\.1/)
})

test('CSS check is read-only and works without native TypeScript stripping', () => {
  const stylePath = join(ROOT, 'src/client/style.css')
  const before = readFileSync(stylePath, 'utf8')
  const noStripTypes = process.allowedNodeEnvironmentFlags.has('--no-experimental-strip-types')
  const result = spawnSync(process.execPath, [
    ...(noStripTypes ? ['--no-experimental-strip-types'] : []),
    'scripts/gen-database-css.cjs', '--check',
  ], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.equal(readFileSync(stylePath, 'utf8'), before)
})

import './acceptance-entry-invariants.guard.mjs'
