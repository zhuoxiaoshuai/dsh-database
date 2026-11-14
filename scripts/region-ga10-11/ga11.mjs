/**
 * GA-11 右栏 dock：布局 / 颜色 / 功能 / 交互 四维实测。
 * 设计依据：.trae/documents/ui-redesign-main-v2.html、ui-redesign-narrow-v2.html、ui-redesign-spec-v2.html
 */
import {
  THEMES, TOKENS, VIEWPORTS, channelDelta, closeFixturePage, item,
  openFixturePage, readStyle, runSql, settle, shot,
} from './lib.mjs'

const SQL = 'SELECT order_id, customer, amount, status, note, payload FROM business.records LIMIT 20'
const DOCK_SELECTOR = '.db-shell-row > .db-object-home-detail'
const DOCK = `${DOCK_SELECTOR}:not([aria-hidden="true"])`
const RAIL_BTN = `${DOCK} .db-detail-rail-btn`
const TAB = `${DOCK} .db-detail-tab`

const key = row => `${row.width}-${row.theme}`

/** 页内测量：收起轨（40）与容器让位 */
function readCollapsed() {
  const dock = document.querySelector('.db-shell-row > .db-object-home-detail')
  if (!dock) return null
  const rail = dock.querySelector('.db-detail-rail')
  const sep = dock.querySelector('.db-detail-rail-sep')
  const row = document.querySelector('.db-shell-row')
  const painted = node => {
    let current = node
    while (current) {
      const bg = getComputedStyle(current).backgroundColor
      if (bg && bg !== 'rgba(0, 0, 0, 0)') return bg
      current = current.parentElement
    }
    return 'rgb(0, 0, 0)'
  }
  const dockStyle = getComputedStyle(dock)
  const rect = dock.getBoundingClientRect()
  const siblings = [...document.querySelectorAll('.db-shell-row > .db-object-home-detail')].map(node => ({
    cls: node.className,
    w: node.getBoundingClientRect().width,
    hidden: node.getAttribute('aria-hidden'),
  }))
  return {
    dockW: rect.width,
    siblings,
    dockBg: painted(dock),
    borderLeftW: parseFloat(dockStyle.borderLeftWidth),
    borderLeftColor: dockStyle.borderLeftColor,
    railW: rail ? rail.getBoundingClientRect().width : null,
    railGap: rail ? parseFloat(getComputedStyle(rail).gap) : null,
    railPad: { top: parseFloat(dockStyle.paddingTop), bottom: parseFloat(dockStyle.paddingBottom) },
    btns: [...dock.querySelectorAll('.db-detail-rail-btn')].map(button => {
      const box = button.getBoundingClientRect()
      const style = getComputedStyle(button)
      return { label: button.getAttribute('aria-label'), w: box.width, h: box.height, bg: style.backgroundColor, color: style.color, active: button.classList.contains('is-active') }
    }),
    sep: sep ? { w: sep.getBoundingClientRect().width, h: sep.getBoundingClientRect().height, bg: getComputedStyle(sep).backgroundColor } : null,
    rowW: row ? row.getBoundingClientRect().width : null,
    rowPadRight: row ? parseFloat(getComputedStyle(row).paddingRight) : null,
    panesW: document.querySelector('.db-shell-panes')?.getBoundingClientRect().width,
    dockRight: rect.right,
    viewport: innerWidth,
    docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }
}

/** 页内测量：展开面板（264）或紧凑抽屉 */
function readExpanded() {
  const dock = document.querySelector('.db-shell-row > .db-object-home-detail')
  if (!dock) return null
  const tabs = dock.querySelector('.db-detail-tabs')
  const tab = dock.querySelector('.db-detail-tab.is-active')
  const pane = dock.querySelector('.db-field-detail-pane')
  const grid = document.querySelector('.db-query-result-grid')
  const row = document.querySelector('.db-shell-row')
  const dockStyle = getComputedStyle(dock)
  const tabStyle = tab ? getComputedStyle(tab) : null
  return {
    dockW: dock.getBoundingClientRect().width,
    dockRight: dock.getBoundingClientRect().right,
    position: dockStyle.position,
    visibility: dockStyle.visibility,
    openClass: dock.classList.contains('is-open'),
    tabsH: tabs ? tabs.getBoundingClientRect().height : null,
    tabH: tab ? tab.getBoundingClientRect().height : null,
    tabBg: tabStyle ? tabStyle.backgroundColor : null,
    tabColor: tabStyle ? tabStyle.color : null,
    tabText: tab ? tab.textContent : null,
    paneBg: pane ? getComputedStyle(pane).backgroundColor : null,
    borderLeftW: parseFloat(dockStyle.borderLeftWidth),
    backdrop: [...document.querySelectorAll('[aria-label^="关闭工作区右栏页签"]')].filter(node => node.parentElement?.classList.contains('db-shell-row')).length,
    panesW: document.querySelector('.db-shell-panes')?.getBoundingClientRect().width,
    rowW: row ? row.getBoundingClientRect().width : null,
    rowPadRight: row ? parseFloat(getComputedStyle(row).paddingRight) : null,
    gridClient: grid ? grid.clientWidth : null,
    gridScroll: grid ? grid.scrollWidth : null,
    docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }
}

