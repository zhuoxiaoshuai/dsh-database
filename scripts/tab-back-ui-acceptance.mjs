import { launchBrowser } from './lib/browser.mjs'
import { startFixtureServer } from './lib/fixture-server.mjs'

import { resolve } from 'node:path'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'

const outdir = resolve('artifacts/ui/tab-back')
await mkdir(outdir, { recursive: true })
await build({
  stdin: {
    resolveDir: resolve('.'),
    sourcefile: 'tab-back-fixture.tsx',
    loader: 'tsx',
    contents: `
      import React, { useEffect, useRef, useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { useWorkspaceNavigation } from './src/client/workspace/source/workspace-navigation.ts'
      import { TabHost } from './src/client/workspace/tab-host.tsx'
      import { TabBackButton, useTabBackLocation } from './src/client/workspace/tab-back.tsx'
      import './src/client/style.css'

      function FixtureTab({ tab, nav }: { tab: { id: string; name?: string }; nav: ReturnType<typeof useWorkspaceNavigation> }) {
        const [page, setPage] = useState(0)
        const [draft, setDraft] = useState('')
        useTabBackLocation('fixture:page', {
          key: String(page),
          data: { page },
          label: '页 ' + page,
        }, data => {
          setPage(Number((data as { page: number }).page))
          return true
        })
        return <section className="tab-back-page" data-tab={tab.id}>
          <div className="tab-back-first-row">
            <TabBackButton />
            <strong className="tab-back-title">{tab.name} · 页 {page}</strong>
          </div>
          <div className="tab-back-body">
            <button type="button" data-action="next" onClick={() => setPage(value => value + 1)}>下一页</button>
            <button type="button" data-action="open-b" onClick={() => nav.open({ id: 'b', kind: 'query', name: 'B' })}>打开 B</button>
            <input aria-label="草稿" value={draft} onChange={event => setDraft(event.target.value)} />
          </div>
        </section>
      }

      function App() {
        const nav = useWorkspaceNavigation()
        const started = useRef(false)
        useEffect(() => {
          if (started.current) return
          started.current = true
          nav.setTabs([{ id: 'a', kind: 'query', name: 'A' }])
          nav.setActive('a')
        }, [nav])
        return <div className="db-workbench tab-back-fixture">
          <output id="fixture-active" hidden>{nav.active}</output>
          <div className="tab-back-strip">
            {nav.tabs.map(tab => <button key={tab.id} type="button" data-tab-button={tab.id} onClick={() => nav.setActive(tab.id)}>{tab.name}</button>)}
            <button type="button" data-action="close-a" onClick={() => nav.close('a')}>关闭 A</button>
          </div>
          <TabHost
            tabs={nav.tabs}
            active={nav.active}
            navigation={nav}
            renderTab={tab => <FixtureTab tab={tab} nav={nav} />}
          />
        </div>
      }
      createRoot(document.getElementById('app')).render(<App />)
    `,
  },
  bundle: true,
  format: 'esm',
  outdir,
  entryNames: 'fixture',
  assetNames: 'fixture',
})
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}.tab-back-fixture{height:100%;display:flex;flex-direction:column}.tab-back-strip{display:flex;gap:6px;height:40px;align-items:center;padding:0 8px;border-bottom:1px solid var(--db-line)}.db-tab-slot{flex:1;min-height:0}.tab-back-page{height:100%;display:flex;flex-direction:column}.tab-back-first-row{display:flex;align-items:center;gap:4px;height:36px;padding:0 8px;border-bottom:1px solid var(--db-line)}.tab-back-body{display:flex;gap:8px;padding:12px}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
const url = `http://127.0.0.1:${server.address().port}/`
const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 1200, height: 720 } })
const errors = []
page.on('pageerror', error => errors.push(error.message))

const activeSlot = () => page.locator('.db-tab-slot:not([hidden])')
const backButton = () => activeSlot().locator('.db-tab-back')
const titleText = () => activeSlot().locator('.tab-back-title').textContent()
const waitTitle = text => page.waitForFunction(expected => document.querySelector('.db-tab-slot:not([hidden]) .tab-back-title')?.textContent === expected, text)

