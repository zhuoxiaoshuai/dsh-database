import test from 'node:test'
import assert from 'node:assert/strict'
import { createReadonlyQueryPool } from '../../../src/host/query-pool.mjs'
import { mysqlConnectionConfig } from '../../../src/host/data-sources/mysql/connection.mjs'
import { mysqlProvider } from '../../../src/host/data-sources/mysql/index.mjs'
import { oracleProvider } from '../../../src/host/data-sources/oracle/index.mjs'
import { oceanbaseOracleProvider } from '../../../src/host/data-sources/oceanbase-oracle/index.mjs'
import { sameDocumentResultTarget, documentResult, ownsDocumentResult, sqlDisplay, matchesResultOwner } from '../../../src/shared/query-sync.ts'
import { controlExecutionDocument, emptyExecutionDocument, sameStringMap, updateExecutionDocument, withExecutionDocumentContext } from '../../../src/shared/execution-document.ts'
import { EXECUTION_TYPES, isDisplayHistoryExecution, isInternalExecutionType, isUserVisibleQueryType } from '../../../src/shared/execution.ts'
import { catalogToolFailure } from '../../../src/host/sql-catalog-operation.ts'
import { statusForSession, statusRoute } from '../../../src/host-contract.ts'
import { createRequestScope } from '../../../src/client/workspace/parts/request-scope.ts'

