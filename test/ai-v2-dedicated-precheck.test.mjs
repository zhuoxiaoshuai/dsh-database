/**
 * F6-06 · 专属工具的登录前校验与异常归属（6.5 矩阵）。
 *
 * 每次断言四项计数：登录次数、文档更新次数、业务派发次数（Kafka=executeText，Nacos=sourceNative）。
 * Nacos 的基线读取与最终写入按 action 分开统计，不混为同一种业务次数。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { connectionOf, createControlledService, createSurface } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'

const KAFKA_CONNECTION = { id: 'kafka-a', name: '订单消息', dialect: 'kafka', generation: 'gen-k' }
const NACOS_CONNECTION = { id: 'nacos-a', name: '订单配置', dialect: 'nacos', generation: 'gen-n' }

const PRODUCE = { topic: 'orders', value: 'v', connectionId: 'kafka-a' }
const CREATE_TOPIC = { topic: 'dsh-test-orders', partitions: 2, replicationFactor: 1, cleanupPolicy: 'delete', connectionId: 'kafka-a' }
const SET_OFFSETS = { groupId: 'g1', topic: 'orders', expected: { 0: null }, offsets: { 0: '10' }, connectionId: 'kafka-a' }
const NACOS_BASE = { namespaceId: 'dev', group: 'ORDER_GROUP', dataId: 'order.yaml', connectionId: 'nacos-a' }
const NACOS_PUBLISH = { ...NACOS_BASE, action: 'publish', kind: 'update', previewToken: 'token-1' }
const NACOS_DELETE = { ...NACOS_BASE, action: 'delete', previewToken: 'token-1', expectedMd5: 'md5-1' }
const NACOS_PREVIEW = { ...NACOS_BASE, action: 'preview', kind: 'update', edits: [{ oldText: 'a', newText: 'b' }] }

function setup({ live = true, overrides = {}, loginOutcome } = {}) {
  const control = createControlledService({
    connections: [
      connectionOf({ ...KAFKA_CONNECTION, live, ...overrides }),
      connectionOf({ ...NACOS_CONNECTION, live, ...overrides }),
    ],
    ...(loginOutcome === undefined ? {} : { loginOutcome }),
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
  /** 四项计数：登录、文档更新、Kafka 业务派发、Nacos 业务派发（按 action 分开）。 */
  const counts = () => {
    const records = control.dispatch
    const native = records.filter(record => record.method === 'sourceNative')
    return {
      logins: records.filter(record => record.method === 'ensureAiConnection').length,
      documents: records.filter(record => record.method === 'updateExecutionDocument').length,
      kafkaDispatches: records.filter(record => record.method === 'executeText').length,
      nacosWrites: native.filter(record => record.action === 'nacos-write').length,
      nacosBaselineReads: native.filter(record => record.action === 'nacos-config').length,
      nacosPreviews: native.filter(record => record.action === 'nacos-preview').length,
    }
  }
  return { control, surface, counts }
}

/** 登录前的参数/限制拒绝：三项计数必须全零，回执必须钉住已解析目标。 */
function assertRejectedBeforeLogin(receipt, counts, expectedCode) {
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, expectedCode, JSON.stringify(receipt))
  assert.equal(receipt.phase, 'check', '登录前拒绝必须标注 phase=check')
  assert.equal(receipt.effect, 'none', '登录前拒绝没有产生任何写入')
  assert.ok(receipt.target?.connectionId, `回执必须保留已解析目标：${JSON.stringify(receipt)}`)
  const actual = counts()
  assert.equal(actual.logins, 0, '参数/限制非法时不得先登录')
  assert.equal(actual.documents, 0)
  assert.equal(actual.kafkaDispatches, 0)
  assert.equal(actual.nacosWrites + actual.nacosPreviews, 0)
}

test('should reject an illegal partition count before login', async () => {
  const { surface, counts } = setup()

  const receipt = await surface.invoke('kafka_create_topic', { ...CREATE_TOPIC, partitions: 0 })

  assertRejectedBeforeLogin(receipt, counts, 'INVALID_ARGUMENTS')
  assert.match(String(receipt.error), /分区数/)
  assert.equal(receipt.target.connectionId, 'kafka-a')
})

