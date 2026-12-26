/**
 * 跨源公共入口契约（候选注册，不触发正式切换）。
 *
 * 覆盖映射与回执要求：
 * 1. 四个高频入口按 kind 分派到 Redis / Kafka / Nacos，各自只派发一次，已在线目标零登录；
 * 2. 续页依据真实返回：Redis SCAN 空页非零游标、成员游标、列表下标；
 *    Kafka nextCursor 与 PEEK 位点（offset 保持字符串）；Nacos pageNo/total；
 * 3. 条件参数在登录之前校验：缺 topic 的 lag、缺 timestamp 的 time_offsets 零派发零登录；
 * 4. 跨家族 kind 误用拒绝，专属边界不因公共入口放宽（Kafka/Nacos 写仍走专属工具）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'
import { writeDenied } from '../../../src/host/write-approval.ts'

function surfaceOf(options = {}) {
  const control = createControlledService({
    connections: options.connections ?? [connectionOf({ id: 'redis-a', generation: 'gen-r', dialect: 'redis', name: '订单缓存' })],
    redisResult: options.redisResult,
    nacosResult: options.nacosResult,
    textOutcome: options.textOutcome,
    queryOutcome: options.queryOutcome,
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], approvals: options.approvals, audit: options.audit })
  const business = () => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
  return { control, surface, business }
}

const redisConnection = (overrides = {}) => connectionOf({ id: 'redis-a', generation: 'gen-r', dialect: 'redis', name: '订单缓存', ...overrides })
const kafkaConnection = (overrides = {}) => connectionOf({ id: 'kafka-a', generation: 'gen-k', dialect: 'kafka', name: '订单消息', database: '', ...overrides })
const nacosConnection = (overrides = {}) => connectionOf({ id: 'nacos-a', generation: 'gen-n', dialect: 'nacos', name: '订单配置', database: '', ...overrides })

test('should 用回执游标续扫 when Redis SCAN 返回空页且游标非零', async () => {
  const { control, surface, business } = surfaceOf({
    redisResult: { keys: [], cursor: '23', complete: false, scanned: 0 },
  })
  const receipt = await surface.invoke('db_list', { kind: 'key', search: 'order:*' })
  assert.equal(receipt.kind, 'key')
  assert.deepEqual(receipt.keys, [])
  assert.equal(receipt.complete, false)
  assert.equal(receipt.target.connectionId, 'redis-a')
  assert.equal(receipt.next.length, 1)
  assert.equal(receipt.next[0].tool, 'db_list')
  assert.equal(receipt.next[0].args.cursor, '23', '空页也必须给非零游标的续页')
  assert.equal(receipt.next[0].args.connectionId, 'redis-a', '续页必须钉住本次目标')
  assert.equal(receipt.next[0].args.generation, 'gen-r')
  assert.equal(receipt.next[0].args.search, 'order:*')
  assert.deepEqual(business().map(record => record.method), ['executeRedisReadTool'])
  assert.deepEqual(business()[0].input, { cursor: '0', match: 'order:*' })
  assert.equal(control.state.logins, 0)
})

test('should 保留类型与 TTL 并用成员游标续读 when 读 Redis 集合 Key', async () => {
  const { surface, business } = surfaceOf({
    redisResult: { key: 'order:10086', keyType: 'hash', ttl: 120, cursor: '7', more: true, rows: [{ id: '1', cells: { field: 'a', value: '1' } }] },
  })
  const receipt = await surface.invoke('db_read', { kind: 'key', name: 'order:10086' })
  assert.equal(receipt.keyType, 'hash')
  assert.equal(receipt.ttl, 120)
  assert.equal(receipt.target.connectionId, 'redis-a')
  assert.equal(receipt.next[0].args.cursor, '7')
  assert.equal(receipt.next[0].args.name, 'order:10086')
  assert.equal(receipt.next[0].args.connectionId, 'redis-a')
  const call = business()[0]
  assert.equal(call.operation, 'redis_value')
  assert.equal(call.input.operation, 'read')
  assert.equal(call.input.key, 'order:10086')
})

test('should 按最后一条下标续读 when Redis 列表分页未结束', async () => {
  const { surface } = surfaceOf({
    redisResult: { key: 'queue', keyType: 'list', ttl: -1, more: true, rows: [{ id: '1', cells: { index: '0', value: 'a' } }, { id: '2', cells: { index: '1', value: 'b' } }] },
  })
  const receipt = await surface.invoke('db_read', { kind: 'key', name: 'queue' })
  assert.equal(receipt.next[0].args.offset, 2, '列表用下标推进，不套用成员游标')
  assert.equal(receipt.next[0].args.cursor, undefined)
})

test('should 用 nextCursor 续页并保留搜索条件 when 列 Kafka Topic', async () => {
  const { surface, business } = surfaceOf({
    connections: [kafkaConnection()],
    textOutcome: () => ({ kind: 'topics', topics: ['order-events'], truncated: true, nextCursor: '100', elapsedMs: 0 }),
  })
  const receipt = await surface.invoke('db_list', { kind: 'topic', search: 'order', cursor: '0' })
  assert.deepEqual(receipt.topics, ['order-events'])
  assert.equal(receipt.target.connectionId, 'kafka-a')
  assert.equal(receipt.next[0].args.cursor, '100')
  assert.equal(receipt.next[0].args.search, 'order')
  assert.equal(receipt.next[0].args.connectionId, 'kafka-a')
  assert.equal(business()[0].text, 'TOPICS SEARCH "order" CURSOR 0')
})

test('should 在登录前拒绝缺 topic 的积压查询 when Kafka 目标离线', async () => {
  const { control, surface, business } = surfaceOf({
    connections: [kafkaConnection({ live: false, generation: undefined })],
  })
  const receipt = await surface.invoke('db_describe', { kind: 'group', name: 'billing', detail: 'lag' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'MISSING_ARGUMENT')
  assert.equal(receipt.target.connectionId, 'kafka-a', '登录前拒绝仍需保留已解析目标')
  assert.deepEqual(receipt.missing, ['topic'])
  assert.equal(control.state.logins, 0, '缺参不得先触发按需登录')
  assert.deepEqual(business(), [])
})

test('should 一次派发组积压查询 when Kafka group + topic 明确', async () => {
  const { control, surface, business } = surfaceOf({
    connections: [kafkaConnection()],
    textOutcome: () => ({ kind: 'group-topic', groupId: 'billing', topic: 'order-events', partitions: [], complete: true }),
  })
  const receipt = await surface.invoke('db_describe', { kind: 'group', name: 'billing', detail: 'lag', topic: 'order-events' })
  assert.equal(receipt.kind, 'group')
  assert.equal(receipt.name, 'billing')
  assert.equal(receipt.topic, 'order-events')
  assert.equal(receipt.target.connectionId, 'kafka-a')
  assert.deepEqual(business().map(record => record.method), ['updateExecutionDocument', 'executeText'])
  assert.equal(business()[1].text, 'GROUP "billing" TOPIC "order-events"')
  assert.equal(control.state.logins, 0)
})

test('should 原样保留字符串 offset 并给出下一位点 when 读 Kafka 单分区', async () => {
  const { surface, business } = surfaceOf({
    connections: [kafkaConnection()],
    textOutcome: () => ({
      kind: 'peek', topic: 'order-events', partition: 0, low: '0', high: '100', start: '9',
      messages: [{ offset: '9' }], complete: false, reason: 'limit', elapsedMs: 1,
    }),
  })
  const receipt = await surface.invoke('db_read', { kind: 'topic', name: 'order-events', partition: 0, from: 'OFFSET', offset: '9' })
  assert.equal(receipt.kind, 'topic')
  assert.equal(receipt.complete, false)
  assert.equal(receipt.target.connectionId, 'kafka-a')
  assert.equal(business()[1].text, 'PEEK "order-events" PARTITION 0 FROM OFFSET 9 LIMIT 20', 'offset 按字符串原样进入命令')
  assert.equal(receipt.next[0].args.from, 'OFFSET')
  assert.equal(receipt.next[0].args.offset, '10', '下一位点由真实最后一条 offset 推进')
  assert.equal(receipt.next[0].args.connectionId, 'kafka-a')
})

test('should 派发前按名称规范化 Topic when 读 Kafka 携带首尾空格', async () => {
  const { surface, business } = surfaceOf({
    connections: [kafkaConnection()],
    textOutcome: () => ({ kind: 'peek', messages: [], complete: true, elapsedMs: 1 }),
  })

  const receipt = await surface.invoke('db_read', { kind: 'topic', name: ' order-events ', partition: 0, from: 'LATEST' })

  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  const sent = business().filter(record => record.method === 'executeText')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].text, 'PEEK "order-events" PARTITION 0 FROM LATEST LIMIT 20')
})

test('should 登录前按原始名称校验 Topic when 名称含首尾空格且超长', async () => {
  const { control, surface, business } = surfaceOf({
    connections: [kafkaConnection({ live: false, generation: undefined })],
  })

  const receipt = await surface.invoke('db_read', { kind: 'topic', name: ` ${'a'.repeat(249)} `, partition: 0, from: 'LATEST' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.equal(control.state.logins, 0)
  assert.deepEqual(business(), [])
})

test('should 登录前拒绝空白 Topic 名称 when 目标离线', async () => {
  const { control, surface, business } = surfaceOf({
    connections: [kafkaConnection({ live: false, generation: undefined })],
  })

  const receipt = await surface.invoke('db_read', { kind: 'topic', name: '   ', partition: 0, from: 'LATEST' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'MISSING_ARGUMENT')
  assert.deepEqual(receipt.missing, ['name'])
  assert.equal(receipt.target.connectionId, 'kafka-a')
  assert.equal(control.state.logins, 0)
  assert.deepEqual(business(), [])
})

test('should 保留有效 limit 到 Kafka 续页建议 when 还有后续消息', async () => {
  const { surface, business } = surfaceOf({
    connections: [kafkaConnection()],
    textOutcome: () => ({ kind: 'peek', messages: [{ offset: '9' }], complete: false, elapsedMs: 1 }),
  })

  const receipt = await surface.invoke('db_read', { kind: 'topic', name: 'order-events', partition: 0, from: 'OFFSET', offset: '9', limit: 5 })

  const sent = business().filter(record => record.method === 'executeText')
  assert.equal(sent[0].text, 'PEEK "order-events" PARTITION 0 FROM OFFSET 9 LIMIT 5')
  assert.equal(receipt.next[0].args.limit, 5)
  assert.equal(receipt.next[0].args.offset, '10')
})

test('should 按 total 给出下一页 when Nacos 配置列表第一页未取完', async () => {
  const { surface, business } = surfaceOf({
    connections: [nacosConnection()],
    nacosResult: { items: [{ dataId: 'a' }], total: 3, pageNo: 1 },
  })
  const receipt = await surface.invoke('db_list', { kind: 'config', namespaceId: 'public', group: 'DEFAULT_GROUP', pageNo: 1, pageSize: 1 })
  assert.equal(receipt.total, 3)
  assert.equal(receipt.target.connectionId, 'nacos-a')
  assert.equal(receipt.next[0].args.pageNo, 2)
  assert.equal(receipt.next[0].args.pageSize, 1)
  assert.equal(receipt.next[0].args.namespaceId, 'public')
  assert.equal(receipt.next[0].args.group, 'DEFAULT_GROUP')
  assert.equal(receipt.next[0].args.connectionId, 'nacos-a')
  const call = business()[0]
  assert.equal(call.action, 'nacos-configs')
  assert.equal(call.input.namespaceId, 'public')
})

test('should 带 historyId 读历史版本 when 指定 Nacos config_version', async () => {
  const { surface, business } = surfaceOf({
    connections: [nacosConnection()],
    nacosResult: { dataId: 'orders.yaml', md5: 'md5-1', content: 'a: 1' },
  })
  const receipt = await surface.invoke('db_read', {
    kind: 'config_version', name: 'orders.yaml', namespaceId: 'public', group: 'DEFAULT_GROUP', historyId: '123',
  })
  assert.equal(receipt.kind, 'config_version')
  assert.equal(receipt.name, 'orders.yaml')
  assert.equal(receipt.historyId, '123')
  assert.equal(receipt.md5, 'md5-1')
  assert.equal(receipt.target.connectionId, 'nacos-a')
  const call = business()[0]
  assert.equal(call.action, 'nacos-history')
  assert.equal(call.input.historyId, '123')
  assert.equal(call.input.dataId, 'orders.yaml')
})

test('should 把空 namespaceId 当作 public when 列配置和读配置', async () => {
  const { surface, business } = surfaceOf({
    connections: [nacosConnection()],
    nacosResult: { items: [], total: 0, pageNo: 1, md5: 'm', content: 'a: 1' },
  })

  const listed = await surface.invoke('db_list', { kind: 'config', namespaceId: '' })
  assert.notEqual(listed.ok, false, JSON.stringify(listed))
  const read = await surface.invoke('db_read', { kind: 'config', namespaceId: '', group: 'G', name: 'a.yaml' })
  assert.notEqual(read.ok, false, JSON.stringify(read))

  assert.equal(business()[0].action, 'nacos-configs')
  assert.equal(business()[0].input.namespaceId, '')
  assert.equal(business()[1].action, 'nacos-config')
  assert.equal(business()[1].input.namespaceId, '')
})

test('should 规范化读取定位字段空白 when 读配置和历史版本', async () => {
  const { surface, business } = surfaceOf({
    connections: [nacosConnection()],
    nacosResult: { dataId: 'orders.yaml', md5: 'md5-1', content: 'a: 1' },
  })

  const config = await surface.invoke('db_read', { kind: 'config', name: ' orders.yaml ', namespaceId: ' public ', group: ' G ' })
  assert.equal(config.name, 'orders.yaml')
  assert.deepEqual(business()[0].input, { namespaceId: 'public', group: 'G', dataId: 'orders.yaml' })

  const history = await surface.invoke('db_read', {
    kind: 'config_version', name: ' orders.yaml ', namespaceId: ' public ', group: ' G ', historyId: ' 123 ',
  })
  assert.equal(history.name, 'orders.yaml')
  assert.equal(history.historyId, '123')
  assert.deepEqual(business()[1].input, { namespaceId: 'public', group: 'G', dataId: 'orders.yaml', historyId: '123' })
})

test('should 只 trim namespaceId when 列配置保留过滤字段原样', async () => {
  const { surface, business } = surfaceOf({
    connections: [nacosConnection()],
    nacosResult: { items: [{ dataId: 'D' }], total: 0, pageNo: 2 },
  })

  const receipt = await surface.invoke('db_list', {
    kind: 'config', namespaceId: ' public ', group: ' G ', dataId: ' D ', pageNo: 2, pageSize: 10,
  })

  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(business()[0].action, 'nacos-configs')
  assert.deepEqual(business()[0].input, { namespaceId: 'public', group: ' G ', dataId: ' D ', pageNo: 2, pageSize: 10 })
})

test('should 保留服务列表过滤参数并推进下一页 when Nacos 服务列表未取完', async () => {
  const { surface, business } = surfaceOf({
    connections: [nacosConnection()],
    nacosResult: { items: [{ serviceName: 'S1' }], total: 5, pageNo: 2, pageSize: 2 },
  })

  const receipt = await surface.invoke('db_list', {
    kind: 'service', namespaceId: ' public ', group: ' G ', serviceName: ' S ', pageNo: 2, pageSize: 2,
  })

  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.total, 5)
  assert.equal(business()[0].action, 'nacos-services')
  assert.deepEqual(business()[0].input, { namespaceId: 'public', group: ' G ', serviceName: ' S ', pageNo: 2, pageSize: 2 })
  const next = receipt.next[0]
  assert.equal(next.tool, 'db_list')
  assert.equal(next.args.kind, 'service')
  assert.equal(next.args.namespaceId, 'public')
  assert.equal(next.args.group, ' G ')
  assert.equal(next.args.serviceName, ' S ')
  assert.equal(next.args.pageNo, 3)
  assert.equal(next.args.pageSize, 2)
  assert.equal(next.args.connectionId, 'nacos-a')
})

test('should 规范化配置详情并保留服务集群原样 when 读取 Nacos 详情', async () => {
  const { surface, business } = surfaceOf({
    connections: [nacosConnection()],
    nacosResult: { instances: { count: 0, list: [] } },
  })

  const config = await surface.invoke('db_describe', { kind: 'config', name: ' D ', namespaceId: ' public ', group: ' G ' })
  assert.notEqual(config.ok, false, JSON.stringify(config))
  assert.equal(config.name, 'D')
  assert.equal(config.detail, 'listeners')
  assert.equal(business()[0].action, 'nacos-listeners')
  assert.deepEqual(business()[0].input, { namespaceId: 'public', group: 'G', dataId: 'D' })

  const service = await surface.invoke('db_describe', {
    kind: 'service', name: 'DEFAULT.service', namespaceId: ' public ', group: ' G ', clusterName: ' C ', pageNo: 2, pageSize: 10,
  })
  assert.notEqual(service.ok, false, JSON.stringify(service))
  assert.equal(service.name, 'DEFAULT.service')
  assert.equal(business()[1].action, 'nacos-service')
  assert.deepEqual(business()[1].input, {
    namespaceId: 'public', group: 'G', serviceName: 'DEFAULT.service', clusterName: ' C ', pageNo: 2, pageSize: 10, includeInstances: true,
  })
})

test('should 拒绝跨家族 kind 且零派发零登录 when 目标家族与 kind 不一致', async () => {
  const sqlOnly = surfaceOf({ connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })] })
  const redisKind = await sqlOnly.surface.invoke('db_list', { kind: 'key' })
  assert.equal(redisKind.code, 'TARGET_NOT_FOUND')
  assert.equal(redisKind.searched.family, 'redis')
  assert.deepEqual(sqlOnly.business(), [])

  const redisOnly = surfaceOf()
  const tableKind = await redisOnly.surface.invoke('db_read', { kind: 'table', name: 'orders' })
  assert.equal(tableKind.code, 'TARGET_NOT_FOUND')
  assert.equal(tableKind.searched.family, 'sql')
  assert.deepEqual(redisOnly.business(), [])

  const redisExec = await sqlOnly.surface.invoke('db_execute', { kind: 'redis', command: 'FLUSHALL' })
  assert.equal(redisExec.code, 'TARGET_NOT_FOUND')
  assert.equal(redisExec.searched.family, 'redis')
  assert.deepEqual(sqlOnly.business(), [])
  assert.equal(sqlOnly.control.state.logins + redisOnly.control.state.logins, 0)
})

test('should 走审批与执行链一次 when db_execute kind=redis 在 SIT 且目标明确', async () => {
  const intents = []
  const { control, surface, business } = surfaceOf({
    approvals: () => async intent => { intents.push(intent) },
  })
  const receipt = await surface.invoke('db_execute', { kind: 'redis', command: 'SET order:1 10086', connectionId: 'redis-a' })
  assert.equal(receipt.kind, 'redis')
  assert.equal(receipt.target.connectionId, 'redis-a')
  assert.deepEqual(business().map(record => record.method), ['updateExecutionDocument', 'executeText'])
  assert.equal(business()[0].text, 'SET order:1 10086')
  assert.equal(business()[1].text, 'SET order:1 10086')
  assert.equal(intents.length, 1, '写命令必须经过审批')
  assert.match(intents[0].detail, /SET order:1 10086/)
  assert.equal(control.state.logins, 0)
})

test('should 拒绝 UAT 的任意 Redis 命令且零派发 when 目标明确', async () => {
  const { surface, business } = surfaceOf({ connections: [redisConnection({ environment: 'uat' })] })
  const receipt = await surface.invoke('db_execute', { kind: 'redis', command: 'FLUSHALL', connectionId: 'redis-a' })
  assert.equal(receipt.ok, false)
  assert.match(String(receipt.error), /UAT/)
  assert.equal(receipt.attempt?.sent, false, '本地拒绝不得报告已发送')
  assert.equal(receipt.attempt?.layer, 'validate')
  assert.match(String(receipt.attempt?.preview), /FLUSHALL/)
  assert.deepEqual(business(), [])
})

test('should 在登录前拒绝缺 timestamp 的时间定位 when 目标离线', async () => {
  const { control, surface, business } = surfaceOf({
    connections: [kafkaConnection({ live: false, generation: undefined })],
  })
  const receipt = await surface.invoke('db_describe', { kind: 'topic', name: 'order-events', detail: 'time_offsets' })
  assert.equal(receipt.code, 'MISSING_ARGUMENT')
  assert.deepEqual(receipt.missing, ['timestamp'])
  assert.equal(control.state.logins, 0)
  assert.deepEqual(business(), [])
})

test('should 反查 Topic 的消费组并沿用同一筛选条件 when 照抄关联分页 next', async () => {
  const { surface, business } = surfaceOf({
    connections: [kafkaConnection()],
    // 真实驱动结构：关联查询没有 truncated 字段，用 complete=false + nextCursor 表达还有下一页。
    textOutcome: () => ({ kind: 'topic-groups', topic: 'order-events', associations: ['billing'], complete: false, nextCursor: '50', scanned: 50, failed: 0 }),
  })
  const receipt = await surface.invoke('db_list', { kind: 'group', topic: 'order-events', cursor: '0' })
  assert.equal(receipt.kind, 'group')
  assert.deepEqual(receipt.associations, ['billing'])
  assert.equal(receipt.next[0].args.cursor, '50')
  assert.equal(receipt.next[0].args.kind, 'group')
  assert.equal(receipt.next[0].args.topic, 'order-events', '下一页必须保留关联筛选条件')
  assert.equal(business()[0].text, 'TOPIC_GROUPS "order-events" CURSOR 0')

  // 真正照抄 next：第二次派发的命令必须仍是同一个 Topic 的关联查询。
  await surface.invoke(receipt.next[0].tool, receipt.next[0].args)
  assert.equal(business()[2].text, 'TOPIC_GROUPS "order-events" CURSOR 50')
})

test('should 拒绝跨 kind 的无关参数且零登录 when 目标是离线 Redis', async () => {
  const { control, surface, business } = surfaceOf({
    connections: [redisConnection({ live: false, generation: undefined })],
  })
  const receipt = await surface.invoke('db_list', { kind: 'key', namespaceId: 'public' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(receipt.rejected, ['namespaceId'])
  assert.ok(receipt.accepted.includes('cursor'))
  assert.equal(control.state.logins, 0, '无关参数不得先触发按需登录')
  assert.deepEqual(business(), [])

  // SQL 目录同样不接受跨源字段：不能因为共用参数 schema 就静默忽略。
  const sqlOnly = surfaceOf({ connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })] })
  const sqlReceipt = await sqlOnly.surface.invoke('db_list', { kind: 'table', schema: 'app', cursor: '0' })
  assert.equal(sqlReceipt.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(sqlReceipt.rejected, ['cursor'])
  assert.deepEqual(sqlOnly.business(), [])
})

test('should 拒绝无明确目标的写入 when 范围内只有一个在线目标', async () => {
  const { control, surface, business } = surfaceOf({ connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })] })
  const insert = await surface.invoke('db_execute', { command: 'INSERT INTO orders VALUES (1)' })
  assert.equal(insert.ok, false)
  assert.equal(insert.code, 'TARGET_REQUIRED')
  assert.equal(insert.candidates.length, 1)
  assert.deepEqual(business(), [], '写入不得自动选目标，也不得派发')
  assert.equal(control.state.logins, 0)

  // 只读语句仍允许范围内唯一目标自动选中。
  const select = await surface.invoke('db_execute', { command: 'SELECT 1' })
  assert.equal(select.ok, true)
  assert.deepEqual(business().map(record => record.method), ['runSharedQuery'])
  assert.equal(control.state.logins, 0)
})

test('should 分开处理 Redis 读写 when 目标省略', async () => {
  const writeSurface = surfaceOf()
  const set = await writeSurface.surface.invoke('db_execute', { kind: 'redis', command: 'SET foo bar' })
  assert.equal(set.code, 'TARGET_REQUIRED')
  assert.deepEqual(writeSurface.business(), [])

  const readSurface = surfaceOf()
  const get = await readSurface.surface.invoke('db_execute', { kind: 'redis', command: 'GET foo' })
  assert.equal(get.ok, true)
  assert.deepEqual(readSurface.business().map(record => record.method), ['updateExecutionDocument', 'executeText'])
})

test('should 在逻辑 DB 变化时拒绝旧游标 when generation 不变', async () => {
  const { control, surface, business } = surfaceOf({
    redisResult: { keys: [], cursor: '23', complete: false, scanned: 0 },
  })
  control.state.documents.set('redis-a', { text: '', controller: 'ai', revision: 1, context: { database: 0 } })
  const first = await surface.invoke('db_list', { kind: 'key' })
  assert.equal(first.database, 0)
  assert.equal(first.next[0].args.database, 0, '续页必须带回本次实际 DB')
  control.state.documents.set('redis-a', { text: '', controller: 'ai', revision: 1, context: { database: 1 } })
  const second = await surface.invoke('db_list', first.next[0].args)
  assert.equal(second.code, 'RESOURCE_SCOPE_CHANGED')
  assert.equal(second.expectedDatabase, 0)
  assert.equal(second.currentDatabase, 1)
  assert.deepEqual(business().map(record => record.method), ['executeRedisReadTool'], 'DB 变化后不得再派发')
})

test('should 原样保留首尾空格 when 读 Redis Key', async () => {
  const { surface, business } = surfaceOf({
    redisResult: { key: ' user:1 ', keyType: 'string', ttl: -1, more: false },
  })
  const receipt = await surface.invoke('db_read', { kind: 'key', name: ' user:1 ' })
  assert.equal(receipt.key, ' user:1 ')
  assert.equal(business()[0].input.key, ' user:1 ', 'Key 不得被 trim 成另一个键')
})

test('should 原样保留纯空格 Key when 读 Redis Key', async () => {
  const { surface, business } = surfaceOf({
    redisResult: { key: ' ', keyType: 'string', ttl: -1, more: false },
  })

  const receipt = await surface.invoke('db_read', { kind: 'key', name: ' ' })

  assert.equal(receipt.key, ' ', '纯空格是合法 Key，不能按缺参处理')
  assert.equal(business()[0].input.key, ' ')
})

test('should 在读 Redis Key 前动态复核逻辑 DB when 期间 DB 变化', async () => {
  const { control, surface, business } = surfaceOf({
    connections: [redisConnection({ database: '2' })],
    redisResult: { key: 'q', keyType: 'list', ttl: -1, more: true, rows: [{ id: '1', cells: { index: '0', value: 'a' } }] },
  })
  const first = await surface.invoke('db_read', { kind: 'key', name: 'q' })
  assert.equal(first.database, '2')
  assert.equal(first.next[0].args.database, '2')

  control.state.documents.set('redis-a', { text: '', controller: 'ai', revision: 1, context: { database: 1 } })
  const second = await surface.invoke('db_read', first.next[0].args)

  assert.equal(second.code, 'RESOURCE_SCOPE_CHANGED')
  assert.equal(second.expectedDatabase, '2')
  assert.equal(second.currentDatabase, 1)
  assert.equal(business().filter(record => record.method === 'executeRedisReadTool').length, 1, 'DB 变化后不得再次派发')
})

test('should 不需要 namespaceId 就能列命名空间 when kind=namespace', async () => {
  const { surface, business } = surfaceOf({
    connections: [nacosConnection()],
    nacosResult: { items: [{ namespace: 'public' }] },
  })
  const receipt = await surface.invoke('db_list', { kind: 'namespace' })
  assert.equal(receipt.kind, 'namespace')
  assert.deepEqual(receipt.items, [{ namespace: 'public' }])
  assert.equal(business()[0].action, 'nacos-namespaces')
  assert.deepEqual(business()[0].input, {})
})

test('should 把已解析目标钉进 next when 首次调用省略目标', async () => {
  const truncated = (input, executionId) => ({
    executionId,
    status: 'succeeded',
    sql: input.sql,
    tables: [],
    model: { columns: ['id'], rows: [['1']], rowCount: 1, truncated: true, elapsedMs: 1 },
    result: { columns: ['id'], rows: [['1']], truncated: true, elapsedMs: 1 },
  })
  const { surface } = surfaceOf({
    connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })],
    queryOutcome: truncated,
  })
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', schema: 'app', limit: 10 })
  assert.equal(receipt.next[0].args.connectionId, 'sql-a')
  assert.equal(receipt.next[0].args.generation, 'gen-a')
})

test('should 在失败 next 里钉住实际目标 when db_execute 缺列且省略目标', async () => {
  const { surface } = surfaceOf({
    connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })],
    queryOutcome: async () => { throw Object.assign(new Error("Unknown column 'nope' in 'field list'"), { errno: 1054 }) },
  })
  const receipt = await surface.invoke('db_execute', { command: 'SELECT nope FROM orders', schema: 'app' })
  assert.equal(receipt.cause, 'missing-column')
  assert.equal(receipt.next[0].args.connectionId, 'sql-a')
  assert.equal(receipt.next[0].args.generation, 'gen-a')
})

test('should 在登录前拒绝非法分页 when 目标离线', async () => {
  const kafka = surfaceOf({ connections: [kafkaConnection({ live: false, generation: undefined })] })
  const limit = await kafka.surface.invoke('db_read', { kind: 'topic', name: 'order-events', partition: 0, from: 'LATEST', limit: 500 })
  assert.equal(limit.code, 'INVALID_ARGUMENTS')
  assert.equal(kafka.control.state.logins, 0)
  assert.deepEqual(kafka.business(), [])

  const nacos = surfaceOf({ connections: [nacosConnection({ live: false, generation: undefined })] })
  const pageSize = await nacos.surface.invoke('db_list', { kind: 'config', namespaceId: 'public', pageSize: 500 })
  assert.equal(pageSize.code, 'INVALID_ARGUMENTS')
  assert.equal(nacos.control.state.logins, 0)
  assert.deepEqual(nacos.business(), [])
})

test('should 在登录前拒绝关联查询混入 search when 目标离线', async () => {
  const { control, surface, business } = surfaceOf({
    connections: [kafkaConnection({ live: false, generation: undefined })],
  })
  const receipt = await surface.invoke('db_list', { kind: 'group', topic: 'order-events', search: 'billing' })
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(receipt.rejected, ['search'])
  assert.equal(control.state.logins, 0)
  assert.deepEqual(business(), [])
})

test('should 拒绝 SQL 读表携带跨源字段 when kind=table', async () => {
  const { surface, business } = surfaceOf({ connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })] })
  const partition = await surface.invoke('db_read', { kind: 'table', name: 'orders', schema: 'app', partition: 0 })
  assert.equal(partition.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(partition.rejected, ['partition'])
  const describe = await surface.invoke('db_describe', { kind: 'table', name: 'orders', schema: 'app', namespaceId: 'public' })
  assert.equal(describe.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(describe.rejected, ['namespaceId'])
  assert.deepEqual(business(), [])
})

test('should 拒绝空白目标与唯一离线目标的写入 when 只有候选', async () => {
  const online = surfaceOf({ connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })] })
  const blank = await online.surface.invoke('db_execute', { command: 'INSERT INTO orders VALUES (1)', target: '   ' })
  assert.equal(blank.code, 'TARGET_REQUIRED')
  assert.deepEqual(online.business(), [])
  assert.equal(online.control.state.logins, 0)

  const blankId = surfaceOf()
  const redis = await blankId.surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: '  ' })
  assert.equal(redis.code, 'TARGET_REQUIRED')
  assert.deepEqual(blankId.business(), [])

  const offline = surfaceOf({ connections: [connectionOf({ id: 'sql-off', generation: undefined, live: false })] })
  const offlineWrite = await offline.surface.invoke('db_execute', { command: 'DELETE FROM orders' })
  assert.equal(offlineWrite.code, 'TARGET_REQUIRED')
  assert.equal(offline.control.state.logins, 0, '写入不得为确认目标而先登录候选')
  assert.deepEqual(offline.business(), [])
})

test('should 在 db_read 失败回执里钉住目标 when 自动选中后缺表', async () => {
  const { control, surface, business } = surfaceOf({
    connections: [connectionOf({ id: 'sql-a', generation: 'gen-a', lastActive: false })],
    queryOutcome: async () => { throw Object.assign(new Error("Table 'app.nope' doesn't exist"), { errno: 1146 }) },
  })
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'nope', schema: 'app' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.next[0].args.connectionId, 'sql-a')
  assert.equal(receipt.next[0].args.generation, 'gen-a')

  // 之后另一条连接变成最近活跃：照抄 next 仍必须落在原连接。
  control.connections.push(connectionOf({ id: 'sql-b', generation: 'gen-b', lastActive: true }))
  await surface.invoke(receipt.next[0].tool, receipt.next[0].args)
  const dispatched = business().filter(record => record.connectionId !== undefined)
  assert.deepEqual(dispatched.map(record => record.connectionId), ['sql-a', 'sql-a'])
})

test('should 让部分执行失败的建议可直接调用 when 多语句中断', async () => {
  const { surface } = surfaceOf({
    connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })],
    queryOutcome: async () => {
      throw Object.assign(new Error('第 2 条语句失败。'), {
        batch: [{ sql: 'SELECT 1', columns: ['n'], rows: [['1']], elapsedMs: 1 }],
        steps: [{ sql: 'SELECT 1', status: 'succeeded' }],
        phase: 'check',
        effect: 'none',
        executionId: 'exec-partial',
      })
    },
  })
  const receipt = await surface.invoke('db_execute', { command: 'SELECT 1; SELECT 2', schema: 'app', connectionId: 'sql-a' })
  assert.equal(receipt.code, 'PARTIAL_EXECUTION')
  const next = receipt.next[0]
  assert.equal(next.tool, 'db_history')
  assert.equal(next.args.executionId, 'exec-partial')
  assert.equal(next.args.connectionId, undefined, 'db_history 不接受 connectionId')
  const followed = await surface.invoke(next.tool, next.args)
  assert.notEqual(followed.code, 'TASK_OR_EXECUTION_REQUIRED', '建议必须通过参数校验')
})

test('should 在登录前拒绝 SQL 专属与跨源参数 when 目标离线', async () => {
  const sql = surfaceOf({ connections: [connectionOf({ id: 'sql-a', generation: 'gen-a', live: false })] })
  const offset = await sql.surface.invoke('db_read', { kind: 'table', name: 'orders', schema: 'app', offset: 10 })
  assert.equal(offset.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(offset.rejected, ['offset'])
  const detail = await sql.surface.invoke('db_describe', { kind: 'table', name: 'orders', schema: 'app', detail: 'lag' })
  assert.equal(detail.code, 'UNSUPPORTED_DETAIL')
  const limit = await sql.surface.invoke('db_execute', { command: 'SELECT 1', schema: 'app', limit: 600 })
  assert.equal(limit.code, 'INVALID_ARGUMENTS')
  assert.equal(sql.control.state.logins, 0)
  assert.deepEqual(sql.business(), [])

  const redis = surfaceOf({ connections: [redisConnection({ live: false, generation: undefined })] })
  const redisOffset = await redis.surface.invoke('db_read', { kind: 'key', name: 'queue', offset: -1 })
  assert.equal(redisOffset.code, 'INVALID_ARGUMENTS')
  assert.equal(redis.control.state.logins, 0)

  const nacos = surfaceOf({ connections: [nacosConnection({ live: false, generation: undefined })] })
  const history = await nacos.surface.invoke('db_list', { kind: 'config_version', namespaceId: 'public', group: 'DEFAULT_GROUP', dataId: 'orders.yaml', pageSize: 500 })
  assert.equal(history.code, 'INVALID_ARGUMENTS')
  assert.equal(nacos.control.state.logins, 0)

  const kafka = surfaceOf({ connections: [kafkaConnection({ live: false, generation: undefined })] })
  const partition = await kafka.surface.invoke('db_read', { kind: 'topic', name: 'order-events', partition: 200000, from: 'LATEST' })
  assert.equal(partition.code, 'INVALID_ARGUMENTS')
  assert.equal(kafka.control.state.logins, 0)
})

test('should 在派发前拒绝时报告 sent=false when 接管、审批拒绝或取消', async () => {
  const takeover = surfaceOf({
    redisResult: { key: 'q', keyType: 'string', ttl: -1, more: false },
  })
  takeover.control.state.documents.set('redis-a', { text: '', controller: 'user', revision: 1 })
  const taken = await takeover.surface.invoke('db_execute', { kind: 'redis', command: 'GET q', connectionId: 'redis-a' })
  assert.equal(taken.ok, false)
  assert.equal(taken.attempt?.sent, false, '用户接管时命令没有发送')

  const denied = surfaceOf({
    approvals: () => async () => { throw writeDenied('用户拒绝写入，未执行。') },
  })
  const rejected = await denied.surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: 'redis-a' })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'POLICY_DENIED')
  assert.equal(rejected.category, 'permission-denied')
  assert.equal(rejected.attempt?.sent, false)
  assert.deepEqual(denied.business(), [])

  const cancelled = surfaceOf()
  const signal = AbortSignal.abort()
  const stopped = await cancelled.surface.invoke('db_execute', { kind: 'redis', command: 'GET a', connectionId: 'redis-a' }, { signal })
  assert.equal(stopped.ok, false)
  assert.equal(stopped.attempt?.sent, false, '取消必须先于发送')
  assert.deepEqual(cancelled.business(), [])
})

test('should 用 hasMore 区分续页与截断 when 分页结果还有下一页', async () => {
  const { surface } = surfaceOf({ redisResult: { keys: ['a'], cursor: '23', complete: false, scanned: 1 } })
  const first = await surface.invoke('db_list', { kind: 'key' })
  assert.equal(first.hasMore, true)
  assert.equal(first.resultMeta.hasMore, true)
  assert.equal(first.truncated, false, '还有下一页不等于数据被截断')
  assert.equal(first.next[0].args.cursor, '23')

  const nacos = surfaceOf({ connections: [nacosConnection()], nacosResult: { items: [{ dataId: 'a' }], total: 1, pageNo: 1 } })
  const last = await nacos.surface.invoke('db_list', { kind: 'config', namespaceId: 'public', pageNo: 1, pageSize: 1 })
  assert.equal(last.hasMore, false)
  assert.equal(last.next, undefined)
  assert.equal(last.truncated, false)
})

test('should 达到单次行数上限时不再建议原参数重跑 when db_read 截断', async () => {
  const { surface } = surfaceOf({
    connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })],
    queryOutcome: (input, executionId) => ({
      executionId,
      status: 'succeeded',
      sql: input.sql,
      tables: [],
      model: { columns: ['id'], rows: [['1']], rowCount: 1, truncated: true, elapsedMs: 1 },
      result: { columns: ['id'], rows: [['1']], truncated: true, elapsedMs: 1 },
    }),
  })
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', schema: 'app', limit: 500 })
  assert.equal(receipt.truncated, true)
  assert.deepEqual(receipt.next, [], '不能用同一参数重跑')
  assert.match(String(receipt.guidance), /收窄/)
})