// ---- connection-stability.test.mjs ----
{
function poolWith(overrides = {}) {
  let created = 0
  const destroyed = []
  const pool = createReadonlyQueryPool({
    size: 1, idleProbeMs: 0,
    create: async () => ({ id: ++created }),
    prepare: async () => {}, reset: async () => {},
    destroy: async conn => { destroyed.push(conn.id) },
    ...overrides,
  })
  return { pool, destroyed, created: () => created }
}

test('an idle SQL session is reused without running a preflight probe', async () => {
  let probes = 0
  const {pool, created} = poolWith({ping:async()=>{probes++;throw new Error('slow ping')}})
  await (await pool.acquire('app')).release()
  const next = await pool.acquire('app')
  assert.equal(probes,0)
  assert.equal(created(),1)
  await next.release(); await pool.close()
})

test('MySQL keeps TCP keepalive on with an explicit initial delay and lets callers override it', () => {
  const config = mysqlConnectionConfig({ host: 'db', port: 3306, username: 'u', password: 'p' })
  assert.equal(config.enableKeepAlive, true)
  assert.equal(config.keepAliveInitialDelay, 30_000)
  assert.equal(mysqlConnectionConfig({ host: 'db', port: 3306, username: 'u', password: 'p' }, { keepAliveInitialDelay: 5_000 }).keepAliveInitialDelay, 5_000)
})

test('MySQL recovery is decided by error codes, not by message text', () => {
  const { recovery } = mysqlProvider
  const lockWait = Object.assign(new Error('Lock wait timeout exceeded; try restarting transaction'), { code: 'ER_LOCK_WAIT_TIMEOUT', errno: 1205, fatal: false })
  assert.equal(recovery.discardOnTimeout(lockWait), false)
  assert.equal(recovery.isFatalCatalog(lockWait), false)
  assert.equal(recovery.isFatalQuery(Object.assign(new Error("Unknown column 'is_closed' in 'where clause'"), { code: 'ER_BAD_FIELD_ERROR', fatal: false })), false)
  assert.equal(recovery.isFatalQuery(Object.assign(new Error('Connection lost: The server closed the connection.'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true })), true)
  assert.equal(recovery.isFatalCatalog(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', fatal: true })), true)
  // 语句超时：会话要丢弃（协议状态不确定），但连接不算丢失，不得降级或触发重连。
  const statementTimeout = Object.assign(new Error('Query inactivity timeout'), { code: 'PROTOCOL_SEQUENCE_TIMEOUT' })
  assert.equal(recovery.discardOnTimeout(statementTimeout), true)
  assert.equal(recovery.isFatalCatalog(statementTimeout), false)
  assert.equal(recovery.isFatalQuery(statementTimeout, {}), false)
})

test('Oracle and OceanBase query recovery ignore generic words in SQL error text', () => {
  const plain = new Error("ORA-00904: \"IS_CLOSED\": invalid identifier")
  assert.equal(oracleProvider.recovery.isFatalQuery(plain), false)
  const generic = Object.assign(new Error('Query was cancelled by the user closed window'), {})
  assert.equal(oceanbaseOracleProvider.recovery.isFatalCatalog(generic), false)
  assert.equal(oceanbaseOracleProvider.recovery.discardOnTimeout(Object.assign(new Error('lock timeout'), {})), false)
  assert.equal(oceanbaseOracleProvider.recovery.isFatalCatalog(Object.assign(new Error('bridge down'), { code: 'OB_BRIDGE_CLOSED' })), true)
})
}

// ---- document-result-boundary.test.mjs ----
{
const identity = { conversationId: 's', connectionId: 'c', sourceId: 'mysql', generation: 'g',
  context: { schema: 'app' }, queryRevision: 3, documentText: 'SELECT 1; SELECT 2', executedSql: 'SELECT 2', initiator: 'user' }
const document = { sourceId: 'mysql', text: identity.documentText, context: identity.context, revision: 3, controller: 'user' }
const owner = { conversationId: 's', connectionId: 'c', generation: 'g', document }
const result = { columns: ['x'], rows: [['2']], elapsedMs: 1, truncated: false }
test('live result requires complete captured identity and source payload', () => {
  const envelope = { identity, executionId: 'e', result }
  assert.equal(documentResult(envelope), envelope)
  for (const patch of [{ identity: undefined }, { result: null }, { result: {} }, { result: [] }, { executionId: '' }])
    assert.equal(documentResult({ ...envelope, ...patch }), undefined)
  assert.equal(documentResult({ ...envelope, identity: { ...identity, context: { schema: 4 } } }), undefined)
})
test('user execution envelopes do not require an AI conversation owner', () => {
  const { conversationId: _conversationId, ...userIdentity } = identity
  const envelope = { identity: userIdentity, executionId: 'user-execution', result }
  assert.equal(documentResult(envelope), envelope)
  assert.equal(ownsDocumentResult(userIdentity, owner), true)
  assert.equal(sameDocumentResultTarget(userIdentity, owner), true)
  assert.equal(documentResult({ ...envelope, identity: { ...userIdentity, initiator: 'ai' } }), undefined)
  for (const patch of [{ connectionId: 'other' }, { generation: 'other' }, { context: { schema: 'other' } }, { queryRevision: 4 }, { documentText: 'SELECT 2' }])
    assert.equal(ownsDocumentResult({ ...userIdentity, ...patch }, owner), false)
})
test('selection belongs to full document; target/revision/controller/source/session/generation all constrain current result', () => {
  assert.equal(ownsDocumentResult(identity, owner), true)
  for (const patch of [{ conversationId: 'other' }, { generation: 'g2' }, { connectionId: 'd' }, { unsaved: true }])
    assert.equal(ownsDocumentResult(identity, { ...owner, ...patch }), false)
  for (const patch of [{ sourceId: 'oracle' }, { context: { schema: 'other' } }, { revision: 4 }, { text: 'SELECT 2' }])
    assert.equal(ownsDocumentResult(identity, { ...owner, document: { ...document, ...patch } }), false)
  assert.equal(ownsDocumentResult({ ...identity, initiator: 'ai' }, owner), false)
})
test('SQL renderer target comes from original identity, not toolbar', () => {
  const projected = sqlDisplay({ identity, executionId: 'e', result })
  assert.equal(projected.schema, 'app'); assert.equal(projected.executedSql, 'SELECT 2')
  assert.equal(sqlDisplay({ identity: { ...identity, sourceId: 'redis' }, executionId: 'e', result: {} }), undefined)
})


test('accepted snapshots survive edits, saves and takeover but never cross targets', () => {
  for (const patch of [{ text: 'SELECT edited' }, { revision: 4 }, { controller: 'user' }]) {
    assert.equal(sameDocumentResultTarget({ ...identity, initiator: 'ai' }, { ...owner, document: { ...document, ...patch } }), true)
    assert.equal(ownsDocumentResult({ ...identity, initiator: 'ai' }, { ...owner, document: { ...document, ...patch } }), false)
  }
  for (const patch of [{ generation: 'new' }, { conversationId: 'new' }, { connectionId: 'new' }, { document: { ...document, sourceId: 'oracle' } }, { document: { ...document, context: { schema: 'other' } } }])
    assert.equal(sameDocumentResultTarget(identity, { ...owner, ...patch }), false)
})
}

// ---- execution-state-matrix.test.mjs ----
{
test('document edits, takeover and return follow one revision lane', () => {
  const empty = emptyExecutionDocument('mysql')
  assert.deepEqual(empty, { sourceId: 'mysql', text: '', context: {}, revision: 1, controller: 'ai' })

  const published = updateExecutionDocument(empty, 'SELECT 1', 'ai', 1)
  assert.deepEqual(published, { sourceId: 'mysql', text: 'SELECT 1', context: {}, revision: 2, controller: 'ai', controllerReason: 'ai-publish' })

  // The same text under the same controller is a no-op that keeps the revision.
  assert.equal(updateExecutionDocument(published, 'SELECT 1', 'ai', 2), published)

  // A stale revision never writes.
  assert.throws(() => updateExecutionDocument(published, 'SELECT 2', 'ai', 1), /已变化/)

  // User takeover takes control and bumps the revision exactly once.
  const taken = updateExecutionDocument(published, 'SELECT 2', 'user', 2)
  assert.deepEqual(taken, { ...published, text: 'SELECT 2', revision: 3, controller: 'user', controllerReason: 'user-edit' })

  // AI cannot overwrite a user-controlled editor.
  assert.throws(() => updateExecutionDocument(taken, 'SELECT 3', 'ai', 3), /接管/)

  // System updates keep the controller and its reason.
  const system = updateExecutionDocument(taken, 'SELECT 4', 'system', 3)
  assert.deepEqual(system, { ...taken, text: 'SELECT 4', revision: 4 })

  // Returning to the AI hands control back exactly once.
  const returned = controlExecutionDocument(system, 'ai')
  assert.deepEqual(returned, { ...system, revision: 5, controller: 'ai', controllerReason: 'return-ai' })
  assert.equal(controlExecutionDocument(returned, 'ai'), returned)

  // Context patches are atomic and revision-guarded; an unchanged patch keeps the revision.
  const patched = withExecutionDocumentContext(returned, { schema: 'app' }, 5)
  assert.deepEqual(patched, { ...returned, context: { schema: 'app' }, revision: 6 })
  assert.equal(withExecutionDocumentContext(patched, { schema: 'app' }, 6), patched)
  assert.throws(() => withExecutionDocumentContext(patched, { schema: 'other' }, 5), /已变化/)
})

test('result adoption survives edits but never crosses a target or takeover boundary', () => {
  const document = { sourceId: 'mysql', text: 'SELECT 1', context: { schema: 'app' }, revision: 4, controller: 'ai' }
  const owner = { connectionId: 'c1', generation: 'g1', conversationId: 'conv', document }
  const identity = {
    conversationId: 'conv', connectionId: 'c1', generation: 'g1', sourceId: 'mysql', context: { schema: 'app' },
    queryRevision: 4, documentText: 'SELECT 1', executedSql: 'SELECT 1', initiator: 'ai',
  }
  const ownerTuple = {
    conversationId: 'conv', connectionId: 'c1', generation: 'g1', context: document.context,
    sql: document.text, queryRevision: document.revision, controller: document.controller,
  }

  assert.equal(matchesResultOwner(identity, ownerTuple), true)
  assert.equal(ownsDocumentResult(identity, owner), true)

  // An AI result never lands on a user-owned document; a user run does.
  assert.equal(matchesResultOwner({ ...identity, initiator: 'ai' }, { ...ownerTuple, controller: 'user' }), false)
  assert.equal(matchesResultOwner({ ...identity, initiator: 'user' }, { ...ownerTuple, controller: 'user' }), true)

  // Identity drift drops the result.
  for (const patch of [{ queryRevision: 3 }, { sql: 'SELECT 2' }, { context: { schema: 'other' } },
    { generation: 'g2' }, { connectionId: 'c2' }, { conversationId: 'other' }]) {
    assert.equal(matchesResultOwner({ ...identity }, { ...ownerTuple, ...patch }), false, JSON.stringify(patch))
  }

  // Unsaved documents own nothing.
  assert.equal(ownsDocumentResult(identity, { ...owner, unsaved: true }), false)
  assert.equal(ownsDocumentResult(identity, { ...owner, document: { ...document, text: 'SELECT 9' } }), false)

  // Displayed receipts survive an edit, but never a changed target.
  assert.equal(sameDocumentResultTarget(identity, { ...owner, document: { ...document, text: 'SELECT 9', revision: 9 } }), true)
  assert.equal(sameDocumentResultTarget(identity, { ...owner, document: { ...document, context: { schema: 'other' } } }), false)
  assert.equal(sameDocumentResultTarget(identity, { ...owner, generation: 'g2' }), false)
  // Takeover is an ownership rule, not a target change.
  assert.equal(sameDocumentResultTarget({ ...identity, initiator: 'ai' }, { ...owner, document: { ...document, controller: 'user' } }), true)
})

test('结果归属只认完整 context，两套入口对同一输入给出一致结论', () => {
  const document = { sourceId: 'mysql', text: 'SELECT 1', context: { schema: 'app' }, revision: 4, controller: 'ai' }
  const owner = { connectionId: 'c1', generation: 'g1', conversationId: 'conv', document }
  const identity = {
    conversationId: 'conv', connectionId: 'c1', generation: 'g1', sourceId: 'mysql', context: { schema: 'app' },
    queryRevision: 4, documentText: 'SELECT 1', executedSql: 'SELECT 1', initiator: 'ai',
  }
  // resultOwner() 统一后只带完整 context；mysql/oracle 不再有 schema 形状的归属判定。
  for (const [label, resultPatch, contextPatch, expected] of [
    ['同一目标', {}, undefined, true],
    ['空 schema 目标仍按完整 map 匹配', { context: { schema: '' } }, { schema: '' }, true],
    ['结果缺少 context', { context: undefined }, undefined, false],
    ['结果只带 schema 快照', { context: undefined, schema: 'app' }, undefined, false],
    ['结果 context 多出的键不能被 schema 相等掩盖', { context: { schema: 'app', database: '1' } }, undefined, false],
    ['结果 context 缺少 schema 键', { context: {} }, undefined, false],
    ['结果目标漂移', { context: { schema: 'other' } }, undefined, false],
    ['文档 context 多出的键同样不被掩盖', {}, { schema: 'app', database: '1' }, false],
    ['文档目标漂移', {}, { schema: 'other' }, false],
    ['空 map 与缺少 schema 键不等价', { context: {} }, { schema: '' }, false],
  ]) {
    const target = contextPatch === undefined ? document.context : contextPatch
    const result = { ...identity, ...resultPatch }
    const ownerTuple = { connectionId: 'c1', generation: 'g1', conversationId: 'conv', context: target,
      sql: document.text, queryRevision: document.revision, controller: document.controller }
    assert.equal(matchesResultOwner(result, ownerTuple), expected, label)
    assert.equal(ownsDocumentResult(result, { ...owner, document: { ...document, context: target } }), expected, label)
  }
  // 只带 schema 的旧 owner 形状不再是归属凭据，即使 schema 值完全相同。
  assert.equal(matchesResultOwner(identity, { connectionId: 'c1', generation: 'g1', schema: 'app',
    sql: document.text, queryRevision: document.revision, controller: 'ai' }), false, '只带 schema 的 owner 不再判定归属')
})

test('local tool failures share one classification ladder', () => {
  const lifecycle = (aborted, dispatched) => ({ aborted, dispatched })
  assert.deepEqual(catalogToolFailure(new Error('boom'), lifecycle(false, false)), { status: 'failed', message: 'boom' })
  assert.deepEqual(catalogToolFailure(new Error('boom'), lifecycle(true, false)), { status: 'cancelled', message: '已取消。' })
  assert.deepEqual(catalogToolFailure(new Error('boom'), lifecycle(true, true)), { status: 'unknown', message: '结果未知。' })
  assert.deepEqual(catalogToolFailure(new Error('用户取消了'), lifecycle(false, true)), { status: 'unknown', message: '结果未知。' })
  assert.deepEqual(catalogToolFailure(new Error('查询超过 5 秒，已超时'), lifecycle(false, true)), { status: 'failed', message: '查询超过 5 秒，已超时' })
  assert.deepEqual(catalogToolFailure(new Error('写入 timeout 了'), lifecycle(false, false)), { status: 'unknown', message: '写入 timeout 了', event: 'timeout' })
  assert.deepEqual(catalogToolFailure(new Error('连接已关闭'), lifecycle(false, true)), { status: 'unknown', message: '连接已关闭', event: 'disconnect' })
  assert.deepEqual(catalogToolFailure('boom', lifecycle(false, false)), { status: 'failed', message: '操作失败' })
})

test('document context comparison ignores key order but not shape', () => {
  assert.equal(sameStringMap({ schema: 'app', database: '1' }, { database: '1', schema: 'app' }), true)
  assert.equal(sameStringMap({}, {}), true)
  assert.equal(sameStringMap({ schema: 'app' }, { schema: 'app', database: '1' }), false)
  assert.equal(sameStringMap({ schema: 'app', database: '1' }, { schema: 'app' }), false)
  assert.equal(sameStringMap({ schema: 'app' }, { schema: 'other' }), false)
})

test('execution type partition covers exactly EXECUTION_TYPES', () => {
  assert.deepEqual(EXECUTION_TYPES.filter(isUserVisibleQueryType), ['query', 'write', 'explain'])
  assert.deepEqual(EXECUTION_TYPES.filter(isInternalExecutionType), ['verify', 'catalog', 'tool'])
  for (const type of EXECUTION_TYPES) assert.equal(isUserVisibleQueryType(type) !== isInternalExecutionType(type), true, type)
  for (const type of ['query', 'write', 'explain']) assert.equal(isDisplayHistoryExecution({ type, operation: 'x', status: 'succeeded' }), true, type)
  for (const type of ['verify', 'catalog', 'tool']) assert.equal(isDisplayHistoryExecution({ type, operation: 'x', status: 'succeeded' }), false, type)
  // Awaiting confirmation is always history-visible; an unknown legacy type is not user-visible.
  assert.equal(isDisplayHistoryExecution({ type: 'legacy', operation: 'x', status: 'awaiting_confirmation' }), true)
  assert.equal(isUserVisibleQueryType('legacy'), false)
  assert.equal(isInternalExecutionType('legacy'), false)
})
}

// ---- host-contract.test.mjs ----
{
test('missing or deleted host session identity is rejected; status never enables maintenance', () => {
  const sessions = { get: id => id === 'valid' ? {} : undefined }
  for (const id of [undefined, '', 'other', {}, 'x'.repeat(161)]) assert.throws(() => statusForSession(sessions, id))
  assert.equal(statusForSession(sessions, 'valid').maintenanceEnabled, false)
})
function response() { return { code: undefined, body: undefined, setHeader() {}, writeHead(code) { this.code = code }, end(body) { this.body = JSON.parse(body) } } }
test('status route delegates authentication to webServer admission (no in-handler checks)', () => {
  // dsh 0.2.x：status 是 required 路由，认证由宿主统一准入承担，handler 内零认证调用。
  const admitCalls = []
  const ctx = { connection: { admit: req => { admitCalls.push(req); return { peer: {} } } }, sessions: { get: id => id === 'valid' ? {} : undefined } }
  const res = response()
  statusRoute(ctx, { method: 'GET', url: '/?conversationId=valid' }, res)
  assert.equal(res.code, 200)
  assert.equal(admitCalls.length, 0)
})
test('runtime status reports availability consistently instead of the static release baseline', () => {
  const ctx = { sessions: { get: () => ({}) } }
  for (const available of [false, true]) {
    const res = response()
    statusRoute(ctx, { method: 'GET', url: '/?conversationId=valid' }, res, { available, storageDegraded: () => false })
    assert.equal(res.body.maintenanceEnabled, available)
    assert.equal(res.body.executionEnabled, available)
    assert.equal(res.body.connectionEnabled, available)
    assert.equal(res.body.moduleAvailable, available)
  }
})
test('status route rejects mutations and nonexisting sessions', () => {
  const ctx = { connection: { admit: () => ({ peer: {} }) }, sessions: { get: id => id === 'valid' ? {} : undefined } }
  for (const [method, id, code] of [['POST', 'valid', 405], ['GET', 'other', 404], ['GET', 'valid', 200]]) {
    const res = response(); statusRoute(ctx, { method, url: '/?conversationId=' + id }, res); assert.equal(res.code, code)
    if (code === 200) assert.equal(res.body.maintenanceEnabled, false)
  }
})
}

// ---- request-scope.test.mjs ----
{
test('connection generation invalidates every old request and leaves the next one usable', () => {
  const scope = createRequestScope('connection:g1')
  const old = scope.begin()
  assert.equal(scope.isCurrent(old), true)
  scope.invalidate('connection:g2')
  assert.equal(old.signal.aborted, true)
  assert.equal(scope.isCurrent(old), false)
  scope.finish(old)
  const fresh = scope.begin()
  assert.equal(scope.isCurrent(fresh), true)
  scope.cancel(fresh)
  assert.equal(scope.isCurrent(fresh), false)
  scope.dispose()
  assert.equal(scope.begin().signal.aborted, true)
})
}
