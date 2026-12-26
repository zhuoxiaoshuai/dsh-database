import test from 'node:test'
import assert from 'node:assert/strict'
import { SchemaCache } from '../../../../src/client/schema/schema-cache.ts'

test('SYSTEM VIEW objects are cached as tables while real views stay views', async () => {
  const cache = new SchemaCache(async (_connection, input) => input.kind === 'tables'
    ? { items: [{ name: 'TABLES', kind: 'SYSTEM VIEW' }, { name: 'ORDERS_V', kind: 'VIEW' }] }
    : { columns: [] })
  const c = { id: 'system-view', generation: 'g', dialect: 'mysql' }
  const rows = await cache.loadTables(c, 'information_schema')
  assert.deepEqual(rows.map(row => [row.name, row.kind]), [['TABLES', 'table'], ['ORDERS_V', 'view']])
})

test('index-only results do not satisfy column or key metadata reads', async () => {
  const calls = []
  const cache = new SchemaCache(async (_connection, input) => {
    calls.push(input.kind)
    if (input.kind === 'indexes') return { indexes: { status: 'actual', values: [] } }
    return { detailScope: 'keys', columns: [{ name: 'ID' }], primaryKeys: ['ID'] }
  })
  const c = { id: 'indexes-first', generation: 'g', dialect: 'mysql' }
  await cache.loadIndexes(c, 'app', 't')
  assert.equal(cache.columnsSnapshot(c, 'app', 't'), undefined)
  const detail = await cache.loadTable(c, 'app', 't', { detailScope: 'keys' })
  assert.deepEqual(detail.primaryKeys, ['ID'])
  assert.deepEqual(cache.columnsSnapshot(c, 'app', 't').columns, [{ name: 'ID' }])
  assert.deepEqual(calls, ['indexes', 'table'])
})

test('partial index sections are resolved cache entries instead of endless loading', async () => {
  const calls = []
  const cache = new SchemaCache(async (_connection, input) => {
    calls.push(input.kind)
    return { indexes: { status: 'partial', truncated: true, values: [{ name: 'IX_KNOWN', columns: ['ID'] }] }, collectedAt: '', source: 'fixture' }
  })
  const c = { id: 'partial-indexes', generation: 'g', dialect: 'oracle' }
  const first = await cache.loadIndexes(c, 'app', 't')
  const second = await cache.loadIndexes(c, 'app', 't')
  assert.equal(first.indexes.status, 'partial')
  assert.equal(second.indexes.status, 'partial')
  assert.deepEqual(calls, ['indexes'])
})

test('OB Oracle table load publishes DESC skeleton before full dictionary detail', async () => {
  const calls = []
  let finishFull
  const cache = new SchemaCache(async (_connection, input) => {
    calls.push({ ...input })
    if (input.detailScope === 'preview') return {
      columns: [{ name: 'ID', type: 'NUMBER(38)', nullable: 'N', key: 'PRI', defaultValue: null, extra: '' }],
      primaryKeys: ['ID'], detailScope: 'preview', preview: true, collectedAt: '', source: 'DESC',
    }
    if (input.detailScope === 'keys') return { detailScope: 'keys', columns: [{ name: 'ID' }], primaryKeys: ['ID'], collectedAt: '', source: 'dict' }
    return await new Promise(resolve => { finishFull = resolve })
  })
  const c = { id: 'ob-preview', generation: 'g', dialect: 'oceanbase-oracle' }
  const loading = cache.loadTable(c, 'APP', 'T')
  for (let i = 0; i < 100 && !cache.detailSnapshot(c, 'APP', 'T'); i += 1) await new Promise(resolve => setTimeout(resolve, 1))
  const skeleton = cache.detailSnapshot(c, 'APP', 'T')
  assert.equal(skeleton?.preview, true)
  assert.equal(skeleton.columns[0].type, 'NUMBER(38)')
  assert.equal(cache.detailStatus(c, 'APP', 'T')?.status, 'loading')
  assert.deepEqual(calls.map(call => call.detailScope), ['preview', undefined])
  finishFull({ columns: [{ name: 'ID', type: 'NUMBER', comment: '主键', extra: '' }], indexes: { status: 'actual', values: [] }, constraints: { status: 'actual', values: [] }, collectedAt: '', source: 'dict' })
  const full = await loading
  assert.equal(full.detailScope, undefined)
  assert.equal(cache.detailSnapshot(c, 'APP', 'T').columns[0].comment, '主键')
  assert.equal(cache.detailStatus(c, 'APP', 'T')?.status, 'ready')
  const refreshing = cache.loadTable(c, 'APP', 'T', { refresh: true })
  for (let i = 0; i < 100 && calls.length < 3; i += 1) await new Promise(resolve => setTimeout(resolve, 1))
  assert.deepEqual(calls.map(call => call.detailScope), ['preview', undefined, undefined])
  finishFull({ columns: [{ name: 'ID', type: 'NUMBER', comment: '刷新后', extra: '' }], indexes: { status: 'actual', values: [] }, constraints: { status: 'actual', values: [] }, collectedAt: '', source: 'dict' })
  assert.equal((await refreshing).columns[0].comment, '刷新后')
  const beforeKeys = calls.length
  await cache.loadTable(c, 'APP', 'KEYS', { detailScope: 'keys' })
  assert.deepEqual(calls.slice(beforeKeys).map(call => call.detailScope), ['keys'])
})

test('OB Oracle keeps DESC skeleton when full detail fails and skips preview when DESC fails', async () => {
  const failing = new SchemaCache(async (_connection, input) => {
    if (input.detailScope === 'preview') return { columns: [{ name: 'ID', type: 'NUMBER(38)', extra: '' }], primaryKeys: ['ID'], detailScope: 'preview', preview: true, collectedAt: '', source: 'DESC' }
    throw new Error('user_tab_cols timeout')
  })
  const c = { id: 'ob-preview-fallback', generation: 'g', dialect: 'oceanbase-oracle' }
  await assert.rejects(failing.loadTable(c, 'APP', 'T'), /timeout/)
  const kept = failing.detailSnapshot(c, 'APP', 'T')
  assert.equal(kept?.preview, true)
  assert.equal(kept.columns[0].type, 'NUMBER(38)')
  assert.equal(failing.detailStatus(c, 'APP', 'T')?.status, 'error')
  const scopes = []
  const fallback = new SchemaCache(async (_connection, input) => {
    scopes.push(input.detailScope)
    if (input.detailScope === 'preview') throw new Error('DESC unsupported')
    return { columns: [{ name: 'ID', type: 'NUMBER', extra: '' }], indexes: { status: 'actual', values: [] }, constraints: { status: 'actual', values: [] }, collectedAt: '', source: 'dict' }
  })
  const result = await fallback.loadTable(c, 'APP', 'T2')
  assert.equal(result.columns[0].type, 'NUMBER')
  assert.deepEqual(scopes, ['preview', undefined])
})

