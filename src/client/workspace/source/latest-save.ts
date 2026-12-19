/** One in-flight save and one replaceable, unsent snapshot. */
export function createLatestSaveScheduler(clock = { now: () => Date.now(), set: (fn: () => void, ms: number) => setTimeout(fn, ms), clear: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer) }) {
  let pending: (() => Promise<void>) | undefined, running: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined, first: number | undefined, due = false, epoch = 0
  const stopTimer = () => { if (timer !== undefined) clock.clear(timer); timer = undefined }
  const pump = (): Promise<void> => {
    if (running) return running
    if (!pending || !due) return Promise.resolve()
    stopTimer()
    const task = pending, owner = epoch
    pending = undefined; first = undefined; due = false
    const work = Promise.resolve().then(() => { if (owner === epoch) return task() })
    running = work.finally(() => {
      if (owner !== epoch) return
      running = undefined
      if (due) void pump().catch(() => {})
    })
    return running
  }
  return {
    get phase() { return running ? "saving" : pending ? "scheduled" : "saved" },
    schedule(task: () => Promise<void>, immediate = false) {
      pending = task; first ??= clock.now()
      stopTimer()
      due = due || immediate || clock.now() - first >= 2000
      if (due) { void pump().catch(() => {}); return }
      timer = clock.set(() => { timer = undefined; due = true; void pump().catch(() => {}) }, Math.min(300, Math.max(0, 2000 - (clock.now() - first))))
    },
    async flush() {
      const owner = epoch
      stopTimer(); due = true
      const flight = running
      if (flight) await flight
      if (owner !== epoch) return
      // A barrier covers the current successor, not an endless stream of later edits.
      if (running) await running
      else if (pending) { due = true; await pump() }
      if (owner !== epoch) return
      if (!pending) due = false
    },
    cancel() { epoch++; stopTimer(); pending = undefined; running = undefined; first = undefined; due = false },
  }
}
