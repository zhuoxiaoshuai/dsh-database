/**
 * AI 工具基线调用助手（仅测试用，不进入产品包）。
 *
 * 两个层次：
 * 1. `createSurface()` 走**真实注册包装层**：`aiToolRegistration` + 各源真实模块
 *    （sql/redis/kafka/nacos），因此 settle、统一失败信封、截断提升、目标解析、
 *    登录与代次校验全部是真实现；只把 ConnectionService 换成受控服务，
 *    以便逐次记录「实际目标、派发参数、派发次数」。
 * 2. `createRealHost()` 走**真实 ConnectionService + 受控 Worker**：至少一条路径
 *    真的穿过调度、Worker 交换与执行记录，避免全部结论只来自替身。
 *
 * 记录口径（对应方案第 2 节「分开计量」）：
 * - modelCalls：模型可见的工具调用次数（本助手的调用次数）
 * - dispatch：Host 侧服务方法的派发次数与参数（相当于 Worker 派发）
 * - driver：受控 Worker 实际收到的请求（由 Worker 打点文件统计）
 */
import { aiToolRegistration } from '../../src/host/ai-tool-registration.ts'
import { sourceAiModules } from '../../src/host/data-sources/ai-modules.ts'
import { ExecutionStore } from '../../src/host/execution-store.ts'
import { registerDatabase } from '../../src/host/register.ts'
import { registerV2CandidateTools } from '../../src/host/ai-tools-v2.ts'

const OWNER = 'conversation-a'

/** 受控服务里的连接：同时满足 ConnectionRef 与 Connection 两种读模型。 */
export function connectionOf(overrides = {}) {
  const dialect = overrides.dialect ?? 'mysql'
  const base = {
    id: 'conn-1',
    name: '主库',
    dialect,
    family: dialect === 'redis' || dialect === 'kafka' || dialect === 'nacos' ? dialect : 'sql',
    live: true,
    generation: 'gen-1',
    environment: 'sit',
    readOnly: false,
    database: 'app',
    version: 'fixture-1',
    health: 'ready',
    lastActive: false,
    hasPassword: true,
    settings: { username: 'reader', database: 'app', environment: 'sit' },
    workbench: { aiDocument: { controller: 'ai', revision: 1 } },
  }
  return { ...base, ...overrides }
}

/**
 * 受控服务：实现 SqlAiPort / RedisAiPort / NacosAiPort 的并集。
 * 每个方法都追加一条 dispatch 记录，调用方据此断言目标与次数。
 */
