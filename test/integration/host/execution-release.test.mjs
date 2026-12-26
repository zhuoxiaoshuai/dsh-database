import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'
import { registerDatabase } from '../../../src/host/register.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { withEnv } from '../../support/with-env.mjs'
import { copyFileSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { SavedDatabaseConnections } from '../../../src/host/saved-connections.ts'
import { memoryPasswordProtector } from '../../support/memory-password-protector.ts'
import { ConnectionService, lastRunFromExecutions } from '../../../src/host/connection-service.ts'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { Readable } from 'node:stream'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { TextOperationRunner } from '../../../src/host/text-operation-runner.ts'
import { knowledgeExecutionApi } from '../../../src/host/knowledge-execution-api.ts'
import { connectionApi } from '../../../src/host/connection-api.ts'
import { executeKnowledgeRequest } from '../../../src/client/knowledge-sql-request.ts'
import { emptyExecutionDocument, updateExecutionDocument } from '../../../src/shared/execution-document.ts'
import { executeSql } from '../../../src/host/query.mjs'

// ---- database-result-file-delivery.test.mjs ----
{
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
  const connection = { id: 'c1', name: 'fixture', dialect: 'mysql', family: 'sql', environment, generation: 'g1', live: true, database: 'app', version: 'v1', health: 'ready', lastActive: true, hasPassword: false, readOnly: false }
  const service = {
    list: () => [connection],
    refs: () => [connection],
    ensureAiConnection: async () => {},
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
  registerV2CandidateTools({
    tools: { register(tool) { tools.set(tool.name, tool) } },
    ...context,
  }, service, executions, id => id === 'owner', () => rules)
  const execution = { agent: { session: { id: 'owner' } }, callId: 'c', rootCallId: 'r', signal: new AbortController().signal }
  return async () => JSON.parse(await tools.get('db_execute').execute(
    { connectionId: 'c1', command: 'SELECT id, note, extra FROM records' },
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
  assert.equal(fake.writes.length, 1)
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
  assert.equal(fake.writes.length, 1)
  const content = fake.writes[0].content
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
  const content = fake.writes[0].content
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
  const connection = { id: 'c1', name: 'fixture', dialect: 'mysql', family: 'sql', environment: 'sit', generation: 'g1', live: true, database: 'app', version: 'v1', health: 'ready', lastActive: true, hasPassword: false, readOnly: false }
  const service = {
    list: () => [connection],
    refs: () => [connection],
    ensureAiConnection: async () => {},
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
  registerV2CandidateTools({
    tools: { register(tool) { tools.set(tool.name, tool) } },
    resultFiles: { enabled: true, maxRows: 0 },
    fs: () => fake.fs,
    sessionCwd: () => WS,
  }, service, { storageDegraded: false, get: () => undefined, annotate() {} }, id => id === 'owner', () => [])
  const receipt = JSON.parse(await tools.get('db_execute').execute(
    { connectionId: 'c1', command: 'SELECT 1; SELECT 2' },
    { agent: { session: { id: 'owner' } }, signal: new AbortController().signal },
  ))
  assert.equal(receipt.file, undefined)
  assert.ok(Array.isArray(receipt.statements))
  assert.equal(fake.writes.length, 0)
})

test('should pass the host options through registerDatabase and use the session cwd', async t => {
  const directory = temporaryDirectory(t, 'database-result-file-')
  withEnv(t, { DSH_HOME: directory, APPDATA: join(directory, 'appdata') })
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
  })
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, {
    method: 'POST',
    body: { action: 'connect', input: connectionInput() },
  })).body)
  const receipt = JSON.parse(await tools.get('db_execute').execute(
    { connectionId: connected.id, generation: connected.generation, schema: 'app', command: 'SELECT MANY_ROWS' },
    { callId: 'call-1', rootCallId: 'root-1', agent: { session: { id: 'conversation-a' } }, signal: new AbortController().signal },
  ))
  assert.equal(receipt.rows, undefined)
  assert.equal(receipt.file.rowCount, 25)
  assert.match(receipt.file.path, /^\.dsh\/database-results\/.+\.csv$/)
  assert.equal(fake.writes.length, 1)
  assert.equal(fake.writes[0].path, `${WS}/${receipt.file.path}`)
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
}