test('should reject an illegal batch message before login', async () => {
  const tooMany = setup()
  const many = await tooMany.surface.invoke('kafka_produce', { topic: 'orders', messages: Array.from({ length: 11 }, () => ({ value: 'x' })), connectionId: 'kafka-a' })
  assert.equal(many.ok, false, '超过 10 条的批量必须拒绝')
  assert.deepEqual(tooMany.counts().logins, 0)

  const badPayload = setup()
  const bad = await badPayload.surface.invoke('kafka_produce', { topic: 'orders', messages: [{ value: null }], connectionId: 'kafka-a' })
  assertRejectedBeforeLogin(bad, badPayload.counts, 'INVALID_ARGUMENTS')
  assert.match(String(bad.error), /Value/)
})

test('should reject illegal group offsets before login', async () => {
  const { surface, counts } = setup()

  const receipt = await surface.invoke('kafka_set_group_offsets', { ...SET_OFFSETS, offsets: { 0: 'not-a-number' } })

  assertRejectedBeforeLogin(receipt, counts, 'INVALID_ARGUMENTS')
  assert.match(String(receipt.error), /Offset/)
})

test('should reject a Kafka write on a read-only connection before login', async () => {
  const { surface, counts } = setup({ overrides: { readOnly: true } })

  const receipt = await surface.invoke('kafka_produce', PRODUCE)

  assertRejectedBeforeLogin(receipt, counts, 'TARGET_READONLY')
  assert.equal(receipt.category, 'permission-denied')
  assert.equal(receipt.retryable, false)
})

test('should reject a Kafka write outside SIT before login', async () => {
  const { surface, counts } = setup({ overrides: { environment: 'uat' } })

  const receipt = await surface.invoke('kafka_set_group_offsets', SET_OFFSETS)

  assertRejectedBeforeLogin(receipt, counts, 'ENVIRONMENT_READ_ONLY')
  assert.equal(receipt.target.environment, 'uat')
})

test('should keep the resolved target when a Kafka login fails', async () => {
  const { surface, counts } = setup({
    live: false,
    loginOutcome: () => { throw Object.assign(new Error('未保存密码，请先在数据库工作台输入密码登录。'), { code: 'no-password' }) },
  })

  const receipt = await surface.invoke('kafka_produce', PRODUCE)

  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'no-password', '真实错误分类必须保留')
  assert.match(String(receipt.error), /未保存密码/)
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.deepEqual(receipt.target, {
    connectionId: 'kafka-a', generation: 'gen-k', name: '订单消息', dialect: 'kafka', environment: 'sit', readOnly: false,
  })
  const actual = counts()
  assert.equal(actual.logins, 1, '离线目标必须先尝试登录')
  assert.equal(actual.documents, 0)
  assert.equal(actual.kafkaDispatches, 0)
})

test('should reject Nacos writes without the required locating fields before login', async () => {
  const emptyGroup = setup()
  const blank = await emptyGroup.surface.invoke('nacos_config_write', { ...NACOS_PUBLISH, group: '' })
  assertRejectedBeforeLogin(blank, emptyGroup.counts, 'INVALID_ARGUMENTS')
  assert.match(String(blank.error), /group/)

  // 缺字段由宿主参数校验先拒：同样不得登录，也不得派发。
  const missing = setup()
  const absent = await missing.surface.invoke('nacos_config_write', { namespaceId: 'dev', group: 'ORDER_GROUP', action: 'publish', kind: 'update', previewToken: 'token-1', connectionId: 'nacos-a' })
  assert.equal(absent.ok, false)
  assert.equal(missing.counts().logins, 0)
  assert.equal(missing.counts().nacosWrites, 0)
})

test('should reject an illegal Nacos config name before login', async () => {
  const control = setup()
  const withControl = await control.surface.invoke('nacos_config_write', { ...NACOS_PUBLISH, dataId: 'bad\u0001name' })
  assertRejectedBeforeLogin(withControl, control.counts, 'INVALID_ARGUMENTS')
  assert.match(String(withControl.error), /控制字符/)

  const tooLong = setup()
  const long = await tooLong.surface.invoke('nacos_config_write', { ...NACOS_PUBLISH, dataId: 'd'.repeat(257) })
  assertRejectedBeforeLogin(long, tooLong.counts, 'INVALID_ARGUMENTS')
  assert.match(String(long.error), /256/)
})

