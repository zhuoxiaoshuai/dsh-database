import { KAFKA_READ_DEADLINE_MS } from './read-policy.mjs'
import { trackSourceOperation,sourceContext,bindSourceResource,currentSourceContext } from '../../source-runtime.mjs'
import kafkaPackage from 'kafkajs'
import { randomUUID } from 'node:crypto'
import { kafkaWorkerConfig } from './connection.mjs'
import { appendKafkaMessage, kafkaNamePage, kafkaFailureHealth, MAX_KAFKA_RESULT_BYTES, interrupted } from './result.mjs'
import { assertKafkaGroupId, assertKafkaTopic, kafkaPeekStart, kafkaBytes } from './command.mjs'
import { groupTopicRows, unionTopicNames, visibleGroupIds } from './group.mjs'
import { createKafkaOperationScope, withKafkaReadScope } from './operation-scope.mjs'
import { runKafkaOffsetMutation } from './runtime.mjs'
import { matchSearchFields } from '../../../shared/search-match.mjs'

const { Kafka, logLevel, AssignerProtocol, ConfigResourceTypes,
  AclResourceTypes, AclOperationTypes, AclPermissionTypes, ResourcePatternTypes } = kafkaPackage

async function readOptionalMetric(read, action) {
  try { return await read(action) }
  catch (error) {
    if (interrupted(error) || kafkaFailureHealth(error)) throw error
    return null
  }
}

function shortError(error) {
  const text = error instanceof Error ? error.message : String(error || '')
  return text.split(/\r?\n/, 1)[0].slice(0, 120)
}

const KAFKA_TRANSIENT_TYPES = new Set(['LEADER_NOT_AVAILABLE', 'NOT_LEADER_FOR_PARTITION', 'REPLICA_NOT_AVAILABLE', 'KAFKA_STORAGE_ERROR'])
const KAFKA_TRANSIENT_CODES = new Set([5, 6, 9, 56])
const KAFKA_RETRY_DELAYS = [100, 250, 500, 1000]

/** KafkaJS 在分区 Leader 选举/副本切换期间会立即抛出协议错误；只读调用允许短重试，写操作不重试。 */
export function isKafkaTransientFailure(error) {
  if (!error || typeof error !== 'object') return false
  if (KAFKA_TRANSIENT_TYPES.has(String(error.type || ''))) return true
  return error.name === 'KafkaJSProtocolError' && KAFKA_TRANSIENT_CODES.has(Number(error.code))
}

function waitForKafkaRetry(ms, signal) {
  return new Promise(resolve => {
    if (signal?.aborted) { resolve(); return }
    let timer
    const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); resolve() }
    timer = setTimeout(finish, ms)
    signal?.addEventListener('abort', finish, { once: true })
  })
}

export function kafkaTransientMessage(error) {
  return error?.type === 'REPLICA_NOT_AVAILABLE' ? 'Topic 分区副本暂不可用，请稍后刷新重试。'
    : error?.type === 'KAFKA_STORAGE_ERROR' ? 'Broker 存储暂时不可用，请稍后刷新重试。'
    : error?.type === 'NOT_LEADER_FOR_PARTITION' ? 'Topic 分区 Leader 已切换，请稍后刷新重试。'
    : 'Topic 分区正在选举 Leader 或暂无可用 Leader，请稍后刷新重试。'
}

function kafkaTransientFailure(error) {
  const next = new Error(kafkaTransientMessage(error), { cause: error })
  next.name = 'KafkaTopicUnavailableError'
  next.type = error?.type
  next.code = error?.code
  next.retriable = true
  return next
}

function kafkaCancelledError() {
  const error = new Error('Kafka 读取已取消。')
  error.name = 'KafkaReadCancelled'
  return error
}

export async function readKafkaTransient(action, signal) {
  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted) throw kafkaCancelledError()
    try { return await action() }
    catch (error) {
      if (signal?.aborted || !isKafkaTransientFailure(error)) throw error
      if (attempt >= KAFKA_RETRY_DELAYS.length) throw kafkaTransientFailure(error)
      await waitForKafkaRetry(KAFKA_RETRY_DELAYS[attempt], signal)
      if (signal?.aborted) throw kafkaCancelledError()
    }
  }
}

export function fetchKafkaTopicMetadata(runtime, topics, signal) {
  return readKafkaTransient(() => runtime.admin.fetchTopicMetadata({ topics }), signal)
}

export function fetchKafkaTopicOffsets(runtime, topic, signal) {
  return readKafkaTransient(() => runtime.admin.fetchTopicOffsets(topic), signal)
}

export function fetchKafkaTopicOffsetsByTimestamp(runtime, topic, timestamp, signal) {
  return readKafkaTransient(() => runtime.admin.fetchTopicOffsetsByTimestamp(topic, timestamp), signal)
}

/** 可降级指标：返回失败原因给调用方区分「提交不可读 / 末尾不可读」，连接类失败仍直接抛出。 */
async function readOptionalReport(read, action) {
  try { return { value: await read(action), error: '' } }
  catch (error) {
    if (interrupted(error) || kafkaFailureHealth(error)) throw error
    return { value: null, error: shortError(error) }
  }
}

