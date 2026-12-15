/**
 * F5-04 · 工作集方案接入实际派发。
 *
 * 方案只做三件事：校验环境、约束版本、把条目 `fields` 里的业务参数补成派发参数。
 * 它**不限定连接**——没有「方案内目标」，用哪个连接一律由调用参数决定。
 * 这里一律走候选工具注册入口（surface.invoke），只断言受控服务记录的派发参数与次数。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { OWNER, createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'

const calls = control => control.dispatch.filter(record => record.method !== 'ensureAiConnection')

/** 方案条目字段：只认 schema / limit / publish / database / namespaceId / group / topic。 */
function planOf(overrides = {}) {
  return { sessionId: OWNER, revision: 3, fields: { schema: 'shop', limit: 200 }, ...overrides }
}

function surfaceOf({ plan, connections } = {}) {
  const control = createControlledService({
    connections: connections ?? [
      connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' }),
    ],
  })
  const surface = createSurface({
    service: control.service,
    extras: [registerV2CandidateTools],
    v1: false,
    ...(plan === undefined ? {} : { plans: { [OWNER]: plan } }),
  })
  return { control, surface }
}

test('should narrow an oversized read to the plan limit before dispatch', async () => {
  const { control, surface } = surfaceOf({ plan: planOf() })

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', limit: 500 })

  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  const sql = calls(control).filter(record => record.method === 'runSharedQuery')
  assert.equal(sql.length, 1)
  assert.equal(sql[0].connectionId, 'sql-a')
  assert.equal(sql[0].limit, 200, '实际派发的行数上限必须按方案字段收窄')
  assert.equal(sql[0].schema, 'shop', '未显式给 schema 时用方案字段默认值')
})

test('should keep a smaller requested read unchanged', async () => {
  const { control, surface } = surfaceOf({ plan: planOf() })

  await surface.invoke('db_read', { kind: 'table', name: 'orders', limit: 10 })

  const sql = calls(control).filter(record => record.method === 'runSharedQuery')
  assert.equal(sql[0].limit, 10)
})

test('should not add a limit to a Redis key read', async () => {
  const { control, surface } = surfaceOf({
    plan: planOf({ fields: { limit: 200 } }),
    connections: [connectionOf({ id: 'redis-a', name: '缓存', dialect: 'redis', generation: 'gen-r', database: '2' })],
  })

  const receipt = await surface.invoke('db_read', { kind: 'key', name: 'order:1' })

  assert.equal(receipt.ok !== false, true, JSON.stringify(receipt))
  const reads = calls(control).filter(record => record.method === 'executeRedisReadTool')
  assert.equal(reads.length, 1)
  assert.equal('limit' in reads[0].input, false, 'Redis 不接受 limit，方案不能追加')
})

