import { launchBrowser } from './lib/browser.mjs'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'

// 页签右键批量关闭：钉住页签不参与、顺序串行、脏页签取消后立即停止后续关闭。
const outdir = resolve('artifacts/ui/tab-bulk-close')
await mkdir(outdir, { recursive: true })

const fixture = `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { WorkspaceTabs } from './src/client/workspace/parts/layout/workspace-tabs.tsx'
import './src/client/style.css'

const INITIAL = [
  { id: 'objects', kind: 'objects', label: '对象', pinned: true, closable: false },
  { id: 'ai', kind: 'ai', label: 'AI', pinned: true, closable: false },
  { id: 'sql1', kind: 'sql', label: 'SQL 1', closable: true },
  { id: 'sql2', kind: 'sql', label: 'SQL 2', closable: true, dirty: true },
  { id: 'sql3', kind: 'sql', label: 'SQL 3', closable: true },
  { id: 'sql4', kind: 'sql', label: 'SQL 4', closable: true },
]
function App() {
  const [tabs, setTabs] = useState(INITIAL)
  const [active, setActive] = useState('sql2')
  const remove = id => setTabs(previous => previous.filter(tab => tab.id !== id))
  const closeMany = ids => {
    window.closedBatches = [...ids]
    for (const id of ids) {
      if (window.cancelId === id) break
      remove(id)
    }
  }
  return <div className="db-workbench" style={{ height: '100%' }}>
    <WorkspaceTabs tabs={tabs} active={active} onActivate={setActive} onClose={remove} onCloseMany={closeMany} />
  </div>
}
createRoot(document.getElementById('app')).render(<App/>)
`

await writeFile(resolve(outdir, 'fixture.js'), (await build({
  stdin: { resolveDir: resolve('.'), sourcefile: 'tab-bulk-close-fixture.tsx', loader: 'tsx', contents: fixture },
  bundle: true, format: 'esm', outfile: resolve(outdir, 'fixture.js'), write: false,
})).outputFiles[0].text)
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><meta charset="utf-8"><div id="app"></div><script type="module" src="/fixture.js"></script>')

const server = await startFixtureServer(outdir)
const port = server.address().port
const browser = await launchBrowser()
const page = await browser.newPage()
await page.setViewportSize({ width: 1280, height: 400 })
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))
const labels = () => page.evaluate(() => [...document.querySelectorAll('.db-query-tab .db-task-label')].map(node => node.textContent.trim()))
const openMenu = async tab => {
  await page.locator('.db-query-tab', { hasText: tab }).first().click({ button: 'right' })
  await page.getByRole('menu', { name: '页签操作' }).waitFor()
}
const menuItem = name => page.getByRole('menuitem', { name, exact: true })

try {
  await page.goto(`http://127.0.0.1:${port}/`)
  await page.waitForSelector('.db-query-tab')

  // 钉住页签不参与：右键不弹菜单。
  await page.locator('.db-query-tab', { hasText: '对象' }).first().click({ button: 'right' })
  assert.equal(await page.getByRole('menu', { name: '页签操作' }).count(), 0, '钉住页签不得出现批量关闭菜单')

  // 关闭其他：只关非钉住页签，目标页签保留。
  await openMenu('SQL 2')
  await menuItem('关闭其他').click()
  assert.deepEqual(await page.evaluate(() => window.closedBatches), ['sql1', 'sql3', 'sql4'])
  assert.deepEqual(await labels(), ['对象', 'AI', 'SQL 2'], '关闭其他必须保留钉住页签与目标页签')

  // 关闭右侧 / 左侧 / 全部（每次重载恢复初始集合）。
  await page.reload(); await page.waitForSelector('.db-query-tab')
  await openMenu('SQL 2')
  await menuItem('关闭右侧').click()
  assert.deepEqual(await page.evaluate(() => window.closedBatches), ['sql3', 'sql4'])
  assert.deepEqual(await labels(), ['对象', 'AI', 'SQL 1', 'SQL 2'])

  await page.reload(); await page.waitForSelector('.db-query-tab')
  await openMenu('SQL 3')
  await menuItem('关闭左侧').click()
  assert.deepEqual(await page.evaluate(() => window.closedBatches), ['sql1', 'sql2'])
  assert.deepEqual(await labels(), ['对象', 'AI', 'SQL 3', 'SQL 4'])

  await page.reload(); await page.waitForSelector('.db-query-tab')
  await openMenu('SQL 3')
  await menuItem('关闭全部').click()
  assert.deepEqual(await page.evaluate(() => window.closedBatches), ['sql1', 'sql2', 'sql3', 'sql4'])
  assert.deepEqual(await labels(), ['对象', 'AI'], '关闭全部只关可关闭页签')

  // 脏页签取消：批量关闭在取消处停止，后续页签保持原样。
  await page.reload(); await page.waitForSelector('.db-query-tab')
  await page.evaluate(() => { window.cancelId = 'sql2' })
  await openMenu('SQL 3')
  await menuItem('关闭左侧').click()
  assert.deepEqual(await page.evaluate(() => window.closedBatches), ['sql1', 'sql2'], '脏页签也必须进入确认序列')
  assert.deepEqual(await labels(), ['对象', 'AI', 'SQL 2', 'SQL 3', 'SQL 4'], '取消后不得继续关闭后续页签')

  // 单页签「关闭」仍走同一入口。
  await page.reload(); await page.waitForSelector('.db-query-tab')
  await openMenu('SQL 2')
  await menuItem('关闭').click()
  assert.deepEqual(await labels(), ['对象', 'AI', 'SQL 1', 'SQL 3', 'SQL 4'])

  assert.deepEqual(pageErrors, [], '渲染不应抛错')
  console.log('PASS 页签右键支持 关闭/关闭其他/关闭左侧/关闭右侧/关闭全部；钉住页签不参与；脏页签取消即停止')
} finally {
  await browser.close()
  await new Promise(done => server.close(done))
}
