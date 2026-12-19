import test from 'node:test'
import assert from 'node:assert/strict'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { registerAiTools } from '../../../../src/host/ai-tools.ts'

/** 成功执行的最小回执：字段与 SqlAiPort.runSharedQuery 的返回形状一致。 */
function succeededOutcome(sql) {
  return {
    model: { ok: true, columns: ['id'], rows: [['1']], rowCount: 1, truncated: false, elapsedMs: 1 },
    result: { columns: ['id'], rows: [['1']], truncated: false, elapsedMs: 1 },
    tables: ['records'],
    sql,
    executionId: 'exec-1',
    status: 'succeeded',
  }
}

/**
 * 最小 SQL AI 端口与工具注册表：只覆盖 database_execute_sql 执行路径。
 * @param {{ runSharedQuery?: (input: { sql: string }) => Promise<object>, audit?: false }} [options]
 */
function fixture(options = {}) {
  const events = []
  const tools = new Map()
  const connections = [{
    id: 'c1', name: 'fixture', dialect: 'mysql', environment: 'sit',
    generation: 'g1', live: true, database: 'app', version: 'fixture-1',
  }]
  const executions = { storageDegraded: false, get: () => undefined, annotate() {} }
  const service = {
    list: () => connections,
    storageDegraded: false,
    templates: { list: () => [], libraryCount: () => 0 },
    getSharedQuery: () => ({ sql: '', schema: 'app', revision: 1, controller: 'ai' }),
    runSharedQuery: options.runSharedQuery ?? (async input => succeededOutcome(input.sql)),
  }
  const ctx = {
    defineTool,
    tools: { register(tool) { tools.set(tool.name, tool) } },
    // audit === false 时不注入 sink，用于验证零行为变化。
    ...(options.audit === false ? {} : { audit: { async append(event) { events.push(event); return true } } }),
  }
  registerAiTools(ctx, service, executions, id => id === 'owner')
  const execution = { agent: { session: { id: 'owner' } }, signal: new AbortController().signal }
  return { tools, execution, events }
}

async function runSql(app, sql) {
  return JSON.parse(await app.tools.get('database_execute_sql').execute({ connectionId: 'c1', sql }, app.execution))
}

test('should append an allowed event when an AI write statement succeeds', async () => {
  const app = fixture()
  const sql = "UPDATE records SET note = 'x' WHERE id = 1"

  const output = await runSql(app, sql)

  assert.equal(output.status, 'succeeded')
  assert.equal(app.events.length, 1)
  const [event] = app.events
  assert.equal(event.source, 'sql')
  assert.equal(event.kind, 'write-allowed')
  assert.equal(event.outcome, 'allowed')
  assert.equal(event.connectionId, 'c1')
  assert.equal(event.connectionName, 'fixture')
  assert.equal(event.environment, 'sit')
  assert.equal(event.schema, 'app')
  // 可得的上下文：连接有默认库时 target 用 schema。
  assert.equal(event.target, 'app')
  assert.equal(event.statementKind, 'update')
  assert.deepEqual(event.tables, ['records'])
  assert.equal(event.executionId, 'exec-1')
  assert.equal(event.sessionId, 'owner')
  // sha256 只用于定位语句，必须是 64 位十六进制摘要。
  assert.match(event.sqlSha256, /^[0-9a-f]{64}$/)
})

test('should not audit a read-only select when it succeeds', async () => {
  const app = fixture()

  const output = await runSql(app, 'SELECT id FROM records')

  assert.equal(output.status, 'succeeded')
  assert.equal(app.events.length, 0)
})

test('should append an unknown event when the write outcome is unknown', async () => {
  const app = fixture({
    runSharedQuery: async () => {
      throw Object.assign(new Error('写入结果未知'), { effect: 'unknown', executionId: 'exec-u1', steps: [] })
    },
  })

  const output = await runSql(app, "UPDATE records SET note = 'x'")

  // 部分执行回执保持原样；审计事件只追加在旁路。
  assert.equal(output.code, 'PARTIAL_EXECUTION')
  assert.equal(output.status, 'unknown')
  assert.equal(app.events.length, 1)
  const [event] = app.events
  assert.equal(event.kind, 'write-unknown')
  assert.equal(event.outcome, 'unknown')
  assert.equal(event.reason, 'effect-unknown')
  assert.equal(event.executionId, 'exec-u1')
  assert.equal(event.connectionId, 'c1')
  assert.equal(event.environment, 'sit')
  assert.equal(event.sessionId, 'owner')
  // 失败事件同样带可得的目标上下文。
  assert.equal(event.target, 'app')
  assert.match(event.sqlSha256, /^[0-9a-f]{64}$/)
})

test('should append an error event when a write fails with a normal error', async () => {
  const app = fixture({
    runSharedQuery: async () => {
      throw Object.assign(new Error('写入失败'), { executionStatus: 'failed', executionId: 'exec-e1', steps: [] })
    },
  })

  const output = await runSql(app, "DELETE FROM records WHERE id = 1")

  assert.equal(output.code, 'PARTIAL_EXECUTION')
  assert.equal(app.events.length, 1)
  const [event] = app.events
  assert.equal(event.kind, 'write-error')
  assert.equal(event.outcome, 'failed')
  assert.equal(event.errorCode, 'failed')
  assert.equal(event.executionId, 'exec-e1')
  assert.equal(event.connectionId, 'c1')
  assert.equal(event.environment, 'sit')
  assert.equal(event.sessionId, 'owner')
  // 失败事件同样带可得的目标上下文。
  assert.equal(event.target, 'app')
  assert.match(event.sqlSha256, /^[0-9a-f]{64}$/)
})

test('should not audit an sql run when no sink is provided', async () => {
  const app = fixture({ audit: false })

  const output = await runSql(app, "UPDATE records SET note = 'x'")

  // 没有 sink 时执行结果与以前完全一致，也不产生任何审计副作用。
  assert.equal(output.status, 'succeeded')
  assert.equal(output.ok, true)
  assert.equal(app.events.length, 0)
})

test('should never include the sql text or parameters in audit events', async () => {
  const app = fixture()
  const sql = "UPDATE records SET note = 'secret-marker-123' WHERE id = 1"

  await runSql(app, sql)

  assert.equal(app.events.length, 1)
  const [event] = app.events
  const serialized = JSON.stringify(event)
  assert.equal(serialized.includes(sql), false)
  assert.equal(serialized.includes('secret-marker-123'), false)
  assert.equal(serialized.includes('UPDATE'), false)
  assert.equal('sql' in event, false)
  assert.equal('params' in event, false)
})