// ---- database-saved-connections.test.mjs ----
{
const input = connectionInput()

const row = (id = 'connection-1') => ({
  id, name: input.name, dialect: input.dialect, environment: input.environment,
  database: input.database, version: 'MySQL 8', live: true, generation: 'generation-secret',
  sql: 'DROP TABLE sensitive', result: { rows: [['secret']] },
  settings: { ...input, password: input.password },
  workbench: {
    queryTabs: [{ id: 'tab-1', name: '草稿', sql: 'SELECT 1', result: { rows: [['secret']] } }],
    templates: ['SELECT   1'],
    history: ['SELECT 1'],
  },
})

function saveFixture(directory, value = row()) {
  new SavedDatabaseConnections(directory).save({ connections: [value], lastActiveId: value.id })
}

function saveLegacyWorkbench(directory, value = row()) {
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'database-workspace.json'), JSON.stringify({
    version: 2,
    lastActiveId: value.id,
    connections: [{
      id: value.id,
      settings: { ...input, password: undefined },
      workbench: value.workbench,
    }],
  }))
}

test('saved connection storage keeps only the allowlisted connection fields', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-fields-')
  t.after(cleanup)
  const store = new SavedDatabaseConnections(directory)
  store.save({ connections: [row()], lastActiveId: 'connection-1' })
  const persisted = JSON.parse(readFileSync(store.path, 'utf8'))
  assert.equal(persisted.version, 4)
  assert.deepEqual(Object.keys(persisted.connections[0]).sort(), ['id', 'settings'])
  assert.equal(Object.hasOwn(persisted.connections[0], 'live'), false)
  assert.equal(Object.hasOwn(persisted.connections[0], 'generation'), false)
  assert.equal(Object.hasOwn(persisted.connections[0], 'workbench'), false)
  assert.equal(Object.hasOwn(persisted.connections[0].settings, 'password'), false)
  assert.doesNotMatch(JSON.stringify(persisted), /secret|DROP TABLE|generation-secret|SELECT 1/)
})

test('legacy connection drafts migrate into the workspace layout', async t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-draft-migrate-')
  t.after(cleanup)
  saveLegacyWorkbench(directory)
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const first = service.snapshot().connections[0]
  assert.equal(first.workbench?.queryTabs?.[0].sql, 'SELECT 1')
  service.saveWorkbench(first.id, { queryTabs: [{ id: 'tab-2', name: 'A', sql: 'SELECT a' }], history: ['SELECT a'] })
  // 工作台布局全局一份：任何一次读取都看到同一份草稿。
  assert.equal(service.snapshot().connections[0].workbench?.queryTabs?.[0].sql, 'SELECT a')
  assert.equal(service.snapshot().connections[0].workbench?.queryTabs?.[0].sql, 'SELECT a')
  const persisted = JSON.parse(readFileSync(join(directory, 'database-workspace.json'), 'utf8'))
  assert.equal(Object.hasOwn(persisted.connections[0], 'workbench'), false)
})

test('workspace file is shared across conversations', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-shared-')
  t.after(cleanup)
  saveFixture(directory)
  assert.equal(new SavedDatabaseConnections(directory).load().connections.length, 1)
})

test('a damaged file is retained and cannot be overwritten', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-broken-')
  t.after(cleanup)
  const store = new SavedDatabaseConnections(directory)
  mkdirSync(directory, { recursive: true })
  writeFileSync(store.path, '{ damaged file', 'utf8')
  const before = readFileSync(store.path, 'utf8')

  assert.throws(() => store.load(), /原文件已保留/)
  assert.throws(() => store.save({ connections: [row()] }), /损坏，未覆盖原文件/)
  assert.equal(readFileSync(store.path, 'utf8'), before)
})

