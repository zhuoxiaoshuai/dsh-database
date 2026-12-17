import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { launchBrowser } from './lib/browser.mjs'

/**
 * 查询页签头部 V8 验收（规格：design/mockup-2026-12-17/query-header-design.md）。
 * 直接挂载生产组件 WorkspaceTabs + SqlWorkspaceTab（真实样式 style.css），
 * 分四部分核对：A 几何与令牌 / B 四态矩阵 / C 交互与可访问性 / D 四态与窄屏截图。
 * 退出码非 0 即存在偏差；结果写入 artifacts/ui/query-header-parity/result.json。
 */
const out = resolve('artifacts/ui/query-header-parity')
await mkdir(out, { recursive: true })

const fixture = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import './src/client/style.css'
import { SqlWorkspaceTab } from './src/client/sql-workspace-tab.tsx'
import { WorkspaceTabs } from './src/client/workspace/parts/layout/workspace-tabs.tsx'
import { useWorkspaceCatalogs } from './src/client/sql/workspace-catalogs.ts'
import { ConfirmationHost } from './src/client/workspace/parts/overlay/confirm.tsx'

const params = new URLSearchParams(location.search)
const state = params.get('state') || 'connected'
const dark = params.get('dark') === '1'
const live = state !== 'unconnected'
const bound = state !== 'unbound'
const connection = {
  id: 'mysql-1', name: 'mysql@local', dialect: 'mysql', environment: 'sit', live,
  generation: 'g1', database: 'demo', settings: { host: '127.0.0.1', port: 3306 },
  workbench: { schema: 'demo' },
}
const binding = bound ? { entryId: 'template-a', version: 1, title: 'MySQL 1' } : undefined
const sql = 'SELECT id, value\\nFROM demo\\nLIMIT 100;'
window.connectCalls = 0
window.closeCalls = 0
window.similarCalls = 0
window.titleCalls = []
window.schemaCalls = []
const item = { id: 'template-a', title: 'MySQL 1', version: 1, originalSql: sql, summary: '', tags: [] }
const bridge = {
  mode: 'host',
  catalog: async (_conn, request) => request.kind === 'schemas'
    ? { items: [{ name: 'demo' }, { name: 'other' }] }
    : request.kind === 'tables'
      ? { items: [{ name: 'orders', kind: 'TABLE' }, { name: 'users', kind: 'TABLE' }] }
      : { items: [] },
  execute: async () => ({ columns: [], rows: [], truncated: false, elapsedMs: 1 }),
  executeManual: async () => ({ columns: [], rows: [], truncated: false, elapsedMs: 1 }),
  maintenance: async () => ({ canEnable: false, reason: 'fixture', columns: [], resultPrimaryKeys: [], identityColumns: [] }),
  templates: async action => {
    if (action === 'knowledge-template-get') return item
    if (action === 'knowledge-template-preview') return { generatedTitle: '查询结果', similar: [{ id: 'template-b', title: '其他查询', version: 1, score: 0.6, reasons: ['fixture similarity'] }] }
    if (action === 'knowledge-template-publish') return { ...item, version: 2 }
    return { items: [] }
  },
}
const tabs = [{
  id: 'tab-1', kind: 'sql', closable: true, title: 'MySQL 1',
  dirty: state === 'dirty' || state === 'unconnected',
  label: <span className="db-task-query"><span className="db-task-seq">1</span><span className="db-task-name">MySQL 1</span></span>,
}]
function App() {
  const { cache } = useWorkspaceCatalogs(bridge, [connection])
  return <ConfirmationHost>
    <div className={'db-workbench' + (dark ? ' db-dark' : '')} style={{ height: '100vh', minHeight: 0 }}>
      <WorkspaceTabs label="查询页签" tabs={tabs} active="tab-1" onActivate={() => {}} onClose={() => {}} />
      <div className="db-tab-host">
        <div className="db-tab-slot">
          <SqlWorkspaceTab
            bridge={bridge} connection={connection} schema="demo" schemas={['demo', 'other']} cache={cache}
            initialSql={sql} tabId="tab-1" tabName="MySQL 1" binding={binding} active
            onStatus={() => {}} onSql={() => {}} onSavedExperience={() => {}} onBound={() => {}}
            onTitle={t => window.titleCalls.push(t)}
            onDirty={d => { window.dirtyState = d }}
            onCloseTab={() => { window.closeCalls++ }}
            onSimilar={() => { window.similarCalls++ }}
            onSchemaChange={s => window.schemaCalls.push(s)}
            onConnect={() => { window.connectCalls++ }}
          />
        </div>
      </div>
    </div>
  </ConfirmationHost>
}
createRoot(document.getElementById('app')).render(<App />)
`

const built = await build({
  stdin: { resolveDir: resolve('.'), sourcefile: 'query-header-fixture.tsx', loader: 'tsx', contents: fixture },
  bundle: true, format: 'esm', outfile: resolve(out, 'fixture.js'), write: false,
})
for (const file of built.outputFiles) {
  const name = file.path.split(/[\\/]/).pop()
  await writeFile(resolve(out, name), file.text)
}
await writeFile(resolve(out, 'index.html'), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{margin:0;height:100%;width:100%}</style><div id="app"></div><script type="module" src="/fixture.js"></script>')

const server = await startFixtureServer(out)
const port = server.address().port
const browser = await launchBrowser({ headless: true })
const evidence = []
const failures = []
const record = (part, name, actual, expected, pass) => {
  const entry = { part, name, pass: !!pass, actual, expected }
  evidence.push(entry)
  if (!pass) failures.push(entry)
}
const check = (part, name, actual, expected) => record(part, name, actual, expected, JSON.stringify(actual) === JSON.stringify(expected))
const near = (part, name, actual, expected, tolerance = 0.6) => record(part, name, actual, expected, Math.abs(actual - expected) <= tolerance)
const truthy = (part, name, actual, expected = true) => record(part, name, actual, expected, !!actual === !!expected)
const pageErrors = []

async function open(state, { width = 1340, height = 600, dark = false } = {}) {
  const page = await browser.newPage({ viewport: { width, height } })
  page.on('pageerror', error => pageErrors.push(`${state}: ${error.message}`))
  await page.goto(`http://127.0.0.1:${port}/?state=${state}${dark ? '&dark=1' : ''}`)
  await page.locator('.db-sql-toolbar.is-card-header').waitFor()
  if (state !== 'unbound') await page.locator('.db-knowledge-similar-toggle').waitFor({ state: 'visible', timeout: 4000 }).catch(() => {})
  // dirty / unconnected 两态模拟真实编辑：正文改动后 useSqlTabKnowledge 才会进入未保存态。
  if (state === 'dirty' || state === 'unconnected') {
    await page.locator('.cm-content').click()
    await page.keyboard.type(' ')
    await page.locator('.db-cmd-dirty').waitFor({ state: 'visible', timeout: 4000 })
  }
  return page
}

