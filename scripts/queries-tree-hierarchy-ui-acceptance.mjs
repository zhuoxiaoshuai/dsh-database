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
    <div className="db-object-sidebar">
      <div id="tree" className="db-object-tree db-conn-tree" style={{ width: 360, height: '30%', overflow: 'auto' }}>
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
        onNewQuery={schema => { window.lastNewQuery = schema ?? null }}
        onKnowledge={(id, action) => { window.lastKnowledge = { id, action } }}
        onRenameKnowledge={async (id, title) => { window.lastTreeRename = { id, title } }}
      />
    </div>
    </div>
    <div id="list" style={{ height: '70%', overflow: 'auto' }}>
      <QueriesPage bridge={bridge} connection={connection} active schema="app"
        onOpen={() => undefined} onNew={() => undefined} onSimilar={() => undefined}
        onRename={async (row, title) => { window.lastListRename = { id: row.id, title } }}
        onArchive={row => { window.lastArchive = row.id }} onInsert={() => undefined} />
    </div>
  </div>
}
createRoot(document.getElementById('app')).render(<App/>)
`

const built = await build({
  stdin: { resolveDir: resolve('.'), sourcefile: 'queries-tree-fixture.tsx', loader: 'tsx', contents: fixture },
  bundle: true, format: 'esm', outfile: resolve(outdir, 'fixture.js'), write: false,
})
await writeFile(resolve(outdir, 'fixture.js'), built.outputFiles.find(file => file.path.endsWith('.js')).text)
await writeFile(resolve(outdir, 'fixture.css'), built.outputFiles.find(file => file.path.endsWith('.css')).text)
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="app"></div><script type="module" src="/fixture.js"></script>')

const server = await startFixtureServer(outdir)
const port = server.address().port
const browser = await launchBrowser()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 900 })
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))
try {
  await page.goto(`http://127.0.0.1:${port}/`)

  const menuSnapshot = async () => page.locator('[role=menu]').last().evaluate(menu => ({
    items: [...menu.querySelectorAll(':scope > button[role=menuitem]')].map(button => ({
      text: (button.textContent || '').replace(/\s+/g, ' ').trim(),
      danger: button.classList.contains('db-stop') || button.classList.contains('db-menu-danger'),
    })),
    separators: menu.querySelectorAll(':scope > [role=separator]').length,
  }))
  // 右键前先把目标滚进视口并等滚动事件落地：locator.click 的 scrollIntoView 晚于 contextmenu 触发时，
  // 浮层的滚动关闭监听会把刚打开的菜单收掉。
  const rightClick = async locator => {
    await locator.scrollIntoViewIfNeeded()
    await page.waitForTimeout(80)
    await locator.click({ button: 'right' })
  }

  for (const name of ['app', 'report', 'empty']) await page.getByRole('button', { name: `展开 ${name}`, exact: true }).click()

  // 右键菜单统一顺序：数据库「新建查询 | 刷新」，查询分组「打开查询列表 → 新建查询 | 刷新」。
  await rightClick(page.locator('.db-schema-node').first().locator(':scope > .db-tree-row'))
  const schemaMenu = await menuSnapshot()
  assert.deepEqual(schemaMenu.items, [{ text: '新建查询', danger: false }, { text: '刷新', danger: false }], '数据库右键菜单应为 新建查询 | 刷新')
  assert.equal(schemaMenu.separators, 1, '数据库右键菜单两组之间应有分隔线')
  await page.getByRole('menuitem', { name: '新建查询', exact: true }).click()
  assert.equal(await page.evaluate(() => window.lastNewQuery), 'app', '数据库右键新建查询应固定传入该库')
  await rightClick(page.locator('.db-schema-node').first().locator(':scope > .db-tree-kids > .db-queries-node > .db-tree-row'))
  const groupMenu = await menuSnapshot()
  assert.deepEqual(groupMenu.items, [{ text: '打开查询列表', danger: false }, { text: '新建查询', danger: false }, { text: '刷新', danger: false }], '查询分组右键菜单应为 打开查询列表 → 新建查询 | 刷新')
  assert.equal(groupMenu.separators, 1, '查询分组右键菜单应有分隔线')
  await page.getByRole('menuitem', { name: '新建查询', exact: true }).click()
  assert.equal(await page.evaluate(() => window.lastNewQuery), 'app', '查询分组新建查询应固定传入所属库')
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
  const schemaCounts = await page.evaluate(() => [...document.querySelectorAll('.db-schema-node')].map(node => node.querySelectorAll(':scope > .db-tree-row > .db-tree-meta-schema').length))
  assert.ok(schemaCounts.every(count => count === 0), `库行不应再渲染常显表/视图计数：${JSON.stringify(schemaCounts)}`)
  const treeBadge = await page.locator('.db-query-node .db-tree-ver').first().evaluate(node => {
    const style = getComputedStyle(node)
    const label = getComputedStyle(node.closest('.db-tree-row')?.querySelector('.db-tree-label') || node)
    return {
      text: node.textContent?.trim(),
      fontSize: parseFloat(style.fontSize),
      height: parseFloat(style.height),
      marginLeft: parseFloat(style.marginLeft),
      surface: style.boxShadow,
      opacity: style.opacity,
      labelFontSize: parseFloat(label.fontSize),
    }
  })
  assert.equal(treeBadge.text, 'v2', '左树查询版本号单独显示')
  assert.ok(treeBadge.fontSize >= 12 && treeBadge.fontSize <= treeBadge.labelFontSize && treeBadge.height <= 16.5 && treeBadge.marginLeft >= 4 && treeBadge.surface !== 'none',
    `左树查询版本号应为 12px 独立角标，不能与名称连成一片：${JSON.stringify(treeBadge)}`)
  assert.equal(treeBadge.opacity, '0', '查询版本默认收起')
  const queryRowForVersion = page.locator('.db-query-node > .db-tree-row').first()
  await queryRowForVersion.hover()
  await page.waitForTimeout(80)
  assert.equal(await queryRowForVersion.locator(':scope > .db-tree-ver').evaluate(node => getComputedStyle(node).opacity), '1', '悬停查询行显示版本')
  await page.mouse.move(4, 4)
  await page.waitForTimeout(80)
  assert.equal(await queryRowForVersion.locator(':scope > .db-tree-ver').evaluate(node => getComputedStyle(node).opacity), '0', '移出查询行后版本恢复收起')
  const groupCount = await page.locator('.db-schema-node').nth(1).locator(':scope > .db-tree-kids > .db-queries-node > .db-tree-row .db-tree-meta').first().evaluate(node => {
    const style = getComputedStyle(node)
    return { text: node.textContent?.trim(), marginLeft: parseFloat(style.marginLeft), fontSize: parseFloat(style.fontSize), height: parseFloat(style.height) }
  })
  assert.ok(groupCount.text === '1' && groupCount.marginLeft >= 4 && groupCount.fontSize >= 12 && groupCount.height <= 16.5, `查询分组折叠计数应为 12px 独立次信息角标，不与分组名粘连：${JSON.stringify(groupCount)}`)
  await page.locator('.db-query-node .db-tree-ver').first().dblclick()
  assert.deepEqual(await page.evaluate(() => window.lastKnowledge), { id: 'q-app', action: 'open' }, '双击查询条目（非名称区）应打开查询')

  // 名称处双击进入内联重命名，回车提交；右键菜单也提供重命名入口。
  await page.locator('.db-query-node .db-tree-label').first().dblclick()
  const treeRename = page.getByRole('textbox', { name: '重命名查询' })
  await treeRename.waitFor()
  assert.equal(await treeRename.inputValue(), 'app 订单', '双击名称应带出当前标题')
  await treeRename.fill('重命名订单')
  await treeRename.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.lastTreeRename), { id: 'q-app', title: '重命名订单' }, '左树回车提交重命名')
  await rightClick(page.locator('.db-query-node .db-tree-row').first())
  const entryMenu = await menuSnapshot()
  assert.deepEqual(entryMenu.items, [
    { text: '打开查询', danger: false }, { text: '插入到当前 SQL 页签', danger: false }, { text: '查看相似…', danger: false },
    { text: '重命名', danger: false }, { text: '刷新', danger: false }, { text: '删除…', danger: true },
  ], 'SQL 树查询条目右键菜单应为 用 → 改 → 态 → 删')
  assert.equal(entryMenu.separators, 3, 'SQL 树查询条目菜单应有 3 条分组分隔线')
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click()
  await page.getByRole('textbox', { name: '重命名查询' }).press('Escape')
  assert.equal(await page.getByRole('textbox', { name: '重命名查询' }).count(), 0, 'Esc 取消内联重命名')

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

  // 查询列表同样支持双击标题与右键菜单重命名。
  await page.locator('#list .db-queries-title-cell').first().dblclick()
  const listRename = page.getByRole('textbox', { name: '重命名查询' })
  await listRename.waitFor()
  await listRename.fill('列表新名称')
  await listRename.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.lastListRename), { id: 'q-app', title: '列表新名称' }, '列表双击标题提交重命名')
  await rightClick(page.locator('#list .db-queries-table tbody tr').first())
  const listMenu = await menuSnapshot()
  assert.deepEqual(listMenu.items, [
    { text: '打开查询', danger: false }, { text: '插入到当前 SQL 页签', danger: false }, { text: '查看相似…', danger: false },
    { text: '重命名', danger: false }, { text: '复制标题', danger: false }, { text: '复制 SQL', danger: false },
    { text: '删除…', danger: true },
  ], '查询列表右键菜单应为 用 → 改 → 复制 → 删')
  assert.equal(listMenu.separators, 3, '查询列表菜单应有 3 条分组分隔线')
  await page.getByRole('menuitem', { name: '删除…', exact: true }).click()
  assert.equal(await page.evaluate(() => window.lastArchive), 'q-app', '列表行右键「删除…」应触发删除动作')

  assert.deepEqual(pageErrors, [], '渲染不应抛错')
  console.log('PASS 库下分类为 表/视图/查询 且查询排最后；查询分组只显示本库条目；分组点击带作用域；历史条目靠「未归属」筛选暴露')
  console.log(JSON.stringify({ hierarchy, state }, null, 2))
} finally {
  await browser.close()
  await new Promise(done => server.close(done))
}
