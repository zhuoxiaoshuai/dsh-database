import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
const outdir = resolve('artifacts/ui/grid-unknown')
await mkdir(outdir, { recursive: true })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { ObjectWorkspace } from './src/client/object-workspace.tsx'
import { SqlWorkspaceTab } from './src/client/sql-workspace-tab.tsx'
import { SchemaCache } from './src/client/schema/schema-cache.ts'
import './src/client/style.css'
const params = new URLSearchParams(location.search)
const kind = params.get('kind')
const outcome = params.get('outcome')
const operation = params.get('operation') || 'update'
const connection = { id: 'fixture', generation: 'original', name: 'Fixture', dialect: 'mysql', environment: 'sit', database: 'app', live: true }
let rows = [['1', 'one'], ['2', 'two']]
if (operation === 'delete') rows.push(['3', 'three'])
let previewId = 0
const previews = new Map()
window.writeCalls = 0
window.attemptedKinds = []
window.outcome = outcome
const capability = { source: 'query', id: 'cap', schema: 'app', table: 'demo', canEnable: true, canUpdate: true, canInsert: operation === 'insert', canDelete: operation === 'delete', reason: '', primaryKeys: ['id'], resultPrimaryKeys: ['id'], identityColumns: [], insertColumns: operation === 'insert' ? ['value'] : [], updateColumns: ['value'], columns: [{ resultColumn: 'id', sourceColumn: 'id', editable: false }, { resultColumn: 'value', sourceColumn: 'value', editable: true }] }
const bridge = { mode: 'host', tables: () => [],
  catalog: async () => ({ columns: [{ name: 'id', key: 'PRI', primaryKey: true, type: 'INT' }, { name: 'value', type: 'VARCHAR' }], indexes: { values: [] } }),
  execute: async () => {
    window.readCount = (window.readCount || 0) + 1
    if (window.failRead) { window.failRead = false; throw new Error('fresh read failed') }
    return { columns: ['id', 'value'], rows: rows.map(row => [...row]), elapsedMs: 1, truncated: false }
  },
  maintenance: async (_connection, input) => {
    if (input.kind === 'capability') return capability
    if (input.kind === 'enable') return { enabled: input.enabled }
    if (input.kind === 'preview') {
      const id = 'p' + (++previewId)
      const operations = input.operation?.kind === 'batch' ? input.operation.operations : [input.operation]
      previews.set(id, operations)
      window.attemptedKinds = operations.map(op => op.kind)
      return { id, sql: '批量变更', params: [] }
    }
    if (input.kind === 'execute') {
      window.writeCalls += 1
      const operations = previews.get(input.id) || []
      if (window.outcome === 'reject') {
        await new Promise(resolve => setTimeout(resolve, 20))
        throw Object.assign(new Error('本批写入被数据库拒绝'), { effect: 'none' })
      }
      if (window.outcome === 'unknown') {
        await new Promise(resolve => setTimeout(resolve, 20))
        return { status: 'unknown', message: 'lost batch receipt' }
      }
      if (window.outcome === 'late') await new Promise(resolve => { window.releaseWrite = resolve })
      for (const op of operations) {
        if (op.kind === 'insert') rows.push([String(rows.length + 1), op.values.value ?? null])
        else if (op.kind === 'update') { const row = rows.find(item => item[0] === op.original.id); if (row) row[1] = op.values.value }
        else if (op.kind === 'delete') rows = rows.filter(item => item[0] !== op.original.id)
      }
      return { status: 'success', affectedRows: operations.length }
    }
    return {}
  }
}
bridge.browse = async () => bridge.execute()
const cache = new SchemaCache(bridge.catalog, { prewarmTableLimit: 0 })
const props = { bridge, connection, schema: 'app', cache, onStatus() {} }
const root = createRoot(document.getElementById('app'))
const render = current => root.render(kind === 'object'
  ? <ObjectWorkspace {...props} cache={undefined} table="demo" isView={false} sub="data" onSub={() => {}} />
  : <SqlWorkspaceTab {...props} connection={current} schemas={['app']} initialSql="SELECT id, value FROM demo" onSql={() => {}} onSavedExperience={() => {}} onSchemaChange={() => {}} />)
