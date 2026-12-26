import { launchBrowser } from './lib/browser.mjs'
import { startFixtureServer } from './lib/fixture-server.mjs'

import { resolve } from 'node:path'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'

const outdir = resolve('artifacts/ui/connection-tree')
await mkdir(outdir, { recursive: true })

await build({
  stdin: {
    resolveDir: resolve('.'),
    sourcefile: 'connection-tree-fixture.tsx',
    loader: 'tsx',
    contents: `
      import React, { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { ConnectionTreeList } from './src/client/workspace/shell/connection-tree-list.tsx'
      import { ConnectionTreeBranch } from './src/client/workspace/shell/connection-tree-branch.tsx'
      import './src/client/style.css'

      const conn = (id, name, folderId, dialect = 'mysql') => ({
        id, name, dialect, environment: 'sit', database: 'app', live: id !== 'c5',
        settings: id === 'c1'
          ? { host: 'analytics-db-primary.internal.example.com', port: 3306, username: 'orders_reader_account_name', database: 'app' }
          : { host: 'localhost', port: 3306, username: 'root', database: 'app' },
        ...(folderId ? { folderId } : {}),
      })
      const initialFolders = [
        { id: 'f1', name: '生产库' },
        { id: 'f2', name: '子文件夹', parentId: 'f1' },
        { id: 'f3', name: '测试库' },
        { id: 'f4', name: '空文件夹' },
      ]
      const initialConnections = [
        conn('c0', '概览'),
        conn('c1', '订单查询'),
        conn('c2', '报表', 'f1'),
        conn('c3', '日志', 'f1'),
        conn('c4', '备份', 'f2'),
        conn('c5', '临时', 'f3', 'postgresql'),
      ]
      function Fixture() {
        const [connections, setConnections] = useState(initialConnections)
        const [folders, setFolders] = useState(initialFolders)
        const [expandedIds, setExpandedIds] = useState([])
        const [calls, setCalls] = useState([])
        const [menu, setMenu] = useState()
        const toggleExpanded = id => setExpandedIds(ids => ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id])
        return <div className="db-workbench" style={{ height: '100%' }}>
          <div className="db-shell-body">
            <div className="db-object-sidebar" style={{ width: 257 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gridColumn: 1, gridRow: 2, minHeight: 0, overflow: 'visible' }}>
                <ConnectionTreeList
                  connections={connections}
                  folders={folders}
                  activeId="c1"
                  search=""
                  onAddConnection={folderId => setCalls(list => [...list, { addConnection: folderId || '' }])}
                  onDeleteMany={selection => setCalls(list => [...list, { delete: selection }])}
                  onCollapseAll={() => setExpandedIds([])}
                  onArrange={(nextConnections, nextFolders) => {
                    setConnections(nextConnections)
                    setFolders(nextFolders)
                    return true
                  }}
                  renderConnection={(item, drag, depth, picked, togglePick) => <ConnectionTreeBranch
                    key={item.id}
                    item={item}
                    depth={depth}
                    drag={drag}
                    picked={picked}
                    onTogglePick={togglePick}
                    selected={item.id === 'c1'}
                    connecting={false}
                    treeBusy={false}
                    search=""
                    catalogRoot=""
                    sourceTree={expandedIds.includes(item.id) ? <div data-fixture-source={item.id} style={{ height: 20 }} /> : undefined}
                    expanded={expandedIds.includes(item.id)}
                    onPick={() => undefined}
                    onConnect={() => undefined}
                    onEdit={() => undefined}
                    onToggleExpanded={() => toggleExpanded(item.id)}
                    onRefresh={() => undefined}
                    onNewQuery={() => setCalls(list => [...list, { newQuery: item.id }])}
                    onFilter={() => undefined}
                    onActivateRoot={() => undefined}
                    overflow={menu?.id === item.id ? menu : undefined}
                    onOpenOverflow={next => setMenu({ id: item.id, ...next })}
                    onCloseOverflow={() => setMenu(undefined)}
                  />}
                />
              </div>
            </div>
            <div className="db-shell-pane" />
          </div>
          <output id="state" hidden>{JSON.stringify({
            folders: folders.map(folder => ({ id: folder.id, name: folder.name, parentId: folder.parentId || '' })),
            connections: connections.map(connection => ({ id: connection.id, folderId: connection.folderId || '' })),
            calls,
          })}</output>
        </div>
      }
      createRoot(document.getElementById('app')).render(<Fixture />)
    `,
  },
  bundle: true,
  format: 'esm',
  outdir,
  entryNames: 'fixture',
  assetNames: 'fixture',
})
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 1000, height: 720 } })
const errors = []
const checks = []
page.on('pageerror', error => errors.push(error.message))

const wait = async (label, fn) => { await fn(); checks.push(label) }
const rowOf = id => page.locator(`[data-connection-id="${id}"] > .db-tree-conn > .db-tree-row`)
const rowBox = async id => {
  const box = await rowOf(id).boundingBox()
  assert.ok(box, `row ${id} should be visible`)
  return box
}
// 只认文件夹自身行的标签，避免祖先文件夹因子树里含同名 label 而被误匹配。
const folderRow = label => page.locator('[data-tree-kind="folder"]').filter({
  has: page.locator(':scope > .db-tree-folder > .db-tree-row > .db-tree-label', { hasText: new RegExp(`^${label}$`) }),
})
const folderBox = async label => {
  const box = await folderRow(label).locator(':scope > .db-tree-folder > .db-tree-row').boundingBox()
  assert.ok(box, `folder ${label} should be visible`)
  return box
}
const state = async () => JSON.parse(await page.locator('#state').textContent())
/** 行内按下点：X 落在图标列右侧（避开行首多选槽 14px 与箭头 14px），保证起拖而不是点控件。 */
const GRAB_X = 84
const press = async (box, offset = 12) => {
  await page.mouse.move(box.x + GRAB_X, box.y + offset)
  await page.mouse.down()
}
const lift = async (box, offset = 12, distance = 8) => {
  await page.mouse.move(box.x + GRAB_X, box.y + offset + 3)
  assert.equal(await page.locator('[data-drag-card]').count(), 0, '3px 位移不得拿起')
  await page.mouse.move(box.x + GRAB_X, box.y + offset + distance)
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  assert.equal(await page.locator('[data-drag-card]').count(), 1, '4px 后必须立即拿起（禁止长按等待）')
}
/** 树默认全折叠；除「默认折叠」用例外，其余用例先一键展开，保持原有可操作性。 */
const openAll = async () => {
  const toggle = page.getByRole('button', { name: '展开全部' })
  if (await toggle.count()) await toggle.click()
}
const reset = async () => {
  await page.reload()
  await page.locator('.db-conn-tree').waitFor()
  await openAll()
}