// 同一 runtime 上短时复用 Topic 水位读：Topic 消费聚合与消费组汇总会在同一轮里反复读同一个 Topic。
const topicRangeCache = new WeakMap()
const TOPIC_RANGE_TTL_MS = 3000
export async function fetchTopicRanges(runtime, topic, signal) {
  let cache = topicRangeCache.get(runtime)
  if (!cache) { cache = new Map(); topicRangeCache.set(runtime, cache) }
  const hit = cache.get(topic)
  if (hit && Date.now() - hit.time < TOPIC_RANGE_TTL_MS) return structuredClone(hit.value)
  const value = await fetchKafkaTopicOffsets(runtime, topic, signal)
  cache.set(topic, { time: Date.now(), value: structuredClone(value) })
  if (cache.size > 64) { const oldest = cache.keys().next().value; cache.delete(oldest) }
  return value
}

export async function openKafka(config) {
  const kafka = new Kafka({ ...kafkaWorkerConfig(config), logLevel: logLevel.ERROR })
  const admin = kafka.admin()
  try {
    await admin.connect()
    return { kafka, admin, version: 'Kafka' }
  } catch (error) {
    let timer
    try { await Promise.race([admin.disconnect().catch(() => {}), new Promise(done => { timer = setTimeout(done, 1000) })]) }
    finally { clearTimeout(timer) }
    throw error
  }
}

export async function closeKafka(runtime,{adminOnly=false}={}) {
  const settled=await Promise.allSettled([runtime?.admin?.disconnect(),...(adminOnly?[]:[...(runtime?.channels?.values() || [])].map(close=>close()))])
  const failure=settled.find(item=>item.status==='rejected');if(failure)throw failure.reason
}
let nativeSequence=0
function managedChannel(runtime,signal,kind,close) {
  const context=sourceContext(signal),epoch=++nativeSequence,id=kind+':'+epoch
  runtime.channels ||= new Map()
  let closing
  const cleanup=()=>closing ||= trackSourceOperation(signal,Promise.resolve().then(close).then(()=>{runtime.channels.delete(id);context?.report(id,'retired',undefined,epoch)}),id,true)
  runtime.channels.set(id,cleanup)
  context?.report(id,'connecting',undefined,epoch)
  bindSourceResource(signal,id,epoch,cleanup)
  return {id,cleanup,ready:()=>context?.report(id,'ready',undefined,epoch)}
}

function wireHeaders(headers) {
  return headers && Object.fromEntries(Object.entries(headers).map(([name, item]) =>
    [name, Array.isArray(item) ? item.map(part => kafkaBytes(part, `Header ${name}`)) : kafkaBytes(item, `Header ${name}`)]))
}

async function existingTopic(runtime, topic, signal) {
  const metadata = await trackSourceOperation(signal, fetchKafkaTopicMetadata(runtime, [topic], signal), 'admin')
  const found = metadata.topics.find(item => item.name === topic)
  if (!found) throw Object.assign(new Error('Topic 不存在或无权查看。'), { effect: 'none' })
  return found
}

/** A single acknowledged send. No automatic topic creation, replay, or retry after an uncertain receipt. */
export async function produceKafkaMessage(runtime, operation, signal) {
  if (signal?.aborted) throw Object.assign(new Error('发布已取消。'), { effect: 'none' })
  const topic = await existingTopic(runtime, operation.topic, signal)
  if (operation.partition !== undefined && !topic.partitions.some(item => item.partitionId === operation.partition))
    throw Object.assign(new Error('Partition 不存在。'), { effect: 'none' })
  if (signal?.aborted) throw Object.assign(new Error('发布已取消。'), { effect: 'none' })
  const producer = runtime.kafka.producer({ allowAutoTopicCreation: false, retry: { retries: 0 } })
  let connected=false
  const channel=managedChannel(runtime,signal,'producer',()=>producer.disconnect())
  const closeProducer=channel.cleanup
  const abortProducer=()=>{if(connected)void closeProducer().catch(()=>{})}
  signal?.addEventListener('abort',abortProducer,{once:true})
  try {
    await trackSourceOperation(signal,producer.connect(),channel.id)
    channel.ready();connected=true
    if (signal?.aborted) throw Object.assign(new Error('发布已取消。'), { effect: 'none' })
    let response
    try {
      response = await trackSourceOperation(signal,producer.send({ topic: operation.topic, acks: -1, timeout: 10000, messages: [{
        ...(operation.key !== undefined ? { key: kafkaBytes(operation.key, 'Key') } : {}),
        value: operation.kind === 'tombstone' ? null : kafkaBytes(operation.value, 'Value'),
        ...(operation.partition !== undefined ? { partition: operation.partition } : {}),
        ...(operation.headers !== undefined ? { headers: wireHeaders(operation.headers) } : {}),
      }] }),channel.id)
    } catch (error) {
      throw Object.assign(error instanceof Error ? error : new Error('Kafka 发布回执丢失。'), { effect: 'unknown' })
    }
    const acknowledged = response.find(item => item.topicName === operation.topic)
    if (!acknowledged || acknowledged.errorCode) throw Object.assign(new Error('Broker 回执无法确认发布结果。'), { effect: 'unknown' })
    return { kind: 'produce', topic: operation.topic, partition: acknowledged.partition,
      ...(acknowledged.baseOffset && acknowledged.baseOffset !== '-1' ? { baseOffset: acknowledged.baseOffset } : {}),
      valueBytes: operation.kind === 'tombstone' ? 0 : kafkaBytes(operation.value, 'Value').length, acknowledged: true, elapsedMs: 0,
      ...(operation.replayFrom ? { replayFrom: operation.replayFrom } : {}) }
  } catch (error) {
    if (error && typeof error === 'object' && !('effect' in error)) Object.assign(error, { effect: 'none' })
    throw error
  } finally {
    signal?.removeEventListener('abort',abortProducer)
    await closeProducer().catch(()=>{})
  }
}

