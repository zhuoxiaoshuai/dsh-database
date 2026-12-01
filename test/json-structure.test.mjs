import test from 'node:test'
import assert from 'node:assert/strict'
import { parseJsonStructure } from '../src/client/workspace/parts/json-structure.ts'

test('objects and arrays open the structured view', () => {
  assert.deepEqual(parseJsonStructure('{"a":1,"b":[2,3]}'), { a: 1, b: [2, 3] })
  assert.deepEqual(parseJsonStructure('[1,"x",null]'), [1, 'x', null])
})

test('scalars and invalid text stay in the raw view', () => {
  assert.equal(parseJsonStructure('42'), undefined)
  assert.equal(parseJsonStructure('"text"'), undefined)
  assert.equal(parseJsonStructure('null'), undefined)
  assert.equal(parseJsonStructure('not json'), undefined)
  assert.equal(parseJsonStructure(''), undefined)
})

test('values above the parse budget are not attempted', () => {
  const huge = `{"a":"${'x'.repeat(262144)}"}`
  assert.equal(parseJsonStructure(huge), undefined)
})
