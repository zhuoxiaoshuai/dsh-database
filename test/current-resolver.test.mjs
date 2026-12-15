import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveConversationUid } from '../src/client/current-resolver.ts'

const byId = { prop: {}, ui: {} }

test('uid 解析：宿主页签 sessionId 优先', () => {
  assert.equal(resolveConversationUid('prop', 'ui', byId), 'prop')
})

test('uid 解析：没有页签 sessionId 时回落到 uiSession.key', () => {
  assert.equal(resolveConversationUid(undefined, 'ui', byId), 'ui')
  assert.equal(resolveConversationUid('', 'ui', byId), 'ui')
})

test('uid 解析：byId 里不存在的来源一律丢弃，不做位置兜底', () => {
  assert.equal(resolveConversationUid('missing', 'ui', byId), 'ui')
  assert.equal(resolveConversationUid('missing', 'also-missing', byId), '')
  assert.equal(resolveConversationUid('prop', 'ui', undefined), '')
  assert.equal(resolveConversationUid(undefined, undefined, byId), '')
})
