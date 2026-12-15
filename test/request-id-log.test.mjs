import test from 'node:test'
import assert from 'node:assert/strict'
import { connectionApi, requestIdOf } from '../src/host/connection-api.ts'

const response = () => ({
  status: 0,
  body: undefined,
  headersSent: false,
  writableEnded: false,
  destroyed: false,
  writeHead(status) { this.status = status; this.headersSent = true; return this },
  end(body) { this.body = body; this.writableEnded = true; return this },
  destroy() { this.destroyed = true },
})

const getRequest = (headers = {}) => ({ method: 'GET', url: '/plugins/database/connections?paneId=tab-1', headers })

const postRequest = (headers = {}) => ({
  method: 'POST',
  url: '/plugins/database/connections',
  headers: { 'content-type': 'application/json', ...headers },
  async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ action: 'catalog', id: 'conn-1', input: {} })) },
})

/** snapshot / catalog 直接抛错，走 connectionApi 的失败出口。 */
const brokenService = () => ({
  storageDegraded: false,
  snapshot() { throw new Error('工作区数据暂时不可用。') },
  async request() { throw new Error('目录读取失败。') },
})

const executions = { storageDegraded: false, persistenceRetrying: false }

test('RIDa 只接受合法的 X-Request-Id：去空白、限长、拒控制字符、数组取首个', () => {
  assert.equal(requestIdOf({ headers: { 'x-request-id': '  req-123  ' } }), 'req-123')
  assert.equal(requestIdOf({ headers: { 'x-request-id': ['first', 'second'] } }), 'first')
  assert.equal(requestIdOf({ headers: {} }), undefined)
  assert.equal(requestIdOf({ headers: { 'x-request-id': 'x'.repeat(129) } }), undefined)
  assert.equal(requestIdOf({ headers: { 'x-request-id': 'bad\nid' } }), undefined)
  assert.equal(requestIdOf({ headers: { 'x-request-id': 42 } }), undefined)
})

test('RIDb GET 快照失败：告警带同一个 X-Request-Id 与 action/status', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const res = response()
  return connectionApi(brokenService(), executions, 'conv-1', getRequest({ 'x-request-id': 'trace-snapshot-1' }), res).then(() => {
    assert.equal(res.status, 503)
    const line = warn.mock.calls.map(call => call.arguments.join(' ')).find(text => text.includes('requestId=trace-snapshot-1'))
    assert.ok(line, '失败日志必须带客户端请求 id')
    assert.match(line, /action=snapshot status=503/)
  })
})

test('RIDc POST 业务失败：告警带同一个 X-Request-Id 与失败动作', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const res = response()
  return connectionApi(brokenService(), executions, 'conv-1', postRequest({ 'x-request-id': 'trace-post-2' }), res).then(() => {
    assert.ok(res.status >= 400, '业务失败必须回错误码')
    const line = warn.mock.calls.map(call => call.arguments.join(' ')).find(text => text.includes('requestId=trace-post-2'))
    assert.ok(line, '失败日志必须带客户端请求 id')
    assert.match(line, /action=catalog/)
  })
})

test('RIDd 没带请求 id 时日志记 -，不影响请求与状态码', async t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const res = response()
  await connectionApi(brokenService(), executions, 'conv-1', getRequest(), res)
  assert.equal(res.status, 503)
  const line = warn.mock.calls.map(call => call.arguments.join(' ')).find(text => text.includes('requestId=-'))
  assert.ok(line, '缺失时要能看出没有 id')
  assert.match(line, /action=snapshot/)
})

test('RIDe 失败日志不带 SQL 正文与密码字段', async t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const res = response()
  await connectionApi(brokenService(), executions, 'conv-1', getRequest({ 'x-request-id': 'trace-safe' }), res)
  const text = warn.mock.calls.map(call => call.arguments.join(' ')).join('\n')
  assert.equal(/select |password|caPem/i.test(text), false)
})
