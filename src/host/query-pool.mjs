import { RESOURCE_CLEANUP_GRACE_MS, bindSourceResource, trackSourceOperation } from './source-runtime.mjs'
import { CONNECTION_ERROR_CODES } from '../shared/connection-errors.ts'
export function cancelledError(message = '读取已取消。') {
  // 挂结构化 code：下游分类优先读 code，正则只兜底无 code 的历史消息。
  return Object.assign(new Error(message), { cancelled: true, code: CONNECTION_ERROR_CODES.cancelled })
}

let resourceSequence = 0
export function createReadonlyQueryPool({
  size = 3,
  operationTimeoutMs = 10_000,
  connectTimeoutMs = 15_000,
  create,
  prepare,
  reset,
  destroy,
  watchConnection,
  onUnsafe,
  cancel,
  onResource,
} = {}) {
  const idle = []
  const waiters = []
  let live = 0
  let creating = 0
  let closed = false
  const tracked = new Map()

  const failWaiters = error => {
    while (waiters.length) waiters.shift().reject(error)
  }
  function settleResource(work, signal) {
    const timer = setTimeout(() => onUnsafe?.(new Error('会话清理超时。'), signal, true), RESOURCE_CLEANUP_GRACE_MS)
    timer.unref?.()
    const completion = work.finally(() => clearTimeout(timer))
    void trackSourceOperation(signal, completion, undefined, true).catch(error => {
      closed = true
      failWaiters(error)
      onUnsafe?.(error, signal)
    })
    return completion
  }

  function deadline(work, ms, signal) {
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (error, value) => {
        if (settled) return
        settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort)
        error ? reject(error) : resolve(value)
      }
      const abort = () => finish(cancelledError())
      const timer = setTimeout(() => finish(Object.assign(new Error('连接会话操作超时。'), { code: 'ETIMEDOUT' })), ms)
      signal?.addEventListener('abort', abort, { once: true })
      Promise.resolve(work).then(value => finish(undefined, value), error => finish(error))
      if (signal?.aborted) abort()
    })
  }

  function pump() {
    while (!closed && waiters.length && (idle.length || live + creating < size)) {
      const waiter = waiters.shift()
      void take(waiter.signal).then(waiter.resolve, waiter.reject)
    }
  }

  async function retire(conn) {
    const state = tracked.get(conn)
    if (!state) return
    tracked.delete(conn)
    state.detach?.()
    if (state.lost) onResource?.(state.id,'degraded',{category:'operation'},state.epoch)
    else onResource?.(state.id,'retired',undefined,state.epoch)
    const closing = Promise.resolve().then(() => destroy(conn)).then(() => {
      if (state.lost) onResource?.(state.id,'retired',undefined,state.epoch)
      live--
      pump()
    })
    await settleResource(closing, state.signal).catch(() => {})
  }

  function give(conn) {
    if (closed || tracked.get(conn)?.lost) return void retire(conn)
    const state = tracked.get(conn)
    if (state) state.signal = undefined
    idle.push(conn)
    pump()
  }

  async function take(signal) {
    if (closed) throw new Error('连接池已关闭。')
    if (signal?.aborted) throw cancelledError()
    if (idle.length) return idle.pop()
    if (live + creating < size) {
      creating += 1
      const epoch = ++resourceSequence
      const id = 'execution:' + epoch
      let opening
      try { opening = Promise.resolve(create()) }
      catch (error) { creating--; pump(); throw error }
      // An abandoned native create owns its reservation until its connection is destroyed.
      let pending = true
      const releaseOpening = () => { if (pending) { pending = false; creating--; pump() } }
      try {
        const conn = await deadline(opening, connectTimeoutMs, signal)
        if (closed || signal?.aborted) {
          throw closed ? new Error('连接池已关闭。') : cancelledError()
        }
        live += 1
        const state = { lost: false, detach: undefined, id, epoch }
        tracked.set(conn, state)
        onResource?.(state.id,'ready',undefined,state.epoch)
        state.detach = watchConnection?.(conn, () => {
          state.lost = true
          const index = idle.indexOf(conn)
          if (index >= 0) { idle.splice(index, 1); void retire(conn) }
        })
        releaseOpening()
        return conn
      } catch (error) {
        const timedOut = error?.code === 'ETIMEDOUT'
        if (timedOut) onResource?.(id,'degraded',{category:'operation'},epoch)
        const cleanup = opening.then(conn => destroy(conn), () => {}).then(() => {
          if (timedOut) onResource?.(id,'retired',undefined,epoch)
          releaseOpening()
        })
        void settleResource(cleanup, signal).catch(() => {})
        throw error
      }
    }
    return await new Promise((resolve, reject) => {
      const onAbort = () => {
        const index = waiters.indexOf(waiter)
        if (index >= 0) waiters.splice(index, 1)
        reject(cancelledError())
      }
      const waiter = {
        signal,
        resolve: value => {
          signal?.removeEventListener('abort', onAbort)
          if (signal?.aborted) { give(value); reject(cancelledError()); return }
          resolve(value)
        },
        reject: error => {
          signal?.removeEventListener('abort', onAbort)
          reject(error)
        },
      }
      if (signal) {
        if (signal.aborted) return reject(cancelledError())
        signal.addEventListener('abort', onAbort, { once: true })
      }
      waiters.push(waiter)
    })
  }

  return {
    stats() {
      return { live, idle: idle.length, creating, waiting: waiters.length, closed }
    },
    async acquire(schema, signal, purpose = 'read') {
      let last
      for (let attempt = 0; attempt < 2; attempt++) {
        const conn = await take(signal)
        try {
          if (signal?.aborted) throw cancelledError()
          if (tracked.get(conn)?.lost) throw new Error('Connection lost before query preparation')
          await deadline(prepare(conn, schema, purpose), operationTimeoutMs, signal)
          if (tracked.get(conn)?.lost) throw new Error('Connection lost during query preparation')
          const resource=tracked.get(conn);resource.signal=signal
          let done = false, owned = true, cancelling
          const cancelLease = () => {
            if (!owned) return cancelling
            return cancelling ??= Promise.resolve().then(() => cancel?.(conn))
          }
          const abort = () => { void cancelLease()?.catch(() => {}) }
          signal?.addEventListener('abort', abort, {once:true})
          bindSourceResource(signal,resource.id,resource.epoch,cancelLease)
          const detachRequest = () => {
            owned = false
            signal?.removeEventListener('abort', abort)
          }
          const finish = async work => {
            if (done) return
            done = true
            detachRequest()
            try { await cancelling } catch { return retire(conn) }
            await work()
          }
          return {
            connection: conn, resourceId:resource.id, resourceEpoch:resource.epoch, detachRequest,
            async release() {
              await finish(async () => {
                try {
                  if (cancelling) return await retire(conn)
                  await deadline(reset(conn, purpose), operationTimeoutMs)
                  give(conn)
                } catch {
                  await retire(conn)
                }
              })
            },
            async discard() {
              await finish(() => retire(conn))
            },
          }
        } catch (error) {
          await retire(conn)
          last = error
          if (signal?.aborted || error?.cancelled || closed) throw error
        }
      }
      throw last
    },
    async close() {
      closed = true
      failWaiters(new Error('连接池已关闭。'))
      const leftover = idle.splice(0)
      await Promise.allSettled(leftover.map(conn => retire(conn)))
    },
  }
}