try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.locator('.db-conn-tree').waitFor()

  await wait('连接行单行结构（24px、logo 13、名称 12/500，无类型/环境第二行）', async () => {
    const info = await rowOf('c0').evaluate(row => {
      const label = row.querySelector('.db-tree-conn-head > .db-tree-label')
      const head = row.querySelector('.db-tree-conn-head')
      const mark = row.querySelector('.db-tree-dialect-mark')
      const tree = row.closest('.db-object-tree')
      return {
        height: row.getBoundingClientRect().height,
        labelFs: label ? getComputedStyle(label).fontSize : '',
        labelFw: label ? getComputedStyle(label).fontWeight : '',
        headH: head ? head.getBoundingClientRect().height : 0,
        markW: mark ? mark.getBoundingClientRect().width : 0,
        secondLine: tree ? tree.querySelectorAll('.db-tree-conn-sub, .db-tree-conn-type, .db-tree-env').length : -1,
      }
    })
    assert.equal(info.height, 24, '连接行高度应为 24px（与其余行一致）')
    assert.equal(info.labelFs, '12px', '连接名称字号应为 12px')
    assert.equal(info.labelFw, '500', '连接名称字重应为 500')
    assert.equal(info.headH, 14, '连接名称行高应为 14px')
    assert.equal(info.markW, 13, '连接 logo 宽度应为 13px')
    assert.equal(info.secondLine, 0, '树内不应再渲染类型/环境第二行')
  })

  // 0.5 底栏 v2：多选｜竖线｜小工具｜「文件夹｜连接」合并双格卡
  await wait('底栏 v2 几何、材质与状态（多选独立 · 竖线 · 小工具 · 文件夹/连接合并卡）', async () => {
    assert.equal(await page.locator('.db-sidebar-tools button[aria-label="新建连接"], .db-sidebar-tools button[aria-label="新建文件夹"], .db-sidebar-tools button[aria-label="多选"]').count(), 0, '顶部工具条不再放新建连接/新建文件夹/多选')
    const foot = page.locator('.db-tree-footer')
    await foot.waitFor()
    assert.equal(await foot.getAttribute('role'), 'toolbar')
    const pickBtn = foot.locator('.db-tree-footer-btn.is-multi-toggle')
    const toolsBtn = foot.locator('.db-tree-footer-btn.is-tools-toggle')
    const sep = foot.locator('.db-tree-footer-sep')
    const dock = foot.locator('.db-tree-footer-dock')
    const folderBtn = dock.locator('.db-tree-footer-dock-btn[aria-label="新建文件夹"]')
    const connBtn = dock.locator('.db-tree-footer-dock-btn[aria-label="新建连接"]')
    assert.equal(await foot.locator('button').count(), 4, '底栏含多选、小工具、文件夹、连接四个按钮')
    assert.equal(await pickBtn.count(), 1)
    assert.equal(await toolsBtn.count(), 1)
    assert.equal(await folderBtn.count(), 1)
    assert.equal(await connBtn.count(), 1)
    assert.equal(await sep.count(), 1)
    assert.equal(await dock.count(), 1)
    assert.equal(await toolsBtn.getAttribute('aria-label'), '小工具')
    assert.equal(await toolsBtn.getAttribute('aria-haspopup'), 'menu')
    assert.equal(await toolsBtn.getAttribute('aria-expanded'), 'false', '小工具弹层默认关闭')
    assert.equal(await pickBtn.getAttribute('aria-pressed'), 'false', '多选开关默认关闭')
    assert.equal(await pickBtn.getAttribute('title'), '开启多选')
    assert.equal(await page.locator('.db-conn-tree').evaluate(el => el.classList.contains('is-picking')), false, '默认不在多选模式')
    assert.equal(await page.locator('[data-connection-id="c1"] .db-tree-pick').first().evaluate(el => getComputedStyle(el).visibility), 'hidden', '默认选中行也不显示复选框')

    const sideStyle = await page.locator('.db-object-sidebar').evaluate(el => {
      const s = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return {
        radius: s.borderRadius, margin: [s.marginTop, s.marginRight, s.marginBottom, s.marginLeft].join(' '),
        paddingLeft: s.paddingLeft, borderRight: s.borderRightWidth, shadow: s.boxShadow, bg: s.backgroundColor,
        bottomGap: window.innerHeight - r.bottom,
      }
    })
    assert.equal(sideStyle.radius, '14px', '整框四角 14px 圆角')
    assert.equal(sideStyle.margin, '8px 8px 10px 8px', '整框四周留白上 8 / 右 8 / 下 10 / 左 8')
    assert.equal(sideStyle.paddingLeft, '1px', '保留 1px 内容预留，树内容宽不变')
    assert.equal(sideStyle.borderRight, '0px', '卡片描边由 box-shadow 绘制，不再占右边框')
    assert.ok(sideStyle.shadow.includes('rgb(207, 216, 227) 0px 0px 0px 1px') && sideStyle.shadow.includes('inset'), `浮卡应有 1px 描边 + 内高光 + 外层阴影（实际 ${sideStyle.shadow}）`)
    assert.ok(Math.abs(sideStyle.bottomGap - 10) <= 1, `卡片离底 10px（实际 ${sideStyle.bottomGap}）`)

    const footBox = await foot.boundingBox()
    const sideBox = await page.locator('.db-object-sidebar').boundingBox()
    const treeBox = await page.locator('.db-conn-tree').boundingBox()
    const pBox = await pickBtn.boundingBox()
    const tBox = await toolsBtn.boundingBox()
    const sepBox = await sep.boundingBox()
    const dBox = await dock.boundingBox()
    const fBox = await folderBtn.boundingBox()
    const cBox = await connBtn.boundingBox()
    assert.ok(Math.abs(footBox.y - (treeBox.y + treeBox.height)) <= 1, `底栏应贴在树容器下方（树底 ${treeBox.y + treeBox.height} vs 底栏顶 ${footBox.y}）`)
    assert.equal(Math.round(footBox.height), 52, `底栏高 52（1 顶线 + 9 上距 + 32 按钮 + 10 下距；实际 ${footBox.height}）`)
    assert.ok(Math.abs(footBox.x - sideBox.x) <= 1 && Math.abs((footBox.x + footBox.width) - (sideBox.x + sideBox.width)) <= 1, '底栏拉满整张浮卡')
    assert.ok(Math.abs((sideBox.y + sideBox.height) - (footBox.y + footBox.height) - 1) <= 1, '底栏底边贴合浮卡内沿')
    assert.ok(pBox.x < sepBox.x && sepBox.x < tBox.x && tBox.x < dBox.x, '顺序：多选 → 竖线 → 小工具 → 合并操作卡')
    assert.equal(Math.round(pBox.width), 32, '多选为 32px 方形按钮卡')
    assert.equal(Math.round(pBox.height), 32, '多选高 32')
    assert.equal(Math.round(tBox.width), 32, '小工具为 32px 方形按钮卡')
    assert.equal(Math.round(tBox.height), 32, '小工具高 32')
    assert.ok(Math.abs((pBox.x - sideBox.x) - 8) <= 1, `多选距卡边 8（实际 ${pBox.x - sideBox.x}）`)
    assert.equal(Math.round(sepBox.width), 1, '竖线宽 1px')
    assert.equal(Math.round(sepBox.height), 22, '竖线高 22px')
    assert.ok(Math.abs((sepBox.x + sepBox.width / 2) - (pBox.x + pBox.width + 4 + 6)) <= 1.5, '竖线位于独立 12px 列中央（左侧 4px gap）')
    assert.ok(Math.abs((tBox.x - (pBox.x + pBox.width)) - 20) <= 1.5, '多选右缘到小工具左缘 = 4 gap + 12 竖线列 + 4 gap')
    assert.ok(Math.abs(sepBox.y + sepBox.height / 2 - (pBox.y + pBox.height / 2)) <= 1, '竖线与按钮垂直居中')
    assert.ok(Math.abs(tBox.y - pBox.y) <= 1 && Math.abs(dBox.y - pBox.y) <= 1, '四操作顶边对齐')
    assert.ok(Math.abs((dBox.x - (tBox.x + tBox.width)) - 4) <= 1, '小工具与合并卡间距 4')
    assert.ok(Math.abs((sideBox.x + sideBox.width) - (dBox.x + dBox.width) - 8) <= 1, '合并卡距卡边 8')
    assert.equal(Math.round(dBox.height), 32, '合并卡高 32')
    assert.ok(Math.abs((dBox.y + dBox.height) - (footBox.y + footBox.height - 10)) <= 1, '操作距浮卡底 10')
    assert.ok(Math.abs(fBox.width - cBox.width) <= 1, `文件夹与连接等宽（${fBox.width} vs ${cBox.width}）`)
    assert.ok(fBox.x >= dBox.x - 1 && cBox.x + cBox.width <= dBox.x + dBox.width + 1, '两半都收在合并卡内')
    assert.ok(fBox.x < cBox.x, '合并卡左半文件夹、右半连接')

    const dockStyle = await dock.evaluate(el => {
      const s = getComputedStyle(el)
      const after = getComputedStyle(el, '::after')
      return { radius: s.borderRadius, border: `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}`, bg: s.backgroundImage, shadow: s.boxShadow, divider: { content: after.content, width: after.width, top: after.top, bottom: after.bottom, bg: after.backgroundColor } }
    })
    assert.equal(dockStyle.radius, '10px', '合并卡圆角 10px')
    assert.match(dockStyle.border, /^1px solid /, '合并卡保留 1px 描边')
    assert.ok(dockStyle.bg.includes('linear-gradient'), '合并卡使用立体渐变底')
    assert.ok(dockStyle.shadow.includes('inset') && dockStyle.shadow.replace(/rgba?\([^)]*\)/g, 'C').split(',').length >= 4, `合并卡有内高光/内暗边/双层投影（实际 ${dockStyle.shadow}）`)
    assert.notEqual(dockStyle.divider.content, 'none', '合并卡有内部分隔线')
    assert.equal(dockStyle.divider.width, '1px', '内部分隔线宽 1px')
    assert.equal(dockStyle.divider.top, '7px', '分隔线上方留 7px')
    assert.equal(dockStyle.divider.bottom, '7px', '分隔线下方留 7px')
    assert.notEqual(dockStyle.divider.bg, 'rgba(0, 0, 0, 0)', '内部分隔线可见')

    const halfStyles = await Promise.all([folderBtn, connBtn].map(btn => btn.evaluate(el => {
      const s = getComputedStyle(el)
      const svg = el.querySelector('svg')
      return { radius: s.borderRadius, border: s.borderTopWidth, bg: s.backgroundImage, color: s.color, weight: s.fontWeight, icon: svg?.getBoundingClientRect().width, label: el.querySelector('span')?.textContent }
    })))
    for (const [index, s] of halfStyles.entries()) {
      assert.equal(s.radius, '0px', `合并卡第 ${index + 1} 半不再各自圆角`)
      assert.equal(s.border, '0px', `合并卡第 ${index + 1} 半不再各自描边`)
      assert.equal(s.weight, '600', `合并卡第 ${index + 1} 半字重 600`)
      assert.equal(s.label, index === 0 ? '文件夹' : '连接')
    }
    assert.notEqual(halfStyles[0].bg, halfStyles[1].bg, '左半文件夹为主操作，底色亮一档')
    assert.equal(await folderBtn.evaluate(el => el.classList.contains('is-primary')), true, '左半带 is-primary')
    assert.equal(halfStyles[0].icon, 13, '文件夹图标 13px')
    assert.equal(halfStyles[1].icon, 13, '连接图标 13px')
    assert.match(await folderBtn.getAttribute('title') || '', /根目录/)
    assert.match(await connBtn.getAttribute('title') || '', /根目录/)

    // 合并卡 hover：只提亮半区，不移动整张卡；active：半区内凹。
    await connBtn.hover()
    await page.waitForTimeout(160)
    const hoverHalf = await connBtn.evaluate(el => ({ bg: getComputedStyle(el).backgroundColor, shadow: getComputedStyle(el).boxShadow }))
    assert.notEqual(hoverHalf.bg, 'rgba(0, 0, 0, 0)', '右半 hover 出现半区底色')
    const hoverDockBox = await dock.boundingBox()
    assert.ok(Math.abs(hoverDockBox.y - dBox.y) <= 0.5, 'hover 半区时合并卡不位移')
    await page.mouse.down()
    await page.waitForTimeout(160)
    const activeHalf = await connBtn.evaluate(el => ({ bg: getComputedStyle(el).backgroundColor, shadow: getComputedStyle(el).boxShadow }))
    assert.ok(activeHalf.shadow.includes('inset'), `按下半区有内凹阴影（实际 ${activeHalf.shadow}）`)
    assert.notEqual(activeHalf.bg, hoverHalf.bg, '按下底色比 hover 深一档')
    await page.mouse.move(800, 300)
    await page.mouse.up()
    await page.waitForTimeout(120)

    // 独立按钮 hover：上浮 1px、投影加深，不改占位高
    const toolsRestShadow = await toolsBtn.evaluate(el => getComputedStyle(el).boxShadow)
    await toolsBtn.hover()
    await page.waitForFunction(() => {
      const button = document.querySelector('.db-tree-footer-btn.is-tools-toggle')
      return button && getComputedStyle(button).transform === 'matrix(1, 0, 0, 1, 0, -1)'
    }, null, { timeout: 2000 })
    const toolsHover = await toolsBtn.evaluate(el => ({ shadow: getComputedStyle(el).boxShadow, h: el.getBoundingClientRect().height }))
    assert.notEqual(toolsHover.shadow, toolsRestShadow, '小工具 hover 投影加深')
    assert.equal(toolsHover.h, 32, '小工具 hover 用 transform 上浮，不改变布局高度')
    await page.mouse.move(800, 300)
    await page.waitForTimeout(100)

    // 键盘焦点：合并卡左半 focus-visible 为 2px accent 内描边
    await connBtn.focus()
    await page.keyboard.press('Shift+Tab')
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '新建文件夹', null, { timeout: 2000 })
    const focusInfo = await folderBtn.evaluate(el => {
      const s = getComputedStyle(el)
      return { visible: el.matches(':focus-visible'), outline: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineOffset}`, color: s.outlineColor }
    })
    assert.equal(focusInfo.visible, true, '合并卡左半键盘聚焦匹配 :focus-visible')
    assert.equal(focusInfo.outline, 'solid 2px -2px', 'focus-visible 为 2px 内描边')
    assert.equal(focusInfo.color, 'rgb(37, 99, 235)', 'focus-visible 用 accent 色')
    await page.evaluate(() => document.activeElement?.blur())

    // 深色档：合并卡/竖线/独立按钮切深色材质
    await page.evaluate(() => document.querySelector('.db-workbench').classList.add('db-dark'))
    await page.waitForTimeout(180)
    const darkInfo = await page.evaluate(() => {
      const side = getComputedStyle(document.querySelector('.db-object-sidebar'))
      const foot = getComputedStyle(document.querySelector('.db-tree-footer'))
      const sep = getComputedStyle(document.querySelector('.db-tree-footer-sep'))
      const dock = getComputedStyle(document.querySelector('.db-tree-footer-dock'))
      const btn = getComputedStyle(document.querySelector('.db-tree-footer-dock-btn.is-primary'))
      const other = getComputedStyle(document.querySelector('.db-tree-footer-dock-btn:not(.is-primary)'))
      const tools = getComputedStyle(document.querySelector('.db-tree-footer-btn.is-tools-toggle'))
      return { sideShadow: side.boxShadow, footBg: foot.backgroundImage, sepBg: sep.backgroundImage, dockBg: dock.backgroundImage, dockBorder: dock.borderTopColor, btnBg: btn.backgroundImage, otherBg: other.backgroundImage, toolsBg: tools.backgroundImage }
    })
    assert.ok(darkInfo.sideShadow.includes('rgb(59, 69, 82) 0px 0px 0px 1px') && darkInfo.sideShadow.includes('rgba(0, 0, 0, 0.47)'), `深色卡片描边与投影切换（实际 ${darkInfo.sideShadow}）`)
    assert.ok(darkInfo.footBg.includes('linear-gradient'), '深色底栏渐变底')
    assert.ok(darkInfo.sepBg.includes('rgb(90, 103, 120)'), `深色竖线使用 #5A6778（实际 ${darkInfo.sepBg}）`)
    assert.ok(darkInfo.dockBg.includes('rgb(55, 69, 85)') && darkInfo.dockBg.includes('rgb(42, 52, 65)'), `深色合并卡渐变（实际 ${darkInfo.dockBg}）`)
    assert.equal(darkInfo.dockBorder, 'rgb(78, 93, 112)', '深色合并卡边框 #4E5D70')
    assert.ok(darkInfo.toolsBg.includes('rgb(48, 58, 71)'), `深色小工具独立卡渐变（实际 ${darkInfo.toolsBg}）`)
    assert.notEqual(darkInfo.btnBg, darkInfo.otherBg, '深色下文件夹半区仍比连接半区亮一档')
    await page.evaluate(() => document.querySelector('.db-workbench').classList.remove('db-dark'))
    await page.waitForTimeout(120)

    // 窄底栏档：只隐合并卡前置图标，保留「文件夹 / 连接」标签，不折叠、不溢出。
    await page.locator('.db-object-sidebar').evaluate(el => { el.style.width = '208px' })
    await page.waitForTimeout(180)
    assert.equal(await folderBtn.locator('svg').evaluate(el => getComputedStyle(el).display), 'none', '窄档隐藏文件夹图标')
    assert.equal(await connBtn.locator('svg').evaluate(el => getComputedStyle(el).display), 'none', '窄档隐藏连接图标')
    assert.deepEqual(await dock.locator('.db-tree-footer-dock-btn span').allTextContents(), ['文件夹', '连接'], '窄档保留三字标签')
    const narrow = await page.evaluate(() => {
      const foot = document.querySelector('.db-tree-footer')
      const dock = document.querySelector('.db-tree-footer-dock')
      const pick = document.querySelector('.db-tree-footer-btn.is-multi-toggle')
      const tools = document.querySelector('.db-tree-footer-btn.is-tools-toggle')
      const sep = document.querySelector('.db-tree-footer-sep')
      const halves = [...dock.querySelectorAll('.db-tree-footer-dock-btn')].map(btn => {
        const r = btn.getBoundingClientRect()
        const label = btn.querySelector('span').getBoundingClientRect()
        return { w: r.width, overflow: btn.scrollWidth - btn.clientWidth, labelW: label.width }
      })
      return { footOverflow: foot.scrollWidth - foot.clientWidth, dockOverflow: dock.scrollWidth - dock.clientWidth, halves, pickW: pick.getBoundingClientRect().width, toolsW: tools.getBoundingClientRect().width, sepW: sep.getBoundingClientRect().width }
    })
    assert.ok(narrow.footOverflow <= 1 && narrow.dockOverflow <= 1, `窄档底栏与合并卡不得横向溢出（${JSON.stringify(narrow)}）`)
    assert.equal(Math.round(narrow.pickW), 32, '窄档多选仍完整显示')
    assert.equal(Math.round(narrow.toolsW), 32, '窄档小工具仍完整显示')
    assert.equal(Math.round(narrow.sepW), 1, '窄档竖线仍完整显示')
    for (const half of narrow.halves) {
      assert.equal(half.overflow, 0, `窄档合并卡半区不溢出（${JSON.stringify(half)}）`)
      assert.ok(half.labelW <= half.w, `窄档三字标签放得下（${half.labelW} <= ${half.w}）`)
    }
    await page.locator('.db-object-sidebar').evaluate(el => { el.style.width = '257px' })
    await page.waitForTimeout(120)
  })

  // 0.6 小工具弹层：锚定位置、键盘操作、点外/再点/Esc 关闭、深浅主题
  await wait('小工具弹层：位置、键盘、关闭与深浅主题', async () => {
    await reset()
    const toolsBtn = page.locator('.db-tree-footer-btn.is-tools-toggle')
    const menu = page.locator('.db-connection-tools-menu')
    await toolsBtn.click()
    await menu.waitFor()
    await page.waitForTimeout(200)
    assert.equal(await menu.getAttribute('role'), 'menu')
    assert.equal(await menu.getAttribute('aria-label'), '小工具')
    assert.equal(await toolsBtn.getAttribute('aria-expanded'), 'true')
    assert.equal(await toolsBtn.evaluate(el => el.classList.contains('is-active')), true, '弹层打开时工具按钮切 active')
    const activeStyle = await toolsBtn.evaluate(el => ({ bg: getComputedStyle(el).backgroundImage, border: getComputedStyle(el).borderTopColor, color: getComputedStyle(el).color }))
    assert.ok(activeStyle.bg.includes('rgb(221, 234, 252)') && activeStyle.border === 'rgb(143, 180, 236)' && activeStyle.color === 'rgb(29, 78, 216)', `小工具 active 用同一套蓝色态（实际 ${JSON.stringify(activeStyle)}）`)

    const footBox = await page.locator('.db-tree-footer').boundingBox()
    const menuBox = await menu.boundingBox()
    assert.ok(menuBox, '弹层应可定位')
    assert.ok(Math.abs(menuBox.width - 207) <= 1, `弹层宽 207（实际 ${menuBox.width}）`)
    assert.ok(Math.abs((footBox.y - (menuBox.y + menuBox.height)) - 8) <= 1.5, `弹层底边应高于底栏 8px（实际 ${footBox.y - (menuBox.y + menuBox.height)}）`)
    assert.ok(menuBox.x >= 0 && menuBox.x + menuBox.width <= 1000, '弹层位于视口内不被裁切')
    assert.equal((await menu.locator('.db-connection-tools-head').textContent()).trim(), '小工具')
    assert.equal(await menu.locator('button').count(), 1, '首版仅一个工具项')
    assert.equal(await menu.locator('.db-connection-tools-item').getAttribute('role'), 'menuitem')
    assert.match((await menu.locator('.db-connection-tools-item').textContent()).replace(/\s+/g, ' '), /格式校验\s*JSON · YAML · XML 等 5 种/)
    const lightMenu = await menu.evaluate(el => {
      const s = getComputedStyle(el)
      const arrow = getComputedStyle(el, '::after')
      return { bg: s.backgroundColor, border: s.borderTopColor, arrowContent: arrow.content, arrowW: arrow.width, arrowH: arrow.height, arrowBottom: arrow.bottom }
    })
    assert.equal(lightMenu.bg, 'rgb(255, 255, 255)', '亮色弹层白底')
    assert.equal(lightMenu.border, 'rgb(211, 220, 231)', '亮色弹层描边 #D3DCE7')
    assert.notEqual(lightMenu.arrowContent, 'none', '弹层带底部尖角')
    assert.equal(lightMenu.arrowW, '9px')
    assert.equal(lightMenu.arrowH, '9px')

    await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'menu', null, { timeout: 2000 })
    await page.keyboard.press('ArrowDown')
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('db-connection-tools-item')), true, '↓ 聚焦首个工具项')
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    assert.equal(await toolsBtn.getAttribute('aria-expanded'), 'false')
    assert.equal(await toolsBtn.evaluate(el => el.classList.contains('is-active')), false, '关闭后工具按钮退出 active')
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '小工具', null, { timeout: 2000 })

    // 再点工具按钮关闭
    await toolsBtn.click()
    await menu.waitFor()
    await toolsBtn.click()
    await menu.waitFor({ state: 'detached' })
    // 点外关闭
    await toolsBtn.click()
    await menu.waitFor()
    await page.mouse.click(800, 300)
    await menu.waitFor({ state: 'detached' })

    // 深色主题
    await page.evaluate(() => document.querySelector('.db-workbench').classList.add('db-dark'))
    await toolsBtn.click()
    await menu.waitFor()
    assert.equal(await menu.evaluate(el => el.classList.contains('db-dark')), true, '深色主题弹层挂 db-dark')
    const darkMenu = await menu.evaluate(el => {
      const s = getComputedStyle(el)
      return { bg: s.backgroundColor, border: s.borderTopColor, shadow: s.boxShadow }
    })
    assert.equal(darkMenu.bg, 'rgb(37, 45, 56)', '深色弹层底 #252D38')
    assert.equal(darkMenu.border, 'rgb(77, 90, 107)', '深色弹层描边 #4D5A6B')
    assert.ok(/rgba?\(0, 0, 0/.test(darkMenu.shadow), `深色弹层投影（实际 ${darkMenu.shadow}）`)
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    await page.evaluate(() => document.querySelector('.db-workbench').classList.remove('db-dark'))
  })

  // 0.7 格式校验弹窗：复用 Nacos 校验，即时诊断、定位、通过/错误/文本态，纯前端
  await wait('格式校验弹窗：即时校验、错误定位、通过态、格式切换与清空', async () => {
    await reset()
    const beforeState = await state()
    let requestCount = 0
    const onRequest = () => { requestCount++ }
    page.on('request', onRequest)
    await page.evaluate(() => {
      window.__formatFetchCount = 0
      const original = window.fetch.bind(window)
      window.fetch = (...args) => { window.__formatFetchCount++; return original(...args) }
    })
    const toolsBtn = page.locator('.db-tree-footer-btn.is-tools-toggle')
    const menu = page.locator('.db-connection-tools-menu')
    await toolsBtn.click()
    await menu.waitFor()
    await menu.locator('.db-connection-tools-item').click()
    const dialog = page.locator('.db-format-check-dialog')
    await dialog.waitFor()
    assert.equal(await menu.count(), 0, '点工具项后弹层关闭')
    assert.equal((await dialog.locator('.db-dialog-heading h2').textContent()).trim(), '格式校验')
    const tabs = dialog.locator('[role="tab"]')
    assert.equal(await tabs.count(), 6, '六个格式页签')
    assert.deepEqual(await tabs.allTextContents(), ['JSON', 'YAML', 'Properties', 'XML', 'HTML', 'Text'])
    assert.equal(await dialog.getByRole('tab', { name: 'JSON' }).getAttribute('aria-selected'), 'true', '默认 JSON')
    const status = dialog.locator('.db-format-check-status')
    assert.equal((await status.textContent()).trim(), '输入配置正文后即时校验', '空内容中性提示')
    assert.equal(await status.evaluate(el => el.classList.contains('is-neutral')), true)
    assert.equal(await dialog.getByRole('button', { name: '清空' }).isDisabled(), true, '空内容时清空禁用')
    assert.equal(await dialog.locator('.db-config-issues').count(), 0, '空内容不误报红')
    const content = dialog.locator('.cm-content')
    await content.waitFor()
    const setEditorText = async text => {
      await content.click()
      await page.keyboard.press('Control+A')
      await page.keyboard.insertText(text)
    }

    // JSON 缺逗号：错误条 + 编辑器错误行/范围/行尾原因
    const invalidJson = '{\n    "name": "demo",\n    "port": 8080\n    "enabled": true\n}'
    await setEditorText(invalidJson)
    const issues = dialog.locator('.db-config-issues')
    await issues.waitFor()
    assert.equal((await issues.locator('strong').textContent()).trim(), '格式问题（1）')
    const issueRow = issues.locator('.db-text-button')
    assert.equal(await issueRow.count(), 1)
    assert.equal((await issueRow.textContent()).trim(), '第 4 行，第 5 列 · JSON 格式错误：字段之间缺少逗号')
    assert.equal((await status.textContent()).trim(), '发现 1 处格式问题')
    assert.equal(await status.evaluate(el => el.classList.contains('is-error')), true)
    assert.equal(await dialog.locator('.cm-line.db-config-error-line').count(), 1, '错误行标红')
    assert.ok(await dialog.locator('.db-config-error-range').count() >= 1, '错误 token 波浪线范围')
    const inlineIssue = dialog.locator('.db-config-issue-inline')
    assert.equal(await inlineIssue.count(), 1, '行尾内联错误原因')
    assert.match(await inlineIssue.textContent(), /JSON 格式错误：字段之间缺少逗号/)
    await issueRow.click()
    await page.waitForFunction(() => document.activeElement?.classList.contains('cm-content'), null, { timeout: 2000 })
    assert.equal(await page.evaluate(() => document.activeElement?.closest('.db-format-check-dialog') !== null), true, '点击问题后焦点进入弹窗内编辑器')

    // 修正后通过态
    const validJson = '{\n    "name": "demo",\n    "port": 8080,\n    "enabled": true\n}'
    await setEditorText(validJson)
    await page.waitForFunction(() => document.querySelector('.db-format-check-status.is-ok'), null, { timeout: 3000 })
    assert.equal((await status.textContent()).trim(), '格式正确 · 未发现语法或结构问题', '通过态绿色结论')
    assert.equal(await dialog.locator('.db-config-issues').count(), 0)
    assert.equal(await dialog.locator('.cm-line.db-config-error-line').count(), 0)
    assert.equal(await dialog.locator('.db-config-issue-inline').count(), 0)

    // YAML 重复键
    await dialog.getByRole('tab', { name: 'YAML' }).click()
    assert.equal(await dialog.getByRole('tab', { name: 'YAML' }).getAttribute('aria-selected'), 'true')
    await setEditorText('name: demo\nname: again\nport: 8080')
    await page.waitForFunction(() => document.querySelector('.db-format-check-dialog .db-config-issues')?.textContent.includes('YAML 格式错误：同一对象内字段名重复'), null, { timeout: 3000 })
    assert.match(await dialog.locator('.db-config-issues').textContent(), /第 2 行，第 1 列 · YAML 格式错误：同一对象内字段名重复/)
    assert.equal(await status.evaluate(el => el.classList.contains('is-error')), true)

    // Properties / XML / HTML：同一入口按所选格式即时校验
    await dialog.getByRole('tab', { name: 'Properties' }).click()
    await setEditorText('x=\\u12GG')
    await page.waitForFunction(() => document.querySelector('.db-format-check-dialog .db-config-issues')?.textContent.includes('Properties 格式错误：Unicode 转义需要 4 位十六进制数字'), null, { timeout: 3000 })
    await dialog.getByRole('tab', { name: 'XML' }).click()
    await setEditorText('<a><b></a>')
    await page.waitForFunction(() => document.querySelector('.db-format-check-dialog .db-config-issues')?.textContent.includes('XML 格式错误：XML 标签、引号或文档结构无效'), null, { timeout: 3000 })
    await dialog.getByRole('tab', { name: 'HTML' }).click()
    await setEditorText('<div')
    await page.waitForFunction(() => document.querySelector('.db-format-check-dialog .db-config-issues')?.textContent.includes('HTML 格式错误：标签或属性引号未结束'), null, { timeout: 3000 })

    // Text：不校验，显示说明；切回其他格式后仍可继续校验
    await dialog.getByRole('tab', { name: 'Text' }).click()
    await page.waitForFunction(() => document.querySelector('.db-format-check-dialog .db-format-check-status')?.textContent.includes('纯文本不进行格式校验'), null, { timeout: 3000 })
    assert.equal(await status.evaluate(el => el.classList.contains('is-neutral')), true)
    assert.equal(await dialog.locator('.db-config-issues').count(), 0, 'Text 不显示格式问题')
    assert.equal(await dialog.locator('.cm-line.db-config-error-line').count(), 0, 'Text 不清查编辑器错误装饰')

    // 清空只清正文，不切格式；Text 页签仍显示纯文本说明
    await dialog.getByRole('button', { name: '清空' }).click()
    await page.waitForFunction(() => document.querySelector('.db-format-check-dialog .db-format-check-status')?.textContent.includes('纯文本不进行格式校验'), null, { timeout: 3000 })
    assert.equal(await dialog.getByRole('tab', { name: 'Text' }).getAttribute('aria-selected'), 'true', '清空不切格式')
    assert.equal(await dialog.getByRole('button', { name: '清空' }).isDisabled(), true)
    assert.equal((await content.textContent()).trim(), '', '正文清空')
    await dialog.getByRole('tab', { name: 'JSON' }).click()
    await page.waitForFunction(() => document.querySelector('.db-format-check-dialog .db-format-check-status')?.textContent.includes('输入配置正文后即时校验'), null, { timeout: 3000 })
    assert.equal((await status.textContent()).trim(), '输入配置正文后即时校验', '空内容切回 JSON 回到中性提示')
    await page.evaluate(() => window.__formatFetchCount === 0 || (() => { throw new Error('unexpected fetch') })())
    assert.equal(await page.evaluate(() => window.__formatFetchCount), 0, '校验全程不调用 fetch')
    assert.equal(requestCount, 0, '校验全程不发网络请求')
    assert.deepEqual(await state(), beforeState, '格式校验不改连接/文件夹状态')

    // 底部「关闭」：卸载弹窗并还焦点到小工具按钮
    await dialog.locator('.db-dialog-footer').getByRole('button', { name: '关闭' }).click()
    await dialog.waitFor({ state: 'detached' })
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '小工具', null, { timeout: 2000 })

    // 再开：不保留上次输入与格式；Esc 关闭同样还焦点
    await toolsBtn.click()
    await menu.waitFor()
    await menu.locator('.db-connection-tools-item').click()
    await dialog.waitFor()
    assert.equal(await dialog.getByRole('tab', { name: 'JSON' }).getAttribute('aria-selected'), 'true', '每次打开默认 JSON')
    assert.equal((await dialog.locator('.db-format-check-status').textContent()).trim(), '输入配置正文后即时校验', '关闭后不保留输入')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '小工具', null, { timeout: 2000 })
    page.off('request', onRequest)
    await page.evaluate(() => {
      if (window.__formatFetchCount === 0) delete window.__formatFetchCount
    })
  })

  // 1. 根级就地新建：草稿位置 = 落盘位置，保存前后不跳
  await wait('根级草稿出现在第一个连接之前', async () => {
    await page.getByLabel('新建文件夹').click()
    const draft = page.locator('[data-inline-edit]')
    await draft.waitFor()
    assert.equal(await draft.getByRole('button').count(), 0, '草稿行不应有保存按钮')
    const draftBox = await draft.boundingBox()
    const first = await rowBox('c0')
    assert.ok(Math.abs((draftBox.y + draftBox.height) - first.y) <= 1, `草稿应紧贴第一个连接上方（草稿底 ${draftBox.y + draftBox.height} vs 连接顶 ${first.y}）`)
    await page.getByLabel('文件夹名称').fill('归档')
    await page.getByLabel('文件夹名称').press('Enter')
    const created = folderRow('归档').locator(':scope > .db-tree-folder > .db-tree-row')
    await created.waitFor()
    const createdBox = await created.boundingBox()
    assert.ok(Math.abs(createdBox.y - draftBox.y) <= 1, `保存后文件夹应原位落盘（草稿 ${draftBox.y} -> 文件夹 ${createdBox.y}）`)
    assert.ok(Math.abs(createdBox.x - (await folderBox('测试库')).x) <= 1, '新文件夹应与同级文件夹左对齐')
  })

  // 2. 文件夹内就地新建：缩进 + Esc 取消
  await wait('子文件夹草稿缩进与取消', async () => {
    await folderRow('生产库').locator(':scope > .db-tree-folder > .db-tree-row').hover()
    await page.getByLabel('生产库 文件夹操作').click()
    await page.getByRole('menuitem', { name: '新建子文件夹' }).click()
    const draft = page.locator('[data-inline-edit]')
    await draft.waitFor()
    const draftBox = await draft.boundingBox()
    // 缩进由行内 padding-left 表达（树轨样式），按内容起点比较，避免把外层分支盒子当成内容起点。
    const indent = await page.evaluate(() => {
      const draftRow = document.querySelector('[data-inline-edit] > .db-tree-row')
      const folderRow = document.querySelector('[data-tree-kind="folder"][data-tree-id="f1"] > .db-tree-folder > .db-tree-row')
      const contentLeft = node => node.getBoundingClientRect().left + parseFloat(getComputedStyle(node).paddingLeft)
      return draftRow && folderRow ? contentLeft(draftRow) - contentLeft(folderRow) : NaN
    })
    assert.ok(Math.abs(indent - 12) <= 1, `子级草稿缩进应为 12px（实际 ${indent}）`)
    const first = await rowBox('c2')
    assert.ok(Math.abs((draftBox.y + draftBox.height) - first.y) <= 1, '子级草稿应紧贴第一个连接上方')
    await page.getByLabel('文件夹名称').press('Escape')
    await draft.waitFor({ state: 'detached' })
    const current = await state()
    assert.equal(current.folders.filter(folder => folder.parentId === 'f1').length, 1, 'Esc 后不得留下草稿或文件夹')
  })

  // 3. 失焦提交
  await wait('失焦提交草稿', async () => {
    await page.getByLabel('新建文件夹').click()
    await page.getByLabel('文件夹名称').fill('临时归档')
    await page.keyboard.press('Tab')
    await folderRow('临时归档').locator(':scope > .db-tree-folder > .db-tree-row').waitFor()
  })

  // 3.5 默认全折叠 + 一键展开/折叠（只到「连接」这一层，不展开目录子树）
  await wait('默认全折叠，一键展开/折叠到连接层', async () => {
    await page.reload()
    await page.locator('.db-conn-tree').waitFor()
    assert.equal(await page.getByLabel('展开 生产库').getAttribute('aria-expanded'), 'false', '文件夹默认折叠')
    assert.equal(await page.locator('[data-fixture-source]').count(), 0, '连接子树默认折叠')
    assert.equal(await rowOf('c2').count(), 0, '折叠文件夹内的连接不可见')
    assert.equal(await page.getByRole('button', { name: '展开全部' }).count(), 1, '默认显示「展开全部」')
    await openAll()
    assert.equal(await page.getByLabel('折叠 生产库').getAttribute('aria-expanded'), 'true', '一键展开后文件夹打开')
    await rowOf('c4').waitFor()
    assert.equal(await page.locator('[data-fixture-source]').count(), 0, '一键展开不展开连接的目录子树')
    await page.getByRole('button', { name: '折叠全部' }).click()
    await page.waitForFunction(() => !document.querySelector('[data-tree-kind="folder"][data-tree-id="f1"] [aria-expanded="true"]'), null, { timeout: 4000 })
    assert.equal(await rowOf('c2').count(), 0, '一键折叠后子树收起')
    assert.equal(await page.getByRole('button', { name: '展开全部' }).count(), 1)
  })

  // 3.6 文件夹「+」小菜单：新建子连接带上 folderId
  await wait('空文件夹不显示展开箭头但保留 12px 占位', async () => {
    await reset()
    const empty = folderRow('空文件夹').locator(':scope > .db-tree-folder > .db-tree-row')
    const populated = folderRow('生产库').locator(':scope > .db-tree-folder > .db-tree-row')
    const twist = empty.locator('.db-tree-twist-empty')
    const emptyBox = await empty.boundingBox()
    const twistBox = await twist.boundingBox()
    const labelX = async row => (await row.locator(':scope > .db-tree-label').boundingBox())?.x ?? NaN
    assert.ok(emptyBox && twistBox, '空文件夹行与占位存在')
    assert.equal(await page.getByRole('button', { name: '展开 空文件夹' }).count(), 0, '空文件夹不渲染展开按钮')
    assert.equal(await twist.evaluate(el => getComputedStyle(el).visibility), 'hidden', '占位保持隐藏但占宽')
    assert.ok(Math.abs(twistBox.width - 12) <= 1 && Math.abs(twistBox.height - 24) <= 1, `占位 12×24（实际 ${twistBox.width}×${twistBox.height}）`)
    assert.ok(Math.abs((await labelX(empty)) - (await labelX(populated))) <= 1, '空文件夹名称起点与有内容文件夹对齐')
    await empty.click()
    assert.equal(await empty.locator('.db-tree-twist-empty').count(), 1, '点击空文件夹仍不出现箭头')
    assert.equal(await page.locator('[data-tree-kind="folder"][data-tree-id="f4"] > .db-tree-folder.is-open').count(), 0, '空文件夹不进入展开态')
  })

  // 3.7 未连接连接同样不显示展开箭头：只保留 12×24 占位，已连接连接仍正常显示
  await wait('未连接连接不显示展开箭头但保留占位', async () => {
    await reset()
    assert.equal(await page.getByRole('button', { name: '展开 概览' }).count(), 1, '已连接连接仍显示展开箭头')
    const off = rowOf('c5')
    await off.waitFor()
    const twist = off.locator(':scope > .db-tree-twist-empty')
    assert.equal(await page.getByRole('button', { name: '展开 临时' }).count(), 0, '未连接连接不渲染展开按钮')
    assert.equal(await twist.count(), 1, '未连接连接保留箭头占位')
    assert.equal(await twist.evaluate(el => getComputedStyle(el).visibility), 'hidden', '占位保持隐藏')
    const box = await twist.boundingBox()
    assert.ok(box && Math.abs(box.width - 12) <= 1 && Math.abs(box.height - 24) <= 1, `未连接占位 12×24（实际 ${box?.width}×${box?.height}）`)
  })

  // 3.8 文件夹「+」小菜单：新建子连接带上 folderId
  await wait('文件夹 + 菜单新建子连接', async () => {
    await reset()
    await folderRow('生产库').locator(':scope > .db-tree-folder > .db-tree-row').hover()
    await page.getByLabel('在 生产库 中新建').click()
    assert.equal(await page.locator('[role="menuitem"]').count(), 2, '「+」菜单只提供新建子连接/新建子文件夹')
    await page.getByRole('menuitem', { name: '新建子连接' }).click()
    await page.waitForFunction(() => (JSON.parse(document.getElementById('state').textContent).calls || []).some(call => call.addConnection === 'f1'), null, { timeout: 4000 })
  })

  // 3.65 多选开关：默认关闭；开启后复选框才出现，关闭清空选择并退出多选
  await wait('多选开关默认关闭且按需显示复选框', async () => {
    await reset()
    const pickToggle = page.locator('.db-tree-footer-btn.is-multi-toggle')
    const firstPick = page.locator('[data-connection-id="c0"] .db-tree-pick').first()
    const firstPickInput = page.locator('[data-connection-id="c0"] .db-tree-pick input').first()
    await rowOf('c0').hover()
    await page.waitForTimeout(150)
    assert.equal(await firstPick.evaluate(el => getComputedStyle(el).visibility), 'hidden', '悬停普通行也不显示复选框')
    await pickToggle.click()
    assert.equal(await pickToggle.getAttribute('aria-pressed'), 'true', '点击后多选开关开启')
    assert.match(await pickToggle.getAttribute('title') || '', /退出多选/)
    assert.equal(await page.locator('.db-conn-tree').evaluate(el => el.classList.contains('is-picking')), true, '开启后树进入多选模式')
    await page.waitForFunction(() => {
      const pick = document.querySelector('[data-connection-id="c0"] .db-tree-pick')
      return pick && getComputedStyle(pick).visibility === 'visible'
    }, null, { timeout: 2000 })
    await page.waitForTimeout(200)
    const activeToggle = await pickToggle.evaluate(el => {
      const s = getComputedStyle(el)
      return { bg: s.backgroundImage, border: s.borderTopColor, color: s.color, pressed: el.getAttribute('aria-pressed') }
    })
    assert.ok(activeToggle.bg.includes('rgb(221, 234, 252)') && activeToggle.border === 'rgb(143, 180, 236)' && activeToggle.color === 'rgb(29, 78, 216)', `多选开启态切到 accent 蓝（实际 ${JSON.stringify(activeToggle)}）`)
    await firstPickInput.check()
    await page.locator('.db-tree-selection').waitFor()
    await pickToggle.click()
    assert.equal(await pickToggle.getAttribute('aria-pressed'), 'false', '再次点击退出多选')
    assert.equal(await page.locator('.db-conn-tree').evaluate(el => el.classList.contains('is-picking')), false, '退出后树离开多选模式')
    assert.equal(await page.locator('.db-tree-selection').count(), 0, '退出多选清空批量操作条')
    assert.equal(await firstPickInput.isChecked(), false, '退出多选清空已选复选框')
    await page.waitForTimeout(80)
    assert.equal(await firstPick.evaluate(el => getComputedStyle(el).visibility), 'hidden', '退出后复选框隐藏（含已选行）')
  })

  // 3.7 行首复选框多选：先开底栏多选开关，连接 + 文件夹混合，支持全选后一次批量删除
  await wait('复选框多选连接与文件夹并批量删除', async () => {
    await reset()
    await page.locator('.db-tree-footer-btn.is-multi-toggle').click()
    await rowOf('c0').hover()
    await page.locator('[data-connection-id="c0"] .db-tree-pick input').check()
    const folderOwnRow = page.locator('[data-tree-kind="folder"][data-tree-id="f3"] > .db-tree-folder > .db-tree-row')
    await folderOwnRow.hover()
    await folderOwnRow.locator('.db-tree-pick input').check()
    const bar = page.locator('.db-tree-selection')
    await bar.waitFor()
    assert.equal(await bar.getByRole('button', { name: '移动到文件夹' }).count(), 0, '批量条不再提供移动')
    await bar.locator('.db-tree-selection-pick input').check()
    await bar.getByRole('button', { name: '删除' }).click()
    await page.waitForFunction(() => (JSON.parse(document.getElementById('state').textContent).calls || []).some(call => call.delete), null, { timeout: 4000 })
    const called = (await state()).calls.find(call => call.delete).delete
    assert.deepEqual(called, { connections: ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'], folders: ['f1', 'f2', 'f3', 'f4'] }, '全选应覆盖全部连接与文件夹')
    assert.equal(await page.locator('.db-tree-selection').count(), 0, '删除后清空选中')
    assert.equal(await page.locator('.db-tree-footer-btn.is-multi-toggle').getAttribute('aria-pressed'), 'false', '批量删除后退出多选')
    assert.equal(await page.locator('.db-conn-tree').evaluate(el => el.classList.contains('is-picking')), false, '批量删除后复选框隐藏')
  })

  // 3.75 父子级联：选父级全选子树；取消子项父级退回半选并退出已选；重新勾满/点半选父级恢复全选；多选条常驻
  await wait('父子级联三态与常驻多选条', async () => {
    await reset()
    const pickToggle = page.locator('.db-tree-footer-btn.is-multi-toggle')
    const bar = page.locator('.db-tree-selection')
    const headerPick = bar.locator('.db-tree-selection-pick input')
    const deleteButton = bar.getByRole('button', { name: '删除' })
    const folderPick = label => folderRow(label).locator(':scope > .db-tree-folder > .db-tree-row .db-tree-pick input')
    const connPick = id => page.locator(`[data-connection-id="${id}"] .db-tree-pick input`).first()
    const countOf = async () => (await bar.locator('.db-tree-selection-count').textContent()).replace(/\s+/g, ' ').trim()
    await pickToggle.click()
    await bar.waitFor()
    assert.equal(await countOf(), '已选 0 项', '进入多选后 0 选中也常驻显示批量条')
    assert.equal(await deleteButton.isDisabled(), true, '0 选中时删除按钮禁用')
    await folderPick('生产库').check()
    assert.equal(await folderPick('生产库').isChecked(), true, '勾选父文件夹')
    assert.equal(await connPick('c2').isChecked(), true, '父级级联选中直接子连接')
    assert.equal(await connPick('c3').isChecked(), true, '父级级联选中同级子连接')
    assert.equal(await folderPick('子文件夹').isChecked(), true, '父级级联选中子文件夹')
    assert.equal(await connPick('c4').isChecked(), true, '父级级联选中孙级连接')
    assert.equal(await countOf(), '已选 5 项', '父级全选计入文件夹与全部后代（实际 ' + await countOf() + '）')
    await connPick('c2').uncheck()
    assert.equal(await folderPick('生产库').isChecked(), false, '取消任一子项后父级退出已选')
    assert.equal(await folderPick('生产库').evaluate(el => el.indeterminate), true, '取消任一子项后父级进入半选')
    assert.equal(await headerPick.evaluate(el => el.indeterminate), true, '全选表头同步进入半选')
    assert.equal(await countOf(), '已选 3 项', '批量计数只保留仍勾选的后代（实际 ' + await countOf() + '）')
    assert.equal(await deleteButton.isDisabled(), false, '仍有勾选子项时可批量删除')
    await connPick('c2').check()
    assert.equal(await folderPick('生产库').isChecked(), true, '重新勾满全部子项后父级恢复已选')
    assert.equal(await folderPick('生产库').evaluate(el => el.indeterminate), false, '恢复后不再是半选')
    assert.equal(await countOf(), '已选 5 项', '重新勾满后计数恢复')
    await connPick('c2').uncheck()
    assert.equal(await folderPick('生产库').evaluate(el => el.indeterminate), true, '再次取消后回到半选')
    await folderPick('生产库').click()
    assert.equal(await folderPick('生产库').isChecked(), true, '点击半选父级恢复全选')
    assert.equal(await connPick('c2').isChecked(), true, '点半选父级级联选中缺失子项')
    assert.equal(await countOf(), '已选 5 项', '点半选父级后恢复整组计数')
    await folderPick('生产库').uncheck()
    assert.equal(await countOf(), '已选 0 项', '取消父级清空整棵子树')
    assert.equal(await connPick('c2').isChecked(), false, '取消父级级联取消子连接')
    assert.equal(await folderPick('子文件夹').isChecked(), false, '取消父级级联取消子文件夹')
    assert.equal(await deleteButton.isDisabled(), true, '清空后删除按钮重新禁用')
    assert.equal(await bar.getByRole('button', { name: '取消' }).count(), 1, '多选条保留「取消」文案')
  })

  // 3.8 连接行：单击不展开，双击展开/收起（拖拽另行验证）
  await wait('双击连接行展开收起', async () => {
    await page.reload()
    await page.locator('.db-conn-tree').waitFor()
    await rowOf('c0').click()
    assert.equal(await page.locator('[data-fixture-source="c0"]').count(), 0, '单击不得展开连接子树')
    await rowOf('c0').dblclick()
    await page.locator('[data-fixture-source="c0"]').waitFor()
    await rowOf('c0').dblclick()
    await page.locator('[data-fixture-source="c0"]').waitFor({ state: 'detached' })
  })

  // 3.9 连接预览卡片：无原生名称 tooltip，可移入，双击完整选中并复制完整值
  await wait('连接预览卡片可移入并完整复制', async () => {
    await reset()
    const nameLabel = page.locator('[data-connection-id="c1"] .db-tree-label').first()
    assert.equal(await nameLabel.getAttribute('data-title'), null, '连接名不再挂截断原生 title（完整名称由连接预览卡片承担）')
    assert.equal(await nameLabel.getAttribute('title'), null, '连接名不再出现原生悬停名称 tooltip')
    await rowOf('c1').hover()
    const card = page.locator('.db-conn-preview')
    await card.waitFor({ timeout: 3000 })
    assert.equal(await card.locator('.db-conn-preview-name').textContent(), '订单查询', '卡片第一行显示完整连接名')
    const box = await card.boundingBox()
    assert.ok(box, '卡片应可定位')
    await page.mouse.move(box.x + box.width / 2, box.y + 24)
    await page.waitForTimeout(260)
    assert.equal(await card.count(), 1, '指针移入卡片后保持打开')
    const target = card.locator('dd', { hasText: 'analytics-db-primary.internal.example.com' })
    await target.dblclick()
    assert.equal(await page.evaluate(() => window.getSelection()?.toString() || ''), 'analytics-db-primary.internal.example.com', '双击完整选中字段值')
    await page.evaluate(() => {
      const node = [...document.querySelectorAll('.db-conn-preview dd')].find(item => item.textContent === 'analytics-db-primary.internal.example.com')
      const range = document.createRange()
      range.setStart(node.firstChild, 0)
      range.setEnd(node.firstChild, 8)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
    })
    const copied = await page.evaluate(() => {
      const clipboardData = new DataTransfer()
      const event = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData })
      const dispatched = document.querySelector('.db-conn-preview').dispatchEvent(event)
      return { text: clipboardData.getData('text/plain'), prevented: !dispatched }
    })
    assert.equal(copied.text, 'analytics-db-primary.internal.example.com', '复制写入完整字段值')
    assert.equal(copied.prevented, true, '复制由卡片接管')
  })

  // 4. 4px 拿起、源行隐藏、扁插线、按拿起后布局命中、落位
  await reset()
  await wait('4px 拿起并按拿起后布局落位', async () => {
    const source = await rowBox('c0')
    await press(source)
    await lift(source)
    assert.equal(await page.locator('[data-connection-id="c0"]').evaluate(node => getComputedStyle(node).display), 'none', '被拖行必须从布局中隐藏')
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).userSelect), 'none', '拖拽期间必须禁用文本选中')
    const line = page.locator('[data-tree-drop-line]')
    await line.waitFor()
    const lineBox = await line.boundingBox()
    assert.equal(Math.round(lineBox.height), 10, '插线外框固定 10px')
    assert.equal(Math.round((await line.locator('.db-tree-insert-line').boundingBox()).height), 2, '插线内层 2px')
    assert.equal(await line.evaluate(node => getComputedStyle(node).position), 'absolute', '插线必须是覆盖层，不参与布局')
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-kind'), 'connection')
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-id'), 'c1')
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-position'), 'after')
    const root = await page.locator('.db-conn-tree').boundingBox()
    assert.ok(Math.abs((lineBox.x - root.x) - 4) <= 1, `根级插线缩进应为 4px（实际 ${lineBox.x - root.x}）`)
    await page.mouse.up()
    await page.waitForFunction(() => JSON.parse(document.getElementById('state').textContent).connections.map(row => row.id).join(',') === 'c1,c0,c2,c3,c4,c5')
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).userSelect), 'auto', '结束后必须恢复文本选中')
  })

  // 5. Esc 取消
  await reset()
  await wait('Esc 取消拖拽后复原', async () => {
    const source = await rowBox('c0')
    await press(source)
    await lift(source)
    await page.keyboard.press('Escape')
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    assert.equal(await page.locator('[data-drag-card]').count(), 0, 'Esc 后必须立即取消拖拽')
    assert.notEqual(await page.locator('[data-connection-id="c0"]').evaluate(node => getComputedStyle(node).display), 'none', 'Esc 后源行必须复原')
    const current = await state()
    assert.deepEqual(current.connections.map(row => row.id), ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'])
  })

  // 6. pointercancel 取消
  await wait('pointercancel 取消拖拽后复原', async () => {
    const source = await rowBox('c0')
    await press(source)
    await lift(source)
    await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true })))
    await page.locator('[data-drag-card]').waitFor({ state: 'detached' })
    assert.notEqual(await page.locator('[data-connection-id="c0"]').evaluate(node => getComputedStyle(node).display), 'none')
    await page.mouse.up()
  })

  // 7. 右键不启拖 + 连接右键新建查询置顶（未连接也显示）
  await wait('右键不启拖只弹菜单', async () => {
    await reset()
    const source = await rowBox('c0')
    await page.mouse.move(source.x + GRAB_X, source.y + 8)
    await page.mouse.down({ button: 'right' })
    await page.mouse.move(source.x + GRAB_X + 20, source.y + 30)
    assert.equal(await page.locator('[data-drag-card]').count(), 0, '右键不得进入拖拽')
    assert.notEqual(await page.locator('[data-connection-id="c0"]').evaluate(node => getComputedStyle(node).display), 'none')
    await page.mouse.up({ button: 'right' })
    await page.keyboard.press('Escape')
  })

  await wait('连接右键新建查询置顶（未连接也显示）', async () => {
    await reset()
    const source = rowOf('c5')
    await source.click({ button: 'right' })
    const items = page.getByRole('menuitem')
    await items.first().waitFor()
    assert.equal((await items.first().textContent() || '').trim(), '新建查询', '连接右键第一项应为新建查询')
    await items.first().click()
    await page.waitForFunction(() => (JSON.parse(document.getElementById('state').textContent).calls || []).some(call => call.newQuery === 'c5'), null, { timeout: 4000 })
  })

  await wait('A 方案图标：加粗描边、暗色品牌色与 MySQL 强化', async () => {
    await reset()
    const light = await page.evaluate(() => {
      const row = document.querySelector('[data-connection-id="c1"] > .db-tree-conn > .db-tree-row')
      const svg = row.querySelector('.db-tree-dialect')
      const path = svg.querySelector('path')
      return {
        fill: getComputedStyle(path).fill,
        stroke: getComputedStyle(path).strokeWidth,
        filter: getComputedStyle(svg).filter,
      }
    })
    assert.equal(light.fill, 'rgb(0, 80, 122)', '亮色 MySQL 用更深的品牌蓝')
    assert.equal(light.stroke, '4px', '亮色 MySQL 同样叠加 4 单位描边')
    assert.ok(light.filter.includes('brightness(0.94)') && light.filter.includes('saturate(1.16)'), `亮色 MySQL 单独加深增饱和（实际 ${light.filter}）`)
    await page.evaluate(() => document.querySelector('.db-workbench').classList.add('db-dark'))
    const info = await page.evaluate(() => {
      const row = id => document.querySelector(`[data-connection-id="${id}"] > .db-tree-conn > .db-tree-row`)
      const svg = id => row(id).querySelector('.db-tree-dialect')
      const badge = id => row(id).querySelector('.db-tree-status')
      const mysql = svg('c1')
      const mysqlPath = mysql.querySelector('path')
      const pg = svg('c5')
      const off = svg('c5')
      return {
        markW: row('c1').querySelector('.db-tree-dialect-mark').getBoundingClientRect().width,
        dotW: badge('c1').getBoundingClientRect().width,
        mysqlFill: getComputedStyle(mysqlPath).fill,
        mysqlStroke: getComputedStyle(mysqlPath).strokeWidth,
        mysqlFilter: getComputedStyle(mysql).filter,
        pgStroke: pg.querySelector('g') ? getComputedStyle(pg.querySelector('g')).strokeWidth : '',
        offFilter: getComputedStyle(off).filter,
        offOpacity: getComputedStyle(off).opacity,
      }
    })
    assert.equal(info.markW, 13, 'A 方案连接 logo 仍为 13px')
    assert.equal(info.dotW, 5, '状态点放大到 5px')
    assert.equal(info.mysqlFill, 'rgb(69, 200, 255)', '深色 MySQL 用高饱和天蓝')
    assert.equal(info.mysqlStroke, '4px', '深色 MySQL 叠加描边加粗')
    assert.ok(info.mysqlFilter.includes('brightness(1.08)') && info.mysqlFilter.includes('saturate(1.25)'), `深色 MySQL 单独提亮饱和（实际 ${info.mysqlFilter}）`)
    assert.equal(info.pgStroke, '13px', '描边类 logo 8→13')
    assert.ok(!info.offFilter.includes('grayscale'), '离线连接不再灰阶洗白')
    assert.ok(info.offFilter.includes('saturate(0.58)') && info.offFilter.includes('brightness(1.22)') && info.offOpacity === '0.96', `离线 logo 保留品牌色并略降饱和（实际 ${info.offFilter} / ${info.offOpacity}）`)
    await page.evaluate(() => document.querySelector('.db-workbench').classList.remove('db-dark'))
  })

  // 8. 行内操作按钮不启拖
  await wait('行内操作按钮不启拖', async () => {
    await page.locator('[data-connection-id="c0"]').hover()
    const menu = page.getByLabel('更多 概览 操作')
    await menu.hover()
    const box = await menu.boundingBox()
    await page.mouse.down()
    await page.mouse.move(box.x + box.width + 30, box.y + 30)
    assert.equal(await page.locator('[data-drag-card]').count(), 0, '操作按钮不得进入拖拽')
    assert.notEqual(await page.locator('[data-connection-id="c0"]').evaluate(node => getComputedStyle(node).display), 'none')
    await page.mouse.up()
    await page.keyboard.press('Escape')
  })

  // 9. 拖入文件夹：自动展开、插线落在最后一个后代之后、落位到文件夹末尾
  await reset()
  await wait('拖入文件夹按真实落位插线', async () => {
    await page.getByLabel('折叠 生产库').click()
    const source = await rowBox('c1')
    await press(source)
    await lift(source)
    const folder = await folderBox('生产库')
    await page.mouse.move(folder.x + GRAB_X, folder.y + folder.height / 2)
    await page.locator('[data-tree-drop-line]').waitFor()
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-kind'), 'folder')
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-id'), 'f1')
    assert.equal(await page.locator('.db-tree-folder-row.is-drop-into').count(), 1, '目标文件夹必须高亮')
    await rowOf('c3').waitFor()
    await page.waitForFunction(() => {
      const line = document.querySelector('[data-tree-drop-line]')
      const row = document.querySelector('[data-connection-id="c3"] > .db-tree-conn > .db-tree-row')
      if (!line || !row) return false
      const lineBox = line.getBoundingClientRect(), rowBox = row.getBoundingClientRect()
      return Math.abs((lineBox.top + lineBox.height / 2) - rowBox.bottom) <= 1
    })
    const line = await page.locator('[data-tree-drop-line]').boundingBox()
    const root = await page.locator('.db-conn-tree').boundingBox()
    assert.ok(Math.abs((line.x - root.x) - 16) <= 1, `子级插线缩进应为 16px（实际 ${line.x - root.x}）`)
    await page.mouse.up()
    await page.waitForFunction(() => {
      const current = JSON.parse(document.getElementById('state').textContent)
      return current.connections.map(row => `${row.id}:${row.folderId}`).join(',') === 'c0:,c2:f1,c3:f1,c1:f1,c4:f2,c5:f3'
    })
  })

  // 10. 拖到根级末尾
  await wait('拖到根级末尾', async () => {
    const source = await rowBox('c5')
    await press(source)
    await lift(source)
    const drop = page.locator('[data-tree-root-drop]')
    await drop.waitFor()
    const box = await drop.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.locator('[data-tree-drop-line]').waitFor()
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-kind'), 'root')
    await page.mouse.up()
    await page.waitForFunction(() => {
      const current = JSON.parse(document.getElementById('state').textContent)
      return current.connections.map(row => `${row.id}:${row.folderId}`).join(',') === 'c0:,c5:,c2:f1,c3:f1,c1:f1,c4:f2'
    })
  })

  // 11. 文件夹拖进文件夹：整棵子树跟随，parentId 落盘
  await reset()
  await wait('文件夹拖进文件夹', async () => {
    const source = await folderBox('测试库')
    await press(source)
    await lift(source)
    assert.equal(
      await page.locator('[data-tree-kind="folder"][data-tree-id="f3"]').evaluate(node => getComputedStyle(node).display),
      'none',
      '被拖文件夹必须连同子树从布局中隐藏',
    )
    const target = await folderBox('生产库')
    await page.mouse.move(target.x + GRAB_X, target.y + target.height / 2)
    await page.locator('[data-tree-drop-line]').waitFor()
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-kind'), 'folder')
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-id'), 'f1')
    assert.equal(await page.locator('[data-tree-kind="folder"][data-tree-id="f1"].is-drop-into').count(), 1, '文件夹中段应判为移入')
    await page.mouse.up()
    await page.waitForFunction(() => {
      const current = JSON.parse(document.getElementById('state').textContent)
      return current.folders.map(folder => `${folder.id}:${folder.parentId}`).join(',') === 'f1:,f2:f1,f3:f1,f4:'
    })
  })

  // 12. 文件夹拖出到根级
  await reset()
  await wait('文件夹拖出到根级', async () => {
    const source = await folderBox('子文件夹')
    await press(source)
    await lift(source)
    const drop = page.locator('[data-tree-root-drop]')
    await drop.waitFor()
    const box = await drop.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.locator('[data-tree-drop-line]').waitFor()
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-kind'), 'root')
    await page.mouse.up()
    await page.waitForFunction(() => {
      const current = JSON.parse(document.getElementById('state').textContent)
      return current.folders.map(folder => `${folder.id}:${folder.parentId}`).join(',') === 'f1:,f3:,f4:,f2:'
    })
  })

  // 13. 文件夹之间排序：上沿 = 排到目标之前
  await reset()
  await wait('文件夹之间排序', async () => {
    const source = await folderBox('测试库')
    await press(source)
    await lift(source)
    const target = await folderBox('生产库')
    await page.mouse.move(target.x + GRAB_X, target.y + 3)
    await page.locator('[data-tree-drop-line]').waitFor()
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-kind'), 'folder')
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-id'), 'f1')
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-position'), 'before')
    assert.equal(await page.locator('.db-tree-folder-row.is-drop-into').count(), 0, '排序区不得误判为移入')
    await page.mouse.up()
    await page.waitForFunction(() => {
      const current = JSON.parse(document.getElementById('state').textContent)
      return current.folders.map(folder => `${folder.id}:${folder.parentId}`).join(',') === 'f3:,f1:,f2:f1,f4:'
    })
  })

  assert.deepEqual(errors, [])
  const report = { status: 'PASS', checks, pageErrors: errors }
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  await browser.close()
  await new Promise(done => server.close(done))
}
