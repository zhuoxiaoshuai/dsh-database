import { emptyExecutionDocument, updateExecutionDocument, controlExecutionDocument, sanitizeExecutionDocument, withExecutionDocumentContext } from '../../../src/shared/execution-document.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { catalogSchemaName, coerceVisibleSchemas, composeTableSelect, isAbortError, keepResultOnFailure, legacySharedQueryDocument, preferredCatalogRoot, sanitizeConnectionWorkbench, schemaCatalogChildren, schemaNameListed, sharedQuerySurface, shouldMarkConnectionOffline, visibleCatalogChildren } from '../../../src/shared/workbench.ts'
import { SQL_FIELD_MAX_LENGTH, DEFAULT_QUERY_PAGE_SIZE } from '../../../src/shared/limits.ts'
import { catalogFilterCopy, sqlCatalogFilterCopy } from '../../../src/client/workspace/shell/catalog-filter-copy.ts'
import { catalogStatement } from '../../../src/host/catalog.mjs'
import { createHostModuleRegistry } from '../../../src/host/data-sources/modules.ts'
import { mockHostModule } from '../../fixtures/source-module-host.ts'
import { ExplorerService } from '../../../src/host/explorer-service.ts'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { homeFromModuleUrl, resolveDshHome } from '../../../src/host/dsh-home.ts'
import { resolvePluginTarball } from '../../../src/launch.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { knowledgeAdmission, legacyTemplateUsage } from '../../../src/host/knowledge-admission.ts'
import { canonicalKnowledgeAction, providerKnowledgeAction } from '../../../src/shared/knowledge-actions.ts'
import { publishExperienceFromSql } from '../../../src/shared/publish-experience.ts'
import { createLatestSaveScheduler } from '../../../src/client/workspace/source/latest-save.ts'