async function expandDock(page) {
  const button = page.locator(`${DOCK} [aria-label="展开右栏"]`).first()
  if (await button.count()) {
    await button.click()
    await settle(page, 250)
  }
}

async function selectRecords(page) {
  const twist = page.locator('[aria-label="展开 business"]').first()
  if (await twist.count()) {
    await twist.click()
    await settle(page, 250)
  }
  const row = page.locator('.db-conn-tree .db-tree-row', { hasText: 'records' }).first()
  await row.click()
  await settle(page, 250)
  return row
}

/** 四档视口 × 双主题：收起轨与展开面板几何 / 颜色 */
async function collectMatrix(browser, baseUrl) {
  const rows = []
  for (const width of VIEWPORTS) {
    for (const theme of THEMES) {
      const page = await openFixturePage(browser, baseUrl, { width, theme })
      await runSql(page, SQL)
      const collapsed = await page.evaluate(readCollapsed)
      if (width === 1440 || width === 1024) await shot(page, 'GA-11', `rail-${width}-${theme}`)
      await expandDock(page)
      const expanded = await page.evaluate(readExpanded)
      if (width < 760) await shot(page, 'GA-11', `drawer-${width}-${theme}`)
      else await shot(page, 'GA-11', `panel-${width}-${theme}`)
      rows.push({ width, theme, collapsed, expanded })
      await closeFixturePage(page)
    }
  }
  return rows
}

/** 深挖：选中 records 后的三段内容、注释滚动、hover、键盘、跨页签、对象页 */
async function functionalChecks(browser, baseUrl) {
  const page = await openFixturePage(browser, baseUrl, { width: 1440, theme: 'light' })
  await runSql(page, SQL)
  const records = await selectRecords(page)
  const out = {}

  await page.locator(`${RAIL_BTN}[aria-label="字段"]`).click()
  await settle(page, 250)
  const expanded = await page.evaluate(readExpanded)
  out.iconExpand = { dockW: expanded.dockW, activeTab: expanded.tabText, tabs: await page.locator(TAB).allInnerTexts() }

  out.field = await page.evaluate(sel => {
    const dock = document.querySelector(sel)
    const heading = dock.querySelector('.db-resource-heading')
    const rows = [...dock.querySelectorAll('.db-resource-metadata.is-stacked>div')]
    return {
      text: dock.innerText.replace(/\n/g, '|').slice(0, 120),
      heading: heading ? heading.getBoundingClientRect().height : null,
      rows: rows.map(row => ({ h: row.getBoundingClientRect().height, text: row.innerText.replace(/\n/g, '|') })),
    }
  }, DOCK)
  await shot(page, 'GA-11', 'field-tab-1440')

  await page.locator(TAB, { hasText: '对象' }).click()
  await settle(page, 200)
  out.object = await page.evaluate(sel => {
    const dock = document.querySelector(sel)
    const rows = [...dock.querySelectorAll('.db-detail-object dl>div')]
    return { rows: rows.map(row => ({ h: row.getBoundingClientRect().height, text: row.innerText.replace(/\n/g, '|') })), gap: parseFloat(getComputedStyle(dock.querySelector('.db-detail-object dl')).gap) }
  }, DOCK)
  await shot(page, 'GA-11', 'object-tab-1440')

  await page.locator(TAB, { hasText: 'AI' }).click()
  await settle(page, 200)
  out.ai = { text: (await page.locator(`${DOCK} .db-detail-body`).innerText()).trim() }
  await shot(page, 'GA-11', 'ai-tab-1440')

  await page.locator(TAB, { hasText: '字段' }).click()
  await settle(page, 200)
  await page.locator('[aria-label="展开 records"]').first().click()
  await settle(page, 300)
  await page.locator('.db-conn-tree [aria-label="展开字段"]').first().click()
  await settle(page, 300)
  await page.locator('.db-conn-tree .db-tree-leaf', { hasText: 'note' }).first().click()
  await settle(page, 350)
  out.comment = await page.evaluate(sel => {
    const dd = document.querySelector(`${sel} .db-detail-scroll dd`)
    return dd ? { h: dd.getBoundingClientRect().height, scrollHeight: dd.scrollHeight, clientHeight: dd.clientHeight, overflowY: getComputedStyle(dd).overflowY, maxHeight: getComputedStyle(dd).maxHeight } : null
  }, DOCK)
  await shot(page, 'GA-11', 'comment-scroll-1440')

  await page.locator(`${DOCK} [aria-label="收起右栏"]`).click()
  await settle(page, 200)
  out.collapsedW = (await page.evaluate(readCollapsed)).dockW
  const hoverTarget = page.locator(`${RAIL_BTN}[aria-label="对象"]`)
  await hoverTarget.hover()
  await settle(page, 150)
  out.hover = await readStyle(hoverTarget, ['backgroundColor', 'color'])
  await shot(page, 'GA-11', 'hover-1440')

  await page.locator(`${RAIL_BTN}[aria-label="字段"]`).focus()
  await page.keyboard.press('Enter')
  await settle(page, 250)
  const afterEnter = await page.evaluate(readExpanded)
  out.enter = { dockW: afterEnter.dockW, activeTab: afterEnter.tabText }

  await page.locator('[aria-label="工作区页签"] [role="tab"]', { hasText: '表' }).first().click()
  await settle(page, 500)
  out.onSheetTab = await page.evaluate(sel => ({
    docks: document.querySelectorAll(sel).length,
    objectDetailW: document.querySelector('.db-object-home .db-object-home-detail')?.getBoundingClientRect().width ?? null,
  }), DOCK)
  await page.locator('[aria-label="工作区页签"] [role="tab"]', { hasText: '查询 1' }).first().click()
  await settle(page, 500)
  out.backToQuery = await page.evaluate(sel => ({ dockW: document.querySelector(sel)?.getBoundingClientRect().width, activeTab: document.querySelector(`${sel} .db-detail-tab.is-active`)?.textContent }), DOCK)

  await records.dblclick()
  await settle(page, 800)
  out.objectPage = await page.evaluate(sel => ({
    docks: document.querySelectorAll(sel).length,
    activeTab: document.querySelector('[aria-label="工作区页签"] [role="tab"][aria-selected="true"]')?.textContent,
    visibleRails: [...document.querySelectorAll('.db-detail-rail')].filter(node => node.getBoundingClientRect().width > 0).length,
  }), DOCK)
  await page.locator('[aria-label="工作区页签"] [role="tab"]', { hasText: '表' }).first().click()
  await settle(page, 500)
  out.sheetHome = await page.evaluate(sel => ({
    docks: document.querySelectorAll(sel).length,
    objectDetailW: document.querySelector('.db-object-home .db-object-home-detail')?.getBoundingClientRect().width ?? null,
    visibleRails: [...document.querySelectorAll('.db-detail-rail')].filter(node => node.getBoundingClientRect().width > 0).length,
  }), DOCK)
  await shot(page, 'GA-11', 'object-page-1440')

  await page.locator('[aria-label="工作区页签"] [role="tab"]', { hasText: '查询 1' }).first().click()
  await settle(page, 400)
  out.dockResizer = await page.locator(`${DOCK} .db-object-home-resizer, .db-shell-row > .db-object-home-resizer`).count()
  await closeFixturePage(page)
  return out
}

