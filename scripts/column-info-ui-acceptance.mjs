import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const outdir = resolve('artifacts/ui/column-info')
await mkdir(outdir, { recursive: true })
await build({
  stdin: {
    resolveDir: resolve('.'),
    loader: 'tsx',
    contents: `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { QueryResultGrid } from './src/client/query-result-grid.tsx'
import { QueryResultFrame } from './src/client/workspace/parts/layout/query-result-frame.tsx'
import './src/client/style.css'
const connection = { id: 'fixture', generation: 'g1', dialect: 'mysql', live: true }
const columns = ['order_no', 'amount', 'status']
const rows = [['A001', '1299.00', 'PAID'], ['A002', '1320.00', 'PAID']]
const fields = [
  { name: 'order_no', type: 'varchar(32)', comment: '订单号', nullable: false, key: 'PRI' },
  { name: 'amount', type: 'decimal(12,2)', comment: '订单金额', nullable: true },
  { name: 'status', type: 'varchar(16)', comment: '', nullable: false },
]
const cache = {
  subscribe: () => () => {},
  columnsSnapshot: () => ({ columns: fields }),
  tablesSnapshot: () => undefined,
  loadColumns: async () => {},
  loadTables: async () => {},
}
const result = {
  columns,
  rows,
  elapsedMs: 1,
  truncated: false,
  sqlSource: {
    dialect: 'mysql',
    columns: columns.map(column => ({ schema: 'app', table: 'orders', column })),
    singleTable: { schema: 'app', table: 'orders' },
  },
  columnMeta: [
    { name: 'order_no', type: 'varchar', kind: 'string', capabilities: { writable: false, sortable: true, filters: [] } },
    { name: 'amount', type: 'decimal', kind: 'number', precision: 12, scale: 2, capabilities: { writable: true, sortable: true, filters: [] } },
    { name: 'status', type: 'varchar', kind: 'string', capabilities: { writable: true, sortable: true, filters: [] } },
  ],
}
function Fixture() {
  return <div className="db-workbench" style={{ height: '100%' }}>
    <QueryResultFrame summary="column info fixture">
      <QueryResultGrid result={result} catalog={{ connection, cache }} readOnly primaryKeys={['order_no']} draftRows={[]} changed={{}}
        selected={undefined} editing={undefined} onSelect={() => {}} onRowSelect={() => {}} onEditStart={() => {}} onEditCancel={() => {}} onEditCommit={() => {}} />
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
await writeFile(resolve(outdir, 'index.html'), '<html><head><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
const browser = await launchBrowser({ headless: true })
const checks = [], pageErrors = []
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 640 } })
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  const th = page.locator('th[data-col="0"]')
  const card = page.locator('.db-column-info-card')
  const columnButton = th.locator('button.db-grid-column-select')
  const visible = () => card.waitFor({ state: 'visible', timeout: 1500 })
  const hidden = () => page.waitForFunction(() => !document.querySelector('.db-column-info-card'), null, { timeout: 1500 })

  await page.mouse.move(5, 5)
  await th.hover()
  await visible()
  assert.match(await card.textContent(), /列名order_no/)
  assert.match(await card.textContent(), /类型varchar\(32\)/)
  assert.match(await card.textContent(), /来源app\.orders\.order_no/)
  assert.match(await card.textContent(), /注释订单号/)
  assert.match(await card.textContent(), /属性主键 · 非空 · 只读/)
  checks.push('hovering a column header opens a compact card with name, type, source, comment and attributes')

  const box = await card.boundingBox()
  assert.ok(box)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(260)
  assert.equal(await card.count(), 1)
  const valueBox = await card.locator('.db-column-info-value').first().boundingBox()
  assert.ok(valueBox)
  await page.mouse.move(valueBox.x + 1, valueBox.y + valueBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(valueBox.x + valueBox.width - 1, valueBox.y + valueBox.height / 2, { steps: 4 })
  await page.mouse.up()
  const selected = await page.evaluate(() => window.getSelection()?.toString() || '')
  assert.match(selected, /order_no/)
  checks.push('pointer can move into the card without it closing, and card values are selectable for copying')

  await page.mouse.move(5, 5)
  await hidden()
  await th.hover()
  await visible()
  await columnButton.click()
  await hidden()
  await page.waitForTimeout(260)
  assert.equal(await card.count(), 0)
  await page.mouse.move(5, 5)
  await th.hover()
  await visible()
  checks.push('clicking the column header hides the card and suppresses it until the pointer leaves and re-enters')

  await page.mouse.move(5, 5)
  await hidden()
  await columnButton.focus()
  await visible()
  await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
  await page.mouse.move(5, 5)
  await hidden()
  checks.push('keyboard focus opens the card and blur closes it')
} finally {
  await browser.close()
  await server.close()
}

console.log(JSON.stringify({ status: 'PASS', evidence: 'actual QueryResultGrid column headers with real pointer and keyboard input', checks, pageErrors }))
assert.deepEqual(pageErrors, [])