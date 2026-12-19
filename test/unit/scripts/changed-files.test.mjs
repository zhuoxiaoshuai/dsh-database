import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { parseChangedFiles, collectChangedFiles } from '../../../scripts/lib/changed-files.mjs'

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

test('changed-files parser trims blank lines and collapses duplicate entries', () => {
  assert.deepEqual(parseChangedFiles('src/a.ts\r\n\r\nscripts/b.mjs\n'), ['src/a.ts', 'scripts/b.mjs'])
  assert.deepEqual(parseChangedFiles(''), [])
})

test('explicit CHANGED_FILES is authoritative and de-duplicated', () => {
  assert.deepEqual(collectChangedFiles({ cwd: process.cwd(), env: { CHANGED_FILES: '' } }), [])
  assert.deepEqual(collectChangedFiles({ cwd: process.cwd(), env: { CHANGED_FILES: 'src/a.ts\nsrc/a.ts' } }), ['src/a.ts'])
})

test('DIFF_BASE includes committed, tracked working-tree and untracked changes', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-changed-files-'))
  try {
    git(cwd, 'init', '-q')
    git(cwd, 'config', 'user.email', 'test@example.invalid')
    git(cwd, 'config', 'user.name', 'Changed Files Gate Test')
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
