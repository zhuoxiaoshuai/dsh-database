import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { launchBrowser } from './lib/browser.mjs'
import { startFixtureServer } from './lib/fixture-server.mjs'

const outdir = await mkdtemp(join(tmpdir(), 'dsh-page-find-'))
const fixture = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { PageFind } from './src/client/workspace/page-find/page-find.tsx'
import './src/client/style.css'

function App() {
  const [active, setActive] = React.useState('a')
  const [extra, setExtra] = React.useState(['订单动态'])
  const [dockLine, setDockLine] = React.useState('右栏占位')
  const shellRef = React.useRef(null)
  React.useEffect(() => {
    const onDefault = event => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') event.preventDefault()
    }
    const onStop = event => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') event.stopPropagation()
    }
    const defaultNode = document.getElementById('custom-default')
    const stopNode = document.getElementById('custom-stop')
    defaultNode?.addEventListener('keydown', onDefault)
    stopNode?.addEventListener('keydown', onStop, true)
    return () => {
      defaultNode?.removeEventListener('keydown', onDefault)
      stopNode?.removeEventListener('keydown', onStop, true)
    }
  }, [])
  return <div className="db-workbench" style={{ height: '100vh', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      <button id="focus-target">保持焦点</button>
      <button id="switch-a" onClick={() => setActive('a')}>切到 A</button>
      <button id="switch-b" onClick={() => setActive('b')}>切到 B</button>
      <button id="add-dynamic" onClick={() => setExtra(list => [...list, '订单动态'])}>追加动态</button>
      <button id="dock-update" onClick={() => setDockLine('右栏结构目标')}>更新右栏</button>
      <div id="custom-default" tabIndex={0} style={{ padding: '4px 8px', border: '1px solid #ccc' }}>默认拦截占位</div>
      <div id="custom-stop" tabIndex={0} style={{ padding: '4px 8px', border: '1px solid #ccc' }}>冒泡拦截占位</div>
    </div>
    <section ref={shellRef} className="db-shell" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div className="db-shell-body" style={{ flex: 1, minHeight: 0, display: 'flex', gap: 8, overflow: 'hidden' }}>
        <aside className="db-object-sidebar" style={{ width: 180, flexShrink: 0, display: 'block', margin: 0, padding: 0 }}>
          <div id="left-tree" style={{ height: 260, overflowY: 'auto', border: '1px solid var(--db-line)' }}>
            <div style={{ height: 320 }}>左树顶部占位</div>
            <div id="tree-target">左树定位目标</div>
            <div style={{ height: 80 }}>左树底部占位</div>
          </div>
        </aside>
        <div className="db-shell-pane" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <div className="db-task-strip" style={{ width: 160, flexShrink: 0 }}>
            <div id="tab-scroller" className="db-tab-scroller" style={{ width: 160, overflowX: 'auto', whiteSpace: 'nowrap' }}>
              <div style={{ width: 420, paddingLeft: 260, flexShrink: 0 }}>页签定位目标</div>
            </div>
          </div>
          <div className="db-shell-row" style={{ display: 'flex', flex: 1, minHeight: 0, height: 420 }}>
            <div className="db-tab-stage" style={{ flex: 1, minWidth: 0, border: '1px solid var(--db-line)', overflow: 'hidden' }}>
      <div hidden={active !== 'a'} className="db-tab-slot" id="page-a">
        <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h1 style={{ margin: 0, fontSize: 16 }}>订单管理</h1>
            <button type="button">创建订单</button>
          </div>
          <div id="outer" style={{ height: 180, overflowY: 'auto', border: '1px solid var(--db-line)', flex: 'none' }}>
            <div style={{ height: 260 }}>外层顶部占位</div>
            <div id="inner" style={{ height: 100, overflowY: 'auto', border: '1px solid var(--db-line)' }}>
              <div style={{ height: 180 }}>内层顶部占位</div>
              <div>嵌套订单命中</div>
              <div style={{ height: 80 }}>内层底部占位</div>
            </div>
            <div style={{ height: 260 }}>外层底部占位</div>
          </div>
          <div id="horizontal" style={{ width: 260, overflowX: 'auto', border: '1px solid var(--db-line)', flex: 'none' }}>
            <div style={{ width: 900, paddingLeft: 480 }}>横向订单命中</div>
          </div>
          <div className="cm-editor">编辑器里的订单</div>
          <div className="db-query-result-grid">结果网格里的订单</div>
          <div aria-hidden="true">隐藏的订单</div>
          <div data-page-find="off">豁免的订单</div>
          <div style={{ display: 'none' }}>不可见的订单</div>
          <div id="dynamic">{extra.map((item, index) => <div key={index}>{item}</div>)}</div>
        </div>
      </div>
      <div hidden={active !== 'b'} className="db-tab-slot" id="page-b">
        <div style={{ padding: 12 }}>
          <h1 style={{ margin: 0, fontSize: 16 }}>订单回收站</h1>
          <div>第二页唯一目标</div>
        </div>
      </div>
      <PageFind scopeRef={shellRef} activeKey={active} />
            </div>
            <div className="db-object-home-detail is-open" style={{ width: 240, flexShrink: 0 }}>
              <div id="right-detail" className="db-detail-panel" style={{ display: 'block', width: 240, height: 260, overflowY: 'auto', border: '1px solid var(--db-line)' }}>
                <div style={{ height: 320, flexShrink: 0 }}>详情顶部占位</div>
                <div id="dock-target" style={{ flexShrink: 0 }}>{dockLine}</div>
                <div style={{ height: 80, flexShrink: 0 }}>详情底部占位</div>
              </div>
            </div>
          </div>
          <footer className="db-shell-status" style={{ flexShrink: 0 }}><span id="status-target">状态栏定位目标</span></footer>
        </div>
      </div>
    </section>
    <div id="modal" role="dialog" aria-modal="true" style={{ display: 'none', position: 'fixed', inset: 0, background: 'rgba(0,0,0,.2)' }}>弹窗里的订单</div>
  </div>
}

createRoot(document.getElementById('app')).render(<App/>)
`

let browser
let server
try {
  const built = await build({
    stdin: { resolveDir: resolve('.'), sourcefile: 'page-find-fixture.tsx', loader: 'tsx', contents: fixture },
    bundle: true,
    format: 'esm',
    outfile: join(outdir, 'fixture.js'),
    write: false,
  })
  await writeFile(join(outdir, 'fixture.js'), built.outputFiles.find(file => file.path.endsWith('.js')).text)
  await writeFile(join(outdir, 'fixture.css'), built.outputFiles.find(file => file.path.endsWith('.css')).text)
  await writeFile(join(outdir, 'index.html'), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="app"></div><script type="module" src="/fixture.js"></script>')

  server = await startFixtureServer(outdir)
  browser = await launchBrowser()
  const page = await browser.newPage()
  await page.setViewportSize({ width: 1280, height: 900 })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.evaluate(() => {
    window.__pageFindRanges = name => {
      const highlight = globalThis.CSS?.highlights?.get(name)
      if (!highlight) return []
      return typeof highlight.values === 'function' ? [...highlight.values()] : [...highlight]
    }
  })
  const waitCount = label => page.waitForFunction(
    expected => document.querySelector('.db-page-find-count')?.textContent?.trim() === expected,
    label,
    { timeout: 2000 },
  )
  const nextFrame = () => page.evaluate(() => new Promise(resolveFrame => requestAnimationFrame(() => resolveFrame())))
  const highlights = () => page.evaluate(() => {
    const all = window.__pageFindRanges('db-page-find')
    const current = window.__pageFindRanges('db-page-find-current')
    return {
      totalHighlight: all.length,
      currentHighlight: current.length,
      texts: all.map(range => range.toString()),
      currentText: current.map(range => range.toString()),
    }
  })

  // 普通区域 Ctrl+F 打开当前页面查找条，不是弹框、不带遮罩。
  await page.click('#focus-target')
  await page.keyboard.press('Control+f')
  await page.locator('.db-page-find').waitFor()
  assert.equal(await page.locator('.db-overlay').count(), 0, '当前页面查找不应创建弹框遮罩')
  assert.equal(await page.locator('.db-modal-backdrop').count(), 0, '当前页面查找不应有弹框背景')
  assert.equal(await page.evaluate(() => document.activeElement?.matches('.db-page-find-input')), true, '打开后输入框应获得焦点')
  const barStyle = await page.locator('.db-page-find').evaluate(element => {
    const style = getComputedStyle(element)
    const bar = element.getBoundingClientRect()
    const stage = element.closest('.db-tab-stage').getBoundingClientRect()
    return {
      position: style.position,
      height: bar.height,
      topOffset: bar.top - stage.top,
      rightOffset: stage.right - bar.right,
    }
  })
  assert.equal(barStyle.position, 'absolute')
  assert.ok(Math.abs(barStyle.height - 38) < 1 && barStyle.topOffset >= 8 && barStyle.topOffset <= 16 && barStyle.rightOffset >= 8 && barStyle.rightOffset <= 20,
    `查找条应浮在当前页面右上角：${JSON.stringify(barStyle)}`)

  // 输入即搜：计数、双层高亮与 DOM 不变。
  const beforeHtml = await page.locator('#page-a').evaluate(element => element.innerHTML)
  await page.locator('.db-page-find-input').fill('订单')
  await waitCount('1 / 5')
  const firstHighlights = await highlights()
  assert.equal(firstHighlights.totalHighlight, 5, '只统计可见普通内容')
  assert.equal(firstHighlights.currentHighlight, 1)
  assert.deepEqual(firstHighlights.currentText, ['订单'])
  assert.equal(await page.locator('#page-a').evaluate(element => element.innerHTML), beforeHtml, '高亮不应改写页面 DOM')

  // Enter / Shift+Enter / 按钮都能循环跳转。
  await page.locator('.db-page-find-input').press('Enter')
  await waitCount('2 / 5')
  assert.equal((await highlights()).currentText[0], '订单')
  await page.locator('.db-page-find-input').press('Shift+Enter')
  await waitCount('1 / 5')
  await page.getByRole('button', { name: '下一个', exact: true }).click()
  await waitCount('2 / 5')
  await page.getByRole('button', { name: '上一个', exact: true }).click()
  await waitCount('1 / 5')

  // 无结果与恢复。
  await page.locator('.db-page-find-input').fill('不存在的内容')
  await waitCount('无结果')
  assert.equal(await page.getByRole('button', { name: '下一个', exact: true }).isDisabled(), true)
  assert.equal((await highlights()).totalHighlight, 0)
  await page.locator('.db-page-find-input').fill('订单')
  await waitCount('1 / 5')

  // 嵌套纵向滚动容器：当前命中进入可视区域。
  await page.locator('.db-page-find-input').fill('嵌套订单')
  await waitCount('1 / 1')
  const nestedScroll = await (await page.waitForFunction(() => {
    const outer = document.querySelector('#outer')
    const inner = document.querySelector('#inner')
    const current = window.__pageFindRanges('db-page-find-current')[0]
    if (!outer || !inner || !current) return null
    const hit = current.getBoundingClientRect()
    const innerBox = inner.getBoundingClientRect()
    const outerBox = outer.getBoundingClientRect()
    if (!(outer.scrollTop > 0 && inner.scrollTop > 0)) return null
    if (!(hit.top >= innerBox.top - 1 && hit.bottom <= innerBox.bottom + 1)) return null
    if (!(hit.top >= outerBox.top - 1 && hit.bottom <= outerBox.bottom + 1)) return null
    return { outerTop: outer.scrollTop, innerTop: inner.scrollTop }
  }, null, { timeout: 2000 })).jsonValue()
  assert.ok(nestedScroll.outerTop > 0 && nestedScroll.innerTop > 0)

  // 横向滚动容器：当前命中横向进入可视区域。
  await page.locator('.db-page-find-input').fill('横向订单')
  await waitCount('1 / 1')
  const horizontalScroll = await (await page.waitForFunction(() => {
    const box = document.querySelector('#horizontal')
    const current = window.__pageFindRanges('db-page-find-current')[0]
    if (!box || !current) return null
    const hit = current.getBoundingClientRect()
    const boxRect = box.getBoundingClientRect()
    if (!(box.scrollLeft > 0)) return null
    if (!(hit.left >= boxRect.left - 1 && hit.right <= boxRect.right + 1)) return null
    return box.scrollLeft
  }, null, { timeout: 2000 })).jsonValue()
  assert.ok(horizontalScroll > 0)

  // 工作区右侧展开的详情框属于当前页面查找范围：内容动态出现后计入命中，并滚入详情框可视区。
  await page.locator('.db-page-find-input').fill('右栏结构目标')
  await waitCount('无结果')
  await page.click('#dock-update')
  await waitCount('1 / 1')
  const dockResult = await page.waitForFunction(() => {
    const dock = document.querySelector('#right-detail')
    const current = window.__pageFindRanges('db-page-find-current')[0]
    if (!dock || !current) return null
    const hit = current.getBoundingClientRect()
    const box = dock.getBoundingClientRect()
    if (!(dock.scrollTop > 0)) return null
    if (!(hit.top >= box.top - 1 && hit.bottom <= box.bottom + 1)) return null
    return { text: current.toString(), scrollTop: dock.scrollTop }
  }, null, { timeout: 2000 })
  assert.deepEqual(await dockResult.jsonValue().then(value => value.text), '右栏结构目标')
  assert.equal((await highlights()).totalHighlight, 1)

  // 左侧连接树属于工作台壳层：可命中并纵向滚入树可视区。
  await page.locator('.db-page-find-input').fill('左树定位目标')
  await waitCount('1 / 1')
  const treeResult = await page.waitForFunction(() => {
    const tree = document.querySelector('#left-tree')
    const current = window.__pageFindRanges('db-page-find-current')[0]
    if (!tree || !current) return null
    const hit = current.getBoundingClientRect()
    const box = tree.getBoundingClientRect()
    if (!(tree.scrollTop > 0)) return null
    if (!(hit.top >= box.top - 1 && hit.bottom <= box.bottom + 1)) return null
    return { text: current.toString(), scrollTop: tree.scrollTop }
  }, null, { timeout: 2000 })
  assert.equal((await treeResult.jsonValue()).text, '左树定位目标')

  // 顶部页签栏属于工作台壳层：可命中并横向滚入页签可视区。
  await page.locator('.db-page-find-input').fill('页签定位目标')
  await waitCount('1 / 1')
  const tabResult = await page.waitForFunction(() => {
    const scroller = document.querySelector('#tab-scroller')
    const current = window.__pageFindRanges('db-page-find-current')[0]
    if (!scroller || !current) return null
    const hit = current.getBoundingClientRect()
    const box = scroller.getBoundingClientRect()
    if (!(scroller.scrollLeft > 0)) return null
    if (!(hit.left >= box.left - 1 && hit.right <= box.right + 1)) return null
    return { text: current.toString(), scrollLeft: scroller.scrollLeft }
  }, null, { timeout: 2000 })
  assert.equal((await tabResult.jsonValue()).text, '页签定位目标')

  // 底部状态栏属于工作台壳层。
  await page.locator('.db-page-find-input').fill('状态栏定位目标')
  await waitCount('1 / 1')
  assert.deepEqual((await highlights()).currentText, ['状态栏定位目标'])

  await page.locator('.db-page-find-input').fill('订单')
  await waitCount('1 / 5')

  // 动态追加/删除文本后计数自动重算。
  await page.locator('.db-page-find-input').fill('订单')
  await waitCount('1 / 5')
  await page.click('#add-dynamic')
  await waitCount('1 / 6')
  assert.equal((await highlights()).totalHighlight, 6)
  await page.evaluate(() => document.querySelector('#dynamic')?.lastElementChild?.remove())
  await waitCount('1 / 5')

  // 连续快速 DOM 变更按节流窗口合并扫描：仍有最终结果，但不会每帧全量重算。
  await page.evaluate(() => {
    window.__pageFindCountUpdates = []
    const count = document.querySelector('.db-page-find-count')
    const observer = new MutationObserver(() => window.__pageFindCountUpdates.push(count.textContent.trim()))
    observer.observe(count, { childList: true, characterData: true, subtree: true })
    window.__pageFindCountObserver = observer
  })
  await page.evaluate(async () => {
    const host = document.querySelector('#dynamic')
    for (let index = 0; index < 12; index += 1) {
      const node = document.createElement('div')
      node.className = 'dynamic-burst'
      node.textContent = `连续动态${index} 订单`
      host.appendChild(node)
      await new Promise(resolveFrame => requestAnimationFrame(resolveFrame))
    }
  })
  await waitCount('1 / 17')
  const countUpdates = await page.evaluate(() => {
    window.__pageFindCountObserver?.disconnect()
    return window.__pageFindCountUpdates.length
  })
  assert.ok(countUpdates <= 5, `连续变更应节流合并扫描（实际刷新 ${countUpdates} 次）`)
  assert.equal((await highlights()).totalHighlight, 17)
  await page.evaluate(() => { for (const node of document.querySelectorAll('.dynamic-burst')) node.remove() })
  await waitCount('1 / 5')

  // 切换活动页签后在新页面重跑已有查询，隐藏页签不参与匹配。
  await page.click('#switch-b')
  await waitCount('1 / 1')
  assert.equal(await page.locator('.db-page-find-input').inputValue(), '订单')
  assert.equal((await highlights()).currentText[0], '订单')
  await page.click('#switch-a')
  await waitCount('1 / 5')

  // Esc 关闭并清理高亮、恢复原焦点；重开保留关键词并全选。
  await page.click('#focus-target')
  await page.locator('.db-page-find-input').click()
  await page.locator('.db-page-find-input').press('Escape')
  await page.locator('.db-page-find').waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'focus-target', 'Esc 应恢复打开前焦点')
  assert.equal((await highlights()).totalHighlight, 0, '关闭后应清除全部高亮')
  assert.equal((await highlights()).currentHighlight, 0, '关闭后应清除当前高亮')
  await page.keyboard.press('Control+f')
  await page.locator('.db-page-find').waitFor()
  const reopened = await page.locator('.db-page-find-input').evaluate(element => ({ value: element.value, start: element.selectionStart, end: element.selectionEnd }))
  assert.deepEqual(reopened, { value: '订单', start: 0, end: 2 })

  // 已有自定义查找：preventDefault / stopPropagation 均优先，页面查找不抢。
  await page.locator('.db-page-find-input').press('Escape')
  await page.locator('.db-page-find').waitFor({ state: 'detached' })

  // 选中文本后 Ctrl+F：选区文本直接带入页面查找框并定位命中。
  await page.evaluate(() => {
    const heading = document.querySelector('#page-a h1')
    const range = document.createRange()
    range.selectNodeContents(heading)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await page.keyboard.press('Control+f')
  await page.locator('.db-page-find').waitFor()
  await waitCount('1 / 1')
  const prefilled = await page.locator('.db-page-find-input').evaluate(element => ({ value: element.value, start: element.selectionStart, end: element.selectionEnd }))
  assert.deepEqual(prefilled, { value: '订单管理', start: 0, end: 4 })
  assert.deepEqual((await highlights()).currentText, ['订单管理'])

  // 查找条已打开时重新选中页面文本再 Ctrl+F：关键词和全选框一起更新。
  await page.evaluate(() => {
    document.activeElement instanceof HTMLElement && document.activeElement.blur()
    const target = document.querySelector('#tree-target')
    const range = document.createRange()
    range.selectNodeContents(target)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await page.keyboard.press('Control+f')
  await waitCount('1 / 1')
  assert.equal(await page.locator('.db-page-find-input').inputValue(), '左树定位目标')
  assert.deepEqual(await page.locator('.db-page-find-input').evaluate(element => [element.selectionStart, element.selectionEnd]), [0, 6])
  await page.locator('.db-page-find-input').press('Escape')
  await page.locator('.db-page-find').waitFor({ state: 'detached' })
  await page.evaluate(() => window.getSelection()?.removeAllRanges())

  await page.focus('#custom-default')
  await page.keyboard.press('Control+f')
  await nextFrame()
  assert.equal(await page.locator('.db-page-find').count(), 0, 'defaultPrevented 的自定义查找应优先')
  await page.focus('#custom-stop')
  await page.keyboard.press('Control+f')
  await nextFrame()
  assert.equal(await page.locator('.db-page-find').count(), 0, 'stopPropagation 的自定义查找应优先')
  await page.focus('#focus-target')
  await page.keyboard.press('Control+f')
  await page.locator('.db-page-find').waitFor()

  // 可见模态弹窗存在时不抢 Ctrl+F。
  await page.locator('.db-page-find-input').press('Escape')
  await page.evaluate(() => { document.getElementById('modal').style.display = 'block' })
  await page.focus('#focus-target')
  await page.keyboard.press('Control+f')
  await nextFrame()
  assert.equal(await page.locator('.db-page-find').count(), 0, '模态弹窗打开时不应触发页面查找')
  await page.evaluate(() => { document.getElementById('modal').style.display = 'none' })
  await page.keyboard.press('Control+f')
  await page.locator('.db-page-find').waitFor()

  assert.deepEqual(pageErrors, [], `页面不应抛出异常：${pageErrors.join(' | ')}`)
  console.log('PASS page-find-ui-acceptance')
} finally {
  await browser?.close().catch(() => {})
  if (server) await new Promise(resolveClose => server.close(resolveClose))
  await rm(outdir, { recursive: true, force: true })
}