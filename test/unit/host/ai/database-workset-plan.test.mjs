/**
 * 契约单测：`database-workset-plan.ts` 自身。
 *
 * 与 `ai-v2-workset-*.test.mjs` 的分工：那两份用 `plans` 替身证明派发链路的参数落地；
 * 这里直测**真实 provider 的投影与拒绝分支**，即工作集 `worksetPlans.read` 的下游契约：
 * 未确认 / 非本机环境 / 条目字段透传 / 每次重读。
 *
 * 方案不限定连接：provider 只交会话版本与条目 `fields`，不投影任何连接清单。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { databaseWorksetPlanProvider, databaseWorksetPlanSource } from '../../../../src/host/database-workset-plan.ts'

const SESSION = 'session-1'

/** 假宿主 ctx：只实现 `get`（第二参是 strict，不是缺省值），与真实 Workset 注册的服务形状一致。 */
function contextOf({ plan, withPlans = true, withEntries = false, read } = {}) {
  return {
    get(name) {
      if (name === 'worksetPlans') {
        if (!withPlans) return undefined
        return { read: read ?? (id => (id === SESSION && plan !== undefined ? structuredClone(plan) : undefined)) }
      }
      if (name === 'worksetEntries') return withEntries ? { register: () => () => {} } : undefined
      return undefined
    },
  }
}

const planOf = ({ entries = [], revision = 3, environmentId = 'local', injectedTools = ['db_read'] } = {}) => ({
  revision, environment: { id: environmentId }, injectedTools, entries,
})

const dbEntry = (fields) => [{ plugin: 'dsh-db-suite', ...(fields === undefined ? {} : { fields }) }]

test('should report the workset plan source by probing worksetPlans first', () => {
  assert.equal(databaseWorksetPlanSource(contextOf({ withPlans: false })), 'none')
  assert.equal(databaseWorksetPlanSource(contextOf({ withPlans: false, withEntries: true })), 'entries-only')
  assert.equal(databaseWorksetPlanSource(contextOf({ plan: planOf() })), 'plans')
})

test('should return undefined when the session has no confirmed plan', () => {
  // 旧版工作集没有服务；新版服务对未确认会话返回 undefined。
  assert.equal(databaseWorksetPlanProvider(contextOf({ withPlans: false }))(SESSION), undefined)
  assert.equal(databaseWorksetPlanProvider(contextOf({ plan: undefined }))(SESSION), undefined)
})

test('should pass through the session id and revision when the plan is confirmed', () => {
  const plan = planOf({ revision: 7, entries: [] })

  const snapshot = databaseWorksetPlanProvider(contextOf({ plan }))(SESSION)

  assert.equal(snapshot.sessionId, SESSION)
  assert.equal(snapshot.revision, 7)
  assert.equal('fields' in snapshot, false, '方案没为本插件建条目时只有版本，没有默认值')
  // 连接清单不参与方案：快照里不允许出现目标/连接字段。
  assert.deepEqual(Object.keys(snapshot).sort(), ['revision', 'sessionId'])
})

test('should carry the entry fields as-is for the dispatcher to interpret', () => {
  const fields = { schema: 'shop', limit: 200, publish: 'model' }
  const plan = planOf({ entries: dbEntry(fields) })

  const snapshot = databaseWorksetPlanProvider(contextOf({ plan }))(SESSION)

  assert.deepEqual(snapshot.fields, fields)
})

test('should ignore legacy instance keys left over in old records', () => {
  // 旧版方案条目可能还带着实例/目标字样：provider 不读它们，也不再据此投影连接。
  const plan = planOf({
    entries: [{
      plugin: 'dsh-db-suite',
      instances: [{ id: 'sql-a', children: ['orders'] }],
      instance: { id: 'sql-a' },
      fields: { schema: 'shop' },
    }],
  })

  const snapshot = databaseWorksetPlanProvider(contextOf({ plan }))(SESSION)

  assert.deepEqual(snapshot.fields, { schema: 'shop' })
  assert.deepEqual(Object.keys(snapshot).sort(), ['fields', 'revision', 'sessionId'])
})

test('should take fields only from the dsh-db-suite entry', () => {
  const plan = planOf({
    entries: [
      { plugin: 'dsh-web-suite', fields: { schema: 'web' } },
      { plugin: 'dsh-db-suite', fields: { schema: 'shop' } },
    ],
  })

  assert.deepEqual(databaseWorksetPlanProvider(contextOf({ plan }))(SESSION).fields, { schema: 'shop' })
})

test('should reject a plan bound to a non-local environment', () => {
  const plan = planOf({ entries: dbEntry({ schema: 'shop' }), environmentId: 'staging' })

  assert.throws(
    () => databaseWorksetPlanProvider(contextOf({ plan }))(SESSION),
    error => error.code === 'WORKSET_PLAN_UNAVAILABLE'
      && error.category === 'permission-denied'
      && error.phase === 'check'
      && error.effect === 'none'
      && error.retryable === false,
  )
})

test('should re-read the plan on every call so a revision change is observable', () => {
  const read = (() => {
    let revision = 3
    return () => {
      const plan = planOf({ revision, entries: dbEntry({ schema: 'shop' }) })
      revision += 2
      return plan
    }
  })()
  const provider = databaseWorksetPlanProvider(contextOf({ read }))

  assert.equal(provider(SESSION).revision, 3)
  assert.equal(provider(SESSION).revision, 5, '等待后复核必须看到新版本，不能缓存')
})