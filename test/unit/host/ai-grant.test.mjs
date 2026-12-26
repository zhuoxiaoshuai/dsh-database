import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { AiGrantQueue, createAiGrantService, grantApprovalReason } from '../../../src/host/ai-grant-service.ts'
import { aiUnmaskPolicy, aiWritePolicy } from '../../../src/shared/connection-permission.mjs'

const execution = { callId: 'call-1', rootCallId: 'root-1', agent: { session: { id: 's1' } }, signal: new AbortController().signal }

const writeIntent = {
  kind: 'nacos-write',
  toolName: 'nacos_config_write',
  write: {
    operation: 'config', writeKind: 'update', connectionId: 'n1', connectionName: '订单配置', environment: 'uat',
    namespaceId: 'dev', group: 'G', dataId: 'app.yaml', type: 'yaml', before: 'password: secret\nport: 80\n', after: 'password: secret\nport: 81\n',
  },
}

const unmaskIntent = {
  kind: 'nacos-unmask',
  toolName: 'db_read',
  unmask: { connectionId: 'n1', connectionName: '订单配置', environment: 'uat', resource: 'G/app.yaml（dev）', fields: ['password'], scope: 'read' },
}

function fakeHost({ hostOutcome = 'unavailable', nextCalls } = {}) {
  let approvalListener
  const routes = new Map()
  const ctx = {
    get: () => undefined,
    on(event, handler) {
      if (event === 'approval/request') approvalListener = handler
      return () => { approvalListener = undefined }
    },
    webServer: {
      register(route) { routes.set(route.path, route.handler); return () => { routes.delete(route.path) } },
    },
    approval: {
      async request(req) {
        if (!approvalListener) return 'unavailable'
        return approvalListener(req, async () => { nextCalls?.push(req.reason); return hostOutcome })
      },
    },
  }
  return { ctx, routes }
}

function fakeResponse() {
  const state = { status: 0, body: undefined }
  return {
    state,
    res: {
      writeHead(status) { state.status = status },
      end(body) { state.body = body === undefined ? undefined : JSON.parse(body) },
    },
  }
}

async function waitFor(predicate, timeoutMs = 1000) {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout')
    await new Promise(resolve => setTimeout(resolve, 2))
  }
}

test('policy matrix: SIT direct, UAT approval, PVT/unset/readOnly deny; unmask only SIT/UAT', () => {
  assert.equal(aiWritePolicy('sit'), 'direct')
  assert.equal(aiWritePolicy('uat'), 'approval')
  assert.equal(aiWritePolicy('pvt'), 'deny')
  assert.equal(aiWritePolicy(''), 'deny')
  assert.equal(aiWritePolicy('uat', true), 'deny')
  assert.equal(aiWritePolicy('sit', true), 'deny')
  assert.equal(aiUnmaskPolicy('sit'), 'approval')
  assert.equal(aiUnmaskPolicy('uat'), 'approval')
  assert.equal(aiUnmaskPolicy('pvt'), 'deny')
  assert.equal(aiUnmaskPolicy(''), 'deny')
})

test('grantApprovalReason only carries metadata, never config content or secret values', () => {
  const reason = grantApprovalReason(writeIntent, undefined)
  assert.match(reason, /UAT 修改配置/)
  assert.match(reason, /G\/app\.yaml/)
  assert.doesNotMatch(reason, /secret/)
  const unmask = grantApprovalReason(unmaskIntent, 'sub-1')
  assert.match(unmask, /将公开：password/)
  assert.match(unmask, /子会话：sub-1/)
})

test('client claim + allow returns allowed-once and exposes the pending diff once', async () => {
  const { ctx } = fakeHost()
  const service = createAiGrantService(ctx, { liveOwner: id => id === 's1', clientClaimMs: 100, ttlMs: 2000 })
  const pending = service.port.request(execution, writeIntent)
  await waitFor(() => service.queue.size === 1)
  const list = service.queue.listPending('s1')
  assert.equal(list.length, 1)
  assert.equal(list[0].write.before, 'password: secret\nport: 80\n')
  assert.equal(service.queue.decide('s1', list[0].id, 'allow'), true)
  assert.deepEqual(await pending, { allowed: true })
  assert.equal(service.queue.size, 0)
  service.dispose()
})

test('client deny returns rejected with effect-none friendly message and clears the entry', async () => {
  const { ctx } = fakeHost()
  const service = createAiGrantService(ctx, { liveOwner: id => id === 's1', clientClaimMs: 100, ttlMs: 2000 })
  const pending = service.port.request(execution, unmaskIntent)
  await waitFor(() => service.queue.size === 1)
  const [entry] = service.queue.listPending('s1')
  assert.deepEqual(entry.unmask.fields, ['password'])
  assert.equal(service.queue.decide('s1', entry.id, 'deny'), true)
  const decision = await pending
  assert.equal(decision.allowed, false)
  assert.equal(decision.outcome, 'rejected')
  assert.match(decision.message, /拒绝授权/)
  assert.equal(service.queue.size, 0)
  service.dispose()
})

