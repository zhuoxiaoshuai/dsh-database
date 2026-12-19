import test from 'node:test'
import assert from 'node:assert/strict'
import { EditorSelection, EditorState, Transaction } from '@codemirror/state'
import { history, undo } from '@codemirror/commands'
import { keymap } from '@codemirror/view'
import { startCompletion, completionStatus } from '@codemirror/autocomplete'
import { toggleLineCommentAtLineStart } from '../../../src/client/workspace/parts/controls/text-editor-extensions.ts'
import { externalTextSync, hasUserTextChange } from '../../../src/client/workspace/parts/hooks/editor-host.ts'
import { completionOptionSignature, createCompletionInteraction, createCompletionOptionReuse } from '../../../src/client/completion/interaction.ts'

function headlessView(state) {
  const view = { state, dispatch(spec) { view.state = view.state.update(spec).state } }
  return view
}

test('the line comment command inserts and removes the marker at the absolute line start', () => {
  let view = headlessView(EditorState.create({ doc: 'SELECT 1', selection: EditorSelection.single(0) }))
  assert.equal(toggleLineCommentAtLineStart('--')(view), true)
  assert.match(view.state.doc.toString(), /^-- SELECT 1$/)
  view = headlessView(view.state)
  assert.equal(toggleLineCommentAtLineStart('--')(view), true)
  assert.match(view.state.doc.toString(), /^SELECT 1$/)
})

test('external editor sync neither reports user edits nor enters undo history', () => {
  let state = EditorState.create({ doc: 'initial', extensions: history() })
  const remote = state.update({ changes: { from: 0, to: state.doc.length, insert: 'AI query' }, annotations: [externalTextSync.of(true), Transaction.addToHistory.of(false)] })
  assert.equal(hasUserTextChange({ transactions: [remote] }), false)
  state = remote.state
  const typed = state.update({ changes: { from: state.doc.length, insert: '!' } })
  assert.equal(hasUserTextChange({ transactions: [typed] }), true)
  state = typed.state
  const target = { get state() { return state }, dispatch(transaction) { assert.equal(hasUserTextChange({ transactions: [transaction] }), true); state = transaction.state } }
  assert.equal(undo(target), true)
  assert.equal(state.doc.toString(), 'AI query')
  assert.equal(undo(target), false)
})

test('shared completion interaction attaches and removes its tooltip pointer listener', () => {
  const original = globalThis.document
  const listeners = new Map()
  globalThis.document = {
    body: {},
    addEventListener(name, listener, capture) { assert.equal(capture, true); listeners.set(name, listener) },
    removeEventListener(name, listener, capture) { assert.equal(capture, true); assert.equal(listeners.get(name), listener); listeners.delete(name) },
  }
  try {
    const interaction = createCompletionInteraction(() => null)
    assert.ok(interaction.extensions.length >= 3)
    assert.ok(listeners.has('mousedown'))
    interaction.dispose()
    assert.equal(listeners.size, 0)
  } finally {
    globalThis.document = original
  }
})

test('Ctrl-Space starts completion unless the IME is composing', () => {
  const original = globalThis.document
  globalThis.document = { body: {}, addEventListener() {}, removeEventListener() {} }
  try {
    const interaction = createCompletionInteraction(() => context => ({ from: context.pos, options: [{ label: 'users' }] }))
    const view = { composing: false, state: EditorState.create({ doc: 'SELECT * FROM ', extensions: interaction.extensions }), dispatch(spec) { this.state = this.state.update(spec).state } }
    const binding = view.state.facet(keymap).flat().find(item => item.key === 'Ctrl-Space')
    assert.ok(binding)
    view.composing = true
    assert.equal(binding.run(view), false)
    view.composing = false
    assert.equal(binding.run(view), true)
    interaction.dispose()
  } finally { globalThis.document = original }
})

test('equivalent completion candidates keep object identity while changed details get a new signature', () => {
  const reuse = createCompletionOptionReuse()
  const result = detail => ({ from: 0, to: 2, options: [{ label: 'cache:local', apply: 'cache:local', type: 'key', detail }] })
  const first = reuse(result('本页已扫描'))
  const second = reuse(result('本页已扫描'))
  assert.equal(second.options[0], first.options[0])
  const changed = reuse(result('本次限量扫描'))
  assert.notEqual(changed.options[0], first.options[0])
  assert.notEqual(completionOptionSignature(changed), completionOptionSignature(first))
})

test('pending completion has no usable selection and must not consume arrows or Enter, including IME', () => {
  const original = globalThis.document
  globalThis.document = { body: {}, addEventListener() {}, removeEventListener() {} }
  try {
    const interaction = createCompletionInteraction(() => null)
    const view = { composing: false, state: EditorState.create({ extensions: interaction.extensions }), dispatch(spec) { this.state = this.state.update(spec).state } }
    startCompletion(view)
    assert.equal(completionStatus(view.state), 'pending')
    const bindings = view.state.facet(keymap).flat()
    for (const key of ['ArrowDown', 'ArrowUp', 'Enter']) {
      assert.equal(bindings.find(binding => binding.key === key).run(view), false)
      view.composing = true; assert.equal(bindings.find(binding => binding.key === key).run(view), false); view.composing = false
    }
    interaction.dispose()
  } finally { globalThis.document = original }
})
