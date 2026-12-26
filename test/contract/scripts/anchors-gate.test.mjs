import test from 'node:test'
import assert from 'node:assert/strict'
import { anchorsBlockingRows, kafkaAuthorizationDenial, mutationEvidenceFingerprint, mutationEvidenceMatches, extractNacosVersion, expandPackageFiles, standaloneRuntimeFingerprint, validateStandaloneRuntimeManifest } from '../../../scripts/lib/acceptance-gates.mjs'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// ---- anchors-gate.test.mjs ----
{
test('anchors strict gate rejects every non-OK live status', () => {
  const rows = ['OK', 'DRIFT', 'MISMATCH', 'NO-FRAGMENT', 'FILE-MISSING', 'ARCHIVED'].map(status => ({ status }))
  assert.deepEqual(anchorsBlockingRows(rows).map(row => row.status), ['DRIFT', 'MISMATCH', 'NO-FRAGMENT', 'FILE-MISSING'])
  assert.deepEqual(anchorsBlockingRows([{ status: 'OK' }, { status: 'ARCHIVED' }]), [])
})
}

// ---- kafka-authorization.test.mjs ----
{
test('Kafka ACL negative only accepts explicit authorization categories', async () => {
  for (const code of ['AUTHORIZATION_FAILED', 'TOPIC_AUTHORIZATION_FAILED', 'GROUP_AUTHORIZATION_FAILED']) {
    assert.equal(await kafkaAuthorizationDenial({ error: { code } }, code.startsWith('GROUP') ? 'group' : 'topic'), true, code)
    assert.equal(await kafkaAuthorizationDenial(Promise.reject(Object.assign(new Error('denied'), { code })), code.startsWith('GROUP') ? 'group' : 'topic'), true, code)
  }
  assert.equal(await kafkaAuthorizationDenial({ error: { code: 'GROUP_AUTHORIZATION_FAILED' } }, 'topic'), false)
  assert.equal(await kafkaAuthorizationDenial({ error: { code: 'TOPIC_AUTHORIZATION_FAILED' } }, 'group'), false)
  for (const result of [
    { reason: 'error', messages: [] },
    { reason: 'error', error: { code: 'ECONNRESET' } },
    { reason: 'error', error: { name: 'RequestTimeoutError' } },
    { reason: 'error', error: { category: 'authentication' } },
    { messages: [], complete: true, reason: 'high' },
    { messages: [{ value: { text: 'ok' } }] },
  ]) assert.equal(await kafkaAuthorizationDenial(result, 'topic'), false)
  assert.equal(await kafkaAuthorizationDenial(Object.assign(new Error('bad password'), { code: 'SASL_AUTHENTICATION_FAILED' }), 'group'), false)
})
}

// ---- mutation-ledger.test.mjs ----
{
test('mutation ledger binds replacement and assertion/dependency fingerprints', () => {
  const check = { id: 'x', expected: 'old', mutate: { file: 'a.mjs', find: 'needle', replace: 'broken' }, run() { return true } }
  const fingerprint = mutationEvidenceFingerprint(check, 'source-1')
  const entry = { file: 'a.mjs', find: 'needle', replace: 'broken', specSha: fingerprint.specSha, assertionSha: fingerprint.assertionSha, sourceTreeSha: 'source-1' }
  assert.equal(mutationEvidenceMatches(entry, check, 'source-1', 'needle'), true)
  assert.equal(mutationEvidenceMatches(entry, { ...check, mutate: { ...check.mutate, replace: 'other' } }, 'source-1', 'needle'), false)
  assert.equal(mutationEvidenceMatches(entry, { ...check, expected: 'new' }, 'source-1', 'needle'), false)
  assert.equal(mutationEvidenceMatches(entry, { ...check, run() { return false } }, 'source-1', 'needle'), false)
  assert.equal(mutationEvidenceMatches(entry, check, 'source-2', 'needle'), false)
  assert.equal(mutationEvidenceMatches(entry, check, 'source-1', 'gone'), false)
  assert.equal(mutationEvidenceMatches({ ...entry, specSha: undefined }, check, 'source-1', 'needle'), false)
})
}

// ---- nacos-version.test.mjs ----
{
test('Nacos server version must be an exact 2.4.3 string', () => {
  assert.equal(extractNacosVersion({ version: '2.4.3' }), '2.4.3')
  assert.equal(extractNacosVersion('{"version":"2.4.3"}'), '2.4.3')
  assert.throws(() => extractNacosVersion({ version: '2.4.2' }), /2\.4\.3/)
  assert.throws(() => extractNacosVersion({ version: '2.4.30' }), /2\.4\.3/)
  assert.throws(() => extractNacosVersion({}), /version/i)
})
}

// ---- package-files-expansion.test.mjs ----
{
test('package files expand built-in globs and directories with relative paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-packlist-'))
  try {
    await mkdir(join(root, 'lib/deep/nested'), { recursive: true })
    await mkdir(join(root, 'lib/preview'), { recursive: true })
    await writeFile(join(root, 'lib/a.js.map'), 'map')
    await writeFile(join(root, 'lib/deep/nested/b.js.map'), 'deep')
    await writeFile(join(root, 'lib/preview/index.html'), 'preview')
    await writeFile(join(root, 'package.json'), '{}')
    assert.deepEqual(await expandPackageFiles(root, ['lib/**/*.js.map', 'lib/preview', 'missing/**/*.map']), [
      'lib/a.js.map', 'lib/deep/nested/b.js.map', 'lib/preview/index.html',
    ])
    assert.deepEqual(await expandPackageFiles(root, ['lib/**/*.mjs.map']), [])
    await assert.rejects(expandPackageFiles(root, ['../outside']), /relative|escape/i)
  } finally { await rm(root, { recursive: true, force: true }) }
})
}

// ---- standalone-runtime-manifest.test.mjs ----
{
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
}
