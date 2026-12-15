import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { registerAiTools } from '../src/host/ai-tools.ts'
import { registerDatabase } from '../src/host/register.ts'
import { connectionInput, temporaryDirectory } from './helpers.mjs'

const WS = '/ws'
const workerUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))

/** 归一化为绝对 posix 路径，供 fake fs 使用。 */
function normalizePath(path, cwd = WS) {
  const base = path.startsWith('/') ? path : `${cwd}/${path}`
  const parts = []
  for (const part of base.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') { parts.pop(); continue }
    parts.push(part)
  }
  return `/${parts.join('/')}`
}

/** 最小结构化 fs 假实现：记录写入内容，便于断言落盘结果。 */
function createFakeFs(overrides = {}) {
  const files = new Map()
  const writes = []
  const fs = {
    resolve: async (path, opts = {}) => ({ targetKey: normalizePath(path, opts.cwd ?? WS), displayPath: path }),
    contains: (parent, child) => child.targetKey === parent.targetKey || child.targetKey.startsWith(`${parent.targetKey}/`),
    listDir: async () => [],
    stat: async () => undefined,
    writeText: async (target, content) => {
      if (overrides.failWrite) throw new Error('write denied')
      writes.push({ path: target.targetKey, content })
      files.set(target.targetKey, content)
      return { operation: 'create' }
    },
    deleteFile: async target => { files.delete(target.targetKey); return { before: null } },
  }
  return { fs, files, writes }
}

const bigRows = (count = 25, columns = ['id']) =>
  Array.from({ length: count }, (_, index) => columns.map((_, at) => at === 0 ? String(index + 1) : 'secret-value'))

/** 假 SQL 端口：直接返回完整 result 与模型可见 model，便于聚焦结果交付分支。 */
function aiFixture({ environment = 'sit', columns = ['id'], rows = bigRows(), modelRows, truncated = false, rules = [], context = {} } = {}) {
  const tools = new Map()
  const connection = { id: 'c1', name: 'fixture', dialect: 'mysql', environment, generation: 'g1', live: true, database: 'app', version: 'v1' }
  const service = {
    list: () => [connection],
    storageDegraded: false,
    templates: { list: () => [], libraryCount: () => 0 },
    getSharedQuery: () => ({ sql: 'SELECT id, note, extra FROM records', schema: 'app', revision: 1, controller: 'ai' }),
    async runSharedQuery() {
      return {
        model: { ok: true, columns, rows: modelRows ?? rows, rowCount: rows.length, truncated, elapsedMs: 1 },
        result: { columns, rows, truncated, elapsedMs: 1 },
        tables: ['records'],
        sql: 'SELECT id, note, extra FROM records',
        executionId: 'exec-1',
        status: 'succeeded',
      }
    },
  }
  const executions = { storageDegraded: false, get: () => undefined, annotate() {} }
  registerAiTools({
    defineTool,
    tools: { register(tool) { tools.set(tool.name, tool) } },
    ...context,
  }, service, executions, id => id === 'owner', () => rules)
  const execution = { agent: { session: { id: 'owner' } }, callId: 'c', rootCallId: 'r', signal: new AbortController().signal }
  return async () => JSON.parse(await tools.get('database_execute_sql').execute(
    { connectionId: 'c1', sql: 'SELECT id, note, extra FROM records' },
    execution,
  ))
}

test('should keep the inline result and write nothing when rows do not exceed the threshold', async () => {
  const fake = createFakeFs()
  const run = aiFixture({ context: { resultFiles: { enabled: true, maxRows: 30 }, fs: () => fake.fs, sessionCwd: () => WS } })
  const receipt = await run()
  assert.equal(receipt.file, undefined)
  assert.equal(receipt.warning, undefined)
  assert.deepEqual(receipt.rows[0], ['1'])
  assert.equal(receipt.rows.length, 25)
  assert.equal(fake.writes.length, 0)
})

test('should deliver a file when rows exactly equal the threshold', async () => {
  const fake = createFakeFs()
  const run = aiFixture({ rows: bigRows(500), context: { resultFiles: { enabled: true, maxRows: 500 }, fs: () => fake.fs, sessionCwd: () => WS } })
  const receipt = await run()
  // 服务端硬封顶 500 行，等于默认阈值 500 时必须交付，否则默认配置从不触发。
  assert.equal(receipt.rows, undefined)
  assert.equal(receipt.file.rowCount, 500)
  // 结果目录首次写入会顺带写一份自带 `.gitignore`，这里只数结果文件。
  assert.equal(fake.writes.filter(write => write.path.endsWith('.csv')).length, 1)
})

test('should describe the file as truncated instead of complete when the result was truncated', async () => {
  const fake = createFakeFs()
  const run = aiFixture({
    rows: bigRows(500),
    truncated: true,
    context: { resultFiles: { enabled: true, maxRows: 500 }, fs: () => fake.fs, sessionCwd: () => WS },
  })
  const receipt = await run()
  assert.match(receipt.message, /已返回的前 500 行已写入/)
  assert.match(receipt.message, /截断/)
  assert.doesNotMatch(receipt.message, /完整结果/)
  assert.equal(receipt.truncated, true)
})

