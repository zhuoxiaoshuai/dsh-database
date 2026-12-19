import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionManager, SESSION_QUOTA } from '../../../src/host/session-manager.mjs'
import { getDataSource } from '../../../src/host/data-sources/sql-registry.mjs'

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
