import { createSourceRuntime, sourceAdapter, bindSourceResource, bindSharedResource, trackSourceOperation, markSourceUnsafe } from './source-runtime.mjs'
import { connectionFailure } from './connection-failure.mjs'
import { parentPort } from 'node:worker_threads'
import { EventEmitter } from 'node:events'
import { getRedisDataSource } from './data-sources/redis-registry.mjs'
import { nativeErrorText } from './connect-error.mjs'
import { encodeReply } from './data-sources/redis/index.mjs'
import { createRedisClients } from './data-sources/redis/clients.mjs'
import { ErrorReply } from '@redis/client'

// 轻源共享 worker：同方言多个连接共用本线程，按 connectionId 分桶。
// 每桶一个独立 runtime 实例（连接句柄与租约都在桶内），回程统一补 connectionId 标，宿主据此分发。
const buckets = new Map()

async function createBucket(init, connectionId, channel) {
  const { input, testOnly } = init
  const started = Date.now()
  const credentials = { ...input }
  const safeError = error => nativeErrorText(error, 'Redis 请求失败。')
  const databaseId = value => {
    const id = String(value ?? '0')
    if (!/^(0|[1-9]\d{0,4})$/.test(id) || Number(id) > 65535) throw new Error('Redis DB 编号必须为 0–65535。')
    return id
  }
  let clients, probed, databases, requestRuntime
  try {
    const provider = getRedisDataSource(input.dialect)
    provider.connection.validateTarget(input.database, input)
    if (testOnly) {
      const client = await provider.driver.open(credentials)
      try {
        const checked = await provider.driver.probe(client, credentials)
        channel.postMessage({ ok: true, ready: true, result: { ...checked, elapsedMs: Date.now() - started } })
      } finally {
        input.password = ''; input.caPem = ''
        try { await provider.driver.close(client) } finally { channel.closed() }
      }
      return
    }

    const homeDatabase = databaseId(credentials.database)
    const prepareHome = async client => {
      // 一次往返取齐版本/Key 数/库清单：连接耗时不再随链路 RTT 线性放大。
      const session = await provider.driver.handshake(client, credentials)
      probed = session.probe
      databases = session.databases
    }
    const execute = async (message, context) => {
      const { controller, resourceId } = context
      let isolated, lease
      const releaseLease = () => { if (lease) { lease.release(); lease = undefined } }
      const readClient = async requested => {
        const database = databaseId(requested ?? homeDatabase)
        lease = await clients.acquire(database, controller.signal)
        if (controller.signal.aborted) throw Object.assign(new Error('读取已取消。'), { cancelled: true })
        bindSharedResource(controller.signal, lease.resourceId, lease.epoch)
        return typeof lease.client?.withAbortSignal === 'function' ? lease.client.withAbortSignal(controller.signal) : lease.client
      }
      const abort = () => { if (isolated) void provider.driver.close(isolated) }
      controller.signal.addEventListener('abort', abort, { once: true })
      try {
        let result
        if (message.action === 'revive' || message.action === 'reconnect') {
          const resources = Array.isArray(message.input?.resources)
            ? message.input.resources.filter(id => id === 'transport' || String(id).startsWith('db:'))
            : []
          if (message.action === 'reconnect') await clients.reconnect(prepareHome)
          else if (!resources.length || resources.includes('transport')) await clients.repairHome(prepareHome)
          const repaired = resources.filter(id => String(id).startsWith('db:')).map(id => String(id).slice(3))
          await Promise.all(repaired.map(database => clients.repair(database, undefined, controller.signal)))
          if (controller.signal.aborted) throw Object.assign(new Error('连接操作已取消。'), { cancelled: true })
          result = { ...probed, ...(databases ? { databases } : {}), health: 'ready' }
        } else if (message.action === 'redis-metadata') {
          const selected = await readClient(message.input?.database)
          result = await provider.driver.commandMetadata(selected, message.input)
        } else if (message.action === 'redis-scan' || message.action === 'redis-key-suggest' || message.action === 'redis-key') {
          const selected = await readClient(message.input?.database)
          if (message.action === 'redis-scan') result = await provider.driver.scan(selected, message.input)
          else if (message.action === 'redis-key-suggest') result = await provider.driver.suggestKeys(selected, message.input, controller.signal)
          else result = await provider.driver.key(selected, message.input)
        } else if (message.action === 'redis-command') {
          isolated = await provider.driver.open(provider.driver.commandCredentials(credentials, message.input?.database))
          bindSourceResource(controller.signal, resourceId, context.epochFor(resourceId), () => provider.driver.close(isolated))
          if (controller.signal.aborted) throw Object.assign(new Error('请求已取消。'), { cancelled: true })
          const startedCommand = Date.now()
          const reply = await provider.driver.execute(isolated, message.input.args, message.input.bytes)
          result = { ...encodeReply(reply), elapsedMs: Date.now() - startedCommand }
        } else throw new Error('此操作尚未开放。')
        if (controller.signal.aborted) return message.action === 'redis-command'
          ? { cancelled: true, error: '执行结果未知，请核验。' }
          : { cancelled: true, error: '读取已取消。' }
        return { result }
      } catch (error) {
        const category = connectionFailure(error)
        // 请求级资源（命令）没有可降级的长期资源，只有连接级资源才上报健康度。
        if (message.action !== 'redis-command' && ['network', 'authentication', 'configuration'].includes(category)) {
          requestRuntime.report(resourceId, 'degraded', error, context.resources.get(resourceId)?.epoch ?? context.resourceEpoch)
        }
        const uncertain = message.action === 'redis-command' && /ECONN|Socket|closed|disconnect|timeout|timed out|Abort/i.test(String(error?.message || ''))
        if (message.action === 'redis-command' && error instanceof ErrorReply && !controller.signal.aborted) {
          return { result: { result: { type: 'error', value: safeError(error) }, failed: true, elapsedMs: 0 } }
        }
        return { error: uncertain ? 'Redis 命令连接中断，执行结果未知，请核验。' : safeError(error), cancelled: controller.signal.aborted, connectionCategory: category }
      } finally {
        controller.signal.removeEventListener('abort', abort)
        releaseLease()
        try {
          if (isolated) await trackSourceOperation(controller.signal, provider.driver.close(isolated), resourceId, true)
        } catch { markSourceUnsafe(controller.signal) }
      }
    }
    requestRuntime = createSourceRuntime({ deferEvents: true, port: channel, onClose: () => channel.closed(),
      // 命令每次独占一个物理连接，属请求级资源；其余读取落在连接级资源上，取消只解绑不销毁。
      resourceFor: message => message.action === 'redis-command'
        ? `command:${message.requestId}`
        : ['revive', 'reconnect'].includes(message.action) || databaseId(message.input?.database ?? homeDatabase) === homeDatabase ? 'transport' : `db:${databaseId(message.input?.database)}`,
      sharedResource: id => id === 'transport' || String(id).startsWith('db:'),
      adapter: sourceAdapter(execute, {
        initialize: async ({ report }) => {
          clients = createRedisClients({ provider, credentials, homeDatabase, report })
          await clients.initializeHome(async client => {
            await prepareHome(client)
            input.password = ''; input.caPem = ''
          })
        },
        close: async () => { await clients?.close() },
      }),
    })
    await requestRuntime.start()
    channel.postMessage({ ok: true, ready: true, result: { ...probed, databases, elapsedMs: Date.now() - started, runtimeProtocol: 2, health: 'ready', resources: [...requestRuntime.resources.values()] } })
    requestRuntime.activate()
    channel.ready = true
    if (channel.pendingShutdown) channel.emit('message', channel.pendingShutdown)
  } catch (error) {
    input.password = ''; input.caPem = ''
    await clients?.close().catch(() => {})
    // 建桶失败不留半成品：摘掉分桶，避免后续请求投递到已死的桶里无声挂起。
    if (buckets.get(connectionId) === channel) buckets.delete(connectionId)
    channel.postMessage({ ok: false, ready: false, category: connectionFailure(error), error: nativeErrorText(error, '连接失败，请检查连接配置与账号权限。') })
    channel.closed()
  }
}