/** 紧凑视口：抽屉打开 / Esc / 关闭后换段 */
async function compactChecks(browser, baseUrl) {
  const page = await openFixturePage(browser, baseUrl, { width: 640, theme: 'light' })
  await runSql(page, SQL)
  const out = {}
  out.railW = (await page.evaluate(readCollapsed)).dockW
  await expandDock(page)
  const open = await page.evaluate(readExpanded)
  out.drawer = { dockW: open.dockW, position: open.position, backdrop: open.backdrop, panesW: open.panesW, rowW: open.rowW, padRight: open.rowPadRight }
  await shot(page, 'GA-11', 'drawer-640-open')
  await page.keyboard.press('Escape')
  await settle(page, 250)
  out.escape = await page.evaluate(sel => ({
    backdrop: [...document.querySelectorAll('[aria-label^="关闭工作区右栏页签"]')].filter(node => node.parentElement?.classList.contains('db-shell-row')).length,
    openClass: document.querySelector(sel)?.classList.contains('is-open') ?? null,
    dockW: document.querySelector(sel)?.getBoundingClientRect().width ?? null,
  }), DOCK)
  await page.locator(`${RAIL_BTN}[aria-label="对象"]`).click()
  await settle(page, 300)
  out.switchAfterClose = await page.evaluate(sel => {
    const dock = document.querySelector(sel)
    return {
      openClass: dock?.classList.contains('is-open') ?? null,
      body: dock?.innerText.replace(/\n/g, '|').slice(0, 120) ?? null,
    }
  }, DOCK)
  await closeFixturePage(page)
  return out
}

/** 1024：展开后的中栏与横向溢出 */
async function wideChecks(browser, baseUrl) {
  const page = await openFixturePage(browser, baseUrl, { width: 1024, theme: 'light' })
  await runSql(page, SQL)
  const collapsed = await page.evaluate(readCollapsed)
  await expandDock(page)
  const expanded = await page.evaluate(readExpanded)
  const grid = await page.locator('.db-query-result-grid').first().evaluate(node => ({ client: node.clientWidth, scroll: node.scrollWidth }))
  await closeFixturePage(page)
  return { collapsed, expanded, grid }
}

/* ---------- 判定辅助 ---------- */

function numbers(rows, read, design, filter = () => true) {
  const measured = {}
  let diff = 0
  for (const row of rows) {
    if (!filter(row)) continue
    const value = read(row)
    measured[key(row)] = value
    if (typeof design === 'number') {
      if (typeof value === 'number') diff = Math.max(diff, Math.abs(value - design))
    } else if (value && typeof value === 'object') {
      for (const [name, target] of Object.entries(design)) {
        if (typeof value[name] === 'number') diff = Math.max(diff, Math.abs(value[name] - target))
      }
    }
  }
  return { measured, diff }
}

function colors(rows, read, expectedFor, filter = () => true) {
  const measured = {}
  let diff = 0
  for (const row of rows) {
    if (!filter(row)) continue
    const value = read(row)
    measured[key(row)] = value
    for (const [actual, hex] of expectedFor(row, value)) {
      const delta = channelDelta(actual, hex)
      if (delta != null) diff = Math.max(diff, delta)
    }
  }
  return { measured, diff }
}