export function createControlledService(options = {}) {
  const connections = options.connections ?? [connectionOf()]
  const dispatch = []
  const state = {
    logins: 0,
    documents: new Map(),
    sharedQueries: new Map(),
    executions: 0,
    catalog: options.catalog,
    queryOutcome: options.queryOutcome,
    textOutcome: options.textOutcome,
    redisResult: options.redisResult,
    nacosResult: options.nacosResult,
    nacosOutcome: options.nacosOutcome,
    loginOutcome: options.loginOutcome,
    importResult: options.importResult,
    templates: options.templates ?? emptyTemplates(),
    /** 连接文件夹树：只影响「列连接」的展示与筛选，不参与目标解析。 */
    folders: options.folders,
  }
  const record = (method, entry) => {
    const call = { method, ...entry }
    dispatch.push(call)
    return call
  }
  const documentFor = (id) => {
    if (!state.documents.has(id)) state.documents.set(id, { text: '', controller: 'ai', revision: 1, sourceId: 'sql' })
    return state.documents.get(id)
  }
  const service = {
    storageDegraded: false,
    templates: state.templates,
    refs: () => connections.map(item => ({ ...item })),
    list: () => connections.map(item => ({ ...item })),
    snapshot: () => ({ connections: connections.map(item => ({ ...item })), ...(state.folders?.length ? { folders: state.folders.map(item => ({ ...item })) } : {}), lastActiveId: connections.find(item => item.lastActive)?.id }),
    ensureAiConnection: async (id) => { state.logins += 1; record('ensureAiConnection', { connectionId: id }); return state.loginOutcome?.(id) },
    getSharedQuery: (id) => state.sharedQueries.get(id) ?? { sql: '', schema: '', revision: 1, controller: 'ai' },
    importConnections: (items) => {
      record('importConnections', { count: Array.isArray(items) ? items.length : 0 })
      return state.importResult ?? { created: [], skipped: [] }
    },
    getExecutionDocument: (id) => ({ ...documentFor(id) }),
    updateExecutionDocument: (id, text, source, expectedRevision, generation, context) => {
      const current = documentFor(id)
      const next = { ...current, text, revision: current.revision + 1, controller: source === 'ai' ? current.controller : 'user' }
      if (context !== undefined) next.context = context
      state.documents.set(id, next)
      record('updateExecutionDocument', { connectionId: id, generation, text, source, expectedRevision })
      return { ...next }
    },
    executeText: async (request) => {
      const executionId = `exec-${++state.executions}`
      record('executeText', { connectionId: request.connectionId, generation: request.generation, text: request.text, initiator: request.initiator })
      // 允许按调用返回真实形状（Kafka 的 nextCursor、peek 的 messages/complete 等）。
      return state.textOutcome?.(request, executionId) ?? { ok: true, executionId, status: 'succeeded', text: request.text, columns: ['n'], rows: [['1']], rowCount: 1, truncated: false, elapsedMs: 1 }
    },
    executeRedisReadTool: async (owner, id, generation, operation, input) => {
      record('executeRedisReadTool', { connectionId: id, generation, operation, input })
      return state.redisResult ?? { keys: [], cursor: '0', complete: true }
    },
    sourceNative: async (request) => {
      record('sourceNative', { connectionId: request.connectionId, generation: request.generation, action: request.action, input: request.input })
      return state.nacosOutcome?.(request) ?? state.nacosResult ?? { ok: true }
    },
    executeCatalogTool: async (owner, id, generation, input, signal, callId, rootCallId) => {
      record('executeCatalogTool', { connectionId: id, generation, input })
      return state.catalog?.(input, { connectionId: id, generation }) ?? {
        items: [{ name: 'app' }], more: false, source: 'stub', collectedAt: '2026-12-12T00:00:00.000Z', sql: 'SHOW DATABASES',
      }
    },
    runSharedQuery: async (input) => {
      const executionId = `exec-${++state.executions}`
      record('runSharedQuery', { connectionId: input.connectionId, generation: input.generation, schema: input.schema, sql: input.sql, limit: input.limit, publish: input.purpose })
      return state.queryOutcome?.(input, executionId) ?? {
        executionId,
        status: 'succeeded',
        sql: input.sql,
        tables: [],
        model: { columns: ['n'], rows: [['1']], rowCount: 1, truncated: false, elapsedMs: 1 },
        result: { columns: ['n'], rows: [['1']], truncated: false, elapsedMs: 1 },
      }
    },
  }
  return { service, state, connections, dispatch, OWNER }
}

function emptyTemplates() {
  return {
    list: () => [],
    libraryCount: () => 0,
    getTidy: () => undefined,
    get: () => undefined,
    search: () => [],
    searchKnowledge: () => [],
    getKnowledge: () => undefined,
    clusterKnowledge: () => [],
    clusterPublished: () => [],
    publishFromSql: () => undefined,
    proposeTidy: () => undefined,
    publishKnowledge: () => undefined,
  }
}

/**
 * 真实注册包装层：与 `register.ts` 的 gatedContext 同构，但把 route 一并记下来。
 * 每个 key 只注册一次（与生产去重规则一致）。
 * `extras` 用于候选工具（如 v2）：只在测试装配里注册，生产注册链不感知。
 * `plans` 是模拟宿主下发的可信工作集方案：按 sessionId 读取，传入的是同一个对象，
 * 测试可以在等待期间改 `revision` 验证「换版后不再派发」。
 * `planFor` / `planSource` 用于接**真实**方案提供器与能力探测（`database-workset-plan.ts`）：
 * 传 `plans` 是替身，传 `planFor` 才是生产形状；`planSource` 只影响 db_status 的状态来源。
 */