test('every shared waiter cancels independently, including the initiator', async () => {
  let finish, nativeSignal
  const cache = new SchemaCache(async (_c, _i, signal) => {nativeSignal=signal;return await new Promise(resolve=>{finish=resolve})})
  const c={id:'independent',generation:'g',dialect:'mysql'}, first=new AbortController(), peer=new AbortController()
  const a=cache.loadColumns(c,'app','t',{signal:first.signal}), b=cache.loadColumns(c,'app','t',{signal:peer.signal})
  const cancelled=assert.rejects(a,{name:'AbortError'})
  first.abort();await cancelled
  assert.equal(nativeSignal.aborted,false)
  finish({columns:[{name:'kept'}]})
  assert.equal((await b).columns[0].name,'kept')
})

test('late index replies cannot resurrect invalidated detail', async () => {
  let finish
  const cache=new SchemaCache(async (_c,input)=>input.kind==='indexes'?await new Promise(resolve=>{finish=resolve}):{columns:[{name:'old'}]})
  const c={id:'late-index',generation:'g',dialect:'mysql'}
  await cache.loadTable(c,'app','t')
  const pending=cache.loadIndexes(c,'app','t')
  const rejected=assert.rejects(pending,{name:'AbortError'})
  cache.invalidateTable(c,'app','t');finish({indexes:{status:'actual',values:[]}})
  await rejected
  assert.equal(cache.detailSnapshot(c,'app','t'),undefined)
})

test('peer cancellation detaches promptly and last waiter cancellation aborts shared work', async () => {
  let finish, nativeSignal, calls=0
  const cache=new SchemaCache(async (_c,_i,signal)=>{calls++;nativeSignal=signal;return await new Promise(resolve=>{finish=resolve})})
  const c={id:'peer-abort',generation:'g',dialect:'mysql'}, first=new AbortController(), peer=new AbortController()
  const a=cache.loadColumns(c,'app','t',{signal:first.signal}), b=cache.loadColumns(c,'app','t',{signal:peer.signal})
  const peerRejected=assert.rejects(b,{name:'AbortError'});peer.abort();await peerRejected
  assert.equal(nativeSignal.aborted,false)
  const firstRejected=assert.rejects(a,{name:'AbortError'});first.abort();await firstRejected
  assert.equal(nativeSignal.aborted,true)
  const stale=finish
  const next=cache.loadColumns(c,'app','t')
  finish({columns:[{name:'fresh'}]});stale({columns:[{name:'stale'}]})
  assert.equal((await next).columns[0].name,'fresh')
  assert.equal(calls,2)
})

test('late full detail cannot overwrite a newer refresh', async () => {
  const pending=[]
  const cache=new SchemaCache(async (_c,_i)=>await new Promise(resolve=>{pending.push(resolve)}))
  const c={id:'detail-columns',generation:'g',dialect:'mysql'}
  const stale=cache.loadTable(c,'app','t'), staleRejected=assert.rejects(stale,{name:'AbortError'})
  const fresh=cache.loadColumns(c,'app','t',{refresh:true})
  assert.equal(pending.length,2)
  pending[1]({columns:[{name:'fresh'}]});await fresh
  pending[0]({columns:[{name:'old'}]});await staleRejected
  assert.equal(cache.columnsSnapshot(c,'app','t').columns[0].name,'fresh')
  assert.equal((await cache.loadColumns(c,'app','t')).columns[0].name,'fresh')
})

test('prefetch explicitly retains background priority with shared controller', async () => {
  const calls=[]
  const cache=new SchemaCache(async (_c,input)=>{calls.push(input);return input.kind==='tables'?{items:[{name:'t'}]}:{columns:[]}})
  const c={id:'background',generation:'g',dialect:'mysql'}
  cache.prefetchColumns(c,'app',['t'])
  await new Promise(resolve=>setTimeout(resolve,20))
  assert.ok(calls.length>=2)
  assert.ok(calls.every(input=>input.background===true))
  cache.cancelPending()
})

test('index-only data is not a complete columns or table cache hit', async () => {
  const calls=[]
  const cache=new SchemaCache(async (_c,input)=>{calls.push(input.kind);return input.kind==='indexes'?{indexes:{status:'actual',values:[]}}:{columns:[{name:'actual'}]}})
  const c={id:'indexes-only',generation:'g',dialect:'mysql'}
  await cache.loadIndexes(c,'app','t')
  assert.equal((await cache.loadColumns(c,'app','t')).columns[0].name,'actual')
  assert.equal((await cache.loadTable(c,'app','t')).columns[0].name,'actual')
  // 补全走整表详情后，树/对象页直接复用同一份缓存，不再补发 table 请求。
  assert.deepEqual(calls,['indexes','table'])
})

test('columns-only full detail cannot satisfy keys scope, and keys scope cannot masquerade as full detail', async () => {
  const calls=[]
  const cache=new SchemaCache(async (_c,input)=>{
    calls.push(input.detailScope)
    if(input.detailScope==='keys'){
      return {
        detailScope:'keys',columns:[{name:'id'}],
        indexes:{status:'actual',values:[{name:'ix_id',unique:false,type:'BTREE',columns:['id']}]},
        constraints:{status:'actual',values:[]},primaryKeys:['id'],collectedAt:'',source:'mysql keys',
      }
    }
    return {
      columns:[{name:'id'}],indexes:{status:'omitted',values:[]},constraints:{status:'omitted',values:[]},
      collectedAt:'',source:'mysql full columns',
    }
  })
  const c={id:'scope-upgrade',generation:'g',dialect:'mysql'}
  await cache.loadTable(c,'app','t')
  const keys=await cache.loadTable(c,'app','t',{detailScope:'keys'})
  assert.equal(keys.indexes.status,'actual')
  assert.equal(keys.indexes.values.length,1)
  const full=await cache.loadTable(c,'app','t')
  assert.equal(full.indexes.status,'omitted')
  await cache.loadTable(c,'app','t')
  assert.deepEqual(calls,[undefined,'keys',undefined])
})

test('completion, tree and object page share one table metadata request', async () => {
  const calls=[]
  const cache=new SchemaCache(async (_c,input)=>{
    calls.push(input.kind)
    return input.kind==='table'
      ? {columns:[{name:'id'}],indexes:{status:'actual',values:[]},constraints:{status:'actual',values:[]}}
      : {columns:[{name:'id'}]}
  })
  const c={id:'dedupe-paths',generation:'g',dialect:'mysql'}
  await cache.loadColumns(c,'app','t',{batched:true,background:true})
  await cache.loadTable(c,'app','t')
  await cache.loadTable(c,'app','t',{detailScope:'keys'})
  assert.deepEqual(calls,['table'])
  assert.deepEqual(cache.columnsSnapshot(c,'app','t').columns,[{name:'id'}])
})