test('a damaged workspace file self-heals from the newest readable backup', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-heal-')
  t.after(cleanup)
  saveFixture(directory)
  const path = join(directory, 'database-workspace.json')
  copyFileSync(path, `${path}.1700000000000.bak`)
  writeFileSync(path, ' '.repeat(64), 'utf8')

  const store = new SavedDatabaseConnections(directory)
  assert.equal(store.load().connections.length, 1)
  // 主文件已回填成合法内容，损坏原件改名留证（不删除）
  assert.equal(JSON.parse(readFileSync(store.path, 'utf8')).connections.length, 1)
  assert.ok(readdirSync(directory).some(name => name.startsWith('database-workspace.json.corrupt-')))
  // 自愈后不再处于 broken：照常可以写盘
  store.save({ connections: [row('connection-2')] })
  assert.equal(JSON.parse(readFileSync(store.path, 'utf8')).connections[0].id, 'connection-2')
})

test('self-heal skips unreadable backups and prefers the newest readable one', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-heal-order-')
  t.after(cleanup)
  saveFixture(directory)
  const path = join(directory, 'database-workspace.json')
  const older = `${path}.1700000000000.bak`
  const newer = `${path}.1800000000000.bak`
  copyFileSync(path, older)
  writeFileSync(newer, '{ damaged backup', 'utf8')
  utimesSync(older, new Date('2026-01-01'), new Date('2026-01-01'))
  utimesSync(newer, new Date('2026-02-01'), new Date('2026-02-01'))
  writeFileSync(path, JSON.stringify({ version: 4, connections: 'not-an-array' }), 'utf8')

  assert.equal(new SavedDatabaseConnections(directory).load().connections.length, 1)
  // 坏备份不被当作恢复来源，也不会被删
  assert.equal(readFileSync(newer, 'utf8'), '{ damaged backup')
})

test('self-heal stands down when every backup is unusable', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-heal-none-')
  t.after(cleanup)
  saveFixture(directory)
  const path = join(directory, 'database-workspace.json')
  writeFileSync(`${path}.1700000000000.bak`, '{ damaged backup', 'utf8')
  writeFileSync(path, '+'.repeat(8), 'utf8')
  const store = new SavedDatabaseConnections(directory)

  assert.throws(() => store.load(), /原文件已保留/)
  assert.throws(() => store.save({ connections: [row()] }), /损坏，未覆盖原文件/)
  assert.equal(readFileSync(path, 'utf8'), '+'.repeat(8))
  assert.equal(readdirSync(directory).some(name => name.startsWith('database-workspace.json.corrupt-')), false)
})

test('legacy per-conversation files migrate into the workspace file', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-migrate-')
  t.after(cleanup)
  const legacyDir = join(directory, 'database-connections')
  mkdirSync(legacyDir, { recursive: true })
  writeFileSync(join(legacyDir, 'old.json'), JSON.stringify({ version: 1, owner: 'owner-a', connections: [{ id: 'connection-1', settings: { ...input, password: '' } }] }))
  const loaded = new SavedDatabaseConnections(directory).load()
  assert.equal(loaded.connections[0].id, 'connection-1')
  assert.ok(JSON.parse(readFileSync(join(directory, 'database-workspace.json'), 'utf8')).connections.length)
})

test('offline disconnect preserves a saved connection and remove deletes it', async t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-offline-')
  t.after(cleanup)
  saveFixture(directory)
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())

  assert.equal(service.list()[0].live, false)
  await service.disconnect('connection-1')
  assert.equal(service.list()[0].id, 'connection-1')
  await service.remove('connection-1')
  assert.deepEqual(service.list(), [])
})

test('saved connections survive service disposal and restore offline', async t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-restore-')
  t.after(cleanup)
  saveFixture(directory)
  const first = new ConnectionService(() => true, directory)
  assert.equal(first.list().length, 1)
  await first.dispose()
  const restored = new ConnectionService(() => true, directory)
  t.after(() => restored.dispose())
  assert.deepEqual(restored.list().map(({ id, live, generation }) => ({ id, live, generation })), [{ id: 'connection-1', live: false, generation: undefined }])
})

