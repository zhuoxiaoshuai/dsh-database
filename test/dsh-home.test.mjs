import assert from 'node:assert/strict'
import test from 'node:test'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { homeFromModuleUrl, resolveDshHome } from '../src/host/dsh-home.ts'

function moduleUrlUnderHome(home, segments) {
  return pathToFileURL(join(home, 'profiles', 'web', 'node_modules', 'dsh-database', 'lib', ...segments)).href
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
