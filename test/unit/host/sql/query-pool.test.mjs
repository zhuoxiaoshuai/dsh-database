import test from 'node:test'
import assert from 'node:assert/strict'
import { OBJECT_FILTER_LIMIT, conditionUsage, defaultCondition, describeFilters, filterSignature, filterableColumns, operatorsForType, toBrowseFilters } from '../../../../src/shared/object-filters.ts'
import { EventEmitter } from 'node:events'
import { createSourceRuntime, sourceAdapter } from '../../../../src/host/source-runtime.mjs'
import { createReadonlyQueryPool } from '../../../../src/host/query-pool.mjs'
import { executeSelect, executeSql } from '../../../../src/host/query.mjs'
import { matchSearchFields, scoreSearchTerm, searchTerms } from '../../../../src/shared/search-match.mjs'
import { SchemaCache } from '../../../../src/client/schema/schema-cache.ts'
import { computeCompletion, completionIdentifierRange, completionOptionFingerprint, completionRefreshAction, createSqlCompletionSource } from '../../../../src/client/sql/completion/source.ts'
import { createCompletionUsageStore } from '../../../../src/client/sql/completion/usage.ts'

// ---- object-filter.test.mjs ----
{
const cond = (id, column, operator, value = '') => ({ id, column, operator, value })

test('operators follow column type: text gets contains, numbers get comparisons, binary only null', () => {
  assert.deepEqual(operatorsForType('varchar(64)'), ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'contains', 'null'])
  assert.deepEqual(operatorsForType('INT'), ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'null'])
  assert.deepEqual(operatorsForType('decimal(10,2)'), ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'null'])
  assert.deepEqual(operatorsForType('datetime'), ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'null'])
  assert.deepEqual(operatorsForType('blob'), ['null'])
  // 未知类型保守给比较类，不给 contains。
  assert.deepEqual(operatorsForType(''), ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'null'])
})

test('host capability whitelist wins over type inference and keeps canonical order', () => {
  // Oracle 侧文本列可能只给 null/eq/ne/contains 这类子集。
  assert.deepEqual(operatorsForType('varchar(64)', ['null', 'contains', 'eq', 'ne']), ['eq', 'ne', 'contains', 'null'])
  // 非法项被丢弃；白名单为空时回退类型推断。
  assert.deepEqual(operatorsForType('int', ['eq', 'like']), ['eq'])
  assert.deepEqual(operatorsForType('int', []), ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'null'])
})

test('new condition starts on a selectable column with a real operator', () => {
  assert.deepEqual(defaultCondition('c1', 'note', 'varchar(64)'), { id: 'c1', column: 'note', operator: 'eq', value: '' })
  // 白名单里没有 eq 时用第一个可用项，不落到不可选值。
  assert.deepEqual(defaultCondition('c2', 'blob_col', 'blob'), { id: 'c2', column: 'blob_col', operator: 'null', value: '' })
})

test('usage skips empty values, keeps null filters, and caps at the host limit', () => {
  const usage = conditionUsage([cond('1', 'a', 'eq', '1'), cond('2', 'b', 'eq', ''), cond('3', 'c', 'null')])
  assert.deepEqual(usage.usable.map(item => item.column), ['a', 'c'])
  assert.equal(usage.incomplete, 1)
  assert.equal(usage.overflow, 0)

  const many = Array.from({ length: OBJECT_FILTER_LIMIT + 2 }, (_, index) => cond(String(index), 'c' + index, 'eq', String(index)))
  const capped = conditionUsage(many)
  assert.equal(capped.usable.length, OBJECT_FILTER_LIMIT)
  assert.equal(capped.overflow, 2)
})

test('filters sent to the host drop local ids and never carry a value for null', () => {
  assert.deepEqual(
    toBrowseFilters([cond('local-1', 'status', 'eq', '1'), cond('local-2', 'note', 'null', 'ignored')]),
    [{ column: 'status', operator: 'eq', value: '1' }, { column: 'note', operator: 'null', value: '' }],
  )
})

test('signature ignores ids so re-rendering does not look like a new filter', () => {
  const before = [cond('a', 'status', 'eq', '1')]
  const after = [cond('b', 'status', 'eq', '1')]
  assert.equal(filterSignature(before), filterSignature(after))
  assert.notEqual(filterSignature(before), filterSignature([cond('a', 'status', 'eq', '2')]))
  assert.equal(filterSignature([]), '[]')
})

test('summary text is readable and empty for no filters', () => {
  assert.equal(describeFilters([]), '')
  assert.equal(describeFilters([cond('1', 'status', 'eq', '1')]), 'status = 1')
  assert.equal(describeFilters([cond('1', 'name', 'contains', 'test'), cond('2', 'note', 'null')]), 'name 包含 test · note 为空')
})

