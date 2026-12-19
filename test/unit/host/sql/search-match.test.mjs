import test from 'node:test'
import assert from 'node:assert/strict'
import { matchSearchFields, scoreSearchTerm, searchTerms } from '../../../../src/shared/search-match.mjs'

test('score priority: exact > prefix > boundary contains > contains > subsequence', () => {
  const scores = ['user', 'user_account', 'v_user', 'myuser', 'u_s_e_r'].map(text => scoreSearchTerm('user', text).score)
  assert.equal(scores[0], 20000)
  assert.ok(scores[0] > scores[1])
  assert.ok(scores[1] > scores[2])
  assert.ok(scores[2] > scores[3])
  assert.ok(scores[3] > scores[4])
  assert.ok(scores[4] > 0)
})

test('case-insensitive substring, boundary and subsequence matching', () => {
  assert.ok(matchSearchFields('USR', ['user_account']).matched)
  assert.ok(matchSearchFields('t_order', ['t_order_item']).matched)
  assert.ok(matchSearchFields('ord', ['t_order']).matched)
  assert.ok(matchSearchFields('订单', ['订单主表']).matched)
  assert.ok(matchSearchFields('订主', ['订单主表']).matched)
  assert.equal(matchSearchFields('xyz', ['t_user_order']).matched, false)
})

test('single-character terms stay substring only and never throw on regex characters', () => {
  assert.ok(matchSearchFields('x', ['ax']).matched)
  assert.equal(matchSearchFields('x', ['abc']).matched, false)
  assert.ok(matchSearchFields('(', ['col(a)']).matched)
  assert.ok(matchSearchFields('[a]', ['col[a]']).matched)
})

test('multiple whitespace-separated terms are AND across fields', () => {
  assert.ok(matchSearchFields('user order', ['t_user_order_item']).matched)
  assert.ok(matchSearchFields('订单 usr', [{ text: 't_user', weight: 1 }, { text: '订单主表', weight: 0.45 }]).matched)
  assert.equal(matchSearchFields('user payment', ['t_user_order']).matched, false)
  // 全角空格同样分词。
  assert.ok(matchSearchFields('t_order　usr', ['t_user_order_item']).matched)
  assert.deepEqual(searchTerms('  t_order　usr  '), ['t_order', 'usr'])
})

test('empty and whitespace-only queries match everything with zero score', () => {
  assert.deepEqual(matchSearchFields('', ['anything']), { matched: true, score: 0 })
  assert.deepEqual(matchSearchFields(' \t　 ', ['anything']), { matched: true, score: 0 })
  assert.deepEqual(matchSearchFields('', []), { matched: true, score: 0 })
})

test('field weights affect score but not match result', () => {
  const name = matchSearchFields('user', [{ text: 'user', weight: 1 }])
  const comment = matchSearchFields('user', [{ text: 'user', weight: 0.45 }])
  assert.ok(name.matched && comment.matched)
  assert.ok(name.score > comment.score)
  // 同一词跨字段取加权最高分，不做无意义叠加。
  const both = matchSearchFields('user', [{ text: 'user', weight: 1 }, { text: 'user', weight: 0.45 }])
  assert.equal(both.score, name.score)
})

test('unicode code points and highlight ranges stay aligned with UTF-16 offsets', () => {
  const hit = scoreSearchTerm('a', '😀A')
  assert.ok(hit.score > 0)
  assert.deepEqual(hit.ranges, [2, 3])
  const sub = scoreSearchTerm('😀A', 'x😀a')
  assert.ok(sub.score > 0)
  assert.ok(sub.ranges.length >= 2)
})