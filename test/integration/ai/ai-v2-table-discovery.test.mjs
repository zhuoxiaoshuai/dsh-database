import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'
import { waitForCondition } from '../../support/wait-for.mjs'

function surfaceFor(connections, catalog) {
  const control = createControlledService({ connections, catalog })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
  return { control, surface }
}

const catalogCalls = control => control.dispatch.filter(item => item.method === 'executeCatalogTool')

async function flushUntil(check, attempts = 200) {
  for (let index = 0; index < attempts; index += 1) {
    if (check()) return
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.ok(check(), 'fixture condition was not reached')
}

test('auto search covers default schema and the 21st business schema with source identity', async () => {
  const visible = ['app', ...Array.from({ length: 20 }, (_, index) => `biz_${String(index + 1).padStart(2, '0')}`)]
  const connections = [
    connectionOf({ id: 'conn-main', name: '主库', database: 'app', settings: { database: 'app', username: 'reader' } }),
    connectionOf({ id: 'conn-off', name: '离线库', live: false, generation: undefined, database: 'app' }),
  ]
  const searched = []
  const { control, surface } = surfaceFor(connections, (input, ctx) => {
    if (ctx.connectionId !== 'conn-main') throw new Error('离线连接不应发起目录查询')
    if (input.kind === 'schemas') return { items: visible.map(name => ({ name })), more: false }
    if (input.kind === 'tables') {
      searched.push(input)
      const requested = Array.isArray(input.schemas) ? input.schemas : [input.schema]
      const names = requested.flatMap(schema => schema === 'app' || schema === 'biz_20'
        ? [{ schema, name: 'orders', kind: 'TABLE' }]
        : schema === 'biz_05' ? [{ schema, name: 'orders_archive', kind: 'TABLE' }] : [])
      return { items: names, more: false }
    }
    if (input.kind === 'table') {
      return {
        columns: [{ name: 'id', type: 'bigint', nullable: false, key: '' }],
        indexes: { status: 'omitted', values: [] },
        constraints: { status: 'omitted', values: [] },
        source: 'fixture', collectedAt: '2026-12-23T00:00:00.000Z',
      }
    }
    return { items: [], more: false }
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })

  assert.equal(receipt.complete, true)
  assert.equal(receipt.searchedSchemas, 21)
  assert.deepEqual(
    receipt.results.map(item => `${item.connectionId}.${item.schema}.${item.name}`),
    ['conn-main.app.orders', 'conn-main.biz_20.orders', 'conn-main.biz_05.orders_archive'],
  )
  assert.equal(control.state.logins, 0)
  assert.deepEqual([...new Set(catalogCalls(control).map(item => item.connectionId))], ['conn-main'])
  assert.equal(searched.every(input => input.search === 'orders'), true)

  const described = await surface.invoke('db_describe', {
    connectionId: 'conn-main', generation: 'gen-1', kind: 'table', schema: 'biz_20', name: 'orders',
  })
  assert.deepEqual(described.columns.map(column => column.name), ['id'])
  assert.equal(catalogCalls(control).at(-1).input.schema, 'biz_20')
})

test('auto search over 10 connections with 30 schemas each covers all with bounded concurrency and grouped calls', async () => {
  const connections = Array.from({ length: 10 }, (_, index) => connectionOf({
    id: `conn-${index}`, name: `库 ${index}`, database: '', settings: { username: 'reader' },
  }))
  const schemas = Array.from({ length: 30 }, (_, index) => `s${index}`)
  let release
  const gate = new Promise(resolve => { release = resolve })
  let started = 0
  let active = 0
  let peak = 0
  let groupedCalls = 0
  let singleSchemaCalls = 0
  const { control, surface } = surfaceFor(connections, async (input) => {
    if (input.kind === 'schemas') return { items: schemas.map(name => ({ name })), more: false }
    if (input.kind === 'tables') {
      if (!Array.isArray(input.schemas)) {
        singleSchemaCalls += 1
        return { items: [], more: false }
      }
      groupedCalls += 1
      started += 1
      active += 1
      peak = Math.max(peak, active)
      await gate
      active -= 1
      return { items: input.schemas.includes('s29') ? [{ schema: 's29', name: 'orders' }] : [], more: false }
    }
    return { items: [], more: false }
  })

  const pending = surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })
  await waitForCondition(() => started >= 4, { timeoutMs: 3000, message: 'fanout table queries did not start' })
  assert.equal(peak, 4, '跨连接并发上限应为 4')
  release()
  const receipt = await pending

  assert.equal(receipt.complete, true)
  assert.equal(receipt.searchedTargets, 10)
  assert.equal(receipt.searchedSchemas, 300)
  assert.equal(receipt.results.length, 10)
  assert.equal(groupedCalls, 20, '30 个库按每组 20 个库批量查询，每条连接 2 次')
  assert.equal(singleSchemaCalls, 0, '支持批量的方言不得退化逐库查询')
  assert.equal(catalogCalls(control).length, 30, '目录调用应为 10 次库清单 + 20 次批量表查询')
})

