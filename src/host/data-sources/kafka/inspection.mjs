import { KAFKA_PAGE_CURSOR_MAX, assertKafkaTopic, assertKafkaGroupId } from './command.mjs'
import { KAFKA_READ_DEADLINE_MS } from './read-policy.mjs'
import { describeKafkaGroup, describeKafkaGroupTopic, listKafkaTopics, listKafkaGroups, fetchTopicRanges, fetchKafkaTopicMetadata, readKafkaTransient } from './driver.mjs'
import { visibleGroupIds, unionTopicNames, summarizePartitions, groupTopicRows } from './group.mjs'
import { withKafkaReadScope } from './operation-scope.mjs'
import { kafkaFailureHealth, limitKafkaResult, interrupted } from './result.mjs'

const caches = new WeakMap()
export async function cachedKafkaInspection(runtime, key, refresh, signal, action) {
  if (signal?.aborted) throw new Error('Kafka 读取已取消。')
  let cache = caches.get(runtime)
  if (!cache) { cache = new Map(); caches.set(runtime, cache) }
  const hit = cache.get(key)
  if (!refresh && hit && Date.now() - hit.time < 15000) return structuredClone(hit.value)
  const value = limitKafkaResult(await action())
  if (signal?.aborted) throw new Error('Kafka 读取已取消。')
  if (value.complete !== false && !value.resultTruncated && !value.failed) {
    const bytes = Buffer.byteLength(JSON.stringify(value))
    cache.delete(key)
    if (bytes <= 8 * 1024 * 1024) cache.set(key, { time: Date.now(), bytes, value: structuredClone(value) })
    let total = [...cache.values()].reduce((sum, item) => sum + item.bytes, 0)
    while (cache.size > 100 || total > 8 * 1024 * 1024) {
      const first = cache.keys().next().value; total -= cache.get(first).bytes; cache.delete(first)
    }
  }
  return value
}

const collected = () => new Date().toISOString()

function topicPartsOf(offsets, topic) {
  const entry = (offsets || []).find(item => item.topic === topic)
  const parts = entry?.partitions || []
  return { parts, committed: parts.map(item => ({ partition: item.partition, offset: item.offset, unreadable: !!item.errorCode })),
    errorCount: parts.filter(item => item.errorCode).length }
}

