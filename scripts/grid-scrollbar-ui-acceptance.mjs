import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const outdir = resolve('artifacts/ui/grid-scrollbar')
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
const COLS = Array.from({ length: 8 }, (_, c) => 'field_' + c)
const makeRows = n => Array.from({ length: n }, (_, r) => COLS.map((_, c) => 'row ' + r + ' col ' + c + ' long value text ' + 'x'.repeat(30)))
const emptyCache = { subscribe: () => () => {}, columnsSnapshot: () => undefined, tablesSnapshot: () => undefined, loadColumns: async () => {}, loadTables: async () => {} }
const connection = { id: 'fixture', generation: 'g1', dialect: 'mysql', live: true }
function Fixture() {
  const [result, setResult] = useState({ columns: COLS, rows: makeRows(80), elapsedMs: 4, truncated: false })
  const [selected, setSelected] = useState()
  const [editing, setEditing] = useState()
  window.setRows = n => setResult(old => ({ ...old, rows: makeRows(n) }))
  window.setColumns = n => {
    const columns = COLS.slice(0, n)
    setResult({ columns, rows: makeRows(80).map(row => row.slice(0, n)), elapsedMs: 4, truncated: false })
  }
  return <div className="db-workbench" style={{ height: '100%' }}>
    <QueryResultFrame summary="scrollbar fixture">
      <QueryResultGrid result={result} catalog={{ connection, cache: emptyCache }} readOnly primaryKeys={['field_0']} draftRows={[]} changed={{}}
        selected={selected} editing={editing} onSelect={setSelected} onRowSelect={row => setSelected({ row, col: 0 })}
        onEditStart={setEditing} onEditCancel={() => setEditing(undefined)} onEditCommit={() => {}} />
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
await writeFile(resolve(outdir, 'index.html'), '<html><head><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}#app>.db-workbench{max-width:900px;margin:auto}.db-query-result-frame{flex:1;min-height:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
let browser
const checks = [], pageErrors = []
const thumbState = (page, selector) => page.locator(selector).evaluate(node => {
  const style = getComputedStyle(node)
  return { width: style.width, height: style.height, visible: node.classList.contains('is-visible'), active: node.classList.contains('is-active'), transform: node.style.transform }
})
try {
  browser = await launchBrowser({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  const scroller = page.locator('.db-grid-scroll')
  const vThumb = '.db-grid-sb-thumb-v'
  const hThumb = '.db-grid-sb-thumb-h'
  await page.locator(`${vThumb}.is-visible`).waitFor()
  await page.locator(`${hThumb}.is-visible`).waitFor()

  // 1) 原生滚动条已隐藏（不占布局），双轴 thumb 出现且尺寸/位置符合规格
  const geo = await page.evaluate(() => {
    const s = document.querySelector('.db-grid-scroll')
    const v = document.querySelector('.db-grid-sb-thumb-v').getBoundingClientRect()
    const h = document.querySelector('.db-grid-sb-thumb-h').getBoundingClientRect()
    const sr = s.getBoundingClientRect()
    return {
      nativeGutter: s.offsetWidth - s.clientWidth,
      clientHeight: s.clientHeight, scrollHeight: s.scrollHeight, clientWidth: s.clientWidth, scrollWidth: s.scrollWidth,
      vWidth: v.width, vHeight: v.height, hWidth: h.width, hHeight: h.height,
      rightGap: Math.round(sr.right - v.right), bottomGap: Math.round(sr.bottom - h.bottom),
    }
  })
  assert.equal(geo.nativeGutter, 0)
  assert.ok(geo.scrollHeight > geo.clientHeight && geo.scrollWidth > geo.clientWidth)
  const expectedV = Math.min(geo.clientHeight - 4, Math.max(24, Math.round(geo.clientHeight * geo.clientHeight / geo.scrollHeight)))
  assert.ok(Math.abs(geo.vHeight - expectedV) <= 1, `v thumb height ${geo.vHeight} vs ${expectedV}`)
  assert.ok(geo.vHeight >= 24 && geo.hWidth >= 24)
  assert.equal(geo.vWidth, 6)
  assert.equal(geo.hHeight, 6)
  assert.ok(Math.abs(geo.rightGap - 2) <= 1 && Math.abs(geo.bottomGap - 2) <= 1)
  checks.push('dual-axis overlay thumbs shown at 6px with proportional length, 2px edge inset, native scrollbar hidden')

  const sr = await scroller.boundingBox()
  // 2) 右缘 14px 热区悬停：纵 thumb 6→10px；移开回落 6px
  await page.mouse.move(sr.x + sr.width - 6, sr.y + sr.height / 2)
  await page.waitForTimeout(250)
  assert.equal((await thumbState(page, vThumb)).width, '10px')
  assert.equal((await thumbState(page, vThumb)).active, true)
  await page.mouse.move(sr.x + sr.width / 2, sr.y + sr.height / 2)
  await page.waitForTimeout(250)
  assert.equal((await thumbState(page, vThumb)).width, '6px')
  assert.equal((await thumbState(page, vThumb)).active, false)
  // 指针从网格外直接落到 thumb 上：事件从 thumb 冒泡，同样要激活
  const vb0 = await page.locator(vThumb).boundingBox()
  await page.mouse.move(sr.x + sr.width + 80, vb0.y + vb0.height / 2)
  await page.waitForTimeout(150)
  assert.equal((await thumbState(page, vThumb)).active, false)
  await page.mouse.move(vb0.x + vb0.width / 2, vb0.y + vb0.height / 2)
  await page.waitForTimeout(250)
  assert.equal((await thumbState(page, vThumb)).width, '10px')
  await page.mouse.move(sr.x + sr.width / 2, sr.y + sr.height / 2)
  await page.waitForTimeout(250)
  // 下缘热区悬停：横 thumb 6→10px
  await page.mouse.move(sr.x + sr.width / 2, sr.y + sr.height - 6)
  await page.waitForTimeout(250)
  assert.equal((await thumbState(page, hThumb)).height, '10px')
  await page.mouse.move(sr.x + sr.width / 2, sr.y + sr.height / 2)
  await page.waitForTimeout(250)
  assert.equal((await thumbState(page, hThumb)).height, '6px')
  checks.push('edge hot zone hover grows vertical/horizontal thumb 6px→10px and falls back on leave')

  // 3) 拖动纵 thumb：scrollTop 增加、选区不变、未误起框选、松手后无残留拖拽态
  await page.locator('td[data-row="0"][data-col="1"]').click()
  assert.equal(await page.locator('td.is-cell-selected').count(), 1)
  const beforeTop = await scroller.evaluate(node => node.scrollTop)
  const vb = await page.locator(vThumb).boundingBox()
  await page.mouse.move(vb.x + vb.width / 2, vb.y + vb.height / 2)
  await page.mouse.down()
  await page.mouse.move(vb.x + vb.width / 2, vb.y + vb.height / 2 + 60, { steps: 6 })
  await page.mouse.up()
  const afterTop = await scroller.evaluate(node => node.scrollTop)
  assert.ok(afterTop > beforeTop + 20, `scrollTop ${beforeTop}→${afterTop}`)
  assert.equal(await page.locator('.db-grid-copy.is-drag-selecting').count(), 0)
  assert.equal(await page.locator('td.is-cell-range').count(), 0)
  assert.equal(await page.locator('td.is-cell-selected').count(), 1)
  assert.equal(await page.locator('.db-grid-scrollbars.is-dragging').count(), 0)
  checks.push('vertical thumb drag scrolls the grid without starting a cell selection')

  // 4) 拖动横 thumb：scrollLeft 增加
  const beforeLeft = await scroller.evaluate(node => node.scrollLeft)
  const hb = await page.locator(hThumb).boundingBox()
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
  await page.mouse.down()
  await page.mouse.move(hb.x + hb.width / 2 + 80, hb.y + hb.height / 2, { steps: 6 })
  await page.mouse.up()
  const afterLeft = await scroller.evaluate(node => node.scrollLeft)
  assert.ok(afterLeft > beforeLeft + 20, `scrollLeft ${beforeLeft}→${afterLeft}`)
  checks.push('horizontal thumb drag scrolls the grid horizontally')

  // 5) 滚动后 600ms 内 thumb 保持加粗，超时回落
  await page.mouse.move(sr.x + sr.width / 2, sr.y + sr.height / 2)
  await page.waitForTimeout(250)
  await scroller.evaluate(node => { node.scrollTop = node.scrollTop + 60 })
  await page.waitForTimeout(80)
  assert.equal((await thumbState(page, vThumb)).active, true)
  await page.waitForTimeout(750)
  assert.equal((await thumbState(page, vThumb)).active, false)
  const thumbAfterScroll = await thumbState(page, vThumb)
  assert.ok(thumbAfterScroll.transform && thumbAfterScroll.transform !== 'translateY(2px)')
  checks.push('scroll flashes thumb active for 600ms and thumb position follows scrollTop')

  // 6) 结果替换：行变少纵 thumb 消失、恢复后重现；列变少横 thumb 消失、恢复后重现
  await page.evaluate(() => window.setRows(5))
  await page.waitForFunction(() => !document.querySelector('.db-grid-sb-thumb-v').classList.contains('is-visible'))
  assert.equal((await thumbState(page, hThumb)).visible, true)
  await page.evaluate(() => window.setRows(80))
  await page.waitForFunction(() => document.querySelector('.db-grid-sb-thumb-v').classList.contains('is-visible'))
  await page.evaluate(() => window.setColumns(2))
  await page.waitForFunction(() => !document.querySelector('.db-grid-sb-thumb-h').classList.contains('is-visible'))
  await page.evaluate(() => window.setColumns(8))
  await page.waitForFunction(() => document.querySelector('.db-grid-sb-thumb-h').classList.contains('is-visible'))
  checks.push('thumbs hide/show when the result changes rows or columns')

  assert.deepEqual(pageErrors, [])
  const report = { status: 'PASS', evidence: 'actual QueryResultGrid overlay scrollbars with real pointer drag and hover', checks, pageErrors }
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)) }