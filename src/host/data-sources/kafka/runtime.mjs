const offsetMutations = new WeakMap()

/** Serialize offset writes per connection/group/topic; a cancelled waiter leaves the queue immediately. */
export function runKafkaOffsetMutation(runtime, operation, signal, work) {
  if (signal?.aborted) return Promise.reject(Object.assign(new Error('位点调整已取消。'), { effect: 'none' }))
  let queues = offsetMutations.get(runtime)
  if (!queues) { queues = new Map(); offsetMutations.set(runtime, queues) }
  const key = JSON.stringify([operation.groupId, operation.topic])
  let queue = queues.get(key)
  if (!queue) { queue = { tail: null }; queues.set(key, queue) }
  const entry = { previous: queue.tail, state: 'queued' }
  queue.tail = entry
  if (entry.previous) entry.previous.next = entry
  return new Promise((resolve, reject) => {
    entry.finish = (error, result) => {
      if (entry.state !== 'queued' && entry.state !== 'running') return
      entry.state = 'done'
      signal?.removeEventListener('abort', entry.abort)
      if (entry.previous?.state === 'done') {
        if (queue.tail === entry) queues.delete(key)
        queue.tail = entry.previous
      }
      entry.next?.start()
      if (error) reject(error)
      else resolve(result)
    }
    entry.abort = () => {
      if (entry.state !== 'queued') return
      // Unlink before waking the next waiter; no Admin call is started for this request.
      if (entry.previous) entry.previous.next = entry.next
      if (entry.next) entry.next.previous = entry.previous
      else { queue.tail = entry.previous; if (!queue.tail) queues.delete(key) }
      entry.state = 'done'
      signal?.removeEventListener('abort', entry.abort)
      reject(Object.assign(new Error('位点调整已取消。'), { effect: 'none' }))
    }
    signal?.addEventListener('abort', entry.abort, { once: true })
    entry.start = run
    if (!entry.previous || entry.previous.state === 'done') void run()
    async function run() {
      if (entry.state !== 'queued') return
      entry.state = 'running'
      signal?.removeEventListener('abort', entry.abort)
      try { const result = await work(); entry.finish(undefined, result) }
      catch (error) { entry.finish(error) }
    }
  })
}

export const kafkaRuntime = Object.freeze({
  id: 'kafka', requiredResources:Object.freeze(['admin']), workerEntry: 'kafka-worker.mjs', requiresPassword: false, usesCustomCa: input => !!input.tls,
  actions: Object.freeze(['kafka-topics', 'kafka-describe', 'kafka-peek', 'kafka-groups', 'kafka-group', 'kafka-topic-groups', 'kafka-topic-owners', 'kafka-produce',
    'kafka-topic-config', 'kafka-time-offsets', 'kafka-scan', 'kafka-produce-batch', 'kafka-tombstone', 'kafka-create-topic',
    'kafka-create-partitions', 'kafka-delete-topic', 'kafka-create-acls', 'kafka-set-group-offsets']), documentKind: 'command',
  readOnly: action => ['kafka-topics', 'kafka-describe', 'kafka-peek', 'kafka-groups', 'kafka-group',
    'kafka-topic-groups', 'kafka-topic-owners', 'kafka-topic-config', 'kafka-time-offsets', 'kafka-scan'].includes(action),
})
