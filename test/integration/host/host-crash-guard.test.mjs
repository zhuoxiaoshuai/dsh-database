import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { normalizeFilePath, assertFileTargetAllowed, fileFingerprint } from '../../../src/host/file-target.mjs'
import { EventEmitter } from 'node:events'
import { apply } from '../../../src/index.ts'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { memoryPasswordProtector } from '../../support/memory-password-protector.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { waitForCondition } from '../../support/wait-for.mjs'
import { withEnv } from '../../support/with-env.mjs'
import { createServer } from 'node:http'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { runOperation } from '../../../src/host/operation-runtime.ts'
import { connectionApi } from '../../../src/host/connection-api.ts'
import { executeKnowledgeRequest } from '../../../src/client/knowledge-sql-request.ts'
import { historyItemsForConnection } from '../../../src/shared/execution.ts'

// ---- file-target-policy.test.mjs ----
{
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-file-target-'))
  const db = join(root, 'app.db')
  const nested = join(root, 'nested')
  mkdirSync(nested)
  writeFileSync(db, 'db')
  writeFileSync(join(nested, 'other.sqlite'), 'db')
  writeFileSync(join(root, 'notes.txt'), 'no')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, db, nested }
}

test('normalizeFilePath resolves relative segments and rejects invalid input', t => {
  const { root, db } = fixture(t)
  assert.equal(normalizeFilePath(join(root, 'nested', '..', 'app.db')), normalizeFilePath(db))
  assert.throws(() => normalizeFilePath(''), /路径/)
  assert.throws(() => normalizeFilePath(`${db}\0`), /路径/)
})

test('assertFileTargetAllowed only accepts files inside the allowed roots', t => {
  const { root, db, nested } = fixture(t)
  assert.equal(assertFileTargetAllowed(db, { roots: [root] }), normalizeFilePath(db))
  assert.equal(assertFileTargetAllowed(join(nested, 'other.sqlite'), { roots: [root] }), normalizeFilePath(join(nested, 'other.sqlite')))
  const outsideRoot = mkdtempSync(join(tmpdir(), 'dsh-file-target-outside-'))
  const outside = join(outsideRoot, 'outside.db')
  writeFileSync(outside, 'db')
  t.after(() => rmSync(outsideRoot, { recursive: true, force: true }))
  assert.throws(() => assertFileTargetAllowed(outside, { roots: [root] }), /目录/)
  assert.throws(() => assertFileTargetAllowed(join(root, '..', 'outside.db'), { roots: [root] }), /目录|路径/)
})

test('unconfigured roots skip the directory check but still enforce extensions', t => {
  const { root, db } = fixture(t)
  assert.equal(assertFileTargetAllowed(db, { roots: [] }), normalizeFilePath(db))
  assert.throws(() => assertFileTargetAllowed(join(root, 'notes.txt'), { roots: [] }), /扩展名/)
})

test('assertFileTargetAllowed enforces the configured extensions', t => {
  const { root, db } = fixture(t)
  assert.throws(() => assertFileTargetAllowed(join(root, 'notes.txt'), { roots: [root] }), /扩展名/)
  assert.equal(assertFileTargetAllowed(db, { roots: [root], extensions: ['.db'] }), normalizeFilePath(db))
  assert.throws(() => assertFileTargetAllowed(db, { roots: [root], extensions: ['.sqlite'] }), /扩展名/)
})

test('fileFingerprint is stable for relative paths and distinct for different files', t => {
  const { root, db, nested } = fixture(t)
  assert.equal(fileFingerprint(db), fileFingerprint(join(root, 'nested', '..', 'app.db')))
  assert.notEqual(fileFingerprint(db), fileFingerprint(join(nested, 'other.sqlite')))
})

test('allowlist rejects a symlink that escapes the root when the platform supports it', t => {
  const { root } = fixture(t)
  const outsideRoot = mkdtempSync(join(tmpdir(), 'dsh-file-target-link-'))
  const outside = join(outsideRoot, 'evil.db')
  writeFileSync(outside, 'db')
  t.after(() => rmSync(outsideRoot, { recursive: true, force: true }))
  const link = join(root, 'link.db')
  let target = link
  try {
    symlinkSync(outside, link, 'file')
  } catch {
    // Windows 普通用户通常不能建文件符号链接，改用目录 junction 覆盖同一逃逸路径。
    try {
      symlinkSync(outsideRoot, join(root, 'link'), 'junction')
      target = join(root, 'link', 'evil.db')
    } catch {
      t.skip('当前平台不允许创建符号链接或 junction')
      return
    }
  }
  assert.throws(() => assertFileTargetAllowed(target, { roots: [root] }), /目录/)
})
}

