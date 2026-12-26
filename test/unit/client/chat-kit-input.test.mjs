import test from 'node:test'
import assert from 'node:assert/strict'
import {
  cancelChatSession,
  createChatSessionMemory,
  isChatSession,
} from '../../../src/chat-kit/client/chat-state.ts'

function sessionsWith(byId) {
  return { list: { getSnapshot: () => ({ byId }) } }
}

test('createChatSessionMemory: 记住本页面创建的会话，未记录时返回 false', () => {
  const memory = createChatSessionMemory()
  assert.equal(memory.isRemembered('s1'), false)
  memory.remember('s1')
  assert.equal(memory.isRemembered('s1'), true)
  assert.equal(memory.isRemembered('s2'), false)
})

test('isChatSession: 优先识别已记住的会话，其次按 agentPreset 投影识别', () => {
  const memory = createChatSessionMemory()
  const sessions = sessionsWith({
    remembered: {},
    preset: { projectionValues: { agentPreset: 'database-chat' } },
    other: { projectionValues: { agentPreset: 'standard' } },
  })
  memory.remember('remembered')

  assert.equal(isChatSession(sessions, 'remembered', 'database-chat', memory), true)
  assert.equal(isChatSession(sessions, 'preset', 'database-chat', memory), true)
  assert.equal(isChatSession(sessions, 'other', 'database-chat', memory), false)
  assert.equal(isChatSession(sessions, 'missing', 'database-chat', memory), false)
})

test('cancelChatSession: 通过会话作用域调用 conversation.cancel 并吞掉异步拒绝', async () => {
  let cancelled = 0
  const sessions = {
    scope(id) {
      assert.equal(id, 's1')
      return {
        get(name) {
          if (name !== 'conversation') return undefined
          return {
            cancel() {
              cancelled += 1
              return Promise.reject(new Error('cancel failed'))
            },
          }
        },
      }
    },
  }

  cancelChatSession(sessions, 's1')
  await Promise.resolve()
  assert.equal(cancelled, 1)
})

test('cancelChatSession: 会话已释放或宿主接口抛错时静默忽略', () => {
  assert.doesNotThrow(() => { cancelChatSession({ scope: () => undefined }, 'gone') })
  assert.doesNotThrow(() => { cancelChatSession({}, 'missing') })
  assert.doesNotThrow(() => {
    cancelChatSession({
      scope() {
        return { get() { throw new Error('disposed') } }
      },
    }, 's1')
  })
})