test('column list is de-duplicated, ordered and skips unnamed entries', () => {
  assert.deepEqual(
    filterableColumns([{ name: 'id', type: 'int' }, { name: ' name ', type: 'varchar(8)' }, { name: 'id', type: 'bigint' }, { name: 42 }, {}]),
    [{ name: 'id', type: 'int' }, { name: 'name', type: 'varchar(8)' }],
  )
  assert.deepEqual(filterableColumns(undefined), [])
})
}

// ---- query-pool.test.mjs ----
{
test('cancelled late creation holds physical capacity until orphan destruction finishes', async () => {
  let finishOpen, finishDestroy, created = 0, physical = 0
  const pool = createReadonlyQueryPool({ size: 1,
    create: () => { physical++; return ++created === 1 ? new Promise(resolve => { finishOpen = resolve }) : Promise.resolve({ id: created }) },
    prepare: async () => {}, reset: async () => {},
    destroy: async conn => { if (conn.id === 1) await new Promise(resolve => { finishDestroy = resolve }); physical-- } })
  const abort = new AbortController()
  const first = pool.acquire('app', abort.signal)
  abort.abort()
  await assert.rejects(first, /取消/)
  const waiting = pool.acquire('app')
  finishOpen({ id: 1 })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(created, 1)
  assert.equal(physical, 1)
  assert.equal(pool.stats().creating, 1)
  assert.equal(pool.stats().waiting, 1)
  finishDestroy()
  const lease = await waiting
  assert.equal(physical, 1)
  assert.equal(lease.connection.id, 2)
  await lease.release(); await pool.close()
  assert.equal(physical, 0)
})

test('stalled orphan destruction retains its own reservation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let finishOpen, finishDestroy, created = 0, stalls = 0
  const pool = createReadonlyQueryPool({ size: 1, operationTimeoutMs: 10,
    create: () => { created++; return new Promise(resolve => { finishOpen = resolve }) },
    prepare: async () => {}, reset: async () => {},
    destroy: () => new Promise(resolve => { finishDestroy = resolve }), onUnsafe: () => { stalls++ } })
  const abort = new AbortController(), first = pool.acquire('app', abort.signal)
  abort.abort(); await assert.rejects(first, /取消/)
  const waiting = pool.acquire('app')
  finishOpen({ id: 1 })
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(10)
  assert.equal(stalls, 0); assert.equal(created, 1)
  assert.equal(pool.stats().closed, false); assert.equal(pool.stats().creating, 1)
  const ending = pool.close()
  await assert.rejects(waiting, /已关闭/)
  finishDestroy()
  await ending
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pool.stats().creating, 0)
  await pool.close()
})

test('cancelled late connection creation retains its reservation and destroys the orphan', async () => {
  let release, created = 0
  const destroyed = []
  const pool = createReadonlyQueryPool({size:1,create:() => {created++; return new Promise(resolve => {release = resolve})},prepare:async () => {},reset:async () => {},destroy:async conn => {destroyed.push(conn.id)}})
  const controller = new AbortController()
  const pending = pool.acquire('app',controller.signal)
  controller.abort()
  await assert.rejects(pending, /取消/)
  assert.equal(pool.stats().creating,1)
  await pool.close()
  release({id:'late'})
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(destroyed,['late'])
  assert.equal(pool.stats().creating,0)
  assert.equal(pool.stats().live,0)
  assert.equal(created,1)
})

test('a stalled destroy retains its own capacity until completion', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  let releaseDestroy, created = 0, stalls = 0
  const pool = createReadonlyQueryPool({size:1,operationTimeoutMs:10,create:async()=>({id:++created}),prepare:async()=>{},reset:async()=>{},
    destroy:()=>new Promise(resolve=>{releaseDestroy = resolve}),onUnsafe:()=>{stalls++}})
  const lease = await pool.acquire('app')
  const queued = pool.acquire('app')
  const rejected = assert.rejects(queued, /已关闭/)
  const discarding = lease.discard()
  await new Promise(resolve=>setImmediate(resolve))
  t.mock.timers.tick(10)
  assert.equal(stalls,0); assert.equal(created,1)
  assert.equal(pool.stats().live,1); assert.equal(pool.stats().closed,false)
  await pool.close(); await rejected
  releaseDestroy(); await discarding
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(pool.stats().live,0)
})

test('pool creation failure releases capacity for an already queued borrower', async () => {
  let rejectFirst, calls = 0
  const pool = createReadonlyQueryPool({ size: 1, create: () => ++calls === 1 ? new Promise((_, reject) => { rejectFirst = reject }) : Promise.resolve({ id: calls }),
    prepare: async () => {}, reset: async () => {}, destroy: async () => {} })
  const first = pool.acquire('app').catch(error => error)
  const second = pool.acquire('app')
  rejectFirst(new Error('network unavailable'))
  assert.match((await first).message, /network unavailable/)
  const lease = await second
  assert.equal(lease.connection.id, 2)
  await lease.release(); await pool.close()
})