export async function produceKafkaBatch(runtime, operation, signal, onReceipt) {
  const receipts = []
  for (let index = 0; index < operation.messages.length; index++) {
    if (signal?.aborted) return { kind: 'produce-batch', topic: operation.topic, receipts, failedIndex: index,
      notSent: operation.messages.length - index, status: 'cancelled', message: '剩余消息未发送。' }
    onReceipt?.({ kind: 'produce-batch', topic: operation.topic, receipts: [...receipts], failedIndex: index,
      notSent: operation.messages.length - index - 1, status: 'unknown' })
    try {
      const receipt = await produceKafkaMessage(runtime, { kind: 'produce', topic: operation.topic, ...operation.messages[index] }, signal)
      receipts.push({ index, partition: receipt.partition, ...(receipt.baseOffset ? { baseOffset: receipt.baseOffset } : {}),
        valueBytes: receipt.valueBytes, acknowledged: true })
      onReceipt?.({ kind: 'produce-batch', topic: operation.topic, receipts: [...receipts], notSent: operation.messages.length - index - 1 })
    } catch (error) {
      return { kind: 'produce-batch', topic: operation.topic, receipts, failedIndex: index,
        notSent: operation.messages.length - index - 1, status: error?.effect === 'unknown' ? 'unknown' : signal?.aborted ? 'cancelled' : 'failed',
        message: error?.effect === 'unknown' ? '当前条结果未知；核对后再决定是否重发。' : '当前条未确认发布；后续条目未发送。' }
    }
  }
  return { kind: 'produce-batch', topic: operation.topic, receipts, notSent: 0, status: 'succeeded' }
}

export async function describeKafkaTopicConfig(runtime, topic, signal) {
  return withKafkaReadScope(signal, async read => {
    await read(() => existingTopic(runtime, topic, signal))
    const response = await read(() => readKafkaTransient(() => runtime.admin.describeConfigs({ includeSynonyms: false,
      resources: [{ type: ConfigResourceTypes.TOPIC, name: topic,
        configNames: ['cleanup.policy', 'retention.ms', 'delete.retention.ms', 'min.insync.replicas', 'segment.bytes'] }] }), signal))
    const resource = response.resources?.find(item => item.resourceName === topic)
    if (!resource || resource.errorCode) throw new Error('Topic 配置不可读。')
    return { kind: 'topic-config', topic, configs: Object.fromEntries((resource.configEntries || [])
      .filter(item => !item.isSensitive).map(item => [item.configName, { value: item.configValue, isDefault: !!item.isDefault }])), elapsedMs: 0 }
  })
}

export async function kafkaTimeOffsets(runtime, operation, signal) {
  return withKafkaReadScope(signal, async read => {
    await read(() => existingTopic(runtime, operation.topic))
    const [positions, ranges] = await Promise.all([
      read(() => fetchKafkaTopicOffsetsByTimestamp(runtime, operation.topic, operation.timestamp, signal)),
      read(() => fetchKafkaTopicOffsets(runtime, operation.topic, signal)),
    ])
    return { kind: 'time-offsets', topic: operation.topic, timestamp: operation.timestamp,
      partitions: ranges.map(range => { const found = positions.find(item => item.partition === range.partition)
        return { partition: range.partition, low: String(range.low), high: String(range.high),
          offset: String(found?.offset ?? '-1') === '-1' ? String(range.high) : String(found.offset),
          noLaterMessage: String(found?.offset ?? '-1') === '-1' } }), elapsedMs: 0 }
  })
}

function encodedBytes(value) {
  if (!value || value.kind === 'null' || value.truncated) return null
  return value.kind === 'text' ? Buffer.from(value.text || '', 'utf8') : Buffer.from(value.base64 || '', 'base64')
}

export async function scanKafkaMessages(runtime, operation, signal) {
  const started = Date.now()
  const positions = operation.timestamp !== undefined
    ? await kafkaTimeOffsets(runtime, { kind: 'time-offsets', topic: operation.topic, timestamp: operation.timestamp }, signal) : null
  const starts = Object.fromEntries(operation.partitions.map(partition => [partition,
    operation.offsets?.[partition] ?? positions?.partitions.find(item => item.partition === partition)?.offset]))
  if (Object.values(starts).some(item => item === undefined)) throw new Error('扫描分区不存在。')
  const wantedKey = operation.key === undefined ? null : kafkaBytes(operation.key, '搜索 Key')
  const wantedHeader = operation.header === undefined ? null : kafkaBytes(operation.header.value, '搜索 Header')
  const matches = [], nextOffsets = { ...starts }, ranges = []
  let inspected = 0, matchBytes = 0, complete = true, reason = ''
  for (const partition of operation.partitions) {
    const remainingMs = KAFKA_READ_DEADLINE_MS - (Date.now() - started)
    if (signal?.aborted || remainingMs <= 0 || inspected >= 200 || matches.length >= 50) { complete = false; reason = signal?.aborted ? 'cancelled' : remainingMs <= 0 ? 'deadline' : 'limit'; break }
    const peek = await peekKafkaPartition(runtime, { kind: 'peek', topic: operation.topic, partition,
      from: 'offset', offset: starts[partition], limit: Math.min(200 - inspected, 200) }, signal, remainingMs)
    let stopped = false
    for (const message of peek.messages) {
      inspected += 1
      nextOffsets[partition] = (BigInt(message.offset) + 1n).toString()
      if (wantedKey && !encodedBytes(message.key)?.equals(wantedKey)) continue
      if (wantedHeader) {
        const header = message.headers?.[operation.header.name]
        const parts = Array.isArray(header) ? header : header ? [header] : []
        if (!parts.some(part => encodedBytes(part)?.equals(wantedHeader))) continue
      }
      const match = { ...message, partition }
      const bytes = Buffer.byteLength(JSON.stringify(match), 'utf8')
      if (matchBytes + bytes > MAX_KAFKA_RESULT_BYTES - 32768) {
        nextOffsets[partition] = message.offset
        stopped = true; reason = 'bytes'; break
      }
      matches.push(match); matchBytes += bytes
      if (matches.length >= 50) { stopped = true; reason = 'limit'; break }
    }
    if (!peek.messages.length && peek.complete) nextOffsets[partition] = peek.high
    ranges.push({ partition, low: peek.low, high: peek.high, complete: peek.complete && !stopped,
      reason: stopped ? reason : peek.reason })
    if (stopped || !peek.complete) { complete = false; reason ||= peek.reason || 'limit'; break }
  }
  if (ranges.length < operation.partitions.length) complete = false
  matches.sort((a, b) => Number(a.timestamp) - Number(b.timestamp) || a.partition - b.partition || (BigInt(a.offset) < BigInt(b.offset) ? -1 : 1))
  return { kind: 'scan', topic: operation.topic, partitions: operation.partitions, messages: matches,
    inspected, nextOffsets, ranges, complete, reason, ...(operation.key !== undefined ? { key: operation.key } : {}),
    ...(operation.header !== undefined ? { header: operation.header } : {}), elapsedMs: Date.now() - started }
}