test('should reject a Nacos delete without the required version parameters before login', async () => {
  const { surface, counts } = setup()

  const receipt = await surface.invoke('nacos_config_write', { ...NACOS_BASE, action: 'delete', previewToken: 'token-1' })

  assert.equal(receipt.ok, false)
  assert.match(String(receipt.error), /expectedMd5/)
  const actual = counts()
  assert.equal(actual.logins, 0)
  assert.equal(actual.documents, 0)
  assert.equal(actual.nacosWrites, 0)
})

test('should reject a Nacos write outside SIT before login', async () => {
  const { surface, counts } = setup({ overrides: { environment: 'pvt' } })

  const receipt = await surface.invoke('nacos_config_write', NACOS_PUBLISH)

  assertRejectedBeforeLogin(receipt, counts, 'ENVIRONMENT_READ_ONLY')
  assert.equal(receipt.target.environment, 'pvt')
})

test('should keep the resolved target when a Nacos login fails', async () => {
  const { surface, counts } = setup({
    live: false,
    loginOutcome: () => { throw Object.assign(new Error('未保存密码，请先在数据库工作台输入密码登录。'), { code: 'no-password' }) },
  })

  const receipt = await surface.invoke('nacos_config_write', NACOS_PUBLISH)

  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'no-password')
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(receipt.target.connectionId, 'nacos-a')
  assert.equal(receipt.target.dialect, 'nacos')
  const actual = counts()
  assert.equal(actual.logins, 1)
  assert.equal(actual.documents, 0)
  assert.equal(actual.nacosWrites, 0)
})

test('should dispatch exactly one logical operation for an online exclusive call', async () => {
  const { surface, counts } = setup()

  const receipt = await surface.invoke('kafka_produce', PRODUCE)

  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  const actual = counts()
  assert.equal(actual.logins, 0, '在线目标不重复登录')
  assert.equal(actual.kafkaDispatches, 1)
  // 成功回执同样保留实际目标。
  assert.equal(receipt.target.connectionId, 'kafka-a')
})

test('should log in once and dispatch once for an offline exclusive call', async () => {
  const { control, surface, counts } = setup({ live: false })
  control.state.loginOutcome = () => {
    control.connections[0] = { ...control.connections[0], live: true, generation: 'gen-new' }
    control.connections[1] = { ...control.connections[1], live: true, generation: 'gen-new' }
  }

  const receipt = await surface.invoke('kafka_produce', PRODUCE)

  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  const actual = counts()
  assert.equal(actual.logins, 1)
  assert.equal(actual.kafkaDispatches, 1)
  assert.equal(receipt.target.generation, 'gen-new', '回执必须使用登录后的真实代次')
})

test('should attribute a post-login business failure to the actual generation', async () => {
  const { control, surface, counts } = setup({ live: false })
  control.state.loginOutcome = () => {
    control.connections[0] = { ...control.connections[0], live: true, generation: 'gen-new' }
  }
  control.state.textOutcome = () => { throw new Error('发布失败。') }

  const receipt = await surface.invoke('kafka_produce', PRODUCE)

  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'kafka-a')
  assert.equal(receipt.target.generation, 'gen-new', '业务失败不得回落到登录前的旧代次')
  assert.equal(counts().kafkaDispatches, 1)
})

test('should count a Nacos preview separately from a real write', async () => {
  const preview = setup()
  const previewReceipt = await preview.surface.invoke('nacos_config_write', NACOS_PREVIEW)
  assert.notEqual(previewReceipt.ok, false, JSON.stringify(previewReceipt))
  const previewCounts = preview.counts()
  assert.equal(previewCounts.nacosPreviews, 1, 'preview 只生成差异')
  assert.equal(previewCounts.nacosWrites, 0, 'preview 不得产生写入派发')

  const publish = setup()
  await publish.surface.invoke('nacos_config_write', NACOS_PUBLISH)
  const publishCounts = publish.counts()
  assert.equal(publishCounts.nacosWrites, 1, 'publish 是唯一一次最终写入')
  assert.equal(publishCounts.nacosPreviews, 0)
})