export function createSurface({ service, executions, validOwner = id => id === OWNER, owner = OWNER, extras = [], approvals, audit, plans, planFor, planSource, v1 = true } = {}) {
  const tools = new Map()
  const routes = new Map()
  const store = executions ?? new ExecutionStore(undefined, 'async')
  const base = aiToolRegistration(tool => { tools.set(tool.name, tool) }, service, validOwner)
  const register = (raw, route) => {
    routes.set(raw.name, route)
    return base(raw, route)
  }
  // 审批/审计只影响测试装配：注入后才能证明写操作确实经过审批与审计。
  const ctx = {
    defineTool: undefined,
    tools: { register },
    ...(approvals ? { writeApproval: approvals } : {}),
    ...(audit ? { audit } : {}),
  }
  const readPlan = planFor ?? (plans === undefined ? undefined : sessionId => plans[sessionId])
  const extraOptions = {
    ...(readPlan === undefined ? {} : { planFor: readPlan }),
    ...(planSource === undefined ? {} : { planSource }),
  }
  const seen = new Set()
  if (v1) for (const id of sourceAiModules.ids()) {
    const module = sourceAiModules.get(id)
    if (seen.has(module.key)) continue
    seen.add(module.key)
    module.register(ctx, service, store, validOwner, () => [])
  }
  for (const registerExtra of extras) registerExtra(ctx, service, store, validOwner, () => [], extraOptions)
  // 供断言使用的最小执行上下文；owner 决定会话隔离。
  const execution = (extra = {}) => ({
    agent: { session: { id: extra.owner ?? owner } },
    callId: extra.callId ?? 'call-1',
    rootCallId: extra.rootCallId ?? 'root-1',
    signal: extra.signal ?? new AbortController().signal,
  })
  /** 调用一次工具并把 JSON 字符串解析回来；非 JSON 原样返回。 */
  const invoke = async (name, args = {}, extra = {}) => {
    const tool = tools.get(name)
    if (!tool) throw new Error(`工具未注册：${name}`)
    const raw = await tool.execute(args, execution(extra))
    if (typeof raw !== 'string') return raw
    try { return JSON.parse(raw) } catch { return raw }
  }
  return { tools, routes, invoke, execution, executions: store, service, owner }
}

/** 把注册结果归一化成可比对的快照：名称、参数、路由、描述字节数。 */
export function describeSurface(surface, { probeArgs = [{}, { sql: '' }, { sql: 'SELECT 1' }] } = {}) {
  const tools = [...surface.tools.values()].map(tool => {
    const route = surface.routes.get(tool.name)
    const schema = tool.parameters ?? {}
    const properties = schema.properties ?? {}
    // defineTool 把逐属性 required 收进根级 required 数组，不能按属性读。
    const requiredKeys = Array.isArray(schema.required) ? schema.required : []
    return {
      name: tool.name,
      description: tool.description ?? '',
      descriptionBytes: Buffer.byteLength(tool.description ?? '', 'utf8'),
      schemaBytes: Buffer.byteLength(JSON.stringify({ name: tool.name, description: tool.description, parameters: schema }), 'utf8'),
      outputType: tool.output?.schema?.type ?? null,
      concurrencySafe: typeof tool.isConcurrencySafe === 'function',
      route: route === undefined ? null : route.kind === 'local'
        ? { kind: 'local' }
        : { kind: 'connection', family: route.family, conditional: typeof route.requiresConnection === 'function' },
      // 条件连接工具：记录探针参数下的判定，避免「有 sql 才需要连接」这类语义被静默改掉。
      requiresConnectionWhen: typeof route?.requiresConnection === 'function'
        ? probeArgs.map(args => route.requiresConnection(args) === true)
        : null,
      parameters: Object.fromEntries(Object.keys(properties).map(key => {
        const node = properties[key]
        return [key, {
          type: node.type ?? (node.oneOf ? 'oneOf' : 'unknown'),
          required: requiredKeys.includes(key),
          ...(Array.isArray(node.enum) ? { enum: [...node.enum] } : {}),
          ...(node.oneOf ? { oneOf: node.oneOf.map(item => item.type ?? 'unknown') } : {}),
          ...(node.additionalProperties !== undefined ? { additionalProperties: node.additionalProperties } : {}),
          descriptionBytes: Buffer.byteLength(node.description ?? '', 'utf8'),
        }]
      })),
    }
  })
  tools.sort((left, right) => left.name.localeCompare(right.name))
  return {
    toolCount: tools.length,
    duplicateNames: tools.length - new Set(tools.map(tool => tool.name)).size,
    tools,
  }
}

