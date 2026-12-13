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
    snapshot: () => ({ connections: connections.map(item => ({ ...item })), lastActiveId: connections.find(item => item.lastActive)?.id }),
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
 */
export function createSurface({ service, executions, validOwner = id => id === OWNER, owner = OWNER, extras = [], approvals, audit, v1 = true } = {}) {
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
  const seen = new Set()
  if (v1) for (const id of sourceAiModules.ids()) {
    const module = sourceAiModules.get(id)
    if (seen.has(module.key)) continue
    seen.add(module.key)
    module.register(ctx, service, store, validOwner, () => [])
  }
  for (const registerExtra of extras) registerExtra(ctx, service, store, validOwner, () => [])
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