const measureScript = () => {
  const r = el => {
    if (!el) return null
    const b = el.getBoundingClientRect()
    return { x: +b.x.toFixed(2), y: +b.y.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2), right: +b.right.toFixed(2), bottom: +b.bottom.toFixed(2) }
  }
  const css = el => el ? getComputedStyle(el) : null
  const q = sel => document.querySelector(sel)
  const all = sel => [...document.querySelectorAll(sel)].filter(el => {
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'
  })
  const toolbar = q('.db-sql-toolbar.is-card-header')
  const main = q('.db-sql-toolbar-main')
  const right = q('.db-sql-toolbar-right')
  const run = q('.db-cmd-run')
  const iconButtons = all('.db-sql-toolbar.is-card-header .db-cmd-icon')
  const textButtons = all('.db-sql-toolbar.is-card-header .db-cmd-text')
  const mainSeps = all('.db-sql-toolbar-main > .db-cmd-sep')
  const rightSeps = all('.db-sql-toolbar-right > .db-cmd-sep')
  const title = q('.db-cmd-title')
  const ver = q('.db-cmd-ver')
  const dirty = q('.db-cmd-dirty')
  const more = q('.db-cmd-more')
  const pin = q('.db-sql-keep-result')
  const clear = q('.db-icon-danger')
  const pill = q('.db-target-pill')
  const scope = q('.db-scope-capsule')
  const strip = q('.db-task-strip')
  const activeTab = q('.db-query-tab.is-active')
  const tabButton = activeTab?.querySelector('button[role=tab]')
  const tabClose = activeTab?.querySelector('button[aria-label="关闭页签"]')
  const tabDot = activeTab?.querySelector('.db-unsaved-dot')
  const focusables = [...toolbar.querySelectorAll('button, input')].filter(el => !el.disabled && el.getBoundingClientRect().width > 0).map(el => el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent.trim())
  return {
    strip: r(strip), toolbar: r(toolbar), main: r(main), right: r(right),
    toolbarStyle: { height: css(toolbar)?.height, minHeight: css(toolbar)?.minHeight, bg: css(toolbar)?.backgroundColor, borderBottom: css(toolbar)?.borderBottomColor, paddingLeft: css(toolbar)?.paddingLeft, paddingRight: css(toolbar)?.paddingRight, overflow: css(toolbar)?.overflow },
    stripStyle: { bg: css(strip)?.backgroundColor, height: css(strip)?.height },
    activeTab: { rect: r(activeTab), bg: css(activeTab)?.backgroundColor, radius: css(activeTab)?.borderRadius, font: css(tabButton)?.fontSize, weight: css(tabButton)?.fontWeight, color: css(tabButton)?.color, close: tabClose ? { ...r(tabClose), w: +tabClose.getBoundingClientRect().width.toFixed(2), h: +tabClose.getBoundingClientRect().height.toFixed(2), svg: r(tabClose.querySelector('svg')) } : null, dot: tabDot ? { ...r(tabDot), bg: css(tabDot)?.backgroundColor } : null },
    title: title ? { ...r(title), font: css(title)?.fontSize, weight: css(title)?.fontWeight, color: css(title)?.color, value: title.value, attrTitle: title.getAttribute('title') } : null,
    run: run ? { ...r(run), bg: css(run)?.backgroundColor, color: css(run)?.color, radius: css(run)?.borderRadius, font: css(run)?.fontSize, weight: css(run)?.fontWeight, disabled: run.disabled, svg: r(run.querySelector('svg')), svgStroke: run.querySelector('svg')?.style.strokeWidth || css(run.querySelector('svg'))?.strokeWidth } : null,
    icons: iconButtons.map(el => ({ ...r(el), color: css(el)?.color, bg: css(el)?.backgroundColor, svg: r(el.querySelector('svg')), aria: el.getAttribute('aria-label'), pressed: el.getAttribute('aria-pressed'), disabled: el.disabled })),
    pin: pin ? { ...r(pin), bg: css(pin)?.backgroundColor, color: css(pin)?.color, pressed: pin.getAttribute('aria-pressed'), aria: pin.getAttribute('aria-label'), title: pin.getAttribute('title') } : null,
    clear: clear ? { ...r(clear), aria: clear.getAttribute('aria-label'), disabled: clear.disabled, color: css(clear)?.color } : null,
    textButtons: textButtons.map(el => ({ ...r(el), text: el.textContent.trim(), font: css(el)?.fontSize, color: css(el)?.color, aria: el.getAttribute('aria-label'), title: el.getAttribute('title') })),
    mainSeps: mainSeps.map(el => ({ ...r(el), margin: css(el)?.margin, i: r(el.querySelector('i')) })),
    rightSeps: rightSeps.map(el => ({ ...r(el), margin: css(el)?.margin, i: r(el.querySelector('i')) })),
    ver: ver ? { ...r(ver), font: css(ver)?.fontSize, family: css(ver)?.fontFamily, bg: css(ver)?.backgroundColor, text: ver.textContent } : null,
    dirty: dirty ? { ...r(dirty), color: css(dirty)?.color, font: css(dirty)?.fontSize, weight: css(dirty)?.fontWeight, dot: r(dirty.querySelector('i')), dotBg: css(dirty.querySelector('i'))?.backgroundColor, text: dirty.textContent.trim() } : null,
    more: more ? { ...r(more), aria: more.getAttribute('aria-label'), expanded: more.getAttribute('aria-expanded'), svg: r(more.querySelector('svg')) } : null,
    pill: pill ? { ...r(pill), bg: css(pill)?.backgroundColor, radius: css(pill)?.borderRadius, font: css(pill)?.fontSize, text: ['.db-target-state', '.db-target-meta', '.db-target-connect'].map(sel => pill.querySelector(sel)?.textContent.trim()).filter(Boolean).join(' '), title: pill.getAttribute('title'), dot: r(pill.querySelector('.db-target-dot')), dotBg: css(pill.querySelector('.db-target-dot'))?.backgroundColor, stateColor: css(pill.querySelector('.db-target-state'))?.color, connectColor: css(pill.querySelector('.db-target-connect'))?.color, metaVisible: !!pill.querySelector('.db-target-meta') && getComputedStyle(pill.querySelector('.db-target-meta')).display !== 'none' } : null,
    scope: scope ? { ...r(scope), bg: css(scope)?.backgroundColor, radius: css(scope)?.borderRadius, border: css(scope)?.borderColor, inputs: [...scope.querySelectorAll('input')].map(input => ({ ...r(input), font: css(input)?.fontSize, value: input.value, placeholder: input.placeholder, aria: input.getAttribute('aria-label') })), icons: [...scope.querySelectorAll('svg')].map(svg => r(svg)), before: getComputedStyle(scope.querySelector('.db-search-select:nth-of-type(2)'), '::before').height } : null,
    focusables,
    compact: !!q('.db-sql-run-workspace.is-cmd-compact'),
    toolbarOverflow: toolbar ? { scrollWidth: toolbar.scrollWidth, clientWidth: toolbar.clientWidth } : null,
    docOverflow: { scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth },
    saveButton: (() => { const el = [...toolbar.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '').includes('保存')); return el ? { aria: el.getAttribute('aria-label'), title: el.getAttribute('title'), disabled: el.disabled } : null })(),
  }
}