test('without a plugin client within the claim window the request falls through to the host approval panel', async () => {
  const nextCalls = []
  const { ctx } = fakeHost({ hostOutcome: 'allowed-once', nextCalls })
  const service = createAiGrantService(ctx, { liveOwner: id => id === 's1', clientClaimMs: 15, ttlMs: 2000 })
  const decision = await service.port.request(execution, writeIntent)
  assert.deepEqual(decision, { allowed: true })
  assert.equal(nextCalls.length, 1)
  assert.match(nextCalls[0], /AI 请求在 UAT 修改配置/)
  assert.equal(service.queue.listPending('s1').length, 0)
  service.dispose()
})

test('handoff keeps the host outcome mapping for rejected/unavailable', async () => {
  const rejectedHost = fakeHost({ hostOutcome: 'rejected' })
  const rejectedService = createAiGrantService(rejectedHost.ctx, { liveOwner: id => id === 's1', clientClaimMs: 10, ttlMs: 1000 })
  const rejected = await rejectedService.port.request(execution, writeIntent)
  assert.equal(rejected.allowed, false)
  assert.equal(rejected.outcome, 'rejected')
  rejectedService.dispose()

  const unavailableHost = fakeHost({ hostOutcome: 'unavailable' })
  const unavailableService = createAiGrantService(unavailableHost.ctx, { liveOwner: id => id === 's1', clientClaimMs: 10, ttlMs: 1000 })
  const unavailable = await unavailableService.port.request(execution, writeIntent)
  assert.equal(unavailable.allowed, false)
  assert.equal(unavailable.outcome, 'unavailable')
  unavailableService.dispose()
})

test('expiry after delivery yields a timeout decision and removes the pending entry', async () => {
  const { ctx } = fakeHost()
  const service = createAiGrantService(ctx, { liveOwner: id => id === 's1', clientClaimMs: 100, ttlMs: 30 })
  const pending = service.port.request(execution, writeIntent)
  await waitFor(() => service.queue.size === 1)
  assert.equal(service.queue.listPending('s1').length, 1)
  const decision = await pending
  assert.equal(decision.allowed, false)
  assert.equal(decision.outcome, 'timeout')
  assert.equal(service.queue.size, 0)
  service.dispose()
})

test('aborting the tool signal cancels the approval without waiting for the client', async () => {
  const { ctx } = fakeHost()
  const service = createAiGrantService(ctx, { liveOwner: id => id === 's1', clientClaimMs: 100, ttlMs: 2000 })
  const controller = new AbortController()
  const pending = service.port.request({ ...execution, signal: controller.signal }, writeIntent)
  await waitFor(() => service.queue.size === 1)
  service.queue.listPending('s1')
  controller.abort()
  const decision = await pending
  assert.equal(decision.allowed, false)
  assert.equal(decision.outcome, 'cancelled')
  assert.equal(service.queue.size, 0)
  service.dispose()
})

test('standalone queue enforces single-use decisions and drops entries when handed off', async () => {
  const queue = new AiGrantQueue({ clientClaimMs: 10, ttlMs: 1000 })
  const entry = queue.create('s1', writeIntent, 'call-9')
  assert.ok(entry)
  assert.equal(queue.find('s1', 'nacos_config_write', 'call-9'), entry)
  assert.equal(queue.listPending('s1').length, 1)
  assert.equal(queue.decide('s1', entry.id, 'allow'), true)
  assert.equal(queue.decide('s1', entry.id, 'deny'), true)
  queue.close(entry)
  const second = queue.create('s1', writeIntent, 'call-10')
  assert.ok(second)
  queue.handOff(second)
  assert.equal(queue.listPending('s1').length, 0)
})

test('HTTP routes return owner-scoped pending entries and apply decisions', async () => {
  const { ctx, routes } = fakeHost()
  const service = createAiGrantService(ctx, { liveOwner: id => id === 's1', clientClaimMs: 200, ttlMs: 2000 })
  const pending = service.port.request(execution, unmaskIntent)
  await waitFor(() => service.queue.size === 1)

  const pendingHandler = routes.get('/plugins/database/ai-grant/pending')
  const first = fakeResponse()
  pendingHandler({ method: 'GET', url: '/plugins/database/ai-grant/pending?conversationId=other' }, first.res)
  assert.equal(first.state.status, 404)
  const second = fakeResponse()
  pendingHandler({ method: 'GET', url: '/plugins/database/ai-grant/pending?conversationId=s1' }, second.res)
  assert.equal(second.state.status, 200)
  assert.equal(second.state.body.pending.length, 1)
  const id = second.state.body.pending[0].id

  const decisionHandler = routes.get('/plugins/database/ai-grant/decision')
  const req = Readable.from([Buffer.from(JSON.stringify({ conversationId: 's1', id, decision: 'allow' }))])
  req.method = 'POST'
  req.url = '/plugins/database/ai-grant/decision'
  const third = fakeResponse()
  decisionHandler(req, third.res)
  await waitFor(() => third.state.status === 200)
  assert.deepEqual(third.state.body, { ok: true })
  assert.deepEqual(await pending, { allowed: true })
  service.dispose()
})