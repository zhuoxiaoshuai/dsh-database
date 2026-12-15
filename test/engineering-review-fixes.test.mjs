import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { EXPECTED_NODE_ENGINES } from '../scripts/lib/package-policy.mjs'
import { collectChangedFiles, parseChangedFiles } from '../scripts/lib/changed-files.mjs'
import { selectChecks } from '../scripts/verify-modules/_runner.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

test('package runtime policy has one canonical expectation', () => {
  assert.equal(EXPECTED_NODE_ENGINES, '>=24')
  assert.equal(pkg.engines.node, EXPECTED_NODE_ENGINES)
  const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'))
  assert.equal(lock.packages[''].engines.node, EXPECTED_NODE_ENGINES)
  const closure = readFileSync(join(ROOT, 'scripts/package-closure.mjs'), 'utf8')
  assert.match(closure, /import \{ EXPECTED_NODE_ENGINES \} from '\.\/lib\/package-policy\.mjs'/)
  assert.doesNotMatch(closure, /engines\.node, '>=24'/)
})

test('package scripts keep verify:modules canonical and map globs non-duplicative', () => {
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

test('changed-files parser and explicit CI input are deterministic', () => {
  assert.deepEqual(parseChangedFiles('src/a.ts\r\n\r\nscripts/b.mjs\n'), ['src/a.ts', 'scripts/b.mjs'])
  assert.deepEqual(collectChangedFiles({ cwd: ROOT, env: { CHANGED_FILES: '' } }), [])
  assert.deepEqual(collectChangedFiles({ cwd: ROOT, env: { CHANGED_FILES: 'src/a.ts\nsrc/a.ts' } }), ['src/a.ts'])
})

test('DIFF_BASE includes committed, tracked working-tree, and untracked changes', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-changed-files-'))
  try {
    git(cwd, 'init', '-q')
    git(cwd, 'config', 'user.email', 'test@example.invalid')
    git(cwd, 'config', 'user.name', 'Engineering Gate Test')
    writeFileSync(join(cwd, 'committed.txt'), 'base\n')
    git(cwd, 'add', '.')
    git(cwd, 'commit', '-qm', 'base')
    const base = git(cwd, 'rev-parse', 'HEAD')
    writeFileSync(join(cwd, 'committed.txt'), 'changed\n')
    writeFileSync(join(cwd, 'tracked.txt'), 'new\n')
    git(cwd, 'add', '.')
    git(cwd, 'commit', '-qm', 'change')
    writeFileSync(join(cwd, 'tracked.txt'), 'working tree\n')
    writeFileSync(join(cwd, 'untracked.txt'), 'untracked\n')
    assert.deepEqual(collectChangedFiles({ cwd, env: { DIFF_BASE: base } }), [
      'committed.txt', 'tracked.txt', 'untracked.txt',
    ])
    assert.deepEqual(collectChangedFiles({ cwd, env: {} }), ['tracked.txt', 'untracked.txt'])
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('normal module runs skip migration-only checks while explicit selection preserves them', () => {
  const checks = [
    { id: 'steady', migrationOnly: false },
    { id: 'migration', migrationOnly: true },
  ]
  assert.deepEqual(selectChecks(checks).map((check) => check.id), ['steady', 'migration'])
  assert.deepEqual(selectChecks(checks, { skipMigration: true }).map((check) => check.id), ['steady'])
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
