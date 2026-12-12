import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EditorSelection, EditorState } from '@codemirror/state'
import { duplicateSelectionOrLine, insertFlushNewline } from '../src/client/workspace/parts/controls/text-editor-extensions.ts'

/** 无 DOM 的视图替身：命令只用到 state 与 dispatch(spec)。 */
function headlessView(state) {
  const view = { state, dispatch(spec) { view.state = view.state.update(spec).state } }
  return view
}
const range = (view, index = 0) => {
  const selected = view.state.selection.ranges[index]
  return [selected.from, selected.to]
}

test('should duplicate the selected text when Ctrl+D runs with a selection', () => {
  // Arrange
  const view = headlessView(EditorState.create({ doc: 'SELECT 1', selection: EditorSelection.range(0, 8) }))

  // Act
  const handled = duplicateSelectionOrLine(view)

  // Assert
  assert.equal(handled, true)
  assert.equal(view.state.doc.toString(), 'SELECT 1SELECT 1')
  assert.deepEqual(range(view), [8, 16])
})

test('should duplicate a multi-line selection as-is when it spans lines', () => {
  // Arrange
  const view = headlessView(EditorState.create({ doc: 'a\nb\nc', selection: EditorSelection.range(0, 3) }))

  // Act
  duplicateSelectionOrLine(view)

  // Assert
  assert.equal(view.state.doc.toString(), 'a\nba\nb\nc')
  assert.deepEqual(range(view), [3, 6])
})

test('should duplicate the whole line and keep the same column when Ctrl+D runs without a selection', () => {
  // Arrange
  const view = headlessView(EditorState.create({ doc: '  SELECT 1\nFROM t', selection: EditorSelection.cursor(5) }))

  // Act
  duplicateSelectionOrLine(view)

  // Assert
  assert.equal(view.state.doc.toString(), '  SELECT 1\n  SELECT 1\nFROM t')
  assert.deepEqual(range(view), [16, 16])
})

test('should duplicate the last line without a trailing newline when it is the final line', () => {
  // Arrange
  const view = headlessView(EditorState.create({ doc: 'abc', selection: EditorSelection.cursor(1) }))

  // Act
  duplicateSelectionOrLine(view)

  // Assert
  assert.equal(view.state.doc.toString(), 'abc\nabc')
  assert.deepEqual(range(view), [5, 5])
})

test('should insert a flush-left newline when Enter runs on an indented line', () => {
  // Arrange
  const view = headlessView(EditorState.create({ doc: '  SELECT 1', selection: EditorSelection.cursor(2) }))

  // Act
  const handled = insertFlushNewline(view)

  // Assert
  assert.equal(handled, true)
  assert.equal(view.state.doc.toString(), '  \nSELECT 1')
  const head = view.state.selection.main.head
  assert.equal(head, 3)
  // 新行行首即光标位置，前面没有继承缩进。
  assert.equal(view.state.doc.lineAt(head).from, head)
})

test('should replace the selection with a single newline when Enter runs with a selection', () => {
  // Arrange
  const view = headlessView(EditorState.create({ doc: 'ab', selection: EditorSelection.range(0, 2) }))

  // Act
  insertFlushNewline(view)

  // Assert
  assert.equal(view.state.doc.toString(), '\n')
  assert.deepEqual(range(view), [1, 1])
})

test('should leave read-only documents untouched when the shortcuts run', () => {
  // Arrange
  const view = headlessView(EditorState.create({
    doc: 'abc',
    selection: EditorSelection.cursor(1),
    extensions: EditorState.readOnly.of(true),
  }))

  // Act & Assert
  assert.equal(duplicateSelectionOrLine(view), false)
  assert.equal(insertFlushNewline(view), false)
  assert.equal(view.state.doc.toString(), 'abc')
})

test('should bind Ctrl+D and flush newline in all three query editors', () => {
  const sources = [
    '../src/client/editor.tsx',
    '../src/client/kafka/editor.tsx',
    '../src/client/redis/command-editor.tsx',
  ]
  for (const file of sources) {
    const compact = readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\s+/g, '')
    assert.ok(compact.includes("key:'Mod-d',run:duplicateSelectionOrLine"), `${file} 缺少 Ctrl+D 绑定`)
    assert.ok(compact.includes("key:'Enter',run:insertFlushNewline"), `${file} 缺少回车绑定`)
  }
  // SQL 编辑器与 searchKeymap 抢同一个 Mod-d，必须显式提高优先级。
  assert.match(readFileSync(new URL('../src/client/editor.tsx', import.meta.url), 'utf8'), /Prec\.high\(keymap\.of\(\[\s*\{ key: 'Mod-d'/)
})