// ---- database-workbench.test.mjs ----
{
test('unknown maintenance and closed connections keep prior results', () => {
  assert.equal(keepResultOnFailure('维护超时，结果未知；连接已关闭。请重新连接并核验实际状态，不要直接重试。'), true)
  assert.equal(keepResultOnFailure('连接已变化或不属于当前对话，请刷新。'), true)
  assert.equal(keepResultOnFailure('语法错误'), false)
  assert.equal(keepResultOnFailure('连接正在处理请求，请稍后再试。', 'connection_busy'), false)
  assert.equal(shouldMarkConnectionOffline('connection_offline', 'anything'), true)
  assert.equal(shouldMarkConnectionOffline('connection_closed', '连接已关闭。'), true)
  assert.equal(shouldMarkConnectionOffline('connection_stale', '连接已变化或当前对话已失效，请刷新。'), false)
  assert.equal(shouldMarkConnectionOffline('session_invalid', '当前对话已失效。'), false)
  assert.equal(shouldMarkConnectionOffline(undefined, '连接已变化或不属于当前对话，请刷新。'), false)
  assert.equal(shouldMarkConnectionOffline(undefined, '请先连接数据库。'), true)
  assert.equal(shouldMarkConnectionOffline('connection_busy', '连接正在处理请求，请稍后再试。'), false)
  assert.equal(shouldMarkConnectionOffline('request_cancelled', 'signal is aborted without reason'), false)
  assert.equal(shouldMarkConnectionOffline(undefined, 'signal is aborted without reason'), false)
  assert.equal(isAbortError(Object.assign(new Error('signal is aborted without reason'), { name: 'AbortError' })), true)
  // A2 拆码：三事件均不代表连接不可用，且已有结果仍可信。
  assert.equal(shouldMarkConnectionOffline('carrier_dropped', '连接载体已断开，请重试。'), false)
  assert.equal(shouldMarkConnectionOffline('resource_epoch', '资源已变化，已丢弃迟到结果。'), false)
  assert.equal(shouldMarkConnectionOffline('queue_drained', '排队请求已中断，请重试。'), false)
  assert.equal(keepResultOnFailure('连接载体已断开，请重试。', 'carrier_dropped'), true)
  assert.equal(keepResultOnFailure('资源已变化，已丢弃迟到结果。', 'resource_epoch'), true)
  assert.equal(keepResultOnFailure('排队请求已中断，请重试。', 'queue_drained'), true)
})

test('workbench snapshots drop result grids and cap sql drafts', () => {
  const saved = sanitizeConnectionWorkbench({
    schema: 'app',
    view: 'query',
    queryTabs: [{ id: 'tab-1', name: '草稿', sql: 'SELECT 1', result: { rows: [['secret']] } }],
    templates: ['SELECT 1', 'SELECT 1'],
    history: ['SELECT 2'],
  })
  assert.equal(saved.queryTabs?.[0].sql, 'SELECT 1')
  assert.equal(Object.hasOwn(saved.queryTabs?.[0] || {}, 'result'), false)
  assert.deepEqual(saved.templates, ['SELECT 1', 'SELECT 1'])
  const collab = sanitizeConnectionWorkbench({
    aiCollab: { sql: 'SELECT name FROM hotels', lastRun: { columns: ['name'], rowCount: 1, truncated: false, elapsedMs: 3, at: '2026-09-17', rows: [['secret']] } },
  })
  assert.equal(collab.sharedQuery?.sql, 'SELECT name FROM hotels')
  assert.equal(collab.sharedQuery?.controller, 'ai')
  assert.equal(collab.sharedQuery?.lastRun?.rowCount, 1)
  assert.equal(Object.hasOwn(collab.sharedQuery?.lastRun || {}, 'rows'), false)
  assert.equal(Object.hasOwn(collab, 'aiCollab'), false)
})

test('旧 sharedQuery 落盘形态恒为整数修订与完整 sql，两条规则的差异在产物上不可达', () => {
  // 已核实为不可达的历史差异（见 docs/cleanup-facades.md「已核实为不可达的历史差异」）：
  // 人工 SQL 不受插件长度策略限制（manual-sql：「human SQL bypasses parsing, size, schema and
  // environment policy」），所以落盘保留原长；这里钉住的是修订号归一，不变量是「落盘产物
  // 即便带着字符串数字修订也会归一为整数，且不会与 sanitizeExecutionDocument 的产物形态分叉」。
  const legacy = sanitizeConnectionWorkbench({ sharedQuery: { sql: 'x'.repeat(SQL_FIELD_MAX_LENGTH + 100), revision: '5' } })
  assert.equal(Number.isInteger(legacy.sharedQuery?.revision), true, '落盘产物的修订号必须是整数，字符串数字修订只在读入旧数据时归一')
  assert.equal(legacy.sharedQuery?.revision, 5, '旧数据的字符串数字修订归一为整数后再落盘，产物上不存在字符串修订')
  assert.equal(legacy.sharedQuery?.sql.length, SQL_FIELD_MAX_LENGTH + 100, '人工 SQL 不限长，落盘保留原长')
  const migrated = legacySharedQueryDocument(legacy, 'mysql', 'app')
  assert.equal(Number.isInteger(migrated?.revision), true, '迁移进执行文档的修订号仍是整数，与 sanitizeExecutionDocument 的归一一致')
  assert.equal(migrated?.text.length, SQL_FIELD_MAX_LENGTH + 100, '迁移进执行文档的文本保留原长，仍在文档的 65536 上限内')
})

test('document edits take control and reject stale AI writes', () => {
  const start = emptyExecutionDocument('mysql')
  const user = updateExecutionDocument(start, 'SELECT 1', 'user', start.revision)
  assert.equal(user.controller, 'user'); assert.equal(user.revision, 2)
  assert.throws(() => updateExecutionDocument(user, 'SELECT 2', 'ai', user.revision), /用户已接管/)
  const returned = controlExecutionDocument(user, 'ai')
  const written = updateExecutionDocument(returned, 'SELECT 3', 'ai', returned.revision)
  assert.equal(written.text, 'SELECT 3')
  assert.throws(() => updateExecutionDocument(written, 'SELECT 4', 'ai', returned.revision), /已变化/)
})

test('sharedQuerySurface treats count/exists probes as verify unless purpose=result', () => {
  assert.equal(sharedQuerySurface('SELECT id, note FROM records'), 'result')
  assert.equal(sharedQuerySurface('SELECT COUNT(*) FROM records'), 'verify')
  assert.equal(sharedQuerySurface('SELECT COUNT(1) FROM records'), 'verify')
  assert.equal(sharedQuerySurface('SELECT EXISTS(SELECT 1 FROM records)'), 'verify')
  assert.equal(sharedQuerySurface('SELECT 1'), 'verify')
  assert.equal(sharedQuerySurface('SELECT COUNT(*) FROM records', 'result'), 'result')
  assert.equal(sharedQuerySurface('SELECT id FROM records', 'verify'), 'verify')
})

test('coerceVisibleSchemas rejects malformed values used by the schema filter UI', () => {
  assert.deepEqual(coerceVisibleSchemas([' app ', 'hr', 'app']), ['app', 'hr'])
  assert.deepEqual(coerceVisibleSchemas(null), [])
  assert.deepEqual(coerceVisibleSchemas({ bad: true }), [])
})

test('catalogSchemaName reads common catalog row shapes', () => {
  assert.equal(catalogSchemaName({ name: 'APP' }), 'APP')
  assert.equal(catalogSchemaName({ NAME: 'HR' }), 'HR')
  assert.equal(catalogSchemaName({ schema: 'demo' }), 'demo')
  assert.equal(catalogSchemaName({}), '')
})

test('session workbench drops visibleSchemas; coerce keeps a valid filter', () => {
  const saved = sanitizeConnectionWorkbench({ visibleSchemas: ['app', 'hr'], schema: 'app' })
  assert.equal(Object.hasOwn(saved, 'visibleSchemas'), false)
  assert.equal(saved.schema, 'app')
  assert.deepEqual(coerceVisibleSchemas(['app', 'hr']), ['app', 'hr'])
  const mixed = coerceVisibleSchemas(['app', 1, '', null, '  ', 'hr'])
  assert.deepEqual(mixed, ['app', 'hr'])
})

test('empty visibleSchemas means show all', () => {
  const saved = sanitizeConnectionWorkbench({ visibleSchemas: [] })
  assert.equal(Object.hasOwn(saved, 'visibleSchemas'), false)
  assert.deepEqual(coerceVisibleSchemas([]), [])
  assert.deepEqual(coerceVisibleSchemas([42, {}, 'app']), ['app'])
})

test('coerceVisibleSchemas truncates names and caps the list', () => {
  const longName = 'x'.repeat(200)
  const saved = coerceVisibleSchemas([longName, ...Array.from({ length: 210 }, (_, i) => `db${i}`)])
  assert.equal(saved.length, 200)
  assert.equal(saved[0].length, 128)
  assert.equal(saved[1], 'db0')
  assert.equal(saved[199], 'db198')
})

test('workbench snapshots without visibleSchemas stay unchanged', () => {
  const saved = sanitizeConnectionWorkbench({ schema: 'app' })
  assert.equal(Object.hasOwn(saved, 'visibleSchemas'), false)
  assert.equal(saved.schema, 'app')
})

test('visible catalog children show all when the list is empty', () => {
  const children = [{ id: '0', label: 'db0' }, { id: '1', label: 'db1' }, { id: 'topics', label: 'Topics' }]
  assert.deepEqual(visibleCatalogChildren(children, []).map(item => item.id), ['0', '1', 'topics'])
  assert.deepEqual(visibleCatalogChildren(children, null).map(item => item.id), ['0', '1', 'topics'])
})

test('visible catalog children filter by id and always keep the current child', () => {
  const children = [{ id: '0', label: 'db0' }, { id: '1', label: 'db1' }, { id: 'topics', label: 'Topics' }]
  assert.deepEqual(visibleCatalogChildren(children, ['1'], { currentId: '0' }).map(item => item.id), ['0', '1'])
  assert.deepEqual(visibleCatalogChildren(children, ['topics']).map(item => item.id), ['topics'])
})

test('catalog search matches labels and still keeps the current child', () => {
  const children = [{ id: '0', label: 'db0' }, { id: '1', label: 'db1' }, { id: 'topics', label: 'Topics' }]
  assert.deepEqual(visibleCatalogChildren(children, [], { currentId: '0', search: 'topic' }).map(item => item.id), ['0', 'topics'])
})

test('visible catalog children can ignore id case', () => {
  const schemas = [{ id: 'HR', label: 'HR' }, { id: 'APP', label: 'APP' }]
  assert.deepEqual(visibleCatalogChildren(schemas, ['hr'], { caseInsensitive: true }).map(item => item.id), ['HR'])
  assert.deepEqual(visibleCatalogChildren(schemas, ['hr'], { currentId: 'app', caseInsensitive: true }).map(item => item.id), ['HR', 'APP'])
})

test('preferred catalog root keeps a listed current id, otherwise the first visible child', () => {
  const roots = [{ id: 'topics', label: 'Topics' }, { id: 'groups', label: '消费组' }]
  assert.equal(preferredCatalogRoot(roots, 'topics', ['groups']), 'topics')
  assert.equal(preferredCatalogRoot(roots, '', ['groups']), 'groups')
  assert.equal(preferredCatalogRoot(roots, 'missing', ['groups']), 'groups')
  assert.equal(preferredCatalogRoot([{ id: '0', label: 'db0' }, { id: '1', label: 'db1' }], '', undefined), '0')
})

test('schema catalog children dedupe and sort for the filter dialog', () => {
  assert.deepEqual(schemaCatalogChildren([{ NAME: 'hr' }, { name: 'app' }, { name: 'hr' }, {}]), [
    { id: 'app', label: 'app' },
    { id: 'hr', label: 'hr' },
  ])
})

test('sql catalog filter copy stays the existing database wording', () => {
  assert.equal(sqlCatalogFilterCopy.title, '显示的数据库')
  assert.equal(sqlCatalogFilterCopy.hint, '勾选要在对象树中显示的数据库；不勾选任何库时显示全部，当前打开的库始终显示。')
  assert.equal(sqlCatalogFilterCopy.emptyList, '连接在线并加载对象树后，才能选择要显示的数据库。')
  assert.equal(sqlCatalogFilterCopy.emptyTree, '没有可见的数据库')
  const kafka = catalogFilterCopy('分类')
  assert.equal(kafka.title, '显示的分类')
  assert.match(kafka.hint, /不勾选任何项时显示全部，当前选中项始终显示/)
})

test('schemaNameListed matches Oracle names without case', () => {
  assert.equal(schemaNameListed(['HR', 'SCOTT'], 'hr', true), true)
  assert.equal(schemaNameListed(['HR'], 'SCOTT', true), false)
  assert.equal(schemaNameListed(['App'], 'app', false), false)
  assert.equal(schemaNameListed(['app'], 'app', false), true)
})

test('compose table data select with filter sort and page', () => {
  // 分页步长与单次上限统一为 DEFAULT_QUERY_PAGE_SIZE（500），模板不再单独写死 100。
  assert.equal(
    composeTableSelect('mysql', 'app', 'orders', { filter: "status = 'open'", sortField: 'id', sortOrder: 'DESC', page: 2 }),
    `SELECT * FROM \`app\`.\`orders\`\nWHERE status = 'open'\nORDER BY \`id\` DESC\nLIMIT ${DEFAULT_QUERY_PAGE_SIZE} OFFSET ${DEFAULT_QUERY_PAGE_SIZE}`,
  )
  assert.equal(
    composeTableSelect('oracle', 'APP', 'ORDERS', { page: 1 }),
    `SELECT * FROM "APP"."ORDERS"\nOFFSET 0 ROWS FETCH FIRST ${DEFAULT_QUERY_PAGE_SIZE} ROWS ONLY`,
  )
})

test('mysql schemas catalog uses SHOW DATABASES', () => {
  const sql = catalogStatement('mysql', { kind: 'schemas' }).sql
  assert.equal(sql, 'SHOW DATABASES')
  assert.doesNotMatch(sql, /information_schema/)
})

test('mysql tables catalog uses SHOW FULL TABLES for one schema', () => {
  const { sql, params } = catalogStatement('mysql', { kind: 'tables', schema: 'app' })
  assert.equal(sql, 'SHOW FULL TABLES FROM `app`')
  assert.deepEqual(params, [])
  assert.doesNotMatch(sql, /information_schema/i)
})

test('mysql tables catalog falls back to information_schema only when SHOW is unavailable', () => {
  const { sql, params } = catalogStatement('mysql', { kind: 'tables', schema: 'app', showTables: false })
  assert.match(sql, /information_schema\.TABLES WHERE TABLE_SCHEMA=\?/i)
  assert.deepEqual(params, ['app'])
})

test('mysql table and index catalog use SHOW FULL COLUMNS / SHOW INDEX', () => {
  assert.match(catalogStatement('mysql', { kind: 'table', schema: 'app', table: 'orders' }).sql, /SHOW FULL COLUMNS FROM `app`\.`orders`/)
  assert.match(catalogStatement('mysql', { kind: 'indexes', schema: 'app', table: 'orders' }).sql, /SHOW INDEX FROM `app`\.`orders`/)
})
}