// ---- host-crash-guard.test.mjs ----
{
const tick = () => new Promise(resolve => setImmediate(resolve))

/** 收集未处理 rejection；旧实现会在这里留下宿主进程级的崩溃源。 */
function watchUnhandled(t) {
  const seen = []
  const listener = error => seen.push(error)
  process.on('unhandledRejection', listener)
  t.after(() => process.off('unhandledRejection', listener))
  return seen
}

function fixtureService(t) {
  const workers = []
  class FixtureWorker extends EventEmitter {
    requests = []
    failTerminate = false
    failQuarantine = false
    /** 模拟传输层已损坏：隔离任务的监听器挂载失败，使 cleanup Promise 以拒绝结束。 */
    once(event, listener) {
      if (this.failQuarantine && event === 'error') throw new Error('fixture listener attach failed')
      return super.once(event, listener)
    }
    async terminate() {
      if (this.failTerminate) throw new Error('fixture terminate failed')
      this.emit('exit', 0)
      return 0
    }
    postMessage(message) {
      if (message.cancel) return
      if (!message.requestId) {
        queueMicrotask(() => this.emit('message', { ready: true, result: { version: 'fixture', database: 'app', databases: [], elapsedMs: 1 } }))
        return
      }
      this.requests.push(message)
    }
  }
  const service = new ConnectionService(() => true, temporaryDirectory(t, 'crash-guard-'), undefined, memoryPasswordProtector, undefined, undefined,
    () => { const worker = new FixtureWorker(); workers.push(worker); return worker })
  t.after(() => service.dispose())
  return { service, workers }
}

test('a failed worker shutdown never becomes an unhandled rejection', async t => {
  const unhandled = watchUnhandled(t)
  const { service, workers } = fixtureService(t)
  const connection = await service.open(connectionInput(), false)
  const pending = service.request(connection.id, connection.generation, 'maintenance', { kind: 'execute', text: 'ALTER TABLE records ADD COLUMN note TEXT' })
  const settled = pending.catch(error => error)
  await tick()
  assert.ok(workers[0].requests.some(request => request.action === 'maintenance'), '维护请求应已派发给 Worker')
  workers[0].failTerminate = true
  workers[0].emit('exit', 1)
  await tick()
  await tick()
  assert.ok(await settled instanceof Error, '退出中的维护请求应以错误结束')
  assert.deepEqual(unhandled, [], '关闭失败必须就地消化，不能冒泡成宿主未处理 rejection')
})

test('a rejected connection cleanup never becomes an unhandled rejection', async t => {
  const unhandled = watchUnhandled(t)
  const { service, workers } = fixtureService(t)
  await service.open(connectionInput({ rememberPassword: true }), false)
  const worker = workers[0]
  worker.emit('message', { health: 'degraded', category: 'network' })
  await waitForCondition(() => worker.requests.some(request => request.action === 'revive'), { timeoutMs: 5000, message: '网络降级后应派发恢复请求' })
  const request = worker.requests.find(item => item.action === 'revive')
  worker.failQuarantine = true
  worker.emit('message', { requestId: request.requestId, error: 'ECONNRESET', cleanupPending: true })
  await tick(); await tick(); await tick()
  assert.deepEqual(unhandled, [], '清理任务拒绝必须就地消化，不能冒泡成宿主未处理 rejection')
  // 隔离任务本身已失败，这里让 Worker 退出以便排空关闭计数，避免卸载阶段空等排空超时
  worker.emit('exit', 0)
  await tick()
})

test('plugin dispose failure is reported but never escapes the host', async t => {
  const unhandled = watchUnhandled(t)
  withEnv(t, { DSH_HOME: temporaryDirectory(t, 'crash-guard-home-') })
  const warns = [], disposers = []
  const stopApi = async () => { throw new Error('fixture unregister failed') }
  const ctx = {
    webServer: { register: () => stopApi },
    connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) },
    sessions: { get: () => undefined },
    tools: { register: () => {} },
    // cordis 的取值口：工作集服务不在时返回 undefined，插件按未安装处理。
    get: name => ctx[name],
    provide: () => () => {},
    effect: callback => { const value = callback(); disposers.push(typeof value === 'function' ? value : () => value) },
    on: () => () => {},
  }
  const warn = console.warn
  console.warn = (...args) => { warns.push(args.join(' ')) }
  t.after(() => { console.warn = warn })
  apply(ctx)
  assert.equal(disposers.length, 7, '释放、工具白名单、工作集、聊天会话路由、状态路由与两条助手记忆路由各注册一个 effect')
  await disposers[0]()
  await tick()
  assert.deepEqual(unhandled, [], '卸载回调抛错不能被宿主当成未处理 rejection')
  assert.match(warns.join('\n'), /释放失败（connection-route）.*fixture unregister failed/)
})
}