export async function produceKafkaTombstone(runtime, operation, signal) {
  const config = await describeKafkaTopicConfig(runtime, operation.topic, signal)
  if (!String(config.configs['cleanup.policy']?.value || '').split(',').includes('compact'))
    throw Object.assign(new Error('Topic 未启用日志压缩，不能发布墓碑。'), { effect: 'none' })
  const receipt = await produceKafkaMessage(runtime, operation, signal)
  return { ...receipt, kind: 'tombstone' }
}

export async function createKafkaTopic(runtime, operation, signal) {
  if (signal?.aborted) throw Object.assign(new Error('创建已取消。'), { effect: 'none' })
  const cluster = await readKafkaTransient(() => runtime.admin.describeCluster(), signal)
  if (operation.replicationFactor > (cluster.brokers || []).length) throw Object.assign(new Error('复制因子超过 Broker 数量。'), { effect: 'none' })
  const config = { topic: operation.topic, numPartitions: operation.partitions, replicationFactor: operation.replicationFactor,
    configEntries: [{ name: 'cleanup.policy', value: operation.cleanupPolicy }] }
  const validate = await readKafkaTransient(() => runtime.admin.createTopics({ validateOnly: true, waitForLeaders: false, topics: [config] }), signal)
  if (validate === false) throw Object.assign(new Error('Topic 已存在。'), { effect: 'none' })
  if (signal?.aborted) throw Object.assign(new Error('创建已取消。'), { effect: 'none' })
  let created
  try { created = await runtime.admin.createTopics({ waitForLeaders: true, topics: [config] }) }
  catch (error) { throw Object.assign(error, { effect: 'unknown' }) }
  if (created === false) throw Object.assign(new Error('Topic 已存在，创建结果需要核对。'), { effect: 'unknown' })
  let metadata
  try { metadata = await existingTopic(runtime, operation.topic, signal) } catch { throw Object.assign(new Error('Topic 创建回执已收到，但元数据暂不可读。'), { effect: 'unknown' }) }
  return { kind: 'create-topic', topic: operation.topic, partitionCount: metadata.partitions.length,
    replicationFactor: operation.replicationFactor, cleanupPolicy: operation.cleanupPolicy, acknowledged: true }
}

export async function createKafkaPartitions(runtime, operation, signal) {
  assertKafkaTopic(operation.topic)
  if (signal?.aborted) throw Object.assign(new Error('扩容已取消。'), { effect: 'none' })
  const topic = await existingTopic(runtime, operation.topic, signal)
  const current = topic.partitions.length
  if (operation.partitions <= current) throw Object.assign(new Error(`目标分区数必须大于当前分区数 ${current}。`), { effect: 'none' })
  let createdPartitions
  try { createdPartitions = await runtime.admin.createPartitions({ topicPartitions: [{ topic: operation.topic, count: operation.partitions }] }) }
  catch (error) { throw Object.assign(error, { effect: 'unknown' }) }
  if (createdPartitions === false) throw Object.assign(new Error('扩容请求未获确认，请核验实际分区数。'), { effect: 'unknown' })
  let after
  try { after = await existingTopic(runtime, operation.topic, signal) }
  catch { throw Object.assign(new Error('扩容请求已派发，但分区数回读失败，请核验。'), { effect: 'unknown' }) }
  if (after.partitions.length !== operation.partitions) throw Object.assign(new Error('扩容请求已派发，但实际分区数与目标不一致，请核验。'), { effect: 'unknown' })
  return { kind: 'create-partitions', topic: operation.topic, before: current,
    partitionCount: after.partitions.length, acknowledged: true }
}

