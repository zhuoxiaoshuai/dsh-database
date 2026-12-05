import { AsyncLocalStorage } from 'node:async_hooks'
const sourceScope = new AsyncLocalStorage()
export const currentSourceContext = () => sourceScope.getStore()
import { connectionFailure } from './connection-failure.mjs'
import { hostDeadlineFor } from './request-timeouts.mjs'

export const RESOURCE_CLEANUP_GRACE_MS = 10_000
export const METADATA_BUDGET_MS = 20_000
export const OPTIONAL_METADATA_BUDGET_MS = 10_000
const owners = new WeakMap()

export function markSourceUnsafe(signal){const task=signal&&owners.get(signal);if(task){task.unsafe=true;return true}return false}
export function sourceContext(signal) { return signal && owners.get(signal)?.context }
export function bindSourceResource(signal, id, epoch = 0, cancel) {
  const task = signal && owners.get(signal)
  if (!task) return
  task.context.bindResource(id, epoch)
  if (cancel) task.cancellers.set(id, cancel)
}
/** Connection-scoped resources only need epoch ownership; cancelling a request must never dispose them. */
export function bindSharedResource(signal, id, epoch = 0) {
  const task = signal && owners.get(signal)
  if (!task) return
  task.context.bindResource(id, epoch)
}

/** A raced native call still owns capacity until it has actually settled. */
export function trackSourceOperation(signal, work, resourceId, cleanup = false) {
  const task = signal && owners.get(signal)
  const pending = Promise.resolve(work)
  if (task) {
    if (resourceId) {task.context.nativeResources.add(resourceId);if(!task.context.resources.has(resourceId))task.context.bindResource(resourceId,task.context.epochFor(resourceId))}
    task.native.add(pending)
    void pending.then(() => task.native.delete(pending), () => {task.native.delete(pending); if (cleanup) task.unsafe = true})
  }
  return pending
}