test('should cap a Kafka read at its own maximum instead of the plan value', async () => {
  const { control, surface } = surfaceOf({
    plan: planOf({ fields: { limit: 1000 } }),
    connections: [connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' })],
  })

  const receipt = await surface.invoke('db_read', { kind: 'topic', name: 'orders', partition: 0, from: 'BEGINNING', limit: 500 })

  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  const sent = calls(control).filter(record => record.method === 'executeText')
  assert.equal(sent.length, 1)
  assert.match(sent[0].text, /limit[= ]200/i, 'Kafka 单次读取上限是 200')
})

test('should dispatch to a connection the plan never mentions', async () => {
  // 方案不限定连接：条目里没有第二个连接的任何信息，也照样可以派发。
  const { control, surface } = surfaceOf({
    plan: planOf(),
    connections: [
      connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' }),
      connectionOf({ id: 'sql-b', name: '报表库', generation: 'gen-b' }),
    ],
  })

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', connectionId: 'sql-b' })

  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  const sql = calls(control).filter(record => record.method === 'runSharedQuery')
  assert.equal(sql.length, 1)
  assert.equal(sql[0].connectionId, 'sql-b')
})

test('should resolve a connection by its name under a plan', async () => {
  const { control, surface } = surfaceOf({ plan: planOf() })

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', target: '订单库' })

  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  const sql = calls(control).filter(record => record.method === 'runSharedQuery')
  assert.equal(sql[0].connectionId, 'sql-a')
})

test('should reject conflicting explicit conditions under a plan', async () => {
  const { control, surface } = surfaceOf({
    plan: planOf(),
    connections: [
      connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' }),
      connectionOf({ id: 'sql-b', name: '报表库', generation: 'gen-b' }),
    ],
  })

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', connectionId: 'sql-a', target: '报表库' })

  assert.equal(receipt.code, 'TARGET_CONFLICT')
  assert.equal(control.state.logins, 0)
  assert.equal(calls(control).length, 0)
})

test('should reject a stale generation instead of replacing it with the current one', async () => {
  const { control, surface } = surfaceOf({ plan: planOf() })

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', connectionId: 'sql-a', generation: 'gen-old' })

  assert.equal(receipt.code, 'CONNECTION_STALE')
  assert.equal(control.state.logins, 0)
  assert.equal(calls(control).length, 0)
})

test('should stop the dispatch when the plan revision changes during login', async () => {
  const plan = planOf()
  const control = createControlledService({
    connections: [connectionOf({ id: 'sql-a', name: '订单库', live: false, generation: undefined, database: 'order_db' })],
    loginOutcome: () => {
      // 登录等待期间方案换版：旧方案补出的参数与上限不得继续派发。
      plan.revision += 1
      control.connections[0].live = true
      control.connections[0].generation = 'gen-new'
    },
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false, plans: { [OWNER]: plan } })

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders' })

  assert.equal(receipt.code, 'PLAN_CHANGED', `${JSON.stringify(receipt)} logins=${control.state.logins}`)
  assert.equal(receipt.expectedRevision, 3)
  assert.equal(receipt.currentRevision, 4)
  assert.equal(receipt.retryable, false, '方案换版后同一参数必然再被拒，不得标记可重试')
  assert.equal(control.state.logins, 1)
  assert.equal(calls(control).length, 0, '换版后业务零派发')
})

test('should keep the original behavior when no plan is provided', async () => {
  const { control, surface } = surfaceOf()

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', limit: 10, connectionId: 'sql-a' })

  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  const sql = calls(control).filter(record => record.method === 'runSharedQuery')
  assert.equal(sql[0].connectionId, 'sql-a')
  assert.equal(sql[0].limit, 10)
  assert.equal(control.state.logins, 0)
})

test('should report defaultsSource workset when the plan schema differs from the connection default', async () => {
  // Arrange：连接默认库 order_db，方案字段默认库 shop —— 两者不同，来源判定才有区分度。
  const { control, surface } = surfaceOf({ plan: planOf() })

  // Act
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders' })

  // Assert：实际派发值必须等于方案值，且来源如实写 workset。
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  const sql = calls(control).filter(record => record.method === 'runSharedQuery')
  assert.equal(sql[0].schema, 'shop', '实际派发参数必须等于方案值')
  assert.equal(receipt.defaultsSource, 'workset')
})

test('should report defaultsSource connection when no plan supplies a schema', async () => {
  // Arrange：无方案，连接自身声明默认库 order_db。
  const { control, surface } = surfaceOf()

  // Act
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', connectionId: 'sql-a' })

  // Assert：值来自连接默认库，来源不能凭空写成 workset。
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  const sql = calls(control).filter(record => record.method === 'runSharedQuery')
  assert.equal(sql[0].schema, 'order_db')
  assert.equal(receipt.defaultsSource, 'connection')
})

test('should report defaultsSource none when the request names the schema itself', async () => {
  // Arrange：请求显式给 schema，没有用到任何默认值。
  const { control, surface } = surfaceOf()

  // Act
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', connectionId: 'sql-a', schema: 'app' })

  // Assert
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  const sql = calls(control).filter(record => record.method === 'runSharedQuery')
  assert.equal(sql[0].schema, 'app')
  assert.equal(receipt.defaultsSource, 'none')
})

test('should also report defaultsSource on the execute path', async () => {
  // Arrange：方案字段给了默认 schema。
  const { control, surface } = surfaceOf({ plan: planOf() })

  // Act
  const receipt = await surface.invoke('db_execute', { command: 'UPDATE orders SET status = 1', connectionId: 'sql-a' })

  // Assert：执行入口同样打来源标签，且与实际派发的 schema 一致。
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  const sql = calls(control).filter(record => record.method === 'runSharedQuery')
  assert.equal(sql[0].schema, 'shop')
  assert.equal(receipt.defaultsSource, 'workset')
})

test('should take publish from the plan fields on the execute path', async () => {
  const { control, surface } = surfaceOf({ plan: planOf({ fields: { schema: 'shop', publish: 'model' } }) })

  const receipt = await surface.invoke('db_execute', { command: 'UPDATE orders SET status = 1', connectionId: 'sql-a' })

  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  const sql = calls(control).filter(record => record.method === 'runSharedQuery')
  // 共享查询层把 publish=model 记成 purpose=verify（harness 直接回放 purpose）。
  assert.equal(sql[0].publish, 'verify')
})

test('should reject an explicit publish that contradicts the plan fields', async () => {
  const { control, surface } = surfaceOf({ plan: planOf({ fields: { publish: 'model' } }) })

  const receipt = await surface.invoke('db_execute', { command: 'UPDATE orders SET status = 1', connectionId: 'sql-a', publish: 'workbench' })

  assert.equal(receipt.code, 'TARGET_CONFLICT', JSON.stringify(receipt))
  assert.equal(control.state.logins, 0)
  assert.deepEqual(calls(control), [])
})

/* ------------------------------------------------------------------ *
 * F6-01：有效读取上限统一计算
 *
 * 方案只剩一个行数上限（条目字段 `limit`）：cap = min(方案上限, 来源上限)，
 * 实际值 = min(请求值 ?? 来源默认值, cap)。断言的是**实际派发参数**。
 * ------------------------------------------------------------------ */

const FAMILY_CONNECTION = {
  sql: () => connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' }),
  redis: () => connectionOf({ id: 'redis-a', name: '订单库', dialect: 'redis', generation: 'gen-r', database: '0' }),
  kafka: () => connectionOf({ id: 'kafka-a', name: '订单库', dialect: 'kafka', generation: 'gen-k' }),
  nacos: () => connectionOf({ id: 'nacos-a', name: '订单库', dialect: 'nacos', generation: 'gen-n' }),
}

function matrixSurface(options = {}) {
  const family = options.family ?? 'sql'
  const fields = {
    ...(family === 'sql' ? { schema: 'shop' } : {}),
    ...(options.planLimit === undefined ? {} : { limit: options.planLimit }),
  }
  const control = createControlledService({
    connections: [FAMILY_CONNECTION[family]()],
    queryOutcome: options.queryOutcome,
    ...(options.textOutcome === undefined ? {} : { textOutcome: options.textOutcome }),
  })
  const surface = createSurface({
    service: control.service,
    extras: [registerV2CandidateTools],
    v1: false,
    plans: { [OWNER]: { sessionId: OWNER, revision: 3, fields } },
  })
  return { control, surface }
}

const LIMIT_CASES = [
  { id: 'S01', family: 'sql', tool: 'db_read', expect: 500, cap: 500 },
  { id: 'S02', family: 'sql', tool: 'db_read', planLimit: 200, expect: 200, cap: 200 },
  { id: 'S03', family: 'sql', tool: 'db_read', planLimit: 50, asked: 100, expect: 50, cap: 50 },
  { id: 'S04', family: 'sql', tool: 'db_read', planLimit: 50, asked: 10, expect: 10, cap: 50 },
  { id: 'S05', family: 'sql', tool: 'db_execute', planLimit: 100, expect: 100, cap: 100 },
  { id: 'S06', family: 'kafka', tool: 'db_read', expect: 20, cap: 200 },
  { id: 'S07', family: 'kafka', tool: 'db_read', planLimit: 100, expect: 20, cap: 100 },
  { id: 'S08', family: 'kafka', tool: 'db_read', planLimit: 5, expect: 5, cap: 5 },
  { id: 'S09', family: 'kafka', tool: 'db_read', planLimit: 500, asked: 500, expect: 200, cap: 200 },
]

function matrixArgs(row) {
  if (row.tool === 'db_execute') {
    return { kind: 'command', command: 'SELECT * FROM orders', ...(row.asked === undefined ? {} : { limit: row.asked }) }
  }
  if (row.family === 'kafka') {
    return { kind: 'topic', name: 'order-events', partition: 0, from: 'BEGINNING', ...(row.asked === undefined ? {} : { limit: row.asked }) }
  }
  return { kind: 'table', name: 'orders', ...(row.asked === undefined ? {} : { limit: row.asked }) }
}

for (const row of LIMIT_CASES) {
  const shape = `plan=${row.planLimit ?? '——'} asked=${row.asked ?? '——'}`
  test(`should dispatch ${row.expect} rows when ${row.id} runs with ${shape}`, async () => {
    // Arrange
    const { control, surface } = matrixSurface(row)

    // Act
    const receipt = await surface.invoke(row.tool, matrixArgs(row))

    // Assert
    assert.equal(receipt.ok, true, `${row.id} 失败：${JSON.stringify(receipt)}`)
    if (row.family === 'kafka') {
      const sent = calls(control).filter(record => record.method === 'executeText')
      assert.equal(sent.length, 1, `${row.id}: Kafka 读取必须只派发一次`)
      assert.match(sent[0].text, new RegExp(`PEEK .* LIMIT ${row.expect}(\\s|$)`), `${row.id}: PEEK 必须带实际条数`)
      // F7-06：Kafka 回执也要声明实际条数与上限，否则模型会以为请求的条数生效。
      assert.deepEqual(receipt.applied, {
        requestedLimit: row.asked ?? null,
        effectiveLimit: row.expect,
        limitCap: row.cap,
        reason: 'WORKSET_LIMIT',
      }, `${row.id}: 回执必须说明实际条数与方案上限`)
    } else {
      const sql = calls(control).filter(record => record.method === 'runSharedQuery')
      assert.equal(sql.length, 1, `${row.id}: 只派发一次查询`)
      assert.equal(sql[0].limit, row.expect, `${row.id}: 派发参数里的行数上限`)
      if (row.tool === 'db_read') {
        assert.match(sql[0].sql, new RegExp(`LIMIT ${row.expect} OFFSET 0`), `${row.id}: 分页子句必须对应实际行数`)
      } else {
        // 执行入口按用户 SQL 原样派发，上限只体现在 limit 参数上。
        assert.equal(sql[0].sql, 'SELECT * FROM orders', `${row.id}: 不得改写用户提供的 SQL 文本`)
      }
      assert.deepEqual(receipt.applied, {
        requestedLimit: row.asked ?? null,
        effectiveLimit: row.expect,
        limitCap: row.cap,
        reason: 'WORKSET_LIMIT',
      }, `${row.id}: 回执必须说明实际用了多少行与上限`)
    }
  })
}

test('should not advise raising the Kafka limit past the plan limit', async () => {
  // Arrange：方案上限 10 条，worker 回执既不完整也给不出可推进的 offset。
  const { control, surface } = matrixSurface({
    family: 'kafka',
    planLimit: 10,
    textOutcome: () => ({ complete: false, messages: [] }),
  })

  // Act
  const receipt = await surface.invoke('db_read', { kind: 'topic', name: 'order-events', partition: 0, from: 'BEGINNING' })

  // Assert：条数与上限必须回写，且不得劝「放宽 limit」越过方案上限
  assert.deepEqual(receipt.applied, { requestedLimit: null, effectiveLimit: 10, limitCap: 10, reason: 'WORKSET_LIMIT' }, JSON.stringify(receipt))
  assert.match(String(receipt.help), /方案上限 10/, '必须说明已按方案上限读取')
  assert.match(String(receipt.help), /不会突破/, '不得建议提高超过方案上限的 limit')
  for (const step of Array.isArray(receipt.next) ? receipt.next : []) {
    if (typeof step.args?.limit === 'number') assert.ok(step.args.limit <= 10, `建议不得放大到 ${step.args.limit}`)
  }
  assert.equal(calls(control).filter(record => record.method === 'executeText').length, 1)
})

test('should leave a Redis key read without any limit when the plan sets one', async () => {
  const { control, surface } = matrixSurface({ family: 'redis', planLimit: 50 })

  const receipt = await surface.invoke('db_read', { kind: 'key', name: 'order:1' })

  assert.equal(receipt.ok !== false, true, JSON.stringify(receipt))
  const reads = calls(control).filter(record => record.method === 'executeRedisReadTool')
  assert.equal(reads.length, 1, 'L14: 只派发一次 Redis 读取')
  assert.equal('limit' in reads[0].input, false, 'L14: Redis 不接受 limit')
  assert.equal(receipt.applied, undefined, 'L14: 没有 limit 语义就不给 applied')
})

test('should leave a Nacos config read without any limit when the plan sets one', async () => {
  const { control, surface } = matrixSurface({ family: 'nacos', planLimit: 50 })

  const receipt = await surface.invoke('db_read', { kind: 'config', name: 'order.yaml', namespaceId: 'public', group: 'DEFAULT_GROUP' })

  assert.equal(receipt.ok !== false, true, JSON.stringify(receipt))
  const native = calls(control).filter(record => record.method === 'sourceNative')
  assert.equal(native.length, 1, 'L15: 只派发一次 Nacos 读取')
  assert.equal('limit' in native[0].input, false, 'L15: Nacos 不接受 limit')
  assert.equal(receipt.applied, undefined)
})

test('should leave a Redis command without any limit when the plan sets one', async () => {
  const { control, surface } = matrixSurface({ family: 'redis', planLimit: 50 })

  const receipt = await surface.invoke('db_execute', { kind: 'redis', command: 'GET order:1', connectionId: 'redis-a' })

  assert.equal(receipt.ok !== false, true, JSON.stringify(receipt))
  const sent = calls(control).filter(record => record.method === 'executeText')
  assert.equal(sent.length, 1, 'L16: 只派发一次 Redis 命令')
  assert.equal(sent[0].text, 'GET order:1', 'Redis 命令文本不能被追加任何参数')
  assert.equal(receipt.applied, undefined)
})

test('should fill the Nacos namespace and group from the plan fields', async () => {
  const control = createControlledService({
    connections: [FAMILY_CONNECTION.nacos()],
    historyOutcome: () => ({ records: [] }),
  })
  const surface = createSurface({
    service: control.service,
    extras: [registerV2CandidateTools],
    v1: false,
    plans: { [OWNER]: { sessionId: OWNER, revision: 3, fields: { namespaceId: 'sit-ns', group: 'ORDER_GROUP' } } },
  })

  const receipt = await surface.invoke('db_read', { kind: 'config', name: 'order.yaml' })

  assert.equal(receipt.ok !== false, true, JSON.stringify(receipt))
  const native = calls(control).filter(record => record.method === 'sourceNative')
  assert.equal(native.length, 1)
  assert.equal(native[0].input.namespaceId, 'sit-ns')
  assert.equal(native[0].input.group, 'ORDER_GROUP')
})

test('should reject limit 0 when the plan would otherwise fall back to the Kafka default', async () => {
  const { control, surface } = matrixSurface({ family: 'kafka', planLimit: 100 })

  const receipt = await surface.invoke('db_read', { kind: 'topic', name: 'order-events', partition: 0, from: 'BEGINNING', limit: 0 })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS', `${JSON.stringify(receipt)}`)
  assert.equal(control.state.logins, 0)
  assert.deepEqual(calls(control), [], '非法 limit 不得静默换成默认值后派发')
})

test('should reject a negative limit when it is not a positive integer', async () => {
  const { control, surface } = matrixSurface({ family: 'kafka', planLimit: 100 })

  const receipt = await surface.invoke('db_read', { kind: 'topic', name: 'order-events', partition: 0, from: 'BEGINNING', limit: -1 })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS', `${JSON.stringify(receipt)}`)
  assert.deepEqual(calls(control), [])
})

test('should not silently floor a fractional limit when it is not an integer', async () => {
  const { control, surface } = matrixSurface({ family: 'kafka', planLimit: 100 })

  const receipt = await surface.invoke('db_read', { kind: 'topic', name: 'order-events', partition: 0, from: 'BEGINNING', limit: 3.7 })

  assert.equal(receipt.ok, false, '小数 limit 必须被拒绝，不能被抹成 3 后派发')
  assert.deepEqual(calls(control), [])
})

test('should not accept a numeric string as limit when the plan could default it', async () => {
  const { control, surface } = matrixSurface({ family: 'sql', planLimit: 100 })

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', limit: '10' })

  assert.equal(receipt.ok, false, '字符串 limit 不能被当成数字使用')
  assert.equal(control.state.logins, 0)
  assert.deepEqual(calls(control), [])
})

test('should not suggest a larger limit when the effective cap is already reached', async () => {
  // Arrange：方案上限 50，适配器报告结果被截断
  const truncated = (input, executionId) => ({
    executionId, status: 'succeeded', sql: input.sql, tables: [],
    model: { columns: ['n'], rows: [['1']], rowCount: 1, truncated: true, elapsedMs: 1 },
    result: { columns: ['n'], rows: [['1']], truncated: true, elapsedMs: 1 },
  })
  const { control, surface } = matrixSurface({ family: 'sql', planLimit: 50, queryOutcome: truncated })

  // Act
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders' })

  // Assert
  assert.equal(calls(control).filter(record => record.method === 'runSharedQuery').length, 1)
  assert.equal(receipt.applied.effectiveLimit, 50)
  assert.deepEqual(receipt.next, [], '已到上限时不能再建议调大 limit')
  assert.match(String(receipt.guidance), /50/, '必须说明已达有效上限')
})