export async function deleteKafkaTopic(runtime, operation, signal) {
  assertKafkaTopic(operation.topic)
  if (signal?.aborted) throw Object.assign(new Error('删除已取消。'), { effect: 'none' })
  await existingTopic(runtime, operation.topic, signal)
  if (signal?.aborted) throw Object.assign(new Error('删除已取消。'), { effect: 'none' })
  try { await runtime.admin.deleteTopics({ topics: [operation.topic] }) }
  catch (error) { throw Object.assign(error, { effect: 'unknown' }) }
  let metadata
  try { metadata = await trackSourceOperation(signal, runtime.admin.fetchTopicMetadata({ topics: [operation.topic] }), 'admin') }
  catch { throw Object.assign(new Error('删除请求已派发，但 Topic 元数据回读失败，请核验。'), { effect: 'unknown' }) }
  if (metadata.topics.some(item => item.name === operation.topic)) throw Object.assign(new Error('删除请求已派发，但 Topic 仍可读；可能尚未完成或被重建，请核验。'), { effect: 'unknown' })
  return { kind: 'delete-topic', topic: operation.topic, acknowledged: true }
}

const KAFKA_ACL_OPERATIONS = { read: 'READ', write: 'WRITE', describe: 'DESCRIBE', alter: 'ALTER', delete: 'DELETE', all: 'ALL' }

export async function createKafkaAcls(runtime, operation, signal) {
  assertKafkaTopic(operation.topic)
  if (signal?.aborted) throw Object.assign(new Error('ACL 创建已取消。'), { effect: 'none' })
  const acl = (operation.operations || []).map(name => ({
    resourceType: AclResourceTypes.TOPIC,
    resourceName: operation.topic,
    resourcePatternType: ResourcePatternTypes.LITERAL,
    principal: operation.principal,
    host: operation.host || '*',
    operation: AclOperationTypes[KAFKA_ACL_OPERATIONS[name]],
    permissionType: operation.permission === 'deny' ? AclPermissionTypes.DENY : AclPermissionTypes.ALLOW,
  }))
  try { await runtime.admin.createAcls({ acl }) }
  catch (error) { throw Object.assign(error, { effect: 'unknown' }) }
  return { kind: 'create-acls', topic: operation.topic, principal: operation.principal,
    host: operation.host || '*', operations: operation.operations, permission: operation.permission || 'allow', acknowledged: true }
}

export function setKafkaGroupOffsets(runtime, operation, signal) {
  return runKafkaOffsetMutation(runtime, operation, signal, () => mutateKafkaGroupOffsets(runtime, operation, signal))
}

async function mutateKafkaGroupOffsets(runtime, operation, signal) {
  // KafkaJS Admin calls cannot be interrupted; keep native capacity until every dispatched call settles.
  const native = work => trackSourceOperation(signal, work, currentSourceContext(signal)?.resourceId)
  const checkCancelled = () => { if (signal?.aborted) throw Object.assign(new Error('位点调整已取消。'), { effect: 'none' }) }
  const emptyGroup = described => {
    const group = described.groups?.find(item => item.groupId === operation.groupId)
    if (!group || group.errorCode || (group.members || []).length || !['Empty', 'Dead'].includes(String(group.state)))
      throw Object.assign(new Error('消费组不存在或仍有运行成员。'), { effect: 'none' })
  }
  const committedRows = committed => committed.find(item => item.topic === operation.topic)?.partitions || []
  const checkExpected = rows => {
    const current = Object.fromEntries(rows.map(item => [item.partition, String(item.offset) === '-1' ? null : String(item.offset)]))
    for (const [id, expected] of Object.entries(operation.expected)) {
      if ((current[id] ?? null) !== expected) throw Object.assign(new Error(`分区 ${id} 的已提交位置已变化。`), { effect: 'none' })
    }
  }
  checkCancelled()
  emptyGroup(await native(readKafkaTransient(() => runtime.admin.describeGroups([operation.groupId]), signal)))
  checkCancelled()
  const committed = await native(readKafkaTransient(() => runtime.admin.fetchOffsets({ groupId: operation.groupId, topics: [operation.topic], resolveOffsets: false }), signal))
  checkCancelled()
  checkExpected(committedRows(committed))
  const ranges = await native(fetchKafkaTopicOffsets(runtime, operation.topic, signal))
  checkCancelled()
  const times = operation.timestamp === undefined ? null : await native(fetchKafkaTopicOffsetsByTimestamp(runtime, operation.topic, operation.timestamp, signal))
  checkCancelled()
  const targets = {}
  for (const [id, expected] of Object.entries(operation.expected)) {
    const partition = Number(id)
    const range = ranges.find(item => item.partition === partition)
    if (!range) throw Object.assign(new Error(`分区 ${id} 不存在。`), { effect: 'none' })
    const timed = times?.find(item => item.partition === partition)
    const target = operation.offsets?.[id] ?? (String(timed?.offset ?? '-1') === '-1' ? String(range.high) : String(timed.offset))
    if (BigInt(target) < BigInt(range.low) || BigInt(target) > BigInt(range.high)) throw Object.assign(new Error(`分区 ${id} 的目标位置超出保留范围。`), { effect: 'none' })
    targets[id] = target
  }
  // Revalidate immediately before dispatch: both an active member and a stale expected offset block the write.
  emptyGroup(await native(readKafkaTransient(() => runtime.admin.describeGroups([operation.groupId]), signal)))
  checkCancelled()
  const rechecked = await native(readKafkaTransient(() => runtime.admin.fetchOffsets({ groupId: operation.groupId, topics: [operation.topic], resolveOffsets: false }), signal))
  checkExpected(committedRows(rechecked))
  checkCancelled()
  try { await native(runtime.admin.setOffsets({ groupId: operation.groupId, topic: operation.topic,
    partitions: Object.entries(targets).map(([partition, offset]) => ({ partition: Number(partition), offset })) })) }
  catch (error) { throw Object.assign(error, { effect: 'unknown' }) }
  // Once dispatched, cancellation never causes a retry; settle the native write and read back its result.
  let after
  try { after = await native(runtime.admin.fetchOffsets({ groupId: operation.groupId, topics: [operation.topic], resolveOffsets: false })) }
  catch { throw Object.assign(new Error('位点写入已派发，回读失败。'), { effect: 'unknown' }) }
  const changed = committedRows(after)
  if (Object.entries(targets).some(([id, target]) => String(changed.find(item => item.partition === Number(id))?.offset) !== target))
    throw Object.assign(new Error('位点回读与目标不一致，请核验。'), { effect: 'unknown' })
  return { kind: 'set-group-offsets', groupId: operation.groupId, topic: operation.topic, before: operation.expected,
    after: targets, timestamp: operation.timestamp, acknowledged: true }
}

