import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

// 对象列表列宽拖拽回归：首列宽度上限、数值列不裁切、宽屏拖拽位移不被摊薄、丢失 pointerup 后停止跟随、分栏拖拽不受影响。
const outdir = resolve('artifacts/ui/object-columns')
await mkdir(outdir, { recursive: true })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { SchemaCache } from './src/client/schema/schema-cache.ts'
import { ObjectHome } from './src/client/object-home.tsx'
import './src/client/style.css'
const width = Number(new URLSearchParams(location.search).get('w') || 575)
const objects = [
  { name: 't_order_detail_snapshot_202401', kind: 'TABLE', comment: '订单明细快照', dataBytes: 1024 * 1024, engine: 'InnoDB', estimatedRows: 1280000, autoIncrement: 1280000, updatedAt: '2026-11-07T08:09:10Z' },
  { name: 'sys_user_login_audit_log', kind: 'TABLE', comment: '登录审计', dataBytes: 2048, engine: 'InnoDB', estimatedRows: 42, updatedAt: '2026-11-06T08:09:10Z' },
]
const cache = new SchemaCache(async () => ({ items: [] }))
const connection = { id: 'fixture', generation: 'g1', name: 'fixture', dialect: 'mysql', environment: 'sit', database: 'app', live: true, health: 'ready' }
const bridge = {}
createRoot(document.getElementById('app')).render(
  <div className="db-workbench db-scheme-light" data-instance="main" style={{ width, height: 640, display: 'flex', flexDirection: 'column' }}>
    <ObjectHome schema="app" folder="table" objects={objects} busy={false} highlight="" connection={connection} bridge={bridge} cache={cache} onHighlight={() => {}} onOpen={() => {}}/>
  </div>,
)
` }, bundle: true, format: 'esm', outdir, entryNames: 'fixture', assetNames: 'fixture' })
await writeFile(resolve(outdir, 'index.html'), '<html><head><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
const checks = [], pageErrors = [], browser = await launchBrowser({ headless: true })
// 设计基线快照：与 object-home.tsx 的 OBJECT_COLUMNS 对应，改列宽设计时需同步更新。
const DEFAULTS = [180, 96, 136, 80, 72, 80, 140]
const widthList = page => page.evaluate(() => [...document.querySelectorAll('.db-object-list thead th')].map(th => Math.round(th.getBoundingClientRect().width)))
const dragHandle = async (page, index, delta) => {
  const box = await page.locator('.db-object-column-resizer').nth(index).boundingBox()
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + delta, y, { steps: 10 })
  await page.mouse.up()
}
const open = async width => {
  const page = await browser.newPage({ viewport: { width: width + 40, height: 800 } })
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/?w=${width}`)
  await page.locator('.db-object-list tbody tr').first().waitFor()
  return page
}
try {
  // 575：默认列宽、数值列完整显示、未裁切时不挂 title
  const narrow = await open(575)
  assert.deepEqual(await widthList(narrow), DEFAULTS)
  const numeric = await narrow.evaluate(() => [...document.querySelectorAll('.db-object-list tbody tr')[0].children].map(td => ({ text: td.textContent, clipped: td.scrollWidth > td.clientWidth, title: td.getAttribute('title') })))
  assert.equal(numeric[5].text, '1280000')
  assert.equal(numeric[5].clipped, false)
  assert.equal(numeric[5].title, null)
  assert.equal(numeric[1].text, '1280000')
  assert.equal(numeric[1].clipped, false)
  assert.equal(numeric[1].title, null)
  // 修改日期是 18 字符的本地化日期，128px 会裁掉 4px；默认列宽必须容得下完整文本。
  assert.equal(numeric[2].clipped, false, `修改日期被裁切：${numeric[2].text}`)
  checks.push('575: default column widths, 1280000 fully visible in 行/自动递增值, updatedAt not clipped, no title when not clipped')
  // 两行页头：第一行 42 + 第二行 40，标题 15px，表头紧贴页头，且不产生横向溢出。
  const head = await narrow.evaluate(() => {
    const box = document.querySelector('.db-object-list-head')
    const rect = box.getBoundingClientRect()
    const th = document.querySelector('.db-object-list thead th').getBoundingClientRect()
    return {
      height: Math.round(rect.height),
      rowHeights: [...box.querySelectorAll('.db-object-list-head-row')].map(row => Math.round(row.getBoundingClientRect().height)),
      titleSize: getComputedStyle(box.querySelector('.db-resource-heading h3')).fontSize,
      overflow: box.scrollWidth - box.clientWidth,
      gapToHeader: Math.round(th.top - rect.bottom),
      rowHeight: Math.round(document.querySelector('.db-object-list tbody tr').getBoundingClientRect().height),
    }
  })
  assert.equal(head.height, 82, `页头应为 42 + 40 两行共 82px，实际 ${head.height}`)
  assert.deepEqual(head.rowHeights, [42, 40], `页头两行高度应为 42/40，实际 ${head.rowHeights.join('/')}`)
  assert.equal(head.titleSize, '15px', `页头标题应为 15px，实际 ${head.titleSize}`)
  assert.equal(head.overflow, 0, `页头横向溢出 ${head.overflow}px`)
  assert.equal(head.rowHeight, 30, `数据行高应为 30px（与虚拟滚动步长一致），实际 ${head.rowHeight}`)
  assert.ok(Math.abs(head.gapToHeader) <= 1, `表头应紧贴页头，实际间距 ${head.gapToHeader}`)
  checks.push(`575: page head is two rows 42+40 (title 15px), row height 30, no horizontal overflow, table header flush under it`)
  await narrow.close()

  // 1400 / 1920：拖 60px 实际位移≈60，其余列不动
  for (const [width, index, label] of [[1400, 0, '名称'], [1920, 2, '修改日期']]) {
    const page = await open(width)
    assert.deepEqual(await widthList(page), DEFAULTS)
    await dragHandle(page, index, 60)
    const after = await widthList(page)
    assert.ok(Math.abs(after[index] - (DEFAULTS[index] + 60)) <= 2, `${width}: ${label} 列位移应≈60，实际 ${after[index] - DEFAULTS[index]}`)
    assert.deepEqual(after.filter((_, at) => at !== index), DEFAULTS.filter((_, at) => at !== index))
    checks.push(`${width}: drag ${label} +60 -> actual +${after[index] - DEFAULTS[index]}, other columns unchanged`)
    await page.close()
  }

  // 窗口外松开指针后回到窗口内移动：列宽不再跟随
  const lost = await open(1400)
  const handle = await lost.locator('.db-object-column-resizer').first().boundingBox()
  await lost.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
  await lost.mouse.down()
  await lost.mouse.move(handle.x + handle.width / 2 + 20, handle.y + handle.height / 2, { steps: 6 })
  assert.equal((await widthList(lost))[0], DEFAULTS[0] + 20)
  await lost.evaluate(() => window.dispatchEvent(new PointerEvent('pointermove', { clientX: 1200, clientY: 20, buttons: 0, bubbles: true })))
  await lost.mouse.move(handle.x + handle.width / 2 + 120, handle.y + handle.height / 2, { steps: 6 })
  assert.equal((await widthList(lost))[0], DEFAULTS[0] + 20)
  await lost.mouse.up()
  // pointercancel 同样立即收尾
  const cancelHandle = await lost.locator('.db-object-column-resizer').nth(3).boundingBox()
  await lost.mouse.move(cancelHandle.x + cancelHandle.width / 2, cancelHandle.y + cancelHandle.height / 2)
  await lost.mouse.down()
  await lost.mouse.move(cancelHandle.x + cancelHandle.width / 2 + 16, cancelHandle.y + cancelHandle.height / 2, { steps: 6 })
  assert.equal((await widthList(lost))[3], DEFAULTS[3] + 16)
  await lost.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true })))
  await lost.mouse.move(cancelHandle.x + cancelHandle.width / 2 + 120, cancelHandle.y + cancelHandle.height / 2, { steps: 6 })
  assert.equal((await widthList(lost))[3], DEFAULTS[3] + 16)
  await lost.mouse.up()
  checks.push('lost pointerup (buttons=0) and pointercancel both stop following; column width stays put')
  await lost.close()

  // 分栏拖拽行为不变：拖详情分隔条后详情区变宽、列宽不变
  const split = await open(1400)
  const detailWidth = () => split.evaluate(() => document.querySelector('.db-object-home-detail').getBoundingClientRect().width)
  const divider = await split.locator('.db-object-home-resizer').boundingBox()
  const beforeDetail = await detailWidth()
  await split.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 2)
  await split.mouse.down()
  await split.mouse.move(divider.x + divider.width / 2 - 40, divider.y + divider.height / 2, { steps: 8 })
  await split.mouse.up()
  assert.ok(Math.abs((await detailWidth()) - beforeDetail - 40) <= 2)
  assert.deepEqual(await widthList(split), DEFAULTS)
  checks.push('detail divider drag still resizes the detail pane and leaves columns untouched')
  await split.close()

  assert.deepEqual(pageErrors, [])
  const report = { status: 'PASS', evidence: 'actual ObjectHome component at 575/1400/1920 widths', checks, pageErrors }
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally { await browser.close(); await new Promise(done => server.close(done)) }
