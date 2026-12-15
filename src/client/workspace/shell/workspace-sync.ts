import type { ConnectionStateReceipt, DatabaseWorkspaceSnapshot, WorkspaceBridge } from '../../../shared/workbench.ts'

export type SyncClock = {
  now(): number
  setTimeout(run: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

const defaultClock: SyncClock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export type WorkspaceSyncOptions = {
  bridge: Pick<WorkspaceBridge, 'listWorkspace' | 'connectionState'>
  alive: () => boolean
  mutation: () => number
  applySnapshot: (snapshot: DatabaseWorkspaceSnapshot, mode: 'full' | 'merge', mutation: number) => void
  applyReceipt: (id: string, receipt: ConnectionStateReceipt) => void
  hasOperations: () => boolean
  onError: (error: unknown) => void
  isHidden?: () => boolean
  /** 空闲轮询间隔；返回 undefined 用默认 4s。旧宿主没有 visible 时降频到 10s。 */
  idleMs?: () => number | undefined
  clock?: SyncClock
}

export type WorkspaceSync = {
  start(): void
  stop(): void
  markDirty(): void
  follow(id: string, onDone?: () => void): void
  pollNow(): void
}

const FOLLOW_DELAYS = [250, 500, 1000, 2000] as const
const ERROR_DELAYS = [250, 500, 1000, 2000] as const
const ACTIVE_WINDOW_MS = 5000
const FOLLOW_BUDGET_MS = 8000
const IDLE_MS = 4000
const ACTIVE_MS = 400
const MAX_FOLLOW_ATTEMPTS = 4

/**
 * 连接工作区唯一刷新调度器：空闲 4s、动作后 5s 内 400ms、跟随 250→2000 最多 4 次。
 * 组件只声明“现在脏了/要跟随”，不再各自维护 interval 与重试循环。
 */
export function createWorkspaceSync(options: WorkspaceSyncOptions): WorkspaceSync {
  const clock = options.clock || defaultClock
  let started = false
  let timer: unknown
  let inflight = false
  let pending = false
  let seeded = false
  let lastRevision: number | undefined
  let activeUntil = 0
  let failures = 0
  let following: { id: string; deadline: number; attempt: number; onDone?: () => void } | undefined

  const hidden = () => options.isHidden ? options.isHidden() : typeof document !== 'undefined' && document.hidden
  const idleMs = () => options.idleMs?.() ?? IDLE_MS
  const idleDelay = () => activeUntil > clock.now() || options.hasOperations() ? ACTIVE_MS : idleMs()

  const schedule = (delay: number) => {
    if (timer !== undefined) clock.clearTimeout(timer)
    timer = clock.setTimeout(() => { timer = undefined; void run() }, Math.max(0, delay))
  }

  const stopFollowing = () => {
    const done = following?.onDone
    following = undefined
    done?.()
  }

  const run = async () => {
    if (!started || !options.alive() || inflight) return
    inflight = true
    let next = IDLE_MS
    try {
      next = following ? await followTick() : await workspaceTick()
    } finally {
      inflight = false
      if (!started || !options.alive()) return
      if (pending) { pending = false; schedule(0) } else schedule(next)
    }
  }

  const workspaceTick = async (): Promise<number> => {
    if (hidden()) return IDLE_MS
    const mutation = options.mutation()
    try {
      const snapshot = await options.bridge.listWorkspace?.()
      if (!snapshot || !options.alive()) return IDLE_MS
      failures = 0
      if (seeded && snapshot.revision !== undefined && snapshot.revision === lastRevision) return idleDelay()
      options.applySnapshot(snapshot, seeded ? 'merge' : 'full', mutation)
      seeded = true
      lastRevision = snapshot.revision
      return idleDelay()
    } catch (error) {
      failures += 1
      if (failures <= ERROR_DELAYS.length) return ERROR_DELAYS[failures - 1]
      failures = 0
      options.onError(error)
      return IDLE_MS
    }
  }

  const followTick = async (): Promise<number> => {
    if (!following) return IDLE_MS
    if (!options.bridge.connectionState) { stopFollowing(); return IDLE_MS }
    const state = following
    try {
      const receipt = await options.bridge.connectionState(state.id)
      if (!options.alive()) return IDLE_MS
      options.applyReceipt(state.id, receipt)
      const row = receipt.connection
      const status = row?.lifecycle?.status
      if (row?.live || status === 'succeeded' || status === 'failed' || status === 'cancelled') { stopFollowing(); return IDLE_MS }
    } catch {
      // 跟随失败不重试到无限：按退避继续，预算到点即停。
    }
    state.attempt += 1
    if (state.attempt >= MAX_FOLLOW_ATTEMPTS || clock.now() >= state.deadline) { stopFollowing(); return IDLE_MS }
    return FOLLOW_DELAYS[Math.min(state.attempt, FOLLOW_DELAYS.length - 1)]
  }

  return {
    start() {
      started = true
      seeded = false
      lastRevision = undefined
      failures = 0
      activeUntil = 0
      stopFollowing()
      schedule(0)
    },
    stop() {
      started = false
      if (timer !== undefined) clock.clearTimeout(timer)
      timer = undefined
      stopFollowing()
    },
    markDirty() {
      if (!started) return
      activeUntil = clock.now() + ACTIVE_WINDOW_MS
      if (inflight) { pending = true; return }
      schedule(ACTIVE_MS)
    },
    follow(id: string, onDone?: () => void) {
      if (!started) { onDone?.(); return }
      following = { id, deadline: clock.now() + FOLLOW_BUDGET_MS, attempt: 0, onDone }
      if (inflight) { pending = true; return }
      schedule(FOLLOW_DELAYS[0])
    },
    pollNow() {
      if (!started) return
      if (inflight) { pending = true; return }
      schedule(0)
    },
  }
}
