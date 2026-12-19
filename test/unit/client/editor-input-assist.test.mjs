import test from 'node:test'
import assert from 'node:assert/strict'
import { EditorSelection, EditorState } from '@codemirror/state'
import { insertBracket, closeBracketsKeymap } from '@codemirror/autocomplete'
import { editorInputAssistExtensions, editorInputAssistKeymap } from '../../../src/client/workspace/parts/controls/text-editor-extensions.ts'

function withAssist(doc, selection) {
  const extensions = [...editorInputAssistExtensions()]
  let state = EditorState.create({ doc, selection, extensions })
  const view = { get state() { return state }, dispatch(spec) { state = state.update(spec).state } }
  return { get state() { return state }, view }
}

test('shared editor assist closes quotes and brackets from the input transaction', () => {
  const { state } = withAssist('SELECT ', EditorSelection.cursor(7))
  const transaction = insertBracket(state, "'")
  assert.ok(transaction)
  const next = state.update(transaction).state
  assert.equal(next.doc.toString(), "SELECT ''")
  assert.equal(next.selection.main.head, 8)
})

test('shared editor assist wraps the current selection and skips a typed closing symbol after an opening bracket', () => {
  const { state } = withAssist('name', EditorSelection.range(0, 4))
  const wrapped = state.update(insertBracket(state, '(')).state
  assert.equal(wrapped.doc.toString(), '(name)')
  assert.deepEqual([wrapped.selection.main.from, wrapped.selection.main.to], [1, 5])

  const empty = withAssist('', EditorSelection.cursor(0))
  const opened = empty.state.update(insertBracket(empty.state, '(')).state
  assert.equal(opened.doc.toString(), '()')
  const skipped = opened.update(insertBracket(opened, ')')).state
  assert.equal(skipped.doc.toString(), '()')
  assert.equal(skipped.selection.main.head, 2)
})

test('shared editor assist keymap deletes an empty pair and is exposed for reuse before defaultKeymap', () => {
  assert.equal(editorInputAssistKeymap, closeBracketsKeymap)
  const { state, view } = withAssist('()', EditorSelection.cursor(1))
  const binding = editorInputAssistKeymap.find(item => item.key === 'Backspace')
  assert.ok(binding)
  assert.equal(binding.run(view), true)
  assert.equal(view.state.doc.toString(), '')
  assert.equal(view.state.selection.main.head, 0)
  assert.equal(state.doc.toString(), '()')
})