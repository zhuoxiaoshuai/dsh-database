import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

// 表级入口与 CSV 导入的可见性/主链路：不连真实库，用 fixture 桥接层断言入口和分批提交。
const outdir = resolve('artifacts/ui/table-entry-csv')
await mkdir(outdir, { recursive: true })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SchemaCache } from './src/client/schema/schema-cache.ts'
import { ObjectHome } from './src/client/object-home.tsx'
import { ObjectWorkspace } from './src/client/object-workspace.tsx'
import { StructureForm } from './src/client/structure-form.tsx'
import './src/client/style.css'
const columns = [
  { name: 'id', type: 'int', nullable: 'NO', key: 'PRI', defaultValue: null, extra: 'auto_increment', comment: '' },
  { name: 'name', type: 'varchar(64)', nullable: 'NO', key: '', defaultValue: null, extra: '', comment: '' },
]
const probe = window.probe = { created: 0, previews: [], executes: 0, changed: 0, ddlPreview: 0, ddlExecute: 0 }
const cache = new SchemaCache(async (_connection, request) => {
  if (request.kind === 'tables') return { items: [{ name: 'records', kind: 'BASE TABLE' }], collectedAt: '', source: 'fixture' }
  if (request.kind === 'columns' || request.kind === 'table') return { columns, primaryKeys: ['id'], collectedAt: '', source: 'fixture' }
  if (request.kind === 'indexes') return { indexes: { status: 'actual', values: [] } }
  return {}
})
const connection = { id: 'fixture', generation: 'g1', name: 'fixture', dialect: 'mysql', environment: 'sit', database: 'app', live: true, health: 'ready' }
const capability = { id: 'cap', source: 'table', canEnable: true, canInsert: true, canUpdate: true, canDelete: true, reason: '', primaryKeys: ['id'], resultPrimaryKeys: ['id'], identityColumns: ['id'], insertColumns: ['name'], updateColumns: ['name'], columns: [{ resultColumn: 'id', sourceColumn: 'id', editable: false }, { resultColumn: 'name', sourceColumn: 'name', editable: true }] }
const bridge = {
  maintenance: async (_connection, input) => {
    if (input.kind === 'capability') return capability
    if (input.kind === 'enable') return { enabled: true }
    if (input.kind === 'ddl-preview') { probe.ddlPreview += 1; return { id: 'ddl1', steps: [{ sql: 'DROP TABLE app.records', state: 'not-run' }], destructive: true } }
    if (input.kind === 'execute' && input.id === 'ddl1') { probe.ddlExecute += 1; return { status: 'success', steps: [{ sql: 'DROP TABLE app.records', state: 'success' }] } }
    if (input.kind === 'preview') { probe.previews.push(input.operation); return { id: 'p' + probe.previews.length, steps: [{ sql: 'INSERT' }], sql: 'INSERT' } }
    if (input.kind === 'execute') { probe.executes += 1; return { status: 'success' } }
    return {}
  },
  browse: async () => ({ columns: ['id', 'name'], rows: [['1', 'old']], elapsedMs: 1, generatedSql: 'SELECT 1', warning: '' }),
  catalog: async (_connection, input) => input.kind === 'tables' ? { items: [{ name: 'records', kind: 'BASE TABLE' }] } : { columns, primaryKeys: ['id'] },
}
function Fixture() {
  const mode = new URLSearchParams(location.search).get('mode')
  const [sub, setSub] = useState('data')
  if (mode === 'home') return <div className="db-workbench" style={{ height: 640, display: 'flex', flexDirection: 'column' }}>
    <ObjectHome schema="app" folder="table" objects={[{ name: 'records', kind: 'BASE TABLE' }]} busy={false} highlight="" connection={connection} bridge={bridge} cache={cache} onHighlight={() => {}} onOpen={() => {}} onCreateTable={() => { probe.created += 1 }} />
  </div>
  if (mode === 'drop') return <div className="db-workbench" style={{ height: 640, display: 'flex', flexDirection: 'column' }}>
    <StructureForm bridge={bridge} connection={connection} schema="app" table="records" metadata={{ columns, primaryKeys: ['id'] }} intent="drop" onClose={() => {}} onChanged={() => { probe.changed += 1 }} />
  </div>
  return <div className="db-workbench" style={{ height: 640, display: 'flex', flexDirection: 'column' }}>
    <ObjectWorkspace bridge={bridge} connection={connection} schema="app" table="records" isView={false} sub={sub} cache={cache} onSub={setSub} onStatus={() => {}}/>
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
  const page = await browser.newPage({ viewport: { width: 1180, height: 760 } })
  page.on('pageerror', error => pageErrors.push(error.message))
  const base = `http://127.0.0.1:${server.address().port}`
  try {

  // 窄工具栏会把次要动作收进「更多操作」：两种位置都算入口存在。
  const clickAction = async (name) => {
    const direct = page.getByRole('button', { name, exact: true })
    if (await direct.count()) { await direct.first().click(); return }
    const overflow = page.locator('button[aria-haspopup="menu"]')
    await overflow.first().click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }

  await page.goto(`${base}/?mode=home`)
  await clickAction('新建表')
  assert.equal(await page.evaluate(() => window.probe.created), 1)
  checks.push('object list exposes 新建表 for a writable table list')

  await page.goto(`${base}/?mode=object`)
  await page.getByText('old', { exact: true }).waitFor()
  await clickAction('导入 CSV')
  await page.getByRole('dialog', { name: '导入 CSV' }).waitFor()
  await page.locator('input[type=file]').setInputFiles({ name: 'people.csv', mimeType: 'text/csv', buffer: Buffer.from('Name\nAda\nBob\n', 'utf8') })
  await page.getByText('2 行 · 1 批', { exact: false }).waitFor()
  await page.getByRole('button', { name: '开始导入', exact: true }).click()
  await page.getByText('已导入 2 行。', { exact: true }).waitFor()
  const operations = await page.evaluate(() => window.probe.previews)
  assert.deepEqual(operations, [{ kind: 'insert', rows: [{ name: 'Ada' }, { name: 'Bob' }] }])
  assert.equal(await page.evaluate(() => window.probe.executes), 1)
  await page.screenshot({ path: resolve(outdir, 'csv-import.png') })
  checks.push('CSV dialog maps by header, previews, and commits one 100-row batch')

  await page.goto(`${base}/?mode=drop`)
  await page.getByRole('button', { name: '开启结构维护', exact: true }).click()
  await page.getByRole('button', { name: '预览结构变更', exact: true }).click()
  await page.getByText('此操作可能删除数据', { exact: false }).waitFor()
  const confirm = page.getByRole('button', { name: '确认并执行结构变更', exact: true })
  assert.equal(await confirm.isDisabled(), true)
  await page.getByLabel('确认目标表名').fill('records')
  await confirm.click()
  await page.getByText('成功', { exact: true }).waitFor()
  assert.equal(await page.getByRole('dialog', { name: '表结构维护' }).isVisible(), true)
  assert.equal(await page.evaluate(() => window.probe.changed), 1)
  checks.push('drop stays open after execution and only enables after the target name is typed')

  assert.deepEqual(pageErrors, [])
  const report = { status: 'PASS', evidence: 'fixture bridge, real ObjectHome/ObjectWorkspace/StructureForm render', checks, pageErrors }
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
  } catch (error) {
    await page.screenshot({ path: resolve(outdir, 'failure.png') }).catch(() => {})
    console.error(JSON.stringify({ pageErrors, text: await page.locator('body').innerText().catch(() => ''), buttons: await page.getByRole('button').allInnerTexts().catch(() => []) }))
    throw error
  }
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)) }