const pass = (diff, tol = 0) => diff <= tol ? 'PASS' : 'FAIL'

/* ---------- 四维组装 ---------- */

export async function runGA11({ browser, baseUrl }) {
  const rows = await collectMatrix(browser, baseUrl)
  const deep = await functionalChecks(browser, baseUrl)
  const compact = await compactChecks(browser, baseUrl)
  const wide = await wideChecks(browser, baseUrl)

  const fieldRow = deep.field.rows[0]?.h ?? null
  const objectRow = deep.object.rows[0]?.h ?? null
  const objectPitch = objectRow == null ? null : Number((objectRow + (deep.object.gap || 0)).toFixed(2))
  const desktop = rows.filter(row => row.width >= 760)
  const narrow = rows.filter(row => row.width < 760)

  const layoutItems = [
    (() => { const { measured, diff } = numbers(rows, row => row.collapsed?.dockW, 40); return item('GA-11-L01', '右栏收起轨宽 40', { value: 40, source: 'main-v2.html#L499 .iconrail{width:40px}；spec-v2#L896' }, measured, { diff, verdict: pass(diff), evidence: 'regions/GA-11/rail-1440-light.png' }) })(),
    (() => {
      const { measured, diff } = numbers(rows, row => { const b = row.collapsed?.btns.find(entry => entry.label === '对象'); return b ? { w: b.w, h: b.h } : null }, { w: 26, h: 24 })
      return item('GA-11-L02', '轨图标按钮 26×24', { value: { w: 26, h: 24 }, source: 'main-v2.html#L500 .iconrail .icon-btn{width:26px;height:24px}；spec-v2#L904' }, measured, { diff, verdict: pass(diff) })
    })(),
    (() => {
      const { measured, diff } = numbers(rows, row => row.collapsed?.railGap == null ? null : { gap: row.collapsed.railGap, top: row.collapsed.railPad.top, bottom: row.collapsed.railPad.bottom }, { gap: 2, top: 4, bottom: 4 })
      return item('GA-11-L03', '轨按钮间距 2 / 上下内边距 4', { value: { gap: 2, top: 4, bottom: 4 }, source: 'main-v2.html#L499 .iconrail{gap:2px;padding:4px 0}' }, measured, { diff, verdict: pass(diff) })
    })(),
    (() => {
      const { measured, diff } = numbers(rows, row => row.collapsed?.sep ? { w: row.collapsed.sep.w, h: row.collapsed.sep.h } : null, { w: 18, h: 1 })
      return item('GA-11-L04', '轨分隔线 18×1', { value: { w: 18, h: 1 }, source: 'main-v2.html#L502 .ir-sep{width:18px;height:1px}；spec-v2#L904' }, measured, { diff, verdict: pass(diff) })
    })(),
    (() => { const { measured, diff } = numbers(desktop, row => row.expanded?.dockW, 264); return item('GA-11-L05', '展开面板宽 264', { value: 264, source: 'main-v2.html#L279 .rail{width:264px}；spec-v2#L896' }, measured, { diff, verdict: pass(diff), evidence: 'regions/GA-11/panel-1440-light.png' }) })(),
    (() => { const { measured, diff } = numbers(desktop, row => row.expanded?.tabsH, 26); return item('GA-11-L06', '面板页签条高 26', { value: 26, source: 'spec-v2#L905 页签条高 26' }, measured, { diff, verdict: pass(diff) }) })(),
    (() => { const { measured, diff } = numbers(desktop, row => row.expanded?.tabH, 24); return item('GA-11-L07', '面板页签本体高 24', { value: 24, source: 'spec-v2#L905 页签本体 24' }, measured, { diff, verdict: pass(diff) }) })(),
    item('GA-11-L08', '面板标题行高（字段面板标题）', { value: 28, source: 'main-v2.html#L280 .rail-head{height:28px}（任务口径写 32）' }, { '1440-light': deep.field.heading }, { diff: Math.abs((deep.field.heading ?? -99) - 28), verdict: deep.field.heading === 28 ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/field-tab-1440.png', note: '任务口径 32 与设计稿标题行 28 不一致；产品 .db-resource-heading min-height:32，按设计稿判红，待设计裁决。' }),
    item('GA-11-L09', '对象段行高 21', { value: 21, source: 'main-v2.html#L293 .kv{height:21px}' }, { '1440-light': { row: objectRow, pitch: objectPitch } }, { diff: objectPitch == null ? null : Math.abs(objectPitch - 21), verdict: objectPitch === 21 ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/object-tab-1440.png', note: '产品行高 18 + dl gap 6 = 节距 24，设计 .kv 单行 21。' }),
    item('GA-11-L10', '字段段行高 20', { value: 20, source: 'main-v2.html#L297 .fld{height:20px}' }, { '1440-light': fieldRow }, { diff: fieldRow == null ? null : Math.abs(fieldRow - 20), verdict: fieldRow === 20 ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/field-tab-1440.png', note: '产品元信息行 min-height 26，设计字段列表行 20。' }),
    item('GA-11-L11', '列注释区可滚动', { value: '可纵向滚动', source: 'main-v2.html#L290 .rail-body 内滚动；实现 style.css#L1379' }, deep.comment, { diff: null, verdict: deep.comment && deep.comment.scrollHeight > deep.comment.clientHeight && deep.comment.overflowY === 'auto' ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/comment-scroll-1440.png' }),
    (() => { const { measured, diff } = numbers(narrow, row => row.expanded?.dockW, 280); return item('GA-11-L12', '紧凑抽屉宽 280', { value: 280, source: 'spec-v2#L929 容器 <760 沿用 280 抽屉' }, measured, { diff, verdict: pass(diff), evidence: 'regions/GA-11/drawer-640-light.png', note: '640 下被 style.css 的 max-width:55% 夹到 216.69；575 为 280。' }) })(),
    item('GA-11-L13', '紧凑抽屉为覆盖式（不挤压中栏）', { value: 'position:absolute 覆盖', source: 'spec-v2#L929；style.css#L659 .is-detail-compact .db-object-home-detail{position:absolute}' }, Object.fromEntries(narrow.map(row => [key(row), { position: row.expanded?.position, panes: row.expanded?.panesW, dock: row.expanded?.dockW }])), { diff: null, verdict: narrow.every(row => row.expanded?.position === 'absolute') ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/drawer-640-light.png', note: 'WorkspaceDetailDock 未加 .is-detail-compact，抽屉仍参与 flex，中栏被压到 177/255。' }),
    item('GA-11-L14', '收起轨贴工作区右缘（不预留宿主空白带）', { value: '≤1100 时 padding-right 0，轨右缘 = 视口右缘', source: 'spec-v2#L997 的 padding-right:40 已被 2026-11-14 真机裁决推翻（真机留下 40px 空白带且轨仍内缩 313px）' }, Object.fromEntries(rows.map(row => [key(row), { padRight: row.collapsed?.rowPadRight, dockRight: row.collapsed?.dockRight, viewport: row.collapsed?.viewport }])), { diff: null, verdict: rows.every(row => row.collapsed && Math.abs(row.collapsed.dockRight - row.collapsed.viewport) <= 1 && (row.collapsed.viewport > 1100 || row.collapsed.rowPadRight === 0)) ? 'PASS' : 'FAIL' }),
    item('GA-11-L15', '收起轨占宽关系（中栏 = 行宽−40）', { value: 0, source: 'spec-v2#L929 40 轨占 40 布局宽' }, Object.fromEntries(rows.filter(row => row.width >= 1024).map(row => { const c = row.collapsed; return [key(row), Number((c.rowW - c.rowPadRight - c.dockW - c.panesW).toFixed(2))] })), { diff: Math.max(...rows.filter(row => row.width >= 1024).map(row => { const c = row.collapsed; return Math.abs(c.rowW - c.rowPadRight - c.dockW - c.panesW) })), verdict: rows.filter(row => row.width >= 1024).every(row => { const c = row.collapsed; return Math.abs(c.rowW - c.rowPadRight - c.dockW - c.panesW) <= 1 }) ? 'PASS' : 'FAIL' }),
    item('GA-11-L16', '展开后无整页横向溢出', { value: 'scrollWidth−clientWidth = 0', source: 'spec-v2#L882 / #L997 1024 无横向溢出' }, { '1024-expanded-grid': { client: wide.grid.client, scroll: wide.grid.scroll }, docOverflow: Object.fromEntries(desktop.map(row => [key(row), row.expanded?.docOverflow])) }, { diff: wide.grid.scroll - wide.grid.client, verdict: wide.grid.scroll === wide.grid.client && rows.every(row => (row.expanded?.docOverflow ?? 0) === 0) ? 'PASS' : 'FAIL' }),
    (() => {
      const read = row => row.collapsed ? Number((row.collapsed.viewport - row.collapsed.rowPadRight - row.collapsed.dockRight).toFixed(2)) : null
      const measured = Object.fromEntries(rows.map(row => [key(row), read(row)]))
      const diff = Math.max(...rows.map(row => Math.abs(read(row) ?? 999)))
      return item('GA-11-L17', '收起轨贴工作区右缘', { value: 0, source: 'spec-v2#L997 右栏位于工作区右缘（宿主 40 轨左侧）' }, measured, { diff, verdict: pass(diff, 1), evidence: 'regions/GA-11/drawer-640-light.png', note: '640/575 收起轨被另一条隐藏的对象右栏挤离右缘 216.69/280。' })
    })(),
    (() => {
      const compactRows = narrow
      const read = row => row.collapsed ? Number((row.collapsed.rowW - row.collapsed.rowPadRight - row.collapsed.dockW - row.collapsed.panesW).toFixed(2)) : null
      const measured = Object.fromEntries(compactRows.map(row => [key(row), { panes: row.collapsed?.panesW, expected: row.collapsed ? row.collapsed.rowW - row.collapsed.rowPadRight - row.collapsed.dockW : null }]))
      const diff = Math.max(...compactRows.map(row => Math.abs(read(row) ?? 999)))
      return item('GA-11-L18', '紧凑中栏让位（中栏 = 行宽−40）', { value: 0, source: 'spec-v2#L929 40 轨占 40 布局宽，不额外挤压中栏' }, measured, { diff, verdict: pass(diff, 1), evidence: 'regions/GA-11/drawer-640-light.png', note: '隐藏的对象右栏仍参与 flex，640/575 中栏被额外挤掉 216.69/240。' })
    })(),
  ]

  const colorItems = [
    (() => { const { measured, diff } = colors(rows, row => row.collapsed?.dockBg, (row, value) => [[value, TOKENS[row.theme].nav]]); return item('GA-11-C01', '收起轨底色 = nav', { value: { light: TOKENS.light.nav, dark: TOKENS.dark.nav }, source: 'main-v2.html#L499 .iconrail{background:var(--db-nav)}' }, measured, { diff, verdict: pass(diff, 4), evidence: 'regions/GA-11/rail-1440-light.png', note: '实测透出 --db-panel（浅 #FBFCFB / 深 #202823），设计为 --db-nav。' }) })(),
    (() => { const { measured, diff } = colors(desktop, row => row.expanded?.paneBg, (row, value) => [[value, TOKENS[row.theme].panel]]); return item('GA-11-C02', '面板内容底色 = panel', { value: { light: TOKENS.light.panel, dark: TOKENS.dark.panel }, source: 'main-v2.html#L279 .rail{background:var(--db-panel)}' }, measured, { diff, verdict: pass(diff, 4), evidence: 'regions/GA-11/panel-1440-dark.png', note: '浅色 #FFFFFF 与 #FBFCFB 差 4（边界通过）；深色 #27312B 与 #202823 差 9；产品用 --db-overlay-panel。' }) })(),
    (() => { const { measured, diff } = colors(rows, row => row.collapsed?.sep?.bg, (row, value) => [[value, TOKENS[row.theme].line]]); return item('GA-11-C03', '轨分隔线 = line', { value: { light: TOKENS.light.line, dark: TOKENS.dark.line }, source: 'main-v2.html#L502 .ir-sep{background:var(--db-line)}' }, measured, { diff, verdict: pass(diff, 4) }) })(),
    (() => {
      const read = row => { const b = row.collapsed?.btns.find(entry => entry.active); return b ? { bg: b.bg, color: b.color } : null }
      const { measured, diff } = colors(rows, read, (row, value) => [[value?.bg, TOKENS[row.theme].tint], [value?.color, TOKENS[row.theme].accent]])
      return item('GA-11-C04', '轨活动图标 = tint/accent', { value: { light: { bg: TOKENS.light.tint, color: TOKENS.light.accent }, dark: { bg: TOKENS.dark.tint, color: TOKENS.dark.accent } }, source: 'main-v2.html#L501 .iconrail .icon-btn.on' }, measured, { diff, verdict: pass(diff, 4), evidence: 'regions/GA-11/rail-1440-light.png' })
    })(),
    (() => {
      const { measured, diff } = colors(desktop, row => row.expanded ? { bg: row.expanded.tabBg, color: row.expanded.tabColor } : null, (row, value) => [[value?.bg, TOKENS[row.theme].tint], [value?.color, TOKENS[row.theme].accent]])
      return item('GA-11-C05', '面板活动页签 = tint/accent', { value: { light: { bg: TOKENS.light.tint, color: TOKENS.light.accent }, dark: { bg: TOKENS.dark.tint, color: TOKENS.dark.accent } }, source: 'main-v2.html#L501；style.css L613 .db-detail-tab.is-active' }, measured, { diff, verdict: pass(diff, 4), evidence: 'regions/GA-11/panel-1440-light.png' })
    })(),
    (() => {
      const measured = Object.fromEntries(rows.map(row => [key(row), { w: row.collapsed?.borderLeftW, color: row.collapsed?.borderLeftColor }]))
      const diff = Math.max(...rows.map(row => Math.max(Math.abs((row.collapsed?.borderLeftW ?? 0) - 1), channelDelta(row.collapsed?.borderLeftColor, TOKENS[row.theme].line) ?? 99)))
      return item('GA-11-C06', '收起轨左边线 = line', { value: { light: { width: 1, color: TOKENS.light.line }, dark: { width: 1, color: TOKENS.dark.line } }, source: 'main-v2.html#L499 border-left:1px solid var(--db-line)' }, measured, { diff, verdict: pass(diff, 4) })
    })(),
    (() => {
      const measured = Object.fromEntries(desktop.map(row => [key(row), { w: row.expanded?.borderLeftW }]))
      const diff = Math.max(...desktop.map(row => Math.abs((row.expanded?.borderLeftW ?? 0) - 1)))
      return item('GA-11-C07', '展开面板左边线 1px', { value: { light: { width: 1, color: TOKENS.light.line }, dark: { width: 1, color: TOKENS.dark.line } }, source: 'main-v2.html#L279 .rail{border-left:1px solid var(--db-line)}' }, measured, { diff, verdict: pass(diff), evidence: 'regions/GA-11/panel-1440-light.png', note: '展开面板 border-left-width 为 0，设计为 1px。' })
    })(),
  ]

  const functionItems = [
    item('GA-11-F01', '默认 40 图标轨', { value: 40, source: 'spec-v2#L929 默认收起为 40 图标轨' }, Object.fromEntries(rows.filter(row => row.width >= 1024).map(row => [key(row), row.collapsed?.dockW])), { diff: 0, verdict: rows.filter(row => row.width >= 1024).every(row => row.collapsed?.dockW === 40) ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/rail-1440-light.png' }),
    item('GA-11-F02', '点图标展开 264 + 对象/字段/AI 三页签', { value: { width: 264, tabs: 3 }, source: 'spec-v2#L928 40px 轨 + 对象/字段/AI' }, deep.iconExpand, { diff: null, verdict: deep.iconExpand.dockW === 264 && deep.iconExpand.tabs.length === 3 ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/panel-1440-light.png' }),
    item('GA-11-F03', '对象段可用（7 项元信息）', { value: 7, source: 'main-v2.html#L871-890 .kv 概况' }, { rows: deep.object.rows.length, first: deep.object.rows[0]?.text }, { diff: null, verdict: deep.object.rows.length === 7 ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/object-tab-1440.png' }),
    item('GA-11-F04', '字段段可用（选中 records 后显示详情）', { value: '标题 + 引擎/行数/注释', source: 'field-detail-pane.tsx#L102；narrow-v2.html 右栏字段' }, { heading: deep.field.heading, rows: deep.field.rows.length, text: deep.field.text }, { diff: null, verdict: deep.field.rows.length === 3 && deep.field.text.includes('records') ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/field-tab-1440.png' }),
    item('GA-11-F05', 'AI 段空态文案', { value: 'AI 执行记录在 AI 查询工作台查看。', source: 'spec-v2#L930 AI 页签空态' }, deep.ai, { diff: null, verdict: deep.ai.text.includes('AI 执行记录在 AI 查询工作台查看') ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/ai-tab-1440.png' }),
    item('GA-11-F06', '收起回 40 轨', { value: 40, source: 'spec-v2#L929 可收起回 40' }, { dockW: deep.collapsedW }, { diff: null, verdict: deep.collapsedW === 40 ? 'PASS' : 'FAIL' }),
    item('GA-11-F07', '跨页签保持展开与当前段', { value: '表→查询后仍 264 + 字段', source: 'spec-v2#L929 状态跨页签保持' }, { onSheetTab: deep.onSheetTab, backToQuery: deep.backToQuery }, { diff: null, verdict: deep.onSheetTab.docks === 0 && deep.backToQuery.dockW === 264 && deep.backToQuery.activeTab === '字段' ? 'PASS' : 'FAIL' }),
    item('GA-11-F08', '只有一条右栏（对象页不叠加）', { value: '对象页 dock 0，且对象页自身 1 条 264', source: 'spec-v2#L929 对象页签内部返回 null' }, { objectPage: deep.objectPage, sheetHome: deep.sheetHome }, { diff: null, verdict: deep.objectPage.docks === 0 && deep.sheetHome.docks === 0 && deep.sheetHome.objectDetailW === 264 ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/object-page-1440.png' }),
    item('GA-11-F09', '1024 收起 40 / 展开 264 / 不预留空白带', { value: { collapsed: 40, expanded: 264, padRight: 0 }, source: 'spec-v2#L929；#L997 的 40px 让位已按 2026-11-14 真机裁决移除' }, { collapsed: wide.collapsed?.dockW, expanded: wide.expanded?.dockW, padRight: wide.collapsed?.rowPadRight, panesCollapsed: wide.collapsed?.panesW, panesExpanded: wide.expanded?.panesW }, { diff: null, verdict: wide.collapsed?.dockW === 40 && wide.expanded?.dockW === 264 && wide.collapsed?.rowPadRight === 0 ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/panel-1024-light.png' }),
    item('GA-11-F10', '紧凑视口抽屉可打开', { value: 'backdrop + 面板可见', source: 'spec-v2#L929 容器 <760 抽屉' }, compact.drawer, { diff: null, verdict: compact.drawer?.backdrop >= 1 && compact.drawer?.dockW > 0 ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/drawer-640-open.png' }),
    item('GA-11-F11', '列注释区可滚动', { value: 'scrollHeight > clientHeight', source: 'main-v2.html#L290 .rail-body 内滚动' }, deep.comment, { diff: null, verdict: deep.comment && deep.comment.scrollHeight > deep.comment.clientHeight && deep.comment.overflowY === 'auto' ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/comment-scroll-1440.png' }),
    item('GA-11-F12', '紧凑视口只有一条右栏', { value: '同一 shell-row 内仅 1 条可见右栏', source: 'spec-v2#L929 对象页签内部返回 null，只有一条右栏' }, Object.fromEntries(narrow.map(row => [key(row), row.collapsed?.siblings])), { diff: null, verdict: narrow.every(row => (row.collapsed?.siblings || []).filter(sibling => sibling.w > 0).length === 1) ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/drawer-640-light.png', note: '640/575 除收起轨外，还有一条 aria-hidden 的对象右栏占宽 216.69/280。' }),
  ]

  const hoverDiff = Math.max(channelDelta(deep.hover?.backgroundColor, TOKENS.light.hover) ?? 99, channelDelta(deep.hover?.color, TOKENS.light.text) ?? 99)
  const interactionItems = [
    item('GA-11-I01', '轨按钮 hover 态', { value: { bg: TOKENS.light.hover, color: TOKENS.light.text }, source: 'main-v2.html#L82 .icon-btn:hover' }, deep.hover, { diff: hoverDiff, verdict: pass(hoverDiff, 4), evidence: 'regions/GA-11/hover-1440.png' }),
    item('GA-11-I02', '点图标展开并切到对应段', { value: '点「字段」→ 264 + 字段段', source: 'spec-v2#L779 点图标=展开并切页签' }, deep.iconExpand, { diff: null, verdict: deep.iconExpand.dockW === 264 && deep.iconExpand.activeTab === '字段' ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/panel-1440-light.png' }),
    item('GA-11-I03', '面板内真实点击切换三段', { value: '对象 / 字段 / AI 内容均变化', source: 'spec-v2#L928 右栏三段栏' }, { objectRows: deep.object.rows.length, field: deep.field.text.slice(0, 40), ai: deep.ai.text }, { diff: null, verdict: deep.object.rows.length === 7 && deep.field.text.includes('records') && deep.ai.text.includes('AI 执行记录') ? 'PASS' : 'FAIL' }),
    item('GA-11-I04', '拖拽改宽 200–520', { value: '存在 resizer 且可拖', source: 'spec-v2#L929 264 详情区可拖 200–520' }, { resizerCount: deep.dockResizer, width: deep.iconExpand.dockW }, { diff: null, verdict: deep.dockResizer > 0 ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/panel-1440-light.png', note: 'dock 未渲染 resizer（count 0），宽度固定 264。' }),
    item('GA-11-I05', '拖拽越界夹取 200 / 520', { value: 'min 200 / max 520', source: 'spec-v2#L929 可拖 200–520' }, { resizerCount: deep.dockResizer }, { diff: null, verdict: deep.dockResizer > 0 ? 'PASS' : 'FAIL', note: '无 resizer，夹取行为不可用。' }),
    item('GA-11-I06', '键盘 Enter 展开', { value: '轨按钮聚焦后 Enter 展开 264', source: 'main-v2.html#L82 按钮键盘可达' }, deep.enter, { diff: null, verdict: deep.enter.dockW === 264 ? 'PASS' : 'FAIL' }),
    item('GA-11-I07', '紧凑抽屉 backdrop + Esc 关闭', { value: 'backdrop 存在，Esc 收起', source: 'spec-v2#L929 抽屉；object-detail-pane.tsx#L59 useDrawerFocus' }, { open: compact.drawer, escape: compact.escape }, { diff: null, verdict: compact.escape?.openClass === false && compact.escape?.backdrop === 0 ? 'PASS' : 'FAIL', evidence: 'regions/GA-11/drawer-640-open.png', note: 'Esc 后 openClass=false、可见背板 0；关闭后 dock 回到 40 轨。' }),
    item('GA-11-I08', '收起后点另一图标换段', { value: '关闭后点「对象」→ 对象段内容', source: 'spec-v2#L779 点图标=展开并切页签' }, compact.switchAfterClose, { diff: null, verdict: compact.switchAfterClose?.openClass === true && /名称|对象|在左树|选择/.test(compact.switchAfterClose?.body || '') ? 'PASS' : 'FAIL' }),
    item('GA-11-I09', '1024 展开后结果区无横向溢出', { value: 'scrollWidth−clientWidth = 0', source: 'spec-v2#L882 / #L997' }, { client: wide.grid.client, scroll: wide.grid.scroll }, { diff: wide.grid.scroll - wide.grid.client, verdict: wide.grid.scroll === wide.grid.client ? 'PASS' : 'FAIL' }),
  ]

  const dimensions = {
    layout: { verdict: verdictOf(layoutItems), items: layoutItems },
    color: { verdict: verdictOf(colorItems), items: colorItems },
    function: { verdict: verdictOf(functionItems), items: functionItems },
    interaction: { verdict: verdictOf(interactionItems), items: interactionItems },
  }

  return {
    region: 'GA-11',
    title: '右栏 dock（40 轨 / 264 面板 / 紧凑抽屉）',
    viewports: VIEWPORTS,
    themes: THEMES,
    dimensions,
    regionVerdict: Object.values(dimensions).every(dimension => dimension.verdict === 'PASS') ? 'PASS' : 'FAIL',
    evidence: [
      'regions/GA-11/rail-1440-light.png', 'regions/GA-11/rail-1440-dark.png',
      'regions/GA-11/panel-1440-light.png', 'regions/GA-11/panel-1440-dark.png',
      'regions/GA-11/rail-1024-light.png', 'regions/GA-11/panel-1024-light.png',
      'regions/GA-11/drawer-640-light.png', 'regions/GA-11/drawer-640-dark.png',
      'regions/GA-11/drawer-575-light.png', 'regions/GA-11/drawer-575-dark.png',
      'regions/GA-11/field-tab-1440.png', 'regions/GA-11/object-tab-1440.png',
      'regions/GA-11/ai-tab-1440.png', 'regions/GA-11/comment-scroll-1440.png',
      'regions/GA-11/hover-1440.png', 'regions/GA-11/drawer-640-open.png',
      'regions/GA-11/object-page-1440.png',
    ],
    entry: 'node scripts/region-ga10-11/index.mjs --region GA-11',
  }
}

function verdictOf(items) {
  return items.some(entry => entry.verdict === 'FAIL') ? 'FAIL' : 'PASS'
}
