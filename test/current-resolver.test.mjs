import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { getUiSession } from '../src/client/current-resolver.ts'

// 353 版适配 dsh 0.2.3 SessionListState：client 不再读 sessions.current（新版快照无 current 权威），
// 会话解析改为 props.fallbackSessionId 优先、uiKey 兜底（见 src/client/index.tsx）。
test('database client resolves conversation from prop then uiKey and does not bridge the sidebar', () => {
  const source = readFileSync(new URL('../src/client/index.tsx', import.meta.url), 'utf8')
  assert.ok(source.includes('props.fallbackSessionId || uiKey'))
  assert.equal(source.includes('betterSidebar'), false)
  assert.equal(source.includes('resolveSeatConversationId'), false)
  assert.equal(source.includes('hero.modeActions'), false)
  assert.ok(source.includes('conversation.input.left'))
})

test('getUiSession reads the explicitly injected current service without compatibility probing', () => {
  const service = { adapter: { current: { subscribe: () => () => {}, getSnapshot: () => ({ key: 'session-1' }) } } }
  assert.equal(getUiSession({ uiSession: service }), service)
  const missing = { get uiSession() { throw new Error('cannot get property uiSession without inject') } }
  assert.throws(() => getUiSession(missing), /without inject/)
})

test('client declares uiSession and uses official sidebar slot props', () => {
  const source = readFileSync(new URL('../src/client/index.tsx', import.meta.url), 'utf8')
  assert.ok(source.includes("'slots', 'uiSession', 'sidebarRightTabs', 'sidebarRight'"))
  assert.ok(source.includes("PropsRuntime<'sidebar.right.pane.tab'>"))
  assert.equal(source.includes('close?.('), false)
  assert.equal(source.includes('host without those slots'), false)
})