test('display truncation keeps exact match from the last schema first and distinguishes coverage from display', async () => {
  const connection = connectionOf({ id: 'conn-many', name: '多库连接', database: '', settings: { username: 'reader' } })
  const schemas = ['s0', 's1', 's2']
  const { surface } = surfaceFor([connection], (input) => {
    if (input.kind === 'schemas') return { items: schemas.map(name => ({ name })), more: false }
    if (input.kind === 'tables') {
      const requested = Array.isArray(input.schemas) ? input.schemas : [input.schema]
      const items = requested.flatMap(schema => {
        const names = Array.from({ length: 20 }, (_, index) => `${schema}_orders_${String(index).padStart(2, '0')}`)
        if (schema === 's2') names[19] = 'orders'
        return names.map(name => ({ schema, name, kind: 'TABLE' }))
      })
      return { items, more: false }
    }
    return { items: [], more: false }
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })

  assert.equal(receipt.matchedCount, 60)
  assert.equal(receipt.results.length, 50)
  assert.equal(receipt.truncated, true)
  assert.equal(receipt.coverageComplete, true)
  assert.equal(receipt.complete, false)
  assert.equal(receipt.results[0].schema, 's2')
  assert.equal(receipt.results[0].name, 'orders')
  assert.match(receipt.help, /coverageComplete:true/)
  assert.match(receipt.help, /truncated:true/)
  assert.match(receipt.help, /未展示 10 条/)
})

test('search text with percent, underscore and quote is passed literally and remains stable', async () => {
  const connection = connectionOf({ id: 'conn-special', name: '特殊名连接', database: '', settings: { username: 'reader' } })
  const tables = {
    app: ['100%_orders', 'Orders', 'plain_orders'],
    report: ["quote'orders", 'orders_archive'],
  }
  const seenSearch = []
  const { surface } = surfaceFor([connection], (input) => {
    if (input.kind === 'schemas') return { items: Object.keys(tables).map(name => ({ name })), more: false }
    if (input.kind === 'tables') {
      seenSearch.push(input.search)
      const requested = Array.isArray(input.schemas) ? input.schemas : [input.schema]
      const needle = String(input.search || '').toLowerCase()
      const items = requested.flatMap(schema => (tables[schema] ?? [])
        .filter(name => name.toLowerCase().includes(needle))
        .map(name => ({ schema, name, kind: 'TABLE' })))
      return { items, more: false }
    }
    return { items: [], more: false }
  })

  const wildcard = await surface.invoke('db_list', { kind: 'table', search: '100%_', target: 'auto' })
  assert.equal(seenSearch.at(-1), '100%_')
  assert.deepEqual(wildcard.results.map(item => `${item.schema}.${item.name}`), ['app.100%_orders'])

  const quoted = await surface.invoke('db_list', { kind: 'table', search: "quote'orders", target: 'auto' })
  assert.equal(seenSearch.at(-1), "quote'orders")
  assert.deepEqual(quoted.results.map(item => item.name), ["quote'orders"])

  const first = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })
  const second = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })
  assert.deepEqual(first.results.map(item => `${item.schema}.${item.name}`), [
    'app.Orders', 'app.100%_orders', 'app.plain_orders', 'report.orders_archive', "report.quote'orders",
  ])
  assert.deepEqual(second.results, first.results)
})

