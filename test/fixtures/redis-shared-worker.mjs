import { parentPort, threadId } from 'node:worker_threads'

// 轻源共享 worker 的最小协议夹具：按 connectionId 分桶，回程一律打 connectionId 标。
const buckets = new Map()
const closedBuckets = []
let lastInitId = ''

parentPort.on('message', message => {
  if (!message || typeof message !== 'object') return
  const connectionId = String(message.connectionId || '')
  if (!message.requestId && message.input !== undefined) {
    if (message.input.host === 'fail.test') {
      parentPort.postMessage({ ok: false, ready: false, connectionId, error: '候选连接失败。' })
      return
    }
    lastInitId = connectionId
    const bucket = { connectionId }
    buckets.set(connectionId, bucket)
    parentPort.postMessage({ ok: true, ready: true, connectionId,
      result: { version: `shared-${threadId}`, databases: ['0'], runtimeProtocol: 2 } })
    return
  }
  if (message.action === 'adopt') {
    const bucket = buckets.get(connectionId)
    if (!bucket) {
      parentPort.postMessage({ requestId: message.requestId, connectionId, error: '连接候选已失效。' })
      return
    }
    buckets.delete(connectionId)
    buckets.set(message.targetConnectionId, bucket)
    bucket.connectionId = message.targetConnectionId
    parentPort.postMessage({ requestId: message.requestId, connectionId: message.targetConnectionId, result: { adopted: true } })
    return
  }
  if (message.action === 'shutdown') {
    buckets.delete(connectionId)
    closedBuckets.push(connectionId)
    if (message.requestId) parentPort.postMessage({ requestId: message.requestId, connectionId, result: { closed: true } })
    return
  }
  if (!buckets.has(connectionId)) {
    if (message.requestId) parentPort.postMessage({ requestId: message.requestId, connectionId, error: '连接载体已断开，请重连。' })
    return
  }
  if (message.input?.kind === 'crash') { process.exit(7) }
  if (message.input?.kind === 'initIds') {
    parentPort.postMessage({ requestId: message.requestId, connectionId, result: { items: [{ name: lastInitId, buckets: [...buckets.keys()] }] } })
    return
  }
  parentPort.postMessage({ requestId: message.requestId, connectionId: buckets.get(connectionId)?.connectionId || connectionId,
    result: { items: [{ name: `thread-${threadId}`, closedBuckets: [...closedBuckets], buckets: [...buckets.keys()] }] } })
})
