import test from 'node:test'
import assert from 'node:assert/strict'
import {
  checkState,
  collectTreeIds,
  normalizeTreeSelection,
  toggleIds,
  toggleTreeSelection,
  treeSelectionStates,
} from '../../../src/client/selection-model.ts'

function sampleTree() {
  return [
    {
      id: 'folder:prod',
      children: [
        { id: 'connection:orders' },
        {
          id: 'folder:finance',
          children: [
            { id: 'connection:ledger' },
            { id: 'connection:report' },
          ],
        },
        { id: 'connection:audit' },
      ],
    },
    { id: 'connection:solo' },
  ]
}

test('checkState derives unchecked, mixed and checked from selectable counts', () => {
  assert.equal(checkState(0, 3), 'unchecked')
  assert.equal(checkState(2, 3), 'mixed')
  assert.equal(checkState(3, 3), 'checked')
  assert.equal(checkState(0, 0), 'unchecked')
  assert.equal(checkState(2, 0), 'unchecked')
})

test('toggleIds adds or removes ids without mutating the original set', () => {
  const original = new Set(['a'])
  const added = toggleIds(original, ['b', 'c'], true)
  const removed = toggleIds(added, ['a', 'c'], false)
  assert.deepEqual([...original], ['a'])
  assert.deepEqual([...added], ['a', 'b', 'c'])
  assert.deepEqual([...removed], ['b'])
})

test('toggleTreeSelection on an unchecked folder selects its whole subtree and leaves ancestors mixed', () => {
  const roots = sampleTree()
  const next = toggleTreeSelection(new Set(), roots, 'folder:finance')
  assert.deepEqual([...next].sort(), [
    'connection:ledger',
    'connection:report',
    'folder:finance',
  ].sort())
  const states = treeSelectionStates(next, roots)
  assert.equal(states.get('folder:finance'), 'checked')
  assert.equal(states.get('folder:prod'), 'mixed')
  assert.equal(states.get('connection:orders'), 'unchecked')
})

test('unchecking one child removes its ancestors from the selection and marks them mixed', () => {
  const roots = sampleTree()
  const all = new Set(collectTreeIds(roots))
  const next = toggleTreeSelection(all, roots, 'connection:report')
  assert.equal(next.has('connection:report'), false)
  assert.equal(next.has('folder:finance'), false)
  assert.equal(next.has('folder:prod'), false)
  assert.equal(next.has('connection:ledger'), true)
  assert.equal(next.has('connection:orders'), true)
  const states = treeSelectionStates(next, roots)
  assert.equal(states.get('folder:finance'), 'mixed')
  assert.equal(states.get('folder:prod'), 'mixed')
  assert.equal(states.get('connection:report'), 'unchecked')
  assert.equal(states.get('connection:solo'), 'checked')
})

test('checking the last missing child restores every ancestor to checked', () => {
  const roots = sampleTree()
  const all = new Set(collectTreeIds(roots))
  const withoutReport = toggleTreeSelection(all, roots, 'connection:report')
  const restored = toggleTreeSelection(withoutReport, roots, 'connection:report')
  assert.deepEqual([...restored].sort(), [...all].sort())
  const states = treeSelectionStates(restored, roots)
  assert.equal(states.get('folder:finance'), 'checked')
  assert.equal(states.get('folder:prod'), 'checked')
})

test('clicking a mixed folder selects its full subtree while a checked folder clears it', () => {
  const roots = sampleTree()
  const partial = new Set(['connection:ledger', 'connection:report', 'folder:finance'])
  const selected = toggleTreeSelection(partial, roots, 'folder:prod')
  assert.equal(selected.has('connection:orders'), true)
  assert.equal(selected.has('connection:audit'), true)
  assert.equal(selected.has('folder:prod'), true)
  assert.equal(selected.has('connection:solo'), false)
  const cleared = toggleTreeSelection(selected, roots, 'folder:finance')
  assert.equal(cleared.has('connection:ledger'), false)
  assert.equal(cleared.has('connection:report'), false)
  assert.equal(cleared.has('folder:finance'), false)
  assert.equal(cleared.has('folder:prod'), false)
  assert.equal(treeSelectionStates(cleared, roots).get('folder:prod'), 'mixed')
})

test('normalizeTreeSelection drops stale ids and keeps parent membership derived from descendants', () => {
  const roots = sampleTree()
  const normalized = normalizeTreeSelection(new Set(['folder:prod', 'connection:ledger', 'connection:deleted']), roots)
  assert.deepEqual([...normalized], ['connection:ledger'])
  assert.equal(treeSelectionStates(normalized, roots).get('folder:finance'), 'mixed')
})

test('collectTreeIds walks folders before their descendants in outline order', () => {
  assert.deepEqual(collectTreeIds(sampleTree()), [
    'folder:prod',
    'connection:orders',
    'folder:finance',
    'connection:ledger',
    'connection:report',
    'connection:audit',
    'connection:solo',
  ])
})