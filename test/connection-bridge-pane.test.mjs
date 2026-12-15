import test from 'node:test'
import assert from 'node:assert/strict'
import { connectionBridge } from '../src/client/connection-bridge.ts'
import { unavailableBridge } from '../src/shared/workbench.ts'

function capture(t) {
  const urls = []
  const original = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    urls.push({ url: String(input), body: init?.body ? JSON.parse(init.body) : undefined })
    return new Response(JSON.stringify({ items: [], ok: true, saved: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  t.after(() => { globalThis.fetch = original })
  return urls
}

test('非 AI 请求只带 paneId，AI 请求才附加 conversationId', async t => {
  const urls = capture(t)
  const bridge = connectionBridge('pane-1', 'conv-1', unavailableBridge)
  await bridge.listWorkspace()
  await bridge.executions('execution-list', {})
  await bridge.closePane()

  assert.equal(new URL(urls[0].url, 'http://x').searchParams.get('paneId'), 'pane-1')
  assert.equal(new URL(urls[0].url, 'http://x').searchParams.has('conversationId'), false)
  assert.equal(urls[2].body.action, 'pane-close')
  assert.equal(new URL(urls[2].url, 'http://x').searchParams.has('conversationId'), false)

  const ai = new URL(urls[1].url, 'http://x')
  assert.equal(ai.searchParams.get('paneId'), 'pane-1')
  assert.equal(ai.searchParams.get('conversationId'), 'conv-1')
})
