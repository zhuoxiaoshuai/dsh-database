import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { Worker } from 'node:worker_threads'
import { ConnectionService } from '../src/host/connection-service.ts'
import { ExecutionStore } from '../src/host/execution-store.ts'

const root = resolve('artifacts/ui/sql-workspace')
const focus = process.env.DSH_UI_FOCUS || ''
await mkdir(root, { recursive: true })
const run = await mkdtemp(join(root, 'run-'))
// Render records produced by the actual tool/service lifecycle with a controlled Worker.
const catalogRecords = {}
for (const dialect of ['mysql', 'oracle']) {
  const directory = join(run, dialect + '-catalog')
  await mkdir(directory)
  const executions = new ExecutionStore(directory)
  const service = new ConnectionService(() => true, directory, undefined, undefined, executions, undefined,
    () => new Worker(new URL('../test/fixtures/sql-catalog-worker.mjs', import.meta.url), { workerData: { marker: join(directory, 'dispatch.jsonl') } }))
  try {
    const connection = await service.open({ name: dialect, dialect, host: 'db.test', port: 3306, database: 'app',
      oracleMode: 'service', username: 'reader', password: 'fixture', environment: 'sit' }, false)
    const result = await service.executeCatalogTool('fixture', connection.id, connection.generation,
      { kind: 'tables', schema: 'app' }, undefined, 'catalog-ui', 'catalog-ui-root')
    catalogRecords[dialect] = executions.get(result.executionId)
  } finally { await service.dispose(); await executions.dispose() }
}
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
  import React, { useRef, useState } from 'react'
  import { createRoot } from 'react-dom/client'
  import { EditorView } from '@codemirror/view'
  import { EditorState, EditorSelection, StateEffect } from '@codemirror/state'
  import { StandardSourceMount } from './test/fixtures/workspace-sources.tsx'
  import { connectionBridge } from './src/client/connection-bridge.ts'
  import { clientModules } from './src/client/data-sources/registry.ts'
  import { updateExecutionDocument, controlExecutionDocument } from './src/shared/execution-document.ts'
  import { validateBrowserFormat } from './src/host/sql-browser-request.ts'
  import './src/client/style.css'
  const sourceId = new URLSearchParams(location.search).get('source') || 'mysql'
  const catalogRecord = ${JSON.stringify(catalogRecords)}[sourceId]
  const history = [{ ...catalogRecord, connectionId: sourceId + '-fixture', generation: 'g1' }]
  const schema = sourceId === 'oracle' ? 'APP' : 'app'
  const result = { columns: ['id', 'value'], rows: [['1', 'fixture value']], truncated: false, elapsedMs: 1 }
  let canonicalDocument = { sourceId, text: 'SELECT 1', context: { schema }, controller: 'ai', revision: 1 }
  const queryProjection = () => ({ sql: canonicalDocument.text, schema: canonicalDocument.context.schema, controller: canonicalDocument.controller, revision: canonicalDocument.revision })
  let items = [{ id: 'template-a', title: '经验 A', schema, summary: 'SQL 经验', tags: [], dialect: sourceId, version: 1, updatedAt: '2026-11-07T00:00:00.000Z', features: { tables: ['records'] }, originalSql: 'SELECT 10' }, { id: 'template-b', title: '经验 B', schema, summary: '', tags: [], dialect: sourceId, version: 1, updatedAt: '2026-11-07T00:00:01.000Z', features: { tables: ['records'] }, originalSql: 'SELECT 20' }]
  let waiters = 0, maxWaiters = 0, documentCalls = 0
  const calls = [], patches = [], publications = [], formats = [], merges = []
  let reads = 0
  const bridge = {
    mode: 'host', tables: () => [],
    catalog: async (_connection, request) => request.kind === 'schemas' ? { items: [{ name: schema }, { name: 'OTHER' }] }
      : request.kind === 'tables' ? { items: [{ name: 'demo', kind: 'TABLE', comment: '演示表' }, { name: 'demo_view', kind: 'VIEW' }] }
      : request.detailScope === 'definition' ? { detailScope: 'definition', definition: { status: 'actual', values: [{ ddl: 'CREATE TABLE demo (id INT PRIMARY KEY, value VARCHAR(64))' }] } }
      : { items: [], kind: 'TABLE', comment: '演示表', columns: [{ name: 'id', type: 'INT', primaryKey: true, nullable: 'NO', key: 'PRI', comment: '主键' }, { name: 'value', type: 'VARCHAR', nullable: 'YES', comment: '内容' }], indexes: { status: 'actual', values: [] } },
    browse: async () => result,
    execute: async (_connection, sql, signal) => {
      calls.push(sql)
      window.fixtureQueryCalls = (window.fixtureQueryCalls || 0) + 1
      if (window.deferQuery || window.deferQueryAfter === window.fixtureQueryCalls) { window.deferQuery = false; window.deferQueryAfter = undefined; return new Promise((resolve, reject) => { window.pendingQuery = { resolve, reject } }) }
      if (window.rejectBeforeDispatch) { window.rejectBeforeDispatch = false; throw Object.assign(new Error('fixture rejected before dispatch'), { effect: 'none', phase: 'check' }) }
      // 写语句回执带 affectedRows，供逐项回执渲染「影响 N 行」。
      if (/^\\s*(insert|update|delete)\\b/i.test(sql)) return { ...result, columns: [], rows: [], affectedRows: 2, message: '执行完成' }
      const statements = sql.split(';').map(text => text.trim()).filter(Boolean)
      // 派发前失败（宿主 open/prepare 失败，未被客户端中止）：effect none / phase check，无 requestPhase，
      // 客户端把首条记为失败、其余未派发步骤记为 skipped（src/shared/sql-receipts.ts L42-L44）。
      // 与「用户点停止」区分：停止会走真实连接层的 fetch 中止，见 transport 分支与用例。
      if (window.preDispatchFailure) { window.preDispatchFailure = false; throw Object.assign(new Error('宿主准备阶段失败。'), { effect: 'none', phase: 'check' }) }
      // The bridge accepts one native manual script, not client-authorized steps.
      // A lost native batch receipt cannot establish which statements committed.
      if (sql.includes('FAIL') && !window.allowRetry) throw Object.assign(new Error('fixture native script receipt lost'), { effect: 'unknown', phase: 'execute' })
      const batch = statements.map(() => result)
      // 已派发但停止：主机无法确认是否已提交，按 effect unknown / phase execute 收尾（src/host/query.mjs）。
      if (sql.includes('SLOW')) await new Promise((done, reject) => { signal?.addEventListener('abort', () => { window.stoppedQueries = (window.stoppedQueries || 0) + 1; reject(Object.assign(new Error('执行已取消。'), { effect: 'unknown', phase: 'execute', cancelled: true })) }, { once: true }) })
      return { ...result, ...(batch.length > 1 ? { batch } : {}) }
    },
    executeManual: (connection, sql, signal, options) => {
      // 自动分页夹具：返回 paged 结果并记录每次请求的 page，验证页脚翻页真的把页码带到 Host。
      if (window.manualPaging) {
        ;(window.manualPageCalls ||= []).push(options?.page ?? 0)
        const page = options?.page ?? 0
        return Promise.resolve({ ...result, rows: [[String(page + 1), 'fixture paged value']], paged: true, page,
          truncated: window.manualPaging === 'more', message: '第 ' + (page + 1) + ' 页 · 每页 500 行 · 顺序由数据库决定，建议加 ORDER BY' })
      }
      return window.transportStop ? transport.executeManual(connection, sql, signal, options) : bridge.execute(connection, sql, signal)
    },
    maintenance: async (_connection, request) => request.kind === 'enable' ? { enabled: request.enabled } : { canEnable: false, reason: 'fixture readonly result', columns: [], resultPrimaryKeys: [], identityColumns: [] },
    templates: async (action, body) => {
      if (action === 'knowledge-template-search') return { items: items.filter(item => !body.query || item.title.includes(body.query)) }
      if (action === 'knowledge-template-get') return items.find(item => item.id === body.id)
      // 相似目标不能是当前编辑的条目本身（自身命中会被过滤），用另一条经验充当候选。
      if (action === 'knowledge-template-preview') return { generatedTitle: '查询结果', generatedBase: '查询结果', draft: { features: { parseOk: true } }, similar: [{ id: 'template-b', title: '经验 B', version: 1, score: .6, reasons: ['fixture similarity'] }] }
      // 待审批由用例按需注入：window.pendingTidy 非空时列表页出现审批横幅。
      if (action === 'knowledge-template-tidy-get') return window.pendingTidy?.length ? { tidy: { id: 'tidy-1', connectionId: sourceId + '-fixture', sourceId, createdAt: '2026-11-07T00:00:00.000Z', changes: window.pendingTidy } } : { tidy: null }
      if (action === 'knowledge-template-tidy-apply' || action === 'knowledge-template-tidy-reject') {
        ;(window.tidyCalls ||= []).push({ action, body })
        const pending = window.pendingTidy || []
        const ids = body.ids || pending.map(change => change.id)
        window.pendingTidy = pending.filter(change => !ids.includes(change.id))
        return action === 'knowledge-template-tidy-apply'
          ? { applied: ids, failed: [], remaining: window.pendingTidy.length }
          : { applied: [], failed: [], remaining: window.pendingTidy.length }
      }
      if (action === 'knowledge-template-publish') {
        publications.push(body)
        if (window.deferPublish) { window.deferPublish = false; await new Promise(resolve => { window.pendingPublish = resolve }) }
        // 合并/新版本/变体不改写被合并的条目本身：变体作为新条目落库，避免后续按标题定位串到旧条目。
        const item = body.publishAction === 'newVersion' && body.targetId
          ? (() => { const old = items.find(x => x.id === body.targetId); return { id: body.targetId, title: body.title, schema: old?.schema || body.schema, summary: body.summary || old?.summary || '', tags: Array.isArray(body.tags) ? body.tags : old?.tags || [], dialect: sourceId, version: (old?.version || body.expectedVersion || 0) + 1, originalSql: body.sql } })()
          : body.publishAction && body.publishAction !== 'create'
          ? { id: 'published-' + publications.length, title: body.title, schema: body.schema, summary: body.summary || '', tags: Array.isArray(body.tags) ? body.tags : [], dialect: sourceId, version: 1, originalSql: body.sql }
          : { id: body.targetId || 'saved-template', title: body.title, schema: body.schema, summary: body.summary || '', tags: Array.isArray(body.tags) ? body.tags : [], dialect: sourceId, version: (body.expectedVersion || 0) + 1, originalSql: body.sql }
        items = [...items.filter(old => old.id !== item.id), item]; window.lastPublishResult = item; return item
      }
      if (action === 'knowledge-template-archive') { items = items.filter(item => item.id !== body.id); return { ok: true } }
      // 合并预览：两侧同连接同方言，结构字段只求够渲染；正文用真实条目内容做差异。
      if (action === 'knowledge-template-merge-preview') {
        const side = item => ({ id: item.id, title: item.title, version: item.version, connectionId: sourceId + '-fixture', dialect: sourceId,
          archiveGuard: { expectedVersion: item.version, expectedContentToken: 'fixture-' + item.id }, sql: item.originalSql || '',
          features: { operation: 'select', tables: ['demo'], columns: ['id'], conditionColumns: [], joins: [], aggregates: [], groupBy: [], orderBy: [], risk: 'read', parseOk: true }, statements: 1 })
        const target = items.find(item => item.id === body.targetId)
        return { target: side(target), sides: body.sourceIds.map(id => items.find(item => item.id === id)).filter(Boolean).map(side), blocked: [] }
      }
      // 合并结果：标题带「合并」后缀、版本固定 7，便于断言页签确实改绑到结果条目而不是原目标。
      if (action === 'knowledge-template-merge') {
        merges.push(body)
        const target = items.find(item => item.id === body.targetId)
        const merged = { id: 'merged-' + merges.length, title: (target?.title || '合并结果') + '（合并）', version: 7, mergedFrom: body.sourceIds,
          archiveGuard: { expectedVersion: 7, expectedContentToken: 'fixture-merged' }, mergeSources: [] }
        items = [...items.filter(item => item.id !== merged.id), { id: merged.id, title: merged.title, schema: target?.schema || schema, summary: '', tags: [], dialect: sourceId, version: merged.version, originalSql: body.sql }]
        window.lastMergeResult = merged
        return merged
      }
      throw new Error('unexpected template action ' + action)
    },
    executions: async (action, body, signal) => {
      if (action.startsWith('execution-document-')) ++documentCalls
      if (action === 'execution-wait') {
        ++waiters; maxWaiters = Math.max(maxWaiters, waiters)
        await new Promise(done => { let finished = false; const finish = () => { if (finished) return; finished = true; --waiters; clearTimeout(timer); signal?.removeEventListener('abort', finish); done() }; const timer = setTimeout(finish, 200); signal?.addEventListener('abort', finish, { once: true }); if (signal?.aborted) finish() })
        return { revision: 1, items: history, events: [], storage: window.storageState }
      }
      if (action === 'execution-get') return history.find(item => item.executionId === body.executionId)
      if (action.startsWith('shared-query-')) throw new Error('client used legacy document adapter')
      if (action === 'execution-persistence-retry') { window.storageRetryCount = (window.storageRetryCount || 0) + 1; if (window.storageRetryFailure) { window.storageRetryFailure = false; throw new Error('fixture persist failed') }; window.storageState = { executionHistory: { degraded: false, retrying: false }, workspace: { degraded: false } }; return { saved: true } }
      if (action === 'execution-document-get') { ++reads; const snapshot = canonicalDocument; if (window.deferGet) { window.deferGet = false; await new Promise(resolve => { window.pendingGet = resolve }) }; return { document: snapshot } }
      if (action === 'execution-latest') return {}
      if (action === 'execution-document-update') {
        let formatKind
        if (body.source === 'format') {
          formats.push(body)
          if (window.rejectFormat) { window.rejectFormat = false; throw new Error('fixture format rejected') }
          if (window.conflictFormat) { window.conflictFormat = false; canonicalDocument = { ...canonicalDocument, revision: canonicalDocument.revision + 1 } }
          formatKind = validateBrowserFormat(queryProjection(), { sql: body.text, schema: body.context.schema }, sourceId, body.revision, body.formatRange)
        } else if (window.deferSave) { window.deferSave = false; await new Promise((resolve, reject) => { (window.pendingSaves ||= []).push({ resolve, reject }) }) }
        canonicalDocument = updateExecutionDocument(canonicalDocument, body.text, body.source === 'format' && formatKind !== 'values' ? 'system' : 'user', body.revision, body.context)
        const snapshot = canonicalDocument
        if (body.source === 'format' && window.deferFormat) { window.deferFormat = false; await new Promise(resolve => { window.pendingFormat = resolve }) }
        return { document: snapshot }
      }
      if (action === 'execution-document-control') { if (window.missingControlReceipt) { window.missingControlReceipt = false; return {} }; if (body.revision !== canonicalDocument.revision) throw new Error('fixture stale revision'); canonicalDocument = controlExecutionDocument(canonicalDocument, body.controller); const snapshot = canonicalDocument; if (window.deferControl) { window.deferControl = false; await new Promise(resolve => { window.pendingControl = resolve }) }; return { document: snapshot } }
      if (action === 'execution-document-run') { const identity = { conversationId: 'fixture', sourceId, context: { ...canonicalDocument.context }, connectionId: window.fixture.inspect().connectionId, generation: window.fixture.inspect().generation, schema: canonicalDocument.context.schema, queryRevision: canonicalDocument.revision, documentText: canonicalDocument.text, executedSql: body.text || canonicalDocument.text, initiator: 'user' }; if (window.failAiRun) { window.failAiRun = false; throw Object.assign(new Error('fixture partial commit'), { ...identity, identity, executionId: 'partial-execution', executionStatus: 'unknown', steps: [{ index: 0, sql: 'INSERT one', status: 'succeeded', affectedRows: 1 }, { index: 1, sql: 'INSERT two', status: 'unknown' }, { index: 2, sql: 'INSERT three', status: 'not-run' }], batch: [{ ...result, affectedRows: 1 }] }) }; calls.push(body.text || canonicalDocument.text); if (window.deferAiRun) { window.deferAiRun = false; await new Promise(resolve => { window.pendingAiRun = resolve }) }; return { ...identity, identity, result: window.lateAiResult || result, executionId: 'fixture-execution', status: 'succeeded' } }
      return { items: [] }
    },
  }
  // 真实连接层：仅在停止用例里接管 executeManual，用来验证「在途 fetch 被中止」的传输层翻译
  // （src/client/connection-bridge.ts 的 fetch catch → transportRequestError(..., 'fetch')）。
  const transport = connectionBridge('fixture', bridge)
  const nativeFetch = window.fetch
  window.fetch = (input, init) => {
    const url = String(input)
    if (!url.includes('/connections')) return nativeFetch(input, init)
    const body = JSON.parse(init?.body || '{}')
    if (body.action !== 'manual-query') return Promise.resolve(new Response(JSON.stringify({ error: 'fixture route ' + body.action }), { status: 500, headers: { 'Content-Type': 'application/json' } }))
    calls.push(body.input?.sql)
    if (!window.abortInFlight) return Promise.resolve(new Response(JSON.stringify({ columns: ['id'], rows: [['1']], truncated: false, elapsedMs: 1 }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    // 浏览器中止 fetch：以 AbortError 拒绝，连接层据此判定请求结果未知。
    return new Promise((resolve, reject) => init?.signal?.addEventListener('abort', () => {
      window.stoppedQueries = (window.stoppedQueries || 0) + 1
      reject(new DOMException('The operation was aborted.', 'AbortError'))
    }, { once: true }))
  }
  let remount
  function Fixture() {
    const [epoch, setEpoch] = useState(0)
    const [connection, setConnection] = useState({ id: sourceId + '-fixture', generation: 'g1', name: sourceId, dialect: sourceId, environment: 'sit', database: schema, live: true, health: 'ready', workbench: { schema } })
    const persisted = useRef({ tabs: [{ id: 'sql:restored', name: '原查询', sql: 'SELECT 1', sequence: 1, target: { connectionId: sourceId + '-fixture', schema } }], activeTabId: 'sql:restored' })
    remount = () => setEpoch(value => value + 1)
    const context = { host: bridge, connection, connections: [connection], ...persisted.current, onSaveTabs(next) { persisted.current = next; patches.push(next) }, onPick() {}, onWorkbench(id, patch) { setConnection(previous => previous.id === id ? { ...previous, workbench: { ...previous.workbench, ...patch } } : previous) } }
    const module = clientModules.get(sourceId)
    const editorView = () => EditorView.findFromDOM(document.querySelector('.db-tab-slot:not([hidden]) .cm-content'))
    window.selectSql = (from, to, reverse = false) => editorView().dispatch({ selection: { anchor: reverse ? to : from, head: reverse ? from : to } })
    window.sqlEditorState = () => { const view = editorView(); return { text: view.state.doc.toString(), anchor: view.state.selection.main.anchor, head: view.state.selection.main.head } }
    window.editorPosCoords = pos => { const c = editorView().coordsAtPos(pos); return { x: c.left + 2, y: (c.top + c.bottom) / 2 } }
    window.multipleSqlSelections = () => { const view = editorView(); view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.allowMultipleSelections.of(true)) }); view.dispatch({ selection: EditorSelection.create([EditorSelection.range(0, 4), EditorSelection.range(5, 9)]) }) }
    window.fixture = { addHistory: (id, text, target, status = 'succeeded') => history.push({ ...catalogRecord, executionId: id, title: id, operation: 'workbench_shared_query', type: 'write', connectionId: sourceId + '-fixture', generation: 'g1', schema: target, executedSql: text, status, events: [] }), calls, patches, publications, formats, remount: () => remount(), inspect: () => ({ maxWaiters, documentCalls, sharedQuery: queryProjection(), reads, connectionId: connection.id, generation: connection.generation }), reconnect: () => setConnection(previous => ({ ...previous, generation: 'g2' })), entries: () => items, mutate: (id, changes) => { const old = items.find(item => item.id === id); if (!old) return; const next = { ...old, ...changes, version: changes.version ?? old.version + 1 }; items = [...items.filter(item => item.id !== id), next]; return next }, archive: id => { items = items.filter(item => item.id !== id) } }
    return <div className="db-workbench"><StandardSourceMount key={epoch} module={module} context={context} /></div>
  }
  createRoot(document.getElementById('app')).render(<Fixture />)