test('batch permission failure is reported without per-schema fallback while other targets keep hits', async () => {
  const connections = [
    connectionOf({ id: 'conn-denied', name: '无权限连接', database: '', settings: { username: 'reader' } }),
    connectionOf({ id: 'conn-ok', name: '正常连接', database: '', settings: { username: 'reader' } }),
  ]
  const singleSchemaCalls = []
  const { surface } = surfaceFor(connections, (input, ctx) => {
    if (input.kind === 'schemas') return { items: [{ name: 'app' }, { name: 'report' }], more: false }
    if (input.kind === 'tables') {
      if (!Array.isArray(input.schemas)) {
        singleSchemaCalls.push(ctx.connectionId)
        return { items: [], more: false }
      }
      if (ctx.connectionId === 'conn-denied') {
        return { ok: false, category: 'execution-failed', code: 'CATALOG_DENIED', reason: '当前账号无权读取库目录' }
      }
      return { items: [{ schema: 'app', name: 'orders', kind: 'TABLE' }], more: false }
    }
    return { items: [], more: false }
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })

  assert.equal(receipt.complete, false)
  assert.deepEqual([...singleSchemaCalls], [], '权限失败不得降级为逐库查询')
  assert.equal(receipt.failed.length, 1)
  assert.equal(receipt.failed[0].connectionId, 'conn-denied')
  assert.equal(receipt.failed[0].code, 'CATALOG_DENIED')
  assert.deepEqual(receipt.results.map(item => `${item.connectionId}.${item.schema}.${item.name}`), ['conn-ok.app.orders'])
})

test('slow target deadline retains completed target hits and reports remaining range', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  let started = false
  const connections = [
    connectionOf({ id: 'conn-slow', name: '慢连接', database: '', settings: { username: 'reader' } }),
    connectionOf({ id: 'conn-fast', name: '快连接', database: '', settings: { username: 'reader' } }),
  ]
  const { surface } = surfaceFor(connections, (input, ctx) => {
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false }
    if (input.kind === 'tables') {
      if (ctx.connectionId === 'conn-slow') {
        started = true
        return new Promise(() => {})
      }
      return { items: [{ schema: 'app', name: 'orders', kind: 'TABLE' }], more: false }
    }
    return { items: [], more: false }
  })

  const pending = surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })
  await flushUntil(() => started)
  t.mock.timers.tick(18000)
  const receipt = await pending

  assert.equal(receipt.complete, false)
  assert.equal(receipt.coverageComplete, false)
  assert.equal(receipt.deadlineExceeded, true)
  assert.deepEqual(receipt.results.map(item => `${item.connectionId}.${item.name}`), ['conn-fast.orders'])
  assert.deepEqual(receipt.remainingSchemas, [{ connectionId: 'conn-slow', target: '慢连接', schemas: ['app'] }])
  assert.match(receipt.help, /时间预算/)
})