// ---- knowledge-sql-transport.test.mjs ----
{
const partial = { columns: [], rows: [], truncated: false, elapsedMs: 1,
  steps: [{ index: 0, sql: 'INSERT INTO a VALUES (1)', status: 'succeeded', affectedRows: 1 },
    { index: 1, sql: 'INSERT INTO b VALUES (2)', status: 'unknown' }, { index: 2, sql: 'INSERT INTO c VALUES (3)', status: 'not-run' }],
  batch: [{ columns: [], rows: [], truncated: false, elapsedMs: 1, affectedRows: 1 }] }
const connection = { id: 'a', generation: 'g1', database: 'app', dialect: 'mysql', live: true }

async function fixture(t, mode) {
  const executions = new ExecutionStore(temporaryDirectory(t, 'knowledge-wire-'))
  let dispatches = 0, accepted, started, release
  const acceptedGate = new Promise(resolve => accepted = resolve), startedGate = new Promise(resolve => started = resolve)
  const service = {
    async executeText({ owner, connectionId: id, generation, text, signal, initiator, callId, context, options }) {
      const outcome = await runOperation(executions, { owner, connectionId: id, generation, sourceId: 'mysql', connectionName: 'fixture', environment: 'sit' },
        { operation: 'knowledge_sql_execute', title: 'Knowledge', initiator, callId, sql: text, schema: context.schema, historyVisible: false },
        async (workSignal, dispatched) => {
          if (mode === 'before-accept') await new Promise(resolve => setTimeout(resolve, 30))
          if (workSignal.aborted) throw Object.assign(Error('Not dispatched'), { effect: 'none', phase: 'check' })
          dispatched(); dispatches++; started()
          if (mode === 'success' || mode === 'missing-accept') return { columns: ['proof'], rows: [[1]], truncated: false, elapsedMs: 1 }
          return await new Promise((resolve, reject) => {
            const cancel = () => {
              if (mode === 'late-success') { resolve({ columns: ['late'], rows: [[1]], truncated: false, elapsedMs: 1 }); return }
              const receipt = mode === 'between-steps' ? { ...partial, steps: partial.steps.map(step => step.status === 'unknown' ? { ...step, status: 'not-run' } : step) } : partial
              const finish = () => reject(Object.assign(Error('Partial unknown'), { effect: 'unknown', phase: 'receipt', ...receipt }))
              if (mode === 'recovery-timeout') { release = finish; return }
              if (mode === 'delayed-settlement') setTimeout(finish, 40)
              else finish()
            }
            workSignal.addEventListener('abort', cancel, { once: true })
            if (workSignal.aborted) cancel()
          })
        }, () => 'Done', signal, undefined, {
          onCreated: id => { options.onCreated(id); accepted(id) }, completedResultIsDefinitive: true,
          classifyInterruption: (error, state) => error?.effect === 'none' ? 'cancelled' : state.dispatched ? 'unknown' : 'failed',
          projectCompletion: result => ({ result }),
        })
      if (outcome.executionStatus === 'unknown') {
        const saved = executions.get(outcome.executionId, true)
        throw Object.assign(Error('Unknown stays unknown'), { effect: 'unknown', phase: 'receipt', executionId: outcome.executionId,
          executionStatus: 'unknown', steps: saved.result?.steps, batch: saved.result?.batch })
      }
      return { executionId: outcome.executionId, status: outcome.executionStatus, result: outcome }
    },
  }
  const server = createServer(async (req, res) => {
    if (['drop-terminal', 'missing-accept', 'between-steps', 'recovery-timeout'].includes(mode)) {
      const write = res.write.bind(res)
      res.write = (chunk, ...args) => {
        const frame = JSON.parse(String(chunk))
        if (frame.type === 'accepted' && mode === 'missing-accept') return true
        if (frame.type === 'accepted' && ['drop-terminal', 'between-steps', 'recovery-timeout'].includes(mode)) {
          const sent = write(chunk, ...args)
          setImmediate(() => res.destroy())
          return sent
        }
        return write(chunk, ...args)
      }
    }
    await connectionApi(service, executions, 'owner', req, res)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const endpoint = `http://127.0.0.1:${server.address().port}`
  const request = async (body, signal) => {
    const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal })
    const value = await response.json()
    if (!response.ok) throw Error(value.error)
    return value
  }
  t.after(async () => { release?.(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); executions.dispose() })
  return { executions, request, endpoint, acceptedGate, startedGate, dispatches: () => dispatches, release: () => release?.() }
}

for (const mode of ['success', 'stop', 'before-accept', 'delayed-settlement', 'drop-terminal', 'missing-accept', 'late-success', 'between-steps']) {
  test(`knowledge SQL transport ${mode} owns receipts without replay or history adoption`, { timeout: 15000 }, async t => {
    const f = await fixture(t, mode), stop = new AbortController(), lifecycle = new AbortController()
    const run = executeKnowledgeRequest(f.endpoint, f.request, connection, 'INSERT INTO a VALUES (1); INSERT INTO b VALUES (2); INSERT INTO c VALUES (3)', { signal: lifecycle.signal, stopSignal: stop.signal })
    // Attach rejection handling before cancellation can settle the transport.
    const outcome = run.then(value => ({ value }), error => ({ error }))
    const id = await Promise.race([f.acceptedGate, outcome.then(result => { throw result.error || new Error('Transport ended before fixture acceptance') })])
    if (mode === 'before-accept') stop.abort()
    else if (!['success', 'missing-accept', 'drop-terminal', 'between-steps'].includes(mode)) { await f.startedGate; stop.abort() }
    const result = await outcome
    if (['success', 'missing-accept', 'late-success'].includes(mode)) {
      assert.deepEqual(result.value.rows, [[1]])
      assert.equal(result.value.executionStatus, 'succeeded')
    } else {
      assert.ok(result.error)
      assert.equal(result.error.executionId, id)
      if (mode === 'before-accept') assert.ok(['cancelled', 'unknown'].includes(result.error.executionStatus))
      else assert.equal(result.error.effect, 'unknown')
      if (['stop', 'delayed-settlement', 'drop-terminal'].includes(mode)) {
        assert.deepEqual(result.error.steps.map(step => step.status), ['succeeded', 'unknown', 'not-run'])
        assert.equal(result.error.steps[0].affectedRows, 1)
      }
      if (mode === 'between-steps') assert.deepEqual(result.error.steps.map(step => step.status), ['succeeded', 'not-run', 'not-run'])
    }
    assert.ok(f.dispatches() <= 1)
    assert.equal(f.executions.get(id, true).receiptPending, false)
    assert.equal(f.executions.latestDisplay('a'), undefined)
    assert.equal(historyItemsForConnection(f.executions.list('owner'), 'a').length, 0)
    // 去重键是 callId + connectionId + generation：同代返回原回执，换代不再复用。
    assert.equal(f.executions.knowledgeRequest(f.executions.get(id).callId, 'a', 'g1', 'app')?.executionId, id)
    assert.equal(f.executions.knowledgeRequest(f.executions.get(id).callId, 'a', 'g2', 'app'), undefined)
  })
}

test('knowledge SQL already stopped before dispatch never sends a request', async () => {
  const stop = new AbortController(); stop.abort()
  await assert.rejects(executeKnowledgeRequest('http://invalid', () => { throw Error('must not request') }, connection, 'SELECT 1',
    { signal: new AbortController().signal, stopSignal: stop.signal }), error => error.effect === 'none' && error.requestPhase === 'before-fetch')
})

test('knowledge SQL recovery deadline returns unknown without replay or pretending the Host settled', async t => {
  const recoveryMs = 150, f = await fixture(t, 'recovery-timeout'), started = Date.now()
  const run = executeKnowledgeRequest(f.endpoint, f.request, connection, 'SELECT 1', { signal: new AbortController().signal, stopSignal: new AbortController().signal, receiptRecoveryMs: recoveryMs })
  const outcome = run.then(value => ({ value }), error => ({ error }))
  const id = await Promise.race([f.acceptedGate, outcome.then(result => { throw result.error || new Error('Transport ended before fixture acceptance') })]), result = await outcome
  assert.equal(result.error.effect, 'unknown'); assert.match(result.error.message, /未能完整恢复/)
  assert.ok(Date.now() - started >= recoveryMs * 0.8 && Date.now() - started < 5000)
  assert.equal(f.dispatches(), 1); assert.equal(f.executions.get(id).receiptPending, true)
  f.release()
})
}