` }, bundle: true, format: 'esm', outdir: run, entryNames: 'fixture' })
await writeFile(join(run, 'index.html'), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app,.db-workbench{height:100%;margin:0}</style><div id="app"></div><script type="module" src="/fixture.js"></script>')
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://fixture').pathname
  const file = path === '/fixture.js' ? 'fixture.js' : path === '/fixture.css' ? 'fixture.css' : 'index.html'
  response.setHeader('content-type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html')
  response.end(await readFile(join(run, file)))
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const browser = await launchBrowser({ headless: true })
const errors = [], checks = []
try {
  for (const source of ['mysql', 'oracle']) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
    page.on('pageerror', error => { errors.push(error.message); console.error(`[pageerror:${source}]`, error.message) })
    try {
      await page.goto(`http://127.0.0.1:${server.address().port}/?source=${source}${focus ? '&focus=' + focus : ''}`)
      page.setDefaultTimeout(8000)
      const restoredTab = page.locator('[data-tab-id="sql:restored"]').getByRole('tab')
      await restoredTab.waitFor()
      assert.equal(await restoredTab.getAttribute('aria-selected'), 'true')
      assert.match(await restoredTab.innerText(), new RegExp(source, 'i'))
      const editor = () => page.locator('.db-tab-slot:not([hidden]) .cm-content:visible').first()
      const showEditor = async () => {
        if (await editor().isVisible()) return
        const edit = page.locator('.db-tab-slot:not([hidden])').getByRole('tab', { name: '编辑', exact: true })
        if (await edit.isVisible()) await edit.click({ timeout: 2000 }).catch(async error => {
          if (!await editor().isVisible()) throw error
        })
      }
      const fillEditor = async text => { await showEditor(); await editor().click(); await page.keyboard.press('Control+A'); await page.keyboard.insertText(text) }
      const explain = async body => {
        await body.getByRole('button', { name: '更多执行方式', exact: true }).click()
        await page.getByRole('menuitem', { name: '解释 SQL', exact: true }).click()
      }
      const checkStructureClose = async () => {
        const body = page.locator('.db-tab-slot:not([hidden])')
        const picker = body.getByLabel('选择表结构', { exact: true })
        await picker.click()
        await page.getByRole('listbox').getByRole('option', { name: 'demo', exact: true }).click()
        await page.getByRole('button', { name: '关闭表结构', exact: true }).click()
        assert.equal(await page.locator('.db-structure-pane').count(), 0)
        assert.equal(await picker.inputValue(), 'demo', 'closing preserves the selected table')
        await picker.click()
        await page.getByRole('listbox').getByRole('option', { name: 'demo', exact: true }).click()
        await page.setViewportSize({ width: 420, height: 800 })
        if (await body.locator('.db-knowledge-library').count()) {
          await page.waitForFunction(() => {
            const panel = document.querySelector('.db-tab-slot:not([hidden]) .is-knowledge-compact .db-template-list-pane')
            return panel && getComputedStyle(panel).position === 'absolute'
          })
          const metadataBounds = await body.getByLabel('标题', { exact: true }).boundingBox()
          assert.ok(metadataBounds && metadataBounds.width >= 150 && metadataBounds.x >= 0, 'collapsed knowledge list leaves usable metadata width')
        }
        if (await body.locator('.db-ai-executions').count()) {
          await body.locator('.db-ai-executions.is-compact.is-detail-overlay').waitFor()
        }
        // 窄屏有结果时默认停在“结果”，先按真实交互切回编辑区，再检查宽度。
        await body.locator('.db-sql-run-workspace.is-compact-view').waitFor()
        await showEditor()
        const bounds = await editor().boundingBox()
        assert.ok(bounds && bounds.width > 20 && bounds.x >= 0 && bounds.x + bounds.width <= 421, 'editor remains usable with structure on a narrow screen')
        await page.setViewportSize({ width: 1200, height: 800 })
        // 关闭动作必须在桌面宽度下验：420 窄屏与经验库紧凑布局本来就会收起结构区，
        // 在那里点关闭测到是布局收起，不是「关闭表结构」的交互。
        await page.locator('.db-structure-pane').waitFor()
        await page.getByRole('button', { name: '关闭表结构', exact: true }).click()
        assert.equal(await page.locator('.db-structure-pane').count(), 0)
      }
      // 「新建查询」走页签条左侧的「＋」（单动作，点下去直接建）；「AI 查询」点常驻的 AI 页签。
      const openTask = async name => {
        if (name === 'AI 查询') { await page.getByRole('tab', { name: 'AI', exact: true }).click(); return }
        await page.getByRole('button', { name: '新建任务', exact: true }).click()
      }
      const tabSchema = source === 'oracle' ? 'APP' : 'app'
      const schemaBranch = async schemaName => {
        const connection = page.locator(`[data-connection-id="${source}-fixture"]`)
        const expandConnection = connection.getByRole('button', { name: `展开 ${source}`, exact: true })
        if (await expandConnection.isVisible()) await expandConnection.click()
        const node = connection.locator('.db-schema-node').filter({ has: page.locator('.db-tree-label').getByText(schemaName, { exact: true }) })
        await node.waitFor()
        const expandSchema = node.getByRole('button', { name: `展开 ${schemaName}`, exact: true })
        if (await expandSchema.isVisible()) await expandSchema.click()
        return node
      }
      const openQueries = async (schemaName = tabSchema) => {
        const node = await schemaBranch(schemaName)
        await node.locator('.db-queries-node > .db-tree-row .db-tree-label').click()
        await page.locator('.db-tab-slot:not([hidden]) .db-queries-page').waitFor()
      }
      const openObject = async () => {
        const node = await schemaBranch(tabSchema)
        const expandTables = node.getByRole('button', { name: '展开表', exact: true })
        if (await expandTables.isVisible()) await expandTables.click()
        await node.locator('.db-tree-label').getByText('demo', { exact: true }).dblclick()
      }
      const queryRow = title => page.locator('.db-tab-slot:not([hidden]) .db-queries-page tbody tr').filter({ hasText: title })
      const showQueries = async () => {
        await page.getByRole('tab', { name: '对象', exact: true }).click()
        await page.locator('.db-tab-slot:not([hidden]) .db-queries-page').waitFor()
      }
      const formatAction = async name => {
        const active = page.locator('.db-tab-slot:not([hidden])')
        const button = active.getByRole('button', { name }).first()
        const menu = active.getByRole('button', { name: '更多查询操作', exact: true })
        if (await button.isVisible() || !await menu.isVisible()) await button.click()
        else {
          await menu.click()
          await page.getByRole('menuitem', { name }).click()
        }
      }
      const format = () => formatAction(/^格式化(?:全文|选中)$/)
      const textState = () => page.evaluate(() => window.sqlEditorState())
      const select = (from, to, reverse = false) => page.evaluate(([from, to, reverse]) => window.selectSql(from, to, reverse), [from, to, reverse])
      const selectionFormat = () => formatAction(/^格式化选中$/)
      const openEntryDetails = async () => {
        const tab = page.locator('.db-tab-slot:not([hidden])')
        const details = tab.getByRole('button', { name: '条目详情', exact: true })
        if (await details.isVisible()) await details.click()
        else {
          await tab.getByRole('button', { name: '更多条目操作', exact: true }).click()
          await page.getByRole('menuitem', { name: '条目详情', exact: true }).click()
        }
        await page.getByRole('dialog', { name: '条目详情', exact: true }).waitFor()
      }
      const undo = async () => { await editor().focus(); await page.keyboard.press('Control+z') }
      const redo = async () => { await editor().focus(); await page.keyboard.press('Control+y') }
      if (focus === 'structure-ref') {
        const body = page.locator('.db-tab-slot:not([hidden])')
        const picker = body.getByLabel('选择表结构', { exact: true })
        await picker.click()
        assert.equal(await page.getByRole('listbox').getByRole('button', { name: '不显示表结构', exact: true }).count(), 0, 'table picker has no empty option')
        await page.getByRole('listbox').getByRole('option', { name: 'demo', exact: true }).click()
        const pane = page.locator('.db-structure-pane')
        await pane.waitFor()
        await pane.locator('.db-structure-table tbody tr').first().waitFor()
        assert.equal(await pane.locator('.db-structure-table-comment').innerText(), '演示表', 'pane shows table comment')
        assert.match(await pane.locator('.db-structure-table thead').innerText(), /备注/, 'column table has comment column')
        assert.equal(await pane.locator('.db-structure-comment').first().innerText(), '主键', 'field comment shows in comment column')
        await pane.getByRole('tab', { name: '建表语句', exact: true }).click()
        await pane.locator('.db-structure-ddl').waitFor()
        assert.match(await pane.locator('.db-structure-ddl').innerText(), /CREATE TABLE demo/, 'DDL tab shows create statement')
        await pane.getByRole('tab', { name: '字段', exact: true }).click()
        await pane.locator('.db-structure-table').waitFor()
        // 悬停立即显示完整内容；打开下拉后提示立即消失（合成 pointerover + click 控制时序，避免 260ms 自动展开竞态）。
        const tooltipResult = await page.evaluate(async () => {
          const input = document.querySelector('.db-table-picker input')
          input.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
          await new Promise(resolve => setTimeout(resolve, 350))
          const shown = document.querySelector('.db-tooltip-layer')?.textContent ?? null
          const afterHoverOpen = input.getAttribute('aria-expanded')
          input.click()
          await new Promise(resolve => setTimeout(resolve, 30))
          return { shown, afterHoverOpen, afterOpenTip: document.querySelector('.db-tooltip-layer')?.textContent ?? null, open: input.getAttribute('aria-expanded') }
        })
        assert.equal(tooltipResult.shown, 'demo', 'hover shows full content immediately')
        assert.equal(tooltipResult.afterHoverOpen, 'false', 'hover does not open the dropdown')
        assert.equal(tooltipResult.open, 'true', 'clicking opens the dropdown')
        assert.equal(tooltipResult.afterOpenTip, null, 'tooltip hides when dropdown opens')
        assert.equal(await page.locator('.db-tooltip-layer').count(), 0, 'tooltip layer removed while dropdown is open')
        await page.keyboard.press('Escape')
        // 框内清除按钮
        const clear = body.getByRole('button', { name: '清除表结构', exact: true })
        await clear.waitFor()
        await clear.click()
        assert.equal(await pane.count(), 0, 'clear button closes structure pane')
        assert.equal(await picker.inputValue(), '', 'clear button resets selected table')
        // 编辑器右键：表名/表选区 → 查看详情置顶；语句/非表选区 → 运行已选择的置顶，不显示查看详情
        const sqlText = 'SELECT * FROM demo WHERE id = 1'
        await fillEditor(sqlText)
        const idCoords = await page.evaluate(() => window.editorPosCoords(25))
        await page.mouse.click(idCoords.x, idCoords.y, { button: 'right' })
        const menu = page.locator('.db-operation-menu')
        await menu.waitFor()
        assert.equal(await page.getByRole('menuitem', { name: '查看详情', exact: true }).count(), 0, 'column name is not a table reference')
        assert.equal(await page.getByRole('menuitem', { name: '显示表格', exact: true }).count(), 0, '显示表格 label is gone')
        assert.deepEqual(await menu.getByRole('menuitem').evaluateAll(nodes => nodes.slice(0, 1).map(node => ({ text: node.textContent.trim(), primary: node.classList.contains('db-menu-primary') }))), [{ text: '运行已选择的', primary: true }], 'non-table menu starts with run selection')
        await page.keyboard.press('Escape')
        await page.evaluate(() => window.selectSql(14, 18))
        const tableCoords = await page.evaluate(() => window.editorPosCoords(15))
        await page.mouse.click(tableCoords.x, tableCoords.y, { button: 'right' })
        await menu.waitFor()
        assert.deepEqual(await menu.getByRole('menuitem').evaluateAll(nodes => nodes.slice(0, 2).map(node => ({ text: node.textContent.trim(), primary: node.classList.contains('db-menu-primary') }))), [{ text: '查看详情', primary: true }, { text: '运行已选择的', primary: false }], 'table selection shows 查看详情 first')
        await page.keyboard.press('Escape')
        await page.evaluate(() => { const length = window.sqlEditorState().text.length; window.selectSql(0, length) })
        const statementCoords = await page.evaluate(() => window.editorPosCoords(15))
        await page.mouse.click(statementCoords.x, statementCoords.y, { button: 'right' })
        await menu.waitFor()
        assert.equal(await page.getByRole('menuitem', { name: '查看详情', exact: true }).count(), 0, 'statement selection never shows table details')
        assert.deepEqual(await menu.getByRole('menuitem').evaluateAll(nodes => nodes.slice(0, 2).map(node => ({ text: node.textContent.trim(), primary: node.classList.contains('db-menu-primary') }))), [{ text: '运行已选择的', primary: true }, { text: '运行全部', primary: false }], 'statement selection puts run selection first')
        await page.keyboard.press('Escape')
        await page.evaluate(() => window.selectSql(15, 15))
        const tableRefCoords = await page.evaluate(() => window.editorPosCoords(15))
        await page.mouse.click(tableRefCoords.x, tableRefCoords.y, { button: 'right' })
        await menu.waitFor()
        assert.deepEqual(await menu.getByRole('menuitem').evaluateAll(nodes => nodes.slice(0, 2).map(node => ({ text: node.textContent.trim(), primary: node.classList.contains('db-menu-primary') }))), [{ text: '查看详情', primary: true }, { text: '运行已选择的', primary: false }], 'right-click on table name shows 查看详情 first')
        await page.getByRole('menuitem', { name: '查看详情', exact: true }).click()
        await page.locator('.db-structure-pane').waitFor()
        await page.locator('.db-structure-pane .db-structure-table tbody tr').first().waitFor()
        assert.equal(await body.getByLabel('选择表结构', { exact: true }).inputValue(), 'demo')
        assert.match(await page.locator('.db-structure-pane').innerText(), /演示表/)
        checks.push(`${source}: structure pane shows table/field comments and DDL tab; table picker has clear button and hover tooltip hides on open; editor context menu orders 查看详情 first for table selections and hides it for statements`)
        continue
      }
      if (focus === 'b56') {
        const body = page.locator('.db-tab-slot:not([hidden])')
        const run = body.getByRole('button', { name: '运行', exact: true }).first()
        await fillEditor('select 1')
        await run.click()
        await page.waitForFunction(() => !document.querySelector('.db-tab-slot:not([hidden]) button.db-primary')?.disabled)
        await body.getByRole('button', { name: '保留上次结果：已关闭', exact: true }).click()
        await fillEditor('select 2; select 3')
        await page.evaluate(() => { window.deferQueryAfter = window.fixtureQueryCalls + 1 })
        await run.click()
        await page.waitForFunction(() => !!window.pendingQuery)
        assert.equal(await body.locator('.rtab-close').first().isDisabled(), true, 'running results cannot be closed')
        await page.evaluate(() => { window.pendingQuery.resolve({ columns: [], rows: [], elapsedMs: 1, batch: [{ columns: [], rows: [] }, { columns: [], rows: [] }] }); window.pendingQuery = null })
        await page.waitForFunction(() => !document.querySelector('.db-tab-slot:not([hidden]) button.db-primary')?.disabled && document.querySelectorAll('.db-tab-slot:not([hidden]) .rtab-close').length >= 2)
        assert.equal(await body.locator('.rtab-close').first().isEnabled(), true, 'normal completion re-enables result closing')
        await fillEditor('select 4')
        await run.click()
        await page.waitForFunction(() => !document.querySelector('.db-tab-slot:not([hidden]) button.db-primary')?.disabled)
        checks.push(`${source}: running archived result close disabled; completion re-enables closing and releases the execution lock`)
        continue
      }
      if (focus === 'knowledge-header' || focus === 'b44') {
        await openQueries()
        await queryRow('经验 A').dblclick()
        await page.waitForFunction(() => document.querySelector('[role="tab"][aria-selected="true"] .db-task-name')?.textContent === '经验 A')
        assert.equal(await editor().innerText(), 'SELECT 10')
        await fillEditor('SELECT 11')
        await page.keyboard.press('Control+s')
        await page.waitForFunction(() => window.lastPublishResult?.version === 2)
        await page.locator('.db-tab-slot:not([hidden])').getByLabel('有未保存修改', { exact: true }).waitFor({ state: 'detached' })
        await fillEditor('SELECT 12')
        await page.evaluate(() => { window.deferPublish = true })
        await page.keyboard.press('Control+s')
        await page.waitForFunction(() => !!window.pendingPublish)
        const publicationsDuringSave = await page.evaluate(() => window.fixture.publications.length)
        await page.keyboard.press('Control+s')
        assert.equal(await page.evaluate(() => window.fixture.publications.length), publicationsDuringSave)
        await fillEditor('SELECT 92')
        await openEntryDetails()
        await page.getByLabel('条目简介', { exact: true }).fill('保存期间新简介')
        await page.getByLabel('条目标签', { exact: true }).fill('new, draft')
        if (focus === 'knowledge-header') {
          await page.evaluate(() => { window.pendingPublish(); window.pendingPublish = null })
          await page.waitForFunction(() => window.lastPublishResult?.version === 3)
          assert.equal(await page.getByLabel('条目简介', { exact: true }).inputValue(), '保存期间新简介')
          assert.equal(await page.getByLabel('条目标签', { exact: true }).inputValue(), 'new, draft')
          checks.push(`${source}: entry details is clickable when the workbench card is narrow within a 1200px viewport`)
          continue
        }
        await page.evaluate(() => { window.pendingPublish(); window.pendingPublish = null })
        await page.waitForFunction(() => window.lastPublishResult?.version === 3)
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        assert.equal(await editor().innerText(), 'SELECT 92')
        assert.equal(await page.getByLabel('条目简介', { exact: true }).inputValue(), '保存期间新简介')
        assert.equal(await page.getByLabel('条目标签', { exact: true }).inputValue(), 'new, draft')
        assert.equal(await page.locator('.db-tab-slot:not([hidden])').getByLabel('有未保存修改', { exact: true }).count(), 1)
        assert.equal(await page.getByLabel('条目标题', { exact: true }).count(), 0, '查询名称只在页签显示，卡头不再提供标题输入')
        const activeTabName = page.locator('[role="tab"][aria-selected="true"] .db-task-name')
        assert.equal(await activeTabName.innerText(), await page.evaluate(() => window.lastPublishResult.title))
        await page.keyboard.press('Control+s')
        await page.waitForFunction(() => window.lastPublishResult?.version === 4)
        await page.locator('.db-tab-slot:not([hidden])').getByLabel('有未保存修改', { exact: true }).waitFor({ state: 'detached' })
        assert.equal(await activeTabName.innerText(), '经验 A')
        assert.equal(await page.evaluate(() => window.fixture.publications.at(-1).sql), 'SELECT 92')
        checks.push('late save receipt preserves newer SQL, summary, tags and dirty state; consecutive save captures them')
        continue
      }
      await checkStructureClose()
      const duplicated = 'SELECT * FROM t WHERE code IN (A001 A002);\nSELECT * FROM t WHERE code IN (A001 A002);'
      const valueFrom = duplicated.lastIndexOf('A001'), valueTo = valueFrom + 9
      const converted = duplicated.slice(0, valueFrom) + "'A001', 'A002'" + duplicated.slice(valueTo)
      await fillEditor(duplicated)
      await select(valueFrom, valueTo, true)
      await selectionFormat()
      assert.deepEqual(await textState(), { text: converted, anchor: valueFrom + 14, head: valueFrom })
      await undo()
      assert.equal((await textState()).text, duplicated)
      await redo()
      assert.equal((await textState()).text, converted)
      await fillEditor("SELECT 'A001 A002';")
      await select(8, 17)
      await selectionFormat()
      await page.getByRole('alert').filter({ hasText: '选区不能截断' }).waitFor()
      assert.equal((await textState()).text, "SELECT 'A001 A002';")
      await fillEditor('SELECT 1;\n  \tSELECT 2;')
      const white = (await textState()).text
      const whiteFrom = white.indexOf('\n')
      await select(whiteFrom, white.indexOf('SELECT 2'))
      await selectionFormat()
      assert.equal((await textState()).text, white)
      await fillEditor('(001 002)')
      await select(0, 9)
      await selectionFormat()
      assert.equal((await textState()).text, "('001', '002')")
      await fillEditor('A001 A002')
      await page.evaluate(() => window.multipleSqlSelections())
      await selectionFormat()
      await page.getByRole('alert').filter({ hasText: '一个连续选区' }).waitFor()
      assert.equal((await textState()).text, 'A001 A002')
      await fillEditor('SELECT 100')
      await openTask('新建查询')
      await fillEditor('SELECT 1; SELECT FAIL; SELECT 3;')
      await page.locator('.db-tab-slot:not([hidden])').getByRole('button', { name: '运行', exact: true }).first().click()
      const manualScript = 'SELECT 1; SELECT FAIL; SELECT 3;'
      await page.locator('.db-tab-slot:not([hidden]) .db-sql-step-item.is-unknown').waitFor()
      assert.equal((await page.evaluate(() => window.fixture.calls)).length, 1, 'unknown script is not replayed automatically')
      assert.equal(await page.getByRole('button', { name: '仅重试此条', exact: true }).count(), 0, 'unknown receipt cannot offer a falsely safe statement retry')
      assert.equal(await page.getByRole('button', { name: '从此条继续', exact: true }).count(), 0)
      // SQL 页签 ↔ 查询列表审批联动：unknown 回执在切走审批、再切回后仍然保留。
      const scriptTabId = await page.locator('.db-query-tab.is-active').getAttribute('data-tab-id')
      const scriptTab = page.locator(`[data-tab-id="${scriptTabId}"]`).getByRole('tab')
      await page.evaluate(() => {
        window.pendingTidy = [{ id: 'tidy-1', kind: 'update', expectedVersion: 1, risk: 'same',
          before: { title: '经验 A', summary: '旧说明', tags: [], text: 'SELECT 10' },
          after: { title: '经验 A', summary: '新说明', tags: [], text: 'SELECT 10' } }]
      })
      await openQueries()
      const tidyBanner = page.locator('.db-tab-slot:not([hidden]) .db-template-tidy-banner')
      await tidyBanner.getByText('待审批 1 条', { exact: true }).waitFor()
      await tidyBanner.getByRole('button', { name: '全部通过', exact: true }).click()
      await tidyBanner.getByText('已通过 1 条。', { exact: true }).waitFor()
      const tidyCall = (await page.evaluate(() => window.tidyCalls)).at(-1)
      assert.equal(tidyCall.action, 'knowledge-template-tidy-apply')
      assert.equal(tidyCall.body.connectionId, source + '-fixture')
      assert.equal(tidyCall.body.batchId, 'tidy-1')
      assert.equal(tidyCall.body.ids, undefined, '整批通过不应携带 ids')
      await scriptTab.click()
      const keptSteps = await page.evaluate(() => [...document.querySelectorAll('.db-tab-slot:not([hidden]) .db-sql-step-item')].map(node => ({ cls: node.className, text: node.innerText })))
      assert.equal(keptSteps.length, 1, '切走审批再切回后步骤不能被清空')
      assert.match(keptSteps[0].cls, /is-unknown/)
      assert.ok(keptSteps[0].text.includes('结果未知'), '未知回执状态必须保留\n' + keptSteps[0].text)
      await page.evaluate(() => { window.allowRetry = true })
      await page.locator('.db-tab-slot:not([hidden])').getByRole('button', { name: '运行', exact: true }).first().click()
      await page.waitForFunction(() => window.fixture.calls.length === 2)
      await page.locator('.db-tab-slot:not([hidden])').getByText('fixture value', { exact: true }).first().waitFor()
      assert.deepEqual(await page.evaluate(() => window.fixture.calls.slice(0, 2)), [manualScript, manualScript], 'user may explicitly execute the complete script again')
      // A definitive before-dispatch failure permits explicit retry of the one
      // submitted script; there is no client-side per-statement continuation.
      await page.evaluate(() => { window.rejectBeforeDispatch = true })
      await page.locator('.db-tab-slot:not([hidden])').getByRole('button', { name: '运行', exact: true }).first().click()
      await page.getByRole('button', { name: '仅重试此条', exact: true }).waitFor()
      assert.equal(await page.getByRole('button', { name: '从此条继续', exact: true }).count(), 0)
      assert.equal((await page.evaluate(() => window.fixture.calls)).length, 3)
      await page.getByRole('button', { name: '仅重试此条', exact: true }).click()
      await page.waitForFunction(() => window.fixture.calls.length === 4)
      assert.deepEqual(await page.evaluate(() => window.fixture.calls.slice(2, 4)), [manualScript, manualScript])
      await page.locator(`[data-tab-id="${scriptTabId}"]`).getByLabel('关闭页签', { exact: true }).click()
      await page.getByRole('dialog', { name: '未保存的修改' }).getByRole('button', { name: '放弃并关闭' }).click()
      await scriptTab.waitFor({ state: 'detached' })
      await openTask('新建查询')
      assert.notEqual(await page.locator('.db-query-tab.is-active').getAttribute('data-tab-id'), scriptTabId)
      assert.equal(await editor().innerText().then(text => text.trim()), '', 'closing a tab discards its runtime draft')
      await restoredTab.click()
      assert.equal(await editor().innerText(), 'SELECT 100')
      const closeStructure = page.getByRole('button', { name: '关闭表结构', exact: true })
      if (await closeStructure.isVisible()) await closeStructure.click()
      await fillEditor('SELECT 100 /* SLOW */')
      await page.locator('.db-tab-slot:not([hidden])').getByRole('button', { name: '运行', exact: true }).first().click()
      await page.waitForFunction(() => window.fixture.calls.includes('SELECT 100 /* SLOW */'))
      await showEditor()
      await page.locator('.db-tab-slot:not([hidden])').getByRole('button', { name: '停止', exact: true }).first().click()
      await page.waitForFunction(() => window.stoppedQueries === 1)
      await page.waitForFunction(() => !document.querySelector('.db-tab-slot:not([hidden]) button.db-primary')?.disabled)
      assert.equal(await editor().innerText(), 'SELECT 100 /* SLOW */')
      // 停止单条脚本：已派发但收不到可信回执 → 结果未知。
      const stoppedSingle = page.locator('.db-tab-slot:not([hidden]) .db-sql-step-item').first()
      assert.match(await stoppedSingle.getAttribute('class'), /is-unknown/)
      // 派发前失败（宿主 open/prepare 失败，未被客户端中止）：首条失败、其余未执行。
      // 这不是「停止」——停止走真实连接层，见下一段。
      await fillEditor('SELECT 200;\nSELECT 201;')
      await page.evaluate(() => { window.preDispatchFailure = true })
      const runBody = page.locator('.db-tab-slot:not([hidden])')
      await explain(runBody)
      await page.waitForFunction(() => document.querySelectorAll('.db-tab-slot:not([hidden]) .db-sql-step-item').length === 2)
      const preDispatchSteps = await page.evaluate(() => [...document.querySelectorAll('.db-tab-slot:not([hidden]) .db-sql-step-item')].map(node => ({ cls: node.className, text: node.innerText })))
      assert.equal(preDispatchSteps.length, 2, '解释两条语句应生成两条回执')
      assert.match(preDispatchSteps[0].cls, /is-failed/)
      assert.match(preDispatchSteps[1].cls, /is-skipped/)
      assert.ok(preDispatchSteps[1].text.includes('未执行'), '未派发步骤必须显示未执行\n' + preDispatchSteps[1].text)
      // 用户点「停止」：真实 connectionBridge + 模拟 fetch 中止 → 传输层翻译为
      // effect unknown / phase receipt / requestPhase fetch，两条 EXPLAIN 都应显示「结果未知」。
      await fillEditor('SELECT 210;\nSELECT 211;')
      await page.evaluate(() => { window.transportStop = true; window.abortInFlight = true })
      await explain(runBody)
      await page.waitForFunction(() => String(window.fixture.calls.at(-1)).includes('SELECT 210'))
      await showEditor()
      await runBody.getByRole('button', { name: '停止', exact: true }).first().click()
      await page.waitForFunction(() => window.stoppedQueries === 2)
      const cancelledSteps = await page.evaluate(() => [...document.querySelectorAll('.db-tab-slot:not([hidden]) .db-sql-step-item')].map(node => ({ cls: node.className, text: node.innerText })))
      assert.equal(cancelledSteps.length, 2, '停止后仍应保留两条回执')
      assert.ok(cancelledSteps.every(step => /is-unknown/.test(step.cls)), '停止后在途请求结果未知，不能标成失败/未执行\n' + JSON.stringify(cancelledSteps))
      assert.ok(cancelledSteps.every(step => step.text.includes('结果未知')), '停止后每条都应显示结果未知\n' + JSON.stringify(cancelledSteps))
      await page.evaluate(() => { window.transportStop = false; window.abortInFlight = false })
      // 写回执带影响行数（回执列表在「消息」页签渲染）。
      await fillEditor('UPDATE demo SET value = 1')
      await runBody.getByRole('button', { name: '运行', exact: true }).first().click()
      await page.waitForFunction(() => !document.querySelector('.db-tab-slot:not([hidden]) button.db-primary')?.disabled)
      await runBody.getByRole('tab', { name: '消息', exact: true }).click()
      const writeStep = runBody.locator('.db-sql-step-item').first()
      await writeStep.waitFor()
      const writeText = await writeStep.innerText()
      assert.ok(writeText.includes('成功'), '写回执必须显示成功状态\n' + writeText)
      await page.getByText('2 行 · 1 ms', { exact: true }).waitFor()
      await fillEditor('SELECT 100')
      // 解释：无选区时覆盖编辑区全部语句（每条独立 EXPLAIN），有选区时只解释选区内语句。
      const explainBody = page.locator('.db-tab-slot:not([hidden])')
      const keepToggle = explainBody.getByRole('button', { name: '保留上次结果：已关闭', exact: true })
      await keepToggle.waitFor()
      assert.ok(((await keepToggle.getAttribute('title')) || '').includes('已关闭'), 'keep toggle title reflects off state')
      await keepToggle.click()
      const keepOn = explainBody.getByRole('button', { name: '保留上次结果：已开启', exact: true })
      await keepOn.waitFor()
      assert.equal(await keepOn.getAttribute('aria-pressed'), 'true', 'keep toggle exposes pressed state')
      await keepOn.click()
      await explainBody.getByRole('button', { name: '保留上次结果：已关闭', exact: true }).waitFor()
      assert.equal(await explainBody.locator('.db-sql-toolbar').getByRole('button', { name: '更多查询操作', exact: true }).count(), 0, 'overflow menu is gone')
      await fillEditor('SELECT 1;\nSELECT 2;')
      let explainCalls = await page.evaluate(() => window.fixture.calls.length)
      await explain(explainBody)
      await page.waitForFunction(count => window.fixture.calls.length === count + 1, explainCalls)
      const explainedAll = (await page.evaluate(() => window.fixture.calls.at(-1))).split(';\n')
      assert.equal(explainedAll.length, 2, 'explain without selection covers every statement')
      assert.ok(explainedAll.every(part => /^EXPLAIN\b/i.test(part)), 'every statement is wrapped as EXPLAIN')
      await explainBody.getByRole('tab', { name: '结果2', exact: true }).waitFor()
      await select(0, 9)
      await explainBody.getByRole('button', { name: /^(?:运行|执行)选中$/ }).first().waitFor()
      explainCalls = await page.evaluate(() => window.fixture.calls.length)
      await explain(explainBody)
      await page.waitForFunction(count => window.fixture.calls.length === count + 1, explainCalls)
      const explainedSelection = await page.evaluate(() => window.fixture.calls.at(-1))
      assert.ok(/^EXPLAIN\b/i.test(explainedSelection) && explainedSelection.includes('SELECT 1') && !explainedSelection.includes('SELECT 2'), 'selection explain stays inside the selection')
      await fillEditor('SELECT 100')
      await openObject()
      await page.getByRole('tab', { name: /app\.demo/i }).waitFor()
      await openObject()
      assert.equal(await page.getByRole('tab', { name: /app\.demo/i }).count(), 1)
      await openTask('AI 查询')
      // Catalog records were already excluded from the visible AI query history.
      // Feeding a real catalog record must not introduce a new history item or editor result.
      await page.waitForFunction(() => window.fixture.inspect().reads > 0)
      await checkStructureClose()
      assert.equal(await page.locator('.db-ai-item-main').filter({ hasText: '查找 app 中的表' }).count(), 0)

      const saveText = async text => {
        await fillEditor(text)
        await page.waitForFunction(text => window.fixture.inspect().sharedQuery.sql === text, text)
      }
      const runCount = await page.evaluate(() => window.fixture.calls.length)
      // Selection conversion uses real offsets/history and is a human edit in the canonical document.
      await saveText(duplicated)
      await page.getByRole('button', { name: '归还 AI', exact: true }).click()
      await page.waitForFunction(() => window.fixture.inspect().sharedQuery.controller === 'ai')
      await select(valueFrom, valueTo, true)
      const conversionRevision = (await page.evaluate(() => window.fixture.inspect())).sharedQuery.revision
      await selectionFormat()
      await page.waitForFunction(text => window.fixture.inspect().sharedQuery.sql === text, converted)
      assert.deepEqual(await textState(), { text: converted, anchor: valueFrom + 14, head: valueFrom })
      const conversionRequest = await page.evaluate(() => window.fixture.formats.at(-1))
      assert.deepEqual(conversionRequest.formatRange, { from: valueFrom, to: valueTo })
      assert.equal(conversionRequest.revision, conversionRevision)
      assert.equal((await page.evaluate(() => window.fixture.inspect())).sharedQuery.controller, 'user')
      await undo()
      await page.waitForFunction(text => window.fixture.inspect().sharedQuery.sql === text, duplicated)
      assert.equal((await textState()).text, duplicated)
      await redo()
      await page.waitForFunction(text => window.fixture.inspect().sharedQuery.sql === text, converted)
      const partialSql = 'select id from records; SELECT 999;'
      await saveText(partialSql)
      await page.getByRole('button', { name: '归还 AI', exact: true }).click()
      await page.waitForFunction(() => window.fixture.inspect().sharedQuery.controller === 'ai')
      await select(0, partialSql.indexOf(';') + 1)
      await selectionFormat()
      await page.waitForFunction(() => window.fixture.inspect().sharedQuery.sql.startsWith('select' + String.fromCharCode(10)))
      assert.ok((await textState()).text.endsWith(' SELECT 999;'))
      assert.equal((await page.evaluate(() => window.fixture.inspect())).sharedQuery.controller, 'ai')
      await undo()
      await page.waitForFunction(text => window.fixture.inspect().sharedQuery.sql === text, partialSql)
      assert.equal((await page.evaluate(() => window.fixture.inspect())).sharedQuery.controller, 'user', 'undo is a human edit')
      // Whitespace selections do nothing even when a canonical save is still pending.
      const whitespaceDraft = 'SELECT 111;   SELECT 222;'
      await page.evaluate(() => { window.deferSave = true })
      await fillEditor(whitespaceDraft)
      await page.waitForFunction(() => window.pendingSaves?.length === 1)
      const whiteFormatCount = await page.evaluate(() => window.fixture.formats.length)
      await select(whitespaceDraft.indexOf('   '), whitespaceDraft.indexOf('   ') + 3)
      await selectionFormat()
      assert.equal((await textState()).text, whitespaceDraft)
      assert.equal(await page.evaluate(() => window.fixture.formats.length), whiteFormatCount)
      await page.evaluate(() => window.pendingSaves.shift().resolve())
      await page.waitForFunction(text => window.fixture.inspect().sharedQuery.sql === text, whitespaceDraft)
      // A pending save plus newer input prevents applying the captured replacement at all.
      await page.evaluate(() => { window.deferSave = true })
      await fillEditor(duplicated)
      await page.waitForFunction(() => window.pendingSaves?.length === 1)
      await select(valueFrom, valueTo)
      const pendingFormats = await page.evaluate(() => window.fixture.formats.length)
      await selectionFormat()
      await fillEditor('SELECT 222')
      await page.evaluate(() => window.pendingSaves.shift().resolve())
      await page.waitForFunction(() => window.fixture.inspect().sharedQuery.sql === 'SELECT 222')
      await page.getByRole('alert').filter({ hasText: /内容已变化|尚未保存/ }).waitFor()
      assert.equal((await textState()).text, 'SELECT 222')
      assert.equal(await page.evaluate(() => window.fixture.formats.length), pendingFormats)
      // Host rejection retains the locally applied replacement until explicit save retry.
      await saveText('(001 002)')
      await select(0, 9)
      await page.evaluate(() => { window.conflictFormat = true })
      await selectionFormat()
      // 收紧到当前产品文案（不再允许 Query/查询 二选一），并保留完整句子避免只匹配前缀。
      await page.waitForTimeout(300)
      const conflictAlerts = await page.evaluate(() => [...document.querySelectorAll('[role="alert"]')].map(element => element.textContent))
      assert.ok(conflictAlerts.some(text => text?.includes('AI Query 已变化，请刷新后再格式化。')), JSON.stringify(conflictAlerts))
      assert.equal((await textState()).text, "('001', '002')")
      assert.equal((await page.evaluate(() => window.fixture.inspect())).sharedQuery.sql, '(001 002)')
      await page.getByRole('button', { name: '重试保存', exact: true }).click()
      await page.waitForFunction(() => window.fixture.inspect().sharedQuery.sql === "('001', '002')")
      assert.equal(await page.evaluate(() => window.fixture.calls.length), runCount)
      // History is a new edit on the same queue; the last selection survives a failed older save.
      await page.evaluate(() => { window.fixture.addHistory('history-A', 'SELECT 301', 'HISTORY'); window.fixture.addHistory('history-B', 'SELECT 302', undefined); window.fixture.addHistory('history-unknown', 'INSERT INTO demo VALUES (1)', 'HISTORY', 'unknown'); window.deferSave = true })
      await fillEditor('SELECT 300')
      await page.waitForFunction(() => window.pendingSaves?.length === 1)
      for (const title of ['history-A', 'history-B']) {
        await page.locator('.db-ai-item-main').filter({ hasText: title }).click()
        await page.getByRole('button', { name: '写入', exact: true }).click()
        const close = page.getByRole('button', { name: '关闭详情', exact: true })
        if (await close.isVisible()) await close.click()
      }
      assert.equal(await editor().innerText(), 'SELECT 302')
      await page.evaluate(() => window.pendingSaves.shift().reject(new Error('history save failed')))
      await page.getByRole('button', { name: '重试保存', exact: true }).click()
      await page.waitForFunction(() => window.fixture.inspect().sharedQuery.sql === 'SELECT 302')
      assert.equal((await page.evaluate(() => window.fixture.inspect())).sharedQuery.schema, 'HISTORY', 'missing history target keeps the document target')
      await page.locator('.db-ai-item-main').filter({ hasText: 'history-unknown' }).click()
      assert.equal(await page.getByRole('button', { name: '写入', exact: true }).isDisabled(), true)
      await page.evaluate(() => window.fixture.reconnect())
      await page.waitForFunction(() => window.fixture.inspect().generation === 'g2')
      assert.equal(await page.getByRole('button', { name: '打开原目标核验', exact: true }).isDisabled(), true)
      await page.getByRole('checkbox', { name: /原代次已失效/ }).check()
      await page.getByRole('button', { name: '打开原目标核验', exact: true }).click()
      assert.equal((await editor().innerText()).trim(), '')
      assert.equal(await page.evaluate(() => window.fixture.calls.length), runCount, 'verification navigation never executes original SQL')
      await openTask('AI 查询')
      await page.getByRole('button', { name: '关闭详情', exact: true }).click()
      await page.evaluate(() => { window.storageState = { executionHistory: { degraded: true, retrying: false }, workspace: { degraded: true } } })
      await page.getByRole('button', { name: '重试历史保存', exact: true }).click()
      await page.getByText('执行历史已可靠落盘。', { exact: true }).waitFor()
      assert.equal(await page.evaluate(() => window.storageRetryCount), 1)
      await page.evaluate(() => { window.storageState = { executionHistory: { degraded: true, retrying: true }, workspace: { degraded: false } }; window.storageRetryFailure = true })
      await page.getByRole('button', { name: '重试历史保存', exact: true }).click()
      await page.getByText('fixture persist failed', { exact: true }).waitFor()
      await page.evaluate(() => { window.storageState = { executionHistory: { degraded: false, retrying: false }, workspace: { degraded: false } } })
      await page.getByText('执行历史已可靠落盘。', { exact: true }).waitFor()
      assert.equal(await page.getByText('fixture persist failed', { exact: true }).count(), 0)
      assert.equal(await page.evaluate(() => window.fixture.calls.length), runCount)
      await saveText('SELECT 303')
      await page.evaluate(() => { window.failAiRun = true })
      await page.locator('.db-tab-slot:not([hidden])').getByRole('button', { name: '运行', exact: true }).first().click()
      await page.getByText('fixture partial commit', { exact: false }).first().waitFor()
      await page.locator('.db-tab-slot:not([hidden])').getByRole('tablist', { name: '结果视图', exact: true }).getByRole('tab', { name: '结果', exact: true }).click()
      assert.equal(await page.locator('.db-ai-collab .db-sql-step-item.is-ok').count(), 1)
      const committedPreview = page.locator('.db-ai-collab .db-sql-step-preview').first()
      await committedPreview.getByText('fixture value', { exact: true }).waitFor()
      assert.ok((await committedPreview.boundingBox()).height >= 120, 'trusted committed receipt keeps its bounded preview')
      assert.equal(await page.locator('.db-ai-collab .db-sql-step-item.is-unknown').count(), 1)
      assert.equal(await page.locator('.db-ai-collab .db-sql-step-item.is-skipped').count(), 1)
      // Formatting waits for actual pending writes and uses the authoritative Host revision.
      await page.evaluate(() => { window.deferSave = true })
      await fillEditor('select 210 from records')
      await page.waitForFunction(() => window.pendingSaves?.length === 1)
      let beforeFormats = await page.evaluate(() => window.fixture.formats.length)
      await format()
      await format()
      assert.equal(await page.evaluate(() => window.fixture.formats.length), beforeFormats)
      await page.evaluate(() => window.pendingSaves.shift().resolve())
      await page.waitForFunction(n => window.fixture.formats.length === n + 1, beforeFormats)
      await page.waitForFunction(() => window.fixture.inspect().sharedQuery.sql.includes(String.fromCharCode(10)) && document.querySelector('.db-tab-slot:not([hidden]) .cm-content')?.textContent.includes('from'))
      assert.equal((await page.evaluate(() => window.fixture.inspect())).sharedQuery.controller, 'user')
      await saveText('select 210 from records')
      await page.evaluate(() => { window.missingControlReceipt = true })
      await page.getByRole('button', { name: '归还 AI', exact: true }).click()
      await page.getByText('控制回执缺失或不一致，请刷新后重试。', { exact: true }).waitFor()
      assert.equal((await page.evaluate(() => window.fixture.inspect())).sharedQuery.controller, 'user')
      await page.getByRole('button', { name: '归还 AI', exact: true }).click()
      await page.waitForFunction(() => window.fixture.inspect().sharedQuery.controller === 'ai')
      assert.equal(await page.getByText('控制回执缺失或不一致，请刷新后重试。', { exact: true }).count(), 0)
      beforeFormats = await page.evaluate(() => window.fixture.formats.length)
      await format()
      await page.waitForFunction(n => window.fixture.formats.length === n + 1, beforeFormats)
      assert.equal((await page.evaluate(() => window.fixture.inspect())).sharedQuery.controller, 'ai')
      // A delayed format receipt cannot replace newer input; the next save waits for it.
      await saveText('select 211 from records')
      await page.evaluate(() => { window.deferFormat = true })
      await format()
      await page.waitForFunction(() => !!window.pendingFormat)
      await fillEditor('SELECT 212')
      await page.evaluate(() => { window.pendingFormat(); window.pendingFormat = null })
      await page.waitForFunction(() => window.fixture.inspect().sharedQuery.sql === 'SELECT 212')
      assert.equal(await editor().innerText(), 'SELECT 212')
      // Failed saves retain the final draft and block execution/format until explicit retry.
      await page.evaluate(() => { window.deferSave = true })
      await fillEditor('select 215 from records')
      await page.waitForFunction(() => window.pendingSaves?.length === 1)
      beforeFormats = await page.evaluate(() => window.fixture.formats.length)
      await format()
      await page.evaluate(() => window.pendingSaves.shift().reject(new Error('fixture save failure')))
      await page.getByRole('button', { name: '重试保存', exact: true }).click()
      await page.waitForFunction(() => window.fixture.inspect().sharedQuery.sql === 'select 215 from records')
      assert.equal(await editor().innerText(), 'select 215 from records')
      assert.equal(await page.evaluate(() => window.fixture.formats.length), beforeFormats)
      // Text and target use the same revision and canonical document.
      const selectOther = async () => {
        await page.locator('.db-tab-slot:not([hidden])').getByLabel('切换数据库', { exact: true }).click()
        await page.getByRole('listbox').getByRole('option', { name: 'OTHER', exact: true }).click()
      }
      await selectOther()
      await page.waitForFunction(() => window.fixture.inspect().sharedQuery.schema === 'OTHER')
      await saveText('SELECT 218')
      assert.equal((await page.evaluate(() => window.fixture.inspect())).sharedQuery.schema, 'OTHER')
      assert.equal(await page.evaluate(() => window.fixture.calls.length), runCount, 'formatting never executes SQL')
      await openTask('AI 查询')
      await fillEditor('SELECT 200')
      await page.waitForFunction(() => window.fixture.inspect().sharedQuery.controller === 'user')
      await page.getByRole('button', { name: '归还 AI', exact: true }).click()
      await page.waitForFunction(() => window.fixture.inspect().sharedQuery.controller === 'ai')
      const beforeAi = await page.evaluate(() => window.fixture.calls.length)
      await page.evaluate(() => { window.deferControl = true })
      await page.locator('.db-tab-slot:not([hidden])').getByRole('button', { name: '运行', exact: true }).first().click()
      await page.waitForFunction(() => !!window.pendingControl)
      await fillEditor('SELECT 201')
      await page.evaluate(() => { window.pendingControl(); window.pendingControl = null })
      await page.waitForFunction(() => !document.querySelector('.db-tab-slot:not([hidden]) button.db-primary')?.disabled)
      assert.equal(await page.evaluate(() => window.fixture.calls.length), beforeAi, 'editing during control acquisition must not dispatch old SQL')
      await page.waitForFunction(() => window.fixture.inspect().sharedQuery.sql === 'SELECT 201')
      await page.evaluate(() => { window.deferAiRun = true; window.lateAiResult = { columns: ['value'], rows: [['late AI value']], elapsedMs: 1, truncated: false } })
      await page.locator('.db-tab-slot:not([hidden])').getByRole('button', { name: '运行', exact: true }).first().click()
      await page.waitForFunction(() => !!window.pendingAiRun)
      await fillEditor('SELECT 202')
      await page.evaluate(() => { window.pendingAiRun(); window.pendingAiRun = null })
      await page.waitForFunction(() => !document.querySelector('.db-tab-slot:not([hidden]) button.db-primary')?.disabled)
      assert.equal(await page.getByText('late AI value', { exact: true }).count(), 0)
      await openQueries()
      await queryRow('经验 A').dblclick()
      const libraryBody = page.locator('.db-tab-slot:not([hidden])')
      // 产品口径：打开条目也不自动展开结果（避免一打开就占半屏）。先断言收起态 + 恢复条存在。
      await libraryBody.locator('.db-sql-run-workspace.is-result-collapsed').waitFor()
      const restore = libraryBody.locator('.db-result-restore[aria-label="展开结果"]')
      await restore.waitFor()
      assert.equal(Math.round((await restore.boundingBox()).height), 24, '恢复条必须 24px 高')
      // 夹具没有持久化结果：先跑一次形成「条目里已有结果」，再收起复现「打开已有结果的条目」。
      await libraryBody.getByRole('button', { name: '运行', exact: true }).first().click()
      await libraryBody.locator('.db-sql-run-workspace.is-result-open').waitFor()
      await libraryBody.locator('.db-query-result-grid tbody tr').first().waitFor()
      const existingRows = await libraryBody.locator('.db-query-result-grid tbody tr').count()
      await libraryBody.getByRole('button', { name: '收起结果', exact: true }).click()
      await restore.waitFor()
      // 恢复条必须自证结果还在：显示「N 行」，不能让人以为结果丢了。
      const restoreText = (await restore.innerText()).replace(/\s+/g, ' ').trim()
      const advertised = Number((restoreText.match(/(\d+)\s*行/) || [])[1] ?? NaN)
      assert.ok(Number.isFinite(advertised), `恢复条必须显示「N 行结果」，实测：${restoreText}`)
      assert.equal(advertised, existingRows, '恢复条行数与条目里既有结果不一致')
      await restore.click()
      await libraryBody.locator('.db-sql-run-workspace.is-result-open').waitFor()
      assert.equal(await libraryBody.locator('.db-query-result-grid tbody tr').count(), advertised, '展开后行数应与恢复条一致')
      await libraryBody.getByRole('tab', { name: '结果', exact: true }).waitFor()
      await libraryBody.getByRole('tab', { name: '消息', exact: true }).waitFor()
      await checkStructureClose()
      await fillEditor('SELECT 11')
      await showQueries()
      await queryRow('经验 B').dblclick()
      await page.waitForFunction(() => document.querySelector('.db-tab-slot:not([hidden]) .cm-content')?.textContent === 'SELECT 20')
      await showQueries()
      await queryRow('经验 A').dblclick()
      await page.waitForFunction(() => document.querySelector('.db-tab-slot:not([hidden]) .cm-content')?.textContent === 'SELECT 11')
      assert.equal(await editor().innerText(), 'SELECT 11')
      // 卡头按实际可用宽度折叠，结构区和侧栏都会影响入口位置。
      assert.equal(await page.getByRole('button', { name: '条目操作', exact: true }).count(), 0)
      if (await libraryBody.getByRole('button', { name: '条目详情', exact: true }).isVisible()) {
        await libraryBody.getByRole('button', { name: '相似 1', exact: true }).waitFor()
      } else {
        await libraryBody.getByRole('button', { name: '更多条目操作', exact: true }).click()
        await page.getByRole('menuitem', { name: '查看相似 1', exact: true }).waitFor()
        await page.keyboard.press('Escape')
      }
      assert.equal(await page.getByRole('button', { name: /^变体/ }).count(), 0)
      await page.evaluate(() => { window.deferQuery = true })
      await page.locator('.db-tab-slot:not([hidden])').getByRole('button', { name: '运行', exact: true }).first().click()
      await page.waitForFunction(() => !!window.pendingQuery)
      await showQueries()
      await queryRow('经验 B').dblclick()
      await page.waitForFunction(() => document.querySelector('.db-tab-slot:not([hidden]) .cm-content')?.textContent === 'SELECT 20')
      await page.evaluate(() => { window.pendingQuery.reject(new Error('late fixture failure')); window.pendingQuery = null })
      await page.waitForFunction(() => !document.querySelector('.db-tab-slot:not([hidden]) button.db-primary')?.disabled)
      assert.equal(await editor().innerText(), 'SELECT 20')
      assert.equal(await page.locator('.db-tab-slot:not([hidden])').getByText('late fixture failure', { exact: true }).count(), 0)
      await showQueries()
      await openTask('新建查询')
      await page.locator('.db-tab-slot:not([hidden]) .db-queries-page').waitFor({ state: 'hidden' })
      // AI 的目标库属于 AI 页签，普通查询独立选库。
      await selectOther()
      await fillEditor('SELECT 90')
      await page.locator('.db-tab-slot:not([hidden])').getByRole('button', { name: '保存到查询', exact: true }).click()
      await page.getByRole('dialog', { name: '保存到查询' }).getByRole('button', { name: '保存', exact: true }).click()
      // 未绑定保存成功后原地绑定：页签名变成回执标题，不关闭页签、不跳转查询列表。
      const savedTitle = await page.evaluate(() => window.fixture.publications.at(-1).title)
      // 保存归属必须等于当前库，避免新条目落进「未归属」。
      assert.equal(await page.evaluate(() => window.fixture.publications.at(-1).schema), 'OTHER', '保存到查询必须携带当前库归属')
      await page.waitForFunction(title => document.querySelector('[role="tab"][aria-selected="true"] .db-task-name')?.textContent === title, savedTitle)
      assert.equal(await page.locator('.db-tab-slot:not([hidden]) .db-queries-page').count(), 0)
      assert.equal(await page.getByRole('tab', { name: `查询 · ${tabSchema}`, exact: true }).count(), 0)
      assert.equal(await editor().innerText(), 'SELECT 90')
      await page.getByRole('dialog', { name: '保存到查询' }).locator('.db-dialog-footer').getByRole('button', { name: '关闭', exact: true }).click()
      const boundId = await page.evaluate(() => window.lastPublishResult.id)


      // 已绑定保存不再弹窗，直接写回条目（newVersion + targetId + expectedVersion）。
      await fillEditor('SELECT 91')
      await page.keyboard.press('Control+s')
      await page.waitForFunction(() => window.fixture.publications.at(-1).publishAction === 'newVersion')
      const direct = await page.evaluate(() => window.fixture.publications.at(-1))
      assert.equal(direct.targetId, boundId)
      assert.equal(direct.expectedVersion, 1)
      assert.equal(await page.getByRole('dialog', { name: '保存到查询' }).count(), 0)
      assert.equal((await page.evaluate(() => window.fixture.inspect())).documentCalls > 0, true)
      assert.equal((await page.evaluate(() => window.fixture.inspect())).maxWaiters, 1)
      await page.locator('.db-tab-slot:not([hidden])').getByLabel('有未保存修改', { exact: true }).waitFor({ state: 'detached' })

      await fillEditor('SELECT 91 /* pending */')
      await page.evaluate(() => { window.deferPublish = true })
      await page.keyboard.press('Control+s')
      await page.waitForFunction(() => !!window.pendingPublish)
      const publicationsDuringSave = await page.evaluate(() => window.fixture.publications.length)
      await page.keyboard.press('Control+s')
      assert.equal(await page.evaluate(() => window.fixture.publications.length), publicationsDuringSave)
      await fillEditor('SELECT 92')
      await openEntryDetails()
      await page.getByLabel('条目简介', { exact: true }).fill('保存期间新简介')
      await page.getByLabel('条目标签', { exact: true }).fill('new, draft')
      await page.evaluate(() => { window.pendingPublish(); window.pendingPublish = null })
      await page.waitForFunction(() => window.lastPublishResult?.version === 3)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.equal(await editor().innerText(), 'SELECT 92')
      assert.equal(await page.getByLabel('条目标题', { exact: true }).count(), 0, '查询名称只在页签显示，卡头不再提供标题输入')
      assert.equal(await page.getByLabel('条目简介', { exact: true }).inputValue(), '保存期间新简介')
      assert.equal(await page.getByLabel('条目标签', { exact: true }).inputValue(), 'new, draft')
      assert.equal(await page.locator('.db-tab-slot:not([hidden])').getByLabel('有未保存修改', { exact: true }).count(), 1)
      const activeTabName = page.locator('[role="tab"][aria-selected="true"] .db-task-name')
      assert.equal(await activeTabName.innerText(), await page.evaluate(() => window.lastPublishResult.title))
      await page.keyboard.press('Control+s')
      await page.waitForFunction(() => window.lastPublishResult?.version === 4)
      await page.locator('.db-tab-slot:not([hidden])').getByLabel('有未保存修改', { exact: true }).waitFor({ state: 'detached' })
      assert.equal(await activeTabName.innerText(), savedTitle)
      assert.equal(await page.evaluate(() => window.fixture.publications.at(-1).sql), 'SELECT 92')
      checks.push('late save receipt preserves newer SQL, summary, tags and dirty state; consecutive save captures them')

      // 查询入口：打开列表命中已有绑定页签，只聚焦不新建；双击列表行同样打开查询。
      // 保存时所在库是 OTHER（上面切换过），列表也要切到该库才能看到这条。
      await openQueries('OTHER')
      const tabsBeforeOpen = await page.locator('.db-task-strip').getByRole('tab').count()
      await queryRow(savedTitle).dblclick()
      assert.equal(await page.locator('.db-task-strip').getByRole('tab').count(), tabsBeforeOpen, '命中已有绑定页签时只聚焦，不新建页签')
      await page.waitForFunction(title => document.querySelector('[role="tab"][aria-selected="true"] .db-task-name')?.textContent === title, savedTitle)
      await openQueries()
      await queryRow('经验 A').dblclick()
      await page.waitForFunction(() => document.querySelector('[role="tab"][aria-selected="true"] .db-task-name')?.textContent === '经验 A')
      // 命中已有绑定页签只聚焦：之前未保存的编辑原样保留，不回退到远端正文。
      assert.equal(await editor().innerText(), 'SELECT 11')
      // 脏页签关闭先确认；取消后保留，不保存关闭才真正移除。
      await fillEditor('SELECT 12')
      const closeEdited = () => page.locator('.db-query-tab').filter({ has: page.locator('.db-task-name', { hasText: '经验 A' }) }).getByRole('button', { name: '关闭页签', exact: true }).click()
      await closeEdited()
      const closeAsk = page.getByRole('dialog', { name: '未保存的修改' })
      await closeAsk.waitFor()
      await closeAsk.getByRole('button', { name: '取消', exact: true }).click()
      await closeAsk.waitFor({ state: 'detached' })
      assert.equal(await page.getByRole('tab').filter({ hasText: '经验 A' }).count(), 1, '取消关闭时页签保留')
      await closeEdited()
      await page.getByRole('dialog', { name: '未保存的修改' }).getByRole('button', { name: '不保存关闭', exact: true }).click()
      await page.getByRole('tab').filter({ hasText: '经验 A' }).waitFor({ state: 'detached' })
      // 干净时外部更新：切换页签触发版本检查，静默刷新正文与页签镜像。
      await openQueries()
      await page.evaluate(id => window.fixture.mutate(id, { originalSql: 'SELECT 95', title: '远端标题' }), boundId)
      await page.getByRole('tab').filter({ hasText: savedTitle }).click()
      await page.waitForFunction(() => document.querySelector('.db-tab-slot:not([hidden]) .cm-content')?.textContent === 'SELECT 95')
      await page.getByRole('tab').filter({ hasText: '远端标题' }).waitFor()
      // 脏时外部更新：只出横幅，三选一；覆盖保存用远端版本号作 expectedVersion。
      await fillEditor('SELECT 96')
      await showQueries()
      await page.evaluate(id => window.fixture.mutate(id, { originalSql: 'SELECT 97' }), boundId)
      await page.getByRole('tab').filter({ hasText: '远端标题' }).click()
      await page.getByRole('alert').filter({ hasText: '已在别处更新' }).waitFor()
      await page.getByRole('button', { name: '覆盖保存（以我的为准）', exact: true }).click()
      await page.waitForFunction(() => window.fixture.publications.at(-1).publishAction === 'newVersion' && window.fixture.publications.at(-1).sql === 'SELECT 96')
      const overwriteVersion = await page.evaluate(id => window.fixture.entries().find(item => item.id === id).version, boundId)
      assert.equal((await page.evaluate(() => window.fixture.publications.at(-1))).expectedVersion, overwriteVersion - 1)
      await page.getByRole('alert').filter({ hasText: '已在别处更新' }).waitFor({ state: 'detached' })
      // 条目归档：页签不关，转只读 + 横幅；另存为新条目可继续。
      await showQueries()
      await page.evaluate(id => window.fixture.archive(id), boundId)
      await page.getByRole('tab').filter({ hasText: '远端标题' }).click()
      await page.getByRole('alert').filter({ hasText: '已归档' }).waitFor()
      assert.equal(await page.locator('.db-tab-slot:not([hidden]) .cm-content').getAttribute('contenteditable'), 'false', '归档后正文只读')
      await page.getByRole('button', { name: '另存为新条目', exact: true }).click()
      await page.waitForFunction(() => window.fixture.publications.at(-1).publishAction === 'create')
      await page.getByRole('alert').filter({ hasText: '已归档' }).waitFor({ state: 'detached' })
      // 本页签发起合并：结果条目原地改绑，不新建页签、不重建编辑器。
      // 关闭页签会进草稿缓存，「新建查询」可能恢复带绑定的旧页签；连点直到拿到未绑定的空白页签。
      let unbound = false
      for (let attempt = 0; attempt < 3 && !unbound; attempt++) {
        await openTask('新建查询')
        unbound = await page.locator('[role="tab"][aria-selected="true"] .db-task-version').count() === 0
      }
      assert.ok(unbound, '必须有一个未绑定条目的空白查询页签')
      await fillEditor('SELECT 300')
      const saveDialog = page.getByRole('dialog', { name: '保存到查询' })
      await page.locator('.db-tab-slot:not([hidden])').getByRole('button', { name: '保存到查询', exact: true }).click()
      await saveDialog.waitFor()
      // 预览命中相似条目后才出现「去对比合并」；入口出现后再给编辑器节点打标记。
      await saveDialog.getByRole('button', { name: '去对比合并', exact: true }).waitFor()
      await page.evaluate(() => { document.querySelector('.db-tab-slot:not([hidden]) .cm-content').dataset.mergeProbe = 'initiator' })
      await saveDialog.getByRole('button', { name: '去对比合并', exact: true }).click()
      const mergePanel = page.getByRole('dialog', { name: '合并经验' })
      await mergePanel.waitFor()
      await mergePanel.locator('.db-merge-columns').waitFor()
      const tabsBeforeMerge = await page.getByRole('tab').count()
      const savedAs = await page.evaluate(() => window.lastPublishResult.title)
      // 先全部采用左侧让结果区出现可编辑正文，再手改成两侧都没有的 SQL：冲突全解决且不等于任一侧。
      await mergePanel.getByRole('button', { name: '全部采用左侧' }).click()
      const resultBoxes = mergePanel.locator('.db-merge-seg textarea')
      await resultBoxes.first().waitFor()
      for (let index = 0; index < await resultBoxes.count(); index++) await resultBoxes.nth(index).fill(`SELECT ${310 + index}`)
      await mergePanel.getByRole('button', { name: '保存', exact: true }).click()
      await page.waitForFunction(() => !!window.lastMergeResult)
      await mergePanel.waitFor({ state: 'detached' })
      const merged = await page.evaluate(() => window.lastMergeResult)
      assert.equal(merged.title, `${savedAs}（合并）`, '合并结果标题应由 Host 返回')
      assert.equal(merged.version, 7)
      await page.waitForFunction(title => [...document.querySelectorAll('.db-query-tab .db-task-name')].some(node => node.textContent === title), merged.title)
      const mergedTab = page.locator('.db-query-tab').filter({ has: page.locator('.db-task-name', { hasText: merged.title }) })
      assert.equal(await page.getByRole('tab').count(), tabsBeforeMerge, '合并改绑不得新建或关闭页签')
      assert.equal(await mergedTab.count(), 1, '只允许一个页签绑定到合并结果')
      assert.equal(await mergedTab.locator('.db-task-version').innerText(), 'v7', '页签必须改绑到结果条目的版本')
      await mergedTab.getByRole('tab').click()
      const mergedSql = await page.evaluate(id => window.fixture.entries().find(item => item.id === id).originalSql, merged.id)
      await page.waitForFunction(sql => document.querySelector('.db-tab-slot:not([hidden]) .cm-content')?.textContent === sql, mergedSql)
      assert.equal(await page.evaluate(() => document.querySelector('.db-tab-slot:not([hidden]) .cm-content')?.dataset.mergeProbe), 'initiator', '合并改绑必须复用原编辑器节点，不得重建')
      // 「不合并」出口 → 「把结果另存为新条目」：新条目必须带当前库归属，不能落进未归属。
      let skipTab = false
      for (let attempt = 0; attempt < 3 && !skipTab; attempt++) {
        await openTask('新建查询')
        skipTab = await page.locator('[role="tab"][aria-selected="true"] .db-task-version').count() === 0
      }
      assert.ok(skipTab, '另存为新条目前必须有一个未绑定条目的空白查询页签')
      await selectOther()
      await fillEditor('SELECT 400')
      await page.locator('.db-tab-slot:not([hidden])').getByRole('button', { name: '保存到查询', exact: true }).click()
      const skipDialog = page.getByRole('dialog', { name: '保存到查询' })
      await skipDialog.getByRole('button', { name: '去对比合并', exact: true }).waitFor()
      await skipDialog.getByRole('button', { name: '去对比合并', exact: true }).click()
      const skipPanel = page.getByRole('dialog', { name: '合并经验' })
      await skipPanel.locator('.db-merge-columns').waitFor()
      const publishesBeforeSkip = await page.evaluate(() => window.fixture.publications.length)
      await skipPanel.getByText('不合并', { exact: true }).click()
      await skipPanel.getByRole('button', { name: '把结果另存为新条目', exact: true }).click()
      await page.waitForFunction(count => window.fixture.publications.length > count, publishesBeforeSkip)
      const skipPublish = await page.evaluate(() => window.fixture.publications.at(-1))
      assert.equal(skipPublish.publishAction, 'create', '不合并出口必须新建条目而不是改写来源')
      assert.equal(skipPublish.schema, 'OTHER', '另存为新条目必须带当前库归属')
      await skipPanel.waitFor({ state: 'detached' })
      for (const dark of [false, true]) for (const width of [420, 768, 1200]) {
        await page.setViewportSize({ width, height: 800 })
        await page.evaluate(dark => document.querySelector('.db-workbench').classList.toggle('db-dark', dark), dark)
        await restoredTab.click()
        // 页签必须限定在当前可见 tab body 内：全局 getByRole 可能点到别的面板里的同名「编辑」，
        // 切走后再点编辑器就会命中已卸载的节点。
        const editTab = page.locator('.db-tab-slot:not([hidden])').getByRole('tab', { name: '编辑', exact: true })
        if (await editTab.count()) await editTab.first().click()
        // 切页签会让编辑器重挂载：waitFor 会命中随后被卸载的旧节点，boundingBox 拿到 null。
        // 改为页面内轮询「有实际尺寸」，再用同一次 evaluate 同步取矩形，避免测量与卸载竞态。
        await page.waitForFunction(() => {
          const node = document.querySelector('.db-tab-slot:not([hidden]) .cm-content')
          if (!node) return false
          const box = node.getBoundingClientRect()
          return box.width > 20 && box.height > 0
        }, null, { timeout: 10000 })
        const bounds = await page.evaluate(() => {
          const node = document.querySelector('.db-tab-slot:not([hidden]) .cm-content')
          if (!node) return null
          const box = node.getBoundingClientRect()
          return { x: box.x, y: box.y, width: box.width, height: box.height }
        })
        assert.ok(bounds && bounds.width > 20 && bounds.x >= 0 && bounds.x + bounds.width <= width + 1)
        await page.screenshot({ path: join(run, `${source}-${width}-${dark ? 'dark' : 'light'}.png`) })
        const measureToolbar = () => page.evaluate(() => {
          const bar = document.querySelector('.db-tab-slot:not([hidden]) .db-sql-toolbar')
          const rect = bar.getBoundingClientRect()
          // 行数只统计实际占据高度的交互控件：隐藏的 file input 等 0 高节点不影响换行判定。
          // 按 top 分组而非中线：同一行内按钮 25、分隔条 32、错误位 32 高度不一，
          // 中线会算出 81/84 两组，把一行误判成两行。
          const rows = new Set([...bar.children]
            .filter(child => !child.matches('[role="alert"], .db-error'))
            .map(child => child.getBoundingClientRect())
            .filter(box => box.height >= 1 && box.width >= 1)
            .map(box => Math.round(box.top)))
          const buttons = [...bar.querySelectorAll('button')].map(button => {
            const box = button.getBoundingClientRect()
            return { name: button.getAttribute('aria-label') || (button.textContent || '').trim(), width: Math.round(box.width), height: Math.round(box.height), icon: button.classList.contains('db-icon-button') }
          })
          return { width: Math.round(rect.width), height: Math.round(rect.height), rows: rows.size, overflow: bar.scrollWidth - bar.clientWidth, buttons }
        })
        if (!dark && width === 1200) {
          const metrics = await measureToolbar()
          console.log(`[toolbar-1200-${source}]`, JSON.stringify(metrics))
          assert.equal(metrics.rows, 1, 'icon toolbar stays on one row at 1200px')
          assert.ok(metrics.buttons.filter(button => button.icon).every(button => button.height === 28), 'icon buttons keep 28px height')
          // 提示层只挂在带 title 的控件上：工具条里「格式化全文」已改为带文字文案的文本按钮（无 title），
          // 拿它当取样点会一直等不到 .db-tooltip-layer。改用同排唯一带 title 的图标按钮，并校验提示内容。
          await page.locator('.db-tab-slot:not([hidden]) .db-sql-toolbar .db-icon-button').first().hover()
          const tooltip = page.locator('.db-tooltip-layer')
          await tooltip.waitFor()
          assert.match(await tooltip.innerText(), /保留上次结果/, '图标按钮悬停必须给出与其 aria-label 一致的提示')
          await page.screenshot({ path: join(run, `${source}-1200-hover.png`) })
          await page.mouse.move(0, 0)
        }
        if (!dark && width === 420) console.log(`[toolbar-420-${source}]`, JSON.stringify(await measureToolbar()))
      }
      await page.waitForFunction(() => window.fixture.patches.some(patch => patch.tabs?.some(tab => tab.id === 'sql:restored' && tab.sql === 'SELECT 100')))
      await page.evaluate(() => window.fixture.remount())
      await restoredTab.click()
      assert.equal(await editor().innerText(), 'SELECT 100')
      if (source === 'mysql') {
        // 单表 select * 被 Host 自动分页时，页脚必须给出可用的翻页入口：不能只显示第 1 页 500 行。
        await fillEditor('SELECT * FROM demo')
        await page.evaluate(() => { window.manualPaging = 'more'; window.manualPageCalls = [] })
        const pagedBody = page.locator('.db-tab-slot:not([hidden])')
        await pagedBody.getByRole('button', { name: '运行', exact: true }).first().click()
        await pagedBody.getByRole('button', { name: '下一页', exact: true }).waitFor()
        assert.match(await pagedBody.locator('.db-sql-result-foot').innerText(), /本页 1 行/, 'paged summary reports the current page row count, not a total')
        assert.match(await pagedBody.locator('.db-pager-index').getAttribute('title'), /每页 500 行/, 'page size lives in the pager index title after icon-only pager')
        assert.equal(await pagedBody.getByRole('button', { name: '上一页', exact: true }).isDisabled(), true, 'first page cannot go back')
        await pagedBody.getByRole('button', { name: '下一页', exact: true }).click()
        await page.waitForFunction(() => (window.manualPageCalls || []).includes(1))
        await page.waitForFunction(() => document.querySelector('.db-tab-slot:not([hidden]) .db-sql-result-foot .db-pager-index')?.textContent?.trim() === '2')
        await page.evaluate(() => { window.manualPaging = 'last' })
        await pagedBody.getByRole('button', { name: '下一页', exact: true }).click()
        await page.waitForFunction(() => (window.manualPageCalls || []).includes(2))
        await page.waitForFunction(() => document.querySelector('.db-tab-slot:not([hidden]) .db-sql-result-foot .db-pager-index')?.textContent?.trim() === '3')
        assert.equal(await pagedBody.getByRole('button', { name: '下一页', exact: true }).isDisabled(), true, 'last page disables next')
        await pagedBody.getByRole('button', { name: '上一页', exact: true }).click()
        await page.waitForFunction(() => (window.manualPageCalls || []).filter(page => page === 1).length === 2)
        await page.evaluate(() => { window.manualPaging = false })
      }
      // 右键菜单：数据库「新建查询 | 刷新」创建固定目标库的空查询；表菜单按 用 → 改 → 复制 → 态 → 删 排序，
      // 「新建查询」生成最简 SELECT 到新页签，不自动执行；清空 / 删除在末尾红字组。
      const menuTokens = () => page.locator('[role=menu]').last().evaluate(menu => [...menu.querySelectorAll(':scope > button[role=menuitem], :scope > [role=separator]')].map(item => item.getAttribute('role') === 'separator'
        ? '|'
        : { text: (item.textContent || '').replace(/\s+/g, ' ').trim(), danger: item.classList.contains('db-stop') || item.classList.contains('db-menu-danger') }))
      const rightClick = async locator => {
        await locator.scrollIntoViewIfNeeded()
        await page.waitForTimeout(80)
        await locator.click({ button: 'right' })
      }
      const menuNode = await schemaBranch(tabSchema)
      await rightClick(menuNode.locator(':scope > .db-tree-row'))
      assert.deepEqual(await menuTokens(), [
        { text: '新建查询', danger: false }, '|', { text: '刷新', danger: false },
      ], '数据库右键菜单应为 新建查询 | 刷新')
      const callsBeforeMenus = await page.evaluate(() => window.fixture.calls.length)
      await page.getByRole('menuitem', { name: '新建查询', exact: true }).click()
      await page.waitForFunction(schema => document.querySelector('[role=tab][aria-selected="true"]')?.textContent?.includes(schema), tabSchema)
      assert.equal((await editor().innerText()).trim(), '', '数据库右键新建查询应为空查询')
      const expandTables = menuNode.getByRole('button', { name: '展开表', exact: true })
      if (await expandTables.isVisible()) await expandTables.click()
      const tableRow = menuNode.locator('.db-table-node > .db-tree-row').filter({ has: page.locator('.db-tree-label', { hasText: /^demo$/ }) }).first()
      await tableRow.waitFor()
      await rightClick(tableRow)
      assert.deepEqual(await menuTokens(), [
        { text: '新建查询', danger: false }, { text: '查看结构', danger: false }, '|',
        { text: '编辑表', danger: false }, '|', { text: '复制名称', danger: false }, '|',
        { text: '刷新', danger: false }, '|',
        { text: '清空表', danger: true }, { text: '删除表', danger: true },
      ], '表右键菜单应按 用 → 改 → 复制 → 态 → 删 排序，清空/删除红字置底')
      const tabsBeforeTableQuery = await page.getByRole('tab').count()
      await page.getByRole('menuitem', { name: '新建查询', exact: true }).click()
      await page.waitForFunction(count => document.querySelectorAll('[role=tab]').length > count, tabsBeforeTableQuery)
      await page.waitForFunction(() => /select \* from/i.test(document.querySelector('.db-tab-slot:not([hidden]) .cm-content')?.textContent || ''))
      const tableQuerySql = await editor().innerText()
      assert.match(tableQuerySql, /SELECT \* FROM .*demo/i, '表右键新建查询应生成该表的最简 SELECT')
      assert.match(tableQuerySql, /(?:LIMIT 500|FETCH FIRST 500)/i, '表右键新建查询沿用统一分页上限')
      assert.match(await page.evaluate(() => document.querySelector('[role=tab][aria-selected="true"]')?.textContent || ''), new RegExp(tabSchema), '表右键新建查询应固定该表所在库')
      assert.equal(await page.evaluate(() => window.fixture.calls.length), callsBeforeMenus, '右键新建查询只生成 SQL，不自动执行')
      checks.push(`${source}: production standard mount, restored/dynamic tabs, close/reopen draft, native script unknown/no auto replay, explicit whole-script rerun and before-dispatch retry, stop, object identity, AI control and late replies; selection format/list conversion in both SQL pages, real duplicate offsets, reverse selection, undo/redo, whitespace/region/multiple-selection boundaries, pending-save conflict before apply and Host rejection retaining draft; verified history apply while pending/failing save, missing target fallback, unknown navigation/no replay, partial receipts and storage retry without execution; canonical document protocol, SQL format preserving control, list conversion and undo taking user control, pending/failed saves, explicit retry, late format reply and atomic schema/text; SQL knowledge queries list/bound tab focus and late failure, single active subscription, widths/themes; stop receipts via the real connection bridge (in-flight fetch abort → every step unknown) and pre-dispatch host failure (failed + skipped) plus ok/affectedRows, unknown receipt survives switching to the queries approval and back; merge initiated from a SQL tab rebinds that tab to the result without rebuilding the editor, and the merge panel's skip exit publishes a library-scoped new entry; auto-paged single-table select star exposes working prev/next paging that carries the page index to the host`)
    } catch (error) {
      await page.screenshot({ path: join(run, `${source}-failed.png`) })
      await writeFile(join(run, 'failure.json'), JSON.stringify({ status: 'FAIL', source, message: error.message, pageErrors: errors, visible: await page.locator('body').innerText() }, null, 2))
      throw error
    } finally { await page.close() }
  }
  assert.deepEqual(errors, [])
  const report = { status: 'PASS', evidence: 'actual client modules and public mount; controlled bridge, not real database', checks, pageErrors: errors }
  await writeFile(join(run, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally { await browser.close(); await new Promise(done => server.close(done)) }
