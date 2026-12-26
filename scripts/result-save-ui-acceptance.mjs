import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
const outdir = resolve('artifacts/ui/result-save')
await mkdir(outdir, { recursive: true })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { SqlWorkspaceTab } from './src/client/sql-workspace-tab.tsx'
import { SchemaCache } from './src/client/schema/schema-cache.ts'
import './src/client/style.css'
const connection = { id: 'fixture', generation: 'original', name: 'Fixture', dialect: 'mysql', environment: 'sit', database: 'app', live: true }
let rows = [['1', 'one'], ['2', 'two'], ['3', 'three']]
let previewId = 0
const previews = new Map()
window.previewCalls = []
window.executeCalls = []
window.failMode = null
const capability = { source: 'query', id: 'cap', schema: 'app', table: 'demo', canEnable: true, canUpdate: true, canInsert: true, canDelete: true, reason: '', primaryKeys: ['id'], resultPrimaryKeys: ['id'], identityColumns: [], insertColumns: ['id', 'value'], updateColumns: ['value'], columns: [{ resultColumn: 'id', sourceColumn: 'id', editable: false }, { resultColumn: 'value', sourceColumn: 'value', editable: true }] }
const bridge = { mode: 'host', tables: () => [],
  catalog: async () => ({ columns: [{ name: 'id', key: 'PRI', primaryKey: true, type: 'INT' }, { name: 'value', type: 'VARCHAR' }], indexes: { values: [] } }),
  execute: async () => ({ columns: ['id', 'value'], rows: rows.map(row => [...row]), elapsedMs: 1, truncated: false }),
  maintenance: async (_connection, input) => {
    if (input.kind === 'capability') return capability
    if (input.kind === 'enable') return { enabled: input.enabled }
    if (input.kind === 'preview') {
      window.previewCalls.push(input)
      const id = 'p' + (++previewId)
      previews.set(id, input.operation?.kind === 'batch' ? input.operation.operations : [input.operation])
      return { id, sql: '批量变更', params: [] }
    }
    if (input.kind === 'execute') {
      window.executeCalls.push(input)
      const mode = window.failMode
      window.failMode = null
      const ops = previews.get(input.id) || []
      if (mode === 'reject') {
        await new Promise(resolve => setTimeout(resolve, 40))
        throw Object.assign(new Error('本批写入被数据库拒绝'), { effect: 'none' })
      }
      if (mode === 'unknown') {
        await new Promise(resolve => setTimeout(resolve, 40))
        return { status: 'unknown', message: '提交回执丢失' }
      }
      for (const op of ops) {
        if (op.kind === 'insert') rows.push([op.values.id ?? String(rows.length + 1), op.values.value ?? null])
        else if (op.kind === 'update') { const row = rows.find(item => item[0] === op.original.id); if (row) row[1] = op.values.value }
        else if (op.kind === 'delete') rows = rows.filter(item => item[0] !== op.original.id)
      }
      return { status: 'success', affectedRows: ops.length }
    }
    if (input.kind === 'reject') return {}
    return {}
  }
}
const cache = new SchemaCache(bridge.catalog, { prewarmTableLimit: 0 })
createRoot(document.getElementById('app')).render(<SqlWorkspaceTab bridge={bridge} connection={connection} schema="app" cache={cache} schemas={['app']} initialSql="SELECT id, value FROM demo" onStatus={() => {}} onSql={() => {}} onSavedExperience={() => {}} onSchemaChange={() => {}} />)
` }, bundle: true, format: 'esm', outdir, entryNames: 'fixture', assetNames: 'fixture' })
await writeFile(resolve(outdir, 'index.html'), '<html><head><link rel="stylesheet" href="/fixture.css"><style>:root{--dsw-alias-interactive-bg-hover-solid:#F1F3F5;--dsw-alias-interactive-bg-hover:#F1F3F5}html,body,#app{height:100%;margin:0}</style></head><body><div id="app" class="db-workbench"></div><script type="module" src="/fixture.js"></script></body></html>')
const server = await startFixtureServer(outdir)
const browser = await launchBrowser({ headless: true })
const errors = [], checks = []
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.on('pageerror', error => errors.push(error.message))
  const cell = (row, col) => page.locator(`td[data-row="${row}"][data-col="${col}"]`)
  const values = () => page.locator('tbody td[data-col="1"]').allTextContents()
  const previewCalls = () => page.evaluate(() => window.previewCalls.length)
  const executeCalls = () => page.evaluate(() => window.executeCalls.length)
  try {
    await page.goto('http://127.0.0.1:' + server.address().port + '/')
    await page.getByRole('button', { name: '运行', exact: true }).first().click()
    await cell(0, 1).waitFor()
    await cell(0, 1).click()

    // Alt+N 新增草稿行；Alt+P、Ctrl+S、Ctrl+A 与方向键都在真实结果区事件链上验证。
    await page.keyboard.press('Alt+n')
    await cell(-1, 1).waitFor()
    await cell(-1, 1).dblclick()
    await page.getByLabel('编辑 value', { exact: true }).fill('draft-row')
    await page.getByLabel('编辑 value', { exact: true }).press('Enter')
    checks.push('Alt+N adds a draft row without opening a menu or dialog')

    await cell(0, 1).click()
    await page.keyboard.press('Control+a')
    await page.waitForFunction(() => document.querySelectorAll('tr.is-row-selected').length === 4)
    assert.equal(await page.locator('td.is-cell-selected, td.is-cell-range').count(), 8)
    checks.push('Ctrl+A selects every row and column including the draft row')

    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowRight')
    await page.waitForFunction(() => document.querySelector('td[data-row="0"][data-col="1"]')?.classList.contains('is-cell-selected'))
    assert.equal(await page.locator('td.is-cell-range').count(), 0)
    checks.push('arrow keys collapse the range into a single active cell')

    // Ctrl+S 在单元格编辑框内直接提交当前输入，不弹预览框；两项修改合成一个 batch 计划。
    await cell(0, 1).dblclick()
    const editor = page.getByLabel('编辑 value', { exact: true })
    await editor.fill('ONE')
    const started = Date.now()
    await page.keyboard.press('Control+s')
    await page.waitForFunction(() => window.executeCalls.length === 1)
    const elapsed = Date.now() - started
    assert.equal(await page.getByRole('dialog', { name: '变更预览' }).count(), 0)
    await page.waitForFunction(() => document.querySelector('td[data-row="0"][data-col="1"]')?.textContent === 'ONE')
    assert.deepEqual(await values(), ['ONE', 'two', 'three', 'draft-row'])
    const firstPreview = await page.evaluate(() => window.previewCalls[0].operation)
    assert.equal(firstPreview.kind, 'batch')
    assert.equal(firstPreview.operations.length, 2)
    assert.deepEqual(firstPreview.operations.map(op => op.kind), ['insert', 'update'])
    assert.equal(await previewCalls(), 1)
    assert.equal(await executeCalls(), 1)
    assert.match(await page.locator('.db-query-result-foot').innerText(), /已保存 2 项修改/)
    checks.push('Ctrl+S in an active cell editor saves directly without a dialog using one batch preview and one batch execute for 2 operations (' + elapsed + ' ms fixture)')

    // Alt+P 只打开右侧变更预览，不执行写入；关闭后 Ctrl+S 再直接保存。
    await cell(1, 1).dblclick()
    await page.getByLabel('编辑 value', { exact: true }).fill('TWO')
    await page.getByLabel('编辑 value', { exact: true }).press('Enter')
    await page.waitForFunction(() => !document.querySelector('input.db-cell-editor'))
    await cell(1, 1).click()
    await page.keyboard.press('Alt+p')
    const dialog = page.getByRole('dialog', { name: '变更预览' })
    await dialog.waitFor()
    assert.equal(await executeCalls(), 1)
    assert.match(await dialog.getByRole('button', { name: /保存 1 项/ }).innerText(), /保存 1 项/)
    await dialog.locator('.db-save-review-back').click()
    await dialog.waitFor({ state: 'detached' })
    await cell(1, 1).click()
    await page.keyboard.press('Control+s')
    await page.waitForFunction(() => window.executeCalls.length === 2)
    await page.waitForFunction(() => document.querySelector('td[data-row="1"][data-col="1"]')?.textContent === 'TWO')
    assert.equal(await previewCalls(), 2)
    checks.push('Alt+P opens the on-demand change preview without writing; Ctrl+S afterwards saves directly')

    // 直接保存失败：原位错误条 + 保留草稿；点重试只提交剩余一项。
    await cell(2, 1).dblclick()
    await page.getByLabel('编辑 value', { exact: true }).fill('THREE')
    await page.getByLabel('编辑 value', { exact: true }).press('Enter')
    await cell(2, 1).click()
    await page.evaluate(() => { window.failMode = 'reject' })
    await page.keyboard.press('Control+s')
    const errorBar = page.locator('.db-result-save-error')
    await errorBar.waitFor()
    assert.match(await errorBar.innerText(), /本批写入被数据库拒绝/)
    assert.equal(await page.getByRole('dialog', { name: '变更预览' }).count(), 0)
    assert.deepEqual(await values(), ['ONE', 'TWO', 'THREE', 'draft-row'])
    assert.equal(await executeCalls(), 3)
    await errorBar.getByRole('button', { name: '重试', exact: true }).click()
    await page.waitForFunction(() => window.executeCalls.length === 4)
    await errorBar.waitFor({ state: 'detached' })
    await page.waitForFunction(() => document.querySelector('td[data-row="2"][data-col="1"]')?.textContent === 'THREE')
    assert.deepEqual(await values(), ['ONE', 'TWO', 'THREE', 'draft-row'])
    checks.push('direct-save rejection shows an inline error while keeping drafts; retry submits the same pending change')

    // 纵向视图中输入框仍在编辑时按 Ctrl+S：先提交当前输入，再批量保存。
    await page.getByRole('button', { name: '纵向视图', exact: true }).click()
    const verticalRow = page.locator('.db-vr-row[data-col="1"]').first()
    await verticalRow.waitFor()
    await verticalRow.dblclick()
    const vrEditor = page.locator('input.db-vr-editor, textarea.db-vr-editor').first()
    await vrEditor.waitFor()
    await vrEditor.fill('VERTICAL')
    await page.keyboard.press('Control+s')
    await page.waitForFunction(() => window.executeCalls.length === 5)
    await page.waitForFunction(() => document.body.innerText.includes('VERTICAL'))
    assert.equal(await page.getByRole('dialog', { name: '变更预览' }).count(), 0)
    checks.push('Ctrl+S from a focused vertical-view editor commits the active input and saves directly')
  } finally { await page.close() }

  // 写入回执未知：冻结草稿、禁止重复提交，只通过未知写入核验入口处理。
  const unknownPage = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  unknownPage.on('pageerror', error => errors.push(error.message))
  try {
    await unknownPage.goto('http://127.0.0.1:' + server.address().port + '/')
    await unknownPage.getByRole('button', { name: '运行', exact: true }).first().click()
    await unknownPage.locator('td[data-row="0"][data-col="1"]').waitFor()
    await unknownPage.locator('td[data-row="0"][data-col="1"]').dblclick()
    await unknownPage.getByLabel('编辑 value', { exact: true }).fill('LOST')
    await unknownPage.getByLabel('编辑 value', { exact: true }).press('Enter')
    await unknownPage.locator('td[data-row="0"][data-col="1"]').click()
    await unknownPage.evaluate(() => { window.failMode = 'unknown' })
    await unknownPage.keyboard.press('Control+s')
    await unknownPage.getByText('提交回执丢失').first().waitFor()
    await unknownPage.getByLabel('未知写入核验').waitFor()
    assert.equal(await unknownPage.evaluate(() => window.executeCalls.length), 1)
    assert.equal(await unknownPage.locator('.db-result-save-error button').count(), 0)
    await unknownPage.keyboard.press('Control+s')
    await unknownPage.waitForTimeout(150)
    assert.equal(await unknownPage.evaluate(() => window.executeCalls.length), 1)
    await unknownPage.keyboard.press('Alt+p')
    await unknownPage.waitForTimeout(150)
    assert.equal(await unknownPage.getByRole('dialog', { name: '变更预览' }).count(), 0)
    checks.push('unknown batch receipt freezes the drafts and blocks both Ctrl+S and Alt+P replay until verification')
  } finally { await unknownPage.close() }

  assert.deepEqual(errors, [])
  const report = { status: 'PASS', evidence: 'actual SQL result workspace, controlled bridge', checks, pageErrors: errors }
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)) }