test('slow schema enumeration does not block other targets from returning hits', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  let slowStarted = false
  const fastSearched = new Set()
  const connections = [
    connectionOf({ id: 'conn-slow', name: '慢枚举连接', database: '', settings: { username: 'reader' } }),
    connectionOf({ id: 'conn-fast-a', name: '快连接A', database: '', settings: { username: 'reader' } }),
    connectionOf({ id: 'conn-fast-b', name: '快连接B', database: '', settings: { username: 'reader' } }),
  ]
  const { surface } = surfaceFor(connections, (input, ctx) => {
    if (input.kind === 'schemas') {
      if (ctx.connectionId === 'conn-slow') {
        slowStarted = true
        return new Promise(() => {})
      }
      return { items: [{ name: 'app' }], more: false }
    }
    if (input.kind === 'tables') {
      fastSearched.add(ctx.connectionId)
      return { items: [{ schema: 'app', name: 'orders', kind: 'TABLE' }], more: false }
    }
    return { items: [], more: false }
  })

  const pending = surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })
  await flushUntil(() => slowStarted && fastSearched.size === 2)
  t.mock.timers.tick(18000)
  const receipt = await pending

  assert.equal(receipt.deadlineExceeded, true)
  assert.equal(receipt.coverageComplete, false)
  assert.equal(receipt.searchedTargets, 2)
  assert.deepEqual(receipt.results.map(item => `${item.connectionId}.${item.name}`), ['conn-fast-a.orders', 'conn-fast-b.orders'])
  assert.equal(receipt.skipped.some(item => item.connectionId === 'conn-slow' && item.reason === 'budget'), true)
})

test('auto search uses filtered visible business schemas instead of default schema fallback', async () => {
  const cases = [
    { key: 'system-only', defaultSchema: 'mysql', listed: ['mysql', 'information_schema'], expected: [] },
    { key: 'mysql-plus-shop', defaultSchema: 'mysql', listed: ['mysql', 'shop'], expected: ['shop'] },
    { key: 'app-absent', defaultSchema: 'app', listed: ['shop'], expected: ['shop'] },
  ]
  for (const item of cases) {
    const connection = connectionOf({
      id: `conn-${item.key}`, name: `连接-${item.key}`, database: item.defaultSchema,
      settings: { database: item.defaultSchema, username: 'reader' },
    })
    const requested = []
    const { surface } = surfaceFor([connection], (input) => {
      if (input.kind === 'schemas') return { items: item.listed.map(name => ({ name })), more: false }
      if (input.kind === 'tables') {
        const schemas = Array.isArray(input.schemas) ? input.schemas : [input.schema]
        requested.push(...schemas)
        return { items: schemas.map(schema => ({ schema, name: 'orders', kind: 'TABLE' })), more: false }
      }
      return { items: [], more: false }
    })

    const receipt = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })

    assert.deepEqual(requested, item.expected, item.key)
    if (item.expected.length === 0) {
      assert.equal(receipt.searchedSchemas, 0)
      assert.equal(receipt.results.length, 0)
      assert.ok(receipt.skipped.some(entry => entry.reason === 'no-schema'))
    } else {
      assert.equal(receipt.searchedSchemas, item.expected.length)
      assert.deepEqual(receipt.results.map(row => `${row.schema}.${row.name}`), item.expected.map(schema => `${schema}.orders`))
    }
  }
})

test('SQLite internal deadline does not abort the passed signal and the same connection stays queryable', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const connection = connectionOf({
    id: 'conn-sqlite', name: '本地库', dialect: 'sqlite', database: 'main',
    settings: { username: '', database: 'main' },
  })
  let hang = true
  let started = false
  const control = createControlledService({
    connections: [connection],
    catalog: (input) => {
      if (input.kind === 'schemas') return { items: [{ name: 'main' }], more: false }
      if (input.kind === 'tables') {
        started = true
        return hang ? new Promise(() => {}) : { items: [{ schema: 'main', name: 'orders' }], more: false }
      }
      return { items: [], more: false }
    },
  })
  const signals = []
  const original = control.service.executeCatalogTool
  control.service.executeCatalogTool = async (...args) => {
    signals.push(args[4])
    return original(...args)
  }
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })

  const pending = surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })
  await flushUntil(() => started)
  t.mock.timers.tick(18000)
  const timedOut = await pending
  assert.equal(timedOut.deadlineExceeded, true)
  assert.equal(signals.filter(Boolean).every(signal => signal.aborted === false), true, 'SQLite 内部到期不得传取消信号给原连接')

  hang = false
  started = false
  const recovered = await surface.invoke('db_list', { kind: 'table', search: 'orders', target: 'auto' })
  assert.equal(recovered.complete, true)
  assert.deepEqual(recovered.results.map(item => `${item.schema}.${item.name}`), ['main.orders'])
})