/**
 * F5-02 · 审批组合链路。
 *
 * 与 `ai-v2-approval-handler.test.mjs` 的区别：那份用受控服务替换了连接层；
 * 这里走 `registerDatabase` 的真实 ConnectionService、真实 `createWriteApprover`、
 * 真实注册工具与受控 Worker，只把审批结果挂起由测试放行/拒绝/中止。
 * 驱动请求数由 Worker 打点文件统计，因此「审批通过前零派发」是实测而非推断。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { OWNER, createRealHost } from './helpers/ai-tool-harness.mjs'
import { connectionInput, temporaryDirectory } from './helpers.mjs'

const workerUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))

function deferred() {
  let resolve
  let reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

/** 真实主机链路：临时 DSH_HOME + 受控 Worker + 挂起的审批方。 */
async function chainFixture(t, verdict) {
  const directory = temporaryDirectory(t, 'ai-approval-chain-')
  const previous = {
    home: process.env.DSH_HOME,
    appdata: process.env.APPDATA,
    log: process.env.DSH_DB_WORKER_DISPATCH_LOG,
  }
  const dispatchLog = join(directory, 'worker-dispatch.log')
  process.env.DSH_HOME = directory
  process.env.APPDATA = join(directory, 'appdata')
  process.env.DSH_DB_WORKER_DISPATCH_LOG = dispatchLog

  const entered = deferred()
  const gate = deferred()
  const controller = new AbortController()
  const approval = {
    async request() {
      entered.resolve()
      await gate.promise
      if (verdict === 'error') throw new Error('审批服务不可用。')
      return verdict
    },
  }
  const host = createRealHost({
    workerUrl,
    options: { confirmSitWrites: true },
    extra: {
      approval,
      // 真实注册链只通过 ctx.approval 取审批方；其余宿主服务保持缺失。
      get(name) { return name === 'approval' ? approval : undefined },
    },
  })
  t.after(async () => {
    await host.registration.dispose()
    for (const [key, value] of [['DSH_HOME', previous.home], ['APPDATA', previous.appdata], ['DSH_DB_WORKER_DISPATCH_LOG', previous.log]]) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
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
  const connected = JSON.parse((await api({ action: 'connect', input: connectionInput({ name: '审批链库', database: 'app' }) })).body)
  assert.ok(connected.id, `连接失败：${JSON.stringify(connected)}`)
  return { host, connected, entered, gate, controller, dispatchLog }
}

/** Worker 实际收到的业务请求（连接握手/目录预热不计）。 */
function queries(file) {
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line))
      .filter(record => record.action === 'query')
  } catch {
    return []
  }
}

function write(host, connected, controller) {
  return host.invoke(
    'database_execute_sql',
    { connectionId: connected.id, generation: connected.generation, schema: 'app', sql: "UPDATE records SET note='x' WHERE id=1" },
    { signal: controller.signal },
  )
}

test('should hold the write until the real approver allows once', async t => {
  const f = await chainFixture(t, 'allowed-once')

  const pending = write(f.host, f.connected, f.controller)
  await f.entered.promise
  assert.equal(queries(f.dispatchLog).length, 0, '审批等待期间不得有任何驱动请求')

  f.gate.resolve()
  const receipt = await pending

  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(queries(f.dispatchLog).length, 1, '批准后只写一次')
})

test('should keep the driver untouched when the user rejects', async t => {
  const f = await chainFixture(t, 'rejected')

  const pending = write(f.host, f.connected, f.controller)
  await f.entered.promise
  f.gate.resolve()
  const receipt = await pending

  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'permission-denied')
  assert.equal(queries(f.dispatchLog).length, 0)
})

test('should report an approval failure without writing', async t => {
  const f = await chainFixture(t, 'error')

  const pending = write(f.host, f.connected, f.controller)
  await f.entered.promise
  f.gate.resolve()
  const receipt = await pending

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'APPROVAL_FAILED')
  assert.equal(receipt.effect, 'none')
  assert.equal(queries(f.dispatchLog).length, 0)
})

test('should cancel during approval without writing', async t => {
  const f = await chainFixture(t, 'cancelled')

  const pending = write(f.host, f.connected, f.controller)
  await f.entered.promise
  f.controller.abort()
  f.gate.resolve()
  const receipt = await pending

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'CANCELLED')
  assert.equal(queries(f.dispatchLog).length, 0)
})
