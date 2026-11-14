import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { launchBrowser } from './lib/browser.mjs'

const mode = process.env.PERF_MODE || 'manual'
const initialSql = process.env.PERF_INITIAL ?? (process.env.PERF_LONG ? 'SELECT * FROM users;\n'.repeat(Number(process.env.PERF_LONG)) + 'SELECT * FROM users' : 'SELECT * FROM users')
const inputText = process.env.PERF_INPUT ?? ' WHERE id = 123456789'
const fixture = `
  import React, { Profiler, useState } from 'react'
  import { createRoot } from 'react-dom/client'
  import { EditorView } from '@codemirror/view'
  import { SqlWorkspaceTab } from './src/client/sql-workspace-tab.tsx'
  import { AiCollabRoot, AiCollabEditorPane } from './src/client/ai-collab-pane.tsx'
  import { useExecutionDocument } from './src/client/workspace/source/use-execution-document.ts'
  import { SchemaCache } from './src/client/schema/schema-cache.ts'
  import { SqlEditor } from './src/client/editor.tsx'
  import { StandardSourceMount } from './src/client/workspace-sources.tsx'
  import { clientModules } from './src/client/data-sources/registry.ts'
  import { useSqlCatalogController } from './src/client/sql/catalog-controller.ts'
  const initialSql = ${JSON.stringify(initialSql)}
  window.probe = { grids: 0, homes: 0, homeRows: 0, fingerprints: [], commits: [], sql: '', requests: 0, dispatchMs: [], rankMs: [], rankSizes: [], scores: 0, sourceRenders: 0, sqlCallbacks: 0 }
  window.probe.inputLatency = []; window.probe.longTasks = [];
  new PerformanceObserver(list => { for (const entry of list.getEntries()) if (entry.startTime >= (window.probe.since || 0)) window.probe.longTasks.push(entry.duration) }).observe({ type: "longtask", buffered: false });
  document.addEventListener("keydown", () => { const start = performance.now(); requestAnimationFrame(() => window.probe.inputLatency.push(performance.now() - start)) }, true);
  const dispatch = EditorView.prototype.dispatch
  EditorView.prototype.dispatch = function(...args) { const start = performance.now(); try { return dispatch.apply(this, args) } finally { window.probe.dispatchMs.push(performance.now() - start) } }
  const connection = { id: 'perf', generation: 'g1', dialect: 'mysql', name: 'fixture', environment: 'sit', database: 'app', live: true, workbench: { schema: 'app', queryTabs: [{ id: 'query', name: '查询 1', sql: initialSql }], activeTabId: 'query' } }
  const result = { columns: Array.from({ length: 10 }, (_, i) => i ? 'field_' + i : 'id'), rows: Array.from({ length: ${Number(process.env.PERF_ROWS || 500)} }, (_, r) => Array.from({ length: 10 }, (_, c) => String(r * 10 + c))), elapsedMs: 1, truncated: false }
  const catalog = async (_connection, request) => request.kind === 'schemas' ? { items: [{ name: 'app' }] } : request.kind === 'tables'
    ? { items: Array.from({ length: ${Number(process.env.PERF_TABLES || 1200)} }, (_, i) => ({ name: i ? 'table_' + i : 'users', kind: 'TABLE' })), more: false }
    : { columns: result.columns.map(name => ({ name, type: 'INT' })), primaryKeys: ['id'] }
  const cache = new SchemaCache(catalog, { emitCoalesceMs: 0, prewarmTableLimit: 0 })
  await cache.loadSchemas(connection)
  await cache.loadTables(connection, 'app')
  await cache.loadColumns(connection, 'app', 'users')
  const bridge = { mode: 'host', catalog, execute: async () => result, executeManual: async () => result, maintenance: async () => ({ canEnable: false, columns: [], resultPrimaryKeys: [], identityColumns: [] }) }
  let canonical = { sourceId: 'mysql', text: initialSql, context: { schema: 'app' }, controller: 'user', revision: 1 }
  bridge.executions = async (action, body, signal) => {
    if (action === 'execution-wait') return new Promise(resolve => signal?.addEventListener('abort', () => resolve({ items: [] }), { once: true }))
    if (action === 'execution-document-get') return { document: canonical }
    if (action === 'execution-document-update') { window.probe.requests++; canonical = { ...canonical, text: body.text, context: body.context, revision: canonical.revision + 1 }; return { document: canonical } }
    if (action === 'execution-latest') return {}
    throw Error('unexpected action: ' + action)
  }
  function AiFixture() {
    const controller = useExecutionDocument(bridge, connection)
    window.probe.sql = controller.text
    return <AiCollabRoot bridge={bridge} connection={connection} schema="app" schemas={['app']} cache={cache} documentController={controller} display={{ result, kind: 'query' }} onRun={async () => ({ result })}><AiCollabEditorPane /></AiCollabRoot>
  }
  function EditorFixture() {
    const [text, setText] = useState(initialSql)
    window.probe.sql = text
    return <SqlEditor value={text} onChange={setText} dialect="mysql" schema="app" connection={connection} cache={cache} onRun={() => {}} />
  }
  function FullFixture() {
    const sql = useSqlCatalogController(connection, cache)
    const context = { conversationId: 'fixture', host: bridge, connection, connections: [connection], sql, refreshToken: 0, catalogRoot: '', onPick() {}, onWorkbench() {} }
    return <StandardSourceMount module={clientModules.get('mysql')} context={context} />
  }
  window.editor = () => EditorView.findFromDOM(document.querySelector('.db-tab-body:not([hidden]) .cm-editor') || document.querySelector('.cm-editor'))
  window.resetProbe = () => { window.probe.inputLatency = []; window.probe.longTasks = []; window.probe.since = performance.now(); window.probe.grids = 0; window.probe.homes = 0; window.probe.homeRows = 0; window.probe.fingerprints = []; window.probe.commits = []; window.probe.requests = 0; window.probe.dispatchMs = []; window.probe.rankMs = []; window.probe.rankSizes = []; window.probe.scores = 0; window.probe.sourceRenders = 0; window.probe.sqlCallbacks = 0 }
  const root = createRoot(document.getElementById('app'))
  root.render(<div className="db-workbench" style={{ height: '100vh' }}><Profiler id="sql" onRender={(_id, _phase, ms) => window.probe.commits.push(ms)}>{${JSON.stringify(mode)}.startsWith('full') ? <FullFixture /> : ${JSON.stringify(mode)} === 'editor' ? <EditorFixture /> : ${JSON.stringify(mode)} === 'ai' ? <AiFixture /> : <SqlWorkspaceTab bridge={bridge} connection={connection} schema="app" schemas={['app']} cache={cache} initialSql={initialSql} tabId="query" onStatus={() => {}} onSql={sql => { window.probe.sql = sql }} onSavedExperience={() => {}} onSchemaChange={() => {}} />}</Profiler></div>)
`
const built = await build({
  stdin: { contents: fixture, resolveDir: resolve('.'), loader: 'tsx' }, bundle: true, format: 'esm', platform: 'browser', write: false,
  plugins: [{ name: 'performance-probes', setup(builder) {
    if (process.env.PERF_BASELINE) builder.onLoad({ filter: /[\\/]use-execution-document\.ts$/ }, () => ({ loader: 'ts', contents: execFileSync('git', ['show', 'HEAD:src/client/workspace/source/use-execution-document.ts'], { encoding: 'utf8' }) }))
    builder.onLoad({ filter: /[\\/]data-grid\.tsx$/ }, async args => ({ loader: 'tsx', contents: (await readFile(args.path, 'utf8')).replace('const GridContents = memo(forwardRef', process.env.PERF_BASELINE ? 'const GridContents = forwardRef' : 'const GridContents = memo(forwardRef').replace('}), sameDisplayProps)', process.env.PERF_BASELINE ? '})' : '}), sameDisplayProps)').replace('  const inputRef =', '  window.probe.grids++;\n  const inputRef =') }))
    builder.onLoad({ filter: /[\\/]sql[\\/]completion[\\/]source\.ts$/ }, async args => ({ loader: 'ts', contents: (await readFile(args.path, 'utf8')).replace('  return optionFingerprint(listedOptions(live, sql, pos))', '  const start = performance.now(); const result = optionFingerprint(listedOptions(live, sql, pos)); window.probe.fingerprints.push(performance.now() - start); return result').replace('function rankSuggestions(', 'function rankSuggestionsOriginal(') + '\nfunction rankSuggestions(typed: string, suggestions: Suggestion[]): CompletionOption[] { const start = performance.now(); try { return rankSuggestionsOriginal(typed, suggestions) } finally { window.probe.rankMs.push(performance.now() - start); window.probe.rankSizes.push(suggestions.length) } }\n' }))
    builder.onLoad({ filter: /[\\/]sql[\\/]completion[\\/]engine\.ts$/ }, async args => ({ loader: 'ts', contents: (await readFile(args.path, 'utf8')).replace('  const q = query.replace', '  window.probe.scores++; const q = query.replace') }))
    builder.onLoad({ filter: /[\\/]workspace-sources\.tsx$/ }, async args => ({ loader: 'tsx', contents: (await readFile(args.path, 'utf8')).replace('  const navigation = useWorkspaceNavigation()', '  window.probe.sourceRenders++; const navigation = useWorkspaceNavigation()') }))
    builder.onLoad({ filter: /[\\/]sql-workspace-tab\.tsx$/ }, async args => ({ loader: 'tsx', contents: (await readFile(args.path, 'utf8')).replace('onSqlRef.current(sql);', 'window.probe.sqlCallbacks++; onSqlRef.current(sql);') }))
    if (process.env.PERF_ISOLATE_RESULTS) builder.onLoad({ filter: /[\\/]results\.tsx$/ }, async args => ({ loader: 'tsx', contents: (await readFile(args.path, 'utf8')).replace('export function ReadonlyResultGrid(', 'function ReadonlyResultGridView(') + '\nexport const ReadonlyResultGrid = React.memo(ReadonlyResultGridView)\n' }))
    if (process.env.PERF_BASELINE) builder.onLoad({ filter: /[\\/]results\.tsx$/ }, async args => ({ loader: 'tsx', contents: (await readFile(args.path, 'utf8')).replace('export const ReadonlyResultGrid = memo(ReadonlyResultGridContents)', 'export const ReadonlyResultGrid = ReadonlyResultGridContents') }))
    builder.onLoad({ filter: /[\\/]object-home\.tsx$/ }, async args => ({ loader: 'tsx', contents: (await readFile(args.path, 'utf8')).replace("const MemoObjectHome = memo(ObjectHomeContents, sameDisplayProps)", process.env.PERF_BASELINE ? "const MemoObjectHome = ObjectHomeContents" : "const MemoObjectHome = memo(ObjectHomeContents, sameDisplayProps)").replace("  const [query, setQuery]", "  window.probe.homes++;\n  const [query, setQuery]").replace('            const name = String(item.name)', '            window.probe.homeRows++; const name = String(item.name)') }))
    if (process.env.PERF_ISOLATE_HOME) builder.onLoad({ filter: /[\\/]sql[\\/]workspace-bindings\.tsx$/ }, async args => ({ loader: 'tsx', contents: (await readFile(args.path, 'utf8')).replace("tab.kind === 'home' && <ObjectHome", "tab.kind === 'home' && isActive && <ObjectHome") }))
  } }],
})
const css = await readFile('src/client/style.css', 'utf8')
let browser
try {
  browser = await launchBrowser()
  const page = await browser.newPage({ viewport: { width: 1200, height: 850 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.setContent('<!doctype html><html><head><meta charset="utf-8"></head><body><div id="app"></div></body></html>')
  await page.addStyleTag({ content: css + '\nhtml,body,#app{height:100%;margin:0}' })
  await page.addScriptTag({ type: 'module', content: built.outputFiles[0].text })
  const editor = page.locator('[aria-label="SQL 编辑器"]:visible')
  await editor.waitFor()
  if (mode === 'full-ai') {
    await page.getByRole('button', { name: '新建任务', exact: true }).click()
    await page.getByRole('menuitem', { name: 'AI 查询', exact: true }).click()
    await editor.waitFor()
  }
  await editor.click()
  if (!mode.startsWith('full')) await page.keyboard.press('Control+Enter')
  if (mode !== 'editor' && !mode.startsWith('full')) await page.locator('.db-data-grid').waitFor()
  await page.waitForTimeout(400)
  const summary = () => page.evaluate(() => ({ p95InputMs: [...window.probe.inputLatency].sort((a,b)=>a-b)[Math.floor(window.probe.inputLatency.length*0.95)] || 0, longTasks: window.probe.longTasks, grids: window.probe.grids, homes: window.probe.homes, homeRows: window.probe.homeRows, sourceRenders: window.probe.sourceRenders, sqlCallbacks: window.probe.sqlCallbacks, fingerprints: window.probe.fingerprints.length, fingerprintMs: window.probe.fingerprints.reduce((a,b) => a+b, 0), commits: window.probe.commits.length, renderMs: window.probe.commits.reduce((a,b) => a+b, 0), requests: window.probe.requests, dispatchMs: window.probe.dispatchMs.reduce((a,b) => a+b,0), maxDispatchMs: Math.max(0, ...window.probe.dispatchMs), rankMs: window.probe.rankMs.reduce((a,b) => a+b,0), maxRankMs: Math.max(0,...window.probe.rankMs), maxCandidates: Math.max(0,...window.probe.rankSizes), scoreCalls: window.probe.scores }))
  await page.evaluate(() => window.resetProbe())
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(inputText, { delay: Number(process.env.PERF_DELAY || 0) })
  await page.waitForTimeout(400)
  const typing = await summary()
  await page.evaluate(() => window.resetProbe())
  await page.evaluate(async () => {
    const view = window.editor()
    for (let head = 1; head < 18; head++) {
      view.dispatch({ selection: { anchor: 0, head }, userEvent: 'select.pointer' })
      await new Promise(requestAnimationFrame)
    }
  })
  const selecting = await summary()
  await page.evaluate(() => window.resetProbe())
  const box = await editor.boundingBox()
  for (let i = 0; i < 20; i++) await page.mouse.move(box.x + 8 + i * 5, box.y + 8)
  const hovering = await summary()
  const report = { mode, inputText, keyDelayMs: Number(process.env.PERF_DELAY || 0), isolatedResults: !!process.env.PERF_ISOLATE_RESULTS, isolatedHome: !!process.env.PERF_ISOLATE_HOME, sqlLength: initialSql.length, rows: Number(process.env.PERF_ROWS || 500), tables: Number(process.env.PERF_TABLES || 1200), typing, selecting, hovering, errors }
  const directory = resolve('artifacts/editor-performance')
  await mkdir(directory, { recursive: true })
  await writeFile(resolve(directory, (process.env.PERF_CASE || mode + '-' + (process.env.PERF_ROWS || '500') + (process.env.PERF_LONG ? '-long' : '') + (process.env.PERF_ISOLATE_RESULTS ? '-isolated' : '') + (process.env.PERF_ISOLATE_HOME ? '-home-isolated' : '')) + '.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  if (!process.env.PERF_BASELINE) assert.equal(typing.homes, 0, "unchanged object lists must not render during input")
  if (!process.env.PERF_BASELINE) assert.equal(typing.grids, 0, "unchanged result rows must not render during input")
  assert.deepEqual(errors, [])
  assert.equal(await page.evaluate(() => window.editor().state.doc.toString()), initialSql + inputText)
} finally {
  await browser?.close()
}
