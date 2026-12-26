import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeReviewDiff, needsReviewDiffDetail, cellReviewText } from '../../../src/client/sql/save-review-diff.ts'

test('变更摘要：长文本只保留改动片段和前后各 10 个字符上下文', () => {
  const before = `prefix-0123456789 OLD 9876543210-suffix`
  const after = `prefix-0123456789 NEW 9876543210-suffix`
  const summary = summarizeReviewDiff(before, after)
  assert.equal(summary.removed, 'OLD')
  assert.equal(summary.added, 'NEW')
  assert.equal(summary.prefix, '123456789 ')
  assert.equal(summary.suffix, ' 987654321')
  assert.equal(summary.prefixOmitted, true)
  assert.equal(summary.suffixOmitted, true)
  assert.equal(summary.clipped, false)
})

test('变更摘要：末尾追加时旧片段为空、新片段为追加内容', () => {
  const summary = summarizeReviewDiff('abcdef', 'abcXdef')
  assert.equal(summary.prefix, 'abc')
  assert.equal(summary.suffix, 'def')
  assert.equal(summary.removed, '')
  assert.equal(summary.added, 'X')
})

test('变更摘要：超长改动片段截断并标记 clipped', () => {
  const summary = summarizeReviewDiff('a'.repeat(100), `${'a'.repeat(100)}${'b'.repeat(100)}`)
  assert.equal(summary.added.length, 44)
  assert.ok(summary.added.endsWith('…'))
  assert.equal(summary.clipped, true)
})

test('变更摘要：换行与制表符展平为可见符号且保留缩写上下文', () => {
  const summary = summarizeReviewDiff('line1\n\told', 'line1\n\tnew')
  assert.equal(summary.prefix, 'line1↵⇥')
  assert.equal(summary.removed, 'old')
  assert.equal(summary.added, 'new')
})

test('变更摘要：仅长文本或跨行值进入摘要模式，短单行保留完整展示', () => {
  assert.equal(needsReviewDiffDetail('one', 'two'), false)
  assert.equal(needsReviewDiffDetail('x'.repeat(49), 'two'), true)
  assert.equal(needsReviewDiffDetail('a\nb', 'a\nb'), true)
  assert.equal(cellReviewText(null), 'NULL')
  assert.equal(cellReviewText(undefined), '默认值')
  assert.equal(cellReviewText(''), '""')
})