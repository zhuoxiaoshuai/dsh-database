import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { normalizeFilePath, assertFileTargetAllowed, fileFingerprint } from '../../../src/host/file-target.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-file-target-'))
  const db = join(root, 'app.db')
  const nested = join(root, 'nested')
  mkdirSync(nested)
  writeFileSync(db, 'db')
  writeFileSync(join(nested, 'other.sqlite'), 'db')
  writeFileSync(join(root, 'notes.txt'), 'no')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, db, nested }
}

test('normalizeFilePath resolves relative segments and rejects invalid input', t => {
  const { root, db } = fixture(t)
  assert.equal(normalizeFilePath(join(root, 'nested', '..', 'app.db')), normalizeFilePath(db))
  assert.throws(() => normalizeFilePath(''), /路径/)
  assert.throws(() => normalizeFilePath(`${db}\0`), /路径/)
})

test('assertFileTargetAllowed only accepts files inside the allowed roots', t => {
  const { root, db, nested } = fixture(t)
  assert.equal(assertFileTargetAllowed(db, { roots: [root] }), normalizeFilePath(db))
  assert.equal(assertFileTargetAllowed(join(nested, 'other.sqlite'), { roots: [root] }), normalizeFilePath(join(nested, 'other.sqlite')))
  const outsideRoot = mkdtempSync(join(tmpdir(), 'dsh-file-target-outside-'))
  const outside = join(outsideRoot, 'outside.db')
  writeFileSync(outside, 'db')
  t.after(() => rmSync(outsideRoot, { recursive: true, force: true }))
  assert.throws(() => assertFileTargetAllowed(outside, { roots: [root] }), /目录/)
  assert.throws(() => assertFileTargetAllowed(join(root, '..', 'outside.db'), { roots: [root] }), /目录|路径/)
})

test('unconfigured roots skip the directory check but still enforce extensions', t => {
  const { root, db } = fixture(t)
  assert.equal(assertFileTargetAllowed(db, { roots: [] }), normalizeFilePath(db))
  assert.throws(() => assertFileTargetAllowed(join(root, 'notes.txt'), { roots: [] }), /扩展名/)
})

test('assertFileTargetAllowed enforces the configured extensions', t => {
  const { root, db } = fixture(t)
  assert.throws(() => assertFileTargetAllowed(join(root, 'notes.txt'), { roots: [root] }), /扩展名/)
  assert.equal(assertFileTargetAllowed(db, { roots: [root], extensions: ['.db'] }), normalizeFilePath(db))
  assert.throws(() => assertFileTargetAllowed(db, { roots: [root], extensions: ['.sqlite'] }), /扩展名/)
})

test('fileFingerprint is stable for relative paths and distinct for different files', t => {
  const { root, db, nested } = fixture(t)
  assert.equal(fileFingerprint(db), fileFingerprint(join(root, 'nested', '..', 'app.db')))
  assert.notEqual(fileFingerprint(db), fileFingerprint(join(nested, 'other.sqlite')))
})

test('allowlist rejects a symlink that escapes the root when the platform supports it', t => {
  const { root } = fixture(t)
  const outsideRoot = mkdtempSync(join(tmpdir(), 'dsh-file-target-link-'))
  const outside = join(outsideRoot, 'evil.db')
  writeFileSync(outside, 'db')
  t.after(() => rmSync(outsideRoot, { recursive: true, force: true }))
  const link = join(root, 'link.db')
  let target = link
  try {
    symlinkSync(outside, link, 'file')
  } catch {
    // Windows 普通用户通常不能建文件符号链接，改用目录 junction 覆盖同一逃逸路径。
    try {
      symlinkSync(outsideRoot, join(root, 'link'), 'junction')
      target = join(root, 'link', 'evil.db')
    } catch {
      t.skip('当前平台不允许创建符号链接或 junction')
      return
    }
  }
  assert.throws(() => assertFileTargetAllowed(target, { roots: [root] }), /目录/)
})
