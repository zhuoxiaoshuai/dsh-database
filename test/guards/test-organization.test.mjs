import test, { describe } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import {
  compareBaseline,
  checkEnvWrite,
  checkEsbuildImport,
  checkFileName,
  checkSourceTextAssertions,
  checkTitles,
  checkTopLevel,
  collectViolations,
  violationKeys,
} from '../support/organization-rules.mjs'

describe('organization rules: synthetic samples prove red and green', () => {
  test('top-level: flat test files and legacy helpers directory are rejected', () => {
    assert.deepEqual(checkTopLevel(['unit', 'contract', 'guards', 'integration', 'support', 'fixtures']), [])
    const red = checkTopLevel(['stale-flat.test.mjs', 'helpers'])
    assert.deepEqual(red.map(item => item.rule), ['R1', 'R1'])
    assert.deepEqual(red.map(item => item.path), ['test/stale-flat.test.mjs', 'test/helpers'])
  })

  test('filename: batch, review and dated names are rejected while subject names pass', () => {
    assert.deepEqual(checkFileName('test/unit/host/dml-plan.test.mjs'), [])
    assert.deepEqual(checkFileName('test/contract/ai-tools/ai-tool-baseline.test.mjs'), [])
    const redNames = [
      'test/unit/host/kafka-repair.test.mjs',
      'test/contract/ai-tools/host-security-review-fixes.test.mjs',
      'test/integration/client/tab-regressions.test.mjs',
      'test/unit/host/review-fix-2026-11-26.test.mjs',
      'test/integration/host/b28-browser-startup-cleanup.test.mjs',
    ]
    for (const name of redNames) {
      assert.equal(checkFileName(name).map(item => item.rule).join(','), 'R2', name)
    }
  })

  test('title: batch ids, priority prefixes, review wording and dates are rejected', () => {
    assert.deepEqual(checkTitles('test/unit/host/sample.test.mjs', "test('dmlPlan: update without where → rejected', () => {})"), [])
    const redSources = [
      "test('B-57 refs stay until deletion', () => {})",
      "test('F3-03 next call is executable', () => {})",
      "test('P0 registration surface matches baseline', () => {})",
      "test('P01 warm once when the same revision is confirmed twice', () => {})",
      "test('G09 worker stays untouched while the plan changes', () => {})",
      "test('A3 workset capability keeps the catalog read once', () => {})",
      "test('review fixes: blank draft is rejected', () => {})",
      "test('2026-12-01 stale snapshot is kept', () => {})",
      'test(`P2 tab insertion prefers active sql`, () => {})',
    ]
    for (const source of redSources) {
      const violations = checkTitles('test/unit/host/sample.test.mjs', source)
      assert.equal(violations.length, 1, source)
      assert.equal(violations[0].rule, 'R3')
    }
  })

  test('source text: reading production source or style literals is rejected, behavior imports pass', () => {
    const redDirect = "const source = readFileSync(new URL('../src/client/index.tsx', import.meta.url), 'utf8')\nassert.match(source, /foo/)"
    assert.equal(checkSourceTextAssertions('test/unit/client/sample.test.mjs', redDirect)[0]?.rule, 'R4')

    const redHelper = "const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')\nconst css = read('../src/client/style.css')"
    assert.equal(checkSourceTextAssertions('test/unit/client/sample.test.mjs', redHelper)[0]?.rule, 'R4')

    const redTaintedDir = "const root = resolve(dirname(fileURLToPath(import.meta.url)), '../src/host/data-sources')\nreadFileSync(resolve(root, file), 'utf8')"
    assert.equal(checkSourceTextAssertions('test/contract/data-sources/sample.test.mjs', redTaintedDir)[0]?.rule, 'R4')

    const greenImport = "import { dmlPlan } from '../../src/host/dml-plan.ts'\nconst disk = readFileSync(join(directory, 'state.json'), 'utf8')"
    assert.deepEqual(checkSourceTextAssertions('test/unit/host/sample.test.mjs', greenImport), [])

    const greenGuard = "const source = readFileSync(new URL('../../src/client/index.tsx', import.meta.url), 'utf8')"
    assert.deepEqual(checkSourceTextAssertions('test/guards/sample.test.mjs', greenGuard), [])
  })

  test('esbuild: importing esbuild is rejected except through the shared tsx harness', () => {
    const source = "import { transform } from " + "'esbuild'"
    assert.equal(checkEsbuildImport('test/integration/client/sample.test.mjs', source)[0]?.rule, 'R5')
    assert.deepEqual(checkEsbuildImport('test/support/tsx-harness.mjs', source), [])
  })

  test('env writes: direct process.env mutation is rejected except through with-env', () => {
    const source = "process.env.DSH_HOME" + " = directory"
    assert.equal(checkEnvWrite('test/unit/host/sample.test.mjs', source)[0]?.rule, 'R6')
    assert.equal(checkEnvWrite('test/integration/host/sample.test.mjs', 'delete ' + 'process.env.DSH_HOME')[0]?.rule, 'R6')
    assert.deepEqual(checkEnvWrite('test/support/with-env.mjs', source), [])
    assert.deepEqual(checkEnvWrite('test/unit/host/sample.test.mjs', "process.env.DSH_HOME"), [])
  })

  test('ratchet: added violations fail and removed violations require shrinking the baseline', () => {
    const current = ['R2:test/a.test.mjs', 'R4:test/b.test.mjs']
    const baseline = ['R2:test/a.test.mjs', 'R4:test/b.test.mjs']
    assert.deepEqual(compareBaseline(current, baseline), { added: [], resolved: [] })
    assert.deepEqual(compareBaseline([...current, 'R6:test/c.test.mjs'], baseline).added, ['R6:test/c.test.mjs'])
    assert.deepEqual(compareBaseline(['R2:test/a.test.mjs'], baseline).resolved, ['R4:test/b.test.mjs'])
  })
})

test('organization: current test tree has no new violations beyond the frozen baseline', () => {
  const repo = resolve(import.meta.dirname, '../..')
  const testRoot = join(repo, 'test')

  const walk = dir => {
    const out = []
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) {
        if (name === 'fixtures') continue
        out.push(...walk(full))
      } else if (/\.(?:test\.mjs|test\.mts|test\.js|mjs|ts|tsx)$/.test(name)) {
        out.push(full)
      }
    }
    return out
  }

  const files = walk(testRoot).map(full => ({
    path: relative(repo, full).replaceAll('\\', '/'),
    source: readFileSync(full, 'utf8'),
  }))
  const currentKeys = violationKeys(collectViolations(files, readdirSync(testRoot)))
  const baselineKeys = JSON.parse(readFileSync(new URL('./organization-baseline.json', import.meta.url), 'utf8'))
  const { added, resolved } = compareBaseline(currentKeys, baselineKeys)

  assert.deepEqual(added, [], `新增违规必须修复，不得加进基线：\n${added.join('\n')}`)
  assert.deepEqual(resolved, [], `以下基线条目已不再违规，请从 organization-baseline.json 移除：\n${resolved.join('\n')}`)
})