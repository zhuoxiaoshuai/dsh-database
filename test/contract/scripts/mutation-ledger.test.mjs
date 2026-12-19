import test from 'node:test'
import assert from 'node:assert/strict'
import { mutationEvidenceFingerprint, mutationEvidenceMatches } from '../../../scripts/lib/acceptance-gates.mjs'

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