/**
 * 真实 ConnectionService + 受控 Worker。
 * `dispatchLog` 由 Worker 侧打点（见 test/fixtures/database-worker.mjs 的 ?dispatch=），
 * 用来区分「Host 派发」与「驱动真的收了一次请求」。
 */
export function createRealHost({ workerUrl, options, extra = {} }) {
  const routes = new Map()
  const tools = new Map()
  const host = {
    sessions: { get: id => id === OWNER ? { id } : undefined },
    connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) },
    webServer: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path) } },
    tools: { register: tool => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    get() { return undefined },
    on() { return () => {} },
    ...extra,
  }
  const registration = registerDatabase(host, workerUrl, options)
  return {
    registration, routes, tools,
    invoke: async (name, args = {}, call = {}) => {
      const tool = tools.get(name)
      if (!tool) throw new Error(`工具未注册：${name}`)
      const raw = await tool.execute(args, {
        agent: { session: { id: call.owner ?? OWNER } },
        callId: call.callId ?? 'call-1',
        rootCallId: call.rootCallId ?? 'root-1',
        signal: call.signal ?? new AbortController().signal,
      })
      if (typeof raw !== 'string') return raw
      try { return JSON.parse(raw) } catch { return raw }
    },
  }
}

export { OWNER }

/**
 * F6-03 §3.1 的统一混合工作集：本地 sql-a/sql-b/redis-a/kafka-a/nacos-a 五个连接，
 * 外加同样本地、同样可用的 sql-c。后续用例复用这一份，避免每个文件各造一套连接表。
 *
 * 方案不再限定连接：计划只带条目字段（方案级默认值），因此这里给的是
 * 一组能同时作用在 SQL/Redis/Nacos 上的业务默认值；**没有** targets/instances/alias。
 * sql-a 与 sql-b 同名（订单数据库），用来验证「同名歧义必须拒绝猜」。
 */
export function mixedWorksetFixture(overrides = {}) {
  const connections = [
    connectionOf({ id: 'sql-a', name: '订单数据库', generation: 'gen-sql-a', database: 'order_db', environment: 'sit' }),
    connectionOf({ id: 'sql-b', name: '订单数据库', generation: 'gen-sql-b', database: 'order_uat', environment: 'uat' }),
    connectionOf({ id: 'redis-a', name: '订单缓存', dialect: 'redis', generation: 'gen-redis-a', database: '2', environment: 'sit' }),
    connectionOf({ id: 'kafka-a', name: '订单消息', dialect: 'kafka', generation: 'gen-kafka-a', environment: 'sit' }),
    connectionOf({ id: 'nacos-a', name: '订单配置', dialect: 'nacos', generation: 'gen-nacos-a', environment: 'sit' }),
    connectionOf({ id: 'sql-c', name: '订单历史库', generation: 'gen-sql-c', database: 'order_history', environment: 'sit' }),
  ]
  const plan = overrides.plan ?? {
    sessionId: OWNER,
    revision: 5,
    fields: { limit: 50, database: '2', namespaceId: 'dev', group: 'ORDER_GROUP' },
  }
  return { plan, connections }
}

