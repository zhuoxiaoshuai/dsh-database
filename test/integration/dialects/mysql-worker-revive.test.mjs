import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import mysql from 'mysql2'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { executeManualSql } from '../../../src/host/query.mjs'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'

test('actual SQL Worker survives mysql2 idle socket loss and Host revive keeps the generation', async t => {
  // Controlled protocol server: real mysql2 sockets and production Worker, no database.
  const server = mysql.createServer(), sockets = [], protocolErrors = []
  let manualDispatched
  const manualStarted = new Promise(resolve => { manualDispatched = resolve })
  // An explicit limit preserves the controlled query after manual SELECT pagination.
  const heldQuery = 'SELECT 99 LIMIT 1 /* held open */'
  server.on('connection', conn => {
    sockets.push(conn)
    conn.on('error', error => protocolErrors.push(error.message))
    conn.serverHandshake({ protocolVersion: 10, serverVersion: '8.0.0-controlled', connectionId: sockets.length,
      statusFlags: 2, characterSet: 45, capabilityFlags: 0x8208,
      authCallback(_auth, done) { done(null); conn.sequenceId = 0 } })
    const respond = sql => {
      if (sql === heldQuery) { manualDispatched(); return }
      conn.sequenceId = 1
      const names = /SELECT VERSION\(\)/i.test(sql) ? ['version', 'db'] : /information_schema.schemata/i.test(sql) ? ['name'] : ['value']
      if (/^SELECT/i.test(sql)) {
        conn.writeColumns(names.map(name => ({ name, catalog: 'def', schema: 'app', table: '', orgTable: '', orgName: name, columnType: 253, characterSet: 45, columnLength: 100, flags: 0, decimals: 0 })))
        conn.writeTextRow(names.length === 2 ? ['8.0.0-controlled', 'app'] : [names[0] === 'name' ? 'app' : '1'])
        conn.writeEof()
      }
      else conn.writeOk()
      conn.sequenceId = 0
    }
    conn.on('query', respond)
    conn.on('stmt_prepare', respond)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const directory = temporaryDirectory(t, 'mysql-idle-worker-'), service = new ConnectionService(() => true, directory)
  t.after(async () => { await service.dispose(); for (const conn of sockets) conn.destroy(); await new Promise(resolve => server.close(resolve)) })
  const opened = await service.open(connectionInput({ host: '127.0.0.1', port: server._server.address().port, database: 'app' }), false).catch(error => { throw new Error(error.message + '; controlled server: ' + protocolErrors.join('; ')) })
  const until = async check => { const deadline = Date.now() + 5000; while (!check()) { assert.ok(Date.now() < deadline, 'controlled MySQL deadline'); await delay(10) } }
  await service.request(opened.id, opened.generation, 'manual-query', { schema: 'app', sql: 'SELECT 1' })
  await until(() => sockets.length >= 2)
  await delay(50)
  sockets[1].stream.end()
  await delay(50)
  assert.equal(service.list()[0].health, 'ready', 'query-only idle loss does not degrade login')
  sockets[0].stream.end()
  await until(() => service.list()[0]?.health === 'degraded')
  await until(() => service.list()[0]?.health === 'ready')
  assert.equal(service.list()[0].generation, opened.generation)
  const fetched = await service.request(opened.id, opened.generation, 'manual-query', { schema: 'app', sql: 'SELECT 1' })
  assert.deepEqual(fetched.rows, [['1']]); assert.deepEqual(fetched.binaryColumns, [])
  const cancel = new AbortController()
  const run = executeManualSql({ sql: heldQuery }, {
    dialect: 'mysql', host: '127.0.0.1', port: server._server.address().port, username: 'fixture',
  }, cancel.signal)
  const rejected = assert.rejects(run, error => error.cancelled === true)
  await Promise.race([manualStarted, delay(1000).then(() => assert.fail('manual query was not dispatched'))])
  cancel.abort()
  await Promise.race([rejected, delay(1000).then(() => assert.fail('manual query did not settle after cancellation'))])
})
