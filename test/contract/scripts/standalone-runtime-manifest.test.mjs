import test from 'node:test'
import assert from 'node:assert/strict'
import { standaloneRuntimeFingerprint, validateStandaloneRuntimeManifest } from '../../../scripts/lib/acceptance-gates.mjs'

test('standalone runtime manifest is bound to current lock and platform', () => {
  const pkg = { dependencies: { mysql2: '1', oracledb: '2' } }
  const lock = { version: 'old', packages: { '': { version: 'old', dependencies: pkg.dependencies }, 'node_modules/mysql2': { version: '1' } } }
  const env = { platform: 'win32', arch: 'x64', node: '24' }
  const fingerprint = standaloneRuntimeFingerprint(pkg, lock, env)
  const manifest = { schemaVersion: 1, rulesVersion: 3, fingerprint, platform: 'win32', arch: 'x64', nodeMajor: 24, dependencies: ['mysql2', 'oracledb'] }
  assert.equal(validateStandaloneRuntimeManifest(manifest, pkg, lock, env), true)
  assert.equal(validateStandaloneRuntimeManifest(manifest, pkg, { ...lock, packages: { ...lock.packages, 'node_modules/mysql2': { version: '2' } } }, env), false)
  assert.equal(validateStandaloneRuntimeManifest({ ...manifest, nodeMajor: 25 }, pkg, lock, env), false)
  assert.equal(validateStandaloneRuntimeManifest({ ...manifest, dependencies: ['mysql2'] }, pkg, lock, env), false)
})