test('pool preparation and reset deadlines retire only their physical session', async () => {
  let count = 0, destroyed = 0
  const pool = createReadonlyQueryPool({ size: 1, operationTimeoutMs: 15, create: async () => ({ id: ++count }),
    prepare: async conn => { if (conn.id === 1) await new Promise(() => {}) }, reset: async () => new Promise(() => {}), destroy: async () => { destroyed++ } })
  const lease = await pool.acquire('app')
  assert.equal(lease.connection.id, 2)
  await lease.release()
  assert.equal(destroyed, 2)
  assert.equal(pool.stats().live, 0)
  await pool.close()
})

test('readonly pool reuses reset connections and isolates concurrent borrows', async () => {
  let created = 0, destroyed = 0, prepares = 0, resets = 0
  const pool = createReadonlyQueryPool({
    size: 2,
    async create() {
      created += 1
      return { id: created }
    },
    async prepare(_conn, schema) { prepares += 1; assert.equal(schema, 'biz') },
    async reset() { resets += 1 },
    async destroy() { destroyed += 1 },
  })
  const first = await pool.acquire('biz')
  const second = await pool.acquire('biz')
  assert.notEqual(first.connection.id, second.connection.id)
  const waiting = pool.acquire('biz')
  await first.release()
  const third = await waiting
  assert.equal(third.connection.id, first.connection.id)
  await second.release()
  await third.release()
  assert.equal(created, 2)
  assert.equal(prepares, 3)
  assert.equal(resets, 3)
  assert.equal(destroyed, 0)
  await pool.close()
  assert.equal(destroyed, 2)
})

test('pool discards cancelled waiters and fatal sessions', async () => {
  const pool = createReadonlyQueryPool({
    size: 1,
    async create() { return { id: 1 } },
    async prepare() {},
    async reset() { throw new Error('PROTOCOL_CONNECTION_LOST') },
    async destroy() {},
  })
  const leased = await pool.acquire('biz')
  const controller = new AbortController()
  const pending = pool.acquire('biz', controller.signal)
  controller.abort()
  await assert.rejects(pending, /取消/)
  await leased.release()
  assert.equal(pool.stats().idle, 0)
  await pool.close()
})

test('schema switch happens on borrow', async () => {
  const schemas = []
  const pool = createReadonlyQueryPool({
    size: 1,
    async create() { return { id: 1 } },
    async prepare(_conn, schema) { schemas.push(schema) },
    async reset() {},
    async destroy() {},
  })
  const first = await pool.acquire('one')
  await first.release()
  const second = await pool.acquire('two')
  await second.release()
  assert.deepEqual(schemas, ['one', 'two'])
  await pool.close()
})

test('pool retries acquire after a failed prepare without replaying SQL', async () => {
  let created = 0, prepares = 0
  const pool = createReadonlyQueryPool({
    size: 2,
    async create() { created += 1; return { id: created } },
    async prepare(conn) {
      prepares += 1
      if (conn.id === 1) throw new Error('PROTOCOL_CONNECTION_LOST')
    },
    async reset() {},
    async destroy() {},
  })
  const leased = await pool.acquire('biz')
  assert.equal(leased.connection.id, 2)
  assert.equal(created, 2)
  assert.equal(prepares, 2)
  await leased.release()
  await pool.close()
})

test('executeSelect does not re-authorize when policy is provided', async () => {
  await assert.rejects(
    executeSelect({ sql: 'SELECT 1', schema: 'biz', limit: 1 }, { dialect: 'mysql' }, undefined, { authorized: { kind: 'write', sql: 'SELECT 1' } }),
    /只允许单条 SELECT/,
  )
})

test('executeSql reuses authorizeStatement result for write routing', async () => {
  await assert.rejects(
    executeSql(
      { sql: 'UPDATE t SET x = 1', schema: 'biz', lane: 'manual' },
      { dialect: 'mysql', environment: 'sit', host: '127.0.0.1', port: 1, username: 'u', password: 'p', identity: 'x' },
      undefined,
      undefined,
      { kind: 'write', sql: 'UPDATE t SET x = 1', tables: ['t'], targets: [{ schema: 'biz', name: 't' }] },
    ),
  )
})

test('one timed-out handshake does not close a pool with an unrelated healthy lease', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  let opens=0, finishOpen, unsafe=0
  const pool=createReadonlyQueryPool({size:2,connectTimeoutMs:5,
    create:()=>++opens===1 ? {} : new Promise(resolve=>{finishOpen=resolve}),
    prepare:async()=>{},reset:async()=>{},destroy:async()=>{},onUnsafe:()=>unsafe++})
  const healthy=await pool.acquire('app')
  const failure=assert.rejects(pool.acquire('app'), /超时/)
  t.mock.timers.tick(5); await failure
  finishOpen({}); await new Promise(setImmediate)
  t.mock.timers.tick(10001)
  assert.equal(pool.stats().closed,false)
  assert.equal(unsafe,0)
  await healthy.release(); await pool.close()
})