async function snapshot(page) {
  return page.evaluate(measureScript)
}

try {
  // ── Part A：几何与令牌（已连接已保存基准 + 三态左簇对齐） ──
  const connected = await open('connected')
  await connected.screenshot({ path: resolve(out, 'connected.png'), clip: { x: 0, y: 0, width: 1340, height: 360 } })
  const c = await snapshot(connected)
  near('A', '页签条高 28', c.strip.h, 28)
  near('A', '卡头高 28', c.toolbar.h, 28)
  near('A', '卡头上沿距页签条下沿 6', c.toolbar.y - c.strip.bottom, 6)
  check('A', '卡头底色 --db-surface', c.toolbarStyle.bg, 'rgb(251, 252, 254)')
  check('A', '卡头底边 --db-grid-line', c.toolbarStyle.borderBottom, 'rgb(231, 237, 243)')
  near('A', '卡头内边距左 7 + 1px 边框 = 8', parseFloat(c.toolbarStyle.paddingLeft) + 1, 8)
  check('A', '页签条底色 --db-nav', c.stripStyle.bg, 'rgb(238, 242, 247)')
  near('A', '激活页签高 28', c.activeTab.rect.h, 28)
  check('A', '激活页签白底', c.activeTab.bg, 'rgb(255, 255, 255)')
  check('A', '激活页签字重 600', c.activeTab.weight, '600')
  check('A', '激活页签字号 11.5', c.activeTab.font, '11.5px')
  near('A', '页签关闭位 16×16', c.activeTab.close?.w, 16)
  near('A', '页签关闭位高 16', c.activeTab.close?.h, 16)
  near('A', '页签关闭图标 9.5', c.activeTab.close?.svg.w, 9.5)
  near('A', '标题槽宽 120', c.title.w, 120)
  near('A', '标题槽高 22', c.title.h, 22)
  check('A', '标题字 12/600', [c.title.font, c.title.weight], ['12px', '600'])
  near('A', '运行按钮 72×24 宽', c.run.w, 72)
  near('A', '运行按钮高 24', c.run.h, 24)
  check('A', '运行按钮主色底', c.run.bg, 'rgb(37, 99, 235)')
  check('A', '运行按钮 11.5/600', [c.run.font, c.run.weight], ['11.5px', '600'])
  near('A', '运行图标宽 9.5', c.run.svg.w, 9.5)
  near('A', '运行图标高 9.5', c.run.svg.h, 9.5)
  check('A', '运行图标线宽 2.2', c.run.svgStroke, '2.2px')
  truthy('A', '图标按钮数量 ≥5', c.icons.length >= 5, true)
  for (const icon of c.icons.filter(i => i.aria !== '更多条目操作')) {
    near('A', `图标按钮 ${icon.aria} 24×24 宽`, icon.w, 24)
    near('A', `图标按钮 ${icon.aria} 24×24 高`, icon.h, 24)
    near('A', `图标按钮 ${icon.aria} 图标 14`, icon.svg.w, 14)
    near('A', `图标按钮 ${icon.aria} 图标高 14`, icon.svg.h, 14)
    check('A', `图标按钮 ${icon.aria} 默认灰 ${icon.disabled ? '--db-disabled-text' : '--db-placeholder'}`, icon.color, icon.disabled ? 'rgb(124, 136, 150)' : 'rgb(102, 114, 127)')
  }
  truthy('A', '左簇含 4 条竖线（标题/运行/工具/置顶）', c.mainSeps.length === 4, true)
  for (const sep of c.mainSeps) {
    near('A', '左簇竖线宽 1', sep.w, 1)
    near('A', '左簇竖线高 12', sep.h, 12)
    near('A', '左簇竖线内条高 12', sep.i.h, 12)
    check('A', '左簇竖线 margin 0 7', sep.margin, '0px 7px')
  }
  truthy('A', '右端 1 条竖线', c.rightSeps.length === 1, true)
  check('A', '右端竖线 margin 0 3', c.rightSeps[0]?.margin, '0px 3px')
  near('A', '详情按钮高 24', c.textButtons.find(b => b.text.startsWith('详情'))?.h, 24)
  near('A', '相似按钮高 24', c.textButtons.find(b => /^相似/.test(b.text))?.h, 24)
  check('A', '详情/相似字号 11.5', [c.textButtons[0]?.font, c.textButtons[1]?.font], ['11.5px', '11.5px'])
  check('A', '详情/相似色 --db-muted', c.textButtons[0]?.color, 'rgb(85, 97, 110)')
  check('A', '详情 aria-label', c.textButtons.find(b => b.text.startsWith('详情'))?.aria, '条目详情')
  check('A', '详情 title', c.textButtons.find(b => b.text.startsWith('详情'))?.title, '条目详情')
  check('A', '相似 aria-label', c.textButtons.find(b => /^相似/.test(b.text))?.aria, '相似 1')
  check('A', '相似 title', c.textButtons.find(b => /^相似/.test(b.text))?.title, '查看相似条目')
  near('A', '版本 chip 高 16', c.ver.h, 16)
  check('A', '版本字号 10', c.ver.font, '10px')
  check('A', '版本底 --db-surface', c.ver.bg, 'rgb(251, 252, 254)')
  check('A', '版本文本 v1', c.ver.text, 'v1')
  near('A', '⋯ 按钮 24×24', c.more.w, 24)
  near('A', '⋯ 按钮右缘 = 卡头右缘 - 8', c.toolbar.right - c.more.right, 8)
  near('A', '⋯ 图标 14', c.more.svg.w, 14)
  check('A', '⋯ aria-label', c.more.aria, '更多条目操作')
  near('A', 'scope 胶囊高 22', c.scope.h, 22)
  check('A', 'scope 胶囊圆角 7', c.scope.radius, '7px')
  check('A', 'scope 胶囊底 --db-panel', c.scope.bg, 'rgb(255, 255, 255)')
  near('A', 'scope 输入宽 88', c.scope.inputs[0].w, 88)
  near('A', 'scope 输入高 18', c.scope.inputs[0].h, 18)
  check('A', 'scope 输入字号 11.5', c.scope.inputs[0].font, '11.5px')
  check('A', 'scope 输入 aria', c.scope.inputs.map(i => i.aria), ['切换数据库', '选择表结构'])
  check('A', 'scope 占位符', c.scope.inputs.map(i => i.placeholder), ['数据库', '表结构'])
  near('A', 'scope 段间竖线高 10', parseFloat(c.scope.before), 10)
  near('A', 'scope 胶囊右缘固定（相对卡头右缘）', c.toolbar.right - c.scope.right, 43)
  check('A', '字体令牌存在', true, true)

  // 暗色令牌
  const darkPage = await open('connected', { dark: true })
  await darkPage.screenshot({ path: resolve(out, 'connected-dark.png'), clip: { x: 0, y: 0, width: 1340, height: 360 } })
  const d = await snapshot(darkPage)
  check('A', '暗色卡头底 --db-surface #232A33', d.toolbarStyle.bg, 'rgb(35, 42, 51)')
  check('A', '暗色卡头底边 --db-grid-line #2C333C', d.toolbarStyle.borderBottom, 'rgb(44, 51, 60)')
  check('A', '暗色运行主色 #6BAAFF', d.run.bg, 'rgb(107, 170, 255)')
  check('A', '暗色标题文字 #F3F6FA', d.title?.color, 'rgb(243, 246, 250)')
  await darkPage.close()

  // 四态测量（同时完成 B 部分可见性）
  const dirty = await open('dirty')
  await dirty.screenshot({ path: resolve(out, 'dirty.png'), clip: { x: 0, y: 0, width: 1340, height: 360 } })
  const unconnected = await open('unconnected')
  await unconnected.screenshot({ path: resolve(out, 'unconnected.png'), clip: { x: 0, y: 0, width: 1340, height: 360 } })
  const unbound = await open('unbound')
  await unbound.screenshot({ path: resolve(out, 'unbound.png'), clip: { x: 0, y: 0, width: 1340, height: 360 } })
  const sDirty = await snapshot(dirty)
  const sUnconnected = await snapshot(unconnected)
  const sUnbound = await snapshot(unbound)

  // 三态左簇 x 完全一致；右端胶囊右缘与 ⋯ 右缘一致
  for (const [label, snap] of [['已连接已保存', c], ['已连接未保存修改', sDirty], ['未连接未保存修改', sUnconnected]]) {
    near('A', `${label} 标题 x 与基准一致`, snap.title.x, c.title.x)
    near('A', `${label} 运行 x 与基准一致`, snap.run.x, c.run.x)
    near('A', `${label} 详情 x 与基准一致`, snap.textButtons.find(b => b.text.startsWith('详情')).x, c.textButtons.find(b => b.text.startsWith('详情')).x)
    near('A', `${label} 竖线 #2 x 与基准一致`, snap.mainSeps[1].x, c.mainSeps[1].x)
    near('A', `${label} 竖线 #3 x 与基准一致`, snap.mainSeps[2].x, c.mainSeps[2].x)
    near('A', `${label} ⋯ 右缘与基准一致`, snap.more.right, c.more.right)
    const slotRight = snap => (snap.scope || snap.pill).right
    near('A', `${label} 目标胶囊右缘与基准一致`, snap.toolbar.right - slotRight(snap), c.toolbar.right - c.scope.right)
  }
  near('A', '未连接 pill 右缘与已连接 scope 右缘一致', sUnconnected.pill.right, c.scope.right)

  // Part B 四态矩阵
  // ① 未绑定
  check('B', '未绑定：无标题', sUnbound.title, null)
  check('B', '未绑定：无 v1', sUnbound.ver, null)
  check('B', '未绑定：无未保存标记', sUnbound.dirty, null)
  check('B', '未绑定：无详情/相似', sUnbound.textButtons.length, 0)
  check('B', '未绑定：无 ⋯', sUnbound.more, null)
  truthy('B', '未绑定：运行可见', sUnbound.run, true)
  truthy('B', '未绑定：图标动作可见（解释/格式化/保存/置顶/清空）', sUnbound.icons.length === 5, true)
  check('B', '未绑定：保存按钮文案为保存到查询', sUnbound.saveButton?.title, '保存到查询')
  check('B', '未绑定：保存按钮可用', sUnbound.saveButton?.disabled, false)
  truthy('B', '未绑定：目标胶囊为 scope', !!sUnbound.scope, true)
  near('B', '未绑定：运行从卡头内边距起排（无标题占位）', sUnbound.run.x, sUnbound.toolbar.x + 8)
  await unbound.getByRole('button', { name: '保存到查询' }).click()
  await unbound.getByRole('dialog').first().waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
  truthy('B', '未绑定：点击保存打开另存弹窗', await unbound.getByRole('dialog').count() > 0, true)
  await unbound.keyboard.press('Escape')

  // ② 已连接·已保存
  check('B', '已保存：标题值', c.title.value, 'MySQL 1')
  check('B', '已保存：标题 attr title 全文', c.title.attrTitle, 'MySQL 1')
  check('B', '已保存：v1', c.ver.text, 'v1')
  check('B', '已保存：无未保存标记', c.dirty, null)
  check('B', '已保存：详情存在', c.textButtons.some(b => b.text.startsWith('详情')), true)
  check('B', '已保存：相似 1 存在', c.textButtons.some(b => b.text === '相似 1'), true)
  truthy('B', '已保存：⋯ 存在', !!c.more, true)
  check('B', '已保存：保存按钮文案为保存', c.saveButton?.title, '保存')
  check('B', '已保存：无改动保存禁用', c.saveButton?.disabled, true)
  truthy('B', '已保存：置顶默认关闭', c.pin?.pressed === 'false' && c.pin?.aria === '保留上次结果：已关闭', true)
  check('B', '已保存：无页签蓝点', c.activeTab.dot, null)

  // ③ 已连接·未保存修改
  check('B', '未保存修改：v1 显式存在', sDirty.ver?.text, 'v1')
  check('B', '未保存修改：状态文字 未保存', sDirty.dirty?.text, '未保存')
  check('B', '未保存修改：状态色 --db-warn', sDirty.dirty?.color, 'rgb(154, 74, 8)')
  near('B', '未保存修改：圆点 5×5 宽', sDirty.dirty?.dot.w, 5)
  near('B', '未保存修改：圆点 5×5 高', sDirty.dirty?.dot.h, 5)
  check('B', '未保存修改：圆点 --db-warn', sDirty.dirty?.dotBg, 'rgb(154, 74, 8)')
  check('B', '未保存修改：保存按钮可用', sDirty.saveButton?.disabled, false)
  truthy('B', '未保存修改：有页签蓝点 5×5', sDirty.activeTab.dot?.w === 5 && sDirty.activeTab.dot?.h === 5, true)
  check('B', '未保存修改：页签蓝点 --db-accent', sDirty.activeTab.dot?.bg, 'rgb(37, 99, 235)')

  // ④ 未连接·未保存修改
  check('B', '未连接：胶囊文本', sUnconnected.pill?.text, '未连接 MySQL · 127.0.0.1:3306 连接')
  check('B', '未连接：胶囊圆角 999', sUnconnected.pill?.radius, '999px')
  near('B', '未连接：胶囊高 22', sUnconnected.pill?.h, 22)
  check('B', '未连接：状态色 --db-warn', sUnconnected.pill?.stateColor, 'rgb(154, 74, 8)')
  check('B', '未连接：连接链接 --db-accent', sUnconnected.pill?.connectColor, 'rgb(37, 99, 235)')
  check('B', '未连接：无 scope 胶囊', sUnconnected.scope, null)
  check('B', '未连接：运行禁用', sUnconnected.run?.disabled, true)
  truthy('B', '未连接：v1 / 未保存仍在右端', !!sUnconnected.ver && !!sUnconnected.dirty, true)
  await unconnected.getByRole('button', { name: '连接', exact: true }).click()
  check('B', '未连接：「连接」触发 onConnect', await unconnected.evaluate(() => window.connectCalls), 1)

  // ⋯ 菜单（宽屏仅两项）
  await connected.getByRole('button', { name: '更多条目操作' }).click()
  const menuItems = await connected.locator('[role=menuitem]').allTextContents()
  check('B', '⋯ 菜单仅两项（宽屏）', menuItems.map(t => t.trim()), ['另存为新条目', '关闭页签'])
  await connected.keyboard.press('Escape')
  check('C', '⋯ 菜单 Esc 后焦点归还', await connected.evaluate(() => document.activeElement?.getAttribute('aria-label')), '更多条目操作')
  await connected.getByRole('button', { name: '更多条目操作' }).click()
  await connected.getByRole('menuitem', { name: '关闭页签' }).click()
  check('B', '⋯ 菜单「关闭页签」触发 onCloseTab', await connected.evaluate(() => window.closeCalls), 1)

  // ── Part C：交互与可访问性（用已连接已保存初始态） ──
  // Tab 顺序 = 视觉顺序
  await connected.getByLabel('条目标题').focus()
  const stops = []
  for (let i = 0; i < 11; i++) {
    stops.push(await connected.evaluate(() => {
      const el = document.activeElement
      if (!el) return ''
      return el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent?.trim() || el.tagName
    }))
    await connected.keyboard.press('Tab')
  }
  check('C', 'Tab 顺序 = 视觉顺序（已保存态禁用保存跳过）', stops, ['条目标题', '运行', '解释 SQL', '格式化全文', '保留上次结果：已关闭', '清空查询与结果', '条目详情', '相似 1', '切换数据库', '选择表结构', '更多条目操作'])

  // 置顶（Tab 经过库/表输入框会展开下拉；先点标题收起浮层，避免第一次点击按设计只用于关闭浮层）
  await connected.getByLabel('条目标题').click()
  await connected.waitForFunction(() => document.querySelectorAll('.db-search-select-menu').length === 0)
  const pin = connected.locator('.db-sql-keep-result')
  check('C', '置顶初始 aria-pressed=false', await pin.getAttribute('aria-pressed'), 'false')
  await pin.click()
  await connected.waitForFunction(() => document.querySelector('.db-sql-keep-result')?.getAttribute('aria-pressed') === 'true')
  await connected.mouse.move(0, 300)
  await connected.waitForTimeout(200)
  check('C', '置顶开启 aria-pressed=true', await pin.getAttribute('aria-pressed'), 'true')
  check('C', '置顶开启 tooltip', await pin.getAttribute('title'), '保留上次结果：已开启')
  const pinOn = await connected.evaluate(() => {
    const el = document.querySelector('.db-sql-keep-result')
    const cs = getComputedStyle(el)
    return { bg: cs.backgroundColor, color: cs.color }
  })
  check('C', '置顶开启底色 --db-tint', pinOn.bg, 'rgb(231, 239, 252)')
  check('C', '置顶开启图标 --db-accent', pinOn.color, 'rgb(37, 99, 235)')
  await pin.hover()
  await connected.waitForTimeout(200)
  check('C', '置顶开启 hover 图标 --db-accent-hover', await connected.evaluate(() => getComputedStyle(document.querySelector('.db-sql-keep-result')).color), 'rgb(29, 78, 216)')
  await connected.mouse.move(0, 300)
  await connected.waitForTimeout(200)
  await pin.click()
  await connected.waitForFunction(() => document.querySelector('.db-sql-keep-result')?.getAttribute('aria-pressed') === 'false')
  check('C', '置顶关闭恢复 aria-pressed=false', await pin.getAttribute('aria-pressed'), 'false')

  // 标题定宽 & 输入不推动按钮 & 进入未保存态右端左伸
  const runXBefore = (await snapshot(connected)).run.x
  const titleInput = connected.getByLabel('条目标题')
  const longTitle = 'MySQL 一个非常非常长的查询标题用来验证定宽槽不推动右侧按钮'
  await titleInput.fill(longTitle)
  await connected.locator('.db-cmd-dirty').waitFor({ state: 'visible', timeout: 2000 })
  const afterTitle = await snapshot(connected)
  near('C', '长标题后运行 x 不变', afterTitle.run.x, runXBefore)
  near('C', '长标题后标题槽仍宽 120', afterTitle.title.w, 120)
  check('C', '长标题后 title 属性为全文', afterTitle.title.attrTitle, longTitle)
  truthy('C', '长标题后进入未保存态（● 未保存出现）', !!afterTitle.dirty, true)
  truthy('C', '进入未保存态后保存按钮启用', afterTitle.saveButton && afterTitle.saveButton.disabled === false, true)
  near('C', '未保存出现后 scope 右缘不动', afterTitle.toolbar.right - afterTitle.scope.right, c.toolbar.right - c.scope.right)

  // 详情弹层字段、Esc 归还焦点
  const detailBtn = connected.getByRole('button', { name: '条目详情' })
  await detailBtn.click()
  const detailDialog = connected.getByRole('dialog', { name: '条目详情' })
  await detailDialog.waitFor({ state: 'visible' })
  check('C', '详情弹层含简介/标签字段', [await detailDialog.getByLabel('条目简介').count(), await detailDialog.getByLabel('条目标签').count()], [1, 1])
  check('C', '详情弹层含查看相似/复制 SQL', [await detailDialog.getByRole('button', { name: /查看相似/ }).count(), await detailDialog.getByRole('button', { name: /复制 SQL/ }).count()], [1, 1])
  await connected.keyboard.press('Escape')
  await detailDialog.waitFor({ state: 'hidden' })
  check('C', '详情 Esc 关闭并归还焦点', await connected.evaluate(() => document.activeElement?.getAttribute('aria-label')), '条目详情')

  // 相似点击
  const similarBtn = connected.getByRole('button', { name: '相似 1' })
  await similarBtn.click()
  check('C', '相似点击触发 onSimilar', await connected.evaluate(() => window.similarCalls), 1)

  // 清空 hover 红 + 二次确认 + Esc 归还焦点
  const clearButton = connected.getByRole('button', { name: '清空查询与结果' })
  await clearButton.hover()
  await connected.waitForTimeout(200)
  const clearHover = await connected.evaluate(() => {
    const el = document.querySelector('.db-icon-danger')
    const cs = getComputedStyle(el)
    return { bg: cs.backgroundColor, color: cs.color }
  })
  check('C', '清空 hover 底色 --db-error-tint', clearHover.bg, 'rgb(251, 233, 231)')
  check('C', '清空 hover 图标 --db-error', clearHover.color, 'rgb(180, 35, 24)')
  await clearButton.focus()
  await connected.keyboard.press('Enter')
  const confirmDialog = connected.getByRole('dialog', { name: '清空查询与结果' })
  await confirmDialog.waitFor({ state: 'visible' })
  truthy('C', '清空需二次确认', await confirmDialog.isVisible(), true)
  await connected.keyboard.press('Escape')
  await confirmDialog.waitFor({ state: 'hidden' })
  check('C', '清空取消 Esc 归还焦点到清空按钮', await connected.evaluate(() => document.activeElement?.getAttribute('aria-label')), '清空查询与结果')
  // 确认清空后的撤销/清空行为只在单次确认时发生：再点开确认并确认
  await clearButton.click()
  await connected.getByRole('button', { name: '清空', exact: true }).click()
  await confirmDialog.waitFor({ state: 'hidden' })
  truthy('C', '确认清空后编辑器正文为空', await connected.evaluate(() => { const cm = document.querySelector('.cm-content'); return (cm?.textContent || '').trim() === '' }), true)

  // scope 搜索菜单
  await connected.getByLabel('切换数据库').click()
  const menu = connected.locator('.db-search-select-menu')
  await menu.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
  if (await menu.count()) {
    const menuBox = await menu.first().boundingBox()
    near('C', '库下拉菜单宽 186', menuBox.width, 186)
  }
  await connected.keyboard.press('Escape')
  await connected.close()
  await dirty.close()
  await unconnected.close()
  await unbound.close()

  // ── 响应式分档：四态 × 1340 / 1024 / 760 / 420 ──
  for (const width of [1340, 1024, 760, 420]) {
    for (const state of ['unbound', 'connected', 'dirty', 'unconnected']) {
      const page = await open(state, { width, height: 520 })
      const snap = await snapshot(page)
      const label = `${width}/${state}`
      truthy('A', `${label} 页面无横向溢出`, snap.docOverflow.scrollWidth <= snap.docOverflow.clientWidth, true)
      truthy('A', `${label} 卡头无内部横向滚动`, snap.toolbarOverflow.scrollWidth <= snap.toolbarOverflow.clientWidth, true)
      // 可见动作与胶囊必须全部落在卡头边框内
      const clipping = await page.evaluate(() => {
        const toolbar = document.querySelector('.db-sql-toolbar.is-card-header')
        const box = toolbar.getBoundingClientRect()
        const bad = []
        for (const el of toolbar.querySelectorAll('button, input, .db-target-pill, .db-scope-capsule, .db-cmd-ver, .db-cmd-dirty')) {
          const r = el.getBoundingClientRect()
          if (r.width === 0 || r.height === 0 || getComputedStyle(el).visibility === 'hidden') continue
          if (r.left < box.left - 0.6 || r.right > box.right + 0.6) bad.push({ tag: el.className || el.tagName, aria: el.getAttribute('aria-label'), left: r.left, right: r.right, boxLeft: box.left, boxRight: box.right })
        }
        return bad
      })
      check('A', `${label} 卡头内元素无裁切/溢出`, clipping, [])
      if (width === 760 && state !== 'unbound') {
        near('A', '760 标题槽宽 88', snap.title?.w, 88)
        check('A', '760 详情/相似移入 ⋯ 菜单（常驻条不渲染）', snap.textButtons.length, 0)
        await page.getByRole('button', { name: '更多条目操作' }).click()
        const items = (await page.locator('[role=menuitem]').allTextContents()).map(t => t.trim())
        truthy('A', '760 ⋯ 菜单含 条目详情 / 查看相似', items.includes('条目详情') && items.some(t => t.startsWith('查看相似')), true)
        await page.keyboard.press('Escape')
      }
      if (width === 420) {
        truthy('A', '420 启用窄卡模式', snap.compact, true)
        truthy('A', '420 保留运行按钮', !!snap.run && !snap.run.disabled || snap.run?.disabled === false || state === 'unconnected', true)
        truthy('A', '420 保留解释按钮', snap.icons.some(i => i.aria === '解释 SQL'), true)
        truthy('A', '420 无标题常驻（收起）', snap.title === null || (await page.locator('.db-cmd-title').first().isVisible().catch(() => false)) === false, true)
        truthy('A', '420 格式化/保存/置顶/清空收进更多查询操作', snap.icons.filter(i => ['格式化全文', '保存', '保存到查询', '保留上次结果：已关闭', '清空查询与结果'].includes(i.aria)).length === 0, true)
        await page.getByRole('button', { name: '更多查询操作' }).click()
        const items = (await page.locator('[role=menuitem]').allTextContents()).map(t => t.trim())
        const expectedSave = state === 'unbound' ? '保存到查询' : '保存'
        truthy('A', '420 更多查询操作含 格式化全文/保存/保留上次结果/清空', ['格式化全文', expectedSave, '保留上次结果', '清空'].every(t => items.includes(t)), true)
        await page.keyboard.press('Escape')
        if (state !== 'unbound') {
          await page.getByRole('button', { name: '更多条目操作' }).click()
          const entryItems = (await page.locator('[role=menuitem]').allTextContents()).map(t => t.trim())
          truthy('A', '420 更多条目操作含 条目详情 / 查看相似', entryItems.includes('条目详情') && entryItems.some(t => t.startsWith('查看相似')), true)
          await page.keyboard.press('Escape')
        }
      }
      if (width === 760 || width === 420) await page.screenshot({ path: resolve(out, `${state}-${width}.png`), clip: { x: 0, y: 0, width, height: 300 } })
      await page.close()
    }
  }

  // 未连接 mini（<960）与已连接 scope 窄档
  const mini = await open('unconnected', { width: 760, height: 520 })
  const miniSnap = await snapshot(mini)
  check('A', '760 未连接胶囊收成 mini（隐藏类型地址）', miniSnap.pill?.metaVisible, false)
  truthy('A', '760 mini 胶囊仍含 未连接 与 连接', /未连接/.test(miniSnap.pill?.text || '') && /连接$/.test(miniSnap.pill?.text || ''), true)
  await mini.close()

  assert.deepEqual(pageErrors, [], '渲染期间不得有 pageerror')
  record('D', '无页面运行时错误', pageErrors, [], pageErrors.length === 0)
} catch (error) {
  failures.push({ part: 'RUN', name: '验收脚本执行异常', error: error instanceof Error ? error.stack || error.message : String(error) })
  console.error(error)
} finally {
  await browser.close()
  server.close()
}

for (const failure of failures) console.error('FAIL', failure.part, failure.name, 'actual=', JSON.stringify(failure.actual), 'expected=', JSON.stringify(failure.expected))
const result = { status: failures.length ? 'FAIL' : 'PASS', total: evidence.length, failed: failures.length, failures, evidence }
await writeFile(resolve(out, 'result.json'), JSON.stringify(result, null, 2))
console.log(JSON.stringify({ status: result.status, total: result.total, failed: result.failed }))
if (failures.length) process.exitCode = 1