export async function listKafkaTopics(runtime, input = {}, signal) {
  return withKafkaReadScope(signal, async read => {
  const topics = (await read(() => readKafkaTransient(() => runtime.admin.listTopics(), signal))).sort()
  const search = typeof input.search === 'string' ? input.search.trim().slice(0, 256) : ''
  const filtered = search ? topics.filter(topic => matchSearchFields(search, [topic]).matched) : topics
  return kafkaNamePage(filtered, input.cursor, 'topics', { kind: 'topics', ...(search ? { search: search.toLocaleLowerCase() } : {}) })
  })
}

export async function describeKafkaTopic(runtime, topic, signal) {
  assertKafkaTopic(topic)
  return withKafkaReadScope(signal, async read => {
  const found = await read(() => existingTopic(runtime, topic, signal))
  const offsets = await readOptionalMetric(read, () => fetchKafkaTopicOffsets(runtime, topic, signal))
  return { kind: 'describe', topic, partitions: found.partitions.map(item => {
    const range = offsets?.find(offset => offset.partition === item.partitionId)
    const health = item.partitionErrorCode ? '分区错误' : item.leader < 0 ? '无 Leader'
      : item.offlineReplicas?.length ? '副本离线' : !Array.isArray(item.isr) ? '未知'
      : item.isr.length < item.replicas.length ? '副本未同步' : '正常'
    return { partition: item.partitionId, leader: item.leader, replicas: item.replicas,
      isr: item.isr, offlineReplicas: item.offlineReplicas, errorCode: item.partitionErrorCode, health,
      low: String(range?.low ?? ''), high: String(range?.high ?? '') }
  }).sort((left, right) => left.partition - right.partition), complete: offsets !== null, ...(offsets === null ? { warning: '分区 Offset 不可读，仍展示可用的元数据；Earliest / End 未知。' } : {}), collectedAt: new Date().toISOString(), elapsedMs: 0 }
  })
}