test('saved connections are readable without an active conversation', async t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-invalid-owner-')
  t.after(cleanup)
  saveFixture(directory)
  const service = new ConnectionService(owner => owner === 'owner-a', directory)
  t.after(() => service.dispose())

  // 认证由 webServer 路由 auth 准入承担；工作台读写不再以会话为门禁。
  assert.equal(service.list().length, 1)
  await service.disconnect('connection-1')
  await service.remove('connection-1')
  assert.deepEqual(service.list(), [])
})

test('remembered passwords are ciphertext only and can reopen a connection', async t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-password-')
  t.after(cleanup)
  const workerUrl = new URL(pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs')))
  const service = new ConnectionService(() => true, directory, workerUrl, memoryPasswordProtector)
  t.after(() => service.dispose())
  const connected = await service.open({ ...input, rememberPassword: true }, false)
  const persisted = readFileSync(join(directory, 'database-workspace.json'), 'utf8')
  assert.doesNotMatch(persisted, /secret/)
  assert.equal(connected.hasPassword, true)
  assert.match(persisted, /protectedPassword/)
  await service.dispose()
  const restored = new ConnectionService(() => true, directory, workerUrl, memoryPasswordProtector)
  t.after(() => restored.dispose())
  const live = await restored.open({ ...input, password: '', useSavedPassword: true, rememberPassword: true }, false, connected.id)
  assert.equal(live.live, true)
  assert.equal(live.id, connected.id)
  await restored.dispose()
  const again = new ConnectionService(() => true, directory, workerUrl, memoryPasswordProtector)
  t.after(() => again.dispose())
  await again.open({ ...input, password: '', useSavedPassword: true, rememberPassword: true }, false, connected.id)
  const deadline = Date.now() + 3000
  while (!again.list('owner-c').find(item => item.id === connected.id)?.live && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
  const restoredLive = again.list('owner-c').find(item => item.id === connected.id)
  assert.equal(restoredLive?.live, true)
})

test('reusing a live remembered login keeps the session and rejects concurrent updates', async t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-reuse-')
  t.after(cleanup)
  const workerUrl = new URL(pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs')))
  const service = new ConnectionService(() => true, directory, workerUrl, memoryPasswordProtector)
  t.after(() => service.dispose())
  const connected = await service.open({ ...input, rememberPassword: true }, false)
  const reused = await service.update(connected.id, { ...input, password: '', useSavedPassword: true, rememberPassword: true })
  assert.equal(reused.generation, connected.generation)
  assert.equal(reused.live, true)
  const renamed = await service.update(connected.id, { ...input, name: '127.0.0.1:1521', password: '', useSavedPassword: true, rememberPassword: true })
  assert.equal(renamed.name, '127.0.0.1:1521')
  assert.equal(renamed.generation, connected.generation)
  assert.equal(service.list().find(item => item.id === connected.id)?.name, '127.0.0.1:1521')
  const first = service.update(connected.id, { ...input, password: '', useSavedPassword: true, rememberPassword: true })
  await assert.rejects(service.update(connected.id, { ...input, password: '', useSavedPassword: true, rememberPassword: true }), error => error.code === 'connection_busy')
  assert.equal((await first).generation, connected.generation)
})

test('shared connection root merges other local DSH roots only once', t => {
  const { directory, cleanup } = temporaryDirectory('database-shared-root-')
  t.after(cleanup)
  const home = join(directory, 'home')
  const appdata = join(directory, 'AppData')
  const shared = join(home, 'database')
  const desktop = join(appdata, 'dsh-desktop', 'harness', 'database')
  mkdirSync(shared, { recursive: true })
  mkdirSync(desktop, { recursive: true })
  const settings = { ...input, password: undefined }
  writeFileSync(join(shared, 'database-workspace.json'), JSON.stringify({
    version: 4,
    connections: [{ id: 'shared-1', settings }, { id: 'both', settings }],
  }))
  const desktopFile = join(desktop, 'database-workspace.json')
  writeFileSync(desktopFile, JSON.stringify({
    version: 4,
    connections: [{ id: 'both', settings }, { id: 'desktop-1', settings }, { id: 'desktop-2', settings }],
  }))
  withEnv(t, { DSH_HOME: home, APPDATA: appdata })
  const store = new SavedDatabaseConnections()
  assert.equal(store.path, join(shared, 'database-workspace.json'))
  assert.deepEqual(store.load().connections.map(item => item.id), ['shared-1', 'both', 'desktop-1', 'desktop-2'])
  // 来源文件保留，便于回滚
  assert.equal(JSON.parse(readFileSync(desktopFile, 'utf8')).connections.length, 3)
  assert.ok(readdirSync(shared).some(name => name.endsWith('.bak')))
  // 合并后删除的连接不会被再次导入
  store.save({ connections: [{ id: 'shared-1', settings }] })
  assert.deepEqual(new SavedDatabaseConnections().load().connections.map(item => item.id), ['shared-1'])
})

test('one invalid saved connection does not drop the rest', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-skip-bad-')
  t.after(cleanup)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'database-workspace.json'), JSON.stringify({
    version: 3,
    connections: [
      { id: 'bad', settings: { dialect: 'mysql' } },
      { id: 'keep-me', settings: { ...input, password: undefined } },
    ],
  }))
  const loaded = new SavedDatabaseConnections(directory).load()
  assert.deepEqual(loaded.connections.map(row => row.id), ['keep-me'])
})

