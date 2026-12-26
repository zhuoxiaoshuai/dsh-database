import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const outdir = resolve('artifacts/ui/vertical-record-view')
await mkdir(outdir, { recursive: true })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { SqlWorkspaceTab } from './src/client/sql-workspace-tab.tsx'
import { SchemaCache } from './src/client/schema/schema-cache.ts'
import './src/client/style.css'
const connection = { id: 'fixture', generation: 'original', name: 'Fixture', dialect: 'mysql', environment: 'sit', database: 'app', live: true }
const columns = [
  { name: 'order_no', type: 'varchar(32)', kind: 'string', capabilities: { writable: false, sortable: true, filters: [] } },
  { name: 'amount', type: 'decimal(12,2)', kind: 'number', capabilities: { writable: false, sortable: true, filters: [] } },
  { name: 'status', type: 'varchar(16)', kind: 'string', capabilities: { writable: true, sortable: true, filters: [] } },
  { name: 'created_at', type: 'datetime', kind: 'string', capabilities: { writable: false, sortable: true, filters: [] } },
  { name: 'remark', type: 'varchar(255)', kind: 'string', capabilities: { writable: true, sortable: true, filters: [] } },
  { name: 'address', type: 'varchar(255)', kind: 'string', capabilities: { writable: true, sortable: true, filters: [] } },
]
const rows = [
  ['A001', '1,299.00', 'PAID', '2026-12-05 09:12:04', '—', '上海市浦东新区世纪大道 100 号 8 层 ' + '靠近地铁口 '.repeat(24)],
  ['A002', '1,320.00', 'PAID', '2026-12-05 09:13:22', '加急件', '北京市朝阳区建国路 88 号'],
  ['A003', '89.50', null, '2026-12-05 09:14:10', null, ''],
]
const capability = {
  source: 'query', id: 'cap', schema: 'app', table: 'orders', canEnable: true, canUpdate: true, canInsert: true, canDelete: true, reason: '',
  primaryKeys: ['order_no'], resultPrimaryKeys: ['order_no'], identityColumns: [], insertColumns: ['order_no', 'status', 'remark', 'address'], updateColumns: ['status', 'remark', 'address'],
  columns: columns.map(column => ({ resultColumn: column.name, sourceColumn: column.name, editable: ['status', 'remark', 'address'].includes(column.name) })),
}
const bridge = { mode: 'host', tables: () => [],
  catalog: async () => ({ columns: columns.map(column => ({ name: column.name, type: column.type, key: column.name === 'order_no' ? 'PRI' : undefined, nullable: column.name !== 'order_no' })), indexes: { values: [] } }),
  execute: async (_connection, sql) => {
    window.executeCount = (window.executeCount || 0) + 1
    const empty = String(sql || '').toLowerCase().includes('empty')
    return { columns: columns.map(column => column.name), rows: empty ? [] : rows.map(row => [...row]), elapsedMs: 1, truncated: false, paged: true, page: 0, columnMeta: columns }
  },
  maintenance: async (_connection, input) => {
    if (input.kind === 'capability') return capability
    if (input.kind === 'enable') return { enabled: true }
    if (input.kind === 'preview') return { id: 'preview', sql: 'SELECT preview', params: [] }
    if (input.kind === 'execute') return { status: 'success' }
    return {}
  }
}
const cache = new SchemaCache(bridge.catalog, { prewarmTableLimit: 0 })
const initialSql = new URLSearchParams(location.search).get('empty') ? 'SELECT empty FROM demo' : 'SELECT * FROM orders'
createRoot(document.getElementById('app')).render(<SqlWorkspaceTab bridge={bridge} connection={connection} schema="app" schemas={['app']} cache={cache} initialSql={initialSql} onSql={() => {}} onSavedExperience={() => {}} onSchemaChange={() => {}} onStatus={() => {}} />)
` }, bundle: true, format: 'esm', outdir, entryNames: 'fixture', assetNames: 'fixture' })
await writeFile(resolve(outdir, 'index.html'), '<html><head><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app" class="db-workbench"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
const browser = await launchBrowser({ headless: true })
const errors = [], checks = []
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 820 } })
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/`)
    await page.getByRole('button', { name: '运行', exact: true }).first().click()
    await page.locator('td[data-row="0"][data-col="0"]').waitFor()
    const switchGroup = page.locator('.db-query-result-foot .db-view-switch')
    await switchGroup.waitFor()
    const tableButton = switchGroup.getByRole('button', { name: '表格视图', exact: true })
    const verticalButton = switchGroup.getByRole('button', { name: '纵向视图', exact: true })
    assert.equal(await tableButton.getAttribute('aria-pressed'), 'true')
    assert.equal(await verticalButton.getAttribute('aria-pressed'), 'false')
    const pagerBox = await page.locator('.db-query-result-foot .db-pager-step').last().boundingBox()
    const switchBox = await switchGroup.boundingBox()
    assert.ok(pagerBox && switchBox && switchBox.x >= pagerBox.x + pagerBox.width, JSON.stringify({ pagerBox, switchBox }))
    const footBox = await page.locator('.db-query-result-foot').boundingBox()
    assert.ok(footBox && switchBox.x + switchBox.width <= footBox.x + footBox.width - 4, JSON.stringify({ footBox, switchBox }))
    assert.ok(switchBox.height <= footBox.height, JSON.stringify({ footBox, switchBox }))
    checks.push('view switch sits at the right end after pager and defaults to table')

    // 表格选中第 2 行 → 切纵向保留该行，行轨宽度/标题条/字段行高对齐设计稿。
    await page.screenshot({ path: resolve(outdir, 'table.png') })
    await page.locator('td[data-row="1"][data-col="1"]').click()
    await verticalButton.click()
    const vertical = page.locator('.db-vr')
    await vertical.waitFor()
    assert.equal(await verticalButton.getAttribute('aria-pressed'), 'true')
    assert.equal(await page.locator('.db-grid').count(), 0)
    assert.equal((await page.locator('.db-vr-head-row').innerText()).trim(), '行')
    assert.equal((await page.locator('.db-vr-head-meta').innerText()).trim(), '2 / 3')
    assert.equal(await page.locator('.db-vr-rail-item').count(), 3)
    assert.equal(await page.locator('.db-vr-rail-item.is-active').getAttribute('aria-label'), '选中第 2 行')
    const railBox = await page.locator('.db-vr-rail').boundingBox()
    const headBox = await page.locator('.db-vr-head').boundingBox()
    const firstRowBox = await page.locator('.db-vr-row').first().boundingBox()
    const firstLabelBox = await page.locator('.db-vr-label').first().boundingBox()
    assert.ok(Math.abs(railBox.width - 200) <= 1, JSON.stringify(railBox))
    assert.ok(Math.abs(headBox.height - 33) <= 1, JSON.stringify(headBox))
    assert.ok(firstRowBox.height >= 36, JSON.stringify(firstRowBox))
    assert.ok(Math.abs(firstLabelBox.width - 200) <= 1, JSON.stringify(firstLabelBox))
    assert.deepEqual(await page.locator('.db-vr-name').allInnerTexts(), ['order_no', 'amount', 'status', 'created_at', 'remark', 'address'])
    assert.deepEqual(await page.locator('.db-vr-type').allInnerTexts(), ['varchar(32)', 'decimal(12,2)', 'varchar(16)', 'datetime', 'varchar(255)', 'varchar(255)'])
    assert.equal((await page.locator('.db-vr-row[data-col="4"] .db-vr-value').innerText()).trim(), '加急件')
    await page.screenshot({ path: resolve(outdir, 'vertical.png') })
    checks.push('vertical view keeps selected row, shows 200px rail, 33px header, typed field rows')

    // 行轨切换行并同步字段；NULL/空串/长值换行。
    await page.locator('.db-vr-rail-item').nth(2).click()
    await page.waitForFunction(() => document.querySelector('.db-vr-rail-item.is-active')?.getAttribute('aria-label') === '选中第 3 行')
    assert.equal((await page.locator('.db-vr-row[data-col="2"] .db-vr-value').innerText()).trim(), 'NULL')
    assert.ok(await page.locator('.db-vr-row[data-col="2"] .db-vr-value').evaluate(node => node.classList.contains('is-null')))
    assert.equal((await page.locator('.db-vr-row[data-col="4"] .db-vr-value').innerText()).trim(), 'NULL')
    assert.equal((await page.locator('.db-vr-row[data-col="5"] .db-vr-value').innerText()).trim(), '""')
    await page.locator('.db-vr-rail-item').first().click()
    const longValue = page.locator('.db-vr-row[data-col="5"] .db-vr-value')
    const longBox = await longValue.boundingBox()
    const style = await longValue.evaluate(node => ({ wrap: getComputedStyle(node).whiteSpace, overflowWrap: getComputedStyle(node).overflowWrap }))
    assert.ok(longBox.height > 36, JSON.stringify(longBox))
    assert.equal(style.wrap, 'pre-wrap')
    checks.push('rail switches rows; NULL, empty string and long wrapped values render distinctly')

    // 只读字段双击给出原因，不进入编辑。
    await page.locator('.db-vr-row[data-col="0"] .db-vr-value').dblclick()
    await page.waitForFunction(() => document.querySelector('.db-query-result-hint')?.textContent?.includes('不可编辑'))
    assert.equal(await page.locator('.db-vr-editor').count(), 0)
    checks.push('locked field double click is blocked with visible reason')

    // 已有行双击编辑：输入框首帧有值，Enter 提交后改值高亮，切回表格同步。
    const statusValue = page.locator('.db-vr-row[data-col="2"] .db-vr-value')
    await statusValue.dblclick()
    const editor = page.locator('.db-vr-editor')
    await editor.waitFor()
    assert.equal(await editor.inputValue(), 'PAID')
    await editor.fill('SHIPPED')
    await editor.press('Enter')
    await editor.waitFor({ state: 'detached' })
    await page.waitForFunction(() => document.querySelector('.db-vr-row[data-col="2"] .db-vr-value')?.textContent?.trim() === 'SHIPPED')
    assert.ok(await page.locator('.db-vr-row[data-col="2"]').evaluate(node => node.classList.contains('is-changed')))
    await tableButton.click()
    await page.locator('.db-grid').waitFor()
    assert.equal((await page.locator('td[data-row="0"][data-col="2"]').innerText()).trim(), 'SHIPPED')
    assert.ok(await page.locator('td[data-row="0"][data-col="2"]').evaluate(node => node.classList.contains('is-cell-changed')))
    assert.ok(await page.locator('td[data-row="0"][data-col="2"]').evaluate(node => node.classList.contains('is-cell-selected')))
    checks.push('existing row edit commits on Enter, highlights as changed and syncs back to table')

    // 回纵向，草稿行优先在行轨最前，显示默认值并可编辑。
    await verticalButton.click()
    await page.locator('.db-vr').waitFor()
    assert.equal(await page.locator('.db-vr-rail-item.is-active').getAttribute('aria-label'), '选中第 1 行')
    await page.locator('.db-foot-edit-icon[data-db-action="row-add"]').click()
    await page.waitForFunction(() => document.querySelector('.db-vr-rail-item.is-active')?.getAttribute('aria-label') === '选中新增草稿行')
    assert.equal(await page.locator('.db-vr-head-meta').innerText(), '1 / 4')
    assert.equal(await page.locator('.db-vr-rail-item').first().locator('.db-draft-mark').count(), 1)
    const draftStatus = page.locator('.db-vr-row[data-col="2"] .db-vr-value')
    assert.equal((await draftStatus.innerText()).trim(), '默认值')
    assert.ok(await draftStatus.evaluate(node => node.classList.contains('is-unassigned')))
    await draftStatus.dblclick()
    const draftEditor = page.locator('.db-vr-editor')
    await draftEditor.waitFor()
    assert.equal(await draftEditor.inputValue(), '')
    await draftEditor.fill('NEW')
    await draftEditor.press('Enter')
    await page.waitForFunction(() => document.querySelector('.db-vr-row[data-col="2"] .db-vr-value')?.textContent?.trim() === 'NEW')
    assert.ok(await page.locator('.db-vr-row[data-col="2"]').evaluate(node => node.classList.contains('is-changed')))
    checks.push('draft row sits first on rail, shows default value and edits through draft chain')

    // 查找命中跨行：自动切到命中行并高亮字段；字段查找高亮字段标签。
    await page.locator('.db-query-result-foot [data-db-action="grid-search"]').click()
    const searchInput = page.locator('input[aria-label="在当前结果中查找"]')
    await searchInput.fill('加急件')
    await page.waitForFunction(() => document.querySelector('.db-grid-search-count')?.textContent === '1/1')
    await page.waitForFunction(() => document.querySelector('.db-vr-rail-item.is-active')?.getAttribute('aria-label') === '选中第 2 行')
    await page.waitForFunction(() => document.querySelector('.db-vr-row[data-col="4"]')?.classList.contains('is-match-current'))
    // 替换仍可用于纵向视图。
    await searchInput.fill('PAID')
    await page.waitForFunction(() => document.querySelector('.db-grid-search-count')?.textContent === '1/1')
    await page.locator('.db-grid-search-replace-toggle').click()
    await page.locator('input.db-grid-search-replace-input').fill('DONE')
    await page.getByRole('button', { name: '全部替换', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('.db-vr-row[data-col="2"] .db-vr-value')?.textContent?.trim() === 'DONE')
    assert.ok(await page.locator('.db-vr-row[data-col="2"]').evaluate(node => node.classList.contains('is-changed')))
    // 切到字段查找。
    await searchInput.fill('')
    await page.locator('button[aria-label="查找条件"]').click()
    await page.locator('.db-grid-search-menu label').filter({ hasText: '查找字段' }).click()
    const fieldInput = page.locator('input[aria-label="在当前结果中查找字段"]')
    await fieldInput.fill('rem')
    await page.waitForFunction(() => document.querySelector('.db-vr-label[data-vr-col="4"]')?.classList.contains('is-field-match'))
    checks.push('data find switches active row/highlights hit, vertical replace works, field find highlights label')
    await page.keyboard.press('Escape')
    // 底栏删除在纵向视图仍对当前行生效，行轨保留待删除标记。
    await page.locator('.db-vr-rail-item[aria-label="选中第 3 行"]').click()
    const deleteButton = page.locator('.db-foot-edit-icon[data-db-action="row-delete"]')
    assert.equal(await deleteButton.isEnabled(), true)
    await deleteButton.click()
    await page.waitForFunction(() => document.querySelector('.db-vr-rail-item.is-deleted')?.getAttribute('aria-label') === '选中第 3 行')
    assert.ok(await page.locator('.db-vr-row.is-deleted').count() > 0)
    await page.screenshot({ path: resolve(outdir, 'vertical-after.png') })
  } finally { await page.close() }

  const emptyPage = await browser.newPage({ viewport: { width: 1000, height: 700 } })
  emptyPage.on('pageerror', error => errors.push(error.message))
  try {
    await emptyPage.goto(`http://127.0.0.1:${server.address().port}/?empty=1`)
    await emptyPage.getByRole('button', { name: '运行', exact: true }).first().click()
    await emptyPage.locator('.db-grid-empty').waitFor()
    await emptyPage.locator('.db-query-result-foot .db-view-switch').getByRole('button', { name: '纵向视图', exact: true }).click()
    const empty = emptyPage.locator('.db-vr-empty')
    await empty.waitFor()
    assert.equal((await empty.locator('.db-info-note').innerText()).trim(), '没有返回行。')
    const before = await emptyPage.evaluate(() => window.executeCount)
    await empty.locator('.db-grid-empty-retry').click()
    await emptyPage.waitForFunction(count => window.executeCount > count, before)
    assert.equal(await emptyPage.locator('.db-vr-rail-item').count(), 0)
    checks.push('vertical empty state keeps retry and triggers a fresh run')
  } finally { await emptyPage.close() }

  assert.deepEqual(errors, [])
  checks.push('no page errors')
  console.log(JSON.stringify({ status: 'PASS', checks }, null, 2))
} finally {
  await browser.close()
  server.close()
}