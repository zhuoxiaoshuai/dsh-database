import test from 'node:test'
import assert from 'node:assert/strict'
import { OBJECT_LIST_TAB_ID, ensureHomeTab, listStateFromFocus, patchHomeList, readHomeList } from '../../../src/client/workspace/source/object-list.ts'

test('object list tab is a single workbench-wide tab', () => {
  assert.equal(OBJECT_LIST_TAB_ID, 'object-list')
  const tabs = ensureHomeTab([{ id: 'sql:1' }])
  assert.deepEqual(tabs.map(tab => tab.id), ['sql:1', OBJECT_LIST_TAB_ID])
  assert.equal(tabs[1].kind, 'objects')
})

test('ensureHomeTab returns the same array when the object tab already exists', () => {
  const tabs = [{ id: OBJECT_LIST_TAB_ID, kind: 'objects' }]
  assert.equal(ensureHomeTab(tabs), tabs)
})

test('patchHomeList writes state.lists per connection without appending a duplicate tab', () => {
  const tabs = [
    { id: OBJECT_LIST_TAB_ID, kind: 'objects' },
    { id: 'object:A:app:table:t1', kind: 'object' },
  ]
  const next = patchHomeList(tabs, 'A', { category: 'views', schema: 'app', name: 'v1' })
  assert.deepEqual(next.map(tab => tab.id), [OBJECT_LIST_TAB_ID, 'object:A:app:table:t1'])
  assert.equal(next.filter(tab => tab.id === OBJECT_LIST_TAB_ID).length, 1, '对象页签全工作台只能有一个')
  assert.deepEqual(readHomeList(next, 'A'), { category: 'views', schema: 'app', name: 'v1' })
})

test('patchHomeList keeps each connection list isolated and preserves the other one', () => {
  const first = patchHomeList([], 'A', { category: 'tables', schema: 'app' })
  const second = patchHomeList(first, 'B', { category: 'queries', schema: 'report' })
  assert.equal(second.filter(tab => tab.id === OBJECT_LIST_TAB_ID).length, 1, '写第二个连接不得再建对象页签')
  assert.deepEqual(readHomeList(second, 'A'), { category: 'tables', schema: 'app' })
  assert.deepEqual(readHomeList(second, 'B'), { category: 'queries', schema: 'report' })
})

test('readHomeList returns undefined when the object tab or its connection list is absent', () => {
  assert.equal(readHomeList([], 'A'), undefined)
  assert.equal(readHomeList([{ id: OBJECT_LIST_TAB_ID, kind: 'objects' }], 'A'), undefined)
})

test('listStateFromFocus maps schema and folder clicks to list categories without opening detail', () => {
  assert.deepEqual(listStateFromFocus({ kind: 'schema', schema: 's1' }), { category: 'tables', schema: 's1' })
  assert.deepEqual(listStateFromFocus({ kind: 'folder', schema: 's1', folder: 'view' }), { category: 'views', schema: 's1' })
  assert.deepEqual(listStateFromFocus({ kind: 'table', schema: 's1', table: 't1', objectKind: 'view' }), { category: 'views', schema: 's1', name: 't1' })
  assert.deepEqual(listStateFromFocus({ kind: 'column', schema: 's1', table: 't1', objectKind: 'table' }), { category: 'tables', schema: 's1', name: 't1' })
})
