import { launchBrowser } from './lib/browser.mjs'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'

// 层级验收：连接 → 库 → (表、查询)。连接级不允许出现查询节点；库内只挂自己的查询。
const outdir = resolve('artifacts/ui/queries-tree-hierarchy')
await mkdir(outdir, { recursive: true })

const fixture = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { SqlConnectionTree } from './src/client/sql/connection-tree.tsx'
import { QueriesPage } from './src/client/sql/queries-page.tsx'
import './src/client/style.css'

const cache = {
  schemasSnapshot: () => [{ name: 'app' }, { name: 'report' }, { name: 'empty' }],
  schemasStatus: () => ({ status: 'ready' }),
  loadSchemas: async () => undefined,
  tablesSnapshot: () => [],
  tablesStatus: () => ({ status: 'ready' }),
  loadTables: async () => undefined,
  loadTableStats: () => undefined,
  detailSnapshot: () => undefined,
  detailStatus: () => undefined,
  loadTable: async () => undefined,
  loadIndexes: async () => undefined,
  statsStatus: () => undefined,
}
const bridge = {
  templates: async action => action === 'template-search' ? { items: [
    { id: 'q-app', title: 'app 订单', version: 2, updatedAt: '2026-01-02T00:00:00.000Z', schema: 'app' },
    { id: 'q-report', title: 'report 汇总', version: 1, updatedAt: '2026-01-01T00:00:00.000Z', schema: 'report' },
    { id: 'q-legacy', title: '旧查询', version: 1, updatedAt: '2025-12-31T00:00:00.000Z' },
  ] } : { changes: [] },
}
const connection = { id: 'c1', name: 'mysql@local', dialect: 'mysql', environment: 'sit', live: true, generation: 'g1' }
function App() {
  return <div className="db-workbench" style={{ height: '100%' }}>
    <div id="tree" style={{ width: 360, height: '50%', overflow: 'auto' }}>
      <SqlConnectionTree
        item={connection}
        cache={cache}
        selected
        schema="app"
        search=""
        treeFocus={{ id: 'c1:schema:app' }}
        bridge={bridge}
        onPick={() => undefined}
        onFocus={() => undefined}
        onOpen={() => undefined}
        onMenu={() => undefined}
        onQueries={scope => { window.lastScope = scope }}
        onNewQuery={() => undefined}
        onKnowledge={(id, action) => { window.lastKnowledge = { id, action } }}
      />
    </div>
    <div id="list" style={{ height: '50%', overflow: 'auto' }}>
      <QueriesPage bridge={bridge} connection={connection} active schema="app"
        onOpen={() => undefined} onNew={() => undefined} onSimilar={() => undefined} onArchive={() => undefined} onInsert={() => undefined} />
    </div>
  </div>
}
createRoot(document.getElementById('app')).render(<App/>)
`

await writeFile(resolve(outdir, 'fixture.js'), (await build({
  stdin: { resolveDir: resolve('.'), sourcefile: 'queries-tree-fixture.tsx', loader: 'tsx', contents: fixture },
  bundle: true, format: 'esm', outfile: resolve(outdir, 'fixture.js'), write: false,
})).outputFiles[0].text)
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><meta charset="utf-8"><div id="app"></div><script type="module" src="/fixture.js"></script>')

const server = await startFixtureServer(outdir)
const port = server.address().port
const browser = await launchBrowser()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 900 })
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))
try {
  await page.goto(`http://127.0.0.1:${port}/`)

  for (const name of ['app', 'report', 'empty']) await page.getByRole('button', { name: `展开 ${name}`, exact: true }).click()
  // 查询分组常驻：空库也渲染自己的「查询」分组，展开后提示还没有查询。
  const groups = page.locator('.db-schema-node .db-queries-node')
  assert.equal(await groups.count(), 3, '每个库都渲染查询分组（含空库）')
  for (let index = 0; index < 3; index += 1) await groups.nth(index).getByRole('button', { name: '展开查询', exact: true }).click()

  const state = await page.evaluate(() => {
    const readGroup = group => ({
      label: group.querySelector(':scope > .db-tree-row .db-tree-label')?.textContent?.trim(),
      notes: [...group.querySelectorAll(':scope > .db-tree-row .db-tree-note')].map(node => node.textContent.trim()),
      entries: [...group.querySelectorAll('.db-query-node .db-tree-label')].map(node => node.textContent.trim()),
      hint: group.querySelector('.db-tree-hint')?.textContent?.trim() || null,
    })
    const schemas = [...document.querySelectorAll('.db-schema-node')].map(node => ({
      label: node.querySelector(':scope > .db-tree-row .db-tree-label')?.textContent?.trim(),
      groups: [...node.querySelectorAll('.db-queries-node')].map(readGroup),
    }))
    const connectionLevel = [...document.querySelectorAll('.db-queries-node')].filter(group => !group.closest('.db-schema-node')).map(readGroup)
    return {
      schemas,
      connectionLevel,
      listTitles: [...document.querySelectorAll('#list .db-queries-title > span:not(.db-queries-version)')].map(node => node.textContent.trim()),
    }
  })

  const app = state.schemas.find(item => item.label === 'app')
  const report = state.schemas.find(item => item.label === 'report')
  const empty = state.schemas.find(item => item.label === 'empty')
  assert.ok(app && report && empty, '三个库节点都应存在')
  assert.deepEqual(state.connectionLevel, [], '连接这一级不能再出现任何查询分组')
  assert.equal(app.groups.length, 1, 'app 库内只能有一个查询分组')
  assert.equal(app.groups[0].label, '查询', '分组标题应为「查询」')
  assert.deepEqual(app.groups[0].entries, ['app 订单'], 'app 分组只能出现 app 库的查询')
  assert.deepEqual(report.groups[0].entries, ['report 汇总'], 'report 分组只能出现 report 库的查询')
  assert.equal(empty.groups.length, 1, '没有查询的库也渲染「查询」分组')
  assert.deepEqual(empty.groups[0].entries, [], '空库的查询分组不能出现任何条目')
  assert.equal(empty.groups[0].hint, '还没有查询', '空分组展开后应提示还没有查询')
  assert.ok(app.groups[0].notes.includes('未归属 1'), '当前库提示存在未归属历史条目')
  assert.ok(!app.groups[0].entries.includes('旧查询'), '历史未归属条目不能出现在任何库的树节点里')

  // 列表页：默认只显示本库查询；历史条目靠「未归属」筛选显式暴露。
  assert.deepEqual(state.listTitles, ['app 订单'], '列表默认不展示未归属条目')
  await page.getByRole('button', { name: '未归属 1', exact: true }).click()
  const listAfter = await page.evaluate(() => ({
    titles: [...document.querySelectorAll('#list .db-queries-title > span:not(.db-queries-version)')].map(node => node.textContent.trim()),
    statuses: [...document.querySelectorAll('#list .db-queries-status')].map(node => node.textContent.trim()),
  }))
  assert.ok(listAfter.titles.includes('旧查询'), '开启筛选后能看到历史条目，不静默丢失')
  assert.ok(listAfter.statuses.includes('未归属'), '历史条目明确标注未归属，不伪造库名')

  await page.locator('.db-schema-node .db-queries-node').first().locator(':scope > .db-tree-row .db-tree-label').click()
  assert.deepEqual(await page.evaluate(() => window.lastScope), { schema: 'app' }, '点库内查询分组应打开该库作用域列表')

  // 已保存查询支持删除：查询项右键菜单提供「删除…」，触发 archive 动作。
  await page.locator('.db-query-node > .db-tree-row').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: '删除…', exact: true }).click()
  assert.deepEqual(await page.evaluate(() => window.lastKnowledge), { id: 'q-app', action: 'archive' }, '查询项右键「删除…」应触发删除动作')

  assert.deepEqual(pageErrors, [], '渲染不应抛错')
  console.log('PASS 连接级无查询节点；库内查询互不串库；空库保留空分组并提示还没有查询；查询项支持删除；历史条目靠「未归属」筛选暴露')
  console.log(JSON.stringify(state.schemas, null, 2))
} finally {
  await browser.close()
  await new Promise(done => server.close(done))
}