test('snapshot still lists connections when the workspace layout is unreadable', t => {
  const { directory, cleanup } = temporaryDirectory('database-saved-layout-')
  t.after(cleanup)
  saveFixture(directory)
  writeFileSync(join(directory, 'workspace-workbench.json'), '{ damaged', 'utf8')
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  assert.equal(service.snapshot().connections[0].id, 'connection-1')
})

test('importConnections saves offline drafts, dedupes, and never stores passwords', async t => {
  const { directory, cleanup } = temporaryDirectory('database-import-')
  t.after(cleanup)
  const service = new ConnectionService(() => true, directory, undefined, memoryPasswordProtector)
  t.after(() => service.dispose())
  const first = service.importConnections([
    { name: 'navicat-1', dialect: 'mysql', host: '10.0.0.1', port: 3306, username: 'root' },
    { name: 'navicat-1b', dialect: 'mysql', host: '10.0.0.1', port: 3306, username: 'root', password: 'leaked' },
    { name: 'app-db', dialect: 'mysql', host: '10.0.0.1', port: 3306, database: 'app', username: 'root' },
    { dialect: 'oracle', host: '10.0.0.2', port: 1521, username: 'scott' },
    { name: 'orcl', dialect: 'oracle', host: '10.0.0.2', port: 1521, database: 'ORCLPDB1', username: 'scott', oracleMode: 'service' },
  ])
  assert.equal(first.created.length, 3)
  assert.equal(first.skipped.length, 2)
  assert.equal(first.skipped.filter(item => item.reason === 'duplicate').length, 0)
  assert.ok(first.skipped.some(item => /导入不接收/.test(item.message || '')))
  assert.ok(first.skipped.some(item => item.reason === 'invalid' && /Oracle/.test(item.message || '')))
  assert.equal(first.created.every(item => item.hasPassword === false && item.live === false), true)
  const persisted = JSON.parse(readFileSync(join(directory, 'database-workspace.json'), 'utf8'))
  assert.equal(JSON.stringify(persisted).includes('leaked'), false)
  assert.equal(persisted.connections.every(row => !row.protectedPassword), true)
  const again = service.importConnections([
    { dialect: 'mysql', host: '10.0.0.1', port: 3306, database: 'app', username: 'root' },
    { dialect: 'oracle', host: '10.0.0.2', port: 1521, database: 'ORCLPDB1', username: 'scott', oracleMode: 'service' },
  ])
  assert.equal(again.created.length, 0)
  assert.equal(again.skipped.every(item => item.reason === 'duplicate'), true)
  await assert.rejects(service.open({
    name: 'x', dialect: 'mysql', host: '10.0.0.1', port: 3306, database: '', oracleMode: 'service', username: 'root', password: '', environment: 'sit',
  }, false), /请输入密码/)
})