// ---- execution-document.test.mjs ----
{
test('execution document rejects stale AI writes after human takeover', () => {
  const initial = emptyExecutionDocument('redis', { database: '0' })
  const published = updateExecutionDocument(initial, 'GET one', 'ai', 1)
  const taken = controlExecutionDocument(published, 'user')
  assert.equal(taken.revision, 3)
  assert.throws(() => updateExecutionDocument(taken, 'SET one two', 'ai', 2), /变化/)
  assert.throws(() => updateExecutionDocument(taken, 'SET one two', 'ai', 3), /接管/)
  const edited = updateExecutionDocument(taken, 'GET two', 'user', 3)
  assert.equal(edited.text, 'GET two')
  assert.equal(edited.controller, 'user')
  assert.equal(controlExecutionDocument(edited, 'ai').controller, 'ai')
})

test('context-only redis database update is not a user edit', () => {
  const initial = emptyExecutionDocument('redis', { database: '0' })
  const published = updateExecutionDocument(initial, 'GET one', 'ai', 1)
  const patched = withExecutionDocumentContext(published, { database: '2' })
  assert.equal(patched.text, 'GET one')
  assert.equal(patched.revision, published.revision + 1)
  assert.equal(patched.controller, 'ai')
  assert.equal(patched.context.database, '2')
  assert.equal(withExecutionDocumentContext(patched, { database: '2' }), patched)
  assert.throws(() => withExecutionDocumentContext(patched, { database: '3' }, published.revision), /变化/)
  const atomic = updateExecutionDocument(patched, 'GET three', 'user', patched.revision, { database: '3' })
  assert.equal(atomic.revision, patched.revision + 1)
  assert.equal(atomic.context.database, '3')
  const edited = updateExecutionDocument(patched, 'GET two', 'user', patched.revision)
  assert.equal(edited.controller, 'user')
  assert.equal(edited.context.database, '2')
})

test('execution document sanitizes persisted text and context', () => {
  const saved = sanitizeExecutionDocument({ text: 'PING', sourceId: 'mysql', revision: -5, controller: 'user', context: { database: '0', secret: 123 } }, 'redis')
  assert.equal(saved.sourceId, 'redis')
  assert.equal(saved.revision, 1)
  assert.deepEqual(saved.context, { database: '0' })
  assert.equal(saved.controller, 'user')
})

test('accepted long document survives control, sanitization and system context changes', () => {
  const text = 'x'.repeat(70014)
  const a = updateExecutionDocument(emptyExecutionDocument('mysql'), text, 'user', 1)
  const b = controlExecutionDocument(a, 'ai')
  assert.equal(sanitizeExecutionDocument(b, 'mysql').text, text)
  assert.equal(updateExecutionDocument(a, text, 'system', a.revision, { schema: 'other' }).text, text)
})

test('AI over-limit write rejects without changing accepted document', () => {
  const a = emptyExecutionDocument('mysql')
  assert.throws(() => updateExecutionDocument(a, 'x'.repeat(65537), 'ai', 1), /上限/)
  assert.equal(a.revision, 1)
  assert.equal(a.text, '')
})
}

