import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

// 对象页（表详情）结构验收：
// 1. 子页签收敛为 数据 / 字段 / 索引，「结构」页不再单独存在；
// 2. 数据页是一张卡：卡头是筛选条，结果区没有「消息 / 结果」双层；
// 3. 条件由列 + 操作符 + 值拼出来，带 filters 时不带 filterSql 键（宿主据此走列名校验路径）；
// 4. 字段页与索引页各自独立成卡，切表竞态不串数据。
const outdir = resolve('artifacts/ui/object-structure')
await mkdir(outdir, { recursive: true })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SchemaCache } from './src/client/schema/schema-cache.ts'
import { ObjectWorkspace } from './src/client/object-workspace.tsx'
import './src/client/style.css'
const columns = [
  { name: 'id', type: 'int', nullable: 'NO', key: 'PRI', defaultValue: null, extra: 'auto_increment', comment: '编号' },
  { name: 'note', type: 'varchar(64)', nullable: 'YES', key: '', defaultValue: null, extra: '', comment: '备注' },
]
const probe = window.probe = { calls: [], browseCalls: [], holdColumns: new URLSearchParams(location.search).get('hold') || '', releaseColumns: null, rejectColumns: null }
const cache = new SchemaCache(async (_connection, request) => {
  probe.calls.push({ kind: request.kind, schema: request.schema, table: request.table })
  const table = request.table
  if (request.kind === 'columns' || request.kind === 'table') {
    if (table === probe.holdColumns) return new Promise((resolve, reject) => { probe.releaseColumns = () => resolve({ columns: [{ name: table + '_id', type: 'int', nullable: 'NO', key: 'PRI', defaultValue: null, extra: '', comment: table + ' column' }], collectedAt: '', source: 'fixture' }); probe.rejectColumns = () => reject(new Error(table + ' columns failed')) })
    if (table === 'records') return { columns, collectedAt: '', source: 'fixture' }
    return { columns: [{ name: table + '_id', type: 'int', nullable: 'NO', key: 'PRI', defaultValue: null, extra: '', comment: table + ' column' }], collectedAt: '', source: 'fixture' }
  }
  if (request.kind === 'indexes') return { indexes: { status: 'actual', values: [{ name: table === 'records' ? 'PRIMARY' : table + '_PRIMARY', type: 'BTREE', unique: true, columns: [table === 'records' ? 'id' : table + '_id'] }, ...(table === 'records' ? [{ name: 'idx_note', type: 'BTREE', unique: false, columns: ['note'] }] : [])] } }
  if (request.kind === 'tables') return { items: [{ name: 'records', kind: 'BASE TABLE' }, { name: 'archive', kind: 'BASE TABLE' }] }
  return { columns: [] }
})
const connection = { id: 'fixture', generation: 'g1', name: 'fixture', dialect: 'mysql', environment: 'sit', database: 'app', live: true, health: 'ready' }
// 表格读取给出可渲染的一页；其余宿主能力用 Proxy 兜底：任何未实现的方法返回空结果。
const bridge = new Proxy({
  browse: async (_connection, input) => {
    probe.browseCalls.push(JSON.parse(JSON.stringify(input)))
    return { columns: ['id', 'note'], rows: [['1', 'a'], ['2', 'b']], truncated: false, elapsedMs: 5, generatedSql: 'select 1', warning: '' }
  },
}, { get: (target, key) => key in target ? target[key] : async () => undefined })
function Fixture() {
  const [sub, setSub] = useState(new URLSearchParams(location.search).get('sub') || 'data')
  const [table, setTable] = useState('records')
  window.currentSub = sub
  window.setTable = setTable
  return <div className="db-workbench" style={{ height: 640, display: 'flex', flexDirection: 'column' }}>
    <ObjectWorkspace bridge={bridge} connection={connection} schema="app" table={table} isView={false} sub={sub} cache={cache} onSub={setSub} onStatus={() => {}}/>
  </div>
}
createRoot(document.getElementById('app')).render(<Fixture />)
` }, bundle: true, format: 'esm', outdir, entryNames: 'fixture', assetNames: 'fixture' })
await writeFile(resolve(outdir, 'index.html'), '<html><head><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
const checks = [], pageErrors = []
let browser
try {
  browser = await launchBrowser({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1180, height: 720 } })
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/?sub=data`)
  await page.locator('.db-object-filterbar').waitFor({ timeout: 8000 }).catch(async () => {
    console.error('[diag] pageErrors:', pageErrors)
    console.error('[diag] html:', (await page.locator('body').innerHTML()).slice(0, 800))
    throw new Error('filter bar missing on data page')
  })

  // ── 1. 一张卡：6 个页签、卡头筛选、没有消息/结果双层 ──
  const tabs = (await page.locator('.db-result-tabs button').allInnerTexts()).map(text => text.split('\n')[0].trim())
  assert.deepEqual(tabs, ['数据', '字段', '索引', '约束', '表注释', '变更预览'])
  assert.equal(await page.getByRole('button', { name: '消息' }).count(), 0, '结果区不应再有「消息」页签')
  assert.equal(await page.getByRole('button', { name: '结构', exact: true }).count(), 0, '「结构」子页签应已删除')
  assert.equal(await page.locator('.db-query-result-head').evaluate(element => getComputedStyle(element).display), 'none', '结果区页签行应隐藏')
  await page.locator('.db-grid tbody tr').first().waitFor()
  assert.equal(await page.getByRole('button', { name: '上一页' }).count(), 1)
  assert.equal(await page.getByRole('button', { name: '保存' }).count(), 1)
  checks.push('data page is one card: 6 sub-tabs, filter bar on card head, no message/result tabs, grid + footer actions')
  await page.screenshot({ path: resolve(outdir, 'object-data-light.png') })
  await page.evaluate(() => document.querySelector('.db-workbench')?.classList.add('db-dark'))
  // 令牌切换带 140ms 颜色过渡：等它走完再截图，否则拍到浅色起点的深字。
  await page.waitForTimeout(400)
  await page.screenshot({ path: resolve(outdir, 'object-data-dark.png') })
  await page.evaluate(() => document.querySelector('.db-workbench')?.classList.remove('db-dark'))

  // ── 2. 条件拼接：列与操作符是选择，只有值要输入；带 filters 时不带 filterSql ──
  await page.getByRole('button', { name: '条件' }).click()
  const column = page.getByLabel('第 1 个条件的字段')
  assert.equal(await column.inputValue(), 'id')
  assert.deepEqual(await page.getByLabel('第 1 个条件的操作符').locator('option').allInnerTexts(), ['=', '≠', '>', '<', '≥', '≤', '为空'])
  await page.getByLabel('第 1 个条件的值').fill('1')
  await page.getByRole('button', { name: '筛选 1' }).click()
  await page.waitForFunction(() => window.probe.browseCalls.some(call => Array.isArray(call.filters) && call.filters.length === 1))
  const filtered = await page.evaluate(() => window.probe.browseCalls.filter(call => Array.isArray(call.filters) && call.filters.length).at(-1))
  assert.deepEqual(filtered.filters, [{ column: 'id', operator: 'eq', value: '1' }])
  assert.equal(Object.hasOwn(filtered, 'filterSql'), false, '带结构化条件时不能同时传 filterSql，否则宿主流失列名校验')
  checks.push('condition builder sends filters only (no filterSql): id = 1')

  // ── 3. 清空回到无条件轻量路径 ──
  await page.getByRole('button', { name: '清空' }).click()
  await page.waitForFunction(() => window.probe.browseCalls.at(-1)?.filterSql === '')
  assert.equal(await page.getByLabel('第 1 个条件的字段').count(), 0)
  checks.push('clear resets to the light filterSql path with no conditions')

  // ── 4. SQL 开关：裸表达式仍可用，但只在显式打开后出现 ──
  assert.equal(await page.getByLabel('筛选表达式').count(), 0, 'SQL 输入默认不出现')
  await page.getByRole('button', { name: 'SQL' }).click()
  await page.getByLabel('筛选表达式').fill("status = 1")
  await page.getByRole('button', { name: '筛选' }).click()
  await page.waitForFunction(() => window.probe.browseCalls.at(-1)?.filterSql === 'status = 1')
  assert.equal(Object.hasOwn(await page.evaluate(() => window.probe.browseCalls.at(-1)), 'filters'), false)
  await page.getByRole('button', { name: 'SQL' }).click()
  checks.push('SQL toggle keeps the raw expression path but hides it by default')

  await page.screenshot({ path: resolve(outdir, 'object-filter-sql.png') })

  // ── 5. 字段页（只读）：字段表 + 卡头动作 ──
  await page.goto(`http://127.0.0.1:${server.address().port}/?sub=columns`)
  await page.getByRole('button', { name: 'id', exact: true }).waitFor()
  const pane = page.locator('.db-meta-pane')
  assert.equal(await pane.locator('.db-inline-readonly-grid').count(), 1, '未进入编辑时应是只读字段表')
  assert.match(await pane.innerText(), /字段[\s\S]*id[\s\S]*int[\s\S]*编号/)
  assert.match(await pane.innerText(), /note[\s\S]*varchar\(64\)[\s\S]*备注/)
  assert.equal(await page.getByRole('button', { name: '复制表结构', exact: true }).count(), 1)
  assert.equal(await page.getByRole('button', { name: '刷新字段', exact: true }).count(), 1)
  checks.push('columns page: readonly field table + copy/refresh in card head')

  // ── 6. 索引页（只读）：二级索引独立成表 ──
  await page.goto(`http://127.0.0.1:${server.address().port}/?sub=indexes`)
  await page.getByText('idx_note', { exact: true }).waitFor()
  assert.match(await page.locator('.db-meta-pane').innerText(), /索引[\s\S]*idx_note[\s\S]*普通索引[\s\S]*note/)
  checks.push('indexes page: secondary indexes listed in their own readonly table')
  await page.screenshot({ path: resolve(outdir, 'object-indexes.png') })

  // ── 7. 字段 ⇄ 索引 来回切 ──
  await page.locator('.db-result-tabs button').nth(1).click()
  await page.waitForFunction(() => window.currentSub === 'columns')
  await page.getByRole('button', { name: 'id', exact: true }).waitFor()
  await page.locator('.db-result-tabs button').nth(2).click()
  await page.waitForFunction(() => window.currentSub === 'indexes')
  await page.getByText('idx_note', { exact: true }).waitFor()
  checks.push('columns ⇄ indexes switching keeps each page rendered')

  // ── 8. 切表竞态：旧表的迟到回执不得混进新表 ──
  for (const outcome of ['success', 'failure']) {
    await page.goto(`http://127.0.0.1:${server.address().port}/?sub=columns&hold=records`)
    await page.waitForFunction(() => window.probe.releaseColumns)
    await page.evaluate(() => window.setTable('archive'))
    await page.getByRole('button', { name: 'archive_id', exact: true }).waitFor()
    await page.evaluate(outcome => outcome === 'success' ? window.probe.releaseColumns() : window.probe.rejectColumns(), outcome)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await page.evaluate(() => window.probe.calls.some(call => call.kind === 'indexes' && call.table === 'records')), false)
    assert.match(await page.locator('.db-meta-pane').innerText(), /archive_id/)
    assert.doesNotMatch(await page.locator('.db-meta-pane').innerText(), /records_id|records_PRIMARY/)
    checks.push('late ' + outcome + ' from previous table does not leak into the columns page')
  }

  assert.deepEqual(pageErrors, [])
  const report = { status: 'PASS', evidence: 'actual ObjectWorkspace with fixture catalog', checks, pageErrors }
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)) }