test('an abort after lease release or transfer cannot cancel a subsequent owner', async () => {
  let cancelled=0
  const pool=createReadonlyQueryPool({size:1,create:async()=>({}),prepare:async()=>{},reset:async()=>{},destroy:async()=>{},cancel:()=>cancelled++})
  const a=new AbortController()
  await (await pool.acquire('app',a.signal)).release()
  const b=new AbortController()
  const lease=await pool.acquire('app',b.signal)
  a.abort()
  assert.equal(cancelled,0)
  lease.detachRequest()
  b.abort()
  assert.equal(cancelled,0)
  await lease.discard(); await pool.close()
})

test('runtime cancellation after A releases never interrupts B on the same connection', async () => {
  const port = new EventEmitter()
  port.postMessage = () => {}
  let cancelled=0, finishA, finishB
  const pool=createReadonlyQueryPool({size:1,create:async()=>({}),prepare:async()=>{},reset:async()=>{},destroy:async()=>{},cancel:()=>cancelled++})
  const runtime=createSourceRuntime({port,resourceFor:request=>request.requestId,adapter:sourceAdapter(async (request,context)=>{
    const lease=await pool.acquire('app',context.signal)
    if(request.requestId==='a'){
      await lease.release()
      await new Promise(resolve=>{finishA=resolve})
    } else {
      await new Promise(resolve=>{finishB=resolve})
      await lease.release()
    }
    return {result:{}}
  },{initialize:async()=>{}})})
  await runtime.start()
  port.emit('message',{requestId:'a',action:'browse'})
  await new Promise(setImmediate)
  port.emit('message',{requestId:'b',action:'browse'})
  await new Promise(setImmediate)
  assert.ok(finishB)
  port.emit('message',{requestId:'a',cancel:true})
  await new Promise(setImmediate)
  assert.equal(cancelled,0)
  finishA(); finishB()
  await new Promise(setImmediate)
  await runtime.close(); await pool.close()
})
}

// ---- search-match.test.mjs ----
{
test('score priority: exact > prefix > boundary contains > contains > subsequence', () => {
  const scores = ['user', 'user_account', 'v_user', 'myuser', 'u_s_e_r'].map(text => scoreSearchTerm('user', text).score)
  assert.equal(scores[0], 20000)
  assert.ok(scores[0] > scores[1])
  assert.ok(scores[1] > scores[2])
  assert.ok(scores[2] > scores[3])
  assert.ok(scores[3] > scores[4])
  assert.ok(scores[4] > 0)
})

test('case-insensitive substring, boundary and subsequence matching', () => {
  assert.ok(matchSearchFields('USR', ['user_account']).matched)
  assert.ok(matchSearchFields('t_order', ['t_order_item']).matched)
  assert.ok(matchSearchFields('ord', ['t_order']).matched)
  assert.ok(matchSearchFields('订单', ['订单主表']).matched)
  assert.ok(matchSearchFields('订主', ['订单主表']).matched)
  assert.equal(matchSearchFields('xyz', ['t_user_order']).matched, false)
})

test('single-character terms stay substring only and never throw on regex characters', () => {
  assert.ok(matchSearchFields('x', ['ax']).matched)
  assert.equal(matchSearchFields('x', ['abc']).matched, false)
  assert.ok(matchSearchFields('(', ['col(a)']).matched)
  assert.ok(matchSearchFields('[a]', ['col[a]']).matched)
})

test('multiple whitespace-separated terms are AND across fields', () => {
  assert.ok(matchSearchFields('user order', ['t_user_order_item']).matched)
  assert.ok(matchSearchFields('订单 usr', [{ text: 't_user', weight: 1 }, { text: '订单主表', weight: 0.45 }]).matched)
  assert.equal(matchSearchFields('user payment', ['t_user_order']).matched, false)
  // 全角空格同样分词。
  assert.ok(matchSearchFields('t_order　usr', ['t_user_order_item']).matched)
  assert.deepEqual(searchTerms('  t_order　usr  '), ['t_order', 'usr'])
})

test('empty and whitespace-only queries match everything with zero score', () => {
  assert.deepEqual(matchSearchFields('', ['anything']), { matched: true, score: 0 })
  assert.deepEqual(matchSearchFields(' \t　 ', ['anything']), { matched: true, score: 0 })
  assert.deepEqual(matchSearchFields('', []), { matched: true, score: 0 })
})

test('field weights affect score but not match result', () => {
  const name = matchSearchFields('user', [{ text: 'user', weight: 1 }])
  const comment = matchSearchFields('user', [{ text: 'user', weight: 0.45 }])
  assert.ok(name.matched && comment.matched)
  assert.ok(name.score > comment.score)
  // 同一词跨字段取加权最高分，不做无意义叠加。
  const both = matchSearchFields('user', [{ text: 'user', weight: 1 }, { text: 'user', weight: 0.45 }])
  assert.equal(both.score, name.score)
})

test('unicode code points and highlight ranges stay aligned with UTF-16 offsets', () => {
  const hit = scoreSearchTerm('a', '😀A')
  assert.ok(hit.score > 0)
  assert.deepEqual(hit.ranges, [2, 3])
  const sub = scoreSearchTerm('😀A', 'x😀a')
  assert.ok(sub.score > 0)
  assert.ok(sub.ranges.length >= 2)
})
}

