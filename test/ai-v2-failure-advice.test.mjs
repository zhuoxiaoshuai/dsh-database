/**
 * F6-04 · 失败建议与下一步调用（N01–N18）。
 *
 * 断言口径：
 * 1. 历史回看必须带真实执行标识（executionId / taskId），没有标识就不给可执行建议；
 * 2. 写操作的结果未知、迟到结果、部分成功一律禁止重放；
 * 3. 只读超时只能收窄，不能放大，也不能越过工作集收窄后的有效上限；
 * 4. 返回式失败（ok:false）与抛出式失败必须给出同一套结论。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { OWNER, connectionOf, createControlledService, createSurface } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'
import { aiToolFailure, aiToolResult } from '../src/host/ai-tool-contract.ts'

const V2 = { v2Surface: true }
const timeout = (extra = {}) => Object.assign(new Error('查询超时。'), { code: 'timeout' }, extra)
/** 抛出式失败：走 aiToolFailure，与工具内部抛异常同一条出口。 */
const thrown = (tool, error, args = {}, options = V2) => JSON.parse(aiToolFailure(tool, error, args, options))
/** 返回式失败：走 aiToolResult 的统一信封，与工具内部 ok:false 同一条出口。 */
const returned = (tool, args = {}, value = {}, options = V2) => JSON.parse(aiToolResult(tool, args, JSON.stringify({ ok: false, ...value }), options))

test('should point at the real execution record when a SQL timeout carries an executionId', () => {
  const receipt = thrown('db_execute', timeout({ executionId: 'exec-123' }), { command: 'UPDATE orders SET a = 1', connectionId: 'sql-a' })

  assert.equal(receipt.next.length, 1)
  assert.equal(receipt.next[0].tool, 'db_history')
  assert.deepEqual(receipt.next[0].args, { executionId: 'exec-123', includeResult: true }, '回看必须带真实执行记录标识')
})

test('should fall back to the task identifier when a SQL timeout only has a taskId', () => {
  const receipt = thrown('db_execute', timeout(), { command: 'UPDATE orders SET a = 1', taskId: 'task-9' })

  assert.equal(receipt.next.length, 1)
  assert.equal(receipt.next[0].tool, 'db_history')
  assert.equal(receipt.next[0].args.taskId, 'task-9')
  assert.equal('executionId' in receipt.next[0].args, false, '不能编造执行记录标识')
})

test('should refuse any executable suggestion when a SQL write timeout has no identifier', () => {
  const receipt = thrown('db_execute', timeout(), { command: 'UPDATE orders SET a = 1', connectionId: 'sql-a' })

  assert.deepEqual(receipt.next, [], '没有标识时不能产生任何可照抄的建议')
  assert.equal(receipt.retryable, false, '写操作结果未知不得标记为可重试')
  assert.match(String(receipt.help), /无法定位本次执行记录/)
})

test('should refuse any executable suggestion when a Redis execution times out without a record', () => {
  const receipt = thrown('db_execute', timeout(), { kind: 'redis', command: 'SET order:1 done', connectionId: 'redis-a' })

  assert.deepEqual(receipt.next, [])
  assert.equal(receipt.retryable, false)
})

test('should never replay a single Kafka publish whose result is unknown', () => {
  const receipt = thrown('kafka_produce', timeout(), { topic: 'orders', value: 'v', connectionId: 'kafka-a' })

  assert.deepEqual(receipt.next, [], '单条发布超时不得建议重放')
  assert.equal(receipt.retryable, false)
  assert.equal(JSON.stringify(receipt.next).includes('orders'), false)
})

test('should never replay the whole Kafka batch when it partially succeeded', () => {
  const error = Object.assign(new Error('批量发布部分成功，其余结果未知。'), { effect: 'unknown' })
  const receipt = thrown('kafka_produce', error, { topic: 'orders', messages: [{ value: 'a' }, { value: 'b' }], connectionId: 'kafka-a' })

  assert.equal(receipt.category, 'unknown-outcome')
  assert.deepEqual(receipt.next, [], '已部分成功的批量不得整批重放')
})

