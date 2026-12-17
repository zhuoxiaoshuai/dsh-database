import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const outdir = resolve('artifacts/ui/grid-search-fields')
await mkdir(outdir, { recursive: true })
await build({
  stdin: {
    resolveDir: resolve('.'),
    loader: 'tsx',
    contents: `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryResultGrid } from './src/client/query-result-grid.tsx'
import { QueryResultFrame } from './src/client/workspace/parts/layout/query-result-frame.tsx'
import './src/client/style.css'
const COLS = Array.from({ length: 20 }, (_, c) => 'col_' + String(c + 1).padStart(2, '0'))
const rows = Array.from({ length: 30 }, (_, r) => COLS.map((_, c) => 'r' + r + 'c' + c))
const emptyCache = { subscribe: () => () => {}, columnsSnapshot: () => undefined, tablesSnapshot: () => undefined, loadColumns: async () => {}, loadTables: async () => {} }
const connection = { id: 'fixture', generation: 'g1', dialect: 'mysql', live: true }
function Fixture() {
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState()
  const [editing, setEditing] = useState()
  return <div className="db-workbench" style={{ height: '100%' }}>
    <QueryResultFrame summary="search fields fixture">
      <QueryResultGrid result={{ columns: COLS, rows, elapsedMs: 1, truncated: false }} catalog={{ connection, cache: emptyCache }} readOnly primaryKeys={['col_01']} draftRows={[]} changed={{}}
        selected={selected} editing={editing} onSelect={setSelected} onRowSelect={row => setSelected({ row, col: 0 })}
        onEditStart={setEditing} onEditCancel={() => setEditing(undefined)} onEditCommit={() => {}}
        searchOpen={open} onSearchOpenChange={setOpen} />
    </QueryResultFrame>
  </div>
}
createRoot(document.getElementById('app')).render(<Fixture />)
`,
  },
  bundle: true,
  format: 'esm',
  outdir,
  entryNames: 'fixture',
  assetNames: 'fixture',
})
await writeFile(resolve(outdir, 'index.html'), '<html><head><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}#app>.db-workbench{max-width:900px;height:100%;margin:auto}.db-query-result-frame{flex:1;min-height:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
let browser
const checks = [], pageErrors = []
try {
  browser = await launchBrowser({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  const input = page.locator('input.db-grid-search-input')
  const list = page.locator('.db-grid-search-fields')
  const items = page.locator('.db-grid-search-fields-item')
  const selected = page.locator('.db-grid-search-fields-item[aria-selected="true"]')
  const scopeButton = page.locator('button[aria-label="查找条件"]')
  const openMenu = scopeButton
  const pickScope = text => page.locator('.db-grid-search-menu label').filter({ hasText: text }).click()
  const focused = () => page.waitForFunction(() => document.activeElement === document.querySelector('input.db-grid-search-input'))

  await page.locator('.db-grid-find-entry').click()
  await input.waitFor()
  await focused()

  // 1) 切到“查找字段”：候选立即弹出、焦点回输入框（不依赖一次 onFocus）
  await openMenu.click()
  await pickScope('查找字段')
  await list.waitFor({ state: 'visible', timeout: 1000 })
  assert.equal(await input.getAttribute('aria-expanded'), 'true')
  await focused()
  assert.equal(await items.count(), 20)
  await input.click() // 点输入框（候选内）只收条件菜单，不影响候选
  assert.equal(await page.locator('.db-grid-search-menu').count(), 0)
  await list.waitFor({ state: 'visible' })
  checks.push('switching scope to 查找字段 opens candidates immediately and keeps focus in the input')

  // 2) 选中字段后再输入：候选重新打开并按新输入过滤（无匹配显示空态）
  await items.filter({ hasText: 'col_01' }).first().click()
  await list.waitFor({ state: 'detached' })
  assert.equal(await input.inputValue(), 'col_01')
  await focused()
  await input.pressSequentially('x')
  await list.waitFor({ state: 'visible', timeout: 1000 })
  assert.equal(await page.locator('.db-grid-search-fields-empty').textContent(), '无匹配字段')
  assert.equal(await items.count(), 0)
  await input.press('Backspace')
  await page.waitForFunction(() => document.querySelectorAll('.db-grid-search-fields-item').length === 1)
  assert.equal(await items.first().textContent(), 'col_01')
  await input.selectText()
  await input.press('Backspace')
  await page.waitForFunction(() => document.querySelectorAll('.db-grid-search-fields-item').length === 20)
  checks.push('after picking a field, typing again reopens candidates and filters by the new query (empty state included)')

  // 3) Esc 只收候选不关整条；↓ 重新打开（不动高亮）；连按到第 12 项时该项滚入候选可视区
  await page.mouse.move(20, 20) // 指针停到候选列表外，避免悬停覆盖键盘高亮
  await input.focus()
  await input.press('Escape')
  await list.waitFor({ state: 'detached' })
  assert.equal(await page.locator('.db-grid-search-popover').count(), 1)
  await input.press('ArrowDown')
  await list.waitFor({ state: 'visible', timeout: 1000 })
  assert.equal(await selected.textContent(), 'col_01')
  for (let step = 0; step < 11; step++) await input.press('ArrowDown')
  assert.equal(await selected.textContent(), 'col_12')
  const seen = await list.evaluate(node => {
    const item = node.querySelector('[aria-selected="true"]')
    const listRect = node.getBoundingClientRect(), itemRect = item.getBoundingClientRect()
    return { scrollTop: node.scrollTop, inView: itemRect.top >= listRect.top - 0.5 && itemRect.bottom <= listRect.bottom + 0.5 }
  })
  assert.equal(seen.inView, true)
  assert.ok(seen.scrollTop > 0)
  checks.push('Esc/↓ toggles candidates; jumping to the 12th field scrolls the highlighted option into the candidate viewport')

  // 4) Esc 收候选后 ↓ 重开保持高亮；点候选外关闭（条件按钮）后点输入框重开
  await input.press('Escape')
  await list.waitFor({ state: 'detached' })
  await input.press('ArrowDown')
  await list.waitFor({ state: 'visible', timeout: 1000 })
  assert.equal(await selected.textContent(), 'col_12')
  await openMenu.click() // pointerdown 落在候选外：收候选 + 开条件菜单
  await list.waitFor({ state: 'detached' })
  assert.equal(await page.locator('.db-grid-search-popover').count(), 1)
  await openMenu.click() // 收起条件菜单
  assert.equal(await page.locator('.db-grid-search-menu').count(), 0)
  await input.click()
  await list.waitFor({ state: 'visible', timeout: 1000 })
  await focused()
  checks.push('Esc or an outside click closes candidates; ↓ or clicking the input reopens them without resetting the highlight')

  // 5) 切回“查找数据”永不弹候选；带着现有输入切回“查找字段”立即弹出并聚焦输入框
  await openMenu.click()
  await pickScope('查找数据')
  await list.waitFor({ state: 'detached' })
  assert.equal(await input.getAttribute('aria-expanded'), null)
  await input.click()
  await input.pressSequentially('col')
  assert.equal(await list.count(), 0)
  assert.equal(await input.inputValue(), 'col')
  await openMenu.click()
  await pickScope('查找字段')
  await list.waitFor({ state: 'visible', timeout: 1000 })
  await focused()
  assert.equal(await items.count(), 20)
  checks.push('查找数据 never opens candidates; switching back to 查找字段 opens them at once and focuses the input')

  assert.deepEqual(pageErrors, [])
  const report = { status: 'PASS', evidence: 'actual QueryResultGrid search bar with real keyboard and pointer input', checks, pageErrors }
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)) }