/** 用统一混合工作集装配候选注册面：真实注册包装 + 受控服务 + 模拟可信方案提供器。 */
export function createMixedWorksetSurface(options = {}) {
  const fixture = mixedWorksetFixture(options)
  const control = createControlledService({
    connections: fixture.connections,
    catalog: options.catalog,
    queryOutcome: options.queryOutcome,
    textOutcome: options.textOutcome,
    redisResult: options.redisResult,
    nacosResult: options.nacosResult,
    loginOutcome: options.loginOutcome,
  })
  const surface = createSurface({
    service: control.service,
    extras: [registerV2CandidateTools],
    v1: false,
    plans: { [OWNER]: fixture.plan },
    ...(options.approvals ? { approvals: options.approvals } : {}),
  })
  return { control, surface, plan: fixture.plan, connections: fixture.connections }
}

/** 业务派发的「主请求」方法：一次调用里最接近真实业务的记录。 */
const PRIMARY_METHODS = ['runSharedQuery', 'executeText', 'executeRedisReadTool', 'sourceNative', 'executeCatalogTool']

/** PEEK 命令里的实际条数：Kafka 回执不返回 applied，只能从派发文本核对。 */
function peekLimit(text) {
  const match = typeof text === 'string' ? text.match(/LIMIT\s+(\d+)\s*$/i) : null
  return match === null ? undefined : Number(match[1])
}

/** 实际请求参数：只挑与派发语义有关的字段，避免把整条记录塞进断言。 */
function actualArgsOf(record) {
  if (record === undefined) return undefined
  const picked = {}
  for (const key of ['connectionId', 'generation', 'schema', 'limit', 'text', 'operation', 'action', 'input']) {
    if (record[key] !== undefined) picked[key] = record[key]
  }
  return { method: record.method, ...picked }
}

/**
 * 门禁二/三共用的事实采集器：把一次调用收成一条完整记录，只旁听受控服务的 dispatch，
 * 不改任何已有助手语义。字段与任务书 §门禁二 一一对应。
 *
 * `approvals` 传调用方自己的审批计数数组（由 `() => async () => { approvals.push(...) }` 填充）。
 */
export async function traceInvocation({ surface, control, plan, tool, args = {}, extra = {}, approvals } = {}) {
  const beforeDispatch = control.dispatch.length
  const beforeApprovals = approvals === undefined ? 0 : approvals.length
  const receipt = await surface.invoke(tool, args, extra)
  const dispatched = control.dispatch.slice(beforeDispatch)
  const business = dispatched.filter(record => record.method !== 'ensureAiConnection')
  const target = receipt !== null && typeof receipt === 'object' ? receipt.target : undefined
  const primary = business.find(record => PRIMARY_METHODS.includes(record.method))
  const sqlCall = business.find(record => record.method === 'runSharedQuery')
  const textCall = business.find(record => record.method === 'executeText')
  return {
    request: { tool, args },
    revision: plan === undefined ? undefined : plan.revision,
    connectionId: target?.connectionId ?? business[0]?.connectionId,
    generation: target?.generation ?? business[0]?.generation,
    /** 生效上限：SQL 读来自 applied.limitCap，Kafka 只能从 PEEK 文本反推。 */
    effectiveCap: receipt?.applied?.limitCap,
    effectiveLimit: receipt?.applied?.effectiveLimit ?? sqlCall?.limit ?? peekLimit(textCall?.text),
    logins: dispatched.filter(record => record.method === 'ensureAiConnection').length,
    approvals: approvals === undefined ? 0 : approvals.length - beforeApprovals,
    documentUpdates: business.filter(record => record.method === 'updateExecutionDocument').length,
    businessCount: business.length,
    /** 实际请求参数：主业务方法 + 与派发有关的字段。 */
    actual: actualArgsOf(primary),
    dispatched: business,
    receipt,
  }
}