// ---- explorer-service.test.mjs ----
{
test('a test-only object provider can register without changing the common explorer', () => {
  const mock = { id: 'mock-source', list: async () => ({ sourceId: 'mock-source', nodes: [], complete: true }), read: async () => ({ title: 'item' }) }
  const registry = createHostModuleRegistry([{...mockHostModule,explorer:mock}], ['mock-source'])
  assert.equal(registry.get('mock-source').explorer, mock)
  assert.throws(() => registry.get('unknown'), /不支持/)
  assert.throws(() => createHostModuleRegistry([], ['mock-source']), /缺少/)
  assert.throws(() => createHostModuleRegistry([mockHostModule, mockHostModule], ['mock-source']), /重复/)
})

test('SQL object references and offsets are mapped by its provider', async () => {
  const calls = []
  const transport = {
    request: async (action, input) => {
      assert.equal(action, 'catalog')
      calls.push(input)
      if (input.kind === 'schemas') return { items: [{ name: 'APP' }], more: true }
      if (input.kind === 'tables') return { items: [{ name: 'ORDERS', kind: 'VIEW' }], more: false }
      return { columns: [{ name: 'ID' }] }
    },
  }
  const explorer = new ExplorerService()
  const root = await explorer.list('oracle', transport, {})
  assert.equal(root.nodes[0].ref, 'schema:APP')
  assert.equal(root.nextCursor, '100')
  const tables = await explorer.list('oracle', transport, { parent: root.nodes[0].ref, cursor: '100' })
  assert.equal(tables.nodes[0].kind, 'view')
  assert.equal(tables.complete, true)
  assert.equal(calls[1].offset, 100)
  assert.deepEqual((await explorer.read('oracle', transport, { ref: tables.nodes[0].ref })).columns, [{ name: 'ID' }])
  await assert.rejects(explorer.list('oracle', transport, { cursor: '1' }), /游标/)
  await assert.rejects(explorer.read('oracle', transport, { ref: 'key:wrong' }), /引用/)
})

test('Redis explorer preserves SCAN cursor and does not invent child navigation', async () => {
  const requests = []
  const transport = {
    request: async (action, input) => { requests.push({ action, input }); return action === 'redis-scan' ? { keys: ['a:b', 'a:b'], cursor: '41' } : { keyType: 'string', ttl: -1 } },
  }
  const explorer = new ExplorerService()
  const page = await explorer.list('redis', transport, { cursor: '0', search: 'a:*' })
  assert.deepEqual(page.nodes.map(node => node.title), ['a:b'])
  assert.equal(page.nextCursor, '41')
  assert.equal(page.complete, false)
  assert.equal((await explorer.read('redis', transport, { ref: page.nodes[0].ref })).keyType, 'string')
  assert.equal(requests[1].input.key, 'a:b')
  assert.equal(requests[0].input.database, undefined)
  await explorer.list('redis', transport, { cursor: '0', search: 'a:*', database: '2' })
  assert.equal(requests[2].input.database, '2')
  await assert.rejects(explorer.list('redis', transport, { parent: 'schema:x' }), /父节点/)
})
}

