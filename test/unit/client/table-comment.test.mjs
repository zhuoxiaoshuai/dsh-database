import test from 'node:test'
import assert from 'node:assert/strict'
import { TABLE_COMMENT_MAX_LENGTH, tableCommentValueError } from '../../../src/client/table-structure-draft.ts'

test('table comment validation accepts empty, normal and max-length comments', () => {
  assert.equal(tableCommentValueError(''), '')
  assert.equal(tableCommentValueError('订单主表'), '')
  assert.equal(tableCommentValueError('a'.repeat(TABLE_COMMENT_MAX_LENGTH)), '')
})

test('table comment validation rejects NUL characters and over-length comments', () => {
  assert.equal(tableCommentValueError('bad\0comment'), '注释不能包含空字符。')
  assert.equal(tableCommentValueError('a'.repeat(TABLE_COMMENT_MAX_LENGTH + 1)), `注释内容最多 ${TABLE_COMMENT_MAX_LENGTH} 个字符。`)
})