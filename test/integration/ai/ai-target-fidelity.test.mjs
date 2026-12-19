/**
 * 目标丢失：回执里的「下一步调用」必须钉住本次已解析的目标。
 *
 * 复现口径（）：A、B 两个同名连接、都有 app.records，B 活跃。
 * 明确查 A 后照抄回执里的 next，必须仍然打到 A；换代后必须不派发。
 *
 * 这些断言在修复前必须是红的：v1 的 next 只带 kind/schema/table，不带
 * connectionId/generation，照抄就会落到「最近活跃」的 B 上。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { OWNER, createRealHost } from '../../support/ai-harness.mjs'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { withEnv } from '../../support/with-env.mjs'
const workerUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))

function hostFixture(t) {
  const directory = temporaryDirectory(t, 'ai-target-')
  withEnv(t, { DSH_HOME: directory, APPDATA: join(directory, 'appdata') })
  const host = createRealHost({ workerUrl })
  t.after(async () => {
    await host.registration.dispose()
  })
  const route = host.routes.get('/plugins/database/connections')
  const api = body => new Promise(resolve => {
    const payload = Buffer.from(JSON.stringify(body))
    const response = {
      status: 200, headers: {}, body: '', destroyed: false, writableEnded: false,
      writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers) },
      end(text = '') { this.body += String(text); this.writableEnded = true; resolve(this) },
      once() {}, off() {},
    }
    route.handler({ method: 'POST', url: `/plugins/database/connections?conversationId=${OWNER}`, headers: { 'content-type': 'application/json' }, async *[Symbol.asyncIterator]() { yield payload } }, response)
  })
  const connect = async input => JSON.parse((await api({ action: 'connect', input })).body)
  const records = async () => JSON.parse((await api({ action: 'execution-list' })).body).items
  return { host, api, connect, records }
}

/** 两个同名连接：A 非活跃，B 活跃（最近活动项会把省略目标的调用引到 B）。 */
async function twoConnections(f) {
  const a = await f.connect(connectionInput({ name: '订单库', database: 'app' }))
  const b = await f.connect(connectionInput({ name: '订单库', database: 'app', host: 'db2.test' }))
  assert.notEqual(a.id, b.id)
  return { a, b }
}

test('after explicitly querying A, the next catalog call in the receipt still targets A instead of the active B', async t => {
  const f = hostFixture(t)
  const { a, b } = await twoConnections(f)
  const described = await f.host.invoke('database_catalog', { kind: 'table', connectionId: a.id, generation: a.generation, schema: 'app', table: 'records' })
  assert.ok(Array.isArray(described.columns))
  const next = (described.next || []).find(item => item.tool === 'database_catalog')
  assert.ok(next, '表结构回执应给出下一步目录调用')
  assert.equal(next.args.connectionId, a.id, 'next 必须钉住本次已解析的连接')
  assert.equal(next.args.generation, a.generation, 'next 必须钉住本次已解析的代次')

  // 照抄 next 执行：必须落到 A。
  const followed = await f.host.invoke('database_catalog', next.args)
  assert.ok(followed.columns || followed.items)
  const catalogRecords = (await f.records()).filter(item => item.operation === 'database_catalog')
  assert.equal(catalogRecords.length, 2)
  assert.deepEqual(catalogRecords.map(item => item.connectionId), [a.id, a.id], '两条执行记录都必须是 A')
  assert.equal(catalogRecords.some(item => item.connectionId === b.id), false)
})

test('missing-column error guidance also pins the target', async t => {
  const f = hostFixture(t)
  const { a, b } = await twoConnections(f)
  const failed = await f.host.invoke('database_execute_sql', {
    connectionId: a.id, generation: a.generation, schema: 'app', sql: 'SELECT missing_column FROM records',
  })
  assert.equal(failed.ok, false)
  const next = (failed.next || []).find(item => item.tool === 'database_catalog')
  assert.ok(next, '缺列必须给出取列清单的建议')
  assert.equal(next.args.connectionId, a.id, '缺列建议必须钉住本次连接')
  assert.equal(next.args.generation, a.generation)
  const followed = await f.host.invoke('database_catalog', next.args)
  assert.ok(followed.columns || followed.items)
  const catalogRecords = (await f.records()).filter(item => item.operation === 'database_catalog')
  assert.deepEqual(catalogRecords.map(item => item.connectionId), [a.id], '缺列建议照抄后仍应只查 A')
  assert.equal(catalogRecords.some(item => item.connectionId === b.id), false)
})

test('after a generation change, copying the stale next dispatches nothing and the receipt reports the current generation', async t => {
  const f = hostFixture(t)
  const { a } = await twoConnections(f)
  const described = await f.host.invoke('database_catalog', { kind: 'table', connectionId: a.id, generation: a.generation, schema: 'app', table: 'records' })
  const next = (described.next || []).find(item => item.tool === 'database_catalog')
  assert.ok(next, '表结构回执应给出下一步目录调用')
  const reconnected = JSON.parse((await f.api({ action: 'update', id: a.id, input: connectionInput({ name: '订单库', database: 'app' }) })).body)
  assert.notEqual(reconnected.generation, a.generation)
  const before = (await f.records()).length
  const staleFollow = await f.host.invoke('database_catalog', next.args)
  assert.equal(staleFollow.ok, false, '旧代次的建议必须被拒，不能静默改挂到新代次')
  assert.match(staleFollow.error, /generation/)
  assert.equal((await f.records()).length, before, '被拒的调用不得留下新的执行记录')
})

test('SHOW TABLES guidance also pins the target', async t => {
  const f = hostFixture(t)
  const { a } = await twoConnections(f)
  const listed = await f.host.invoke('database_execute_sql', {
    connectionId: a.id, generation: a.generation, schema: 'app', sql: 'SHOW TABLES',
  })
  assert.equal(listed.ok, false)
  const next = (listed.next || []).find(item => item.tool === 'database_catalog')
  assert.ok(next, 'SHOW TABLES 必须引导到目录工具')
  assert.equal(next.args.connectionId, a.id)
  assert.equal(next.args.generation, a.generation)
})
