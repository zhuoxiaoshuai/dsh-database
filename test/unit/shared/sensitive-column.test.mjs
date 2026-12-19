import test from 'node:test'
import assert from 'node:assert/strict'
import { isSensitiveColumnName } from '../../../src/shared/sensitive-column.ts'

const CASES = [
  { name: 'password', sensitive: true },
  { name: 'user_password', sensitive: true },
  { name: 'userPassword', sensitive: true },
  { name: 'api-key', sensitive: true },
  { name: 'sessionKey', sensitive: true },
  { name: 'Authorization', sensitive: true },
  { name: 'username', sensitive: false },
  { name: 'createdAt', sensitive: false },
  { name: 'author', sensitive: false },
  { name: 'passwordless', sensitive: false },
]

for (const { name, sensitive } of CASES) {
  test(`sensitive column rule treats ${name} as ${sensitive ? 'sensitive' : 'ordinary'}`, () => {
    assert.equal(isSensitiveColumnName(name), sensitive)
  })
}

test('sensitive column rule keeps caller-side trim semantics unchanged', () => {
  assert.equal(isSensitiveColumnName('  userPassword  '), true)
  assert.equal(isSensitiveColumnName('  username  '), false)
})
