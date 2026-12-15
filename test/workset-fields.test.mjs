import test from 'node:test'
import assert from 'node:assert/strict'
import { WORKSET_FIELDS } from '../src/index.ts'

test('database workset fields map to real tool arguments', () => {
  const byKey = new Map(WORKSET_FIELDS.map(field => [field.key, field]))
  assert.deepEqual([...byKey.keys()], ['schema', 'limit', 'publish', 'brief'])
  assert.equal(byKey.get('schema')?.arg, 'schema')
  assert.deepEqual(byKey.get('schema')?.tools, ['database_catalog', 'database_execute_sql'])
  assert.equal(byKey.get('limit')?.type, 'number')
  assert.equal(byKey.get('limit')?.default, 200)
  assert.equal(byKey.get('publish')?.type, 'select')
  assert.deepEqual(byKey.get('publish')?.options?.map(option => option.value), ['workbench', 'model'])
  assert.equal(byKey.get('brief')?.type, 'switch')
  assert.equal(byKey.get('brief')?.default, true)
})