try {
  await page.goto(url)
  await waitTitle('A · 页 0')

  // 控件：第一行最左侧 24×24；无历史禁用但保留占位，启用前后标题位置不跳。
  const button = backButton()
  const box = await button.boundingBox()
  assert.equal(Math.round(box.width), 24)
  assert.equal(Math.round(box.height), 24)
  assert.equal(await button.isDisabled(), true)
  const titleBefore = await activeSlot().locator('.tab-back-title').boundingBox()
  const rowHeight = (await activeSlot().locator('.tab-back-first-row').boundingBox()).height
  assert.equal(Math.round(rowHeight), 36)
  assert.ok(Math.abs(box.y + box.height / 2 - (titleBefore.y + titleBefore.height / 2)) <= 1, '返回按钮与标题垂直居中对齐')
  assert.ok(box.x <= titleBefore.x, '返回按钮位于标题左侧')

  // 草稿在页面内跳转和返回后保持不变。
  await activeSlot().getByLabel('草稿').fill('draft-keep')
  await activeSlot().locator('[data-action="next"]').click()
  await waitTitle('A · 页 1')
  assert.equal(await button.isDisabled(), false)
  const titleAfter = await activeSlot().locator('.tab-back-title').boundingBox()
  assert.ok(Math.abs(titleAfter.x - titleBefore.x) <= 0.5, '按钮启用后标题不发生水平跳动')
  await button.click()
  await waitTitle('A · 页 0')
  assert.equal(await button.isDisabled(), true)
  assert.equal(await activeSlot().getByLabel('草稿').inputValue(), 'draft-keep')

  // 无上限：连续 50 次前进后可逐次返回 50 次。
  for (let index = 1; index <= 50; index += 1) {
    await activeSlot().locator('[data-action="next"]').click()
    await waitTitle(`A · 页 ${index}`)
  }
  for (let index = 50; index >= 1; index -= 1) {
    await button.click()
    await waitTitle(`A · 页 ${index - 1}`)
  }
  assert.equal(await button.isDisabled(), true)

  // 跨页签：动作打开 B 带 origin，返回切回 A 并清空 origin；页签条切换不写 origin。
  await activeSlot().locator('[data-action="open-b"]').click()
  await waitTitle('B · 页 0')
  assert.equal(await page.locator('#fixture-active').textContent(), 'b')
  assert.equal(await backButton().isDisabled(), false)
  await backButton().click()
  await waitTitle('A · 页 0')
  assert.equal(await page.locator('#fixture-active').textContent(), 'a')
  await page.locator('[data-tab-button="b"]').click()
  await waitTitle('B · 页 0')
  assert.equal(await backButton().isDisabled(), true, '页签条切换不能写入来源')
  await activeSlot().locator('[data-action="next"]').click()
  await waitTitle('B · 页 1')
  await backButton().click()
  await waitTitle('B · 页 0')
  assert.equal(await backButton().isDisabled(), true)

  // 关闭来源页签后 origin 失效，返回按钮禁用且不抛错。
  await page.locator('[data-tab-button="a"]').click()
  await waitTitle('A · 页 0')
  await activeSlot().locator('[data-action="open-b"]').click()
  await waitTitle('B · 页 0')
  assert.equal(await backButton().isDisabled(), false)
  await page.locator('[data-action="close-a"]').click()
  await waitTitle('B · 页 0')
  assert.equal(await backButton().isDisabled(), true)

  // 多宽度无横向溢出，且活动页签始终只有一个返回按钮。
  for (const width of [1440, 1024, 640]) {
    await page.setViewportSize({ width, height: 720 })
    assert.equal(await activeSlot().locator('.db-tab-back').count(), 1)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    assert.equal(overflow, false, `${width}px 不应横向溢出`)
  }

  assert.deepEqual(errors, [])
  console.log(JSON.stringify({
    status: 'PASS',
    checks: ['24×24 按钮占位对齐不跳动', '50 次无上限返回', '草稿保持不变', '跨页签 origin 与关闭失效', '页签条切换不写 origin', '1440/1024/640 无横向溢出'],
    pageErrors: errors,
  }))
} finally {
  await browser.close()
  server.close()
  await rm(outdir, { recursive: true, force: true })
}