test('prefetch stays thin and tree expansion waits before reading full detail', async () => {
  const calls=[]
  const pending=[]
  const cache=new SchemaCache(async (_c,input)=>{
    calls.push(input.kind)
    if(input.kind==='tables')return {items:[{name:'t'}],more:false}
    return await new Promise(resolve=>{pending.push(resolve)})
  })
  const c={id:'dedupe-prefetch',generation:'g',dialect:'mysql'}
  cache.prefetchColumns(c,'app',['t'])
  for(let i=0;i<200&&pending.length<1;i++)await new Promise(resolve=>setTimeout(resolve,1))
  assert.equal(pending.length,1)
  assert.deepEqual(calls,['tables','columns'])
  const tree=cache.loadTable(c,'app','t')
  await new Promise(resolve=>setTimeout(resolve,10))
  // 纯列预取在飞时，展开树不并发开第二路请求。
  assert.equal(pending.length,1)
  pending[0]({columns:[{name:'id'}],collectedAt:'',source:'test'})
  for(let i=0;i<200&&pending.length<2;i++)await new Promise(resolve=>setTimeout(resolve,1))
  assert.equal(pending.length,2)
  pending[1]({columns:[{name:'id'}],collectedAt:'',source:'test'})
  assert.equal((await tree).columns[0].name,'id')
  await cache.loadColumns(c,'app','t')
  assert.deepEqual(calls,['tables','columns','table'])
  cache.cancelPending()
})

test('oversized table detail falls back to columns-only metadata', async () => {
  const calls=[]
  const cache=new SchemaCache(async (_c,input)=>{
    calls.push(input.kind)
    if(input.kind==='table')throw new Error('元数据超过 1 MiB，请缩小检索范围。')
    return {columns:[{name:'id'}],collectedAt:'',source:'test'}
  })
  const c={id:'oversize',generation:'g',dialect:'mysql'}
  const columns=await cache.loadColumns(c,'app','t')
  assert.equal(columns.columns[0].name,'id')
  assert.deepEqual(calls,['table','columns'])
  assert.deepEqual(cache.columnsSnapshot(c,'app','t').columns,[{name:'id'}])
  assert.equal(cache.detailSnapshot(c,'app','t'),undefined)
})

test('failed refresh preserves visible data and full refresh updates completion columns', async () => {
  let version='old', fail=false
  const cache=new SchemaCache(async (_connection,input)=>{
    if(fail)throw new Error('temporary metadata failure')
    if(input.kind==='tables')return {items:[{name:version}],collectedAt:'',source:'fixture'}
    return {columns:[{name:version}],collectedAt:'',source:'fixture'}
  })
  const connection={id:'snapshot',generation:'g',dialect:'oracle'}
  await cache.loadTables(connection,'APP')
  await cache.loadColumns(connection,'APP','T')
  fail=true
  await assert.rejects(cache.loadTables(connection,'APP',{refresh:true}))
  assert.equal(cache.tablesSnapshot(connection,'APP')[0].name,'old')
  fail=false;version='new'
  await cache.loadTable(connection,'APP','T',{refresh:true})
  assert.equal(cache.columnsSnapshot(connection,'APP','T').columns[0].name,'new')
  cache.cancelPending()
})

test('warming table names never schedules implicit columns after cancellation', async () => {
  const calls = []
  const cache = new SchemaCache(async (_connection,input) => {
    calls.push(input.kind)
    return input.kind === 'tables' ? {items:[{name:'a'}],more:false} : {columns:[]}
  },{})
  const connection = {id:'a',generation:'g',dialect:'mysql'}
  cache.warmSchema(connection,'app')
  await new Promise(resolve => setImmediate(resolve))
  cache.cancelPending()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls,['tables'])
})

test('prefetch isolates connections and retires queued and running generations', async () => {
  const calls = [], waiting = []
  const catalog = async (connection, input, signal) => {
    if (input.kind === 'tables') return {items:[{name:'a'},{name:'b'},{name:'c'}], more:false}
    calls.push([connection.id, connection.generation, input.table])
    await new Promise((resolve, reject) => {waiting.push({connection, resolve, signal}); signal.addEventListener('abort', () => reject(abortError()), {once:true})})
    return {columns:[{name:'id'}]}
  }
  const cache = new SchemaCache(catalog, {prefetchConcurrency:4})
  const a = {id:'a',generation:'old',dialect:'mysql'}, b = {id:'b',generation:'b1',dialect:'mysql'}
  await Promise.all([cache.loadTables(a,'app'), cache.loadTables(b,'app')])
  cache.prefetchColumns(a,'app',['a','b','c']); cache.prefetchColumns(b,'app',['a'])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls.map(call => call[0]), ['a','b'])
  const fresh = {...a,generation:'new'}
  await cache.loadTables(fresh,'app')
  assert.equal(waiting[0].signal.aborted, true)
  cache.invalidateConnection(a)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.filter(call => call[0] === 'a').length, 1)
  assert.equal(cache.tablesSnapshot(fresh,'app').length, 3)
  waiting[1].resolve()
})

function abortError() {
  return Object.assign(new Error('signal is aborted without reason'), { name: 'AbortError' })
}

function waitUntilAborted(signal) {
  return new Promise((_resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError())
      return
    }
    signal?.addEventListener('abort', () => reject(abortError()), { once: true })
  })
}

