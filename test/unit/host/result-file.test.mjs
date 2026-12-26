import test from 'node:test'
import assert from 'node:assert/strict'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'
import { REDACTION_ACTION_OPTIONS, redactionRulesForSave, redactionRulesFromSettings } from '../../../src/client/workspace/connection/redaction-rule-form.ts'
import { SchemaCache } from '../../../src/client/schema/schema-cache.ts'
import { blendLiveConnection, mergeWorkspaceConnections, refreshCatalogLayer } from '../../../src/client/schema/refresh.ts'
import { DRIVER_TIMEOUTS, HOST_TIMEOUTS, connectTimeoutMessage, hostDeadlineFor, hostTimeoutMessage } from '../../../src/host/request-timeouts.mjs'
import { resultCsvExceedsBytes, writeResultFile } from '../../../src/host/result-file.ts'
import { createSessionManager, SESSION_QUOTA } from '../../../src/host/session-manager.mjs'
import { getDataSource } from '../../../src/host/data-sources/sql-registry.mjs'

// ---- redaction-hot-reload.test.mjs ----
{
/** 最小 SQL AI 端口：只提供 database_execute_sql 的读取路径所需方法。 */
function fixture() {
  const tools = new Map()
  const connections = [{
    id: 'c1', name: 'fixture', dialect: 'mysql', family: 'sql', environment: 'uat',
    generation: 'g1', live: true, database: 'app', version: 'fixture-1',
    health: 'ready', lastActive: true, hasPassword: false, readOnly: false,
  }]
  const executions = { storageDegraded: false, get: () => undefined, annotate() {} }
  const service = {
    list: () => connections,
    refs: () => connections,
    ensureAiConnection: async () => {},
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
  registerV2CandidateTools(
    { tools: { register(tool) { tools.set(tool.name, tool) } } },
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
  const run = async () => JSON.parse(await app.tools.get('db_execute').execute(
    { connectionId: 'c1', command: 'SELECT id, note FROM records' },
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
}

// ---- redaction-rule-form.test.mjs ----
{
test('should return an empty list when the connection has no saved rules', () => {
  assert.deepEqual(redactionRulesFromSettings(undefined), [])
  assert.deepEqual(redactionRulesFromSettings({}), [])
  assert.deepEqual(redactionRulesFromSettings({ redactionRules: undefined }), [])
})

test('should keep saved rule fields and copy them when editing', () => {
  const saved = [{ schema: 'app', table: 'orders', column: 'amount', action: 'mask' }, { column: 'note', action: 'omit' }]
  const draft = redactionRulesFromSettings({ redactionRules: saved })
  assert.deepEqual(draft, saved)
  assert.notEqual(draft[0], saved[0])
  draft[0].column = 'changed'
  assert.equal(saved[0].column, 'amount')
})

test('should allow an explicitly empty rule list when saving', () => {
  assert.deepEqual(redactionRulesForSave([]), { ok: true, rules: [] })
  assert.deepEqual(redactionRulesForSave(undefined), { ok: true, rules: [] })
})

test('should trim rule fields and drop blank optional names before saving', () => {
  assert.deepEqual(
    redactionRulesForSave([{ schema: ' app ', table: ' orders ', column: ' amount ', action: 'mask' }]),
    { ok: true, rules: [{ schema: 'app', table: 'orders', column: 'amount', action: 'mask' }] },
  )
  assert.deepEqual(
    redactionRulesForSave([{ column: ' note ', action: 'allow' }]),
    { ok: true, rules: [{ column: 'note', action: 'allow' }] },
  )
})

test('should reject a blank column when saving the form', () => {
  for (const column of ['', '   ']) {
    const result = redactionRulesForSave([{ column, action: 'mask' }])
    assert.equal(result.ok, false)
    assert.match(result.error, /第 1 条.*列名/)
  }
})

test('should reject an unknown action when saving the form', () => {
  const result = redactionRulesForSave([{ column: 'amount', action: 'deny' }])
  assert.equal(result.ok, false)
  assert.match(result.error, /第 1 条.*动作/)
})

test('should expose Chinese labels for every action when rendering the selector', () => {
  assert.deepEqual(REDACTION_ACTION_OPTIONS.map(option => option.value), ['mask', 'omit', 'allow'])
  assert.deepEqual(REDACTION_ACTION_OPTIONS.map(option => option.label), ['掩码', '省略', '允许'])
})
}

// ---- refresh-coordinator.test.mjs ----
{
test('connection status changes refresh without replacing generation or local drafts', () => {
  const previous = {id:'c',dialect:'mysql',generation:'g',live:true,name:'db',environment:'sit',database:'app',version:'8',health:'ok',workbench:{queryTabs:[{id:'draft',sql:'SELECT draft'}]}}
  for (const health of ['degraded','failed']) {
    const next = {...previous,health,workbench:undefined}
    const merged = mergeWorkspaceConnections([previous],[next])[0]
    assert.notEqual(merged,previous)
    assert.equal(merged.health,health)
    assert.equal(merged.generation,'g')
    assert.equal(merged.workbench.queryTabs[0].sql,'SELECT draft')
  }
})

test('refresh keeps the previous snapshot until replacement succeeds', async () => {
  let calls = 0
  let release
  const catalog = async () => {
    calls += 1
    if (calls === 1) return { items: [{ name: 'old' }], more: false, collectedAt: '', source: 'test' }
    await new Promise(resolve => { release = resolve })
    return { items: [{ name: 'fresh' }], more: false, collectedAt: '', source: 'test' }
  }
  const cache = new SchemaCache(catalog)
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  await cache.loadSchemas(connection)
  const pending = cache.loadSchemas(connection, { refresh: true })
  assert.equal(cache.schemasSnapshot(connection)?.[0]?.name, 'old')
  release?.()
  await pending
  assert.equal(cache.schemasSnapshot(connection)?.[0]?.name, 'fresh')
})

test('connection refresh also reloads loaded schemas but not siblings or table details', async () => {
  const calls = []
  let externalDdl = false
  const catalog = async (_connection, input) => {
    calls.push(`${_connection.id}:${input.kind}:${input.schema || ''}:${input.table || ''}`)
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false, collectedAt: '', source: 'test' }
    if (input.kind === 'tables') return { items: externalDdl ? [{ name: 'orders', kind: 'BASE TABLE' }, { name: 'invoices', kind: 'BASE TABLE' }] : [{ name: 'orders', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
    return { columns: [{ name: 'id' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog)
  const first = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: true }
  const second = { id: 'c2', generation: 'g1', dialect: 'mysql', name: 'n2', environment: 'sit', database: 'app', version: '8', live: true }
  await cache.loadSchemas(first)
  await cache.loadTables(first, 'app')
  await cache.loadTable(first, 'app', 'orders')
  await cache.loadTables(second, 'app')
  // 外部 DDL 新加了表：连接层刷新必须带上已加载的库，否则左树永远停在旧表列表。
  externalDdl = true
  calls.length = 0
  await refreshCatalogLayer(cache, first, { layer: 'connection' })
  assert.deepEqual(calls, ['c1:schemas::', 'c1:tables:app:'])
  assert.deepEqual(cache.tablesSnapshot(first, 'app')?.map(row => row.name), ['orders', 'invoices'])
  // 同级连接与表详情不被顺带刷新：刷新只沿本连接已加载的层次往下走。
  assert.deepEqual(cache.tablesSnapshot(second, 'app')?.map(row => row.name), ['orders'])
  assert.equal(cache.detailSnapshot(first, 'app', 'orders')?.columns?.[0]?.name, 'id')
  calls.length = 0
  await refreshCatalogLayer(cache, first, { layer: 'database', schema: 'app' })
  assert.deepEqual(calls, ['c1:tables:app:'])
  assert.ok(cache.detailSnapshot(first, 'app', 'orders'))
})

test('workspace merge keeps unchanged connection object identity', () => {
  const first = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: true, workbench: { schema: 'app' } }
  const listed = [{ ...first }, { id: 'c2', generation: 'g1', dialect: 'mysql', name: 'other', environment: 'sit', database: 'app', version: '8', live: false }]
  const merged = mergeWorkspaceConnections([first], listed)
  assert.equal(merged[0], first)
  assert.equal(merged[1].id, 'c2')
})

test('workspace merge follows server order when connections were reordered', () => {
  const first = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: true }
  const second = { id: 'c2', generation: 'g1', dialect: 'mysql', name: 'other', environment: 'sit', database: 'app', version: '8', live: false }
  const merged = mergeWorkspaceConnections([first, second], [second, first])
  assert.deepEqual(merged.map(row => row.id), ['c2', 'c1'])
  assert.equal(merged[0], second)
  assert.equal(merged[1], first)
})

test('workspace merge refreshes a connection when only its folder changed', () => {
  const previous = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: false }
  const listed = { ...previous, folderId: 'f1' }
  const merged = mergeWorkspaceConnections([previous], [listed])
  assert.equal(merged[0].folderId, 'f1')
  assert.notEqual(merged[0], previous)
  const back = mergeWorkspaceConnections(merged, [{ ...previous }])
  assert.equal(back[0].folderId, undefined)
})

test('blend adopts cleared server filter when snapshot omits visibleSchemas', () => {
  const previous = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: false, workbench: { schema: 'app', visibleSchemas: ['app', 'hr'] } }
  const next = { id: 'c1', generation: 'g2', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8.4', live: true, workbench: { schema: 'app' } }
  const blended = blendLiveConnection(previous, next)
  assert.equal(blended.live, true)
  assert.equal(blended.generation, 'g2')
  assert.equal(blended.workbench?.visibleSchemas, undefined)
})

test('blend adopts newer shared server filter', () => {
  const previous = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: true, workbench: { schema: 'app', visibleSchemas: [] } }
  const fresh = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: true, workbench: { schema: 'app', visibleSchemas: ['app'] } }
  const merged = mergeWorkspaceConnections([previous], [fresh])
  assert.deepEqual(merged[0].workbench?.visibleSchemas, ['app'])
})
}

// ---- request-timeouts.test.mjs ----
{
test('host deadlines cover probe/catalog/query stages separately', () => {
  assert.equal(hostDeadlineFor('catalog'), HOST_TIMEOUTS.catalog)
  assert.equal(hostDeadlineFor('query'), HOST_TIMEOUTS.query)
  // 人工 SQL 不注入插件执行超时（见 README「Human SQL goes directly to the driver without ...
  // plugin execution timeouts」）。代价是配额会被长查询持续占用，取消或断开后才回收。
  assert.equal(hostDeadlineFor('manual-query'), Infinity)
  assert.equal(hostDeadlineFor('browse'), HOST_TIMEOUTS.query)
  assert.equal(hostDeadlineFor('maintenance'), HOST_TIMEOUTS.maintenance)
  assert.equal(hostDeadlineFor('connect'), HOST_TIMEOUTS.connect)
  assert.equal(hostDeadlineFor('reconnect'), HOST_TIMEOUTS.connect)
  assert.equal(hostDeadlineFor('revive'), HOST_TIMEOUTS.connect)
  assert.ok(HOST_TIMEOUTS.catalog < HOST_TIMEOUTS.query)
  assert.ok(HOST_TIMEOUTS.query < HOST_TIMEOUTS.maintenance)
  assert.ok(DRIVER_TIMEOUTS.metadata < HOST_TIMEOUTS.catalog)
  assert.ok(DRIVER_TIMEOUTS.query < HOST_TIMEOUTS.query)
  assert.ok(DRIVER_TIMEOUTS.write < HOST_TIMEOUTS.query)
  assert.ok(DRIVER_TIMEOUTS.write > DRIVER_TIMEOUTS.query)
  assert.ok(DRIVER_TIMEOUTS.connectProbe < HOST_TIMEOUTS.connectTest)
  assert.ok(DRIVER_TIMEOUTS.connect < HOST_TIMEOUTS.connect)
  assert.match(hostTimeoutMessage('catalog'), /元数据/)
  assert.match(hostTimeoutMessage('query'), /查询/)
  assert.match(hostTimeoutMessage('query'), /已超时/)
  assert.equal(/已取消/.test(hostTimeoutMessage('query')), false)
  assert.match(hostTimeoutMessage('maintenance'), /维护超时/)
  assert.match(connectTimeoutMessage(true), /10 秒/)
  assert.match(connectTimeoutMessage(false), /15 秒/)
  assert.notEqual(hostTimeoutMessage('catalog'), hostTimeoutMessage('query'))
  assert.notEqual(hostTimeoutMessage('query'), hostTimeoutMessage('maintenance'))
})

test('table statistics use their own timeout and message', () => {
  assert.equal(hostDeadlineFor('table-stats'), HOST_TIMEOUTS.tableStats)
  assert.match(hostTimeoutMessage('table-stats'), /表统计/)
})
}

// ---- result-file.test.mjs ----
{
const CWD = '/ws'
/** CSV 落盘固定前置的 UTF-8 BOM，与 buildCsv 保持一致。 */
const BOM = '\uFEFF'

/** 归一化为绝对 posix 路径，供 fake fs 使用。 */
function normalizePath(path, cwd = CWD) {
  const base = path.startsWith('/') ? path : `${cwd}/${path}`
  const parts = []
  for (const part of base.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') { parts.pop(); continue }
    parts.push(part)
  }
  return `/${parts.join('/')}`
}

/** 最小结构化 fs 假实现：只覆盖写入器用到的方法。 */
function createFakeFs(initial = {}, overrides = {}) {
  const files = new Map(Object.entries(initial).map(([path, value]) => [path, { content: value.content, mtimeMs: value.mtimeMs ?? 0 }]))
  const deleted = []
  let clock = 1000
  const fs = {
    resolve: async (path, opts = {}) => ({ targetKey: normalizePath(path, opts.cwd ?? CWD), displayPath: path }),
    contains: (parent, child) => child.targetKey === parent.targetKey || child.targetKey.startsWith(`${parent.targetKey}/`),
    listDir: async target => {
      const prefix = `${target.targetKey}/`
      return [...files.keys()]
        .filter(path => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
        .map(path => ({ name: path.slice(prefix.length), type: 'file', target: { targetKey: path, displayPath: path } }))
        .sort((left, right) => left.name.localeCompare(right.name))
    },
    stat: async target => {
      const file = files.get(target.targetKey)
      return file ? { type: 'file', mtimeMs: file.mtimeMs } : undefined
    },
    writeText: async (target, content) => {
      if (overrides.failWrite) throw new Error('write denied')
      files.set(target.targetKey, { content, mtimeMs: ++clock })
      return { operation: 'create' }
    },
    deleteFile: async target => {
      if (overrides.failDelete) throw new Error('delete denied')
      files.delete(target.targetKey)
      deleted.push(target.targetKey)
      return { before: null }
    },
  }
  return { fs, files, deleted, read: path => files.get(normalizePath(path))?.content }
}

function input(fake, extra = {}) {
  return { fs: fake.fs, cwd: CWD, executionId: 'run-1', columns: ['id', 'note'], rows: [], ...extra }
}

test('should serialize header and escape comma, quote, LF and CR when writing CSV', async () => {
  const fake = createFakeFs()
  const rows = [
    [1, 'plain'],
    [2, 'a,b'],
    [3, 'say "hi"'],
    [4, null],
    [5, 'line1\nline2'],
    [6, 'carriage\rreturn'],
    [7, { a: 1 }],
    [8, [1, 2]],
    [9, true],
  ]
  const outcome = await writeResultFile(input(fake, { columns: ['id', 'note'], rows }))
  assert.equal(outcome.ok, true)
  assert.equal(outcome.format, 'csv')
  assert.equal(outcome.rowCount, rows.length)
  const expected = [
    'id,note',
    '1,plain',
    '2,"a,b"',
    '3,"say ""hi"""',
    '4,',
    '5,"line1\nline2"',
    '6,"carriage\rreturn"',
    '7,"{""a"":1}"',
    '8,"[1,2]"',
    '9,true',
  ].join('\n')
  const content = fake.read('.dsh/database-results/run-1.csv')
  assert.equal(content, `${BOM}${expected}`)
  assert.equal(outcome.bytes, Buffer.byteLength(`${BOM}${expected}`, 'utf8'))
})

test('should quote header fields containing commas', async () => {
  const fake = createFakeFs()
  const outcome = await writeResultFile(input(fake, { columns: ['a,b', 'c'], rows: [['1', '2']] }))
  assert.equal(outcome.ok, true)
  assert.equal(fake.read('.dsh/database-results/run-1.csv'), `${BOM}"a,b",c\n1,2`)
})

test('should replace masked cells with the fixed redaction marker', async () => {
  const fake = createFakeFs()
  const rows = [[1, { masked: true, type: 'string', length: 5 }], [2, { masked: true, type: 'null' }]]
  const outcome = await writeResultFile(input(fake, { rows }))
  assert.equal(outcome.ok, true)
  assert.equal(fake.read('.dsh/database-results/run-1.csv'), `${BOM}id,note\n1,[REDACTED]\n2,[REDACTED]`)
})

test('should neutralize spreadsheet formula injection in string cells', async () => {
  const fake = createFakeFs()
  const rows = [
    [1, '=1+1'],
    [2, '+SUM(A1)'],
    [3, '-2+3'],
    [4, '@cmd'],
    [5, '\tfoo'],
    [6, '\rfoo'],
    [7, ' =1+1'],
    [8, '=cmd,1'],
    [9, 'plain'],
    [10, null],
    [11, { masked: true, type: 'string' }],
    [12, -2],
    [13, true],
  ]
  const outcome = await writeResultFile(input(fake, { rows }))
  assert.equal(outcome.ok, true)
  const expected = [
    'id,note',
    "1,'=1+1",
    "2,'+SUM(A1)",
    "3,'-2+3",
    "4,'@cmd",
    "5,'\tfoo",
    "6,\"'\rfoo\"",
    "7,' =1+1",
    '8,"\'=cmd,1"',
    '9,plain',
    '10,',
    '11,[REDACTED]',
    '12,-2',
    '13,true',
  ].join('\n')
  assert.equal(fake.read('.dsh/database-results/run-1.csv'), `${BOM}${expected}`)
  assert.equal(outcome.bytes, Buffer.byteLength(`${BOM}${expected}`, 'utf8'))
})

test('should estimate size with the same formula guard as the CSV output', () => {
  const columns = ['note']
  const rows = [['=1+1']]
  const size = Buffer.byteLength(`${BOM}note\n'=1+1`, 'utf8')
  assert.equal(resultCsvExceedsBytes(columns, rows, size), false)
  assert.equal(resultCsvExceedsBytes(columns, rows, size - 1), true)
})

test('should write a UTF-8 BOM when serializing the result file', async () => {
  // Arrange
  const fake = createFakeFs()
  // Act
  const outcome = await writeResultFile(input(fake, { rows: [['1', 'a']] }))
  // Assert
  assert.equal(outcome.ok, true)
  const content = fake.read('.dsh/database-results/run-1.csv')
  assert.ok(content.startsWith(BOM))
  assert.deepEqual([...Buffer.from(content, 'utf8').subarray(0, 3)], [0xef, 0xbb, 0xbf])
})

test('should include the BOM bytes in the reported size when writing succeeds', async () => {
  // Arrange
  const fake = createFakeFs()
  // Act
  const outcome = await writeResultFile(input(fake, { rows: [['1', 'a']] }))
  // Assert
  assert.equal(outcome.ok, true)
  const content = fake.read('.dsh/database-results/run-1.csv')
  assert.equal(outcome.bytes, Buffer.byteLength(content, 'utf8'))
  assert.equal(outcome.bytes, Buffer.byteLength(`${BOM}id,note\n1,a`, 'utf8'))
})

test('should count the BOM in the size guard when estimating the threshold', async () => {
  // Arrange：先真实落盘，拿到 buildCsv 的实际字节数作为基准
  const fake = createFakeFs()
  const columns = ['id', 'note']
  const rows = [[1, 'a,b'], [2, 'say "hi"']]
  const outcome = await writeResultFile(input(fake, { columns, rows }))
  assert.equal(outcome.ok, true)
  const actualBytes = Buffer.byteLength(fake.read('.dsh/database-results/run-1.csv'), 'utf8')
  assert.equal(outcome.bytes, actualBytes)
  // Act & Assert：阈值恰好等于实际字节数时不超限，少 1 字节即超限
  assert.equal(resultCsvExceedsBytes(columns, rows, actualBytes), false)
  assert.equal(resultCsvExceedsBytes(columns, rows, actualBytes - 1), true)
})

test('should degrade to fs-unavailable when no fs service is provided', async () => {
  const outcome = await writeResultFile({ fs: undefined, cwd: CWD, executionId: 'run-1', columns: ['id'], rows: [] })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.reason, 'fs-unavailable')
})

test('should degrade to cwd-unavailable when the workspace root is missing', async () => {
  const fake = createFakeFs()
  const outcome = await writeResultFile(input(fake, { cwd: undefined }))
  assert.equal(outcome.ok, false)
  assert.equal(outcome.reason, 'cwd-unavailable')
})

test('should reject execution ids outside the allowed character set', async () => {
  const fake = createFakeFs()
  for (const executionId of ['', '..', '../escape', 'a/b', 'a b', 'a:b']) {
    const outcome = await writeResultFile(input(fake, { executionId }))
    assert.equal(outcome.ok, false, `executionId ${JSON.stringify(executionId)} 应被拒绝`)
    assert.equal(outcome.reason, 'invalid-execution-id')
  }
})

test('should reject a resolved path that escapes the workspace root', async () => {
  const fake = createFakeFs()
  const outcome = await writeResultFile({ ...input(fake), fs: { ...fake.fs, contains: () => false } })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.reason, 'path-escape')
  assert.equal(fake.files.size, 0)
})

test('should write the result file and delete the oldest files beyond the keep limit', async () => {
  const initial = {}
  for (let index = 0; index < 25; index += 1) {
    const name = `old-${String(index).padStart(2, '0')}.csv`
    initial[`${CWD}/.dsh/database-results/${name}`] = { content: 'x', mtimeMs: index + 1 }
  }
  const fake = createFakeFs(initial)
  const outcome = await writeResultFile(input(fake, { rows: [['1', 'a']] }))
  assert.equal(outcome.ok, true)
  assert.equal(outcome.path, '.dsh/database-results/run-1.csv')
  assert.equal(fake.deleted.length, 6)
  assert.deepEqual(fake.deleted, [0, 1, 2, 3, 4, 5].map(index => `${CWD}/.dsh/database-results/old-${String(index).padStart(2, '0')}.csv`))
  assert.equal(fake.files.size, 20)
  assert.equal(fake.files.has(`${CWD}/.dsh/database-results/run-1.csv`), true)
})

test('should ignore cleanup failures and still report a successful write', async () => {
  const initial = {
    [`${CWD}/.dsh/database-results/old.csv`]: { content: 'x', mtimeMs: 1 },
  }
  const fake = createFakeFs(initial, { failDelete: true })
  const outcome = await writeResultFile(input(fake, { rows: [['1', 'a']], maxFiles: 1 }))
  assert.equal(outcome.ok, true)
  assert.equal(outcome.path, '.dsh/database-results/run-1.csv')
})

test('should never throw when the filesystem write fails', async () => {
  const fake = createFakeFs({}, { failWrite: true })
  const outcome = await writeResultFile(input(fake, { rows: [['1', 'a']] }))
  assert.equal(outcome.ok, false)
  assert.equal(outcome.reason, 'write-failed')
})
}

// ---- session-manager.test.mjs ----
{
test('profile session quota is catalog 1, query 3, maintenance 1, hard cap 5', () => {
  assert.equal(SESSION_QUOTA.catalog, 1)
  assert.equal(SESSION_QUOTA.query, 3)
  assert.equal(SESSION_QUOTA.maintenance, 1)
  assert.equal(SESSION_QUOTA.profile, 5)
  assert.equal(SESSION_QUOTA.catalog + SESSION_QUOTA.query + SESSION_QUOTA.maintenance, SESSION_QUOTA.profile)
})

test('permission and missing-object errors are not fatal catalog session errors', () => {
  assert.equal(getDataSource('mysql').recovery.isFatalCatalog(new Error('无权读取此库。')), false)
  assert.equal(getDataSource('mysql').recovery.isFatalCatalog(Object.assign(new Error('missing'), { code: 'ER_NO_SUCH_TABLE' })), false)
  assert.equal(getDataSource('mysql').recovery.isFatalCatalog(Object.assign(new Error('lost'), { code: 'PROTOCOL_CONNECTION_LOST' })), true)
  assert.equal(getDataSource('mysql').recovery.isFatalCatalog(Object.assign(new Error('reset'), { code: 'ECONNRESET' })), true)
})

function manager() {
  let created = 0
  const sessions = createSessionManager({
    dialect: 'mysql',
    async createCatalog() {
      created += 1
      return { id: created, destroy() {} }
    },
    async createMaintenance() {
      return { id: 'm' }
    },
    async destroy() {},
    async probe(conn) {
      return { version: '8.0', database: 'app', identity: JSON.stringify(['plugin', 'reader']), conn }
    },
  })
  return { sessions, created: () => created }
}

test('probe session is reused as the catalog session', async () => {
  const { sessions, created } = manager()
  const first = await sessions.ensureCatalog()
  const second = await sessions.ensureCatalog()
  assert.equal(first, second)
  assert.equal(created(), 1)
  assert.equal(sessions.health, 'ready')
  assert.equal(sessions.stats().total, 1)
  await sessions.close()
})

test('catalog fatal session error degrades without replay', async () => {
  const { sessions, created } = manager()
  await sessions.ensureCatalog()
  let runs = 0
  await assert.rejects(sessions.withCatalog(async () => {
    runs += 1
    throw Object.assign(new Error('lost'), { code: 'PROTOCOL_CONNECTION_LOST' })
  }), /lost/)
  assert.equal(runs, 1)
  assert.equal(created(), 1)
  assert.equal(sessions.health, 'degraded')
  await sessions.close()
})

test('catalog permission errors do not retry or degrade', async () => {
  const { sessions, created } = manager()
  await sessions.ensureCatalog()
  let runs = 0
  await assert.rejects(sessions.withCatalog(async () => {
    runs += 1
    throw new Error('无权读取此库。')
  }), /无权/)
  assert.equal(runs, 1)
  assert.equal(created(), 1)
  assert.equal(sessions.health, 'ready')
  await sessions.close()
})

test('mysql cancel destroys the catalog session and frees the lane', async () => {
  const { sessions } = manager()
  await sessions.ensureCatalog()
  const controller = new AbortController()
  const pending = sessions.withCatalog(async () => {
    controller.abort()
    throw Object.assign(new Error('读取已取消。'), { cancelled: true })
  }, controller.signal)
  await assert.rejects(pending, /取消/)
  assert.equal(sessions.stats().catalog, 0)
  await sessions.withCatalog(async conn => conn)
  assert.equal(sessions.stats().catalog, 1)
  await sessions.close()
})

test('catalog statement timeout retires the session without degrading the connection', async () => {
  const events = []
  let created = 0
  let destroyed = 0
  const sessions = createSessionManager({
    dialect: 'mysql',
    async createCatalog() { return { id: ++created } },
    async createMaintenance() { return { id: 'm' } },
    async destroy() { destroyed += 1 },
    async probe() { return { version: '8.0', database: 'app', identity: 'reader' } },
    onResource: (...event) => events.push(event),
  })
  await sessions.ensureCatalog()
  const timeout = Object.assign(new Error('数据库在限定时间内没有返回结果，已按超时处理；可重试该操作。'), { code: 'PROTOCOL_SEQUENCE_TIMEOUT' })
  await assert.rejects(sessions.withCatalog(async () => { throw timeout }), /超时/)
  assert.equal(sessions.health, 'ready')
  assert.equal(destroyed, 1)
  assert.deepEqual(events.map(([id, state]) => [id, state]), [['catalog', 'ready'], ['catalog', 'retired']])
  await sessions.close()
})

test('catalog metadata budget keeps the catalog session and stays ready', async () => {
  let created = 0
  let destroyed = 0
  const sessions = createSessionManager({
    dialect: 'mysql',
    async createCatalog() { return { id: ++created } },
    async createMaintenance() { return { id: 'm' } },
    async destroy() { destroyed += 1 },
    async probe() { return { version: '8.0', database: 'app', identity: 'reader' } },
  })
  const first = await sessions.ensureCatalog()
  const exhausted = Object.assign(new Error('目录读取超过期限。'), { code: 'METADATA_BUDGET' })
  await assert.rejects(sessions.withCatalog(async () => { throw exhausted }), /期限/)
  assert.equal(destroyed, 0, '预算耗尽不退役健康目录会话')
  assert.equal(sessions.health, 'ready')
  assert.equal(await sessions.withCatalog(async conn => conn), first)
  await sessions.close()
})

test('catalog network failure remains degraded until explicit close', async () => {
  const { sessions } = manager()
  await sessions.ensureCatalog()
  assert.equal(sessions.health, 'ready')
  await assert.rejects(sessions.withCatalog(async () => { throw Object.assign(Error('lost'), {code:'ECONNRESET'}) }))
  assert.notEqual(sessions.health, 'offline')
  await sessions.close()
})

test('recoverCatalog reuses a live catalog without validation or rebuilding the query pool', async () => {
  let created = 0
  let probed = 0
  let closed = 0
  const sessions = createSessionManager({
    dialect: 'mysql',
    async createCatalog() {
      created += 1
      return { id: created }
    },
    async createMaintenance() { return { id: 'm' } },
    async destroy() {},
    async probe(conn) {
      probed += 1
      return { version: '8.0', database: 'app', identity: 'reader', conn }
    },
    createQueryPool: () => ({
      stats: () => ({ live: 1 }),
      close: async () => { closed += 1 },
    }),
  })
  const first = await sessions.ensureCatalog()
  const recovered = await sessions.recoverCatalog()
  assert.equal(recovered, first)
  assert.equal(created, 1)
  assert.equal(probed, 1)
  assert.equal(closed, 0)
  assert.equal(sessions.health, 'ready')
  await sessions.close()
})

test('recoverCatalog replaces a zombie catalog once and leaves the query pool', async () => {
  let created = 0
  let probed = 0
  let closed = 0
  const sessions = createSessionManager({
    dialect: 'mysql',
    async createCatalog() {
      created += 1
      return { id: created, live: true }
    },
    async createMaintenance() { return { id: 'm' } },
    async destroy() {},
    async probe(conn) {
      probed += 1
      if (!conn.live) throw new Error('catalog socket closed')
      return { version: '8.0', database: 'app', identity: 'reader' }
    },
    createQueryPool: () => ({
      stats: () => ({ live: 1 }),
      close: async () => { closed += 1 },
    }),
  })
  await sessions.ensureCatalog()
  sessions.catalogConnection().live = false
  await assert.rejects(sessions.withCatalog(async () => {throw Object.assign(new Error('lost'),{code:'ECONNRESET'})}))
  const recovered = await sessions.recoverCatalog()
  assert.equal(recovered.id, 2)
  assert.equal(created, 2)
  assert.equal(probed, 2)
  assert.equal(closed, 0)
  assert.equal(sessions.health, 'ready')
  await sessions.close()
})

test('recoverCatalog creates when no catalog exists', async () => {
  const { sessions, created } = manager()
  const recovered = await sessions.recoverCatalog()
  assert.equal(recovered.id, 1)
  assert.equal(created(), 1)
  assert.equal(sessions.health, 'ready')
  await sessions.close()
})

test('catalog fatal error never probes or replaces the destroyed session inline', async () => {
  let created = 0
  let probed = 0
  const sessions = createSessionManager({
    dialect: 'mysql',
    async createCatalog() {
      created += 1
      return { id: created }
    },
    async createMaintenance() { return { id: 'm' } },
    async destroy() {},
    async probe() {
      probed += 1
      return { version: '8.0', database: 'app', identity: 'reader' }
    },
  })
  await sessions.ensureCatalog()
  await assert.rejects(sessions.withCatalog(async () => {
    throw Object.assign(new Error('lost'), { code: 'PROTOCOL_CONNECTION_LOST' })
  }), /lost/)
  assert.equal(created, 1)
  assert.equal(probed, 1)
  assert.equal(sessions.health, 'degraded')
  await sessions.close()
})

test('oracle catalog with a closed socket is replaced before the next use', async () => {
  let created = 0, destroyed = 0
  const sessions = createSessionManager({
    dialect: 'oracle',
    async createCatalog() {
      created += 1
      return { id: created, usable: true, isHealthy() { return this.usable } }
    },
    async createMaintenance() { return { id: 'm' } },
    async destroy() { destroyed += 1 },
    async probe() { return { version: '23', database: 'FREE', identity: 'reader' } },
  })
  const first = await sessions.ensureCatalog()
  assert.equal(await sessions.withCatalog(async conn => conn), first)
  first.usable = false
  const second = await sessions.withCatalog(async conn => conn)
  assert.equal(second.id, 2)
  assert.equal(created, 2)
  assert.equal(destroyed, 1)
  assert.equal(sessions.health, 'ready')
  await sessions.close()
})

test('catalog close failure cannot reopen another physical catalog', async () => {
  let created = 0
  const sessions = createSessionManager({ dialect: 'mysql', createCatalog: async () => ({ id: ++created }), probe: async () => ({ identity: 'same' }), destroy: async () => { throw new Error('native close failed') },
    recovery: { isFatalCatalog: () => true, discardOnCancel: true, discardOnTimeout: () => false } })
  await sessions.ensureCatalog()
  await sessions.withCatalog(async () => { throw new Error('network loss') }).catch(() => {})
  await assert.rejects(sessions.recoverCatalog())
  assert.equal(created, 1)
})

test('a failed catalog replacement after retirement reports a new resource epoch', async () => {
  let opens=0
  const events=[]
  const sessions=createSessionManager({dialect:'mysql',
    createCatalog:async()=>{if(++opens===2)throw Object.assign(new Error('network'),{code:'ECONNRESET'});return {}},
    probe:async()=>({}),destroy:async()=>{},cancel:()=>{},onResource:(...event)=>events.push(event)})
  await sessions.ensureCatalog()
  const controller=new AbortController()
  await assert.rejects(sessions.withCatalog(async()=>{controller.abort()},controller.signal), /取消/)
  await assert.rejects(sessions.withCatalog(async()=>{}), /network/)
  assert.deepEqual(events.map(([id,state,,epoch])=>[id,state,epoch]),[
    ['catalog','ready',1],['catalog','retired',1],['catalog','degraded',2],
  ])
  await sessions.close()
})
}
