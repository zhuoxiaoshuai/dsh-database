import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const outdir = resolve('artifacts/ui/grid-replace')
await mkdir(outdir, { recursive: true })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SqlWorkspaceTab } from './src/client/sql-workspace-tab.tsx'
import { QueryResultGrid } from './src/client/query-result-grid.tsx'
import { SchemaCache } from './src/client/schema/schema-cache.ts'
import './src/client/style.css'
const kind = new URLSearchParams(location.search).get('kind') || 'sql'
const connection = { id: 'fixture', generation: 'original', name: 'Fixture', dialect: 'mysql', environment: 'sit', database: 'app', live: true }
const rows = [['1', 'one two one'], ['2', 'two'], ['3', 'three']]
const capability = { source: 'query', id: 'cap', schema: 'app', table: 'demo', canEnable: true, canUpdate: true, canInsert: true, canDelete: false, reason: '', primaryKeys: ['id'], resultPrimaryKeys: ['id'], identityColumns: [], insertColumns: ['id', 'value'], updateColumns: ['value'], columns: [{ resultColumn: 'id', sourceColumn: 'id', editable: false }, { resultColumn: 'value', sourceColumn: 'value', editable: true }] }
const bridge = { mode: 'host', tables: () => [],
  catalog: async () => ({ columns: [{ name: 'id', key: 'PRI', primaryKey: true, type: 'INT' }, { name: 'value', type: 'VARCHAR' }], indexes: { values: [] } }),
  execute: async () => ({ columns: ['id', 'value'], rows: rows.map(row => [...row]), elapsedMs: 1, truncated: false }),
  maintenance: async (_connection, input) => {
    if (input.kind === 'capability') return capability
    if (input.kind === 'enable') return { enabled: input.enabled }
    if (input.kind === 'preview') return { id: 'preview', sql: 'SELECT preview', params: [] }
    if (input.kind === 'execute') return { status: 'success' }
    return {}
  }
}
const cache = new SchemaCache(bridge.catalog, { prewarmTableLimit: 0 })
function DetailFixture() {
  const [selected, setSelected] = useState()
  const result = { columns: ['id', 'note', 'readonly'], rows: [['1', 'alpha beta alpha gamma', 'locked alpha']], elapsedMs: 1, truncated: false }
  const active = selected && result.rows[selected.row] ? result.rows[selected.row][selected.col] : undefined
  return <div className="db-workbench" style={{ height: 800 }}><QueryResultGrid result={result} readOnly={false} allowInsert={false} primaryKeys={['id']} changed={{}} draftRows={[]} editableColumns={['note']}
    selected={selected} onSelect={setSelected} onRowSelect={row => setSelected({ row, col: 0 })} onEditStart={() => {}} onEditCommit={() => {}} onEditCancel={() => {}} onHint={message => { window.gridHint = message }}
    detailColumn={selected && result.columns[selected.col]} detailValue={active} detailEditable={selected?.col === 1} onDetailApply={value => { window.appliedDetail = value }} /></div>
}
createRoot(document.getElementById('app')).render(kind === 'detail'
  ? <DetailFixture />
  : <SqlWorkspaceTab bridge={bridge} connection={connection} schema="app" schemas={['app']} cache={cache} initialSql="SELECT id,value FROM demo" onSql={() => {}} onSavedExperience={() => {}} onSchemaChange={() => {}} onStatus={() => {}} />)
