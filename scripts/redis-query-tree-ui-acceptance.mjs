import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

// Redis 左树：db0/db1 下只挂「查询」，不挂 Key；点「查询」在当前连接的对象页签里切到查询分类。
const outdir = resolve('artifacts/ui/redis-query-tree')
await mkdir(outdir, { recursive: true })
await build({
  stdin: { resolveDir: resolve('.'), sourcefile: 'redis-query-tree-fixture.tsx', loader: 'tsx', contents: `
    import React, { useState } from 'react'
    import { createRoot } from 'react-dom/client'
    import { WorkbenchShell } from './src/client/workspace/shell/workbench-shell.tsx'
    import './src/client/style.css'

    const redis = {
      id: 'redis-fixture', generation: 'g1', name: 'Redis · local', dialect: 'redis',
      environment: 'sit', database: '0', databases: ['0', '1'], version: '7', live: true, health: 'ready',
    }
    const calls = []
    window.redisTreeFixture = { calls }
    const bridge = {
      mode: 'host', connections: [redis], tables: () => [],
      execute: async () => { throw new Error('unused') },
      explorer: async (_connection, action, input) => {
        calls.push({ action, input })
        if (action === 'list') return { sourceId: 'redis', nodes: [], complete: true }
        throw new Error('unexpected explorer action')
      },
      redis: async (_connection, action) => {
        if (action === 'redis-metadata') throw new Error('metadata unavailable in fixture')
        if (action === 'redis-scan') return { cursor: '0', keys: [], complete: true }
        return { result: { type: 'string', value: '' } }
      },
      executions: async action => action === 'execution-wait'
        ? { revision: 0, items: [], events: [] }
        : { items: [] },
      templates: async action => action === 'knowledge-search' ? { items: [] } : {},
    }
    function Fixture() {
      const [rows, setRows] = useState([redis])
      const [id, setId] = useState(redis.id)
      return <div className="db-workbench"><WorkbenchShell
        bridge={bridge} connection={rows.find(row => row.id === id) || rows[0]} connections={rows}
        onPick={setId} onAdd={() => {}} onEdit={() => {}}
        onWorkbench={(target, patch) => setRows(current => current.map(item => item.id === target ? { ...item, workbench: { ...item.workbench, ...patch } } : item))}
        onVisibleSchemas={async (target, visibleSchemas) => setRows(current => current.map(item => item.id === target ? { ...item, workbench: { ...item.workbench, visibleSchemas } } : item))}
      /></div>
    }
    createRoot(document.getElementById('app')).render(<Fixture />)
  ` },
  bundle: true, format: 'esm', outdir, entryNames: 'fixture', assetNames: 'fixture',
})
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app,.db-workbench,.db-shell{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')
const server = await startFixtureServer(outdir)
const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
const errors = []
page.on('pageerror', error => errors.push(error.message))
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.getByLabel('Redis 工作区', { exact: true }).waitFor().catch(async error => {
    console.error(JSON.stringify({ pageErrors: errors, body: (await page.locator('body').innerText().catch(() => '')).slice(0, 1200) }, null, 2))
    throw error
  })
  const sidebar = page.getByLabel('我的连接')
  const expandRedis = page.getByRole('button', { name: '展开 Redis · local', exact: true })
  await expandRedis.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {})
  if (await expandRedis.isVisible()) await expandRedis.click()

  // 未展开库时没有「查询」；库下只有查询，没有任何 Key 行。
  await sidebar.getByText('db0', { exact: true }).waitFor()
  assert.equal(await sidebar.getByText('查询', { exact: true }).count(), 0, '库未展开时不得提前显示查询节点')
  const db0 = sidebar.locator('.db-schema-node').filter({ hasText: /^db0/ }).first()
  await db0.getByRole('button', { name: '展开 db0', exact: true }).click()
  await db0.getByText('查询', { exact: true }).waitFor()
  const childRows = db0.locator('.db-tree-kids .db-tree-row')
  assert.equal(await childRows.count(), 1, 'db0 下除「查询」外不得挂 Key 或其它节点')
  assert.match(await childRows.first().innerText(), /查询/)
  assert.equal(await sidebar.getByText(/^Key/).count(), 0, '左树不得出现 Key 节点')

  // 点查询：对象页签内的「查询」分类被选中，库节点让出选中态，查询节点自身高亮。
  await db0.getByText('查询', { exact: true }).click()
  const objectsTab = page.locator('.db-query-tab[data-tab-kind="objects"]')
  await objectsTab.waitFor()
  assert.equal(await objectsTab.locator('button[role=tab]').first().getAttribute('aria-selected'), 'true', '点查询后应回到对象页签')
  const queryCategory = objectsTab.getByRole('tab', { name: '查询', exact: true })
  await queryCategory.waitFor()
  assert.equal(await queryCategory.getAttribute('aria-selected'), 'true', '对象页签内应切到查询分类')
  assert.equal(await db0.locator('.db-queries-node .db-tree-row.is-selected').count(), 1, '查询节点应高亮')
  assert.equal(await db0.locator(':scope > .db-tree-row.is-selected').count(), 0, '所属库节点不得同时高亮')

  await page.screenshot({ path: resolve(outdir, 'redis-query-tree.png') })
  assert.deepEqual(errors, [], '渲染不应抛错')
  console.log(JSON.stringify({ status: 'PASS', checks: ['db nodes collapse', 'db0 only holds 查询', 'no key nodes in tree', '查询 selects query category', 'query node highlighted', 'database not highlighted'] }))
} finally {
  await page.close()
  await browser.close()
  await new Promise(done => server.close(done))
}