test('should trigger file delivery when the CSV bytes exceed the fixed byte budget', async () => {
  const fake = createFakeFs()
  const wide = [['x'.repeat(40 * 1024)], ['y'.repeat(40 * 1024)]]
  const run = aiFixture({
    columns: ['payload'],
    rows: wide,
    context: { resultFiles: { enabled: true, maxRows: 500 }, fs: () => fake.fs, sessionCwd: () => WS },
  })
  const receipt = await run()
  assert.equal(receipt.rows, undefined)
  assert.equal(receipt.file.rowCount, 2)
  assert.ok(receipt.file.bytes > 64 * 1024)
})

test('should keep the inline result when neither the row nor the byte threshold is reached', async () => {
  const fake = createFakeFs()
  const run = aiFixture({ rows: bigRows(2), context: { resultFiles: { enabled: true, maxRows: 500 }, fs: () => fake.fs, sessionCwd: () => WS } })
  const receipt = await run()
  assert.deepEqual(receipt.rows, [['1'], ['2']])
  assert.equal(receipt.file, undefined)
  assert.equal(receipt.warning, undefined)
  assert.equal(fake.writes.length, 0)
})

test('should write the full result to a CSV file and drop inline rows when the threshold is exceeded', async () => {
  const fake = createFakeFs()
  const run = aiFixture({ context: { resultFiles: { enabled: true, maxRows: 10 }, fs: () => fake.fs, sessionCwd: () => WS } })
  const receipt = await run()
  assert.equal(receipt.rows, undefined)
  assert.equal(receipt.file.path, '.dsh/database-results/exec-1.csv')
  assert.equal(receipt.file.format, 'csv')
  assert.equal(receipt.file.rowCount, 25)
  assert.ok(receipt.file.bytes > 0)
  assert.deepEqual(receipt.columns, ['id'])
  assert.match(receipt.message, /已写入/)
  assert.equal(fake.writes.filter(write => write.path.endsWith('.csv')).length, 1)
  const content = fake.writes.filter(write => write.path.endsWith('.csv'))[0].content
  assert.equal(content.split('\n').length, 26)
  assert.ok(content.startsWith('\uFEFFid\n1\n'))
})

test('should redact the file exactly like the model-visible result outside SIT', async () => {
  const fake = createFakeFs()
  const run = aiFixture({
    environment: 'uat',
    columns: ['id', 'note', 'extra'],
    rows: bigRows(25, ['id', 'note', 'extra']),
    rules: [{ column: 'note', action: 'mask' }, { column: 'extra', action: 'omit' }],
    context: { resultFiles: { enabled: true, maxRows: 10 }, fs: () => fake.fs, sessionCwd: () => WS },
  })
  const receipt = await run()
  // 回执保留列与脱敏动作，但不含内联行；omit 列仍在 columns 中，仅文件不写。
  assert.equal(receipt.rows, undefined)
  assert.deepEqual(receipt.redaction, ['allow', 'mask', 'omit'])
  assert.equal(receipt.file.rowCount, 25)
  const content = fake.writes.filter(write => write.path.endsWith('.csv'))[0].content
  assert.ok(content.startsWith('\uFEFFid,note\n1,[REDACTED]\n'))
  assert.equal(content.includes('secret-value'), false)
  assert.equal(content.includes('extra'), false)
})

test('should fall back to the inline result with a warning when the fs service is unavailable', async () => {
  const run = aiFixture({ context: { resultFiles: { enabled: true, maxRows: 10 }, fs: () => undefined, sessionCwd: () => WS } })
  const receipt = await run()
  assert.equal(receipt.file, undefined)
  assert.match(receipt.warning, /完整结果未能写入/)
  assert.match(receipt.warning, /fs-unavailable/)
  assert.equal(receipt.rows.length, 25)
})

test('should fall back to the inline result with a warning when the workspace cwd is missing', async () => {
  const fake = createFakeFs()
  const run = aiFixture({ context: { resultFiles: { enabled: true, maxRows: 10 }, fs: () => fake.fs, sessionCwd: () => undefined } })
  const receipt = await run()
  assert.equal(receipt.file, undefined)
  assert.match(receipt.warning, /cwd-unavailable/)
  assert.equal(receipt.rows.length, 25)
  assert.equal(fake.writes.length, 0)
})

test('should keep the query successful and warn when the file write fails', async () => {
  const fake = createFakeFs({ failWrite: true })
  const run = aiFixture({ context: { resultFiles: { enabled: true, maxRows: 10 }, fs: () => fake.fs, sessionCwd: () => WS } })
  const receipt = await run()
  assert.equal(receipt.ok, true)
  assert.equal(receipt.file, undefined)
  assert.match(receipt.warning, /write-failed/)
  assert.equal(receipt.rows.length, 25)
})

