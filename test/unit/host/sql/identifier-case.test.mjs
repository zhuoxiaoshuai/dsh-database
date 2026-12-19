import test from 'node:test'
import assert from 'node:assert/strict'
import { foldIdentifier, unquoteIdentifier } from '../../../../src/shared/identifier-case.mjs'

test('foldIdentifier applies the declared case policy to unquoted identifiers', () => {
  assert.equal(foldIdentifier('upper', 'id'), 'ID')
  assert.equal(foldIdentifier('lower', 'ID'), 'id')
  assert.equal(foldIdentifier('preserve', 'Id'), 'Id')
})

test('foldIdentifier preserves quoted identifiers and removes their quotes', () => {
  assert.equal(foldIdentifier('upper', '"Id"'), 'Id')
  assert.equal(foldIdentifier('lower', '`Id`'), 'Id')
  assert.equal(foldIdentifier('upper', '[Id]'), 'Id')
})

test('unquoteIdentifier unwraps double quotes, backticks and brackets', () => {
  assert.equal(unquoteIdentifier('"a""b"'), 'a"b')
  assert.equal(unquoteIdentifier('`a``b`'), 'a`b')
  assert.equal(unquoteIdentifier('[a]]b]'), 'a]b')
})

test('lower policy is explicit so a PostgreSQL-like provider will not be judged uneditable', () => {
  assert.equal(foldIdentifier('lower', 'USER_ID'), 'user_id')
  assert.equal(foldIdentifier('upper', 'user_id'), 'USER_ID')
})
