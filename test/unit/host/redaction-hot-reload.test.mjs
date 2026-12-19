import test from 'node:test'
import assert from 'node:assert/strict'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { registerAiTools } from '../../../src/host/ai-tools.ts'

/** 最小 SQL AI 端口：只提供 database_execute_sql 的读取路径所需方法。 */
function fixture() {
  const tools = new Map()
  const connections = [{
    id: 'c1', name: 'fixture', dialect: 'mysql', environment: 'uat',
    generation: 'g1', live: true, database: 'app', version: 'fixture-1',
  }]
  const executions = { storageDegraded: false, get: () => undefined, annotate() {} }
  const service = {
    list: () => connections,
    storageDegraded: false,
    templates: { list: () => [], libraryCount: () => 0 },
    getSharedQuery: () => ({ sql: 'SELECT id, note FROM records', schema: 'app', revision: 1, controller: 'ai' }),
    async runSharedQuery() {
      return {
        model: { ok: true, columns: ['id', 'note'], rows: [['1', 'secret-value']], rowCount: 1, truncated: false, elapsedMs: 1 },
        result: { columns: ['id', 'note'], rows: [['1', 'secret-value']], truncated: false, elapsedMs: 1 },
        tables: ['records'],
        sql: 'SELECT id, note FROM records',
        executionId: 'exec-1',
        status: 'succeeded',
      }
    },
  }
  let reads = 0
  let rules = []
  registerAiTools(
    { defineTool, tools: { register(tool) { tools.set(tool.name, tool) } } },
    service,
    executions,
    id => id === 'owner',
    () => { reads += 1; return rules },
  )
  const execution = { agent: { session: { id: 'owner' } }, signal: new AbortController().signal }
  return {
    tools,
    execution,
    setRules(next) { rules = next },
    reads: () => reads,
  }
}

test('should read rules on every AI result so a saved rule applies without re-registration', async () => {
  const app = fixture()
  const run = async () => JSON.parse(await app.tools.get('database_execute_sql').execute(
    { connectionId: 'c1', sql: 'SELECT id, note FROM records' },
    app.execution,
  ))

  const first = await run()
  assert.deepEqual(first.rows, [['1', 'secret-value']])
  assert.deepEqual(first.redaction, ['allow', 'allow'])
  assert.equal(app.reads(), 1)

  // 保存新规则：不重新注册工具，下一次结果就必须体现。
  app.setRules([{ schema: 'app', table: 'records', column: 'note', action: 'mask' }])
  const second = await run()
  assert.equal(second.rows[0][0], '1')
  assert.deepEqual(second.rows[0][1], { masked: true, type: 'string', length: 12, empty: false })
  assert.deepEqual(second.redaction, ['allow', 'mask'])
  assert.equal(app.reads(), 2)
})
