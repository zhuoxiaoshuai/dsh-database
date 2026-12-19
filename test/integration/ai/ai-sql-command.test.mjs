/**
 * 行为保持重构：执行写路径与编辑器读取已抽成可独立调用的处理函数。
 *
 * 这一层是后续 v2 的 db_execute / db_editor 的复用入口，所以必须证明：
 * 1. 不经过任何工具包装层也能直接调用，行为与 v1 工具一致；
 * 2. 一次调用只解析目标一次、只派发一次，登录仍由路由层负责（这里零登录）；
 * 3. 编辑器读取零数据库请求，空文档明确返回 empty。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { connectionOf, createControlledService } from '../../support/ai-harness.mjs'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { readEditorCurrent, readEditorTabs, runSqlCommand } from '../../../src/host/ai-tools.ts'

function deps(overrides = {}) {
  const executions = new ExecutionStore(mkdtempSync(join(tmpdir(), 'ai-sql-command-')), 'sync')
  const control = createControlledService({ connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })], ...overrides })
  return {
    control,
    deps: {
      context: {},
      service: control.service,
      executions,
      validOwner: id => id === 'owner',
      redactionRules: () => [],
    },
  }
}

const execution = (extra = {}) => ({
  agent: { session: { id: extra.owner ?? 'owner' } },
  callId: extra.callId ?? 'call-1',
  rootCallId: extra.rootCallId ?? 'root-1',
  signal: extra.signal ?? new AbortController().signal,
})

const businessDispatch = records => records.filter(record => record.method !== 'ensureAiConnection')

test('R1 runSqlCommand 可独立调用：一次解析、一次派发、零登录', async () => {
  const { control, deps: d } = deps()
  const receipt = JSON.parse(await runSqlCommand(d, execution(), { sql: 'SELECT id FROM records' }))
  assert.equal(receipt.status, 'succeeded')
  assert.equal(receipt.executed, true)
  assert.equal(receipt.connectionId, 'sql-a')
  assert.equal(receipt.resolvedSchema, 'app')
  assert.equal(receipt.schemaSource, 'connection-default')
  assert.equal(receipt.initiator, 'ai')
  assert.deepEqual(businessDispatch(control.dispatch).map(record => record.method), ['runSharedQuery'], '只应派发一次执行')
  assert.equal(control.dispatch.some(record => record.method === 'ensureAiConnection'), false, '登录仍由路由层负责，处理函数自己不登录')
})

test('R1 runSqlCommand 保留目录纠正与显式 schema 语义', async () => {
  const { control, deps: d } = deps()
  const listed = JSON.parse(await runSqlCommand(d, execution(), { sql: 'SHOW TABLES' }))
  assert.equal(listed.code, 'USE_CATALOG_TOOL')
  assert.equal(listed.next[0].args.connectionId, 'sql-a')
  assert.deepEqual(businessDispatch(control.dispatch), [])

  const explicit = JSON.parse(await runSqlCommand(d, execution(), { sql: 'SELECT 1', schema: 'other' }))
  assert.equal(explicit.schemaSource, 'explicit')
  assert.equal(explicit.resolvedSchema, 'other')
})

test('R1 readEditorTabs 直接调用零派发', async () => {
  const { control, deps: d } = deps()
  const receipt = JSON.parse(await readEditorTabs(d, execution()))
  assert.ok(Array.isArray(receipt.items))
  assert.ok(receipt.executionId)
  assert.deepEqual(control.dispatch, [], '读页签不得登录或派发查询')
})

test('R1 readEditorCurrent 直接调用：有语句返回文本，空文档返回 empty', async () => {
  const { control, deps: d } = deps()
  const empty = JSON.parse(await readEditorCurrent(d, {}))
  assert.equal(empty.empty, true)
  assert.equal(empty.connectionId, 'sql-a')
  assert.equal(empty.sql, undefined)
  assert.deepEqual(control.dispatch, [])

  control.state.sharedQueries.set('sql-a', { sql: 'SELECT 1', schema: 'app', revision: 3, controller: 'user' })
  const text = JSON.parse(await readEditorCurrent(d, {}))
  assert.equal(text.sql, 'SELECT 1')
  assert.equal(text.controller, 'user')
  assert.equal(text.revision, 3)
  assert.deepEqual(control.dispatch, [], '读当前语句不得派发查询')
})

test('R1 多候选连接时处理函数自己不做默认选择', async () => {
  const executions = new ExecutionStore(mkdtempSync(join(tmpdir(), 'ai-sql-command-multi-')), 'sync')
  const control = createControlledService({
    connections: [connectionOf({ id: 'sql-a' }), connectionOf({ id: 'sql-b', generation: 'gen-b' })],
  })
  const d = { context: {}, service: control.service, executions, validOwner: id => id === 'owner', redactionRules: () => [] }
  const receipt = JSON.parse(await runSqlCommand(d, execution(), { sql: 'SELECT 1' }))
  assert.equal(receipt.ok, false)
  assert.equal(receipt.connections.length, 2)
  assert.deepEqual(control.dispatch, [], '歧义时不得派发，也不得默选')
})
