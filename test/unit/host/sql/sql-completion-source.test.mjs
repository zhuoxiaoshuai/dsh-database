import test from 'node:test'
import assert from 'node:assert/strict'
import { SchemaCache } from '../../../../src/client/schema/schema-cache.ts'
import { computeCompletion, completionIdentifierRange, completionOptionFingerprint, completionRefreshAction, createSqlCompletionSource } from '../../../../src/client/sql/completion/source.ts'

const optionsFromLiveCache = (...args) => { const computed = computeCompletion(...args); return computed?.options.length ? computed.options : null }

test('completion source loads tables once then suggests FROM tables from cache', async () => {
  let tableCalls = 0, detailCalls = 0
  const catalog = async (_connection, input) => {
    if (input.kind === 'tables') {
      tableCalls += 1
      return { items: [{ name: 'user', kind: 'BASE TABLE' }, { name: 'orders', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
    }
    detailCalls += 1
    await new Promise(resolve => setTimeout(resolve, 5))
    return { columns: [{ name: 'id', type: 'bigint' }, { name: 'name', type: 'varchar' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog)
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const sql = 'SELECT * FROM '
  createSqlCompletionSource(() => live)(fakeContext(sql, sql.length))
  assert.equal(optionsFromLiveCache(live, sql, sql.length, '', false), null)
  await cache.loadTables(connection, 'biz')
  const options = optionsFromLiveCache(live, sql, sql.length, '', false)
  assert.ok(options?.some(item => item.label === 'user'))
  assert.ok(options?.some(item => item.label === 'orders'))
  createSqlCompletionSource(() => live)(fakeContext('SELECT u. FROM user u', 'SELECT u.'.length))
  await cache.loadColumns(connection, 'biz', 'user')
  const dotted = 'SELECT u. FROM user u'
  const pos = dotted.indexOf('.') + 1
  const columns = optionsFromLiveCache(live, dotted, pos, '', false)
  assert.ok(columns?.some(item => item.label === 'id'))
  assert.equal(tableCalls, 1)
  assert.equal(detailCalls, 1)
})

test('completion source isolates statements that lack a semicolon', async () => {
  const catalog = async (_connection, input) => {
    if (input.kind === 'tables') return { items: [{ name: 'user', kind: 'BASE TABLE' }, { name: 'orders', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
    const columns = input.table === 'user'
      ? [{ name: 'id', type: 'bigint' }, { name: 'username', type: 'varchar' }]
      : [{ name: 'id', type: 'bigint' }, { name: 'order_no', type: 'varchar' }]
    return { columns, collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0, schedule: task => task() })
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  await cache.loadTables(connection, 'biz')
  await cache.loadColumns(connection, 'biz', 'user')
  await cache.loadColumns(connection, 'biz', 'orders')
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const sql = 'SELECT * FROM user\nSELECT * FROM orders WHERE '
  const options = optionsFromLiveCache(live, sql, sql.length, '', true)
  assert.deepEqual(options?.filter(item => item.type === 'property').map(item => item.label), ['id', 'order_no'])
  assert.ok(!options?.some(item => item.label === 'username'))
})

function fakeContext(sql, pos, { explicit = false, aborted = false } = {}) {
  return {
    state: { doc: { toString: () => sql } },
    pos,
    explicit,
    aborted,
    matchBefore(regex) {
      const prefix = sql.slice(0, pos)
      const match = prefix.match(regex)
      if (!match) return null
      return { from: pos - match[0].length, to: pos, text: match[0] }
    },
  }
}

test('explicit completion waits for pending columns', async () => {
  const catalog = async (_connection, input) => {
    if (input.kind === 'tables') return { items: [{ name: 'user', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
    await new Promise(resolve => setTimeout(resolve, 20))
    return { columns: [{ name: 'id', type: 'bigint' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0, schedule: task => task() })
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  await cache.loadTables(connection, 'biz')
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const sql = 'SELECT \nFROM user'
  const source = createSqlCompletionSource(() => live)
  const result = await source(fakeContext(sql, 'SELECT '.length, { explicit: true }))
  assert.ok(result?.options.some(item => item.label === 'id'))
})

test('automatic completion never waits for metadata', async () => {
  let release
  let metadataDelivered = false
  const catalog = async (_connection, input) => {
    if (input.kind === 'tables') return { items: [{ name: 'user', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
    // The column metadata stays pending one full event loop turn; a completion that waits on it settles too late.
    await new Promise(resolve => { release = resolve; setImmediate(resolve) })
    metadataDelivered = true
    return { columns: [{ name: 'id', type: 'bigint' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0, schedule: task => task() })
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  await cache.loadTables(connection, 'biz')
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const sql = 'SELECT d\nFROM user'
  const source = createSqlCompletionSource(() => live)
  const result = await source(fakeContext(sql, 'SELECT d'.length, { explicit: false }))
  assert.equal(metadataDelivered, false, '自动补全返回时列元数据必须仍未就绪')
  assert.ok(!result?.options.some(item => item.type === 'property'))
  assert.notEqual(result?.options[0]?.label, '正在加载列…')
  assert.ok(!result?.options.some(item => item.label === '正在加载列…'))
  assert.equal(result instanceof Promise, false)
  release?.()
})

test('aborted completion context returns null', async () => {
  const catalog = async (_connection, input) => {
    if (input.kind === 'tables') return { items: [{ name: 'user', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
    await new Promise(resolve => setTimeout(resolve, 10))
    return { columns: [{ name: 'id', type: 'bigint' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0, schedule: task => task() })
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  await cache.loadTables(connection, 'biz')
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const sql = 'SELECT \nFROM user'
  const source = createSqlCompletionSource(() => live)
  const result = await source(fakeContext(sql, 'SELECT '.length, { explicit: true, aborted: true }))
  assert.equal(result, null)
})

test('warm cache serves completions without catalog calls', async () => {
  let calls = 0
  const catalog = async (_connection, input) => {
    calls += 1
    if (input.kind === 'tables') return { items: [{ name: 'user', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
    return { columns: [{ name: 'id', type: 'bigint' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0, schedule: task => task() })
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  await cache.loadTables(connection, 'biz')
  await cache.loadColumns(connection, 'biz', 'user')
  calls = 0
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const sql = 'SELECT \nFROM user'
  const options = optionsFromLiveCache(live, sql, 'SELECT '.length, 'i', false)
  assert.ok(options?.some(item => item.label === 'id'))
  assert.equal(calls, 0)
})

test('completion options rank closer fuzzy matches first', async () => {
  const catalog = async (_connection, input) => {
    if (input.kind === 'tables') {
      return { items: [{ name: 'user_status', kind: 'BASE TABLE' }, { name: 'user', kind: 'BASE TABLE' }, { name: 'orders', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
    }
    return { columns: [], collectedAt: '', source: 'test', primaryKeys: [] }
  }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0, schedule: task => task() })
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  await cache.loadTables(connection, 'biz')
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const sql = 'SELECT * FROM usr'
  const options = optionsFromLiveCache(live, sql, sql.length, 'usr', false)
  assert.equal(options?.[0]?.label, 'user')
  assert.ok(options?.some(item => item.label === 'user_status'))
})

test('open completion does not refresh when the option fingerprint is unchanged', async () => {
  const catalog = async (_connection, input) => {
    if (input.kind === 'tables') return { items: [{ name: 'user', kind: 'BASE TABLE' }, { name: 'orders', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
    return { columns: [{ name: 'id', type: 'bigint' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0, schedule: task => task() })
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  await cache.loadTables(connection, 'biz')
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const sql = 'SELECT * FROM '
  const seen = { tables: 2, intoColumns: '' }
  const fingerprint = completionOptionFingerprint(live, sql, sql.length)
  assert.equal(completionOptionFingerprint(live, sql, sql.length), fingerprint)
  const same = completionRefreshAction({ focused: true, live, sql, pos: sql.length, status: 'active', openFingerprint: fingerprint, seen })
  assert.equal(same.action, 'skip')
  const changed = completionRefreshAction({ focused: true, live, sql, pos: sql.length, status: 'pending', openFingerprint: fingerprint + '\nextra', seen })
  assert.equal(changed.action, 'start')
  const blurred = completionRefreshAction({ focused: false, live, sql, pos: sql.length, status: 'active', openFingerprint: 'different', seen })
  assert.equal(blurred.action, 'skip')
})

test('closed completion opens only when the table list or INSERT columns first arrive', async () => {
  let release
  const catalog = async (_connection, input) => {
    if (input.kind === 'tables') return { items: [{ name: 'user', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
    await new Promise(resolve => { release = resolve })
    return { columns: [{ name: 'id', type: 'bigint' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0, schedule: task => task() })
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const fromSql = 'SELECT * FROM '
  const waiting = completionRefreshAction({ focused: true, live, sql: fromSql, pos: fromSql.length, status: null, openFingerprint: '', seen: { tables: -1, intoColumns: '' } })
  assert.equal(waiting.action, 'skip')
  assert.equal(waiting.seen.tables, 0)
  await cache.loadTables(connection, 'biz')
  const arrived = completionRefreshAction({ focused: true, live, sql: fromSql, pos: fromSql.length, status: null, openFingerprint: '', seen: waiting.seen })
  assert.equal(arrived.action, 'start')
  const again = completionRefreshAction({ focused: true, live, sql: fromSql, pos: fromSql.length, status: null, openFingerprint: '', seen: arrived.seen })
  assert.equal(again.action, 'skip')
  const insertSql = 'INSERT INTO user ('
  const loading = cache.loadTable(connection, 'biz', 'user')
  const beforeColumns = completionRefreshAction({ focused: true, live, sql: insertSql, pos: insertSql.length, status: null, openFingerprint: '', seen: { tables: 1, intoColumns: '' } })
  assert.equal(beforeColumns.action, 'skip')
  release?.()
  await loading
  const columns = completionRefreshAction({ focused: true, live, sql: insertSql, pos: insertSql.length, status: null, openFingerprint: '', seen: beforeColumns.seen })
  assert.equal(columns.action, 'start')
  const columnsAgain = completionRefreshAction({ focused: true, live, sql: insertSql, pos: insertSql.length, status: null, openFingerprint: '', seen: columns.seen })
  assert.equal(columnsAgain.action, 'skip')
})

// 方向键、回车和输入法组合态依赖 EditorView 的 keymap / composing，这里测不到。
test('repeated completion queries keep the same option fingerprint', async () => {
  const catalog = async (_connection, input) => {
    if (input.kind === 'tables') return { items: [{ name: 'user', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
    return { columns: [{ name: 'id', type: 'bigint' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0, schedule: task => task() })
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  await cache.loadTables(connection, 'biz')
  await cache.loadColumns(connection, 'biz', 'user')
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const sql = 'SELECT i\nFROM user'
  const first = completionOptionFingerprint(live, sql, 'SELECT i'.length)
  const second = completionOptionFingerprint(live, sql, 'SELECT i'.length)
  assert.equal(first, second)
  assert.ok(first.includes('id'))
})


test('Unicode, quoted and mid-word completion replace only the identifier left of the caret and keep the suffix', async () => {
  const connection = { id: 'cn', generation: 'g', dialect: 'mysql', database: 'biz' }
  const cache = new SchemaCache(async (_connection, input) => input.kind === 'tables'
    ? { items: [{ name: '用户', kind: 'BASE TABLE', comment: '客户资料' }] }
    : { columns: [{ name: '姓名', type: 'varchar', comment: '客户名称' }, { name: 'name', type: 'varchar' }] }, { emitCoalesceMs: 0, schedule: task => task() })
  await cache.loadTables(connection, 'biz'); await cache.loadTable(connection, 'biz', '用户')
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }, source = createSqlCompletionSource(() => live)
  for (const [sql, pos, expected, apply, replaced] of [
    ['SELECT * FROM 用户旧', 16, '用户', '用户', 'SELECT * FROM 用户旧'],
    ['SELECT * FROM `用户旧`', 17, '用户', '用户', 'SELECT * FROM `用户旧`'],
    ['SELECT * FROM `用户', 'SELECT * FROM `用户'.length, '`用户', '`用户`', 'SELECT * FROM `用户`'],
    ['SELECT * FROM `用户`', 'SELECT * FROM `用户`'.length, '`用户`', '`用户`', 'SELECT * FROM `用户`'],
  ]) {
    const value = source(fakeContext(sql, pos))
    assert.equal(value instanceof Promise, false)
    assert.equal(sql.slice(value.from, value.to), expected)
    assert.equal(value.options.find(item => item.label === '用户').apply, apply)
    assert.equal(sql.slice(0, value.from) + value.options.find(item => item.label === '用户').apply + sql.slice(value.to), replaced)
  }
  const sql = 'SELECT * FROM 用户 WHERE 客户'
  const value = source(fakeContext(sql, sql.length))
  assert.equal(value.options.find(item => item.label === '姓名').apply, '姓名')
  assert.match(value.options.find(item => item.label === '姓名').detail, /客户名称/)
  assert.deepEqual(completionIdentifierRange('SELECT name', 9, 'mysql'), { from: 7, to: 9, typed: 'na', quote: '', closeQuote: '', inside: false })
  const highlightedSql = 'SELECT * FROM 用户 WHERE 姓'
  const highlighted = source(fakeContext(highlightedSql, highlightedSql.length))
  assert.deepEqual(highlighted.getMatch(highlighted.options.find(item => item.label === '姓名')), [0, 1])
  for (const sql of ['SELECT * FROM 用户 WHERE 姓名 = ', 'SELECT * FROM 用户 WHERE 姓名 LIKE ', 'UPDATE 用户 SET ', 'UPDATE 用户 SET 姓名 = ', 'INSERT INTO 用户 VALUES (']) {
    const result = source(fakeContext(sql, sql.length))
    assert.ok(result.options.some(item => item.label === '姓名'), sql)
    assert.ok(!result.options.some(item => item.label === 'WHERE'), sql)
  }
})

test('closed expression completion skips cache refresh when metadata is not pending', async () => {
  const connection = { id: 'closed', generation: 'g', dialect: 'mysql', database: 'biz' }
  const cache = new SchemaCache(async (_connection, input) => {
    if (input.kind === 'tables') return { items: [{ name: 'users', kind: 'BASE TABLE' }] }
    return { columns: [{ name: 'name' }] }
  }, { emitCoalesceMs: 0, schedule: task => task() })
  await cache.loadTables(connection, 'biz')
  await cache.loadTable(connection, 'biz', 'users')
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const sql = 'SELECT * FROM users WHERE na'
  const seen = { tables: 1, intoColumns: '', fingerprint: 'recorded', pending: false }
  const result = completionRefreshAction({ focused: true, live, sql, pos: sql.length, status: null, openFingerprint: '', seen })
  assert.equal(result.action, 'skip')
  assert.equal(result.seen, seen)
  assert.equal(result.fingerprint, undefined)
  assert.equal(result.seen.fingerprint, 'recorded')
})

test('pending completion without displayed options skips cache refresh', async () => {
  const connection = { id: 'pending-open', generation: 'g', dialect: 'mysql', database: 'biz' }
  const cache = new SchemaCache(async (_connection, input) => input.kind === 'tables'
    ? { items: [{ name: 'users', kind: 'BASE TABLE' }] }
    : { columns: [{ name: 'id', type: 'bigint' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }, { emitCoalesceMs: 0, schedule: task => task() })
  await cache.loadTables(connection, 'biz')
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const sql = 'SELECT * FROM '
  const result = completionRefreshAction({ focused: true, live, sql, pos: sql.length, status: 'pending', openFingerprint: '', seen: { tables: 1, intoColumns: '' } })
  assert.equal(result.action, 'skip')
})

test('repeated completion queries reuse equivalent option objects for selection preservation', async () => {
  const connection = { id: 'stable-options', generation: 'g', dialect: 'mysql', database: 'biz' }
  const cache = new SchemaCache(async (_connection, input) => input.kind === 'tables'
    ? { items: [{ name: 'users', kind: 'BASE TABLE' }] }
    : { columns: [{ name: 'id', type: 'bigint' }, { name: 'name', type: 'varchar' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }, { emitCoalesceMs: 0, schedule: task => task() })
  await cache.loadTables(connection, 'biz')
  await cache.loadColumns(connection, 'biz', 'users')
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const source = createSqlCompletionSource(() => live)
  const sql = 'SELECT * FROM users WHERE i'
  const first = source(fakeContext(sql, sql.length))
  const second = source(fakeContext(sql, sql.length))
  assert.ok(first.options.length > 1)
  assert.strictEqual(second.options[1], first.options[1])
  assert.deepEqual(second.getMatch(second.options[1]), first.getMatch(first.options[1]))
})

test('cold expression metadata reopens once when its real candidates arrive', async () => {
  let release
  const connection = { id: 'cold', generation: 'g', dialect: 'mysql', database: 'biz' }
  const cache = new SchemaCache(async (_connection, input) => {
    if (input.kind === 'tables') return { items: [{ name: 'users', kind: 'BASE TABLE' }] }
    await new Promise(resolve => { release = resolve }); return { columns: [{ name: 'name' }] }
  }, { emitCoalesceMs: 0, schedule: task => task() })
  await cache.loadTables(connection, 'biz')
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }, sql = 'SELECT * FROM users WHERE na'
  const recorded = []
  const source = createSqlCompletionSource(() => live, { record: (...args) => recorded.push(args) })
  const loading = cache.loadTable(connection, 'biz', 'users')
  const pending = source(fakeContext(sql, sql.length))
  assert.equal(pending instanceof Promise, false)
  assert.equal(recorded.at(-1)[3], true)
  const args = { focused: true, live, sql, pos: sql.length, status: null, openFingerprint: '' }
  const initial = completionRefreshAction({ ...args, seen: { tables: 1, intoColumns: '', fingerprint: recorded.at(-1)[2], pending: true } })
  assert.equal(initial.action, 'skip')
  release(); await loading
  const arrived = completionRefreshAction({ ...args, seen: initial.seen })
  assert.equal(arrived.action, 'start')
  const ready = source(fakeContext(sql, sql.length))
  assert.equal(ready instanceof Promise, false)
  assert.ok(ready.options.some(item => item.label === 'name'))
  assert.equal(recorded.at(-1)[3], false)
  assert.equal(arrived.fingerprint, recorded.at(-1)[2])
  const settled = { ...arrived.seen, fingerprint: recorded.at(-1)[2], pending: false }
  const again = completionRefreshAction({ ...args, seen: settled })
  assert.equal(again.action, 'skip')
  assert.equal(again.seen, settled)
})