parentPort.on('message', async message => {
  if (!message || typeof message !== 'object') return
  if (!message.requestId && message.input !== undefined) {
    // 初始化消息按归属标建桶；缺省时退化为单连接默认桶（兼容既有单连接协议）。
    const connectionId = String(message.connectionId ?? '')
    const stale = buckets.get(connectionId)
    if (stale) {
      // 同 id 重连：旧桶可能是断连残留，先销毁再建，避免新握手被旧桶挡住。
      buckets.delete(connectionId)
      stale.shutdown({ requestId: `stale-${connectionId}`, action: 'shutdown' })
    }
    const channel = new EventEmitter()
    let activeConnectionId = connectionId, closed = false, pendingShutdown
    let finishClosed
    const closedPromise = new Promise(resolve => { finishClosed = resolve })
    channel.closed = () => { if (!closed) { closed = true; finishClosed() } }
    channel.closedPromise = closedPromise
    channel.ready = false
    channel.shutdown = request => {
      if (closed) return
      pendingShutdown = request
      if (channel.ready) channel.emit('message', request)
    }
    channel.postMessage = reply => {
      parentPort.postMessage({ ...reply, connectionId: activeConnectionId })
      if (reply.requestId === pendingShutdown?.requestId && reply.result?.closed) channel.closed()
    }
    channel.setConnectionId = value => { activeConnectionId = value }
    buckets.set(connectionId, channel)
    await createBucket(message, connectionId, channel)
    return
  }
  const connectionId = String(message.connectionId ?? message.input?.connectionId ?? '')
  if (message.action === 'adopt') {
    const channel = buckets.get(connectionId)
    const targetId = String(message.targetConnectionId || '')
    if (!channel || !targetId) {
      if (message.requestId) parentPort.postMessage({ requestId: message.requestId, connectionId, error: '连接候选已失效。' })
      return
    }
    if (targetId !== connectionId) {
      buckets.delete(connectionId)
      const stale = buckets.get(targetId)
      channel.setConnectionId(targetId)
      buckets.set(targetId, channel)
      if (stale) stale.shutdown({ requestId: `stale-${targetId}`, action: 'shutdown' })
    }
    parentPort.postMessage({ requestId: message.requestId, connectionId: targetId, result: { adopted: true } })
    return
  }
  if (message.action === 'shutdown') {
    if (!connectionId) {
      // 无归属标 = 整线程协作关闭（宿主销毁共享载体前的那一次），全部桶一起收尾。
      const all = [...buckets.entries()]
      buckets.clear()
      for (const [id, channel] of all) channel.shutdown({ requestId: `shutdown-${id}`, action: 'shutdown' })
      await Promise.all(all.map(([, channel]) => channel.closedPromise))
      if (message.requestId) parentPort.postMessage({ requestId: message.requestId, result: { closed: true } })
      return
    }
    const channel = buckets.get(connectionId)
    buckets.delete(connectionId)
    if (channel) {
      channel.shutdown(message)
      await channel.closedPromise
    } else if (message.requestId) parentPort.postMessage({ requestId: message.requestId, connectionId, result: { closed: true } })
    return
  }
  const channel = buckets.get(connectionId)
  if (!channel) {
    if (message.requestId && !message.cancel) parentPort.postMessage({ requestId: message.requestId, connectionId, error: '连接载体已断开，请重连。' })
    return
  }
  channel.emit('message', message)
})