function assignmentOfTopic(group, topic) {
  const rows = [], hosts = new Set()
  for (const member of group?.members || []) {
    const label = member.clientId || member.memberId
    if (member.clientHost) hosts.add(member.clientHost)
    else if (member.clientId) hosts.add(member.clientId)
    for (const partition of member.assignment?.[topic] || []) rows.push({ partition, consumer: label,
      consumerId: member.memberId, clientId: member.clientId, host: member.clientHost })
  }
  return { rows, hosts: [...hosts] }
}
export async function describeKafkaCatalog(runtime, kind, input, signal) {
  return withKafkaReadScope(signal, async read => {
    const page = await read(() => kind === 'topics' ? listKafkaTopics(runtime, input, signal) : listKafkaGroups(runtime, input, signal))
    const metadata = Object.create(null)
    if (!page[kind].length) return { ...page, metadata, collectedAt: collected() }
    try {
      if (kind === 'topics') {
        const response = await read(() => fetchKafkaTopicMetadata(runtime, page.topics, signal))
        for (const topic of response.topics || []) {
          const parts = topic.partitions || [], factors = parts.map(part => part.replicas.length)
          const unknown = !parts.length || parts.some(part => !Array.isArray(part.isr))
          const abnormal = !!topic.errorCode || parts.some(part => part.partitionErrorCode || part.leader < 0 || part.offlineReplicas?.length || (part.isr && part.isr.length < part.replicas.length))
          metadata[topic.name] = { partitionCount: parts.length, replicationFactor: factors.length ? `${Math.min(...factors)}${Math.min(...factors) !== Math.max(...factors) ? `–${Math.max(...factors)}` : ''}` : '-',
            health: abnormal ? '异常' : unknown ? '未知' : '正常' }
        }
      } else {
        const response = await read(() => readKafkaTransient(() => runtime.admin.describeGroups(page.groups), signal))
        for (const group of response.groups || []) metadata[group.groupId] = group.errorCode ? { state: '不可读', members: null }
          : { state: group.state || '未知', members: group.members?.length ?? 0 }
      }
    } catch (error) {
      if (signal?.aborted || kafkaFailureHealth(error) || interrupted(error)) throw error
      return { ...page, metadata, complete: false, warning: '列表指标部分不可读。', collectedAt: collected() }
    }
    return { ...page, metadata, collectedAt: collected() }
  })
}
export async function describeKafkaTopicGroups(runtime, topic, input = {}, signal, deadlineMs = KAFKA_READ_DEADLINE_MS) {
  assertKafkaTopic(topic)
  const raw = String(input.cursor ?? '0')
  if (!/^(0|[1-9]\d*)$/.test(raw) || Number(raw) > KAFKA_PAGE_CURSOR_MAX) throw new Error('页游标无效。')
  const parentSignal = signal, controller = new AbortController(), cancel = () => controller.abort()
  parentSignal?.addEventListener('abort', cancel, { once: true })
  if (parentSignal?.aborted) cancel()
  signal = controller.signal
  try { return await withKafkaReadScope(signal, async read => {
    const response = await read(() => readKafkaTransient(() => runtime.admin.listGroups(), signal))
    const ids = visibleGroupIds((response.groups || []).map(group => group.groupId))
    const start = Number(raw), candidates = ids.slice(start, start + 100)
    // 水位只读一次：组扫描复用同一份末尾位置，避免每组再发 fetchTopicOffsets 放大请求。
    let ranges = null, rangesError = ''
    try { ranges = await read(() => fetchTopicRanges(runtime, topic, signal)) }
    catch (error) {
      if (signal?.aborted || kafkaFailureHealth(error) || interrupted(error)) throw error
      rangesError = String(error instanceof Error ? error.message.split(/\r?\n/, 1)[0] : error || '').slice(0, 120)
    }
    const results = new Array(candidates.length)
    const partitionAcc = new Map()
    let index = 0
    await Promise.all(Array.from({ length: Math.min(4, candidates.length) }, async () => {
      while (index < candidates.length) {
        const slot = index++, groupId = candidates[slot]
        try {
          let group = null, offsets = null
          try { group = await read(() => describeKafkaGroup(runtime, groupId, signal)) }
          catch (error) { if (signal?.aborted || kafkaFailureHealth(error) || interrupted(error)) throw error }
          try { offsets = await read(() => readKafkaTransient(() => runtime.admin.fetchOffsets({ groupId, topics: [] }), signal)) }
          catch (error) { if (signal?.aborted || kafkaFailureHealth(error) || interrupted(error)) throw error }
          const assigned = group?.members.some(member => (member.assignment[topic] || []).length > 0) || false
          const { parts, committed, errorCount } = topicPartsOf(offsets, topic)
          const committedAny = committed.some(item => !item.unreadable && item.offset != null && String(item.offset) !== '-1')
          const { rows: assignment, hosts } = assignmentOfTopic(group, topic)
          const complete = group !== null && group.complete !== false && offsets !== null
            && !(offsets || []).some(item => (item.partitions || []).some(part => part.errorCode))
            && ranges !== null
          if (assigned || committedAny) {
            const detailRows = groupTopicRows({ committed, assignment, ends: ranges, committedKnown: offsets !== null })
            const consumptionComplete = group !== null && group.complete !== false && offsets !== null && ranges !== null && errorCount === 0
            const consumption = { topic, assignedPartitions: new Set(assignment.map(row => row.partition)).size,
              ...summarizePartitions(detailRows, consumptionComplete) }
            for (const row of detailRows) {
              let entry = partitionAcc.get(row.partition)
              if (!entry) { entry = { lag: 0n, lagKnown: false, hosts: new Set() }; partitionAcc.set(row.partition, entry) }
              if (row.lag != null) { try { entry.lag += BigInt(row.lag); entry.lagKnown = true } catch { /* 纯数字由 Host 计算 */ } }
              if (row.host) entry.hosts.add(row.host)
            }
            results[slot] = { complete, association: { groupId, assigned, committed: committedAny, complete, hosts, consumption } }
          } else results[slot] = { complete, association: null }
        } catch (error) {
          if (signal?.aborted || kafkaFailureHealth(error)) throw error
          if (interrupted(error)) break
          results[slot] = { complete: false, association: null }
        }
      }
    }))
    let prefix = 0
    while (prefix < candidates.length && results[prefix]) prefix++
    const next = start + prefix, scanned = results.filter(Boolean).length
    const failed = results.filter(item => item && !item.complete).length
    const complete = next >= ids.length && failed === 0 && prefix === candidates.length && ranges !== null
    const partitionConsumption = Object.fromEntries([...partitionAcc.entries()].sort((left, right) => left[0] - right[0]).map(([partition, entry]) => [
      String(partition), { lag: entry.lagKnown ? entry.lag.toString() : null, hosts: [...entry.hosts] },
    ]))
    return { kind: 'topic-groups', topic, associations: results.filter(Boolean).flatMap(item => item.association ? [item.association] : []),
      partitionConsumption,
      complete, scanned, failed, collectedAt: collected(),
      ...(next < ids.length ? { nextCursor: String(next) } : {}),
      ...(!complete ? { warning: [rangesError ? `无法读取该 Topic 末尾位置（${rangesError}），积压暂不可用。` : '',
        `关联查询尚不完整：本页检查 ${scanned} 个组，${failed} 个组信息不完整；列表变化可能造成重复或遗漏。`].filter(Boolean).join(' ') } : {}) }
  }, deadlineMs) } finally { cancel(); parentSignal?.removeEventListener('abort', cancel) }
}