export async function peekKafkaPartition(runtime, operation, signal, deadlineMs = KAFKA_READ_DEADLINE_MS, onGroupCreated) {
  const scope = createKafkaOperationScope(signal, deadlineMs)
  let offsets
  try {
    if (scope.reason) throw new Error('读取已取消。')
    offsets = await scope.race(trackSourceOperation(signal, fetchKafkaTopicOffsets(runtime, operation.topic, signal), 'admin'))
    if (scope.reason) throw new Error(scope.reason === 'deadline' ? 'Kafka 读取超过截止时间。' : '读取已取消。')
  } catch (error) { scope.dispose(); throw error }
  const range = offsets.find(item => item.partition === operation.partition)
  if (!range) { scope.dispose(); throw new Error('分区不存在或无权读取。') }
  const low = String(range.low), high = String(range.high)
  let start
  try { start = kafkaPeekStart(operation, low, high) } catch (error) { scope.dispose(); throw error }
  const result = { kind: 'peek', topic: operation.topic, partition: operation.partition, low, high, start,
    messages: [], bytes: 0, complete: false, reason: '', elapsedMs: 0 }
  if (BigInt(start) >= BigInt(high)) { result.complete = true; result.reason = 'high'; result.elapsedMs = scope.elapsedMs; scope.dispose(); return result }
  const groupId = `dsh-peek-${randomUUID()}`
  onGroupCreated?.(groupId)
  let consumer, removeCrash
  try {
    consumer = runtime.kafka.consumer({ groupId, allowAutoTopicCreation: false, maxWaitTimeInMs: 1000,
      retry: { retries: 0, restartOnFailure: async () => false } })
    removeCrash = typeof consumer.on === 'function' ? consumer.on(consumer.events.CRASH, () => scope.settle('error')) : () => {}
  } catch (error) { scope.dispose(); throw error }
  const channel=managedChannel(runtime,signal,'consumer',async()=>{await consumer.stop();await consumer.disconnect()})
  let started = false
  let ready = false
  try {
    if (scope.reason) return result
    await scope.race(trackSourceOperation(signal,consumer.connect(),channel.id))
    if (scope.reason) return result
    await scope.race(consumer.subscribe({ topic: operation.topic, fromBeginning: false }))
    if (scope.reason) return result
    await scope.race(consumer.run({ autoCommit: false, eachMessage: async ({ topic, partition, message }) => {
      if (!started || scope.reason || signal?.aborted || topic !== operation.topic || partition !== operation.partition) return
      const offset = BigInt(message.offset)
      if (offset < BigInt(start)) return
      // A visible record beyond the captured high proves the ordered scan crossed our range.
      if (offset >= BigInt(high)) { scope.settle('high'); return }
      if (result.messages.some(item => item.offset === String(message.offset))) return
      if (!appendKafkaMessage(result, message)) { scope.settle('bytes'); return }
      if (offset + 1n >= BigInt(high)) scope.settle('high')
      else if (result.messages.length >= operation.limit) scope.settle('limit')
    } }))
    if (scope.reason) return result
    ready = true;channel.ready()
    consumer.seek({ topic: operation.topic, partition: operation.partition, offset: start })
    started = true
    if (signal?.aborted) scope.settle('cancelled')
    await scope.done
    result.reason = scope.reason
    result.complete = scope.reason === 'high'
    if (scope.reason === 'limit' && result.messages.length < operation.limit) result.reason = 'deadline'
    return result
  } catch (error) {
    if (!result.messages.length) throw error
    scope.settle('error')
    result.reason = scope.reason
    return result
  } finally {
    removeCrash()
    result.reason ||= scope.reason
    result.elapsedMs = scope.elapsedMs
    scope.dispose()
    // Stop outside eachMessage: KafkaJS may wait for that callback during shutdown.
    const cleanupStarted = Date.now()
    const closeWithin = async work => {
      let timer
      const remaining = 1000 - (Date.now() - cleanupStarted)
      if (remaining <= 0) throw new Error('Kafka Consumer 清理超时。')
      try { return await Promise.race([trackSourceOperation(signal,work(),channel.id,true), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Kafka Consumer 清理超时。')), remaining) })]) }
      finally { clearTimeout(timer) }
    }
    let cleanupError
    try { await closeWithin(channel.cleanup) } catch (error) { cleanupError = error }
    if (!cleanupError) {
      let timer
      try {
        await Promise.race([
          trackSourceOperation(signal, runtime.admin.deleteGroups({ groupIds: [groupId] }), channel.id),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Kafka 临时消费组删除超时。')), Math.max(1, 1000 - (Date.now() - cleanupStarted))) }),
        ])
      } catch {
        result.cleanupWarning = `临时消费组 ${groupId} 删除失败，Broker 可能遗留空组，请检查 DELETE 权限并手工清理。`
      } finally { clearTimeout(timer) }
    }

    if (cleanupError || (!ready && (scope.reason === 'deadline' || scope.reason === 'cancelled'))) {
      const failure = new Error('Kafka Consumer 未能关闭，连接需要重新建立。')
      failure.recycleWorker = true
      throw failure
    }
  }
}

function assignmentOf(buffer) {
  if (!buffer || buffer.length === 0) return {}
  try {
    const decoded = AssignerProtocol.MemberAssignment.decode(buffer)
    const assignment = decoded?.assignment || {}
    const topics = {}
    for (const [topic, partitions] of Object.entries(assignment)) {
      topics[topic] = (partitions || []).filter(id => Number.isSafeInteger(id) && id >= 0 && id <= 2147483647)
        .sort((left, right) => left - right)
    }
    return topics
  } catch {
    return null
  }
}

function memberView(member) {
  const assignment = assignmentOf(member.memberAssignment)
  return {
    memberId: String(member.memberId || ''),
    clientId: String(member.clientId || ''),
    clientHost: String(member.clientHost || ''),
    assignment: assignment || {}, assignmentKnown: assignment !== null,
  }
}

export async function listKafkaGroups(runtime, input = {}, signal) {
  return withKafkaReadScope(signal, async read => {
  const listed = await read(() => readKafkaTransient(() => runtime.admin.listGroups(), signal))
  const ids = visibleGroupIds((listed.groups || []).map(group => group.groupId))
  const search = typeof input.search === 'string' ? input.search.trim().slice(0, 256) : ''
  const filtered = search ? ids.filter(id => matchSearchFields(search, [id]).matched) : ids
  return kafkaNamePage(filtered, input.cursor, 'groups', { kind: 'groups', ...(search ? { search: search.toLocaleLowerCase() } : {}) })
  })
}

async function readGroup(runtime, groupId, read, signal) {
  assertKafkaGroupId(groupId)
  const described = await read(() => readKafkaTransient(() => runtime.admin.describeGroups([groupId]), signal))
  const group = (described.groups || []).find(item => item.groupId === groupId)
  if (!group) throw new Error('消费组不存在或无权查看。')
  if (group.errorCode) throw new Error(`消费组不可读（${group.errorCode}）。`)
  const members = (group.members || []).map(memberView)
  return {
    kind: 'group', groupId, state: String(group.state || ''), protocol: String(group.protocol || ''),
    protocolType: String(group.protocolType || ''), members, complete: members.every(member => member.assignmentKnown),
    collectedAt: new Date().toISOString(), elapsedMs: 0,
    ...(members.some(member => !member.assignmentKnown) ? { warning: '部分成员分配信息无法解析，关联关系不完整。' } : {}),
  }
}

export async function describeKafkaGroup(runtime, groupId, signal) {
  return withKafkaReadScope(signal, read => readGroup(runtime, groupId, read, signal))
}

export async function listKafkaGroupTopics(runtime, groupId, input = {}, signal) {
  return withKafkaReadScope(signal, async read => {
  const described = await readGroup(runtime, groupId, read, signal)
  // Empty topics is encoded as a null OffsetFetch list, so this returns committed topics without reading end offsets.
  const committed = await readOptionalMetric(read, () => readKafkaTransient(() => runtime.admin.fetchOffsets({ groupId, topics: [] }), signal))
  const assigned = described.members.flatMap(member => Object.keys(member.assignment))
  const committedNames = (committed || []).map(item => item.topic)
  return kafkaNamePage(unionTopicNames(assigned, committedNames), input.cursor, 'topics', { kind: 'group-topics', groupId,
    complete: described.complete && committed !== null,
    warning: [described.warning, committed === null ? '历史提交位置不可读，仅展示已确认的分配 Topic。' : ''].filter(Boolean).join(' '), collectedAt: new Date().toISOString() })
  })
}

export async function describeKafkaGroupTopic(runtime, groupId, topic, signal) {
  assertKafkaTopic(topic)
  return withKafkaReadScope(signal, async read => {
  const described = await readGroup(runtime, groupId, read, signal)
  const committedResult = await readOptionalReport(read, () => readKafkaTransient(() => runtime.admin.fetchOffsets({ groupId, topics: [topic] }), signal))
  const committed = committedResult.value
  // 某些 Broker/ACL 只允许不带 topic 过滤查 OffsetFetch；定向读失败时退回一次全量提交读，避免已提交位点整列丢失。
  const fallback = committed === null
    ? await readOptionalReport(read, () => readKafkaTransient(() => runtime.admin.fetchOffsets({ groupId, topics: [] }), signal))
    : null
  const offsets = committed ?? fallback?.value ?? null
  const committedError = committed !== null ? '' : (fallback?.error || committedResult.error)
  const rangesResult = await readOptionalReport(read, () => fetchTopicRanges(runtime, topic, signal))
  const ranges = rangesResult.value
  const ends = ranges === null ? null : (ranges || []).map(range => ({ partition: range.partition, high: range.high, low: range.low }))
  const topicOffsets = (offsets || []).find(item => item.topic === topic)
  const partitionParts = topicOffsets?.partitions || []
  const partitionErrors = partitionParts.filter(item => item.errorCode)
  const assignment = []
  for (const member of described.members) {
    const label = member.clientId || member.memberId
    for (const partition of member.assignment[topic] || []) assignment.push({ partition, consumer: label,
      consumerId: member.memberId, clientId: member.clientId, host: member.clientHost })
  }
  const rows = groupTopicRows({
    committed: partitionParts.map(item => ({ partition: item.partition, offset: item.offset, unreadable: !!item.errorCode })),
    assignment, ends, committedKnown: offsets !== null,
  })
  const complete = described.complete && offsets !== null && ends !== null && rows.every(row => row.lag !== null)
    && partitionErrors.length === 0
  return {
    kind: 'group-topic', groupId, topic, state: described.state,
    partitions: rows,
    committedReadable: offsets !== null,
    endsReadable: ends !== null,
    ...(committedError ? { committedError } : {}),
    ...(rangesResult.error ? { endsError: rangesResult.error } : {}),
    ...(partitionErrors.length ? { partitionErrors: partitionErrors.length } : {}),
    complete,
    collectedAt: new Date().toISOString(), elapsedMs: 0,
    ...(!complete ? { warning: [described.warning,
      offsets === null ? `提交位置不可读${committedError ? `（${committedError}）` : ''}，仍展示可用的分配及末尾位置。` : '',
      ends === null ? `无法读取分区末尾位置${rangesResult.error ? `（${rangesResult.error}）` : ''}，末尾位置和积压量暂未知。` : '',
      partitionErrors.length ? `${partitionErrors.length} 个分区的提交位点不可读，积压量未知。` : ''].filter(Boolean).join(' ') } : {}),
  }
  })
}

const KAFKA_OWNER_GROUP_LIMIT = 400

/**
 * 该 Topic 各分区当前由哪些消费实例持有。
 * 只做 listGroups + describeGroups（不取 offset），4 并发分批，避免逐组 group-topic 的 N+1。
 */
export async function describeKafkaTopicOwners(runtime, topic, signal) {
  assertKafkaTopic(topic)
  return withKafkaReadScope(signal, async read => {
    const listed = await read(() => readKafkaTransient(() => runtime.admin.listGroups(), signal))
    const ids = visibleGroupIds((listed.groups || []).map(group => group.groupId))
    const scanned = ids.slice(0, KAFKA_OWNER_GROUP_LIMIT)
    const owners = []
    let failed = 0, index = 0
    await Promise.all(Array.from({ length: Math.min(4, scanned.length) }, async () => {
      while (index < scanned.length) {
        const groupId = scanned[index++]
        try {
          const described = await read(() => readKafkaTransient(() => runtime.admin.describeGroups([groupId]), signal))
          for (const group of described.groups || []) {
            if (group.errorCode) throw new Error(`消费组 ${groupId} 不可读。`)
            for (const member of group.members || []) {
              const partitions = assignmentOf(member.memberAssignment)[topic]
              if (!partitions?.length) continue
              for (const partition of partitions) owners.push({ partition, groupId,
                clientId: String(member.clientId || ''), host: String(member.clientHost || ''), memberId: String(member.memberId || '') })
            }
          }
        } catch (error) {
          if (signal?.aborted || kafkaFailureHealth(error) || interrupted(error)) throw error
          failed += 1
        }
      }
    }))
    owners.sort((left, right) => left.partition - right.partition || left.groupId.localeCompare(right.groupId))
    const complete = failed === 0 && ids.length <= KAFKA_OWNER_GROUP_LIMIT
    return { kind: 'topic-owners', topic, owners, scannedGroups: scanned.length, failed, complete,
      collectedAt: new Date().toISOString(),
      ...(complete ? {} : { warning: `仅扫描 ${scanned.length}/${ids.length} 个消费组${failed ? `，其中 ${failed} 个读取失败` : ''}；持有者可能不完整。` }) }
  })
}
