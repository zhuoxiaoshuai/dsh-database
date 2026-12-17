import { launchBrowser } from './lib/browser.mjs'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'

// 层级验收：连接 → 库 → (表 / 视图 / 查询)。查询与表、视图同级且排在最后。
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
  tablesStatus: () => ({ status: 'ready', refreshing: false }),
  loadTables: async () => undefined,
  loadTableStats: () => undefined,
  detailSnapshot: () => undefined,
  detailStatus: () => undefined,
  loadTable: async () => undefined,
  loadIndexes: async () => undefined,
  statsStatus: () => undefined,
}
const bridge = {
  templates: async action => action === 'knowledge-template-search' ? { items: [
    { id: 'q-app', title: 'app 订单', version: 2, updatedAt: '2026-01-02T00:00:00.000Z', schema: 'app' },
    { id: 'q-report', title: 'report 汇总', version: 1, updatedAt: '2026-01-01T00:00:00.000Z', schema: 'report' },
    { id: 'q-legacy', title: '旧查询', version: 1, updatedAt: '2025-12-31T00:00:00.000Z' },
  ] } : { changes: [] },
}
const connection = { id: 'c1', name: 'mysql@local', dialect: 'mysql', environment: 'sit', live: true, generation: 'g1' }
function App() {
  return <div className="db-workbench" style={{ height: '100%' }}>
    <div id="tree" style={{ width: 360, height: '30%', overflow: 'auto' }}>
      <SqlConnectionTree
        item={connection}
        cache={cache}
        selected
        schema="app"
        search=""
        treeFocus={{ kind: 'schema', schema: 'app' }}
        bridge={bridge}
        onPick={() => undefined}
        onFocus={() => undefined}
        onOpen={() => undefined}
        onMenu={() => undefined}
        onQueries={scope => { window.lastQueries = scope }}
        onNewQuery={() => { window.lastNewQuery = true }}
        onKnowledge={(id, action) => { window.lastKnowledge = { id, action } }}
      />
    </div>
    <div id="list" style={{ height: '70%', overflow: 'auto' }}>
      <QueriesPage bridge={bridge} connection={connection} active schema="app"
        onOpen={() => undefined} onNew={() => undefined} onSimilar={() => undefined}
        onArchive={row => { window.lastArchive = row.id }} onInsert={() => undefined} />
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
  const hierarchy = await page.evaluate(() => [...document.querySelectorAll('.db-schema-node')].map(node => ({
    schema: node.querySelector(':scope > .db-tree-row .db-tree-label')?.textContent?.trim(),
    children: [...node.querySelectorAll(':scope > .db-tree-kids > .db-tree-branch > .db-tree-row .db-tree-label')].map(label => label.textContent.trim()),
    groups: node.querySelectorAll(':scope > .db-tree-kids > .db-queries-node').length,
  })))
  assert.equal(hierarchy.length, 3, '每个库一个节点')
  for (const row of hierarchy) assert.deepEqual(row.children, ['表', '视图', '查询'], `${row.schema} 下分类应为 表 / 视图 / 查询，且查询排最后`)
  for (const row of hierarchy) assert.equal(row.groups, 1, `${row.schema} 下必须挂且只挂一个查询分组`)

  // 查询分组默认折叠；展开 app 的查询分组后只出现 app 自己的条目。
  await page.locator('.db-schema-node').first().getByRole('button', { name: '展开查询', exact: true }).click()
  await page.locator('.db-query-node .db-tree-label').first().waitFor()
  const appQueries = await page.evaluate(() => [...document.querySelectorAll('.db-query-node .db-tree-label')].map(node => node.textContent.trim()))
  assert.deepEqual(appQueries, ['app 订单'], '查询分组只显示所属库的查询')

  // 点分组切对象页签的查询分类；双击条目打开查询。
  await page.locator('.db-schema-node').first().locator(':scope > .db-tree-kids > .db-queries-node > .db-tree-row .db-tree-label', { hasText: '查询' }).click()
  assert.deepEqual(await page.evaluate(() => window.lastQueries), { schema: 'app' }, '点查询分组应带上所属库作用域')
  await page.locator('.db-query-node .db-tree-row').first().dblclick()
  assert.deepEqual(await page.evaluate(() => window.lastKnowledge), { id: 'q-app', action: 'open' }, '双击查询条目应打开查询')

  const state = await page.evaluate(() => ({
    schemas: [...document.querySelectorAll('.db-schema-node')].map(node => node.querySelector(':scope > .db-tree-row .db-tree-label')?.textContent?.trim()),
    connectionLevel: [...document.querySelectorAll('.db-queries-node')].filter(group => !group.closest('.db-schema-node')).length,
    listTitles: [...document.querySelectorAll('#list .db-queries-title-cell')].map(node => node.textContent.trim()),
  }))

  for (const label of ['app', 'report', 'empty']) assert.ok(state.schemas.includes(label), `库节点 ${label} 应存在`)
  assert.equal(state.connectionLevel, 0, '连接这一级不能出现查询节点')
  assert.deepEqual(state.listTitles, ['app 订单'], '查询列表默认只显示本库查询')

  // 历史未归属条目只在列表里靠「未归属」筛选显式暴露，不塞回左树。
  await page.getByRole('button', { name: '未归属 1', exact: true }).click()
  const listAfter = await page.evaluate(() => ({
    titles: [...document.querySelectorAll('#list .db-queries-title-cell')].map(node => node.textContent.trim()),
    statuses: [...document.querySelectorAll('#list .db-queries-status')].map(node => node.textContent.trim()),
  }))
  assert.ok(listAfter.titles.includes('旧查询'), '开启筛选后能看到历史条目，不静默丢失')
  assert.ok(listAfter.statuses.includes('未归属'), '历史条目明确标注未归属，不伪造库名')

  // 已保存查询仍可在列表行右键删除。
  await page.locator('#list .db-queries-table tbody tr').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: '删除…', exact: true }).click()
  assert.equal(await page.evaluate(() => window.lastArchive), 'q-app', '列表行右键「删除…」应触发删除动作')

  assert.deepEqual(pageErrors, [], '渲染不应抛错')
  console.log('PASS 库下分类为 表/视图/查询 且查询排最后；查询分组只显示本库条目；分组点击带作用域；历史条目靠「未归属」筛选暴露')
  console.log(JSON.stringify({ hierarchy, state }, null, 2))
} finally {
  await browser.close()
  await new Promise(done => server.close(done))
}
