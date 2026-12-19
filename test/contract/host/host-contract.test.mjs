import test from 'node:test'
import assert from 'node:assert/strict'
import { statusForSession, statusRoute } from '../../../src/host-contract.ts'
test('missing or deleted host session identity is rejected; status never enables maintenance', () => {
  const sessions = { get: id => id === 'valid' ? {} : undefined }
  for (const id of [undefined, '', 'other', {}, 'x'.repeat(161)]) assert.throws(() => statusForSession(sessions, id))
  assert.equal(statusForSession(sessions, 'valid').maintenanceEnabled, false)
})
function response() { return { code: undefined, body: undefined, setHeader() {}, writeHead(code) { this.code = code }, end(body) { this.body = JSON.parse(body) } } }
test('status route delegates authentication to webServer admission (no in-handler checks)', () => {
  // dsh 0.2.x：status 是 required 路由，认证由宿主统一准入承担，handler 内零认证调用。
  const admitCalls = []
  const ctx = { connection: { admit: req => { admitCalls.push(req); return { peer: {} } } }, sessions: { get: id => id === 'valid' ? {} : undefined } }
  const res = response()
  statusRoute(ctx, { method: 'GET', url: '/?conversationId=valid' }, res)
  assert.equal(res.code, 200)
  assert.equal(admitCalls.length, 0)
})
test('runtime status reports availability consistently instead of the static release baseline', () => {
  const ctx = { sessions: { get: () => ({}) } }
  for (const available of [false, true]) {
    const res = response()
    statusRoute(ctx, { method: 'GET', url: '/?conversationId=valid' }, res, { available, storageDegraded: () => false })
    assert.equal(res.body.maintenanceEnabled, available)
    assert.equal(res.body.executionEnabled, available)
    assert.equal(res.body.connectionEnabled, available)
    assert.equal(res.body.moduleAvailable, available)
  }
})
test('status route rejects mutations and nonexisting sessions', () => {
  const ctx = { connection: { admit: () => ({ peer: {} }) }, sessions: { get: id => id === 'valid' ? {} : undefined } }
  for (const [method, id, code] of [['POST', 'valid', 405], ['GET', 'other', 404], ['GET', 'valid', 200]]) {
    const res = response(); statusRoute(ctx, { method, url: '/?conversationId=' + id }, res); assert.equal(res.code, code)
    if (code === 200) assert.equal(res.body.maintenanceEnabled, false)
  }
})