test('organize persists folder structure, connection order, and survives restart', async (t) => {
  const { directory, cleanup } = temporaryDirectory('database-organize-')
  t.after(cleanup)
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const { created } = service.importConnections([
    { name: 'first', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', username: 'reader' },
    { name: 'second', dialect: 'mysql', host: 'db.test', port: 3306, database: 'hr', username: 'reader' },
  ])
  assert.equal(created.length, 2)
  const [first, second] = created

  const snapshot = service.organizeWorkspace({
    folders: [{ id: 'f1', name: '生产库' }, { id: 'f2', name: '归档', parentId: 'f1' }],
    connections: [{ id: second.id, folderId: 'f2' }, { id: first.id }],
  })
  assert.deepEqual(snapshot.folders.map(folder => folder.id), ['f1', 'f2'])
  assert.deepEqual(snapshot.connections.map(row => [row.id, row.folderId]), [[second.id, 'f2'], [first.id, undefined]])
  const persisted = JSON.parse(readFileSync(join(directory, 'database-workspace.json'), 'utf8'))
  assert.equal(persisted.version, 4)
  assert.deepEqual(persisted.folders.map(folder => folder.id), ['f1', 'f2'])
  assert.equal(persisted.connections[0].folderId, 'f2')

  await service.dispose()
  const restored = new ConnectionService(() => true, directory)
  t.after(() => restored.dispose())
  const reloaded = restored.snapshot()
  assert.deepEqual(reloaded.folders.map(folder => folder.name), ['生产库', '归档'])
  assert.deepEqual(reloaded.connections.map(row => [row.id, row.folderId]), [[second.id, 'f2'], [first.id, undefined]])
})

test('organize rejects invalid input without touching the workspace file', (t) => {
  const { directory, cleanup } = temporaryDirectory('database-organize-invalid-')
  t.after(cleanup)
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const { created } = service.importConnections([
    { name: 'first', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', username: 'reader' },
  ])
  const before = readFileSync(join(directory, 'database-workspace.json'), 'utf8')
  const id = created[0].id
  assert.throws(() => service.organizeWorkspace({ folders: [{ id: 'f1', name: 'A', parentId: 'missing' }], connections: [{ id }] }), /上级不存在/)
  assert.throws(() => service.organizeWorkspace({ folders: [], connections: [] }), /必须包含全部连接/)
  assert.throws(() => service.organizeWorkspace({ folders: [], connections: [{ id: 'unknown' }] }), /未知或重复的连接/)
  assert.throws(() => service.organizeWorkspace({ folders: [], connections: [{ id, folderId: 'missing' }] }), /所属文件夹不存在/)
  assert.equal(readFileSync(join(directory, 'database-workspace.json'), 'utf8'), before)
})

test('legacy workspace without folders loads with root-level connections', (t) => {
  const { directory, cleanup } = temporaryDirectory('database-legacy-folders-')
  t.after(cleanup)
  saveFixture(directory)
  const service = new ConnectionService(() => true, directory)
  t.after(() => service.dispose())
  const snapshot = service.snapshot()
  assert.equal(snapshot.folders, undefined)
  assert.equal(snapshot.connections[0].folderId, undefined)
})
}

// ---- execution-release.test.mjs ----
{
const result = (value = 'value') => ({ columns: ['note'], rows: [[value]], truncated: false, elapsedMs: 1 })

test('execution release tombstones late results and clears persisted previews', async t => {
  const store = new ExecutionStore(temporaryDirectory(t, 'execution-tombstone-'))
  const finished = store.create({ conversationId: 'c1', operation: 'query' })
  store.complete(finished.executionId, 'succeeded', 'ok', result('first'))
  const running = store.create({ conversationId: 'c1', operation: 'query' })
  store.releaseConversation('c1')
  store.complete(finished.executionId, 'succeeded', 'late', result('second'))
  store.complete(running.executionId, 'succeeded', 'late', result('third'))
  assert.equal(store.get(finished.executionId, true).resultMissing, true)
  assert.equal(store.get(running.executionId, true).resultMissing, true)
  assert.equal(store.get(finished.executionId).resultPersisted, false)
  assert.equal(store.get(finished.executionId).events.some(event => event.kind === 'late-result'), false)
  const fresh = store.create({ conversationId: 'c1', operation: 'query' })
  store.complete(fresh.executionId, 'succeeded', 'ok', result('fresh'))
  assert.equal(store.get(fresh.executionId, true).result.rows[0][0], 'fresh')
  await store.dispose()
})

test('native partial receipts survive JSON, recovery and valid long-document identity', async t => {
// Audit evidence only. Real document/execution/transport logic, controlled driver;
// no network, business database, product file, or existing workspace data is used.
const root = temporaryDirectory(t, 'receipt-root-causes-')
const store = new ExecutionStore(root)
const owner = 'root-cause-audit'
const connection = { id: 'fixture', name: 'fixture', dialect: 'oracle', database: 'APP', environment: 'sit', live: true, generation: 'g' }
const fullText = 'SELECT 1 /*' + 'x'.repeat(70000) + '*/'
let document = updateExecutionDocument(emptyExecutionDocument('oracle', { schema: 'APP' }), fullText, 'user', 1)
let behavior = 'success', dispatches = 0
const sent = []
globalThis.__rootCauseAuditSql = sent
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier !== 'oracledb') return next(specifier, context)
  const source = `export default { DB_TYPE_NUMBER: 2, getConnection: async () => ({close:async()=>{},execute:async(sql)=>{
    if(sql.startsWith('ALTER SESSION'))return {};
    globalThis.__rootCauseAuditSql.push(sql);
    if(sql==='UPDATE a SET n=1')return {rowsAffected:1};
    throw Object.assign(new Error('controlled interruption'),{code:'NJS-500'});
  }}) }`
  return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true }
} })
const runner = new TextOperationRunner({
  executions: store, valid: value => value === undefined || value === owner,
  connection: id => id === connection.id ? connection : undefined,
  document: () => document, acquireRun: () => 'lease', releaseRun: () => {},
  async send(_owner, _id, _generation, prepared, signal, hooks) {
    hooks?.beforeDispatch?.(); hooks?.onDispatched?.(); dispatches++
    if (behavior === 'success') return { columns: ['x'], rows: [['1']], elapsedMs: 1, truncated: false }
    return executeSql(prepared.input, { dialect: 'oracle', username: 'fixture' }, signal)
  },
})

