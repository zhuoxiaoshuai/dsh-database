import test from 'node:test'
import assert from 'node:assert/strict'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { homeFromModuleUrl, resolveDshHome } from '../../../src/host/dsh-home.ts'
import { resolvePluginTarball } from '../../../src/launch.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'

function moduleUrlUnderHome(home, segments) {
  return pathToFileURL(join(home, 'profiles', 'web', 'node_modules', 'dsh-db-suite', 'lib', ...segments)).href
}

test('resolveDshHome prefers $DSH_HOME and expands tilde', () => {
  assert.equal(resolveDshHome({ DSH_HOME: join(tmpdir(), 'custom-home') }, 'file:///nowhere/index.js'), join(tmpdir(), 'custom-home'))
  assert.equal(resolveDshHome({ DSH_HOME: '~/dsh-alt' }, 'file:///nowhere/index.js'), join(homedir(), 'dsh-alt'))
})

test('resolveDshHome derives the host home from the installed profile path', () => {
  const home = join(tmpdir(), 'host-home')
  const url = moduleUrlUnderHome(home, ['index.js'])
  assert.equal(homeFromModuleUrl(url), home)
  assert.equal(resolveDshHome({ APPDATA: join(tmpdir(), 'appdata') }, url), home)
})

test('resolveDshHome falls back to ~/.dsh outside a profile', () => {
  const url = pathToFileURL(join(tmpdir(), 'plain-src', 'dsh-home.js')).href
  assert.equal(homeFromModuleUrl(url), undefined)
  assert.equal(resolveDshHome({ APPDATA: join(tmpdir(), 'appdata') }, url), join(homedir(), '.dsh'))
})

test('homeFromModuleUrl ignores unparsable urls', () => {
  assert.equal(homeFromModuleUrl('not-a-file-url'), undefined)
})

test('resolvePluginTarball picks the newest version, not directory order', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-tgz-'))
  try {
    // 故意按旧→新创建；NTFS 目录序会让 find() 恒选最旧。
    for (const v of [351, 352, 353, 354, 355]) writeFileSync(join(dir, `dsh-db-suite-0.1.0-alpha.12.${v}.tgz`), 'x')
    writeFileSync(join(dir, 'unrelated.tgz'), 'x')
    const picked = resolvePluginTarball({}, [dir])
    assert.equal(picked, join(dir, 'dsh-db-suite-0.1.0-alpha.12.355.tgz'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('resolvePluginTarball honors explicit env override', () => {
  assert.equal(resolvePluginTarball({ DSH_DATABASE_TGZ: '/x/custom.tgz' }, []), '/x/custom.tgz')
})

test('tarball resolution uses semver prerelease ordering across all directories', t => {
  const first = temporaryDirectory(t, 'tarball-first-')
  const second = temporaryDirectory(t, 'tarball-second-')
  writeFileSync(join(first, 'dsh-db-suite-1.0.0.tgz'), '')
  writeFileSync(join(first, 'dsh-db-suite-2.0.0-alpha.tgz'), '')
  writeFileSync(join(second, 'dsh-db-suite-2.0.0.tgz'), '')
  writeFileSync(join(second, 'dsh-db-suite-99.invalid.tgz'), '')
  assert.equal(resolvePluginTarball({}, [first, second]), join(second, 'dsh-db-suite-2.0.0.tgz'))
  writeFileSync(join(second, 'dsh-db-suite-3.0.0-beta.2.tgz'), '')
  writeFileSync(join(second, 'dsh-db-suite-3.0.0-beta.10.tgz'), '')
  assert.equal(resolvePluginTarball({}, [first, second]), join(second, 'dsh-db-suite-3.0.0-beta.10.tgz'))
  writeFileSync(join(first, 'dsh-db-suite-4.0.0.tgz'), '')
  writeFileSync(join(second, 'dsh-db-suite-4.0.0.tgz'), '')
  assert.equal(resolvePluginTarball({}, [first, second]), join(first, 'dsh-db-suite-4.0.0.tgz'))
})