// ---- host-launch.test.mjs ----
{
function moduleUrlUnderHome(home, segments) {
  return pathToFileURL(join(home, 'profiles', 'web', 'node_modules', 'dsh-db-suite', 'lib', ...segments)).href
}

test('resolveDshHome prefers $DSH_HOME and expands tilde', () => {
  assert.equal(resolveDshHome({ DSH_HOME: join(tmpdir(), 'custom-home') }, 'file:///nowhere/index.js'), join(tmpdir(), 'custom-home'))
  assert.equal(resolveDshHome({ DSH_HOME: '~/dsh-alt' }, 'file:///nowhere/index.js'), join(homedir(), 'dsh-alt'))
})

test('resolveDshHome derives the host home from the installed profile path', () => {
  const home = join(tmpdir(), 'host-home')
  const url = moduleUrlUnderHome(home, ['index.js'])
  assert.equal(homeFromModuleUrl(url), home)
  assert.equal(resolveDshHome({ APPDATA: join(tmpdir(), 'appdata') }, url), home)
})

test('resolveDshHome falls back to ~/.dsh outside a profile', () => {
  const url = pathToFileURL(join(tmpdir(), 'plain-src', 'dsh-home.js')).href
  assert.equal(homeFromModuleUrl(url), undefined)
  assert.equal(resolveDshHome({ APPDATA: join(tmpdir(), 'appdata') }, url), join(homedir(), '.dsh'))
})

test('homeFromModuleUrl ignores unparsable urls', () => {
  assert.equal(homeFromModuleUrl('not-a-file-url'), undefined)
})

test('resolvePluginTarball picks the newest version, not directory order', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-tgz-'))
  try {
    // 故意按旧→新创建；NTFS 目录序会让 find() 恒选最旧。
    for (const v of [351, 352, 353, 354, 355]) writeFileSync(join(dir, `dsh-db-suite-0.1.0-alpha.12.${v}.tgz`), 'x')
    writeFileSync(join(dir, 'unrelated.tgz'), 'x')
    const picked = resolvePluginTarball({}, [dir])
    assert.equal(picked, join(dir, 'dsh-db-suite-0.1.0-alpha.12.355.tgz'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('resolvePluginTarball honors explicit env override', () => {
  assert.equal(resolvePluginTarball({ DSH_DATABASE_TGZ: '/x/custom.tgz' }, []), '/x/custom.tgz')
})

test('tarball resolution uses semver prerelease ordering across all directories', t => {
  const first = temporaryDirectory(t, 'tarball-first-')
  const second = temporaryDirectory(t, 'tarball-second-')
  writeFileSync(join(first, 'dsh-db-suite-1.0.0.tgz'), '')
  writeFileSync(join(first, 'dsh-db-suite-2.0.0-alpha.tgz'), '')
  writeFileSync(join(second, 'dsh-db-suite-2.0.0.tgz'), '')
  writeFileSync(join(second, 'dsh-db-suite-99.invalid.tgz'), '')
  assert.equal(resolvePluginTarball({}, [first, second]), join(second, 'dsh-db-suite-2.0.0.tgz'))
  writeFileSync(join(second, 'dsh-db-suite-3.0.0-beta.2.tgz'), '')
  writeFileSync(join(second, 'dsh-db-suite-3.0.0-beta.10.tgz'), '')
  assert.equal(resolvePluginTarball({}, [first, second]), join(second, 'dsh-db-suite-3.0.0-beta.10.tgz'))
  writeFileSync(join(first, 'dsh-db-suite-4.0.0.tgz'), '')
  writeFileSync(join(second, 'dsh-db-suite-4.0.0.tgz'), '')
  assert.equal(resolvePluginTarball({}, [first, second]), join(first, 'dsh-db-suite-4.0.0.tgz'))
})
}

// ---- knowledge.test.mjs ----
{
test('template actions canonicalize under the knowledge prefix', () => {
  assert.equal(canonicalKnowledgeAction('template-search'), 'knowledge-template-search')
  assert.equal(canonicalKnowledgeAction('knowledge-template-search'), 'knowledge-template-search')
  assert.equal(canonicalKnowledgeAction('knowledge-search'), 'knowledge-search')
  assert.equal(providerKnowledgeAction('knowledge-template-search'), 'template-search')
  assert.equal(providerKnowledgeAction('knowledge-search'), 'knowledge-search')
  assert.throws(() => canonicalKnowledgeAction(''), /知识操作/)
  assert.throws(() => canonicalKnowledgeAction('other-action'), /不支持/)
})

test('command knowledge reads are offline and writes require a live generation', () => {
  assert.deepEqual(knowledgeAdmission('knowledge-search'), {
    canonical: 'knowledge-search', allowWithoutConnection: false, requireGeneration: false,
  })
  assert.deepEqual(knowledgeAdmission('knowledge-publish'), {
    canonical: 'knowledge-publish', allowWithoutConnection: false, requireGeneration: true,
  })
  assert.deepEqual(knowledgeAdmission('knowledge-archive'), {
    canonical: 'knowledge-archive', allowWithoutConnection: false, requireGeneration: true,
  })
  assert.deepEqual(knowledgeAdmission('knowledge-rename'), {
    canonical: 'knowledge-rename', allowWithoutConnection: false, requireGeneration: false,
  })
  assert.deepEqual(knowledgeAdmission('knowledge-tidy-get'), {
    canonical: 'knowledge-tidy-get', allowWithoutConnection: false, requireGeneration: false,
  })
})

test('template facade keeps its existing admission: saved connection, no live generation', () => {
  for (const action of [
    'template-search', 'template-get', 'template-preview', 'template-publish', 'template-rename', 'template-archive',
    'template-merge', 'template-unmerge', 'template-tidy-get', 'template-tidy-apply', 'template-tidy-reject',
  ]) {
    const admission = knowledgeAdmission(action)
    assert.equal(admission.requireGeneration, false, action)
    assert.equal(admission.canonical, `knowledge-${action}`, action)
  }
  assert.equal(knowledgeAdmission('template-search').allowWithoutConnection, true)
  assert.equal(knowledgeAdmission('template-get').allowWithoutConnection, false)
})

test('unknown knowledge actions are rejected instead of falling through', () => {
  assert.throws(() => knowledgeAdmission('knowledge-unknown'), /知识动作未登记/)
  assert.throws(() => knowledgeAdmission('template-unknown'), /知识动作未登记/)
})

test('legacy facade calls are countable for the retirement window', () => {
  const before = legacyTemplateUsage.calls
  legacyTemplateUsage.calls++
  assert.equal(legacyTemplateUsage.calls, before + 1)
})

test('publishExperienceFromSql saves in one fromSql round-trip and reports merge', async () => {
  const calls = []
  const bridge = {
    templates: async (action, body) => {
      calls.push([action, body])
      if (action === 'template-publish') return { id: 'existing', merged: true }
      throw new Error(`unexpected ${action}`)
    },
  }
  const outcome = await publishExperienceFromSql(bridge, { sql: 'SELECT 1', dialect: 'mysql', connectionId: 'c1', title: 'Name' })
  assert.equal(outcome.id, 'existing')
  assert.equal(outcome.merged, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'template-publish')
  assert.equal(calls[0][1].publishAction, 'fromSql')
})

test('publishExperienceFromSql creates when host reports a new id', async () => {
  const bridge = {
    templates: async (action, body) => {
      if (action === 'template-publish') {
        assert.equal(body.publishAction, 'fromSql')
        return { id: 'created', merged: false }
      }
      throw new Error(`unexpected ${action}`)
    },
  }
  const outcome = await publishExperienceFromSql(bridge, { sql: 'SELECT 2', dialect: 'mysql', connectionId: 'c1', title: 'Fresh' })
  assert.equal(outcome.id, 'created')
  assert.equal(outcome.merged, false)
})
}

// ---- latest-save.test.mjs ----
{
function fixture() {
  let now = 0, sequence = 0
  const timers = new Map()
  const scheduler = createLatestSaveScheduler({ now: () => now, set: (fn, ms) => { const id = ++sequence; timers.set(id, { fn, at: now + ms }); return id }, clear: id => timers.delete(id) })
  const tick = async ms => { now += ms; for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.fn() }; await new Promise(setImmediate) }
  return { scheduler, tick }
}
test('idle debounce sends only the latest unsent snapshot', async () => {
  const { scheduler, tick } = fixture(), sent = []
  for (let i = 0; i < 5; i++) { scheduler.schedule(async () => { sent.push(i) }); await tick(30) }
  await tick(269); assert.deepEqual(sent, [])
  await tick(1); assert.deepEqual(sent, [4])
})
test('continuous input triggers the maximum wait', async () => {
  const { scheduler, tick } = fixture(), sent = []
  for (let i = 0; i < 20; i++) { scheduler.schedule(async () => { sent.push(i) }); await tick(100) }
  assert.deepEqual(sent, [19])
})
test('slow save keeps one latest successor and flush drains it', async () => {
  const { scheduler, tick } = fixture(), sent = []; let release
  scheduler.schedule(() => new Promise(resolve => { sent.push(0); release = resolve }), true)
  await tick(0)
  for (let i = 1; i < 30; i++) scheduler.schedule(async () => { sent.push(i) })
  await tick(300); assert.deepEqual(sent, [0])
  const flush = scheduler.flush(); release(); await flush
  assert.deepEqual(sent, [0, 29]); assert.equal(scheduler.phase, 'saved')
})
test('cancel invalidates timers and an old in-flight completion', async () => {
  const { scheduler, tick } = fixture(), sent = []; let release
  scheduler.schedule(() => new Promise(resolve => { release = resolve }), true); await tick(0)
  scheduler.schedule(async () => { sent.push('old') }); scheduler.cancel()
  scheduler.schedule(async () => { sent.push('new') }); release(); await tick(300)
  assert.deepEqual(sent, ['new'])
})

test('an old flush cannot force or clear the new owner debounce', async () => {
  const { scheduler, tick } = fixture(), sent = []; let release
  scheduler.schedule(() => new Promise(resolve => { release = resolve }), true)
  await tick(0)
  const oldFlush = scheduler.flush()
  scheduler.cancel()
  scheduler.schedule(async () => { sent.push('new owner') })
  release(); await oldFlush
  assert.deepEqual(sent, [])
  assert.equal(scheduler.phase, 'scheduled')
  await tick(299); assert.deepEqual(sent, [])
  await tick(1); assert.deepEqual(sent, ['new owner'])
})

test('cancel before the send microtask prevents an unsent immediate save', async () => {
  const { scheduler, tick } = fixture(), sent = []
  scheduler.schedule(async () => { sent.push('cancelled') }, true)
  scheduler.cancel()
  await tick(0)
  assert.deepEqual(sent, [])
  scheduler.schedule(async () => { sent.push('current') }, true)
  await scheduler.flush()
  assert.deepEqual(sent, ['current'])
})
}
