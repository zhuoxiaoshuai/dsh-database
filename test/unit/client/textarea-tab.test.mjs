import test from 'node:test'
import assert from 'node:assert/strict'
import { textareaTabEdit, TEXTAREA_TAB_TEXT } from '../../../src/client/workspace/parts/controls/textarea-tab.ts'

test('文本域 Tab：无选区在光标处插入两个空格', () => {
  const edit = textareaTabEdit('ab', 1, 1)
  assert.equal(edit.value, `a${TEXTAREA_TAB_TEXT}b`)
  assert.deepEqual([edit.selectionStart, edit.selectionEnd], [3, 3])
})

test('文本域 Tab：跨行选区逐行缩进，并保持选区覆盖缩进后的内容', () => {
  const edit = textareaTabEdit('one\ntwo\nthree', 0, 5)
  assert.equal(edit.value, `${TEXTAREA_TAB_TEXT}one\n${TEXTAREA_TAB_TEXT}two\nthree`)
  assert.equal(edit.value.slice(edit.selectionStart, edit.selectionEnd), `${TEXTAREA_TAB_TEXT}one\n${TEXTAREA_TAB_TEXT}t`)
})

test('文本域 Tab：选区结束在下一行行首时不多缩进空行', () => {
  const edit = textareaTabEdit('one\ntwo', 0, 4)
  assert.equal(edit.value, `${TEXTAREA_TAB_TEXT}one\ntwo`)
  assert.deepEqual([edit.selectionStart, edit.selectionEnd], [0, 6])
})

test('文本域 Shift+Tab：去掉行首 Tab 或最多两个空格', () => {
  const tabs = textareaTabEdit('\tone\n  two\n   three', 3, 12, true)
  assert.equal(tabs.value, 'one\ntwo\n three')
  assert.deepEqual([tabs.selectionStart, tabs.selectionEnd], [2, 8])
})

test('文本域 Shift+Tab：没有可去掉缩进时保持原值与选区', () => {
  const edit = textareaTabEdit('one', 1, 2, true)
  assert.equal(edit.value, 'one')
  assert.deepEqual([edit.selectionStart, edit.selectionEnd], [1, 2])
})