export async function describeKafkaGroupSummary(runtime, groupId, signal, deadlineMs = KAFKA_READ_DEADLINE_MS) {
  assertKafkaGroupId(groupId)
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal?.addEventListener('abort', cancel, { once: true })
  if (signal?.aborted) cancel()
  try {
    return await withKafkaReadScope(controller.signal, async read => {
      const group = await read(() => describeKafkaGroup(runtime, groupId, controller.signal))
      let offsets = null
      try { offsets = await read(() => readKafkaTransient(() => runtime.admin.fetchOffsets({ groupId, topics: [] }), controller.signal)) }
      catch (error) { if (controller.signal.aborted || kafkaFailureHealth(error) || interrupted(error)) throw error }
      const names = unionTopicNames(group.members.flatMap(member => Object.keys(member.assignment)), (offsets || []).map(item => item.topic))
      const topics = [], partitionLags = [], allRows = []
      let complete = group.complete !== false && offsets !== null, index = 0
      await Promise.all(Array.from({ length: Math.min(4, names.length) }, async () => {
        while (index < names.length) {
          const topic = names[index++]
          const { rows: assignment } = assignmentOfTopic(group, topic)
          const assigned = new Set(assignment.map(row => row.partition)).size
          const { committed, errorCount } = topicPartsOf(offsets, topic)
          let ranges = null
          try { ranges = await read(() => fetchTopicRanges(runtime, topic, controller.signal)) }
          catch (error) {
            if (controller.signal.aborted || kafkaFailureHealth(error)) throw error
          }
          const rows = groupTopicRows({ committed, assignment, ends: ranges, committedKnown: offsets !== null })
          const topicComplete = group.complete !== false && offsets !== null && ranges !== null && errorCount === 0
          const summary = summarizePartitions(rows, topicComplete)
          if (!summary.complete) complete = false
          topics.push({ topic, assignedPartitions: assigned, ...summary })
          for (const row of rows) { partitionLags.push({ topic, partition: row.partition, lag: row.lag }); allRows.push(row) }
        }
      }))
      complete = complete && topics.length === names.length
      // 活跃成员 = 在线且当前持有至少一个分区；分配信息解析失败的成员只计总数，不算活跃。
      const memberCount = group.members.length
      const activeMembers = group.members.filter(member => member.assignmentKnown !== false
        && Object.values(member.assignment || {}).some(parts => parts?.length > 0)).length
      return { kind: 'group-summary', groupId, topics: topics.sort((a, b) => a.topic.localeCompare(b.topic)),
        partitionLags: partitionLags.sort((a, b) => a.topic.localeCompare(b.topic) || a.partition - b.partition),
        topicCount: names.length, memberCount, activeMembers, ...summarizePartitions(allRows, complete), collectedAt: collected(),
        ...(!complete ? { warning: '消费汇总不完整；总 Lag 未知，已知小计不代表全部积压。' } : {}) }
    }, deadlineMs)
  } finally { cancel(); signal?.removeEventListener('abort', cancel) }
}