/** Native resources stay in adapters. This runtime owns request lifetime and receipts only. */
export function createSourceRuntime({ port, adapter, resourceFor = () => 'transport', sharedResource = () => false, cleanupGraceMs = RESOURCE_CLEANUP_GRACE_MS, deferEvents = false, onClose } = {}) {
  for (const method of ['initialize', 'execute', 'cancel', 'recover', 'close', 'classifyFailure']) {
    if (typeof adapter?.[method] !== 'function') throw new Error(`Missing source runtime method: ${method}`)
  }
  const inflight = new Map(), resources = new Map(), epochs = new Map()
  let closed = false, closing
  let eventsActive = !deferEvents
  const report = (id, state, error, epoch) => {
    if (closed) return
    const previous = resources.get(id)
    const nextEpoch = epoch ?? previous?.epoch ?? 0
    if(nextEpoch < (epochs.get(id) ?? -1) || (nextEpoch === epochs.get(id) && !previous))return
    epochs.set(id,nextEpoch)
    const resource = { id, epoch: nextEpoch, state, ...(error ? { category: adapter.classifyFailure(error).category } : {}) }
    if (state === 'retired') resources.delete(id)
    else resources.set(id, resource)
    if (eventsActive) port.postMessage({ resource })
  }
  // 失败域分级单一事实源：只读且占用请求级资源（query:* 前缀）的请求可丢弃可重算，
  // 清理回执拿不到时仅丢弃该请求，不升级为关闭载体；写操作与连接级资源维持原守卫。
  const requestScopedReadOnly = task => task.request?.readOnly === true && String(resourceFor(task.request)).startsWith('query:')
  const armGrace = task => {
    if (task.grace) return
    task.grace = setTimeout(() => {
      if (!inflight.has(task.request.requestId) || closed) return
      port.postMessage({ closed: true, health: 'closed', category: 'network', reason: 'resource-cleanup-timeout' })
      void close().catch(() => {})
    }, cleanupGraceMs)
    task.grace.unref?.()
  }
  const stop = (task, { escalate = !task.shared, reason = 'cancelled' } = {}) => {
    // 只读+请求级资源：无论调用方是否要求升级，都不武装宽限炸弹。
    if (requestScopedReadOnly(task)) escalate = false
    if (task.controller.signal.aborted) { if (escalate) armGrace(task); return }
    task.controller.abort(reason)
    // Shared resources are connection-scoped: cancellation detaches this request only.
    // Exclusive resources still need a cleanup receipt before the Host can reuse them.
    if (!task.shared) task.cleanupPending = true
    task.cancelCleanup = Promise.resolve().then(async () => {
      const results = await Promise.allSettled([
        ...[...task.cancellers.values()].map(cancel => Promise.resolve().then(cancel)),
        Promise.resolve().then(() => adapter.cancel(task.request.requestId, task.context)),
      ])
      if (results.some(result => result.status === 'rejected' || ['failed','isolated'].includes(result.value?.status))) task.unsafe = true
    }).finally(() => { if (!task.shared) task.cleanupPending = false })
    if (escalate) armGrace(task)
  }
  const settleCleanup = async (task, pending) => {
    await task.cancelCleanup
    while(task.native.size) await Promise.allSettled([...task.native])
    if (!closed && pending) port.postMessage({requestId:task.request.requestId,cleanup:{status:task.unsafe?'failed':'released',resources:[...task.context.resources.values()]}})
  }
  const handle = async request => {
    if (!request?.requestId || closed) return
    if (request.action === 'shutdown') {
      await close()
      port.postMessage({requestId:request.requestId,result:{closed:true}})
      return
    }
    if (request.cancel) { const task = inflight.get(request.requestId); if (task) stop(task); return }
    if (inflight.has(request.requestId)) return
    const resourceId = resourceFor(request), controller = new AbortController(), shared = sharedResource(resourceId, request)
    if (!shared && [...inflight.values()].some(task => task.context.resourceId === resourceId && task.controller.signal.aborted)) {
      port.postMessage({requestId:request.requestId,error:'对应资源正在清理，请稍后重试。',code:'connection_busy'})
      return
    }
    const deadline = Math.min(request.deadline || Infinity, Date.now() + (request.action === 'catalog' ? METADATA_BUDGET_MS : hostDeadlineFor(request.action)))
    let boundEpoch = resources.get(resourceId)?.epoch || 0
    const used = new Map()
    const context = { request, controller, signal: controller.signal, deadline, resourceId, nativeResources:new Set(),
      get resourceEpoch() { return boundEpoch },
      policy: request.policy, epochFor:id=>resources.get(id)?.epoch || 0,
      optionalDeadline: Math.min(deadline,Date.now()+OPTIONAL_METADATA_BUDGET_MS),
      resources: used,
      bindResource(id, epoch) { used.set(id,{id,epoch}); if (id === resourceId) boundEpoch = epoch },
      report, remaining: () => Math.max(0, deadline - Date.now()),
    }
    const task = { request, controller, context, shared, native: new Set(), cancellers:new Map(), timer: undefined, grace: undefined }
    task.done = new Promise(resolve => {task.finish = resolve})
    inflight.set(request.requestId, task)
    owners.set(controller.signal, task)
    if (Number.isFinite(deadline)) task.timer = setTimeout(() => stop(task, { escalate: true, reason: 'deadline' }), Math.max(1, deadline - Date.now()))
    task.timer?.unref?.()
    try {
      const reply = await (['revive', 'reconnect'].includes(request.action)
        ? adapter.recover(request.input?.resources || [], context) : sourceScope.run(context,()=>adapter.execute(request, context)))
      // 只读+请求级资源不向 host 申报 cleanupPending，避免触发 host 侧隔离与关载体。
      const pending = !requestScopedReadOnly(task) && (task.unsafe || task.cleanupPending || task.native.size > 0)
      if (!closed && reply !== undefined) port.postMessage({ ...reply, requestId: request.requestId,
        resourceId, resourceEpoch: context.resourceEpoch, resources:[...used.values()], ...(pending?{cleanupPending:true}:{}) })
      await settleCleanup(task, pending)
    } catch (error) {
      const pending = !requestScopedReadOnly(task) && (task.unsafe || task.cleanupPending || task.native.size > 0)
      if (!closed) port.postMessage({ requestId: request.requestId, resourceId, resourceEpoch: context.resourceEpoch,
        error: '请求未完成。', connectionCategory: adapter.classifyFailure(error).category,
        cancelled: controller.signal.aborted, effect: error?.effect, phase: error?.phase,...(pending?{cleanupPending:true}:{}) })
      await settleCleanup(task, pending)
    } finally {
      if (!closed && task.unsafe && !requestScopedReadOnly(task)) {
        port.postMessage({closed:true,health:'closed',category:'network',reason:'native-cleanup-failed'})
        void close().catch(() => {})
      }
      clearTimeout(task.timer); clearTimeout(task.grace)
      inflight.delete(request.requestId)
      owners.delete(controller.signal)
      task.finish()
    }
  }
  const receive = async request => {
    // 消息回调是 async 但 EventEmitter 不会接住 rejection：worker 线程会退化为 'error'，
    // Oracle 子进程则会直接退出。这里统一转成资源报告，失败也不再向外抛。
    try { await handle(request) }
    catch (error) { try { report(resourceFor(request || {}), 'degraded', error, undefined) } catch { /* 通道已关闭，无法上报 */ } }
  }
  async function close() {
    if (closing) return closing
    closed = true
    port.off('message', receive)
    closing = (async () => {
      for (const task of inflight.values()) { clearTimeout(task.timer); clearTimeout(task.grace); stop(task) }
      await adapter.close()
      await Promise.allSettled([...inflight.values()].map(task=>task.done))
    })().finally(()=>{try{onClose?.()}catch{/* channel already closed */}})
    return closing
  }
  return { report, resources, inflight, close, activate() { eventsActive = true },
    async start() { await adapter.initialize({ report }); port.on('message', receive); port.once('close', () => { void close().catch(() => {}) }) },
  }
}

/** Existing source handlers keep their native result/error semantics during migration. */
export function sourceAdapter(execute, { close = async () => {}, cancel = async () => {}, initialize } = {}) {
  if (typeof initialize !== 'function') throw new Error('Source initialize must be explicitly implemented')
  return { initialize, execute, cancel, close,
    recover: (_resources, context) => execute(context.request, context),
    classifyFailure: error => ({category:connectionFailure(error)}),
  }
}
