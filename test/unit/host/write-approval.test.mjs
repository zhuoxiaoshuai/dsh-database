import test from 'node:test'
import assert from 'node:assert/strict'
import { createWriteApprover, writeDenied, WRITE_APPROVAL_SQL_MAX_CHARS, WRITE_APPROVAL_PARAMS_MAX_CHARS } from '../../../src/host/write-approval.ts'

const intent = { action: '执行 UPDATE', target: 'SIT · users', detail: 'update users set name=1' }

/** 假审计 sink：同步记录事件快照，返回成功；用于断言写入了什么、没写入什么。 */
function auditSink() {
  const events = []
  return {
    events,
    append(event) {
      events.push(event)
      return Promise.resolve(true)
    },
  }
}

test('the switch stays off by default: no approver, no prompt', () => {
  assert.equal(createWriteApprover({}, {}, { enabled: false, toolName: 'database_execute_sql' }), undefined)
})

test('an approved write returns quietly and passes the reason to the answerer', async () => {
  const seen = []
  const ctx = { approval: { async request(req) { seen.push(req); return 'allowed-once' } } }
  const approve = createWriteApprover(ctx, { agent: { id: 'a' } }, { enabled: true, toolName: 'database_execute_sql' })
  await approve(intent)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].toolName, 'database_execute_sql')
  assert.match(seen[0].reason, /执行 UPDATE/)
  assert.match(seen[0].reason, /SIT · users/)
  assert.match(seen[0].reason, /update users set name=1/)
})

test('a rejected write fails closed with the receipt markers that say "never sent"', async () => {
  const ctx = { approval: { async request() { return 'rejected' } } }
  const approve = createWriteApprover(ctx, {}, { enabled: true, toolName: 'database_execute_sql' })
  await assert.rejects(() => approve(intent), (error) => {
    assert.match(error.message, /拒绝/)
    assert.match(error.message, /未执行/)
    // effect:none / phase:check 让执行回执成为 sent=false、layer=prepare，AI 才不会重试。
    assert.equal(error.effect, 'none')
    assert.equal(error.phase, 'check')
    assert.equal(error.sent, false)
    assert.equal(error.code, 'POLICY_DENIED')
    return true
  })
})

test('a cancelled write is reported as cancelled, not as a failure', async () => {
  const ctx = { approval: { async request() { return 'cancelled' } } }
  const approve = createWriteApprover(ctx, {}, { enabled: true, toolName: 'database_execute_sql' })
  await assert.rejects(() => approve(intent), /取消.*未执行/)
})

test('the approval text shows connection, environment, target, full SQL, params and risk', async () => {
  const seen = []
  const ctx = { approval: { async request(req) { seen.push(req); return 'allowed-once' } } }
  const approve = createWriteApprover(ctx, {}, { enabled: true, toolName: 'database_execute_sql' })
  await approve({
    action: '执行写语句',
    target: 'SIT · schema app',
    connection: '订单库',
    environment: 'sit',
    schema: 'app',
    sql: 'UPDATE app.orders SET state = ? WHERE id = ?',
    params: ['paid', '1001'],
    risk: ['UPDATE 会修改数据', 'UPDATE 缺少 WHERE 条件，可能影响整表'],
  })
  const reason = seen[0].reason
  assert.match(reason, /订单库/)
  assert.match(reason, /SIT/)
  assert.match(reason, /schema app/)
  assert.match(reason, /UPDATE app\.orders SET state = \? WHERE id = \?/)
  assert.match(reason, /"paid"/)
  assert.match(reason, /"1001"/)
  assert.match(reason, /UPDATE 会修改数据/)
  assert.match(reason, /可能影响整表/)
})

test('an overlong SQL keeps the leading text and is marked as truncated within the limit', async () => {
  const seen = []
  const ctx = { approval: { async request(req) { seen.push(req); return 'allowed-once' } } }
  const approve = createWriteApprover(ctx, {}, { enabled: true, toolName: 'database_execute_sql' })
  const sql = `UPDATE records SET name = '${'x'.repeat(WRITE_APPROVAL_SQL_MAX_CHARS * 2)}'`
  await approve({ action: '执行写语句', target: 'SIT · schema app', sql, params: [], risk: ['UPDATE 会修改数据'] })
  const reason = seen[0].reason
  assert.match(reason, /已截断/)
  const displayed = reason.split('\n').find(line => line.startsWith('UPDATE records'))
  assert.ok(displayed, '截断后的 SQL 应单独成行')
  assert.ok(displayed.length <= WRITE_APPROVAL_SQL_MAX_CHARS, 'SQL 展示长度必须受固定上限约束')
  assert.ok(!displayed.includes('x'.repeat(WRITE_APPROVAL_SQL_MAX_CHARS)), '超长 SQL 不能整体展示')
})

