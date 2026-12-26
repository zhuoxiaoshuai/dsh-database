// Physical capacity belongs to a slot until its driver confirms close.
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const cancelled = () => Object.assign(new Error('读取已取消。'), { cancelled: true })
export function createRedisClients({ provider, credentials, homeDatabase, maxExtras = 2, report = () => {} }) {
  const current = new Map(), states = new Set(), openings = new Map(), slots = new Set()
  let sequence = 0, closing = false, closingPromise, cleanupFailure
  const resourceId = database => database === homeDatabase ? 'transport' : `db:${database}`
  const live = state => !!state && state.ready && !state.retired && !state.failed && !closing
  const closeState = state => {
    if (state.closed) return state.closed
    state.closed = (async () => {
      try { await provider.driver.close(state.client); slots.delete(state.slot); states.delete(state) }
      catch (error) { state.closeError = error; cleanupFailure ||= error }
    })()
    return state.closed
  }
  const retire = state => {
    if (!state || state.retired) return
    state.retired = true
    if (current.get(state.database) === state) current.delete(state.database)
    report(resourceId(state.database), 'retired', undefined, state.epoch)
    if (!state.leases) void closeState(state)
  }
  const check = signal => { if (closing || signal?.aborted) throw cancelled() }
  const reserveExtra = async (database, signal) => {
    for (;;) {
      check(signal)
      if (cleanupFailure) throw cleanupFailure
      // Reserve synchronously before any native open can yield.
      if (slots.size < maxExtras) { const slot = { database }; slots.add(slot); return slot }
      const idle = [...current.values()].find(state => state.database !== homeDatabase && !state.leases && live(state))
      if (idle) { retire(idle); await closeState(idle) }
      else await delay(10)
    }
  }
  const attach = state => {
    if (!state.client?.on) return
    const lost = () => {
      if (closing || state.retired || state.failed || current.get(state.database) !== state) return
      state.ready = false; state.failed = true
      current.delete(state.database)
      report(resourceId(state.database), 'degraded', { category: 'network' }, state.epoch)
      if (!state.leases) void closeState(state)
    }
    state.client.on('end', lost)
    // 哨兵没有 end/disconnect 事件；主节点客户端错误等价于连接级丢失
    // （socketOptions 已关闭自动重连，哨兵不会自行重建主节点）。
    if (state.client.redisMode === 'sentinel') state.client.on('client-error', event => { if (event?.type === 'MASTER') lost() })
  }
  // Waiters leave independently; only the last departure cancels shared work.
  const waitOpening = (record, signal) => new Promise((resolve, reject) => {
    let done = false
    const finish = (error, value) => {
      if (done) return
      done = true; signal?.removeEventListener('abort', abort); record.waiters--
      if (!record.waiters && !record.settled) record.controller.abort()
      error ? reject(error) : resolve(value)
    }
    const abort = () => finish(cancelled())
    record.waiters++
    signal?.addEventListener('abort', abort, { once: true })
    record.promise.then(value => finish(undefined, value), error => finish(error))
    if (signal?.aborted) abort()
  })
  const ensure = (database, { force = false, prepare, signal } = {}) => {
    if (closing || signal?.aborted) return Promise.reject(cancelled())
    const existing = current.get(database)
    if (!force && live(existing)) return Promise.resolve(existing)
    if (openings.has(database)) {
      const previous = openings.get(database)
      if (previous.controller.signal.aborted) return waitOpening(previous, signal).catch(error => {
        if (closing || signal?.aborted) throw error
        return ensure(database, { force, prepare, signal })
      })
      return waitOpening(previous, signal)
    }
    const record = { controller: new AbortController(), waiters: 0, settled: false, promise: undefined }
    const work = async () => {
      const sharedSignal = record.controller.signal
      let slot, state, epoch
      try {
        check(sharedSignal)
        if (database !== homeDatabase) {
          if (force && existing) {
            retire(existing)
            while (existing.leases) { check(sharedSignal); await delay(10) }
            await closeState(existing)
          }
          slot = await reserveExtra(database, sharedSignal)
        }
        check(sharedSignal)
        epoch = ++sequence
        report(resourceId(database), 'connecting', undefined, epoch)
        const client = await provider.driver.open({ ...credentials, database })
        state = { database, epoch, client, slot, leases: 0, ready: false, retired: false, failed: false }
        states.add(state)
        check(sharedSignal)
        if (prepare) await prepare(client)
        check(sharedSignal)
        state.ready = true; attach(state)
        const previous = current.get(database)
        current.set(database, state)
        report(resourceId(database), 'ready', undefined, epoch)
        if (previous && previous !== state) retire(previous)
        return state
      } catch (error) {
        if (state) await closeState(state)
        else slots.delete(slot)
        if (epoch !== undefined) report(resourceId(database), 'degraded', error, epoch)
        throw error
      }
    }
    record.promise = Promise.resolve().then(work).finally(() => {
      record.settled = true
      if (openings.get(database) === record) openings.delete(database)
    })
    openings.set(database, record)
    return waitOpening(record, signal)
  }
  return {
    resourceId,
    epochFor: database => current.get(database)?.epoch || 0,
    isReady: database => live(current.get(database)),
    initializeHome: prepare => ensure(homeDatabase, { force: true, prepare }),
    repairHome: prepare => ensure(homeDatabase, { force: true, prepare }),
    repair: (database, prepare, signal) => ensure(database, { force: true, prepare, signal }),
    async reconnect(prepare) {
      await ensure(homeDatabase, { force: true, prepare })
      for (const state of [...current.values()]) if (state.database !== homeDatabase) retire(state)
    },
    async acquire(database, signal) {
      for (;;) {
        const state = await ensure(database, { signal })
        check(signal)
        if (!live(state)) continue
        state.leases++
        let released = false
        return { database, resourceId: resourceId(database), epoch: state.epoch, client: state.client,
          release() {
            if (released) return
            released = true; state.leases--
            if (!state.leases && (state.retired || state.failed)) void closeState(state)
          },
        }
      }
    },
    close() {
      if (closingPromise) return closingPromise
      closing = true
      for (const record of openings.values()) record.controller.abort()
      closingPromise = (async () => {
        await Promise.allSettled([...openings.values()].map(record => record.promise))
        for (const state of states) state.retired = true
        await Promise.all([...states].map(closeState))
        if (cleanupFailure) throw cleanupFailure
      })()
      return closingPromise
    },
  }
}
