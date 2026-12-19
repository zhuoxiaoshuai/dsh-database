import test from 'node:test'
import assert from 'node:assert/strict'
import { extractNacosVersion } from '../../../scripts/lib/acceptance-gates.mjs'

test('Nacos server version must be an exact 2.4.3 string', () => {
  assert.equal(extractNacosVersion({ version: '2.4.3' }), '2.4.3')
  assert.equal(extractNacosVersion('{"version":"2.4.3"}'), '2.4.3')
  assert.throws(() => extractNacosVersion({ version: '2.4.2' }), /2\.4\.3/)
  assert.throws(() => extractNacosVersion({ version: '2.4.30' }), /2\.4\.3/)
  assert.throws(() => extractNacosVersion({}), /version/i)
})
