import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

// 对象页「结构」子页签：表右键「查看表结构」落点。字段 + 索引要在同一屏里都出来。
const outdir = resolve('artifacts/ui/object-structure')
await mkdir(outdir, { recursive: true })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SchemaCache } from './src/client/schema/schema-cache.ts'
import { ObjectWorkspace } from './src/client/object-workspace.tsx'
import './src/client/style.css'
const columns = [
  { name: 'id', type: 'int', nullable: 'NO', key: 'PRI', defaultValue: null, extra: 'auto_increment', comment: '编号' },
  { name: 'note', type: 'varchar(64)', nullable: 'YES', key: '', defaultValue: null, extra: '', comment: '备注' },
]
const windowProbe = window.probe = { calls: [], holdColumns: new URLSearchParams(location.search).get('hold') || '', releaseColumns: null, rejectColumns: null }
const cache = new SchemaCache(async (_connection, request) => {
  windowProbe.calls.push({ kind: request.kind, schema: request.schema, table: request.table })
  const table = request.table
  if (request.kind === 'columns' || request.kind === 'table') {
    if (table === windowProbe.holdColumns) return new Promise((resolve, reject) => { windowProbe.releaseColumns = () => resolve({ columns: [{ name: table + '_id', type: 'int', nullable: 'NO', key: 'PRI', defaultValue: null, extra: '', comment: table + ' column' }], collectedAt: '', source: 'fixture' }); windowProbe.rejectColumns = () => reject(new Error(table + ' columns failed')) })
    if (table === 'records') return { columns, collectedAt: '', source: 'fixture' }
    return { columns: [{ name: table + '_id', type: 'int', nullable: 'NO', key: 'PRI', defaultValue: null, extra: '', comment: table + ' column' }], collectedAt: '', source: 'fixture' }
  }
  if (request.kind === 'indexes') return { indexes: { status: 'actual', values: [{ name: table === 'records' ? 'PRIMARY' : table + '_PRIMARY', type: 'BTREE', unique: true, columns: [table === 'records' ? 'id' : table + '_id'] }] } }
  if (request.kind === 'tables') return { items: [{ name: 'records', kind: 'BASE TABLE' }, { name: 'archive', kind: 'BASE TABLE' }] }
  if (request.kind === 'table') return { columns: table === 'records' ? columns : [{ name: table + '_id', type: 'int', nullable: 'NO', key: 'PRI', defaultValue: null, extra: '', comment: table + ' column' }], collectedAt: '', source: 'fixture' }
  return { columns: [] }
})
const connection = { id: 'fixture', generation: 'g1', name: 'fixture', dialect: 'mysql', environment: 'sit', database: 'app', live: true, health: 'ready' }
// 结构页只走 cache，其余宿主能力用 Proxy 兜底：任何未实现的方法返回空结果。
const bridge = new Proxy({}, { get: () => async () => ({}) })
function Fixture() {
  const [sub, setSub] = useState(new URLSearchParams(location.search).get('sub') || 'data')
  const [table, setTable] = useState('records')
  window.currentSub = sub
  window.setTable = setTable
  return <div className="db-workbench" style={{ height: 640, display: 'flex', flexDirection: 'column' }}>
    <ObjectWorkspace bridge={bridge} connection={connection} schema="app" table={table} isView={false} sub={sub} cache={cache} onSub={setSub} onStatus={() => {}}/>
  </div>
}
createRoot(document.getElementById('app')).render(<Fixture />)
` }, bundle: true, format: 'esm', outdir, entryNames: 'fixture', assetNames: 'fixture' })
await writeFile(resolve(outdir, 'index.html'), '<html><head><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
const checks = [], pageErrors = []
let browser
try {
  browser = await launchBrowser({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1100, height: 720 } })
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/?sub=structure`)
  const tabs = page.locator('.db-result-tabs button')
  assert.deepEqual(await tabs.allInnerTexts(), ['数据', '结构', '字段', '索引'])
  assert.equal(await page.evaluate(() => window.currentSub), 'structure')
  // 字段表：列名、类型、注释都要在。
  await page.getByRole('button', { name: 'id', exact: true }).waitFor()
  const structurePane = page.locator('.db-meta-pane')
  assert.match(await structurePane.innerText(), /id[\s\S]*int[\s\S]*编号/)
  assert.match(await structurePane.innerText(), /note[\s\S]*varchar\(64\)[\s\S]*备注/)
  // 索引表：同一屏内出现，不是另一个页签。
  assert.match(await structurePane.innerText(), /索引[\s\S]*PRIMARY[\s\S]*BTREE[\s\S]*id/)
  assert.equal(await page.getByRole('button', { name: '复制表结构', exact: true }).count(), 1)
  await page.screenshot({ path: resolve(outdir, 'structure-tab.png') })
  checks.push('structure sub-tab: tabs order, columns table, indexes table in one pane, copy-structure action')

  // 结构 ⇄ 字段 来回切：结构页不是一次性渲染（数据页要真实宿主，fixture 里不碰）。
  await tabs.nth(2).click()
  await page.waitForFunction(() => window.currentSub === 'columns')
  await tabs.nth(1).click()
  await page.waitForFunction(() => window.currentSub === 'structure')
  await page.getByRole('button', { name: 'id', exact: true }).waitFor()
  assert.match(await page.locator('.db-meta-pane').innerText(), /索引[\s\S]*PRIMARY/)
  checks.push('structure sub-tab survives switching to columns and back')

  for (const outcome of ['success', 'failure']) {
    await page.goto(`http://127.0.0.1:${server.address().port}/?sub=structure&hold=records`); await page.waitForFunction(() => window.probe.releaseColumns)
    await page.evaluate(() => window.setTable('archive'))
    await page.getByRole('button', { name: 'archive_id', exact: true }).waitFor()
    await page.getByText('archive_PRIMARY', { exact: true }).waitFor()
    await page.evaluate(outcome => outcome === 'success' ? window.probe.releaseColumns() : window.probe.rejectColumns(), outcome)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await page.evaluate(() => window.probe.calls.some(call => call.kind === 'indexes' && call.table === 'records')), false)
    assert.match(await page.locator('.db-meta-pane').innerText(), /archive_id[\s\S]*archive_PRIMARY/)
    assert.doesNotMatch(await page.locator('.db-meta-pane').innerText(), /records_id|records_PRIMARY/)
    checks.push('late ' + outcome + ' from previous table does not request or merge its indexes')
  }

  assert.deepEqual(pageErrors, [])
  const report = { status: 'PASS', evidence: 'actual ObjectWorkspace with fixture catalog', checks, pageErrors }
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)) }