test('an overlong parameter list is clipped and marked as truncated', async () => {
  const seen = []
  const ctx = { approval: { async request(req) { seen.push(req); return 'allowed-once' } } }
  const approve = createWriteApprover(ctx, {}, { enabled: true, toolName: 'database_execute_sql' })
  await approve({
    action: '执行写语句', target: 'SIT · schema app', sql: 'INSERT INTO records VALUES (?)',
    params: Array.from({ length: 200 }, (_, index) => `value-${index}`),
    risk: ['INSERT 会写入数据'],
  })
  const reason = seen[0].reason
  assert.match(reason, /已截断/)
  const paramsLine = reason.split('\n').find(line => line.startsWith('绑定参数'))
  assert.ok(paramsLine, '绑定参数应单独成行')
  assert.ok(paramsLine.length <= WRITE_APPROVAL_PARAMS_MAX_CHARS, '参数展示长度必须受固定上限约束')
})

test('without an approver the write is refused instead of silently allowed', async () => {
  const approve = createWriteApprover({}, {}, { enabled: true, toolName: 'database_execute_sql' })
  await assert.rejects(() => approve(intent), /没有可用的审批方/)
})

test('writeDenied carries the same shape for every family', () => {
  const error = writeDenied('x')
  assert.equal(error.effect, 'none')
  assert.equal(error.phase, 'check')
  assert.equal(error.code, 'POLICY_DENIED')
})

test('should append a pending event when approval is requested', async () => {
  const audit = auditSink()
  const ctx = { approval: { async request() { return 'allowed-once' } } }
  const approve = createWriteApprover(ctx, {}, { enabled: true, toolName: 'database_execute_sql', audit })

  await approve(intent)

  assert.equal(audit.events.length, 2, '发起审批与批准各一条')
  assert.equal(audit.events[0].kind, 'approval-pending')
  assert.equal(audit.events[0].outcome, 'pending')
  assert.equal(audit.events[0].source, 'sql', '未指定来源时回退 sql')
  assert.equal(audit.events[0].action, intent.action)
  assert.equal(audit.events[0].target, intent.target)
})

test('should append an allowed event when the approver returns allowed-once', async () => {
  const audit = auditSink()
  const ctx = { approval: { async request() { return 'allowed-once' } } }
  const approve = createWriteApprover(ctx, {}, { enabled: true, toolName: 'database_execute_sql', audit })

  await approve(intent)

  assert.equal(audit.events.at(-1).kind, 'write-allowed')
  assert.equal(audit.events.at(-1).outcome, 'allowed')
})

test('should append a denied event with reason rejected when the user rejects', async () => {
  const audit = auditSink()
  const ctx = { approval: { async request() { return 'rejected' } } }
  const approve = createWriteApprover(ctx, {}, { enabled: true, toolName: 'database_execute_sql', audit })

  await assert.rejects(() => approve(intent), (error) => {
    assert.equal(error.code, 'POLICY_DENIED', '原错误形状必须保持不变')
    return true
  })
  assert.equal(audit.events.at(-1).kind, 'write-denied')
  assert.equal(audit.events.at(-1).outcome, 'denied')
  assert.equal(audit.events.at(-1).reason, 'rejected')
})

test('should append a no-approver denial when no approver is available', async () => {
  const audit = auditSink()
  const approve = createWriteApprover({}, {}, { enabled: true, toolName: 'database_execute_sql', audit })

  await assert.rejects(() => approve(intent), /没有可用的审批方/)

  assert.equal(audit.events.length, 1)
  assert.equal(audit.events[0].kind, 'write-denied')
  assert.equal(audit.events[0].outcome, 'denied')
  assert.equal(audit.events[0].reason, 'no-approver')
})

test('should not audit anything when no sink is provided', async () => {
  const ctx = { approval: { async request() { return 'allowed-once' } } }
  const approve = createWriteApprover(ctx, {}, { enabled: true, toolName: 'database_execute_sql' })

  await assert.doesNotReject(() => approve(intent), '未传 audit 时批准流程保持原样')

  const rejectCtx = { approval: { async request() { return 'rejected' } } }
  const rejectApprove = createWriteApprover(rejectCtx, {}, { enabled: true, toolName: 'database_execute_sql' })
  await assert.rejects(() => rejectApprove(intent), (error) => {
    assert.equal(error.code, 'POLICY_DENIED')
    return true
  })
})

test('should never leak sql or params into audit events', async () => {
  const audit = auditSink()
  const ctx = { approval: { async request() { return 'allowed-once' } } }
  const approve = createWriteApprover(ctx, {}, { enabled: true, toolName: 'database_execute_sql', audit })
  const sql = 'UPDATE app.orders SET state = ? WHERE id = ?'
  const params = ['paid', '1001']

  await approve({ action: '执行写语句', target: 'SIT · schema app', sql, params, detail: '敏感细节' })

  assert.ok(audit.events.length > 0)
  for (const event of audit.events) {
    assert.ok(!('sql' in event), '审计事件不得包含 sql 字段')
    assert.ok(!('params' in event), '审计事件不得包含 params 字段')
    const text = JSON.stringify(event)
    assert.ok(!text.includes(sql), '审计事件不得包含 SQL 原文')
    assert.ok(!text.includes('"paid"'), '审计事件不得包含参数值')
    assert.ok(!text.includes('敏感细节'), '审计事件不得包含 detail')
  }
})
