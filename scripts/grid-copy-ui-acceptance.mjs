import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const outdir = resolve('artifacts/ui/grid-copy')
await mkdir(outdir, { recursive: true })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SchemaCache } from './src/client/schema/schema-cache.ts'
import { QueryResultGrid } from './src/client/query-result-grid.tsx'
import { commitCellChange } from './src/client/editable-grid-state.ts'
import { QueryResultFrame } from './src/client/workspace/parts/layout/query-result-frame.tsx'
import './src/client/style.css'
const connection = { id: 'fixture', generation: 'g1', dialect: 'mysql', live: true }
const cache = new SchemaCache(async (_connection, request) => request.kind === 'tables'
  ? { items: [{ name: 'records', kind: 'BASE TABLE' }] }
  : { columns: [{ name: 'id', type: 'int', comment: '记录编号' }, { name: 'original_note', type: 'varchar', comment: '业务备注' }, { name: 'extra', type: 'varchar' }] })
const target = { schema: 'other', table: 'records' }
const sqlSource = { dialect: 'mysql', singleTable: target, columns: ['id','original_note','extra'].map(column => ({ ...target, column })) }
window.copied = ''
window.copyError = ''
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.copied = text } } })
function Fixture() {
  const params = new URLSearchParams(location.search)
  const readOnly = params.get('readonly') === '1'
  // 表结构缓存冷启动：列/表快照都没有。右键复制生成 SQL 不该依赖它。
  const cold = params.get('coldcache') === '1'
  // 驱动没报列级来源 / 结果没有主键：都不阻止生成，落成占位表名 + 按选中字段定位。
  const noSource = params.get('nosource') === '1'
  const noKeys = params.get('nokeys') === '1'
  const emptyCache = { subscribe: () => () => {}, columnsSnapshot: () => undefined, tablesSnapshot: () => undefined, loadColumns: async () => {}, loadTables: async () => {} }
  const [dark, setDark] = useState(false)
  const [result, setResult] = useState({ columns: ['id', 'note', 'extra'], rows: [['1', "a'b", 'x'], ['2', '', null]], elapsedMs: 1, truncated: false, ...(noSource ? {} : { sqlSource }) })
  const [draftRows, setDraftRows] = useState([{ id: 'draft', values: { id: '3', note: 'draft', extra: 'new' } }])
  const [selected, setSelected] = useState()
  const [editing, setEditing] = useState()
  const [changed, setChanged] = useState({})
  const [sortOrder, setSortOrder] = useState(null)
  window.refreshResult = () => setResult(old => ({ ...old, rows: old.rows.map(row => [...row]) }))
  window.emptyResult = () => { setResult(old => ({ ...old, rows: [] })); setDraftRows([]); setSelected(undefined) }
  return <div className={'db-workbench' + (dark ? ' db-dark' : '')}>
    <button id="theme" onClick={() => setDark(value => !value)}>切换主题</button>
    <QueryResultFrame summary="controlled fixture">
      <QueryResultGrid result={result} catalog={{ connection, cache: cold ? emptyCache : cache }} readOnly={readOnly} allowInsert={!readOnly} primaryKeys={noKeys ? [] : ['id']} draftRows={draftRows} changed={changed}
        selected={selected} editing={editing} onSelect={setSelected} onRowSelect={row => setSelected({ row, col: 0 })}
        onEditStart={setEditing} onEditCancel={() => setEditing(undefined)}
        onEditCommit={(pos, value) => { setChanged(old => commitCellChange(result, ['id'], old, pos, value)); setEditing(undefined) }}
        onDraftChange={(id, column, value) => setDraftRows(old => old.map(row => row.id === id ? { ...row, values: { ...row.values, [column]: value } } : row))}
        sortField="id" sortOrder={sortOrder} onSort={() => { window.sortCalls = (window.sortCalls || 0) + 1; setSortOrder(old => old === 'ASC' ? 'DESC' : 'ASC') }}
        columnTypes={['int', 'varchar', 'varchar']} onCopyError={message => { window.copyError = message }}
        extraMenu={<button onClick={() => { window.extraCalls = (window.extraCalls || 0) + 1 }}>单元格操作</button>}
        detailColumn={selected ? result.columns[selected.col] : undefined} detailValue={selected ? result.rows[selected.row]?.[selected.col] : undefined}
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
// fixture 源码是模板字符串，反引号必须转义；断言里要拼 MySQL 标识符，先在模板外备好再引用。
const q = name => '`' + name + '`'
const insertTarget = q('other') + '.' + q('records')
try {
  browser = await launchBrowser({ headless: true })
  for (const readonly of [0, 1]) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
    page.on('pageerror', error => pageErrors.push(error.message))
    await page.goto(`http://127.0.0.1:${server.address().port}/?readonly=${readonly}`)
    const header = name => page.getByRole('button', { name: '选中列 ' + name, exact: true })
    const cell = (row, col) => page.locator(`td[data-row="${row}"][data-col="${col}"]`)
    const selectedColumns = () => page.locator('th.is-column-selected').evaluateAll(nodes => nodes.map(node => Number(node.dataset.col)))
    const copyKey = async () => { await page.locator('.db-grid-scroll').press('Control+c'); return page.evaluate(() => window.copied) }
    const drag = async (from, to, returnToStart = false) => {
      const a = await from.boundingBox(), b = await to.boundingBox()
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
      await page.mouse.down()
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 10 })
      if (returnToStart) await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2, { steps: 10 })
      await page.mouse.up()
    }
    const commaData = async () => {
      await page.getByRole('menuitem', { name: '逗号分隔', exact: true }).hover()
      await page.getByRole('menu', { name: '逗号分隔', exact: true }).getByRole('menuitem', { name: '数据', exact: true }).click()
      return page.evaluate(() => window.copied)
    }
    await page.locator('th[data-col="1"] .db-grid-column-comment').filter({ hasText: '业务备注' }).waitFor()
    await cell(0, 1).click({ button: 'right' })
    const gridMenuTokens = await page.locator('.db-grid-copy-menu').evaluate(menu => [...menu.querySelectorAll(':scope > button, :scope > .db-grid-copy-sub > button, :scope > [role=separator], :scope > .db-grid-copy-extra button')].map(item => item.getAttribute('role') === 'separator' ? '|' : (item.textContent || '').replace(/\s+/g, ' ').trim()))
    assert.deepEqual(gridMenuTokens, [
      '复制', '复制字段名', '复制整行内容', '整行复制为 INSERT', '整行复制为 UPDATE', '|',
      '制表符分隔', '逗号分隔', '|', '单元格操作',
    ], '网格右键菜单应把附加动作放在分隔符菜单之后')
    await page.getByRole('menuitem', { name: '整行复制为 INSERT', exact: true }).click()
    assert.equal(await page.evaluate(() => window.copied), "INSERT INTO " + String.fromCharCode(96) + "other" + String.fromCharCode(96) + "." + String.fromCharCode(96) + "records" + String.fromCharCode(96) + " (" + ['id','original_note','extra'].map(name => String.fromCharCode(96) + name + String.fromCharCode(96)).join(', ') + ") VALUES (1, 'a''b', 'x');")
    await drag(header('id'), header('extra'))
    assert.deepEqual(await selectedColumns(), [0, 1, 2])
    // 焦点格与框选格是互斥类：焦点格只挂 is-cell-selected，合计仍应为 9 格。
    assert.equal(await page.locator('td.is-cell-range, td.is-cell-selected').count(), 9)
    assert.equal(await copyKey(), "3\tdraft\tnew\n1\ta'b\tx\n2\t\"\"\tNULL")
    await drag(header('extra'), header('id'))
    assert.deepEqual(await selectedColumns(), [0, 1, 2])
    await drag(header('note'), header('extra'), true)
    assert.deepEqual(await selectedColumns(), [1])
    assert.equal(await copyKey(), "draft\na'b\n\"\"")
    await drag(header('id'), page.getByRole('button', { name: '排序 extra', exact: true }))
    assert.deepEqual(await selectedColumns(), [0, 1, 2])
    assert.equal(await page.evaluate(() => window.sortCalls || 0), 0)
    // A release outside the grid must not consume the next normal header click.
    const origin = await header('id').boundingBox(), across = await header('extra').boundingBox()
    await page.mouse.move(origin.x + 10, origin.y + 10)
    await page.mouse.down()
    await page.mouse.move(across.x + 10, across.y + 10, { steps: 8 })
    await page.mouse.move(30, 350)
    await page.mouse.up()
    await header('note').click()
    assert.deepEqual(await selectedColumns(), [1])
    checks.push(`${readonly ? 'readonly' : 'editable'}: header drag forward/reverse, shrink back to origin, whole-column copy, no accidental sort, release outside`)
    await header('extra').click()
    await header('id').click({ modifiers: ['Control'] })
    assert.deepEqual(await selectedColumns(), [0, 2])
    assert.equal(await page.evaluate(() => window.sortCalls || 0), 0)
    assert.equal(await copyKey(), '3\tnew\n1\tx\n2\tNULL')
    await header('extra').click({ button: 'right' })
    assert.equal(await page.getByRole('button', { name: '单元格操作' }).count(), 0)
    assert.deepEqual(await selectedColumns(), [0, 2])
    assert.equal(await commaData(), "3,'new',1,'x',2,NULL")
    await header('extra').click()
    await header('id').click({ modifiers: ['Shift'] })
    assert.deepEqual(await selectedColumns(), [0, 1, 2])
    await header('note').click({ modifiers: ['Control'] })
    assert.deepEqual(await selectedColumns(), [0, 2])
    await header('id').click({ modifiers: ['Control'] })
    await header('extra').click({ modifiers: ['Control'] })
    assert.deepEqual(await selectedColumns(), [])
    await page.evaluate(() => { window.copied = 'untouched' })
    assert.equal(await copyKey(), 'untouched')
    await header('note').click()
    await cell(0, 1).click({ button: 'right' })
    assert.deepEqual(await selectedColumns(), [1])
    assert.equal(await commaData(), "'draft','a''b',''")
    await cell(0, 2).click({ button: 'right' })
    assert.deepEqual(await selectedColumns(), [2])
    assert.equal(await commaData(), "'new','x',NULL")
    await header('extra').click({ button: 'right' })
    assert.deepEqual(await selectedColumns(), [2])
    await page.keyboard.press('Escape')
    await cell(0, 1).click()
    assert.deepEqual(await selectedColumns(), [])
    assert.equal(await copyKey(), "a'b")
    await page.getByRole('button', { name: '选中第 1 行', exact: true }).click()
    assert.equal(await copyKey(), "1\ta'b\tx")
    await cell(-1, 1).click()
    await cell(1, 2).click({ modifiers: ['Shift'] })
    assert.equal(await copyKey(), "draft\tnew\na'b\tx\n\"\"\tNULL")
    await drag(cell(1, 2), cell(-1, 1))
    // 拖选产生的 click 可能在下一轮任务才到；等待后选区仍必须是拖选范围，不能被重置回单格。
    await page.waitForTimeout(80)
    assert.equal(await copyKey(), "draft\tnew\na'b\tx\n\"\"\tNULL")
    await drag(cell(-1, 1), cell(1, 2), true)
    assert.equal(await copyKey(), 'draft')
    assert.equal(await page.locator('td.is-cell-range').count(), 0)
    assert.equal(await page.locator('td.is-cell-selected').count(), 1)
    assert.equal(await page.evaluate(() => window.getSelection()?.toString()), '')
    const start = await cell(-1, 1).boundingBox(), end = await cell(1, 2).boundingBox()
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 8 })
    await page.mouse.up()
    assert.equal(await copyKey(), "draft\tnew\na'b\tx\n\"\"\tNULL")
    await page.getByRole('button', { name: '排序 id', exact: true }).click()
    assert.equal(await page.evaluate(() => window.sortCalls), 1)
    assert.equal(await page.locator('th[data-col="0"]').getAttribute('aria-sort'), 'ascending')
    await header('note').click()
    await header('note').click({ button: 'right' })
    await page.evaluate(() => window.refreshResult())
    await page.waitForFunction(() => !document.querySelector('.db-grid-copy-menu') && !document.querySelector('th.is-column-selected'))
    await page.evaluate(() => { window.copied = 'reset' })
    assert.equal(await copyKey(), 'reset')
    await header('extra').click({ modifiers: ['Shift'] })
    assert.deepEqual(await selectedColumns(), [2])
    checks.push(`${readonly ? 'readonly' : 'editable'}: arbitrary columns, reverse Shift, toggle empty, clipboard, right click, independent sort, refresh reset`)
    // 行号区右键（选中行复制）：菜单收敛到整行能力，单元格级的「复制 / 复制字段名」不出现。
    await cell(0, 0).click()
    await page.locator('td.db-row-number[data-row="0"]').click({ button: 'right' })
    assert.equal(await page.getByRole('menuitem', { name: '复制', exact: true }).count(), 0)
    assert.equal(await page.getByRole('menuitem', { name: '复制字段名', exact: true }).count(), 0)
    assert.equal(await page.getByRole('menuitem', { name: '整行复制为 INSERT', exact: true }).count(), 1)
    await page.getByRole('menuitem', { name: '整行复制为 UPDATE', exact: true }).click()
    assert.equal(await page.evaluate(() => window.copied),
      `UPDATE ${insertTarget} SET ${q('id')} = 1, ${q('original_note')} = 'a''b', ${q('extra')} = 'x' WHERE ${q('id')} = 1;`)
    // 单元格右键：落点就在已有选区内时保留选区（既有语义），先单击收成单格再看 SET 是否收窄。
    await cell(0, 1).click()
    await cell(0, 1).click({ button: 'right' })
    await page.getByRole('menuitem', { name: '整行复制为 UPDATE', exact: true }).click()
    assert.equal(await page.evaluate(() => window.copied),
      `UPDATE ${insertTarget} SET ${q('original_note')} = 'a''b' WHERE ${q('id')} = 1;`)
    // 新增行还没写库，没有主键可定位，必须拒绝而不是生成 IS NULL 的 UPDATE。
    await page.evaluate(() => { window.copyError = '' })
    await page.locator('td.db-row-number[data-row="-1"]').click({ button: 'right' })
    await page.getByRole('menuitem', { name: '整行复制为 UPDATE', exact: true }).click()
    assert.match(await page.evaluate(() => window.copyError), /新增行/)
    // 行号区 Shift+点击连选多行；在选区内右键沿用整个选区，批量出 INSERT。
    await page.locator('td.db-row-number[data-row="0"]').click()
    await page.locator('td.db-row-number[data-row="1"]').click({ modifiers: ['Shift'] })
    assert.equal(await page.locator('td.is-cell-range, td.is-cell-selected').count(), 6)
    assert.equal(await copyKey(), "1\ta'b\tx\n2\t\"\"\tNULL")
    // 行号列按住往下拖，同样得到整行宽的选区（从新增行拖起，三行一起选中）。
    await drag(page.locator('td.db-row-number[data-row="-1"]'), page.locator('td.db-row-number[data-row="1"]'))
    assert.equal(await copyKey(), "3\tdraft\tnew\n1\ta'b\tx\n2\t\"\"\tNULL")
    // 序号列表头（#）右键 = 整表全选，菜单同样是整行级能力。
    await page.locator('th.db-row-number').click({ button: 'right' })
    assert.equal(await page.getByRole('menuitem', { name: '复制', exact: true }).count(), 0)
    await page.getByRole('menuitem', { name: '复制整行内容', exact: true }).click()
    assert.equal(await page.evaluate(() => window.copied), "3\tdraft\tnew\n1\ta'b\tx\n2\t\"\"\tNULL")
    await page.locator('td.db-row-number[data-row="0"]').click()
    await page.locator('td.db-row-number[data-row="1"]').click({ modifiers: ['Shift'] })
    await page.locator('td.db-row-number[data-row="1"]').click({ button: 'right' })
    await page.getByRole('menuitem', { name: '整行复制为 INSERT', exact: true }).click()
    assert.equal(await page.evaluate(() => window.copied),
      `INSERT INTO ${insertTarget} (${q('id')}, ${q('original_note')}, ${q('extra')}) VALUES (1, 'a''b', 'x');\n`
      + `INSERT INTO ${insertTarget} (${q('id')}, ${q('original_note')}, ${q('extra')}) VALUES (2, '', NULL);`)
    checks.push(`${readonly ? 'readonly' : 'editable'}: row-number context menu, row-mode items only, UPDATE by primary key, draft-row refusal, Shift row range, batch INSERT from kept selection`)

    if (!readonly) {
      // 选中/进入编辑都不能改变网格可视高度或让目标行位移（详情位常驻，避免第一次点击挤压网格造成双击跳格）。
      const gridHeight = () => page.locator('.db-grid-scroll').evaluate(el => el.getBoundingClientRect().height)
      const heightBeforeSelect = await gridHeight()
      const rectBeforeSelect = await cell(0, 1).boundingBox()
      await cell(0, 1).click()
      await page.waitForTimeout(60)
      assert.equal(await page.locator('td.is-cell-selected').count(), 1)
      assert.equal(await gridHeight(), heightBeforeSelect)
      assert.equal((await cell(0, 1).boundingBox()).y, rectBeforeSelect.y)
      await cell(0, 1).dblclick()
      await page.getByLabel('编辑 note', { exact: true }).waitFor()
      assert.equal(await gridHeight(), heightBeforeSelect)
      assert.equal((await cell(0, 1).boundingBox()).y, rectBeforeSelect.y)
      assert.equal(await page.evaluate(() => window.getSelection()?.toString()), '')
      await page.getByLabel('编辑 note', { exact: true }).fill('edited')
      // 编辑输入框仍打开时，直接按住别的格子拖选：按下时提交编辑，随后照常形成多格选区（不能被编辑态卡住）。
      await drag(cell(0, 2), cell(1, 2))
      assert.equal(await page.locator('input.db-cell-editor').count(), 0)
      assert.equal(await page.locator('td.is-cell-range, td.is-cell-selected').count(), 2)
      await header('note').click()
      assert.equal(await copyKey(), 'draft\nedited\n""')
      await page.locator('.db-grid-scroll').press('Control+f')
      const search = page.getByRole('textbox', { name: '在当前结果中查找', exact: true })
      await search.fill('edited')
      await page.waitForFunction(() => document.querySelectorAll('.is-cell-match-current').length === 1)
      checks.push('editing commits and copying includes edited values; result search still finds edited cell')
    }

    // Drive real context-menu handlers at viewport corners and measure rendered popups.
    for (const dark of [false, true]) {
      if (dark) await page.locator('#theme').click()
      for (const [x, y] of [[10, 10], [1190, 10], [10, 790], [1190, 790], [530, 420]]) {
        await cell(0, 1).evaluate((node, point) => node.dispatchEvent(new MouseEvent('contextmenu', { clientX: point.x, clientY: point.y, bubbles: true, cancelable: true })), { x, y })
        const primary = page.getByRole('menu', { name: '结果复制菜单', exact: true })
        await page.getByRole('menuitem', { name: '逗号分隔', exact: true }).hover()
        const secondary = page.getByRole('menu', { name: '逗号分隔', exact: true })
        const a = await primary.boundingBox(), b = await secondary.boundingBox()
        const styles = await page.locator('.db-context-menu').evaluateAll(nodes => nodes.map(node => ({ style: node.getAttribute('style'), position: getComputedStyle(node).position, left: getComputedStyle(node).left, top: getComputedStyle(node).top })))
        await page.screenshot({ path: resolve(outdir, 'last-layout.png') })
        assert.equal(a.width, 208); assert.equal(b.width, 156)
        for (const box of [a, b]) {
          assert.ok(box.x >= 8 && box.x + box.width <= 1192, JSON.stringify({ x, y, a, b, styles }))
          assert.ok(box.y >= 8 && box.y + box.height <= 792)
          assert.ok(box.height <= 360)
        }
        assert.ok(b.x >= a.x + a.width + 6 || b.x + b.width + 6 <= a.x)
        await secondary.getByRole('menuitem', { name: '数据', exact: true }).hover()
        await page.waitForTimeout(180)
        assert.equal(await secondary.count(), 1)
        await page.screenshot({ path: resolve(outdir, `${readonly ? 'readonly' : 'editable'}-${dark ? 'dark' : 'light'}-${x}-${y}.png`) })
        await page.keyboard.press('Escape')
        assert.equal(await primary.count(), 0)
      }
    }
    await page.setViewportSize({ width: 320, height: 500 })
    await cell(0, 1).evaluate(node => node.dispatchEvent(new MouseEvent('contextmenu', { clientX: 300, clientY: 480, bubbles: true, cancelable: true })))
    await page.getByRole('menuitem', { name: '逗号分隔', exact: true }).hover()
    await page.waitForFunction(() => !!document.querySelector('.db-grid-copy-inline'))
    assert.equal(await page.locator('.db-grid-copy-fly').count(), 0)
    const narrow = await page.getByRole('menu', { name: '结果复制菜单', exact: true }).boundingBox()
    assert.ok(narrow.x >= 8 && narrow.x + narrow.width <= 312 && narrow.y + narrow.height <= 492)
    await page.screenshot({ path: resolve(outdir, `${readonly ? 'readonly' : 'editable'}-narrow.png`) })
    await page.locator('#theme').click()
    assert.equal(await page.locator('.db-grid-copy-menu').count(), 0)
    await page.setViewportSize({ width: 1200, height: 800 })
    await page.evaluate(() => window.emptyResult())
    await header('note').click()
    await header('note').click({ button: 'right' })
    await page.getByRole('menuitem', { name: '复制字段名', exact: true }).click()
    assert.equal(await page.evaluate(() => window.copied), 'note')
    checks.push(`${readonly ? 'readonly' : 'editable'}: light/dark corner and center popup geometry, hover gap, narrow inline, outside dismiss, empty-result field copy`)
    await page.close()
  }
  // 表结构缓存冷启动（列/表快照全空）时右键复制仍要能出 SQL：单表判定只认驱动给的列级来源。
  const cold = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  cold.on('pageerror', error => pageErrors.push(error.message))
  await cold.goto(`http://127.0.0.1:${server.address().port}/?readonly=0&coldcache=1`)
  const coldRow = cold.locator('td.db-row-number[data-row="0"]')
  await coldRow.click({ button: 'right' })
  await cold.getByRole('menuitem', { name: '整行复制为 INSERT', exact: true }).click()
  assert.equal(await cold.evaluate(() => window.copied),
    `INSERT INTO ${insertTarget} (${q('id')}, ${q('original_note')}, ${q('extra')}) VALUES (1, 'a''b', 'x');`)
  await coldRow.click({ button: 'right' })
  await cold.getByRole('menuitem', { name: '整行复制为 UPDATE', exact: true }).click()
  assert.equal(await cold.evaluate(() => window.copied),
    `UPDATE ${insertTarget} SET ${q('id')} = 1, ${q('original_note')} = 'a''b', ${q('extra')} = 'x' WHERE ${q('id')} = 1;`)
  checks.push('cold schema cache: row copy still emits INSERT / UPDATE from field metadata')
  await cold.close()
  // 来源表和主键都确认不了也不该封死：落成占位表名 + 按选中字段定位，用户手改一处即可。
  const loose = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  loose.on('pageerror', error => pageErrors.push(error.message))
  await loose.goto(`http://127.0.0.1:${server.address().port}/?readonly=0&nosource=1&nokeys=1`)
  const looseRow = loose.locator('td.db-row-number[data-row="0"]')
  await looseRow.click({ button: 'right' })
  assert.equal(await loose.getByRole('menuitem', { name: '整行复制为 INSERT · 缺表名', exact: true }).count(), 1)
  await loose.screenshot({ path: resolve(outdir, 'loose-unknown-table.png') })
  await loose.getByRole('menuitem', { name: /^整行复制为 INSERT/ }).click()
  assert.equal(await loose.evaluate(() => window.copied),
    "INSERT INTO <表名> (`id`, `note`, `extra`) VALUES (1, 'a''b', 'x');")
  await looseRow.click({ button: 'right' })
  assert.equal(await loose.getByRole('menuitem', { name: '整行复制为 UPDATE · 缺表名', exact: true }).count(), 1)
  await loose.getByRole('menuitem', { name: /^整行复制为 UPDATE/ }).click()
  assert.equal(await loose.evaluate(() => window.copied),
    "UPDATE <表名> SET `id` = 1, `note` = 'a''b', `extra` = 'x' WHERE `id` = 1 AND `note` = 'a''b' AND `extra` = 'x';")
  checks.push('unresolved table and no primary key: still emits INSERT / UPDATE with a placeholder table')
  await loose.close()
  assert.deepEqual(pageErrors, [])
  const report = { status: 'PASS', evidence: 'actual QueryResultGrid components with controlled data and clipboard', checks, pageErrors }
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)) }
