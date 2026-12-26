import test from 'node:test'
import assert from 'node:assert/strict'
import {
  textareaDeleteLineEdit,
  textareaDuplicateEdit,
  textareaMoveLineEdit,
  textareaToggleCommentEdit,
} from '../../../src/client/workspace/parts/controls/textarea-dev-edit.ts'

test('文本域 Ctrl+D：有选区时在选区后复制一份并选中副本', () => {
  const edit = textareaDuplicateEdit('abc', 1, 2)
  assert.equal(edit.value, 'abbc')
  assert.deepEqual([edit.selectionStart, edit.selectionEnd], [2, 3])
})

test('文本域 Ctrl+D：无选区时整行复制到下一行，光标落在副本同列', () => {
  const edit = textareaDuplicateEdit('one\ntwo', 5, 5)
  assert.equal(edit.value, 'one\ntwo\ntwo')
  assert.deepEqual([edit.selectionStart, edit.selectionEnd], [9, 9])
})

test('文本域 Alt+↑：当前行与上一行交换，选区跟随移动', () => {
  const edit = textareaMoveLineEdit('one\ntwo\nthree', 5, 5, -1)
  assert.ok(edit)
  assert.equal(edit.value, 'two\none\nthree')
  assert.deepEqual([edit.selectionStart, edit.selectionEnd], [1, 1])
})

test('文本域 Alt+↓：多行选区整块下移一行，选区覆盖原内容', () => {
  const edit = textareaMoveLineEdit('one\ntwo\nthree', 0, 7, 1)
  assert.ok(edit)
  assert.equal(edit.value, 'three\none\ntwo')
  assert.equal(edit.value.slice(edit.selectionStart, edit.selectionEnd), 'one\ntwo')
})

test('文本域 Alt+↑/↓：已在首行/末行时不移动', () => {
  assert.equal(textareaMoveLineEdit('one\ntwo', 0, 0, -1), null)
  assert.equal(textareaMoveLineEdit('one\ntwo', 5, 5, 1), null)
})

test('文本域 Ctrl+/：逐行在缩进后加注释，空行保持不动', () => {
  const value = 'one\n  two\n\nthree'
  const edit = textareaToggleCommentEdit(value, 0, value.length)
  assert.ok(edit)
  assert.equal(edit.value, '// one\n  // two\n\n// three')
  assert.equal(edit.value.slice(edit.selectionStart, edit.selectionEnd), edit.value)
})

test('文本域 Ctrl+/：已注释的行再去掉注释并保留缩进', () => {
  const value = '// one\n  // two\n\n// three'
  const edit = textareaToggleCommentEdit(value, 0, value.length)
  assert.ok(edit)
  assert.equal(edit.value, 'one\n  two\n\nthree')
})

test('文本域 Ctrl+/：只作用于选区覆盖的行', () => {
  const edit = textareaToggleCommentEdit('one\ntwo\nthree', 4, 5)
  assert.ok(edit)
  assert.equal(edit.value, 'one\n// two\nthree')
})

test('文本域 Ctrl+Shift+K：删除中间行并保留前后两行', () => {
  const edit = textareaDeleteLineEdit('one\ntwo\nthree', 5, 5)
  assert.equal(edit.value, 'one\nthree')
  assert.deepEqual([edit.selectionStart, edit.selectionEnd], [4, 4])
})

test('文本域 Ctrl+Shift+K：删除末行时不留下尾随空行', () => {
  const edit = textareaDeleteLineEdit('one\ntwo', 5, 5)
  assert.equal(edit.value, 'one')
  assert.deepEqual([edit.selectionStart, edit.selectionEnd], [3, 3])
})

test('文本域 Ctrl+Shift+K：多行选区整块删除', () => {
  const edit = textareaDeleteLineEdit('a\nb\nc\nd', 2, 5)
  assert.equal(edit.value, 'a\nd')
  assert.deepEqual([edit.selectionStart, edit.selectionEnd], [2, 2])
})