test('should never write a file when the feature is disabled', async () => {
  const fake = createFakeFs()
  const run = aiFixture({ context: { resultFiles: { enabled: false, maxRows: 1 }, fs: () => fake.fs, sessionCwd: () => WS } })
  const receipt = await run()
  assert.equal(receipt.file, undefined)
  assert.equal(receipt.warning, undefined)
  assert.equal(receipt.rows.length, 25)
  assert.equal(fake.writes.length, 0)
})

test('should not deliver multi-statement results as files', async () => {
  const fake = createFakeFs()
  const tools = new Map()
  const connection = { id: 'c1', name: 'fixture', dialect: 'mysql', environment: 'sit', generation: 'g1', live: true, database: 'app', version: 'v1' }
  const service = {
    list: () => [connection],
    storageDegraded: false,
    templates: { list: () => [], libraryCount: () => 0 },
    getSharedQuery: () => ({ sql: 'SELECT 1; SELECT 2', schema: 'app', revision: 1, controller: 'ai' }),
    async runSharedQuery() {
      return {
        model: { ok: true, columns: ['n'], rows: [['2']], rowCount: 1, truncated: false, statements: [{ index: 0 }, { index: 1 }] },
        result: { columns: ['n'], rows: [['2']], batch: [{ columns: ['n'], rows: [['1']] }, { columns: ['n'], rows: [['2']] }], truncated: false, elapsedMs: 1 },
        tables: [],
        sql: 'SELECT 1; SELECT 2',
        executionId: 'exec-2',
        status: 'succeeded',
      }
    },
  }
  registerAiTools({
    defineTool,
    tools: { register(tool) { tools.set(tool.name, tool) } },
    resultFiles: { enabled: true, maxRows: 0 },
    fs: () => fake.fs,
    sessionCwd: () => WS,
  }, service, { storageDegraded: false, get: () => undefined, annotate() {} }, id => id === 'owner', () => [])
  const receipt = JSON.parse(await tools.get('database_execute_sql').execute(
    { connectionId: 'c1', sql: 'SELECT 1; SELECT 2' },
    { agent: { session: { id: 'owner' } }, signal: new AbortController().signal },
  ))
  assert.equal(receipt.file, undefined)
  assert.ok(Array.isArray(receipt.statements))
  assert.equal(fake.writes.length, 0)
})

test('should pass the host options through registerDatabase and use the session cwd', async t => {
  const oldHome = process.env.DSH_HOME
  const oldAppdata = process.env.APPDATA
  const directory = temporaryDirectory(t, 'database-result-file-')
  process.env.DSH_HOME = directory
  process.env.APPDATA = join(directory, 'appdata')
  const fake = createFakeFs()
  const routes = new Map(), tools = new Map()
  const ctx = {
    sessions: { get: id => id === 'conversation-a' ? { id, header: { cwd: WS } } : undefined },
    connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) },
    get: name => name === 'fs' ? fake.fs : undefined,
    webServer: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path) } },
    tools: { register: tool => tools.set(tool.name, tool) },
    on() { return () => {} },
  }
  const registration = registerDatabase(ctx, workerUrl, { resultFileMaxRows: 10 })
  t.after(async () => {
    await registration.dispose()
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    if (oldAppdata === undefined) delete process.env.APPDATA
    else process.env.APPDATA = oldAppdata
  })
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, {
    method: 'POST',
    body: { action: 'connect', input: connectionInput() },
  })).body)
  const receipt = JSON.parse(await tools.get('database_execute_sql').execute(
    { connectionId: connected.id, generation: connected.generation, schema: 'app', sql: 'SELECT MANY_ROWS' },
    { callId: 'call-1', rootCallId: 'root-1', agent: { session: { id: 'conversation-a' } }, signal: new AbortController().signal },
  ))
  assert.equal(receipt.rows, undefined)
  assert.equal(receipt.file.rowCount, 25)
  assert.match(receipt.file.path, /^\.dsh\/database-results\/.+\.csv$/)
  assert.equal(fake.writes.filter(write => write.path.endsWith('.csv')).length, 1)
  assert.equal(fake.writes.filter(write => write.path.endsWith('.csv'))[0].path, `${WS}/${receipt.file.path}`)
})

async function invoke(route, { method = 'GET', owner = 'conversation-a', body } = {}) {
  const payload = body ? Buffer.from(JSON.stringify(body)) : undefined
  return new Promise((resolve, reject) => {
    const response = {
      status: 200, headers: {}, body: '', destroyed: false, writableEnded: false,
      writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers) },
      end(text = '') { this.body += String(text); this.writableEnded = true; resolve(this) },
      once() {},
      off() {},
    }
    const request = {
      method,
      url: `/plugins/database/connections?conversationId=${owner}`,
      headers: body ? { 'content-type': 'application/json' } : {},
      async *[Symbol.asyncIterator]() { if (payload) yield payload },
    }
    try { route.handler(request, response) } catch (error) { reject(error) }
  })
}