// ---- sql-completion-source.test.mjs ----
{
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
    ['SELECT * FROM `用户', 'SELECT * FROM `用户'.length, '`用户', '`用户` ', 'SELECT * FROM `用户` '],
    ['SELECT * FROM `用户`', 'SELECT * FROM `用户`'.length, '`用户`', '`用户` ', 'SELECT * FROM `用户` '],
  ]) {
    const value = source(fakeContext(sql, pos))
    assert.equal(value instanceof Promise, false)
    assert.equal(sql.slice(value.from, value.to), expected)
    assert.equal(value.options.find(item => item.label === '用户').apply, apply)
    assert.equal(sql.slice(0, value.from) + value.options.find(item => item.label === '用户').apply + sql.slice(value.to), replaced)
  }
  const sql = 'SELECT * FROM 用户 WHERE 客户'
  const value = source(fakeContext(sql, sql.length))
  assert.equal(value.options.find(item => item.label === '姓名').apply, '姓名 ')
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

test('completion result update recomputes synchronously and keeps option identity for typing and cursor moves', async () => {
  const connection = { id: 'sync-update', generation: 'g', dialect: 'mysql', database: 'biz' }
  const cache = new SchemaCache(async (_connection, input) => input.kind === 'tables'
    ? { items: [{ name: 'users', kind: 'BASE TABLE' }, { name: 'user_stats', kind: 'BASE TABLE' }] }
    : { columns: [{ name: 'id', type: 'bigint' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }, { emitCoalesceMs: 0, schedule: task => task() })
  await cache.loadTables(connection, 'biz')
  await cache.loadColumns(connection, 'biz', 'users')
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const source = createSqlCompletionSource(() => live)
  const openedSql = 'SELECT * FROM us'
  const opened = source(fakeContext(openedSql, openedSql.length))
  const users = opened.options.find(item => item.label === 'users')
  assert.ok(users)
  const typedSql = 'SELECT * FROM user'
  const typed = opened.update(opened, opened.from, opened.to, fakeContext(typedSql, typedSql.length))
  assert.equal(typed instanceof Promise, false)
  assert.ok(typed.options.some(item => item.label === 'users'))
  assert.strictEqual(typed.options.find(item => item.label === 'users'), users)
  const movedSql = 'SELECT * FROM user'
  const movedPos = movedSql.length - 1
  const moved = typed.update(typed, typed.from, typed.to, fakeContext(movedSql, movedPos))
  assert.equal(moved.to, movedPos)
  assert.strictEqual(moved.options.find(item => item.label === 'users'), users)
  const none = moved.update(moved, moved.from, moved.to, fakeContext('SELECT ', 'SELECT '.length))
  assert.deepEqual(none.options, [])
})

test('table completion requests missing table comments and shows them once stats arrive', async () => {
  const connection = { id: 'comment-loading', generation: 'g', dialect: 'mysql', database: 'biz' }
  const requested = []
  const cache = new SchemaCache(async () => ({ items: [{ name: 'users', kind: 'BASE TABLE' }, { name: 'orders', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }), {
    emitCoalesceMs: 0,
    tableStats: async (_connection, input) => {
      requested.push(input.tables)
      return { items: input.tables.map(name => ({ name, comment: name === 'users' ? '用户表' : '订单表' })), source: 'test' }
    },
  })
  await cache.loadTables(connection, 'biz')
  assert.deepEqual(cache.tablesSnapshot(connection, 'biz')?.map(item => item.comment), ['', ''])
  const ready = new Promise(resolve => {
    cache.subscribe(() => {
      if (cache.tablesSnapshot(connection, 'biz')?.every(item => item.comment)) resolve()
    })
  })
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const source = createSqlCompletionSource(() => live)
  const first = source(fakeContext('SELECT * FROM ', 'SELECT * FROM '.length, { explicit: true }))
  assert.ok(first.options.some(item => item.label === 'users'))
  for (let i = 0; i < 100 && !cache.tablesSnapshot(connection, 'biz')?.every(item => item.comment); i++) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  await ready
  assert.deepEqual([...requested[0]].sort(), ['orders', 'users'])
  const second = source(fakeContext('SELECT * FROM ', 'SELECT * FROM '.length, { explicit: true }))
  assert.equal(second.options.find(item => item.label === 'users').detail, '用户表')
  assert.equal(second.options.find(item => item.label === 'orders').detail, '订单表')
  source(fakeContext('SELECT * FROM ', 'SELECT * FROM '.length, { explicit: true }))
  assert.equal(requested.length, 1)
})

test('refreshed table comments update option detail without replacing the option object', async () => {
  const connection = { id: 'comment-refresh', generation: 'g', dialect: 'mysql', database: 'biz' }
  let comment = '旧注释'
  const cache = new SchemaCache(async (_connection, input) => input.kind === 'tables'
    ? { items: [{ name: 'users', kind: 'BASE TABLE', comment }], more: false, collectedAt: '', source: 'test' }
    : { columns: [{ name: 'id', type: 'bigint' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }, { emitCoalesceMs: 0, schedule: task => task() })
  await cache.loadTables(connection, 'biz')
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const source = createSqlCompletionSource(() => live)
  const sql = 'SELECT * FROM us'
  const first = source(fakeContext(sql, sql.length))
  const selected = first.options.find(item => item.label === 'users')
  assert.equal(selected.detail, '旧注释')
  const fingerprint = completionOptionFingerprint(live, sql, sql.length)
  comment = '用户表'
  await cache.loadTables(connection, 'biz', { refresh: true })
  const refreshed = source(fakeContext(sql, sql.length))
  const updated = refreshed.options.find(item => item.label === 'users')
  assert.strictEqual(updated, selected)
  assert.equal(updated.detail, '用户表')
  assert.notEqual(completionOptionFingerprint(live, sql, sql.length), fingerprint)
})

test('explicitly opened completion at an implicit-closed slot keeps its cache fingerprint', async () => {
  const connection = { id: 'explicit-blank', generation: 'g', dialect: 'mysql', database: 'biz' }
  const cache = new SchemaCache(async (_connection, input) => input.kind === 'tables'
    ? { items: [{ name: 'users', kind: 'BASE TABLE' }, { name: 'orders', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
    : { columns: [{ name: 'id', type: 'bigint' }, { name: 'name', type: 'varchar' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }, { emitCoalesceMs: 0, schedule: task => task() })
  await cache.loadTables(connection, 'biz')
  await cache.loadColumns(connection, 'biz', 'users')
  const live = { dialect: 'mysql', schema: 'biz', connection, cache }
  const source = createSqlCompletionSource(() => live)
  const sql = 'SELECT * FROM users WHERE '
  assert.equal(source(fakeContext(sql, sql.length)), null)
  const opened = source(fakeContext(sql, sql.length, { explicit: true }))
  assert.ok(opened.options.length > 0)
  const openFingerprint = opened.options.map(item => `${item.label}\0${typeof item.apply === 'string' ? item.apply : ''}\0${item.type || ''}\0${item.detail || ''}`).join('\n')
  assert.equal(completionOptionFingerprint(live, sql, sql.length), openFingerprint)
  const refresh = completionRefreshAction({ focused: true, live, sql, pos: sql.length, status: 'active', openFingerprint, seen: { tables: 2, intoColumns: '' } })
  assert.equal(refresh.action, 'skip')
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

async function readyCompletionLive(id, tables, columnsByTable) {
  const connection = { id, generation: 'g', dialect: 'mysql', database: 'biz' }
  const cache = new SchemaCache(async (_connection, input) => {
    if (input.kind === 'tables') return { items: tables.map(name => typeof name === 'string' ? { name, kind: 'BASE TABLE' } : name) }
    return { columns: (columnsByTable[input.table] || []).map(name => ({ name })), collectedAt: '', source: 'test', primaryKeys: [] }
  }, { emitCoalesceMs: 0, schedule: task => task() })
  await cache.loadTables(connection, 'biz')
  for (const table of tables) await cache.loadColumns(connection, 'biz', table)
  return { dialect: 'mysql', schema: 'biz', connection, cache }
}

function optionsAt(live, sql, pos = sql.length) {
  const typed = sql.slice(0, pos).match(/[`"\p{L}\p{N}_$#]*$/u)?.[0] || ''
  return computeCompletion(live, sql, pos, typed, true)?.options || []
}

const after = (sql, marker) => sql.indexOf(marker) + marker.length

test('completion accepts append one trailing space only before a safe boundary', async () => {
  const live = await readyCompletionLive('spacing', ['users'], { users: ['id', 'name'] })
  const apply = (sql, pos, label) => optionsAt(live, sql, pos).find(item => item.label === label)?.apply
  assert.equal(apply('SELECT * FROM us', after('SELECT * FROM us', 'us'), 'users'), 'users ')
  assert.equal(apply('SELECT * FROM us\nWHERE id = 1', after('SELECT * FROM us', 'us'), 'users'), 'users ')
  assert.equal(apply('SELECT * FROM us\n', after('SELECT * FROM us', 'us'), 'users'), 'users ')
  assert.equal(apply('SELECT * FROM us  \nWHERE id = 1', after('SELECT * FROM us', 'us'), 'users'), 'users')
  assert.equal(apply('SELECT * FROM us WHERE', after('SELECT * FROM us WHERE', 'us'), 'users'), 'users')
  assert.equal(apply('SELECT * FROM us;', after('SELECT * FROM us;', 'us'), 'users'), 'users')
  assert.equal(apply('SELECT na FROM users', after('SELECT na FROM users', 'na'), 'name'), 'name')
  assert.equal(apply('SELECT na, id FROM users', after('SELECT na, id FROM users', 'na'), 'name'), 'name')
  assert.equal(apply('SELECT id FROM users WHERE na=1', after('SELECT id FROM users WHERE na=1', 'na'), 'name'), 'name ')
  assert.equal(apply('SELECT id FROM users WHERE na.name = 1', after('SELECT id FROM users WHERE na.name = 1', 'na'), 'name'), 'name')
  assert.equal(apply('SELECT * FROM users WHE', after('SELECT * FROM users WHE', 'WHE'), 'WHERE'), 'WHERE ')
})

test('JOIN table completion applies alias and ON scaffold with right-side protection', async () => {
  const live = await readyCompletionLive('join-apply', ['users', 'orders'], { users: ['id'], orders: ['id', 'user_id'] })
  const apply = (sql, pos, label) => optionsAt(live, sql, pos).find(item => item.label === label)?.apply
  assert.equal(apply('SELECT * FROM users u JOIN ord', after('SELECT * FROM users u JOIN ord', 'ord'), 'orders'), 'orders o ON ')
  assert.equal(apply('SELECT * FROM users u CROSS JOIN ord', after('SELECT * FROM users u CROSS JOIN ord', 'ord'), 'orders'), 'orders o ')
  assert.equal(apply('SELECT * FROM users u NATURAL LEFT JOIN ord', after('SELECT * FROM users u NATURAL LEFT JOIN ord', 'ord'), 'orders'), 'orders o ')
  assert.equal(apply('SELECT * FROM users u JOIN us', 'SELECT * FROM users u JOIN us'.length, 'users'), 'users u2 ON ')
  assert.equal(apply('SELECT * FROM us', after('SELECT * FROM us', 'us'), 'users'), 'users ')
  assert.equal(apply('INSERT INTO us', after('INSERT INTO us', 'us'), 'users'), 'users ')
  assert.equal(apply('UPDATE us', after('UPDATE us', 'us'), 'users'), 'users ')
  assert.equal(apply('SELECT * FROM users u JOIN `ord', after('SELECT * FROM users u JOIN `ord', 'ord'), 'orders'), '`orders` o ON ')
  assert.equal(apply('SELECT * FROM users u JOIN ord ON u.id = o.user_id', after('SELECT * FROM users u JOIN ord ON u.id = o.user_id', 'ord'), 'orders'), 'orders o')
  assert.equal(apply('SELECT * FROM users u JOIN ord o ON u.id = o.user_id', after('SELECT * FROM users u JOIN ord o ON u.id = o.user_id', 'ord'), 'orders'), 'orders')
})

test('ORDER BY and GROUP BY complete select aliases and direction keywords with trailing spaces', async () => {
  const live = await readyCompletionLive('select-alias', ['users'], { users: ['id', 'name'] })
  const apply = (sql, label) => optionsAt(live, sql).find(item => item.label === label)?.apply
  assert.equal(apply('SELECT COUNT(*) AS cnt FROM users GROUP BY c', 'cnt'), 'cnt ')
  assert.equal(apply('SELECT COUNT(*) AS cnt FROM users ORDER BY c', 'cnt'), 'cnt ')
  assert.equal(apply('SELECT COUNT(*) AS cnt FROM users GROUP BY id HAVING c', 'cnt'), 'cnt ')
  assert.equal(apply('SELECT COUNT(*) AS cnt FROM users WHERE c', 'cnt'), undefined)
  assert.equal(apply('SELECT id AS uid FROM users ORDER BY u', 'uid'), 'uid ')
  assert.equal(apply('SELECT id AS uid FROM users WHERE u', 'uid'), undefined)
  assert.equal(apply('SELECT id FROM users ORDER BY id d', 'DESC'), 'DESC ')
})

test('completion options rank selection counts within the same match tier and boost band', async () => {
  const live = await readyCompletionLive('usage-rank', ['users', 'user_stats', 'x_users'], { users: ['id'], user_stats: ['id'], x_users: ['id'] })
  const store = createCompletionUsageStore({ storage: null, listen: false })
  const sql = 'SELECT * FROM us'
  const tables = () => (computeCompletion(live, sql, sql.length, 'us', true, store)?.options || []).filter(item => item.type === 'namespace')
  const target = table => ({ kind: 'table', connectionId: 'usage-rank', dialect: 'mysql', schema: 'biz', table })

  assert.deepEqual(tables().map(item => item.label).slice(0, 2), ['users', 'user_stats'])
  store.record(target('user_stats'), 1000)
  store.record(target('user_stats'), 2000)
  assert.equal(tables()[0].label, 'user_stats')

  store.record(target('users'), 3000)
  store.record(target('users'), 4000)
  assert.equal(tables()[0].label, 'users')

  for (let index = 0; index < 20; index++) store.record(target('x_users'), 5000 + index)
  const after = tables().map(item => item.label)
  assert.equal(after[0], 'users')
  assert.ok(after.indexOf('x_users') > after.indexOf('user_stats'))
})

test('selection frequency never lifts a comment hit above a prefix match', async () => {
  const live = await readyCompletionLive('usage-comment', [
    { name: 'users', kind: 'BASE TABLE' },
    { name: 'vip', kind: 'BASE TABLE', comment: 'user archive' },
  ], { users: ['id'], vip: ['id'] })
  const store = createCompletionUsageStore({ storage: null, listen: false })
  const sql = 'SELECT * FROM user'
  const before = computeCompletion(live, sql, sql.length, 'user', true, store)?.options || []
  assert.equal(before[0]?.label, 'users')
  assert.ok(before.some(item => item.label === 'vip'))

  for (let index = 0; index < 50; index++) store.record({ kind: 'table', connectionId: 'usage-comment', dialect: 'mysql', schema: 'biz', table: 'vip' }, 1000 + index)
  const after = computeCompletion(live, sql, sql.length, 'user', true, store)?.options || []
  assert.equal(after[0]?.label, 'users')
  assert.ok(after.findIndex(item => item.label === 'vip') > 0)
})

test('completion usage does not lift a keyword above higher-priority columns', async () => {
  const live = await readyCompletionLive('usage-priority', ['users'], { users: ['id'] })
  const store = createCompletionUsageStore({ storage: null, listen: false })
  const sql = 'SELECT * FROM users WHERE '
  const before = computeCompletion(live, sql, sql.length, '', true, store)?.options || []
  assert.ok(before.some(item => item.type === 'keyword' && item.label === 'AND'))

  for (let index = 0; index < 30; index++) store.record({ kind: 'keyword', keyword: 'AND' }, 1000 + index)
  const after = computeCompletion(live, sql, sql.length, '', true, store)?.options || []
  assert.equal(after[0]?.type, 'property')
  assert.ok(after.findIndex(item => item.type === 'keyword' && item.label === 'AND') > 0)
})

test('accepted column completion counts follow the resolved table across aliases', async () => {
  const live = await readyCompletionLive('usage-column', ['users', 'orders'], { users: ['id'], orders: ['id'] })
  const store = createCompletionUsageStore({ storage: null, listen: false })
  const source = createSqlCompletionSource(() => live, undefined, store)
  const firstSql = 'SELECT i FROM users u JOIN orders o ON u.id = o.id'
  const first = source(fakeContext(firstSql, 'SELECT i'.length, { explicit: true }))
  assert.equal(first instanceof Promise, false)
  const userOption = first.options.find(item => item.label === 'id' && item.apply?.trim() === 'u.id')
  const orderOption = first.options.find(item => item.label === 'id' && item.apply?.trim() === 'o.id')
  assert.ok(userOption && orderOption)

  source.recordAccepted(userOption)
  assert.equal(store.get({ kind: 'column', connectionId: 'usage-column', dialect: 'mysql', schema: 'biz', table: 'users', column: 'id' })?.count, 1)
  assert.equal(store.get({ kind: 'column', connectionId: 'usage-column', dialect: 'mysql', schema: 'biz', table: 'orders', column: 'id' }), undefined)

  const secondSql = 'SELECT i FROM users x JOIN orders o ON x.id = o.id'
  const second = source(fakeContext(secondSql, 'SELECT i'.length, { explicit: true }))
  const ids = second.options.filter(item => item.label === 'id')
  assert.equal(ids[0].apply?.trim(), 'x.id')
})

test('selection frequency changes option order without replacing equivalent option objects', async () => {
  const live = await readyCompletionLive('usage-reuse', ['users', 'user_stats'], { users: ['id'], user_stats: ['id'] })
  const store = createCompletionUsageStore({ storage: null, listen: false })
  const source = createSqlCompletionSource(() => live, undefined, store)
  const sql = 'SELECT * FROM us'
  const first = source(fakeContext(sql, sql.length, { explicit: true }))
  const users = first.options.find(item => item.label === 'users')
  const stats = first.options.find(item => item.label === 'user_stats')
  assert.ok(users && stats)

  source.recordAccepted(stats)
  const second = source(fakeContext(sql, sql.length, { explicit: true }))
  assert.strictEqual(second.options.find(item => item.label === 'users'), users)
  assert.strictEqual(second.options.find(item => item.label === 'user_stats'), stats)
  assert.equal(second.options[0].label, 'user_stats')
})
}