window.reconnect = () => render({ ...connection, generation: 'replacement' })
render(connection)
` }, bundle: true, format: 'esm', outdir, entryNames: 'fixture', assetNames: 'fixture' })
await writeFile(resolve(outdir, 'index.html'), '<html><head><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app" class="db-workbench"></div><script type="module" src="/fixture.js"></script></body></html>')
const server = await startFixtureServer(outdir)
const browser = await launchBrowser({ headless: true })
const errors = [], checks = []
try {
  const open = async (params) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    page.on('pageerror', error => errors.push(error.message))
    await page.goto('http://127.0.0.1:' + server.address().port + '/?' + new URLSearchParams(params))
    if ((params.kind || 'sql') === 'sql') await page.getByRole('button', { name: '运行', exact: true }).first().click()
    await page.locator('td[data-row="0"][data-col="1"]').waitFor()
    return page
  }
  const editRows = async (page, operation) => {
    for (const index of [0, 1]) {
      if (operation === 'delete') {
        await page.locator('td.db-row-number[data-row="' + index + '"]').click()
        await page.locator('[data-db-action="row-delete"]').click()
        continue
      }
      if (operation === 'insert') await page.locator('[data-db-action="row-add"]').click()
      const row = operation === 'insert' ? -(index + 1) : index
      await page.locator('td[data-row="' + row + '"][data-col="1"]').dblclick()
      await page.getByLabel('编辑 value', { exact: true }).fill('changed-' + index)
      await page.getByLabel('编辑 value', { exact: true }).press('Enter')
    }
  }
  const save = async (page, kind) => {
    if (kind === 'object') {
      await page.getByRole('button', { name: '保存', exact: true }).click()
      await page.getByRole('dialog', { name: '确认提交' }).getByRole('button', { name: '提交修改', exact: true }).click()
    } else {
      await page.locator('.db-query-result-foot .db-query-result-actions [data-db-action="row-save"]').click()
    }
  }
  const values = page => page.locator('tbody td[data-col="1"]').allTextContents()

  // SQL 拒绝：整批回滚并保留草稿，重试仍提交同一批（只发起一次新的批量写入）。
  {
    const page = await open({ kind: 'sql', outcome: 'reject' })
    try {
      await editRows(page, 'update')
      await save(page, 'sql')
      const errorBar = page.locator('.db-result-save-error')
      await errorBar.waitFor()
      assert.match(await errorBar.innerText(), /本批写入被数据库拒绝/)
      assert.deepEqual(await values(page), ['changed-0', 'changed-1'])
      assert.equal(await page.evaluate(() => window.writeCalls), 1)
      assert.equal(await page.evaluate(() => window.readCount), 1)
      await page.evaluate(() => { window.outcome = 'success' })
      await errorBar.getByRole('button', { name: '重试', exact: true }).click()
      await page.waitForFunction(() => window.writeCalls === 2)
      await page.getByText(/已保存 2 项修改/).waitFor()
      await errorBar.waitFor({ state: 'detached' })
      assert.deepEqual(await values(page), ['changed-0', 'changed-1'])
      assert.deepEqual(await page.evaluate(() => window.attemptedKinds), ['update', 'update'])
      assert.equal(await page.evaluate(() => window.readCount), 1)
      checks.push('sql: rejected batch rolls back every operation, keeps drafts inline and retries the same batch')
    } finally { await page.close() }
  }
  {
    const page = await open({ kind: 'sql', outcome: 'reject' })
    try {
      await editRows(page, 'update')
      await save(page, 'sql')
      await page.locator('.db-result-save-error').waitFor()
      await page.locator('[data-db-action="row-discard"]').click()
      assert.deepEqual(await values(page), ['one', 'two'])
      assert.equal(await page.evaluate(() => window.writeCalls), 1)
      checks.push('sql: discarding after a rejected batch restores original values without another write')
    } finally { await page.close() }
  }
  {
    const page = await open({ kind: 'sql', outcome: 'success' })
    try {
      await editRows(page, 'update')
      await save(page, 'sql')
      await page.getByText(/已保存 2 项修改/).waitFor()
      assert.deepEqual(await values(page), ['changed-0', 'changed-1'])
      assert.equal(await page.evaluate(() => window.writeCalls), 1)
      assert.equal(await page.evaluate(() => window.readCount), 1)
      checks.push('sql: successful batch merges all edits without a new query')
    } finally { await page.close() }
  }
  {
    const page = await open({ kind: 'sql', outcome: 'reject', operation: 'delete' })
    try {
      await editRows(page, 'delete')
      await save(page, 'sql')
      const errorBar = page.locator('.db-result-save-error')
      await errorBar.waitFor()
      assert.deepEqual(await values(page), ['one', 'two', 'three'])
      await page.evaluate(() => { window.outcome = 'success' })
      await errorBar.getByRole('button', { name: '重试', exact: true }).click()
      await page.waitForFunction(() => window.writeCalls === 2)
      await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1)
      assert.deepEqual(await values(page), ['three'])
      checks.push('sql: failed batch delete restores rows; retry deletes only the remaining selected row')
    } finally { await page.close() }
  }
  {
    const page = await open({ kind: 'sql', outcome: 'late' })
    try {
      await editRows(page, 'update')
      await save(page, 'sql')
      await page.waitForFunction(() => window.releaseWrite)
      await page.evaluate(() => window.reconnect())
      await page.getByText(/原目标 app 的结果仅供查看/).waitFor()
      await page.evaluate(() => window.releaseWrite())
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
      assert.deepEqual(await values(page), ['one', 'two'])
      assert.equal(await page.evaluate(() => window.writeCalls), 1)
      checks.push('sql: reconnect during an in-flight batch suppresses late UI changes and issues no further write')
    } finally { await page.close() }
  }
  {
    const page = await open({ kind: 'sql', outcome: 'unknown' })
    try {
      await editRows(page, 'update')
      await save(page, 'sql')
      await page.getByLabel('未知写入核验').waitFor()
      assert.deepEqual(await values(page), ['changed-0', 'changed-1'])
      assert.equal(await page.evaluate(() => window.writeCalls), 1)
      await page.keyboard.press('Control+s')
      await page.waitForTimeout(150)
      assert.equal(await page.evaluate(() => window.writeCalls), 1)
      await page.evaluate(() => { window.failRead = true })
      const readBefore = await page.evaluate(() => window.readCount)
      const bannerDiscard = page.getByLabel('未知写入核验').getByRole('button', { name: '丢弃旧草稿并刷新', exact: true })
      await bannerDiscard.click()
      await page.getByText('fresh read failed', { exact: false }).first().waitFor()
      assert.equal(await page.getByLabel('未知写入核验').count(), 1)
      assert.equal(await page.evaluate(() => window.readCount), readBefore + 1)
      await bannerDiscard.click()
      await page.getByLabel('未知写入核验').waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => window.writeCalls), 1)
      assert.ok(await page.evaluate(() => window.readCount) > readBefore + 1)
      await page.locator('td[data-row="0"][data-col="1"]').dblclick()
      await page.getByLabel('编辑 value', { exact: true }).waitFor()
      checks.push('sql: unknown batch receipt freezes drafts, blocks replay, survives a failed verification read and unlocks after refresh')
    } finally { await page.close() }
  }
  {
    const page = await open({ kind: 'object', outcome: 'unknown' })
    try {
      await editRows(page, 'update')
      await save(page, 'object')
      await page.getByLabel('未知写入核验').waitFor()
      assert.equal(await page.evaluate(() => window.writeCalls), 1)
      await page.getByRole('button', { name: '保存', exact: true }).waitFor()
      assert.deepEqual(await page.evaluate(() => window.attemptedKinds), ['update', 'update'])
      await page.evaluate(() => { window.outcome = 'success' })
      await page.getByLabel('未知写入核验').getByRole('button', { name: '丢弃旧草稿并刷新', exact: true }).click()
      await page.getByLabel('未知写入核验').waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => window.writeCalls), 1)
      assert.deepEqual(await values(page), ['one', 'two'])
      checks.push('object: unknown batch receipt freezes both edits and avoids replay until discarded')
    } finally { await page.close() }
  }
  assert.deepEqual(errors, [])
  const report = { status: 'PASS', evidence: 'actual grid components, controlled bridge', checks, pageErrors: errors }
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)) }