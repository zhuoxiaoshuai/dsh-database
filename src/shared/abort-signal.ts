/**
 * 组合多个取消信号。
 *
 * `AbortSignal.any` 是 Chrome 116 / Node 20.3 才有的静态方法，而浏览器产物按
 * `target: chrome80` 构建（内网仍有旧版 Chromium），旧环境里直接调用会抛
 * `AbortSignal.any is not a function`，把目录读取这条主链路整条打挂。
 * 因此所有需要「多信号取并集」的地方都走这里：有原生实现用原生，没有就手动桥接。
 *
 * 语义与原生一致：任一入参信号取消，返回信号即取消，并透传取消原因；
 * 入参已经取消时立即返回已取消信号。空入参返回一个永不取消的新信号。
 */
export function anySignal(signals: readonly (AbortSignal | undefined | null)[]): AbortSignal {
  const list = liveSignals(signals)
  if (!list.length) return new AbortController().signal
  if (list.length === 1) return list[0]
  const native = (AbortSignal as unknown as { any?: (values: AbortSignal[]) => AbortSignal }).any
  if (typeof native === 'function') return native.call(AbortSignal, list)
  return anySignalFallback(list)
}

/**
 * 不依赖原生 `AbortSignal.any` 的实现，同时供运行时兼容层补 `AbortSignal.any` 使用。
 * 注意不要再回头调用 `anySignal`：一旦兼容层把 `AbortSignal.any` 补成这个函数，
 * 两者互相调用就会死循环。
 */
export function anySignalFallback(signals: readonly (AbortSignal | undefined | null)[]): AbortSignal {
  const list = liveSignals(signals)
  if (!list.length) return new AbortController().signal
  if (list.length === 1) return list[0]
  const controller = new AbortController()
  const listeners: { signal: AbortSignal; handler: () => void }[] = []
  const detach = (): void => { for (const item of listeners.splice(0)) item.signal.removeEventListener('abort', item.handler) }
  for (const signal of list) {
    if (signal.aborted) { controller.abort(signal.reason); break }
    const handler = (): void => { detach(); controller.abort(signal.reason) }
    signal.addEventListener('abort', handler, { once: true })
    listeners.push({ signal, handler })
  }
  // 已经取消（含循环中途发现入参已取消）时不再保留监听，避免长生命周期信号上堆积。
  if (controller.signal.aborted) detach()
  return controller.signal
}

function liveSignals(signals: readonly (AbortSignal | undefined | null)[]): AbortSignal[] {
  const list: AbortSignal[] = []
  for (const signal of signals) if (signal) list.push(signal)
  return list
}

export function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const cleanup = (): void => signal.removeEventListener('abort', onAbort)
    const onAbort = (): void => { cleanup(); reject(signal.reason) }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => { cleanup(); resolve(value) },
      error => { cleanup(); reject(error) },
    )
  })
}
