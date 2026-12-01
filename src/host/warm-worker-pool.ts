import type { Worker } from 'node:worker_threads'

export interface WarmWorkerPoolOptions {
  /** 生产环境开启；测试默认关闭，避免注入的假 worker 被额外创建。 */
  enabled?: boolean
  /** 同时保留的空闲 worker 上限。 */
  maxIdle?: number
  /** 空闲多久后回收，避免长期占内存。 */
  idleMs?: number
  now?: () => number
}

interface IdleWorker {
  url: string
  worker: Worker
  since: number
  timer?: ReturnType<typeof setTimeout>
  exited: boolean
  onExit: () => void
  onError: (error: Error) => void
}

/**
 * 预热 worker 池：只复用「尚未收到初始化消息」的 worker。
 *
 * 连接建立后 worker 内已有会话与凭据状态，不能跨连接复用（会造成会话串用），
 * 因此连接关闭时仍按原逻辑销毁；池的职责是在后台补一个干净实例，
 * 让下一次连接省掉 worker 启动与驱动模块加载的固定成本。
 */
export class WarmWorkerPool {
  readonly #factory: (url: URL) => Worker
  readonly #now: () => number
  readonly #maxIdle: number
  readonly #idleMs: number
  readonly #enabled: boolean
  #idle: IdleWorker[] = []
  #closed = false

  constructor(factory: (url: URL) => Worker, options: WarmWorkerPoolOptions = {}) {
    this.#factory = factory
    this.#now = options.now || Date.now
    this.#maxIdle = Math.max(0, options.maxIdle ?? 2)
    this.#idleMs = Math.max(1_000, options.idleMs ?? 60_000)
    this.#enabled = options.enabled === true
  }

  get enabled(): boolean {
    return this.#enabled && !this.#closed
  }

  /** 空闲实例数，供测试与诊断使用。 */
  get size(): number {
    return this.#idle.length
  }

  /** 取一个干净 worker：优先复用空闲实例，否则新建。 */
  acquire(url: URL): Worker {
    const key = url.href
    for (let index = 0; index < this.#idle.length; index += 1) {
      const item = this.#idle[index]
      if (item.url !== key) continue
      this.#idle.splice(index, 1)
      this.#detach(item)
      if (!item.exited) return item.worker
      index -= 1
    }
    return this.#factory(url)
  }

  /** 连接成功后预置一个空闲实例，供下次连接复用。 */
  warm(url: URL): void {
    if (!this.enabled) return
    const key = url.href
    if (this.#idle.length >= this.#maxIdle) return
    let worker: Worker
    try {
      worker = this.#factory(url)
    } catch {
      // 预热失败不影响正常连接：下一次 acquire 会走同步工厂。
      return
    }
    const item: IdleWorker = {
      url: key,
      worker,
      since: this.#now(),
      exited: false,
      onExit: () => this.#forget(item),
      onError: () => this.#forget(item),
    }
    worker.on('exit', item.onExit)
    worker.on('error', item.onError)
    // 空闲 worker 不应阻止宿主进程退出；真正用时由连接服务持有引用。
    worker.unref?.()
    item.timer = setTimeout(() => this.#expire(item), this.#idleMs)
    item.timer.unref?.()
    this.#idle.push(item)
  }

  async dispose(): Promise<void> {
    this.#closed = true
    const workers = this.#idle.map(item => {
      this.#detach(item)
      return item.worker
    })
    this.#idle = []
    await Promise.allSettled(workers.map(worker => worker.terminate()))
  }

  /** 僵尸/崩溃实例：标记退出并移出池，等待垃圾回收。 */
  #forget(item: IdleWorker): void {
    item.exited = true
    if (item.timer) clearTimeout(item.timer)
    const index = this.#idle.indexOf(item)
    if (index >= 0) this.#idle.splice(index, 1)
  }

  #expire(item: IdleWorker): void {
    const index = this.#idle.indexOf(item)
    if (index < 0) return
    this.#idle.splice(index, 1)
    this.#detach(item)
    void item.worker.terminate().catch(() => {})
  }

  #detach(item: IdleWorker): void {
    if (item.timer) {
      clearTimeout(item.timer)
      item.timer = undefined
    }
    item.worker.off?.('exit', item.onExit)
    item.worker.off?.('error', item.onError)
  }
}