test('should never replay a Kafka group offset change that timed out', () => {
  const receipt = thrown('kafka_set_group_offsets', timeout(), {
    groupId: 'g1', topic: 'orders', expected: { 0: null }, offsets: { 0: '10' }, connectionId: 'kafka-a',
  })

  assert.deepEqual(receipt.next, [])
  assert.equal(receipt.retryable, false)
})

test('should never replay a Nacos publish that timed out', () => {
  const receipt = thrown('nacos_config_write', timeout(), {
    action: 'publish', kind: 'update', namespaceId: 'dev', group: 'ORDER_GROUP', dataId: 'order.yaml', previewToken: 'token-1', connectionId: 'nacos-a',
  })

  assert.deepEqual(receipt.next, [])
  assert.equal(receipt.retryable, false)
})

test('should never replay a Nacos delete that timed out', () => {
  const receipt = thrown('nacos_config_write', timeout(), {
    action: 'delete', namespaceId: 'dev', group: 'ORDER_GROUP', dataId: 'order.yaml', previewToken: 'token-1', expectedMd5: 'md5-1', connectionId: 'nacos-a',
  })

  assert.deepEqual(receipt.next, [])
  assert.equal(receipt.retryable, false)
})

test('should narrow a Redis read timeout without inventing a limit', () => {
  const receipt = thrown('db_read', timeout(), { kind: 'key', name: 'order:1', connectionId: 'redis-a' })

  assert.equal(receipt.next[0].tool, 'db_read')
  assert.equal('limit' in receipt.next[0].args, false, 'Redis 没有行数上限，不能追加 limit')
  assert.equal(receipt.next[0].args.name, 'order:1', '原参数必须原样保留')
})

test('should narrow a Nacos read timeout without inventing a limit', () => {
  const receipt = thrown('db_read', timeout(), { kind: 'config', name: 'order.yaml', namespaceId: 'dev', group: 'ORDER_GROUP', connectionId: 'nacos-a' })

  assert.equal(receipt.next[0].tool, 'db_read')
  assert.equal('limit' in receipt.next[0].args, false, 'Nacos 分页与 SQL 行数无关，不能追加 limit')
})

test('should keep the Kafka default read size instead of widening it to the SQL cap', () => {
  const receipt = thrown('db_read', timeout(), { kind: 'topic', name: 'orders', partition: 0, connectionId: 'kafka-a' })

  assert.equal(receipt.next[0].tool, 'db_read')
  assert.equal('limit' in receipt.next[0].args, false, '未指定 limit 时不能把默认 20 条放大成 200 条')
})

test('should keep the requested SQL read size when the statement times out', () => {
  const receipt = thrown('db_read', timeout(), { kind: 'table', name: 'orders', limit: 10, connectionId: 'sql-a' })

  assert.equal(receipt.next[0].args.limit, 10, '只读超时只能收窄，不能扩大到来源上限')
})

test('should keep the plan limit when a read times out', async () => {
  const control = createControlledService({
    connections: [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'orders' })],
    queryOutcome: () => { throw timeout() },
  })
  const plan = { sessionId: OWNER, revision: 3, fields: { limit: 5 } }
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false, plans: { [OWNER]: plan } })

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', connectionId: 'sql-a' })

  assert.equal(receipt.ok, false)
  const next = receipt.next[0]
  assert.equal(next.tool, 'db_read')
  assert.ok(next.args.limit <= 5, `建议不得突破方案上限 5，实际 ${next.args.limit}`)
})

test('should not ask for history again when db_history itself lacks an identifier', async () => {
  const control = createControlledService({ connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })] })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })

  const receipt = await surface.invoke('db_history', {})

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'TASK_OR_EXECUTION_REQUIRED')
  assert.deepEqual((receipt.next ?? []).filter(step => step.tool === 'db_history'), [], '不能建议再次调用自身形成循环')
})