class CaptureResponse extends EventEmitter {
  destroyed = false
  writableEnded = false
  headersSent = false
  frames = []
  writeHead(status) { this.headersSent = true; this.status = status }
  write(chunk) { this.frames.push(JSON.parse(String(chunk))); return true }
  end(body) { this.writableEnded = true; if (body) this.body = JSON.parse(body) }
}

const output = {}
const originalFetch = globalThis.fetch
try {
  // Human edits are explicitly unlimited. Execute a small selection from that
  // valid full document, through the actual runner and record creation path.
  assert.equal(document.text.length, fullText.length)
  const reply = await runner.run({owner,connectionId:connection.id,generation:connection.generation,text:'SELECT 1',initiator:'user',callId:'document-run',queryRevision:document.revision,context:document.context,options:{sql:{sourceKind:'sql',entry:'shared-query'}}})
  const record = store.get( reply.executionId, true)
  const matched = lastRunFromExecutions(store.list(owner), { connectionId: connection.id, generation: connection.generation,
    revision: document.revision, text: document.text, schema: 'APP', controller: 'user' }, id => store.get( id, true)?.result)
  assert.equal(record.status, 'succeeded')
  assert.equal(record.documentText.length, fullText.length)
  assert.equal(record.identity.documentText.length, fullText.length)
  assert.equal(matched.lastExecutionId, reply.executionId)
  const reloaded = new ExecutionStore(root)
  try {
    const restored = reloaded.get( reply.executionId, true)
    assert.equal(restored.identity.documentText, document.text)
    assert.equal(lastRunFromExecutions(reloaded.list(owner), { connectionId: connection.id, generation: connection.generation,
      revision: document.revision, text: document.text, schema: 'APP', controller: 'user' }, id => reloaded.get( id, true)?.result).lastExecutionId, reply.executionId)
  } finally { await reloaded.dispose() }
  output.documentIdentity = { humanDocumentLength: document.text.length, executedSelection: record.identity.executedSql,
    recordDocumentLength: record.documentText.length, identityDocumentLength: record.identity.documentText.length,
    executionStatus: record.status, lastRunMatched: !!matched }

  behavior = 'partial'
  const transport = []
  for (const dropTerminal of [false, true]) {
    const before = dispatches
    let captured, recoveredRecord
    globalThis.fetch = async (_url, init) => {
      const response = new CaptureResponse()
      await knowledgeExecutionApi({ executeText: (...args) => runner.run(...args) }, store, JSON.parse(init.body), response)
      captured = response.frames
      return new Response(captured.filter(frame => !dropTerminal || frame.type === 'accepted').map(frame => JSON.stringify(frame) + '\n').join(''),
        { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } })
    }
    const request = async body => {
      assert.equal(body.action, 'execution-get')
      recoveredRecord = store.get( body.executionId, true)
      return recoveredRecord
    }
    let caught
    try {
      await executeKnowledgeRequest('http://in-memory.invalid', request, connection,
        'UPDATE a SET n=1; UPDATE b SET n=2', { signal: new AbortController().signal, stopSignal: new AbortController().signal })
    } catch (error) { caught = error }
    const terminal = captured.find(frame => frame.type === 'error')
    const saved = store.get( terminal.executionId, true)
    assert.equal(terminal.batch[0].affectedRows, 1)
    assert.equal(saved.status, 'unknown')
    assert.equal(saved.result.batch[0].affectedRows, 1)
    assert.equal(dispatches - before, 1)
    assert.ok(caught)
    assert.equal(caught.batch?.[0]?.affectedRows, 1)
    transport.push({ dropTerminal, dispatches: dispatches - before, terminalBatchAffectedRows: terminal.batch.map(item => item.affectedRows),
      storedStatus: saved.status, storedHasPartialResult: !!saved.result, recoveryRead: !!recoveredRecord,
      clientBatchAffectedRows: caught.batch?.map(item => item.affectedRows) ?? [], clientEffect: caught.effect })
  }
  output.partialReceipt = { controlledDriverSql: sent, scenarios: transport }

  // The ordinary JSON API has its own independent steps-gated projection.
  // Use the real manual entry in the runner and capture the error before the
  // actual API serializes it; no HTTP server or socket is needed.
  let serviceError
  const req = Readable.from([Buffer.from(JSON.stringify({ action: 'manual-query', id: connection.id,
    generation: connection.generation, input: { sql: 'UPDATE a SET n=1; UPDATE b SET n=2', schema: 'APP' } }))])
  req.method = 'POST'; req.headers = { 'content-type': 'application/json' }
  const response = new CaptureResponse(), before = dispatches
  await connectionApi({ async request(id, generation, action, input, signal) {
    try { return await runner.run({connectionId:id,generation,text:input.sql,signal,initiator:'user',context:{schema:input.schema},options:{sql:{sourceKind:'sql',entry:action,input}}}) }
    catch (error) { serviceError = error; throw error }
  } }, store, owner, req, response)
  assert.equal(serviceError.batch[0].affectedRows, 1)
  assert.equal(response.body.batch[0].affectedRows, 1)
  assert.equal(dispatches - before, 1)
  output.genericHttp = { dispatches: dispatches - before, serviceBatchAffectedRows: serviceError.batch.map(item => item.affectedRows),
    serviceHasSteps: Array.isArray(serviceError.steps), httpHasBatch: Array.isArray(response.body.batch), httpEffect: response.body.effect }
} finally {
  globalThis.fetch = originalFetch
  hook.deregister()
  delete globalThis.__rootCauseAuditSql
  await store.dispose()
}

})
}
