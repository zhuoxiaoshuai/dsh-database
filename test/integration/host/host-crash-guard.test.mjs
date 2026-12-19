import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { apply } from '../../../src/index.ts'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { memoryPasswordProtector } from '../../support/memory-password-protector.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { waitForCondition } from '../../support/wait-for.mjs'
import { withEnv } from '../../support/with-env.mjs'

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
    effect: callback => { const value = callback(); disposers.push(typeof value === 'function' ? value : () => value) },
    on: () => () => {},
  }
  const warn = console.warn
  console.warn = (...args) => { warns.push(args.join(' ')) }
  t.after(() => { console.warn = warn })
  apply(ctx)
  assert.equal(disposers.length, 3, '释放、工作集与状态路由各注册一个 effect')
  await disposers[0]()
  await tick()
  assert.deepEqual(unhandled, [], '卸载回调抛错不能被宿主当成未处理 rejection')
  assert.match(warns.join('\n'), /释放失败（connection-route）.*fixture unregister failed/)
})