test('should keep v2 dedicated failures on the v2 status entry', async () => {
  const control = createControlledService({
    connections: [connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k', live: false })],
    loginOutcome: () => { throw Object.assign(new Error('未保存密码。'), { code: 'no-password' }) },
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })

  const receipt = await surface.invoke('kafka_produce', { topic: 'orders', value: 'v', connectionId: 'kafka-a' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.next[0].tool, 'db_status')
  assert.equal(JSON.stringify(receipt).includes('kafka_status'), false, '专属工具的失败建议不得回到已退场的 v1 名称')
})

test('should give the same advice when a failure is returned instead of thrown', () => {
  const cases = [
    {
      name: 'timeout-with-task',
      args: { command: 'UPDATE orders SET a = 1', taskId: 'task-7', connectionId: 'sql-a' },
      error: timeout(),
      record: { error: '查询超时。', category: 'timeout', code: 'timeout' },
    },
    {
      name: 'unknown-outcome-with-record',
      args: { command: 'UPDATE orders SET a = 1', connectionId: 'sql-a' },
      error: Object.assign(new Error('写入结果未知'), { effect: 'unknown', executionId: 'exec-7' }),
      record: { error: '写入结果未知', effect: 'unknown', executionId: 'exec-7' },
    },
    {
      name: 'missing-column',
      args: { sql: 'select status from apply_record', connectionId: 'sql-a' },
      error: Object.assign(new Error("Unknown column 'status'"), { errno: 1054 }),
      record: { error: "Unknown column 'status'", errno: 1054 },
    },
    {
      name: 'permission',
      args: { sql: 'select 1', connectionId: 'sql-a' },
      error: Object.assign(new Error('Access denied for user'), { errno: 1045 }),
      record: { error: 'Access denied for user', errno: 1045 },
    },
  ]

  for (const item of cases) {
    const thrownReceipt = thrown('database_execute_sql', item.error, item.args, {})
    const returnedReceipt = returned('database_execute_sql', item.args, item.record, {})
    assert.equal(returnedReceipt.category, thrownReceipt.category, `${item.name} 类别必须一致`)
    assert.equal(returnedReceipt.retryable, thrownReceipt.retryable, `${item.name} retryable 必须一致`)
    assert.deepEqual(returnedReceipt.next, thrownReceipt.next, `${item.name} 建议必须一致`)
  }
})

test('should not describe a discarded late result as not executed', () => {
  const receipt = thrown('database_execute_sql', Object.assign(new Error('连接已换代，迟到结果已丢弃。'), {
    lateResult: true,
    sql: 'update apply_record set state = 1',
  }), { sql: 'update apply_record set state = 1', connectionId: 'sql-a' }, {})

  assert.equal(receipt.category, 'unknown-outcome')
  assert.equal(receipt.attempt.sent, true, '迟到结果说明执行可能已经发生')
  assert.equal(/未执行|没有执行|未派发/.test(JSON.stringify(receipt)), false, '不能把迟到结果描述成未执行')
})

/* ---------------------------------------------------------------------------
 * F7-03：执行事实互相矛盾时，未知/迟到/部分成功优先于「未派发」，且双出口一致。
 * ------------------------------------------------------------------------- */

/** 互斥事实里只能有一个结论：结果未知一侧永远优先。 */
const CONFLICT_CASES = [
  {
    name: 'check-phase-with-unknown-status',
    error: () => Object.assign(new Error('写入结果未知。'), {
      phase: 'check', effect: 'none', executionStatus: 'unknown', executionId: 'exec-123',
    }),
    record: { error: '写入结果未知。', phase: 'check', effect: 'none', executionStatus: 'unknown', executionId: 'exec-123' },
  },
  {
    name: 'effect-none-with-late-result',
    error: () => Object.assign(new Error('迟到结果已丢弃。'), { effect: 'none', lateResult: true }),
    record: { error: '迟到结果已丢弃。', effect: 'none', lateResult: true },
  },
  {
    name: 'effect-unknown-with-check-phase',
    error: () => Object.assign(new Error('结果未知。'), { effect: 'unknown', phase: 'check' }),
    record: { error: '结果未知。', effect: 'unknown', phase: 'check' },
  },
]

test('should never replay a write when execution facts contradict each other', () => {
  for (const item of CONFLICT_CASES) {
    const args = { command: 'UPDATE orders SET status = 1', connectionId: 'sql-a' }
    const receipt = thrown('db_execute', item.error(), args)
    const returnedReceipt = returned('db_execute', args, item.record)

    for (const candidate of [receipt, returnedReceipt]) {
      assert.deepEqual(candidate.next.filter(step => step.tool === 'db_execute'), [], `${item.name} 不得建议重放写入`)
      assert.equal(candidate.retryable, false, `${item.name} 不得标记为可重试`)
      // 有真实执行标识就回看记录，没有就必须明确要求先核验且不给可执行建议。
      if (candidate.next.length > 0) assert.equal(candidate.next[0].tool, 'db_history', `${item.name} 只能回看执行记录`)
      else assert.match(String(candidate.help ?? ''), /无法定位本次执行记录/, `${item.name} 必须要求先核验`)
    }
    // 两个出口必须给出同一套建议。
    assert.deepEqual(returnedReceipt.next, receipt.next, `${item.name} 双出口建议必须一致`)
    assert.equal(returnedReceipt.retryable, receipt.retryable, `${item.name} 双出口 retryable 必须一致`)
    assert.equal(returnedReceipt.attempt?.sent, receipt.attempt?.sent, `${item.name} 双出口回执必须一致`)
  }
})

test('should treat effect=none alone as insufficient proof for a write', () => {
  // Arrange：只有 effect=none，没有 phase=check —— 只读查询已发出也可能报 none。
  const args = { command: 'UPDATE orders SET status = 1', connectionId: 'sql-a' }
  const receipt = thrown('db_execute', Object.assign(new Error('查询超时。'), { code: 'timeout', effect: 'none' }), args)

  // Assert：写操作不得原样重试
  assert.deepEqual(receipt.next, [], 'effect=none 不足以证明未派发')
  assert.equal(receipt.retryable, false)
})

test('should still allow a retry when a login timeout proves nothing was dispatched', () => {
  // Arrange：登录阶段失败带 phase=check/effect=none，业务语句一次都没发。
  const args = { command: 'UPDATE orders SET status = 1', connectionId: 'sql-a' }
  const receipt = thrown('db_execute', Object.assign(new Error('登录超时。'), {
    code: 'timeout', phase: 'check', effect: 'none',
  }), args)

  // Assert：这类未派发证据是可以重试的
  assert.equal(receipt.next[0]?.tool, 'db_execute')
  assert.deepEqual(receipt.next[0]?.args, args, '未派发时原参数可直接重试')
})

test('should point at history instead of replaying when a SQLite write timed out after dispatch', () => {
  // Arrange：worker-request 修正后的形状——已 postMessage 的写入超时按 unknown/receipt 上报。
  const args = { command: 'UPDATE orders SET status = 1', connectionId: 'sql-a' }
  const receipt = thrown('db_execute', Object.assign(new Error('写入超过 30 秒，结果未知，请核验，勿重复提交。'), {
    stage: 'execution', effect: 'unknown', phase: 'receipt', executionId: 'exec-sqlite',
  }), args)

  // Assert：只能回看历史
  assert.equal(receipt.next.length, 1)
  assert.equal(receipt.next[0].tool, 'db_history')
  assert.equal(receipt.next[0].args.executionId, 'exec-sqlite')
  assert.equal(receipt.retryable, false)
  assert.equal(receipt.attempt.sent, true, '回执也必须标记为已发出')
})

test('should never replay a partially succeeded batch from either exit', () => {
  const args = { command: 'UPDATE a SET x = 1; UPDATE b SET y = 2', connectionId: 'sql-a' }
  const facts = { steps: [{ statement: 'UPDATE a SET x = 1', status: 'succeeded' }, { statement: 'UPDATE b SET y = 2', status: 'failed' }] }

  const thrownReceipt = thrown('db_execute', Object.assign(new Error('第 2 条失败。'), { errno: 1146, ...facts }), args)
  const returnedReceipt = returned('db_execute', args, { error: '第 2 条失败。', errno: 1146, ...facts })

  for (const candidate of [thrownReceipt, returnedReceipt]) {
    assert.deepEqual(candidate.next.filter(step => step.tool === 'db_execute'), [], '已部分成功时不得重放整批')
    assert.equal(candidate.retryable, false)
  }
})
