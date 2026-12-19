/**
 * 执行归属：AI 会话的执行 API 不能列出、读取、取消或等待到另一个会话的执行记录。
 *
 * 行为覆盖用例；行为断言保持不变。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { connectionApi } from '../../../src/host/connection-api.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'

function mockResponse() {
  const res = new EventEmitter()
  res.statusCode = 0
  res.headers = {}
  res.body = ''
  res.destroyed = false
  res.writableEnded = false
  res.headersSent = false
  res.setHeader = () => {}
  res.writeHead = (status, headers = {}) => {
    res.statusCode = status
    res.headers = { ...res.headers, ...headers }
    res.headersSent = true
    return res
  }
  res.end = chunk => {
    if (chunk !== undefined) res.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
    res.writableEnded = true
    res.emit('finish')
  }
  res.destroy = () => { res.destroyed = true; res.emit('close') }
  return res
}

function mockRequest(body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))])
  req.method = 'POST'
  req.url = '/plugins/database/connections'
  req.headers = { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(JSON.stringify(body))) }
  req.socket = {}
  return req
}

async function apiCall(service, executions, owner, body) {
  const res = mockResponse()
  await connectionApi(service, executions, owner, mockRequest(body), res)
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined }
}

test('execution API never lists, reads, cancels, or waits into another conversation', async t => {
  const executions = new ExecutionStore(temporaryDirectory(t, 'execution-api-owner-'))
  const own = executions.create({ conversationId: 'owner-a', connectionId: 'db-a', operation: 'query' })
  executions.complete(own.executionId, 'succeeded', 'ok', { columns: ['note'], rows: [['own']], truncated: false, elapsedMs: 1 })
  const foreign = executions.create({ conversationId: 'owner-b', connectionId: 'db-b', operation: 'query' })
  const service = { storageDegraded: false }
  const listed = await apiCall(service, executions, 'owner-a', { action: 'execution-list' })
  assert.deepEqual(listed.body.items.map(row => row.executionId), [own.executionId])
  assert.equal((await apiCall(service, executions, 'owner-a', { action: 'execution-get', executionId: foreign.executionId })).status, 404)
  assert.equal((await apiCall(service, executions, 'owner-a', { action: 'execution-cancel', executionId: foreign.executionId })).status, 404)
  assert.equal(executions.get(foreign.executionId).status, 'preparing')
  const waited = await apiCall(service, executions, 'owner-a', { action: 'execution-wait', revision: -1 })
  assert.deepEqual(waited.body.items.map(row => row.executionId), [own.executionId])
  await executions.dispose()
})
