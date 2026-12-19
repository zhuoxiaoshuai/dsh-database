import test from 'node:test'
import assert from 'node:assert/strict'
import { createWriteApprover, WRITE_APPROVAL_MAX_ANCESTOR_DEPTH } from '../../../src/host/write-approval.ts'

const intent = {
  action: '执行 UPDATE',
  target: 'SIT · users',
  environment: 'sit',
  sql: 'UPDATE users SET name = ? WHERE id = ?',
  params: ['张三', '1001'],
}

/** 造一个带 session.header 的完整 agent（注册表里保存的形状）。 */
function sessionAgent(id, { origin, parentSession } = {}) {
  return { id, session: { id, header: { origin, parentSession } } }
}

/** 假注册表：只实现被测代码需要的 get。 */
function registryOf(...agents) {
  const byId = new Map(agents.map(agent => [agent.id, agent]))
  return { get: id => byId.get(id), list: () => [...byId.values()] }
}

/** 假 ctx：get('agents') 返回假注册表，approval 记录收到的请求。 */
function contextWith({ registry, decide = async () => 'allowed-once' } = {}) {
  const seen = []
  const ctx = {
    get(name, strict) {
      if (name === 'agents' && strict === false) return registry
      return undefined
    },
    approval: { async request(req) { seen.push(req); return decide(req) } },
  }
  return { ctx, seen }
}

test('should route a subagent write approval to the nearest non-subagent ancestor when the caller is a subagent', async () => {
  const main = sessionAgent('main')
  const middle = sessionAgent('middle', { origin: 'subagent', parentSession: 'main' })
  const leaf = sessionAgent('leaf', { origin: 'subagent', parentSession: 'middle' })
  const { ctx, seen } = contextWith({ registry: registryOf(main, middle, leaf) })
  const approve = createWriteApprover(ctx, { agent: { session: { id: 'leaf' } } }, { enabled: true, toolName: 'database_execute_sql' })

  await approve(intent)

  assert.equal(seen.length, 1)
  assert.equal(seen[0].agent, main, '审批必须落在最近的非子代理祖先上')
  assert.match(seen[0].reason, /由子任务发起（当前子会话：leaf）/)
})

test('should fall back to the current agent when the parent session is missing from the registry', async () => {
  const leaf = sessionAgent('leaf', { origin: 'subagent', parentSession: 'destroyed' })
  const { ctx, seen } = contextWith({ registry: registryOf(leaf) })
  const approve = createWriteApprover(ctx, { agent: { session: { id: 'leaf' } } }, { enabled: true, toolName: 'database_execute_sql' })

  await approve(intent)

  assert.equal(seen[0].agent, leaf, '祖先缺失时回退当前子代理')
  assert.doesNotMatch(seen[0].reason, /由子任务发起/, '没有发生上溯就不标注子任务')
})

test('should use the execution agent when the agent registry is unavailable', async () => {
  const executionAgent = { session: { id: 'solo' } }
  const { ctx, seen } = contextWith({})
  const approve = createWriteApprover(ctx, { agent: executionAgent }, { enabled: true, toolName: 'database_execute_sql' })

  await approve(intent)

  assert.equal(seen[0].agent, executionAgent)
  assert.doesNotMatch(seen[0].reason, /由子任务发起/)
})

test('should fail closed with POLICY_DENIED and skip execution when no approver exists', async () => {
  let executed = false
  const ctx = { get: () => undefined }
  const approve = createWriteApprover(ctx, { agent: { session: { id: 'sub' } } }, { enabled: true, toolName: 'database_execute_sql' })

  await assert.rejects(async () => {
    await approve(intent)
    executed = true
  }, error => {
    assert.equal(error.code, 'POLICY_DENIED')
    assert.equal(error.effect, 'none')
    assert.match(error.message, /没有可用的审批方/)
    return true
  })
  assert.equal(executed, false, '没有审批方时不得继续执行写入')
})

test('should refuse the write when the target answerer rejects or cancels', async () => {
  for (const verdict of ['rejected', 'cancelled']) {
    const main = sessionAgent('main')
    const sub = sessionAgent('sub', { origin: 'subagent', parentSession: 'main' })
    const { ctx } = contextWith({ registry: registryOf(main, sub), decide: async () => verdict })
    const approve = createWriteApprover(ctx, { agent: { session: { id: 'sub' } } }, { enabled: true, toolName: 'database_execute_sql' })

    await assert.rejects(() => approve(intent), error => {
      assert.equal(error.code, 'POLICY_DENIED')
      assert.equal(error.effect, 'none')
      assert.match(error.message, verdict === 'rejected' ? /拒绝/ : /取消/)
      return true
    })
  }
})

test('should stop ascending after the depth cap and fall back to the current subagent', async () => {
  const limit = WRITE_APPROVAL_MAX_ANCESTOR_DEPTH
  // 构造 limit + 1 个连续子代理，主会话位于第 limit + 1 跳，超出上限不可达。
  const subs = Array.from({ length: limit + 1 }, (_, index) => sessionAgent(`sub-${index}`, {
    origin: 'subagent',
    parentSession: index === limit ? 'main' : `sub-${index + 1}`,
  }))
  const main = sessionAgent('main')
  const { ctx, seen } = contextWith({ registry: registryOf(main, ...subs) })
  const approve = createWriteApprover(ctx, { agent: { session: { id: 'sub-0' } } }, { enabled: true, toolName: 'database_execute_sql' })

  await approve(intent)

  assert.equal(seen[0].agent, subs[0], '超过深度上限后回退当前子代理，不能继续上溯')
  assert.doesNotMatch(seen[0].reason, /由子任务发起/)
})
