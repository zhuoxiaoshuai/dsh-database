/**
 * 结果列置顶 UI 验收：真实 QueryResultGrid + 真实浏览器。
 * 覆盖：右键置顶 / 取消置顶 / 列头图标取消 / 同语句重跑保持 / 换语句重置 / 跨置顶边界复制列序 / 重名列禁用。
 * 入口：node scripts/grid-column-pin-ui-acceptance.mjs
 */
import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const outdir = resolve('artifacts/ui/grid-column-pin')
await mkdir(outdir, { recursive: true })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
import React, { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryResultGrid } from './src/client/query-result-grid.tsx'
import { QueryResultFrame } from './src/client/workspace/parts/layout/query-result-frame.tsx'
import './src/client/style.css'
const connection = { id: 'fixture', generation: 'g1', dialect: 'mysql', live: true }
const cache = { subscribe: () => () => {}, columnsSnapshot: () => undefined, tablesSnapshot: () => undefined, loadColumns: async () => {}, loadTables: async () => {} }
window.copied = ''
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.copied = text } } })
function Fixture() {
  const dup = new URLSearchParams(location.search).get('dup') === '1'
  const views = useRef(new Map())
  const [result, setResult] = useState(dup
    ? { columns: ['id', 'id', 'extra'], rows: [['1', '2', 'x']], elapsedMs: 1, truncated: false }
    : { columns: ['id', 'note', 'extra'], rows: [['1', "a'b", 'x'], ['2', '', 'y']], elapsedMs: 1, truncated: false })
  const [selected, setSelected] = useState()
  // 模拟「又执行了一条语句」：只换列清单（网格不知道语句文本），数据行保持原样够断言用。
  window.setResult = columns => setResult(old => ({ ...old, columns }))
  window.rerun = () => setResult(old => ({ ...old, rows: old.rows.map(row => [...row]) }))
  window.views = () => JSON.stringify([...views.current.entries()])
  return <div className="db-workbench">
    <QueryResultFrame summary="controlled fixture">
      <QueryResultGrid result={result} catalog={{ connection, cache }} readOnly primaryKeys={['id']} changed={{}} draftRows={[]}
        columnViews={views.current}
        selected={selected} onSelect={setSelected} onRowSelect={row => setSelected({ row, col: 0 })}
        onEditStart={() => {}} onEditCancel={() => {}} onEditCommit={() => {}}
      />
    </QueryResultFrame>
  </div>
}
createRoot(document.getElementById('app')).render(<Fixture />)
` }, bundle: true, format: 'esm', outdir, entryNames: 'fixture', assetNames: 'fixture' })
await writeFile(resolve(outdir, 'index.html'), '<html><head><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}#app>.db-workbench{max-width:900px;margin:auto}.db-query-result-frame{flex:1;min-height:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
let browser
const checks = [], pageErrors = []
try {
  browser = await launchBrowser({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/`)

  const header = name => page.getByRole('button', { name: '选中列 ' + name, exact: true })
  // 表头实际渲染顺序（原始列下标）。
  const order = () => page.locator('thead th[data-col]').evaluateAll(nodes => nodes.map(node => Number(node.dataset.col)))
  const pinIcons = () => page.locator('thead .db-grid-column-pin').count()
  const copyKey = async () => { await page.locator('.db-grid-scroll').press('Control+c'); return page.evaluate(() => window.copied) }
  const menuItem = name => page.getByRole('menuitem', { name, exact: true })
  const openHeaderMenu = async name => { await header(name).click({ button: 'right' }); await menuItem('复制字段名').waitFor({ state: 'visible' }) }

  assert.deepEqual(await order(), [0, 1, 2], '初始应按结果原顺序渲染')
  checks.push('baseline: columns render in result order, no pin icon, no column menu')

  // 1. 右键置顶：note 移到最前，其余保持原顺序，列头出现置顶图标。
  await openHeaderMenu('note')
  await menuItem('置顶列').click()
  await page.waitForFunction(() => document.querySelectorAll('thead .db-grid-column-pin').length === 1)
  assert.deepEqual(await order(), [1, 0, 2], '置顶后显示顺序应为 note,id,extra')
  checks.push('right-click pin moves the column to the front and shows the pin marker')

  // 2. 再执行一次（新结果对象，列清单相同）：顺序保持——置顶不依赖 Result 身份，也不依赖语句文本。
  await page.evaluate(() => window.rerun())
  await page.waitForTimeout(50)
  assert.deepEqual(await order(), [1, 0, 2], '同列清单重跑应保持置顶顺序')
  assert.equal(await pinIcons(), 1, '重跑后置顶标记应仍在')
  checks.push('re-running with the same column list keeps the pinned order (conditions do not matter)')

  // 3. 列清单变了（换字段/换表）：回到原顺序；切回原列清单恢复该清单的置顶。
  await page.evaluate(() => window.setResult(['id', 'total']))
  await page.waitForFunction(() => document.querySelectorAll('thead .db-grid-column-pin').length === 0)
  assert.deepEqual(await order(), [0, 1], '列清单变化应回到原顺序')
  await page.evaluate(() => window.setResult(['id', 'note', 'extra']))
  await page.waitForFunction(() => document.querySelectorAll('thead .db-grid-column-pin').length === 1)
  assert.deepEqual(await order(), [1, 0, 2], '切回原列清单应恢复该清单的置顶')
  checks.push('a different column list is a separate view: it resets, and switching back restores')

  // 4. 跨置顶边界框选 + 复制：列序必须跟随视觉顺序（note, id），不能回落到下标顺序。
  const drag = async (from, to) => {
    const a = await from.boundingBox(), b = await to.boundingBox()
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
    await page.mouse.down()
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 10 })
    await page.mouse.up()
  }
  await drag(header('note'), header('id'))
  assert.deepEqual(await page.locator('th.is-column-selected').evaluateAll(nodes => nodes.map(node => Number(node.dataset.col))), [1, 0], '列头拖选应按显示顺序取列')
  await header('note').click()
  await header('id').click({ modifiers: ['Shift'] })
  assert.deepEqual(await page.locator('th.is-column-selected').evaluateAll(nodes => nodes.map(node => Number(node.dataset.col))), [1, 0])
  const copied = await copyKey()
  assert.equal(copied.split('\n')[0], "a'b\t1", '复制首行应为 note,id 的值顺序')
  assert.equal(copied.split('\n')[1], '""\t2', '第二行同样按 note,id 输出')
  checks.push('range selection across the pin boundary copies in displayed column order')

  // 5. 列头图标点一下取消置顶：列回到原位置。
  await page.locator('thead .db-grid-column-pin').click()
  await page.waitForFunction(() => document.querySelectorAll('thead .db-grid-column-pin').length === 0)
  assert.deepEqual(await order(), [0, 1, 2], '点图标取消置顶应恢复原顺序')
  checks.push('clicking the header pin marker unpins the column')

  // 6. 右键取消置顶 + 恢复默认列顺序。先单击列头把选区收回单列，菜单项才是「置顶列」而不是「置顶 N 列」。
  await header('note').click()
  await openHeaderMenu('note')
  const headerMenuTokens = await page.locator('.db-grid-copy-menu').evaluate(menu => [...menu.querySelectorAll('button[role=menuitem], [role=separator]')].map(item => item.getAttribute('role') === 'separator' ? '|' : (item.textContent || '').replace(/\s+/g, ' ').trim()))
  assert.deepEqual(headerMenuTokens, ['复制', '复制字段名', '|', '制表符分隔', '逗号分隔', '|', '置顶列'], '列头右键菜单应把列操作放在分隔符菜单之后')
  await menuItem('置顶列').click()
  await page.waitForFunction(() => document.querySelectorAll('thead .db-grid-column-pin').length === 1)
  await openHeaderMenu('note')
  assert.equal(await menuItem('取消置顶').count(), 1, '已置顶的列应提供「取消置顶」')
  assert.equal(await menuItem('恢复默认列顺序').count(), 1, '存在置顶时应提供「恢复默认列顺序」')
  await menuItem('取消置顶').click()
  await page.waitForFunction(() => document.querySelectorAll('thead .db-grid-column-pin').length === 0)
  assert.deepEqual(await order(), [0, 1, 2])
  checks.push('right-click unpin and restore-default entries work')

  // 7. 重名列：按名解析会取错列，置顶入口整体禁用并给出原因。
  const dupPage = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  dupPage.on('pageerror', error => pageErrors.push(error.message))
  await dupPage.goto(`http://127.0.0.1:${server.address().port}/?dup=1`)
  await dupPage.getByRole('button', { name: '选中列 id', exact: true }).first().click({ button: 'right' })
  const dupItem = dupPage.getByRole('menuitem', { name: /置顶列/ })
  await dupItem.waitFor({ state: 'visible' })
  assert.equal(await dupItem.isDisabled(), true, '重名列应禁用置顶')
  assert.match(await dupItem.innerText(), /列名重复/, '禁用态应写明原因')
  checks.push('duplicate column names disable the pin entry with a visible reason')

  const status = pageErrors.length ? 'FAIL' : 'PASS'
  console.log(JSON.stringify({ status, evidence: 'real QueryResultGrid in Chromium with a tab-scoped map keyed by the result column list', checks, pageErrors }))
  if (status === 'FAIL') process.exitCode = 1
} finally {
  await browser?.close()
  server.close()
}
