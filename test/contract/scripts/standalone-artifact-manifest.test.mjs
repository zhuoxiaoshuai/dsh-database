import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { validateStandaloneArtifactManifest, standaloneSourceIdentity } from '../../../scripts/lib/acceptance-gates.mjs'

test('standalone artifact manifest rejects old version, hash, byte count and source fingerprints', () => {
  const source = { head: 'abc', branch: 'main', worktreeSha: 'wt', sourceSha: 'src', sourceFileCount: 2 }
  const artifact = { kind: 'exe', sha256: 'a'.repeat(64), bytes: 10 }
  const manifest = { schemaVersion: 1, plugin: { id: 'database', version: '1.2.3' }, artifact, source }
  assert.deepEqual(validateStandaloneArtifactManifest(manifest, { version: '1.2.3', source, artifact, actualBytes: 10 }), {
    plugin: { id: 'database', version: '1.2.3' }, artifact, source,
  })
  assert.throws(() => validateStandaloneArtifactManifest(manifest, { version: '1.2.4', source, artifact, actualBytes: 10 }), /version/i)
  assert.throws(() => validateStandaloneArtifactManifest(manifest, { version: '1.2.3', source, artifact, actualBytes: 11 }), /byte|hash/i)
  assert.throws(() => validateStandaloneArtifactManifest({ ...manifest, artifact: { ...artifact, sha256: 'b'.repeat(64) } }, { version: '1.2.3', source, artifact, actualBytes: 10 }), /sha|hash/i)
  assert.throws(() => validateStandaloneArtifactManifest(manifest, { version: '1.2.3', source: { ...source, sourceSha: 'old' }, artifact, actualBytes: 10 }), /source|worktree/i)
})

test('standalone source identity includes commit, worktree, and source hashes', () => {
  const repo = fileURLToPath(new URL('../../../', import.meta.url))
  const identity = standaloneSourceIdentity(repo)
  assert.match(identity.head, /^[a-f0-9]{40}$/)
  assert.equal(typeof identity.branch, 'string')
  assert.match(identity.worktreeSha, /^[a-f0-9]{64}$/)
  assert.match(identity.sourceSha, /^[a-f0-9]{64}$/)
  assert.ok(identity.sourceFileCount > 0)
})