` }, bundle: true, format: 'esm', outdir, entryNames: 'fixture', assetNames: 'fixture' })
await writeFile(resolve(outdir, 'index.html'), '<html><head><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app" class="db-workbench"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
const browser = await launchBrowser({ headless: true })
const errors = [], checks = []
try {
  const table = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  table.on('pageerror', error => errors.push(error.message))
  try {
    await table.goto(`http://127.0.0.1:${server.address().port}/?kind=sql`)
    await table.getByRole('button', { name: '运行', exact: true }).first().click()
    const cell = (row, col) => table.locator(`td[data-row="${row}"][data-col="${col}"]`)
    await cell(0, 1).waitFor()
    const openFind = async () => {
      await table.locator('.db-query-result-foot [data-db-action="grid-search"]').click()
      await table.locator('.db-grid-search-popover').waitFor()
    }
    const closeFind = async () => {
      await table.keyboard.press('Escape')
      await table.locator('.db-grid-search-popover').waitFor({ state: 'detached' })
    }
    const countText = () => table.locator('.db-grid-search-count').innerText()
    const hintText = () => table.locator('.db-query-result-hint').innerText()
    const replaceInput = () => table.locator('input.db-grid-search-replace-input')
    const replaceToggle = () => table.locator('.db-grid-search-replace-toggle')

    // 1) 单次替换 + Esc 关闭 + 撤销/重做
    await openFind()
    const searchInput = table.locator('input.db-grid-search-input')
    assert.equal(await searchInput.inputValue(), '')
    assert.equal(await table.locator('.db-grid-search-replace-row').count(), 0)
    assert.equal(await replaceToggle().getAttribute('aria-label'), '展开替换')
    await searchInput.fill('two')
    await table.waitForFunction(() => document.querySelector('.db-grid-search-count')?.textContent === '1/2')
    assert.equal(await table.getByRole('button', { name: '替换', exact: true }).count(), 0)
    await replaceToggle().click()
    await table.locator('.db-grid-search-replace-row').waitFor()
    await table.waitForFunction(() => document.activeElement === document.querySelector('input.db-grid-search-replace-input'))
    assert.equal(await replaceToggle().getAttribute('aria-label'), '收起替换')
    assert.equal(await table.getByRole('button', { name: '替换', exact: true }).isEnabled(), true)
    // 替换行应完整留在浮层内，输入框有足够宽度，两个按钮不越界。
    const popBox = await table.locator('.db-grid-search-popover').boundingBox()
    const replaceBox = await replaceInput().boundingBox()
    const allButtonBox = await table.getByRole('button', { name: '全部替换', exact: true }).boundingBox()
    assert.ok(replaceBox.width >= 150, JSON.stringify({ popBox, replaceBox }))
    assert.ok(allButtonBox.x + allButtonBox.width <= popBox.x + popBox.width - 4, JSON.stringify({ popBox, allButtonBox }))
    assert.ok(popBox.height >= 50, JSON.stringify({ popBox, allButtonBox }))
    await replaceInput().fill('X')
    await table.getByRole('button', { name: '替换', exact: true }).click()
    await table.waitForFunction(() => document.querySelector('td[data-row="0"][data-col="1"]')?.textContent === 'one X one')
    assert.equal((await cell(1, 1).innerText()).trim(), 'two')
    await table.waitForFunction(() => document.querySelector('.db-grid-search-count')?.textContent === '1/1')
    assert.match(await hintText(), /已替换 1 格/)
    await closeFind()
    await table.keyboard.press('Control+z')
    await table.waitForFunction(() => document.querySelector('td[data-row="0"][data-col="1"]')?.textContent === 'one two one')
    await table.keyboard.press('Control+y')
    await table.waitForFunction(() => document.querySelector('td[data-row="0"][data-col="1"]')?.textContent === 'one X one')
    await table.keyboard.press('Control+z')
    await table.waitForFunction(() => document.querySelector('td[data-row="0"][data-col="1"]')?.textContent === 'one two one')
    checks.push('table replace: single replace updates only the current hit, closes with Esc, and round-trips undo/redo')

    // 2) 全部替换（大小写不敏感）+ 一次撤销回滚整批
    await openFind()
    await table.locator('input.db-grid-search-input').fill('two')
    await table.waitForFunction(() => document.querySelector('.db-grid-search-count')?.textContent === '1/2')
    await replaceToggle().click()
    await replaceInput().fill('Z')
    await table.getByRole('button', { name: '全部替换', exact: true }).click()
    await table.waitForFunction(() => document.querySelector('td[data-row="0"][data-col="1"]')?.textContent === 'one Z one')
    assert.equal((await cell(1, 1).innerText()).trim(), 'Z')
    await table.waitForFunction(() => document.querySelector('.db-grid-search-count')?.textContent === '0/0')
    assert.match(await hintText(), /已替换 2 格/)
    await closeFind()
    await table.keyboard.press('Control+z')
    await table.waitForFunction(() => document.querySelector('td[data-row="0"][data-col="1"]')?.textContent === 'one two one')
    assert.equal((await cell(1, 1).innerText()).trim(), 'two')
    checks.push('table replace: replace-all handles every editable hit at once and undoes as one draft step')

    // 3) 大小写符合 + 只读匹配跳过
    await openFind()
    await table.locator('input.db-grid-search-input').fill('two')
    await table.locator('button[aria-label="查找条件"]').click()
    await table.locator('.db-grid-search-menu label').filter({ hasText: '大小写符合' }).click()
    await table.waitForFunction(() => document.querySelector('.db-grid-search-count')?.textContent === '1/2')
    await replaceToggle().click()
    await replaceInput().fill('Two')
    await table.getByRole('button', { name: '替换', exact: true }).click()
    await table.waitForFunction(() => document.querySelector('td[data-row="0"][data-col="1"]')?.textContent === 'one Two one')
    assert.equal((await cell(1, 1).innerText()).trim(), 'two')
    await table.waitForFunction(() => document.querySelector('.db-grid-search-count')?.textContent === '1/1')
    await table.getByRole('button', { name: '全部替换', exact: true }).click()
    await table.waitForFunction(() => document.querySelector('td[data-row="1"][data-col="1"]')?.textContent === 'Two')
    await table.waitForFunction(() => document.querySelector('.db-grid-search-count')?.textContent === '0/0')
    await closeFind()
    await openFind()
    await table.locator('input.db-grid-search-input').fill('1')
    await table.waitForFunction(() => document.querySelector('.db-grid-search-count')?.textContent === '1/1')
    await replaceToggle().click()
    await replaceInput().fill('9')
    await table.getByRole('button', { name: '替换', exact: true }).click()
    await table.waitForFunction(() => document.querySelector('.db-query-result-hint')?.textContent?.includes('当前匹配不可编辑'))
    assert.equal((await cell(0, 0).innerText()).trim(), '1')
    await table.getByRole('button', { name: '全部替换', exact: true }).click()
    await table.waitForFunction(() => document.querySelector('.db-query-result-hint')?.textContent?.includes('跳过 1 个不可编辑格'))
    assert.equal((await cell(0, 0).innerText()).trim(), '1')
    checks.push('table replace: match-case search narrows targets, and read-only matches are skipped with feedback')

    // 6) 选中单元格后 Ctrl+F / Ctrl+R 直接把单元格值带入查找框；Ctrl+R 展开替换行。
    await closeFind()
    await cell(2, 1).click()
    await table.keyboard.press('Control+f')
    await table.locator('.db-grid-search-popover').waitFor()
    assert.equal(await table.locator('input.db-grid-search-input').inputValue(), 'three')
    await table.waitForFunction(() => document.querySelector('.db-grid-search-count')?.textContent === '1/1')
    await table.waitForFunction(() => document.activeElement === document.querySelector('input.db-grid-search-input'))
    await closeFind()

    await cell(1, 1).click()
    await table.keyboard.press('Control+r')
    await table.locator('.db-grid-search-popover').waitFor()
    await table.locator('.db-grid-search-replace-row').waitFor()
    assert.equal(await table.locator('input.db-grid-search-input').inputValue(), 'Two')
    await table.waitForFunction(() => document.querySelector('.db-grid-search-count')?.textContent === '1/2')
    await table.waitForFunction(() => document.activeElement === document.querySelector('input.db-grid-search-replace-input'))
    checks.push('table find/replace shortcuts: Ctrl+F and Ctrl+R prefill the selected cell value and Ctrl+R opens the replace row')
  } finally { await table.close() }

  const detail = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  detail.on('pageerror', error => errors.push(error.message))
  try {
    await detail.goto(`http://127.0.0.1:${server.address().port}/?kind=detail`)
    await detail.locator('td[data-row="0"][data-col="1"]').click()
    await detail.getByRole('button', { name: '展开字段详情' }).click()
    const editor = detail.getByLabel('编辑 note', { exact: true })
    await editor.waitFor()
    assert.equal(await editor.inputValue(), 'alpha beta alpha gamma')

    // Ctrl+F 在详情展开且焦点/指针位于详情时归详情，不打开表格查找；选中的文本直接带入查找框。
    await editor.click()
    await editor.evaluate(node => { node.focus(); node.setSelectionRange(6, 10) })
    await detail.keyboard.press('Control+f')
    const popover = detail.locator('.db-cell-find-popover')
    await popover.waitFor()
    assert.equal(await detail.locator('.db-grid-search-popover').count(), 0)
    const findInput = detail.getByLabel('查找内容', { exact: true })
    assert.equal(await findInput.inputValue(), 'beta')
    await detail.waitForFunction(() => document.querySelector('.db-cell-find-count')?.textContent === '1/1')
    await detail.waitForFunction(() => document.activeElement === document.querySelector('.db-cell-find-popover input[aria-label="查找内容"]'))
    await findInput.fill('alpha')
    await detail.waitForFunction(() => document.querySelector('.db-cell-find-count')?.textContent === '1/2')
    await detail.getByRole('button', { name: '下一处', exact: true }).click()
    let selection = await editor.evaluate(node => [node.selectionStart, node.selectionEnd])
    assert.deepEqual(selection, [0, 5])
    await detail.getByRole('button', { name: '下一处', exact: true }).click()
    selection = await editor.evaluate(node => [node.selectionStart, node.selectionEnd])
    assert.deepEqual(selection, [11, 16])
    await detail.waitForFunction(() => document.querySelector('.db-cell-find-count')?.textContent === '2/2')

    // 替换默认收起，展开后替换当前一处 / 全部；只改草稿，点「应用到单元格」才写回。
    assert.equal(await detail.getByLabel('替换为', { exact: true }).count(), 0)
    await detail.getByRole('button', { name: '展开替换', exact: true }).click()
    const replaceInput = detail.getByLabel('替换为', { exact: true })
    await replaceInput.waitFor()
    await detail.waitForFunction(() => document.activeElement === document.querySelector('.db-cell-find-popover input[aria-label="替换为"]'))
    await replaceInput.fill('ALPHA')
    await popover.getByRole('button', { name: '替换', exact: true }).click()
    await detail.waitForFunction(() => document.querySelector('textarea.db-cell-detail-editor')?.value === 'alpha beta ALPHA gamma')
    await detail.waitForFunction(() => document.querySelector('.db-cell-find-count')?.textContent === '1/1')
    await popover.getByRole('button', { name: '全部替换', exact: true }).click()
    await detail.waitForFunction(() => document.querySelector('textarea.db-cell-detail-editor')?.value === 'ALPHA beta ALPHA gamma')
    await detail.waitForFunction(() => document.querySelector('.db-cell-find-count')?.textContent === '0/0')
    assert.equal(await popover.getByRole('button', { name: '全部替换', exact: true }).isDisabled(), true)
    await detail.getByRole('button', { name: '应用到单元格', exact: true }).click()
    assert.equal(await detail.evaluate(() => window.appliedDetail), 'ALPHA beta ALPHA gamma')

    // Esc 只关查找浮层，不收起详情。
    await replaceInput.focus()
    await detail.keyboard.press('Escape')
    await popover.waitFor({ state: 'detached' })
    assert.equal(await detail.locator('.db-cell-detail-viewer').count(), 1)
    checks.push('detail replace: Ctrl+F belongs to detail, next/prev selects matches, replace one/all edits the draft and Esc only closes the find popover')

    // Ctrl+R 在详情内打开替换行，同时把选中文本带入查找框。
    await editor.evaluate(node => { node.focus(); node.setSelectionRange(6, 10) })
    await detail.keyboard.press('Control+r')
    await popover.waitFor()
    await detail.getByLabel('替换为', { exact: true }).waitFor()
    assert.equal(await findInput.inputValue(), 'beta')
    await detail.waitForFunction(() => document.activeElement === document.querySelector('.db-cell-find-popover input[aria-label="替换为"]'))
    await detail.waitForFunction(() => document.querySelector('.db-cell-find-count')?.textContent === '1/1')
    await detail.keyboard.press('Escape')
    await popover.waitFor({ state: 'detached' })
    checks.push('detail replace: Ctrl+R opens the replace row with the selected text prefilled in the find input')

    // 只读单元格：查找仍可用，替换入口禁用。
    await detail.locator('td[data-row="0"][data-col="2"]').click()
    await detail.locator('.db-cell-detail-viewer pre.db-cell-detail').waitFor()
    assert.equal(await detail.getByRole('button', { name: '应用到单元格' }).count(), 0)
    await detail.getByRole('button', { name: '查找替换', exact: true }).click()
    await detail.locator('.db-cell-find-popover').waitFor()
    await detail.getByLabel('查找内容', { exact: true }).fill('alpha')
    await detail.waitForFunction(() => document.querySelector('.db-cell-find-count')?.textContent === '1/1')
    await detail.getByRole('button', { name: '展开替换', exact: true }).click()
    assert.equal(await detail.getByLabel('替换为', { exact: true }).isDisabled(), true)
    assert.equal(await detail.locator('.db-cell-find-popover').getByRole('button', { name: '替换', exact: true }).isDisabled(), true)
    assert.equal(await detail.locator('.db-cell-find-popover').getByRole('button', { name: '全部替换', exact: true }).isDisabled(), true)
    checks.push('detail replace: read-only cells still search and highlight matches, while replace inputs and buttons stay disabled')
  } finally { await detail.close() }

  assert.deepEqual(errors, [])
  const report = { status: 'PASS', evidence: 'actual QueryResultGrid/SqlWorkspaceTab and CellDetailViewer with real pointer/keyboard input', checks, pageErrors: errors }
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)) }