test('quiet table load does not publish a loading state', async () => {
  let release
  const catalog = async () => {
    await new Promise(resolve => { release = resolve })
    return { items: [{ name: 'user', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
  }
  const cache = new SchemaCache(catalog)
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  const seen = []
  cache.subscribe(() => seen.push(cache.tablesStatus(connection, 'biz')?.status))
  const pending = cache.loadTables(connection, 'biz', { quiet: true })
  await Promise.resolve()
  assert.deepEqual(seen, [])
  release()
  await pending
  assert.deepEqual(seen, ['ready'])
})

test('schema cache pages tables and reuses details without extra catalog calls', async () => {
  let tableCalls = 0, detailCalls = 0
  const catalog = async (_connection, input) => {
    if (input.kind === 'tables') {
      tableCalls += 1
      if (input.offset) return { items: [{ name: 'orders', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
      return { items: [{ name: 'user', kind: 'BASE TABLE' }], more: true, collectedAt: '', source: 'test' }
    }
    detailCalls += 1
    return { columns: [{ name: 'id', key: 'PRI', type: 'bigint' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog)
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  const tables = await cache.loadTables(connection, 'biz')
  assert.deepEqual(tables.map(item => item.name), ['user', 'orders'])
  assert.equal(tableCalls, 2)
  await cache.loadTable(connection, 'biz', 'user')
  await cache.loadTable(connection, 'biz', 'user')
  assert.equal(detailCalls, 1)
  assert.deepEqual(cache.detailSnapshot(connection, 'biz', 'user')?.primaryKeys, ['id'])
})

test('late refresh responses cannot replace a newer epoch', async () => {
  let release
  let calls = 0
  const catalog = async (_connection, _input) => {
    calls += 1
    const n = calls
    if (n === 1) await new Promise(resolve => { release = resolve })
    return { items: [{ name: n === 1 ? 'stale' : 'fresh', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
  }
  const cache = new SchemaCache(catalog)
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  const first = cache.loadTables(connection, 'biz')
  const second = cache.loadTables(connection, 'biz', { refresh: true })
  release?.()
  await Promise.allSettled([first, second])
  assert.equal(cache.tablesSnapshot(connection, 'biz')?.[0]?.name, 'fresh')
})

test('error state backs off before retrying catalog', async () => {
  let now = 1000, detailCalls = 0
  const catalog = async () => {
    detailCalls += 1
    throw new Error('down')
  }
  const cache = new SchemaCache(catalog, { now: () => now, errorBackoffMs: 50 })
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  await assert.rejects(cache.loadTable(connection, 'biz', 'user'), /down/)
  await assert.rejects(cache.loadTable(connection, 'biz', 'user'), /down/)
  assert.equal(detailCalls, 1)
  now = 1060
  await assert.rejects(cache.loadTable(connection, 'biz', 'user'), /down/)
  assert.equal(detailCalls, 2)
})

test('prefetchColumns shares in-flight work and honors concurrency', async () => {
  let inflight = 0, max = 0, started = 0
  const catalog = async (_connection, input) => {
    if (input.kind === 'tables') return { items: [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }, { name: 'e' }], more: false, collectedAt: '', source: 'test' }
    started += 1
    inflight += 1
    max = Math.max(max, inflight)
    await new Promise(resolve => setTimeout(resolve, 20))
    inflight -= 1
    return { columns: [{ name: 'id' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog, { prefetchConcurrency: 2 })
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  await cache.loadTables(connection, 'biz')
  cache.prefetchColumns(connection, 'biz', ['a', 'b', 'c', 'd', 'a'])
  cache.prefetchColumns(connection, 'biz', ['b', 'e'])
  const deadline = Date.now() + 5000
  while (started < 5 || !cache.columnsSnapshot(connection, 'biz', 'e')) {
    assert.ok(Date.now() < deadline, 'prefetch should complete within the deadline')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.ok(max <= 2)
  assert.equal(started, 5)
  assert.ok(cache.columnsSnapshot(connection, 'biz', 'e'))
})

test('schemas and schema info load lazily and reuse cache', async () => {
  const calls = []
  const catalog = async (_connection, input) => {
    calls.push(input.kind)
    if (input.kind === 'schemas') {
      const all = [{ name: 'biz' }, { name: 'sys' }]
      return { items: input.offset ? [] : all, more: false, collectedAt: '', source: 'test' }
    }
    if (input.kind === 'schema') return { collectedAt: '', source: 'test', summary: { objects: 3, dataBytes: 10 } }
    throw new Error(`unexpected ${input.kind}`)
  }
  const cache = new SchemaCache(catalog)
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  const schemas = await cache.loadSchemas(connection)
  assert.deepEqual(schemas.map(item => item.name), ['biz', 'sys'])
  await cache.loadSchemas(connection)
  const info = await cache.loadSchemaInfo(connection, 'biz')
  await cache.loadSchemaInfo(connection, 'biz')
  assert.equal(info.summary.objects, 3)
  assert.deepEqual(calls, ['schemas', 'schema'])
  assert.equal(cache.tablesSnapshot(connection, 'biz'), undefined)
})

test('generation change drops stale schema entries', async () => {
  const catalog = async () => ({ items: [{ name: 'user', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' })
  const cache = new SchemaCache(catalog)
  const first = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  const second = { ...first, generation: 'g2' }
  await cache.loadTables(first, 'biz')
  await cache.loadTables(second, 'biz')
  assert.equal(cache.tablesSnapshot(first, 'biz'), undefined)
  assert.equal(cache.tablesSnapshot(second, 'biz')?.[0]?.name, 'user')
})

test('aborted table load rolls back and does not store an error', async () => {
  const controller = new AbortController()
  const catalog = async (_connection, _input, signal) => {
    await waitUntilAborted(signal)
    return { items: [{ name: 'late', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
  }
  const cache = new SchemaCache(catalog)
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  const pending = cache.loadTables(connection, 'biz', { signal: controller.signal })
  controller.abort()
  await assert.rejects(pending)
  assert.equal(cache.tablesSnapshot(connection, 'biz'), undefined)
  assert.notEqual(cache.tablesStatus(connection, 'biz')?.status, 'error')
})

test('cancelling a schema refresh keeps the cached directory without an error state', async () => {
  let calls = 0
  const catalog = async (_connection, _input, signal) => {
    calls += 1
    if (calls > 1) await waitUntilAborted(signal)
    return { items: [{ name: 'app' }], more: false, collectedAt: '', source: 'test' }
  }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0 })
  const connection = { id: 'cancel-refresh', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  await cache.loadSchemas(connection)
  const controller = new AbortController()
  const pending = cache.loadSchemas(connection, { signal: controller.signal, refresh: true })
  await Promise.resolve()
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  await waitFor(() => cache.schemasStatus(connection)?.status !== 'loading')
  assert.deepEqual(cache.schemasSnapshot(connection).map(row => row.name), ['app'], '取消刷新必须保留已渲染的目录')
  assert.equal(cache.schemasStatus(connection)?.status, 'ready')
})

test('a later catalog load retries after the previous request was aborted', async () => {
  let calls = 0
  const catalog = async (_connection, _input, signal) => {
    calls += 1
    if (calls === 1) await waitUntilAborted(signal)
    return { items: [{ name: 'app' }], more: false, collectedAt: '', source: 'test' }
  }
  const cache = new SchemaCache(catalog)
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  const first = new AbortController()
  const pending = cache.loadSchemas(connection, { signal: first.signal })
  await Promise.resolve()
  first.abort()
  await assert.rejects(pending)
  const second = cache.loadSchemas(connection)
  assert.deepEqual((await second).map(row => row.name), ['app'])
  assert.notEqual(cache.schemasStatus(connection)?.status, 'error')
})

test('invalidateConnection only drops one connection catalog', async () => {
  const catalog = async () => ({ items: [{ name: 'user', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' })
  const cache = new SchemaCache(catalog)
  const first = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  const second = { id: 'c2', generation: 'g1', dialect: 'mysql', name: 'n2', environment: 'sit', database: 'biz', version: '8' }
  await cache.loadTables(first, 'biz')
  await cache.loadTables(second, 'biz')
  cache.invalidateConnection(first)
  assert.equal(cache.tablesSnapshot(first, 'biz'), undefined)
  assert.equal(cache.tablesSnapshot(second, 'biz')?.[0]?.name, 'user')
})

test('index loads keep a newer epoch', async () => {
  let release
  let calls = 0
  const catalog = async (_connection, input) => {
    if (input.kind !== 'indexes') return { columns: [{ name: 'id' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
    calls += 1
    const n = calls
    if (n === 1) await new Promise(resolve => { release = resolve })
    return { indexes: { status: 'actual', values: [{ INDEX_NAME: n === 1 ? 'old_idx' : 'new_idx', COLUMN_NAME: 'id' }] }, collectedAt: '', source: 'test' }
  }
  const cache = new SchemaCache(catalog)
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  await cache.loadTable(connection, 'biz', 'user')
  const first = cache.loadIndexes(connection, 'biz', 'user')
  const second = cache.loadIndexes(connection, 'biz', 'user', { refresh: true })
  release?.()
  await Promise.allSettled([first, second])
  const names = (cache.detailSnapshot(connection, 'biz', 'user')?.indexes)?.values?.map(row => row.INDEX_NAME)
  assert.deepEqual(names, ['new_idx'])
})

test('warmSchema preserves names without scanning fields', async () => {
  let detailCalls = 0
  const catalog = async (_connection, input) => {
    if (input.kind === 'tables') {
      return {
        items: [
          { name: 'v1', kind: 'VIEW' }, { name: 'a', kind: 'BASE TABLE' }, { name: 'b', kind: 'BASE TABLE' },
          { name: 'c', kind: 'BASE TABLE' }, { name: 'd', kind: 'BASE TABLE' }, { name: 'e', kind: 'BASE TABLE' },
          { name: 'f', kind: 'BASE TABLE' }, { name: 'v2', kind: 'VIEW' },
        ],
        more: false, collectedAt: '', source: 'test',
      }
    }
    detailCalls += 1
    return { columns: [{ name: 'id' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog, { prefetchConcurrency: 2, emitCoalesceMs: 0 })
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  cache.warmSchema(connection, 'biz')
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(detailCalls, 0)
  assert.equal(cache.columnsSnapshot(connection, 'biz', 'a'), undefined)
  assert.equal(cache.columnsSnapshot(connection, 'biz', 'b'), undefined)
  assert.equal(cache.columnsSnapshot(connection, 'biz', 'c'), undefined)
  assert.equal(cache.columnsSnapshot(connection, 'biz', 'v1'), undefined)
})

test('on-demand prefetch runs before background prewarm', async () => {
  const finished = []
  const catalog = async (_connection, input) => {
    if (input.kind === 'tables') {
      return { items: [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'z' }], more: false, collectedAt: '', source: 'test' }
    }
    await new Promise(resolve => setTimeout(resolve, 15))
    finished.push(input.table)
    return { columns: [{ name: 'id' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog, { prefetchConcurrency: 1, emitCoalesceMs: 0 })
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  await cache.loadTables(connection, 'biz')
  cache.warmSchema(connection, 'biz')
  cache.prefetchColumns(connection, 'biz', ['z'])
  await new Promise(resolve => setTimeout(resolve, 120))
  assert.ok(finished.includes('z'))
  assert.deepEqual(finished, ['z'])
})

test('batched updates coalesce listener notifications', async () => {
  let emits = 0
  const catalog = async (_connection, input) => {
    if (input.kind === 'tables') return { items: [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }, { name: 'e' }], more: false, collectedAt: '', source: 'test' }
    await new Promise(resolve => setTimeout(resolve, 5))
    return { columns: [{ name: 'id' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog, { prefetchConcurrency: 5, emitCoalesceMs: 30 })
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  await cache.loadTables(connection, 'biz')
  cache.subscribe(() => { emits += 1 })
  cache.prefetchColumns(connection, 'biz', ['a', 'b', 'c', 'd', 'e'])
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.ok(emits < 5)
  assert.ok(emits >= 1)
})

test('table names publish page by page before later pages resolve', async () => {
  const pending = []
  const catalog = async (_connection, input) => {
    if (input.kind !== 'tables') return { items: [], more: false, collectedAt: '', source: 'test' }
    return await new Promise(resolve => { pending.push({ offset: input.offset, resolve }) })
  }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0 })
  const connection = { id: 'pages', generation: 'g', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  const load = cache.loadTables(connection, 'biz')
  assert.equal(pending.length, 1)
  pending[0].resolve({ items: [{ name: 't0', kind: 'BASE TABLE' }], more: true, collectedAt: '', source: 'test' })
  await new Promise(resolve => setTimeout(resolve, 1))
  assert.deepEqual(cache.tablesSnapshot(connection, 'biz').map(item => item.name), ['t0'])
  assert.equal(cache.tablesStatus(connection, 'biz').status, 'loading')
  assert.equal(cache.tablesStatus(connection, 'biz').partial, true)
  pending[1].resolve({ items: [{ name: 't1', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' })
  assert.deepEqual((await load).map(item => item.name), ['t0', 't1'])
  assert.equal(cache.tablesStatus(connection, 'biz').status, 'ready')
  assert.equal(cache.tablesStatus(connection, 'biz').partial, undefined)
})

test('stats distinguish loading, unknown and real zero', async () => {
  let release
  const catalog = async () => ({ items: [], more: false, collectedAt: '', source: 'test' })
  const tableStats = async () => {
    await new Promise(resolve => { release = resolve })
    return { items: [{ name: 't0', estimatedRows: 0, dataBytes: 0 }], collectedAt: '', source: 'test' }
  }
  const cache = new SchemaCache(catalog, { tableStats, emitCoalesceMs: 0 })
  const connection = { id: 'stats-three', generation: 'g', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  cache.loadTableStats(connection, 'biz', ['t0', 't1'])
  assert.equal(cache.statsStatus(connection, 'biz', 't0').status, 'loading')
  assert.equal(cache.statsStatus(connection, 'biz', 't0').value, undefined)
  assert.equal(cache.statsStatus(connection, 'biz', 'missing'), undefined)
  release()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(cache.statsSnapshot(connection, 'biz', 't0').estimatedRows, 0)
  assert.equal(cache.statsSnapshot(connection, 'biz', 't1'), undefined)
  assert.equal(cache.statsStatus(connection, 'biz', 't1').status, 'ready')
})

test('stats unavailable reason is retained instead of silently rendered as unknown', async () => {
  const catalog = async () => ({ items: [], more: false, collectedAt: '', source: 'test' })
  const tableStats = async () => ({ items: [], collectedAt: '', source: '统计不可用 · 权限不足' })
  const cache = new SchemaCache(catalog, { tableStats, emitCoalesceMs: 0 })
  const connection = { id: 'stats-notice', generation: 'g', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  cache.loadTableStats(connection, 'biz', ['t0'])
  for (let attempt = 0; attempt < 100 && cache.statsStatus(connection, 'biz', 't0')?.status !== 'ready'; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  const state = cache.statsStatus(connection, 'biz', 't0')
  assert.equal(state.status, 'ready')
  assert.equal(state.value, undefined)
  assert.equal(state.notice, '统计不可用 · 权限不足')
})

test('stats batch at 100 and halve after an oversized reply', async () => {
  const sizes = []
  const catalog = async () => ({ items: [], more: false, collectedAt: '', source: 'test' })
  const tableStats = async (_connection, input) => {
    sizes.push(input.tables.length)
    return { items: input.tables.map(name => ({ name, pad: 'x'.repeat(3000) })), collectedAt: '', source: 'test' }
  }
  const cache = new SchemaCache(catalog, { tableStats, emitCoalesceMs: 0 })
  const connection = { id: 'stats-batch', generation: 'g', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  cache.loadTableStats(connection, 'biz', Array.from({ length: 200 }, (_, index) => `t${index}`))
  for (let attempt = 0; attempt < 100 && !cache.statsSnapshot(connection, 'biz', 't199'); attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(sizes[0], 100)
  assert.ok(sizes[1] <= 50, `second batch should halve, got ${sizes[1]}`)
})

test('focused table jumps the stats queue', async () => {
  const batches = []
  const releases = []
  const catalog = async () => ({ items: [], more: false, collectedAt: '', source: 'test' })
  const tableStats = async (_connection, input) => {
    batches.push(input.tables.slice())
    await new Promise(resolve => { releases.push(resolve) })
    return { items: [], collectedAt: '', source: 'test' }
  }
  const cache = new SchemaCache(catalog, { tableStats, emitCoalesceMs: 0 })
  const connection = { id: 'stats-priority', generation: 'g', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  cache.loadTableStats(connection, 'biz', Array.from({ length: 150 }, (_, index) => `t${index}`))
  assert.equal(batches.length, 1)
  cache.loadTableStats(connection, 'biz', ['t149'], { priority: true })
  releases[0]()
  for (let attempt = 0; attempt < 100 && batches.length < 2; attempt += 1) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(batches[1][0], 't149')
  releases[1]()
})

test('unsupported dialects keep stats unknown without requests', async () => {
  let calls = 0
  const catalog = async () => ({ items: [], more: false, collectedAt: '', source: 'test' })
  const tableStats = async () => { calls += 1; return { items: [], collectedAt: '', source: 'test' } }
  const cache = new SchemaCache(catalog, { tableStats })
  const connection = { id: 'oracle-stats', generation: 'g', dialect: 'oracle', name: 'n', environment: 'sit', database: 'BIZ', version: '19' }
  cache.loadTableStats(connection, 'BIZ', ['T'])
  assert.equal(calls, 0)
  assert.equal(cache.statsStatus(connection, 'BIZ', 'T'), undefined)
})

test('retired generation discards late stats replies', async () => {
  let release
  const catalog = async () => ({ items: [], more: false, collectedAt: '', source: 'test' })
  const tableStats = async () => {
    await new Promise(resolve => { release = resolve })
    return { items: [{ name: 't0', estimatedRows: 7 }], collectedAt: '', source: 'test' }
  }
  const cache = new SchemaCache(catalog, { tableStats, emitCoalesceMs: 0 })
  const first = { id: 'stats-retire', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  cache.loadTableStats(first, 'biz', ['t0'])
  const second = { ...first, generation: 'g2' }
  await cache.loadTables(second, 'biz')
  release()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(cache.statsStatus(first, 'biz', 't0'), undefined)
  assert.equal(cache.statsSnapshot(second, 'biz', 't0'), undefined)
})

test('readiness reports names ready without implicit fields', async () => {
  const catalog = async (_connection, input) => {
    if (input.kind === 'tables') return { items: [{ name: 'a' }, { name: 'b' }], more: false, collectedAt: '', source: 'test' }
    return { columns: [{ name: 'id' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0 })
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  assert.equal(cache.readiness(connection, 'biz').tables, 'unknown')
  cache.warmSchema(connection, 'biz')
  await new Promise(resolve => setTimeout(resolve, 40))
  const ready = cache.readiness(connection, 'biz')
  assert.equal(ready.tables, 'ready')
  assert.equal(ready.columnsReady, 0)
})

async function waitFor(predicate, timeoutMs = 2000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待条件超时')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

test('stale snapshot renders immediately and waits for a manual refresh', async () => {
  const calls = []
  const cache = new SchemaCache(async (_connection, input) => {
    calls.push(input)
    if (!input.refresh) return { items: [{ name: 'cached', kind: 'BASE TABLE' }], stale: true, collectedAt: '', source: 'cache' }
    return { items: [{ name: 'fresh', kind: 'BASE TABLE' }], collectedAt: '', source: 'show' }
  })
  const connection = { id: 'stale-hit', generation: 'g', dialect: 'mysql' }
  const first = await cache.loadTables(connection, 'app')
  // 命中即渲染：内容立刻可见，且不自动发后台刷新。
  assert.deepEqual(first.map(row => row.name), ['cached'])
  const during = cache.tablesStatus(connection, 'app')
  assert.equal(during.status, 'ready')
  assert.equal(during.refreshing, undefined)
  assert.equal(calls.length, 1, '自动调用不得因服务端 stale 标记发请求')
  await new Promise(resolve => setTimeout(resolve, 40))
  await cache.loadTables(connection, 'app')
  assert.equal(calls.length, 1, '再次展开/自动调用仍不刷新')
  // 只有显式刷新才访问数据库。
  await cache.loadTables(connection, 'app', { refresh: true })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].refresh, true)
  assert.deepEqual(cache.tablesSnapshot(connection, 'app').map(row => row.name), ['fresh'])
  cache.cancelPending()
})

test('a failed manual refresh keeps rows and exposes a retryable error', async () => {
  const calls = []
  const cache = new SchemaCache(async (_connection, input) => {
    calls.push(input)
    if (!input.refresh) return { items: [{ name: 'cached', kind: 'BASE TABLE' }], stale: true, collectedAt: '', source: 'cache' }
    throw new Error('PD server timeout')
  })
  const connection = { id: 'stale-fail', generation: 'g', dialect: 'mysql' }
  await cache.loadTables(connection, 'app')
  assert.equal(calls.length, 1, '命中缓存不自动刷新')
  await assert.rejects(cache.loadTables(connection, 'app', { refresh: true }))
  const status = cache.tablesStatus(connection, 'app')
  assert.equal(status.refreshing, undefined, '失败必须停止加载态')
  assert.match(status.error, /PD server timeout/)
  assert.deepEqual(cache.tablesSnapshot(connection, 'app').map(row => row.name), ['cached'], '失败不得清空已渲染内容')
  cache.cancelPending()
})

test('retry after a failed manual refresh recovers to fresh data', async () => {
  let fail = true
  const cache = new SchemaCache(async (_connection, input) => {
    if (!input.refresh) return { items: [{ name: 'cached', kind: 'BASE TABLE' }], stale: true, collectedAt: '', source: 'cache' }
    if (fail) throw new Error('temporary metadata failure')
    return { items: [{ name: 'fresh', kind: 'BASE TABLE' }], collectedAt: '', source: 'show' }
  })
  const connection = { id: 'stale-retry', generation: 'g', dialect: 'mysql' }
  await cache.loadTables(connection, 'app')
  await assert.rejects(cache.loadTables(connection, 'app', { refresh: true }))
  assert.equal(cache.tablesStatus(connection, 'app').status, 'error')
  fail = false
  // 重试入口走 refresh:true，绕过错误退避。
  await cache.loadTables(connection, 'app', { refresh: true })
  const status = cache.tablesStatus(connection, 'app')
  assert.equal(status.status, 'ready')
  assert.equal(status.stale, undefined)
  assert.equal(status.refreshing, undefined)
  assert.deepEqual(cache.tablesSnapshot(connection, 'app').map(row => row.name), ['fresh'])
  cache.cancelPending()
})

test('first load without a cached snapshot never schedules a refresh', async () => {
  const calls = []
  const cache = new SchemaCache(async (_connection, input) => {
    calls.push(input)
    return { items: [{ name: 'live', kind: 'BASE TABLE' }], collectedAt: '', source: 'show' }
  })
  const connection = { id: 'cold-load', generation: 'g', dialect: 'mysql' }
  await cache.loadTables(connection, 'app')
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(calls.length, 1, '无缓存首载只发一次请求')
  const status = cache.tablesStatus(connection, 'app')
  assert.equal(status.status, 'ready')
  assert.equal(status.stale, undefined)
  assert.equal(status.refreshing, undefined)
  cache.cancelPending()
})

test('carrier generation change keeps loaded directory and refreshes only on demand', async () => {
  const calls = []
  const catalog = async (_connection, input) => {
    calls.push(input.kind)
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], collectedAt: '', source: 'show' }
    return { items: [{ name: 'orders', kind: 'BASE TABLE' }], collectedAt: '', source: 'show' }
  }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0 })
  const first = { id: 'carrier', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8' }
  const next = { ...first, generation: 'g2' }
  await cache.loadSchemas(first)
  await cache.loadTables(first, 'app')
  assert.equal(calls.length, 2)
  // 载体换代（重连/崩溃恢复）不是新连接：已渲染内容必须原样可见。
  cache.adoptGeneration(first, next)
  assert.deepEqual(cache.schemasSnapshot(next).map(row => row.name), ['app'])
  assert.deepEqual(cache.tablesSnapshot(next, 'app').map(row => row.name), ['orders'])
  assert.equal(cache.schemasStatus(next).status, 'ready')
  assert.equal(cache.tablesStatus(next, 'app').status, 'ready')
  // 自动调用（重新挂载/展开）只复用已渲染内容，不重发目录请求。
  await cache.loadSchemas(next)
  await cache.loadTables(next, 'app')
  await new Promise(resolve => setTimeout(resolve, 120))
  assert.equal(calls.length, 2, '自动调用不得因换代重发目录请求')
  assert.equal(cache.schemasStatus(next).stale, true, '换代内容标记 stale，提示可能已过期')
  // 手动刷新才换新并清除过期标记。
  await cache.loadSchemas(next, { refresh: true })
  await cache.loadTables(next, 'app', { refresh: true })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(calls.length, 4, '手动刷新各层各发一次')
  assert.equal(cache.schemasStatus(next).stale, undefined)
  await cache.loadSchemas(next)
  await cache.loadTables(next, 'app')
  assert.equal(calls.length, 4, '刷新后自动调用不再发请求')
  cache.cancelPending()
})

test('a failed retry keeps the previously rendered directory instead of deleting it', async () => {
  let fail = false
  const catalog = async () => {
    if (fail) throw new Error('连接已关闭。')
    return { items: [{ name: 'orders', kind: 'BASE TABLE' }], collectedAt: '', source: 'show' }
  }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0 })
  const connection = { id: 'keep-on-fail', generation: 'g', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8' }
  await cache.loadTables(connection, 'app')
  fail = true
  await assert.rejects(cache.loadTables(connection, 'app', { refresh: true }))
  let status = cache.tablesStatus(connection, 'app')
  assert.equal(status.status, 'error')
  assert.match(status.error, /连接已关闭/)
  assert.deepEqual(cache.tablesSnapshot(connection, 'app').map(row => row.name), ['orders'], '失败不得清空已渲染的表')
  await assert.rejects(cache.loadTables(connection, 'app', { refresh: true }))
  status = cache.tablesStatus(connection, 'app')
  assert.deepEqual(cache.tablesSnapshot(connection, 'app').map(row => row.name), ['orders'], '连续失败也不得删除条目')
  assert.equal(status.status, 'error')
  cache.cancelPending()
})

test('table stats halve the failed batch instead of resending the same oversized request', async () => {
  const batches = []
  const tableStats = async (_connection, input) => {
    batches.push([...input.tables])
    // 首次按原批超时，之后成功：验证重试是拆小而不是原样重发。
    if (batches.length === 1) throw new Error('表统计读取超过 10 秒，已跳过本批后台统计。')
    return { items: [], source: 'test' }
  }
  const cache = new SchemaCache(async () => ({ items: [], collectedAt: '', source: 'test' }), { tableStats, emitCoalesceMs: 0 })
  const connection = { id: 'stats-batch-halve', generation: 'g', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  const names = Array.from({ length: 24 }, (_, index) => `t${index}`)
  cache.loadTableStats(connection, 'biz', names)
  await waitFor(() => batches.length >= 2, 6000)
  assert.equal(batches[0].length, 24)
  assert.ok(batches[1].length <= 12, `重试批次应减半，实际 ${batches[1].length}`)
  assert.equal(batches[1][0], names[0], '重试保持原顺序，不丢批次')
})

test('table stats stop after three failed completion attempts and record the error', async () => {
  let attempts = 0
  const tableStats = async () => { attempts += 1; throw new Error('统计超时') }
  const cache = new SchemaCache(async () => ({ items: [], collectedAt: '', source: 'test' }), { tableStats, emitCoalesceMs: 0 })
  const connection = { id: 'stats-retry-cap', generation: 'g', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  cache.loadTableStats(connection, 'biz', ['t0'])
  await waitFor(() => cache.statsStatus(connection, 'biz', 't0')?.status === 'error', 6000)
  assert.equal(attempts, 3, '后台统计最多尝试 3 次')
  assert.match(cache.statsStatus(connection, 'biz', 't0').error, /统计超时/)
  assert.equal(cache.statsStatus(connection, 'biz', 't0').value, undefined, '失败保持未知，不冒充 0')
  await new Promise(resolve => setTimeout(resolve, 900))
  assert.equal(attempts, 3, '达到上限后停止重试')
})

test('column completion stops after three failed attempts and keeps the error', async () => {
  let columns = 0
  const catalog = async (_connection, input) => {
    if (input.kind === 'tables') return { items: [{ name: 'orders', kind: 'BASE TABLE' }], collectedAt: '', source: 'show' }
    if (input.kind === 'columns') { columns += 1; throw new Error('补全失败') }
    return { items: [], collectedAt: '', source: 'show' }
  }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0 })
  const connection = { id: 'columns-retry-cap', generation: 'g', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8' }
  await cache.loadTables(connection, 'app')
  cache.prefetchColumns(connection, 'app', ['orders'])
  await waitFor(() => columns === 3, 6000)
  await waitFor(() => cache.columnsStatus(connection, 'app', 'orders')?.status === 'error', 1000)
  assert.equal(columns, 3, '后台列补全最多尝试 3 次')
  assert.match(cache.columnsStatus(connection, 'app', 'orders').error, /补全失败/)
  await new Promise(resolve => setTimeout(resolve, 900))
  assert.equal(columns, 3, '达到上限后停止重试')
  cache.cancelPending()
})

test('stale schema list renders immediately and refreshes only on demand', async () => {
  const calls = []
  const cache = new SchemaCache(async (_connection, input) => {
    calls.push(input)
    if (!input.refresh) return { items: [{ name: 'app' }], stale: true, collectedAt: '', source: 'cache' }
    return { items: [{ name: 'app' }, { name: 'crm' }], collectedAt: '', source: 'show' }
  })
  const connection = { id: 'stale-schemas', generation: 'g', dialect: 'mysql' }
  const schemas = await cache.loadSchemas(connection)
  assert.equal(schemas.length, 1)
  assert.equal(cache.schemasStatus(connection).refreshing, undefined)
  assert.equal(calls.length, 1)
  await cache.loadSchemas(connection)
  assert.equal(calls.length, 1, '自动调用不刷新 stale 快照')
  await cache.loadSchemas(connection, { refresh: true })
  assert.equal(cache.schemasSnapshot(connection)?.length, 2)
  assert.equal(cache.schemasStatus(connection).stale, undefined)
  assert.equal(calls.length, 2)
  cache.cancelPending()
})

// warmSchema 被 React effect 与补全源裸调：退役代次上 #prune 抛的 AbortError 绝不能冒到调用方。
test('warmSchema on a retired generation stays silent instead of throwing', async () => {
  let calls = 0
  const cache = new SchemaCache(async () => { calls += 1; return { items: [], more: false, collectedAt: '', source: 'test' } })
  const connection = { id: 'retired-warm', generation: 'g', dialect: 'mysql' }
  cache.invalidateConnection(connection)
  assert.doesNotThrow(() => cache.warmSchema(connection, 'biz'))
  assert.equal(calls, 0, '退役代次不发起目录请求')
})

// 结构页「字段 + 索引」：索引回执必须带上只存在于纯列镜像里的字段，否则字段表被清空。
test('index replies keep columns that only exist in the thin column mirror', async () => {
  const cache = new SchemaCache(async (_connection, input) => {
    if (input.kind === 'indexes') return { indexes: { status: 'actual', values: [] } }
    if (input.kind === 'columns') return { columns: [{ name: 'ID' }] }
    return { items: [], more: false, collectedAt: '', source: 'test' }
  })
  const connection = { id: 'index-keeps-columns', generation: 'g', dialect: 'mysql' }
  cache.prefetchColumns(connection, 'app', ['orders'])
  await waitFor(() => cache.columnsStatus(connection, 'app', 'orders')?.status === 'ready')
  assert.deepEqual(cache.columnsSnapshot(connection, 'app', 'orders').columns, [{ name: 'ID' }])
  assert.equal(cache.detailSnapshot(connection, 'app', 'orders'), undefined, '纯列预取不写整表详情')
  const detail = await cache.loadIndexes(connection, 'app', 'orders')
  assert.deepEqual(detail.columns, [{ name: 'ID' }])
  cache.cancelPending()
})

// cancelPending 换牌后旧泵的 finally 不得回收新泵的占位，否则第三个泵会在同一时刻再发一批统计。
test('stop-cancelled stats pump cannot release the slot a newer batch is holding', async () => {
  const batches = []
  const releases = []
  const catalog = async () => ({ items: [], more: false, collectedAt: '', source: 'test' })
  const tableStats = async (_connection, input) => {
    batches.push(input.tables.slice())
    await new Promise(resolve => { releases.push(resolve) })
    return { items: [], collectedAt: '', source: 'test' }
  }
  const cache = new SchemaCache(catalog, { tableStats, emitCoalesceMs: 0 })
  const connection = { id: 'stats-token', generation: 'g', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  cache.loadTableStats(connection, 'biz', ['t0'])
  assert.deepEqual(batches, [['t0']])
  cache.cancelPending()
  cache.loadTableStats(connection, 'biz2', ['x0'])
  assert.deepEqual(batches, [['t0'], ['x0']], '取消后允许立刻起新泵')
  cache.loadTableStats(connection, 'biz3', ['y0'])
  releases[0]()
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.deepEqual(batches, [['t0'], ['x0']], 'x0 仍在飞时第三个泵必须排队')
  releases[1]()
  await waitFor(() => batches.length === 3)
  assert.deepEqual(batches[2], ['y0'])
  releases[2]()
  cache.cancelPending()
})

test('cancelPending drops queued viewport stats before they reach the stats channel', async () => {
  let calls = 0
  const cache = new SchemaCache(async () => ({ items: [], more: false, collectedAt: '', source: 'test' }), {
    emitCoalesceMs: 0,
    tableStats: async () => {
      calls += 1
      return { items: [], collectedAt: '', source: 'test' }
    },
  })
  const connection = { id: 'lane-cancel', generation: 'g', dialect: 'mysql' }
  cache.prioritizeTableStats(connection, 'biz', ['t'])
  cache.cancelPending()
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(calls, 0, 'cancelled viewport lane must not issue a stats request')
  cache.prioritizeTableStats(connection, 'biz', ['t'])
  await waitFor(() => calls === 1, 1000)
  assert.equal(calls, 1, 'a new viewport lane still schedules normally after cancel')
  cache.cancelPending()
})

test('retiring a generation clears pending viewport stats lanes', async () => {
  let calls = 0
  const cache = new SchemaCache(async () => ({ items: [], more: false, collectedAt: '', source: 'test' }), {
    emitCoalesceMs: 0,
    tableStats: async () => {
      calls += 1
      return { items: [], collectedAt: '', source: 'test' }
    },
  })
  const connection = { id: 'lane-retire', generation: 'g1', dialect: 'mysql' }
  cache.prioritizeTableStats(connection, 'biz', ['t'])
  cache.invalidateConnection(connection)
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(calls, 0, 'retired viewport lane must not issue a stats request')
  assert.equal(cache.statsStatus(connection, 'biz', 't'), undefined, 'retired lane must not resurrect loading stats')
  cache.cancelPending()
})

test('metadata cache keeps the most recently used tables within its limit', async () => {
  const calls = []
  const cache = new SchemaCache(async (_connection, input) => {
    calls.push(input.kind)
    return { columns: [{ name: 'id' }], indexes: { status: 'actual', values: [] }, constraints: { status: 'actual', values: [] }, collectedAt: '', source: 'test' }
  }, { emitCoalesceMs: 0, metadataCacheLimit: 2 })
  const connection = { id: 'metadata-limit', generation: 'g', dialect: 'mysql' }
  await cache.loadTable(connection, 'app', 't1')
  await cache.loadTable(connection, 'app', 't2')
  assert.ok(cache.detailSnapshot(connection, 'app', 't1'), 'reading t1 marks it recently used')
  await cache.loadTable(connection, 'app', 't3')
  assert.equal(cache.detailSnapshot(connection, 'app', 't2'), undefined, 'least recently used table metadata is evicted')
  assert.ok(cache.detailSnapshot(connection, 'app', 't1'))
  assert.ok(cache.detailSnapshot(connection, 'app', 't3'))
  const before = calls.length
  await cache.loadTable(connection, 'app', 't2')
  assert.equal(calls.length, before + 1, 'evicted metadata reloads from the catalog')
  cache.cancelPending()
})

