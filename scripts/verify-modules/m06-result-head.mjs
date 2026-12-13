/**
 * m06 SQL 结果头与结果页脚 · 26 条（V16 / C3 / F5 / I2）
 *
 * 与文档 `m06-结果头与结果页脚.md §8.1` 一一对应（编号即 M06-A01…A35）：
 *   V：A01 头高 / A02 页签撑满 / A03 页签内距与字号 / A04 下划线 / A05 头内三块 / A06 动作贴右
 *      A07 动作键 24×24 / A09 窄档单行 / A10 空集不渲染二级头 / A14 查找条几何与常驻
 *      A15 字段左内距与文字宽 / A16 查找行不溢出 / A17 恢复条 / A32 宽档图标+文字 / A33 窄档纯图标
 *   C：A19 头底线 / A20 页签配色 / A21 chip
 *   F：A08 动作定序 / A23 切视图 / A24 多结果页签 / A25 结果页签关闭（无确认） / A31 页签关闭钮
 *   I：A27 ←/→/Home/End / A28 Enter
 * 另 10 条（A11/A12/A13/A18/A22/A26/A29/A30/A34/A36）已移交 m08/m03/m07，
 * 代收单在 `cross-module-requests/m06-to-*`，**不在本脚本执行**。
 *
 * 入口：node scripts/verify-modules/m06-result-head.mjs（或 npm run verify:m06）
 * 宿主启动/注入/清理交给 ./_runner.mjs（runModule）。
 *
 * 硬规则：
 *   - 设计值运行时从设计稿 / 手写源原文解析，不手抄实现实测值；
 *   - 键盘断言走真实按键（page.keyboard.press），禁止 dispatchEvent 伪造；
 *   - 交互后的等待等具体元素/数量变化，不用固定 sleep；
 *   - 健全性契约：选择器取不到节点且该元素本应存在 → 直接 FAIL（不回落、不记 NQ）。
 *
 * 变异取证声明：
 *   - A07 与 A33 共用同一变异点（style.css:345 的四值 24→22），两条各自真红但证据不独立，
 *     汇总时按 1 份证据计，不得算两次独立取证。
 *
 * 状态词：目标态断言当前必红（A03/A07/A15/A21/A31/A32/A33/A35），属预期红，
 * 由实现收敛转绿；未做变异取证的绿项由 runner 统一降级为 UNVERIFIED。
 */
import { readFile } from 'node:fs/promises'
import { runModule } from './_runner.mjs'
import { createWorkbenchFixture, fixtureConnection } from '../lib/acceptance-shared.mjs'
import { UI } from '../lib/ui-contract.mjs'

const DESIGN_MAIN = '.trae/documents/ui-redesign-main-v2.html'
const CSS_RESTORE = 'src/client/style.css'

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 800 },
  { width: 575, height: 800 },
]
const THEMES = ['light', 'dark']
const REGIONS = ['R-M25', 'R-M56']

/** 动作组白名单：收起结果 / 查找 / 导出（复制已并入导出下拉，2026-12-13 裁决；无删除项）。 */
const ACTIONS = ['收起结果', '查找', '导出', '复制', 'CSV', 'JSON', '更多导出']
const HEAD = '.db-query-result-head'
const HEAD_TABS = `${HEAD} .db-query-result-tabs`
const HEAD_ACTIONS = `${HEAD} .db-query-result-head-actions`
const HEAD_STATUS = `${HEAD} .db-query-result-status`

/** 夹具 SQL：两条语句 → 结果头出现 2 个结果页签，A24/A25/A31 的「页签 −1」才可判。 */
const FIXTURE_SQL = [
  'select id, name from users order by id',
  'select count(*) as total from users',
].join(';\n')

/**
 * 夹具需求清单（交给 m00 公共夹具基座实现；本文件只声明，不启动宿主）。
 *
 * 场景 A「两条语句 → 结果1/结果2」——A01~A09、A14~A17、A19~A21、A23、A24、A27、A28、A31~A33、A35 共用：
 *   注入内存库 users(60 行)，执行 FIXTURE_SQL 两条语句，停在结果视图、激活「结果2」。
 *   必须产出：结果头 4 个页签（消息/摘要/结果1/结果2）、成功 chip、2~4 个动作键（收起/复制 + CSV/JSON 或「更多导出」）。
 *
 * 场景 B「无结果集空态」——仅 A10 用，经 fixture.emptyState() 进入（runner reset 兜底复原）：
 *   另开空 SQL 页签并激活，断言不出现 .db-query-result-secondary。
 *
 * 场景 C 已作废：动作组不再有「删除结果」（设计 L873-880），A25 改为点结果页签自身的 ×，复用场景 A。
 */
const FIXTURE = {
  kind: 'sqlite-memory',
  sql: FIXTURE_SQL,
  statementCount: 2,
  rows: 60,
  build: () => createWorkbenchFixture({
    autoRun: true,
    activateResult: '结果2',
    // 窄视口左栏是覆盖层抽屉：不显式关闭会挡住结果头的点按，交互断言会以 20s 超时误报红。
    drawerNarrow: 'closed',
    rows: FIXTURE.rows,
    // 必须随夹具声明下传：基座据此按宿主契约回 batch（两条语句 → 结果1/结果2），否则永远只有 1 个结果集。
    statementCount: FIXTURE.statementCount,
    ready: '.db-query-result-head',
    connections: [fixtureConnection({ id: 'conn-m06', name: '订单库', sql: FIXTURE_SQL })],
    tables: { app: ['users'] },
  }),
}

const hexToRgb = (hex) => {
  const value = hex.replace('#', '')
  const full = value.length === 3 ? value.split('').map((char) => char + char).join('') : value
  return `rgb(${parseInt(full.slice(0, 2), 16)}, ${parseInt(full.slice(2, 4), 16)}, ${parseInt(full.slice(4, 6), 16)})`
}

/** padding 简写拆四边（设计稿到处是 `0 6px 0 10px`，只取首个横向值会把左右判成同一个数）。 */
function fourSides(body) {
  const match = /padding:\s*([^;]+)/.exec(body)
  if (!match) return null
  const parts = match[1].trim().split(/\s+/).map((value) => Number.parseFloat(value)).filter((value) => Number.isFinite(value))
  if (parts.length === 2) return { top: parts[0], right: parts[1], bottom: parts[0], left: parts[1] }
  if (parts.length === 4) return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[3] }
  return null
}

/** 设计素材解析：token 取 main-v2 前两次出现（1=浅色 :root，2=深色块），几何取设计稿规则原文。 */
async function readDesign() {
  const main = await readFile(DESIGN_MAIN, 'utf8')
  const restoreCss = await readFile(CSS_RESTORE, 'utf8')
  const token = (name) => [...main.matchAll(new RegExp(`--db-${name}\\s*:\\s*(#[0-9a-fA-F]{3,8})`, 'g'))].map((match) => match[1])
  const rule = (selector) => new RegExp(`${selector.replace('.', '\\.')}\\{([^}]*)\\}`).exec(main)?.[1] ?? ''
  const px = (source, prop) => {
    const match = new RegExp(`${prop}:\\s*([\\d.]+)px`).exec(source)
    return match ? Number(match[1]) : NaN
  }
  const padX = (source) => {
    const match = /padding:\s*[\d.]+(?:px)?\s+([\d.]+)px/.exec(source)
    return match ? Number(match[1]) : NaN
  }
  const headRule = rule('.res-head')
  const rtabRule = rule('.rtab')
  const actionsRule = rule('.res-actions')
  const closeRule = rule('.rtab-close')
  const restoreBody = /\.db-result-restore\{([^}]*)\}/.exec(restoreCss)?.[1] ?? ''
  return {
    /** 结果头整行高：契约 scripts/lib/ui-contract.mjs（= --db-rtab-height 35 + 1px 底线；
        设计 design/mockup-2026-12-10/workbench.html `.rhead{height:36px}`）。 */
    rowSub: UI.resultHead,
    headBorder: px(headRule, 'border-bottom'),
    /** 设计 main-v2#L225：.rtab{padding:0 6px 0 10px;gap:3px;font-size:12px} */
    tabPad: fourSides(rtabRule),
    tabGap: px(rtabRule, 'gap'),
    tabFont: px(rtabRule, 'font-size'),
    /** 设计 main-v2#L231-235：.rtab-close 16×16、字形 9、默认 opacity:0 */
    closeSize: px(closeRule, 'width'),
    closeGlyph: px(rule('.rtab-close .ic'), 'width'),
    /** 设计 main-v2#L236-237：.res-actions{gap:1px;padding:0 5px} / .icon-btn 24×24 */
    actionsPadX: padX(actionsRule),
    iconSize: px(rule('.res-actions .icon-btn'), 'width'),
    /** 设计 main-v2#L53：.ic.s12{width:12px;height:12px} */
    iconGlyph: px(rule('.ic.s12'), 'width'),
    /** 设计 main-v2#L437：.findbar{height:26px} */
    searchRowH: px(rule('.findbar'), 'height'),
    /** 设计 main-v2#L439-444：.fb-field 172×20（border-box）、border 1、padding 0 5、gap 4，计数 34、图标 11 */
    searchField: px(rule('.fb-field'), 'width'),
    searchFieldH: px(rule('.fb-field'), 'height'),
    searchBorder: px(rule('.fb-field'), 'border'),
    searchPadX: padX(rule('.fb-field')),
    searchGap: px(rule('.fb-field'), 'gap'),
    searchCount: px(rule('.fb-count'), 'min-width'),
    searchGlyph: px(rule('.ic.s11'), 'width'),
    /** 恢复条是我方扩展（设计无），维度以 src/client/style.css 原文为准 */
    restoreH: Number(/height:\s*([\d.]+)px/.exec(restoreBody)?.[1] ?? NaN),
    restorePad: fourSides(restoreBody),
    colors: {
      ok: { light: token('ok')[0], dark: token('ok')[1] },
      text: { light: token('text')[0], dark: token('text')[1] },
      surface: { light: token('surface')[0], dark: token('surface')[1] },
      muted: { light: token('muted')[0], dark: token('muted')[1] },
      accent: { light: token('accent')[0], dark: token('accent')[1] },
      line: { light: token('line')[0], dark: token('line')[1] },
    },
  }
}

/**
 * 结果头几何/样式快照：一次 evaluate 读完，V/C 类断言复用。
 * 交互类断言改动了面板（A23/A25/A31）后要 invalidate，否则读到旧值。
 */
const snapshots = new WeakMap()
function measure(page) {
  if (!snapshots.has(page)) {
    snapshots.set(page, page.evaluate((headSelector) => {
      const head = document.querySelector(headSelector)
      if (!head) return null
      const box = (node) => {
        const rect = node.getBoundingClientRect()
        return { top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom, w: rect.width, h: rect.height }
      }
      const headStyle = getComputedStyle(head)
      const tablist = head.querySelector('.db-query-result-tabs')
      const status = head.querySelector('.db-query-result-status')
      const actions = head.querySelector('.db-query-result-head-actions')
      const actionButtons = actions ? [...actions.querySelectorAll('button')] : []
      const tabItems = tablist ? [...tablist.querySelectorAll('[role=tab]')].map((button) => {
        const style = getComputedStyle(button)
        const after = getComputedStyle(button, '::after')
        const close = button.querySelector('button.rtab-close')
        const closeStyle = close ? getComputedStyle(close) : null
        const closeGlyph = close?.querySelector('svg')
        return {
          label: (button.textContent || '').trim(),
          selected: button.getAttribute('aria-selected') === 'true',
          ...box(button),
          fontWeight: style.fontWeight,
          fontSize: parseFloat(style.fontSize) || 0,
          color: style.color,
          bg: style.backgroundColor,
          padLeft: parseFloat(style.paddingLeft) || 0,
          padRight: parseFloat(style.paddingRight) || 0,
          gap: parseFloat(style.columnGap) || 0,
          underlineHeight: parseFloat(after.height) || 0,
          underlineBottom: parseFloat(after.bottom) || 0,
          underlineColor: after.backgroundColor,
          labelCount: button.querySelectorAll('span.rtab-label').length,
          closeCount: button.querySelectorAll('button.rtab-close').length,
          close: close ? {
            ...box(close),
            opacity: Number(closeStyle.opacity),
            disabled: close.disabled === true,
            cursor: closeStyle.cursor,
            ariaLabel: close.getAttribute('aria-label') || '',
            title: close.getAttribute('title') || '',
            glyph: closeGlyph ? box(closeGlyph) : null,
          } : null,
        }
      }) : []
      return {
        head: { ...box(head), borderBottomWidth: parseFloat(headStyle.borderBottomWidth) || 0, borderBottomColor: headStyle.borderBottomColor },
        children: [...head.children].map((node) => (typeof node.className === 'string' ? node.className : '')),
        tabs: tablist ? { ...box(tablist), gap: parseFloat(getComputedStyle(tablist).gap) || 0 } : null,
        tabItems,
        status: status ? { ...box(status), color: getComputedStyle(status).color, bg: getComputedStyle(status).backgroundColor } : null,
        actions: actions ? {
          ...box(actions),
          gap: parseFloat(getComputedStyle(actions).gap) || 0,
          buttons: actionButtons.map((button) => {
            const glyph = button.querySelector('svg')
            const labelNode = [...button.querySelectorAll('span')].find((node) => (node.textContent || '').trim() !== '') ?? null
            return {
              label: (button.getAttribute('aria-label') || button.textContent || '').trim(),
              text: (button.textContent || '').trim(),
              title: button.getAttribute('title') || '',
              ...box(button),
              glyph: glyph ? box(glyph) : null,
              labelNode: labelNode ? { ...box(labelNode), display: getComputedStyle(labelNode).display } : null,
            }
          }),
        } : null,
        secondaryCount: document.querySelectorAll('.db-query-result-secondary').length,
        search: (() => {
          const slot = document.querySelector('.db-query-result-search-slot')
          const row = slot?.querySelector('.db-grid-search')
          const input = slot?.querySelector('input.db-grid-search-input')
          const close = slot?.querySelector('.db-grid-search>button[aria-label="关闭查找"]')
          if (!slot) return { slot: null }
          if (!row || !input) return { slot: box(slot), row: null }
          const inputStyle = getComputedStyle(input)
          return {
            slot: box(slot),
            row: { ...box(row), scrollWidth: row.scrollWidth, clientWidth: row.clientWidth },
            input: {
              ...box(input),
              clientWidth: input.clientWidth,
              padLeft: parseFloat(inputStyle.paddingLeft) || 0,
              padRight: parseFloat(inputStyle.paddingRight) || 0,
              // 边框单独记：padding 不含边框，而设计「从外缘到文字」的拼算把 1px 边框算了进去。
              borderLeft: parseFloat(inputStyle.borderLeftWidth) || 0,
              borderRight: parseFloat(inputStyle.borderRightWidth) || 0,
            },
            close: close ? box(close) : null,
            hasHint: Boolean(slot?.querySelector('.db-grid-search-hint')),
          }
        })(),
      }
    }, HEAD))
  }
  return snapshots.get(page)
}

const invalidate = (page) => snapshots.delete(page)
const near = (a, b, tolerance = 0.5) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tolerance
const round = (value) => (Number.isFinite(value) ? value.toFixed(2) : String(value))
/**
 * 「本视口不适用」记录。注意不要把原因写进 `reason` 字段：runner 聚合取的是**第一条记录**的 reason，
 * 而第一条往往是宽视口的 NQ，会把真正判红的原因覆盖成「不适用」。原因一律并入 actual。
 */
const NA = (actual) => ({ status: 'NOT-QUANTIFIABLE', actual })

/** 恢复条几何：收起态才有该节点，单独一次 evaluate 读取。 */
const measureRestore = (page) => page.evaluate(() => {
  const node = document.querySelector('.db-result-restore')
  if (!node) return null
  const rect = node.getBoundingClientRect()
  const style = getComputedStyle(node)
  const parent = node.parentElement.getBoundingClientRect()
  return {
    w: rect.width,
    h: rect.height,
    padLeft: parseFloat(style.paddingLeft) || 0,
    padRight: parseFloat(style.paddingRight) || 0,
    parentW: parent.width,
  }
})

/** 结果页签：单结果时叫「结果」，多语句时叫「结果1」「结果2」（src/shared/sql-batch.ts:resultTabLabel）。 */
const resultPaneTab = (page) => page.locator(`${HEAD_TABS} [role=tab]`).filter({ hasText: /^结果/ }).first()
const resultPaneTabs = (page) => page.locator(`${HEAD_TABS} [role=tab]`).filter({ hasText: /^结果/ })
const messagePaneTab = (page) => page.locator(HEAD_TABS).getByRole('tab', { name: '消息', exact: true }).first()

/**
 * 夹具 autoRun 在 reset（重新加载）后异步跑一次：执行完成时会 setPane('result') 并改激活结果集，
 * 交互前先等状态 chip 出现（本次执行已落定），否则点击会被随后的完成态覆盖。
 */
async function waitRunSettled(page) {
  await page.waitForSelector(HEAD_STATUS, { timeout: 4000 }).catch(() => {})
  // 量具同步：夹具 autoRun 在运行完成后还会补点一次 activateResult（最多晚 100ms），
  // 只等 chip 会让这次迟到点击落进断言里；等它自己报告落地再起跑（不改任何断言）。
  await page.waitForFunction(() => window.__fixtureAutoRun === 'done', { timeout: 4000 }).catch(() => {})
}

/**
 * 页签点击/按键是 React 异步提交：补一次「已有一枚页签被激活且焦点仍在页签上」的等待再读，
 * 避免读到上一帧。等待不预设是哪一枚，断言本身不变。
 */
async function waitTabSettled(page) {
  await page.waitForFunction((selector) => {
    const tabs = [...document.querySelectorAll(`${selector} [role=tab]`)]
    return tabs.some((tab) => tab.getAttribute('aria-selected') === 'true') && tabs.includes(document.activeElement)
  }, HEAD_TABS, { timeout: 3000 }).catch(() => {})
}

/** 点结果页签回到网格视图（单/多结果都适用）。 */
async function clickResultPane(page) {
  await resultPaneTab(page).click()
  invalidate(page)
}

const readTabLabels = async (page) => page.locator(`${HEAD_TABS} [role=tab]`).allInnerTexts().then((list) => list.map((text) => text.trim()))

/** 顶层任务页签数量（「只清结果，不关任务页签」的判据）。 */
const countTaskTabs = (page) => page.evaluate(() => [...document.querySelectorAll('.db-task-strip .db-query-tab')]
  .filter((node) => node.getBoundingClientRect().width > 0).length).catch(() => -1)

/** 等两帧：React 提交后浏览器恢复稳定再读，不用固定 sleep。 */
const settleFrames = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))).catch(() => {})

/** A31：用户 2026-11-15 裁决——一级「结果」页签单结果集时不再渲染关闭位；多结果页签可关，剩一枚后无关闭位，结果区不可关尽、不关任务页签。 */
async function closeResultTabs(page, snapshot) {
  const resultItems = snapshot.tabItems.filter((item) => item.label.startsWith('结果'))
  if (resultItems.length < 2) return { pass: false, actual: `结果页签=${resultItems.length}（<2，无法验证关闭单枚）` }
  const missing = resultItems.filter((item) => !item.close)
  if (missing.length > 0) {
    return { pass: false, actual: `结果页签=${resultItems.length} 含关闭钮=${resultItems.length - missing.length}（缺 ${missing.length}）` }
  }
  const wrongPairs = resultItems.filter((item) => item.labelCount !== 1 || item.closeCount !== 1)
  if (wrongPairs.length > 0) {
    return { pass: false, actual: `span.rtab-label/button.rtab-close 不是 1:1：${wrongPairs.map((item) => `${item.label}(label=${item.labelCount},close=${item.closeCount})`).join(',')}` }
  }

  const nonResultBefore = snapshot.tabItems.filter((item) => !item.label.startsWith('结果')).map((item) => item.label)
  const totalBefore = snapshot.tabItems.length
  const before = resultItems.length
  const taskTabsBefore = await countTaskTabs(page)
  const dialogsBefore = await page.getByRole('dialog').count()

  // (a) 关单个结果页签：只移除该结果集，不弹确认、不清整批、其余页签原样。
  await resultPaneTabs(page).first().locator('button.rtab-close').click({ timeout: 3000 })
  await page.waitForFunction(
    ([selector, count]) => document.querySelectorAll(selector).length === count - 1,
    [`${HEAD_TABS} [role=tab]`, totalBefore],
    { timeout: 3000 },
  ).catch(() => {})
  await settleFrames(page)
  invalidate(page)
  const afterSnapshot = await measure(page)
  const resultsAfter = afterSnapshot ? afterSnapshot.tabItems.filter((item) => item.label.startsWith('结果')) : []
  const nonResultAfter = afterSnapshot ? afterSnapshot.tabItems.filter((item) => !item.label.startsWith('结果')).map((item) => item.label) : []
  const oneRemoved = resultsAfter.length === before - 1
  const othersIntact = JSON.stringify(nonResultAfter) === JSON.stringify(nonResultBefore)
  const closeNoConfirm = (await page.getByRole('dialog').count()) === dialogsBefore

  // (b) 只剩一枚：一级「结果」页签不再渲染关闭位（用户 2026-11-15 裁决），点页签不得移除该结果。
  const last = resultsAfter[0]
  const noCloseOk = !!last && !last.close
  const tabsBeforeClick = await resultPaneTabs(page).count()
  if (last) {
    await resultPaneTabs(page).first().click({ timeout: 3000 }).catch(() => {})
    await settleFrames(page)
  }
  const tabsAfterClick = await resultPaneTabs(page).count()
  const loneIntact = tabsAfterClick === tabsBeforeClick
  const noConfirmAfterClick = (await page.getByRole('dialog').count()) === dialogsBefore

  // (c) 只清结果，不关任务页签。
  const taskTabsAfter = await countTaskTabs(page)
  invalidate(page)
  return {
    pass: before >= 2 && oneRemoved && othersIntact && closeNoConfirm && noCloseOk && loneIntact &&
      noConfirmAfterClick && taskTabsAfter === taskTabsBefore,
    actual: `关闭前=${before} 关闭后=${resultsAfter.length} 其余页签原样=${othersIntact} 关闭无确认=${closeNoConfirm} 末位无关闭位=${noCloseOk} 点页签后结果数=${tabsBeforeClick}→${tabsAfterClick} 任务页签=${taskTabsBefore}→${taskTabsAfter}`,
  }
}

async function run() {
  const design = await readDesign()
  const checks = [
    {
      id: 'M06-A01', dim: 'V', mutation: '把结果头 min-height 加 5px，头高断言必须变红',
      mutate: {
        file: 'src/client/style.css',
        find: 'min-height:calc(var(--db-rtab-height) + var(--db-border-width));display:flex',
        replace: 'min-height:calc(var(--db-rtab-height) + var(--db-border-width) + 5px);display:flex',
        description: '结果头 min-height 加 5px（台账 V1 原文）',
      },
      designRef: '设计 main-v2#L24（--h-rsub:25px）+ L223（.res-head{height:var(--h-rsub);border-bottom:1px}）',
      expected: `结果头高 ${design.rowSub}±0.5，底部有分隔线且不超过 1px`,
      run: async ({ page }) => {
        const snapshot = await measure(page)
        if (!snapshot) return { pass: false, actual: '未找到 .db-query-result-head' }
        // 底线不按 1px 判等：宿主 DPR 1.5 时 1px 会渲染成 0.667px（F §4.1 实测），
        // 只判「有底线且不超设计值」，0 或无上限的粗线都判红。
        const borderOk = snapshot.head.borderBottomWidth > 0 && snapshot.head.borderBottomWidth <= design.headBorder + 0.01
        const pass = near(snapshot.head.h, design.rowSub) && borderOk
        return { pass, actual: `头高=${round(snapshot.head.h)} 期望=${design.rowSub}；底线=${round(snapshot.head.borderBottomWidth)}px（≤${design.headBorder}）` }
      },
    },
    {
      id: 'M06-A02', dim: 'V', mutation: '把页签高度锁成固定 20px（不再撑满容器），断言必须变红',
      mutate: {
        file: 'src/client/style.css',
        find: '.db-query-result-head>.db-query-result-tabs>button{height:auto;align-self:stretch}',
        replace: '.db-query-result-head>.db-query-result-tabs>button{height:20px;align-self:stretch}',
        description: '页签 height:auto→20px（比头内容盒矮 4px）',
      },
      designRef: '设计 main-v2#L223-224（.rtabs/.rtab 靠 align-items:stretch 撑满，.rtab 不设高）；R-M25「页签高度 24」',
      expected: '页签容器撑满头内容盒（= 头高 − 底线），每个页签项与容器同高',
      run: async ({ page }) => {
        const snapshot = await measure(page)
        if (!snapshot?.tabs) return { pass: false, actual: '未找到结果视图页签容器' }
        const contentHeight = snapshot.head.h - snapshot.head.borderBottomWidth
        const items = snapshot.tabItems
        if (items.length === 0) return { pass: false, actual: '页签容器内没有 [role=tab]' }
        const tallest = Math.max(...items.map((item) => item.h))
        const pass = near(snapshot.tabs.h, contentHeight) && items.every((item) => near(item.h, snapshot.tabs.h))
        return { pass, actual: `容器=${round(snapshot.tabs.h)} 头内容盒=${round(contentHeight)} 页签项最高=${round(tallest)}` }
      },
    },
    {
      id: 'M06-A03', dim: 'V', mutation: '把页签 padding-right 改回 10（对称）、gap 改 0，断言必须变红',
      // 变异必须落在夹具真正注入的产物上：夹具加载的是 style.css（分片拼好的成品），
      // 改分片不会影响当轮渲染，只会让「改坏后仍绿」被误判成断言不敏感。
      mutate: {
        file: 'src/client/style.css',
        find: '.db-query-result-tabs>button{padding:0 6px 0 10px',
        replace: '.db-query-result-tabs>button{padding:0 10px 0 6px',
        description: '页签左右内距对调（6/10 → 10/6）',
      },
      designRef: '设计 main-v2#L225（.rtab{gap:3px;padding:0 6px 0 10px;font-size:12px}）',
      expected: `每个页签 padding-left=${design.tabPad?.left}、padding-right=${design.tabPad?.right}、column-gap=${design.tabGap}、font-size=${design.tabFont}；四项分判，禁用对称 padding 单值判定`,
      run: async ({ page }) => {
        const snapshot = await measure(page)
        const items = snapshot?.tabItems ?? []
        if (items.length === 0) return { pass: false, actual: '未找到结果视图页签项' }
        const leftOk = items.every((item) => near(item.padLeft, design.tabPad.left))
        const rightOk = items.every((item) => near(item.padRight, design.tabPad.right))
        const gapOk = items.every((item) => near(item.gap, design.tabGap))
        const fontOk = items.every((item) => near(item.fontSize, design.tabFont))
        return {
          pass: leftOk && rightOk && gapOk && fontOk,
          actual: `左=${items.map((item) => round(item.padLeft)).join(',')}（期望 ${design.tabPad.left}） 右=${items.map((item) => round(item.padRight)).join(',')}（期望 ${design.tabPad.right}） gap=${items.map((item) => round(item.gap)).join(',')}（期望 ${design.tabGap}） 字号=${items.map((item) => round(item.fontSize)).join(',')}（期望 ${design.tabFont}）`,
        }
      },
    },
    {
      id: 'M06-A04', dim: 'V', mutation: '把激活页签 ::after 的 height 改成 1px，断言必须变红',
      mutate: {
        file: 'src/client/style.css',
        find: ".db-query-result-tabs>button[aria-selected=true]::after{content:'';position:absolute;left:0;right:0;bottom:0;height:2px",
        replace: ".db-query-result-tabs>button[aria-selected=true]::after{content:'';position:absolute;left:0;right:0;bottom:0;height:1px",
        description: '激活页签下划线 2px→1px',
      },
      designRef: '设计 main-v2#L228（.rtab.active::after{left:0;right:0;bottom:0;height:2px;background:var(--db-accent)}）',
      expected: '激活页签下划线高 2px、bottom 0（与页签底边差 ≤0.5，无露缝）',
      run: async ({ page }) => {
        const snapshot = await measure(page)
        const active = (snapshot?.tabItems ?? []).find((item) => item.selected)
        if (!active) return { pass: false, actual: '没有 aria-selected=true 的页签' }
        return {
          pass: near(active.underlineHeight, 2) && near(active.underlineBottom, 0),
          actual: `下划线高=${round(active.underlineHeight)}（期望 2） bottom=${round(active.underlineBottom)}（期望 0）`,
        }
      },
    },
    {
      id: 'M06-A05', dim: 'V', mutation: '把状态 chip 的 order 改成 3（与动作组同序，chip 跑到动作组右侧），断言必须变红',
      mutate: {
        file: 'src/client/style.css',
        find: '.db-query-result-head>.db-query-result-status{order:2}',
        replace: '.db-query-result-head>.db-query-result-status{order:3}',
        description: 'chip order:2→3（视觉顺序 chip 越过动作组）',
      },
      designRef: '设计 main-v2#L223-238（头内只有 rtabs / stat-chip / res-actions 三块）',
      expected: '头内直接子节点恰 3 个且集合 = {页签, 状态chip, 动作组}；视觉顺序 页签 → chip → 动作组',
      run: async ({ page }) => {
        const snapshot = await measure(page)
        if (!snapshot) return { pass: false, actual: '未找到 .db-query-result-head' }
        const allowed = ['db-query-result-tabs', 'db-query-result-status', 'db-query-result-head-actions']
        const unknown = snapshot.children.filter((name) => !name.split(' ').some((part) => allowed.includes(part)))
        const order = snapshot.tabs && snapshot.status && snapshot.actions
          ? snapshot.tabs.right <= snapshot.status.left + 0.5 && snapshot.status.right <= snapshot.actions.left + 0.5
          : false
        return {
          pass: snapshot.children.length === 3 && unknown.length === 0 && order,
          actual: `子节点数=${snapshot.children.length}（期望 3） 集合=[${snapshot.children.join(' | ')}] 顺序=${order}`,
        }
      },
    },
    {
      id: 'M06-A06', dim: 'V', mutation: '把动作组右内距由 5 改成 12（只动水平），贴右断言必须变红',
      mutate: {
        file: 'src/client/style.css',
        find: 'gap:1px;padding:0 5px;margin-left:auto',
        replace: 'gap:1px;padding:0 5px;margin-left:auto;padding-right:12px',
        // 原纵向刀 position:relative;top:20px 与 A09 逐字重复且方向错（本断言量水平），已改为只动水平右内距。
        description: '动作组右内距 5→12（同规则内 padding-right 覆盖简写右分量）',
      },
      designRef: '设计 main-v2#L236（.res-actions{…padding:0 5px;margin-left:auto}）',
      expected: `最后一个动作键右端距头右端 = ${design.actionsPadX}px（±1.5）`,
      run: async ({ page }) => {
        const snapshot = await measure(page)
        const lastButton = snapshot?.actions?.buttons.at(-1)
        if (!lastButton) return { pass: false, actual: '未找到结果头动作键' }
        const gap = snapshot.head.right - lastButton.right
        return { pass: near(gap, design.actionsPadX, 1.5), actual: `右内距=${round(gap)} 期望=${design.actionsPadX}` }
      },
    },
    {
      id: 'M06-A07', dim: 'V', mutation: '把动作键尺寸改成 22×22（含 min/max 四值一起改，避免只改 width/height 被 min-* 顶回 24），断言必须变红',
      mutate: {
        file: 'src/client/style.css',
        // 只改 width/height 时 min-width/min-height:24px 会把计算值顶回 24，变异不生效 → 必须四值同改。
        find: '.db-query-result-head-actions button{width:24px;height:24px;min-width:24px;min-height:24px',
        replace: '.db-query-result-head-actions button{width:22px;height:22px;min-width:22px;min-height:22px',
        description: '动作键 24×24 → 22×22（width/height/min-width/min-height 四值）',
      },
      designRef: '设计 main-v2#L237（.res-actions .icon-btn{width:24px;height:24px}）+ L582（窄档同 24）；字形 L53 .ic.s12',
      expected: `动作键高 ${design.iconSize}（±0.5）；纯图标档（文字被隐藏）宽也 ${design.iconSize}，宽档带文字时宽 ≥ ${design.iconSize}；图标 ${design.iconGlyph}（±0.6）`,
      run: async ({ page }) => {
        const snapshot = await measure(page)
        const buttons = snapshot?.actions?.buttons ?? []
        if (buttons.length === 0) return { pass: false, actual: '未找到结果头动作键' }
        // A32 要求宽档「图标 + 文字」，按钮宽度不再固定 24；尺寸基线只锁高度，
        // 宽度分两档：文字可见 → ≥24；纯图标 → ==24。这样 23×23 的偏小仍必红。
        const sizeOk = buttons.every((button) => near(button.h, design.iconSize) &&
          (button.labelNode && button.labelNode.display !== 'none' ? button.w >= design.iconSize - 0.5 : near(button.w, design.iconSize)))
        const glyphOk = buttons.every((button) => button.glyph && near(button.glyph.w, design.iconGlyph, 0.6))
        return {
          pass: sizeOk && glyphOk,
          actual: `尺寸=${buttons.map((button) => `${round(button.w)}×${round(button.h)}`).join(',')}（期望高 ${design.iconSize}、纯图标宽 ${design.iconSize}） 图标=${buttons.map((button) => round(button.glyph?.w)).join(',')}（期望 ${design.iconGlyph}）`,
        }
      },
    },
    {
      id: 'M06-A08', dim: 'F', mutation: '把「删除结果」键加回动作组，否定断言必须变红',
      mutate: {
        file: 'src/client/workspace/parts/layout/query-result-frame.tsx',
        find: '{exportActions}',
        replace: '{exportActions}<button type="button" className="db-icon-button" aria-label="删除结果" title="删除结果"><span className="db-result-action-label">删除结果</span></button>',
        description: '动作组末尾加回「删除结果」（设计 L873-880 不含该入口，断言应红）',
      },
      designRef: '设计 main-v2 L875-878（收起结果 / 导出）；复制并入导出下拉 = 2026-12-13 用户裁决',
      expected: `动作组只含 ${ACTIONS.join(' / ')}，按「收起结果 → 查找 → 导出」定序，且不含「删除结果」`,
      run: async ({ page }) => {
        const snapshot = await measure(page)
        if (!snapshot?.actions) return { pass: false, actual: '未找到结果头动作组' }
        const labels = snapshot.actions.buttons.map((button) => button.label)
        const exportAt = labels.findIndex((label) => label === '导出' || label === 'CSV' || label === '更多导出')
        const searchAt = labels.indexOf('查找')
        const hasDelete = labels.includes('删除结果')
        const known = labels.length > 0 && labels.every((label) => ACTIONS.includes(label))
        // 复制不再是头部按钮；若出现说明并项被回退。
        const copyBack = labels.includes('复制')
        const orderOk = labels[0] === '收起结果' && exportAt === labels.length - 1 &&
          (searchAt === -1 || searchAt < exportAt)
        return { pass: known && orderOk && !hasDelete && !copyBack, actual: `顺序=[${labels.join(' → ')}] 含删除=${hasDelete} 头部复制=${copyBack}` }
      },
    },
    {
      id: 'M06-A09', dim: 'V', mutation: '把动作组整体下移 20px，575 下动作越出定高头，断言必须变红',
      mutate: {
        file: 'src/client/style.css',
        find: 'gap:1px;padding:0 5px;margin-left:auto',
        replace: 'gap:1px;padding:0 5px;margin-left:auto;position:relative;top:20px',
        description: '动作组整体下移 20px（窄档下动作越出 25 定高头，A09 应红）',
      },
      designRef: '设计 main-v2#L223（头单行定高 25）+ L581（窄档 .res-head{overflow:hidden}）',
      expected: '575 宽下结果头仍是单行定高，全部动作都在头内、不被 overflow:hidden 裁切（560 档已作废，不纳入）',
      run: async ({ page, viewport }) => {
        if (viewport.width !== 575) return NA(`视口 ${viewport.width} 不适用（窄档断言只在 575 判）`)
        const snapshot = await measure(page)
        if (!snapshot?.actions) return { pass: false, actual: '未找到结果头动作组' }
        const singleLine = near(snapshot.head.h, design.rowSub, 0.5)
        const inside = snapshot.actions.buttons.every((button) => button.right <= snapshot.head.right + 0.5 && button.left >= snapshot.head.left - 0.5 && button.bottom <= snapshot.head.bottom + 0.5)
        return {
          pass: singleLine && inside,
          actual: `视口=${viewport.width} 头高=${round(snapshot.head.h)} 动作右端=${round(snapshot.actions.buttons.at(-1)?.right ?? NaN)} 头右端=${round(snapshot.head.right)} 全在头内=${inside}`,
        }
      },
    },
    {
      id: 'M06-A10', dim: 'V', mutation: '让 secondaryHeader 在空集时也渲染空 div，断言必须变红',
      mutate: {
        file: 'src/client/workspace/parts/layout/query-result-frame.tsx',
        find: '{secondaryHeader && <div className="db-query-result-secondary">',
        replace: '{true && <div className="db-query-result-secondary">',
        description: '二级头条件恒真（空集也渲染包裹层）',
      },
      designRef: '设计 main-v2#L223-233（无结果集时不出现二级页签行，头下直接是内容区）',
      expected: '无结果集时不渲染 .db-query-result-secondary 包裹层',
      run: async ({ page, fixture }) => {
        if (typeof fixture?.emptyState !== 'function') return { pass: false, actual: '夹具未提供 emptyState()，无法制造「无结果集」状态（按健全性契约判红）' }
        await fixture.emptyState()
        invalidate(page)
        const snapshot = await measure(page)
        return { pass: snapshot?.secondaryCount === 0, actual: `二级头节点数=${snapshot?.secondaryCount}` }
      },
    },
    {
      id: 'M06-A14', dim: 'V', mutation: '把查找字段宽改回 150（槽位高不变），断言必须变红',
      mutate: {
        file: 'src/client/style.css',
        find: '.db-grid-search-input{width:172px;min-width:172px;max-width:172px',
        replace: '.db-grid-search-input{width:150px;min-width:150px;max-width:150px',
        description: '查找字段 172→150（宽三值同改）',
      },
      designRef: '设计 main-v2#L437（.findbar{height:26px}）+ L439（.fb-field{width:172px;height:20px}）；分片 m06-08.css:2/10',
      expected: `查找槽位常驻且高 ${design.searchRowH}；字段外框 ${design.searchField}×${design.searchFieldH}（172 量的是 input 自身这层）`,
      run: async ({ page }) => {
        const snapshot = await measure(page)
        if (!snapshot?.search?.slot) return { pass: false, actual: '未找到 .db-query-result-search-slot（槽位应常驻，不依赖 Ctrl+F）' }
        if (!snapshot.search.row || !snapshot.search.input) return { pass: false, actual: '槽位存在但内部 .db-grid-search / input 缺失' }
        const { slot, input } = snapshot.search
        const pass = near(slot.h, design.searchRowH) && near(input.w, design.searchField) && near(input.h, design.searchFieldH)
        return {
          pass,
          actual: `槽位高=${round(slot.h)}（期望 ${design.searchRowH}） 字段=${round(input.w)}×${round(input.h)}（期望 ${design.searchField}×${design.searchFieldH}）`,
        }
      },
    },
    {
      id: 'M06-A15', dim: 'V', mutation: '把查找字段左内距 20 改回 17（外缘到文字变 18），断言必须变红',
      mutate: {
        file: 'src/client/style.css',
        find: '.db-query-result-search-slot .db-grid-search input.db-grid-search-input{padding:0 43px 0 20px}',
        replace: '.db-query-result-search-slot .db-grid-search input.db-grid-search-input{padding:0 43px 0 17px}',
        description: '查找字段左内距 20→17（外缘 21→18）',
      },
      designRef: '设计 main-v2#L439-446（.fb-field 内距 5、图标 11、间隙 4、计数 34）；分片 m06-16.css:8',
      expected: `文字起点距外框左缘 ${design.searchBorder + design.searchPadX + design.searchGlyph + design.searchGap}（= 1 边框 + 5 内距 + 11 图标 + 4 间隙；其中 padding 本身只算 20，边框另计）；可用文字宽 ≥ 设计推算 107 − 1`,
      run: async ({ page }) => {
        const snapshot = await measure(page)
        const input = snapshot?.search?.input
        if (!input) return { pass: false, actual: '未找到查找输入框' }
        const designText = design.searchField - 2 * design.searchBorder - 2 * design.searchPadX - design.searchGlyph - 2 * design.searchGap - design.searchCount
        const designEdgeLeft = design.searchBorder + design.searchPadX + design.searchGlyph + design.searchGap
        // 外缘到文字 = 边框 + 内距（clientWidth 已排除边框，不能用 clientWidth − padding 去比 21）。
        const edgeLeft = input.borderLeft + input.padLeft
        const textWidth = input.w - input.borderLeft - input.borderRight - input.padLeft - input.padRight
        return {
          pass: near(edgeLeft, designEdgeLeft) && textWidth >= designText - 1,
          actual: `外缘到文字=${round(edgeLeft)}（边框 ${round(input.borderLeft)} + 内距 ${round(input.padLeft)}，设计 ${round(designEdgeLeft)}） 文字宽=${round(textWidth)}（设计推算 ${round(designText)}，下限 ${round(designText - 1)}）`,
        }
      },
    },
    {
      id: 'M06-A16', dim: 'V', mutation: '把查找行高改成 30px 或让提示溢出，断言必须变红',
      mutate: {
        file: 'src/client/style.css',
        find: '.db-grid-search{display:flex;align-items:center;gap:4px;flex:none;height:26px}',
        replace: '.db-grid-search{display:flex;align-items:center;gap:4px;flex:none;height:30px}',
        description: '查找行 26→30（行高断言必须变红）',
      },
      designRef: '设计 main-v2#L437（.findbar 单行定高 26）；条尾「Esc 清除」提示已按用户 2026-11-15 裁决删除',
      expected: '查找行高 26 不换行、scrollWidth ≤ clientWidth + 0.5；不再渲染 .db-grid-search-hint；关闭钮非零宽且不越行右缘',
      run: async ({ page }) => {
        const snapshot = await measure(page)
        const search = snapshot?.search
        if (!search?.row) return { pass: false, actual: '未找到查找行' }
        const { row, input, close } = search
        const noOverflow = row.scrollWidth <= row.clientWidth + 0.5
        const closeOk = Boolean(close) && close.w > 0 && close.right <= row.right + 0.5 && close.left >= (input?.right ?? 0) - 0.5
        return {
          pass: near(row.h, design.searchRowH) && noOverflow && closeOk && !search.hasHint,
          actual: `行高=${round(row.h)}（期望 ${design.searchRowH}） scroll=${row.scrollWidth}/${row.clientWidth} 提示元素=${search.hasHint ? '仍在' : '已删除'} 关闭钮=${close ? `${round(close.w)}@${round(close.left)}~${round(close.right)}` : '缺失'}`,
        }
      },
    },
    {
      id: 'M06-A17', dim: 'V', mutation: '把恢复条改回 14px 高，断言必须变红',
      mutate: {
        file: 'src/client/style.css',
        find: '.db-result-restore{height:24px;width:100%',
        replace: '.db-result-restore{height:14px;width:100%',
        description: '恢复条 24→14',
      },
      designRef: '我方扩展（设计无恢复条），维度见分片 m06-14.css:2（height:24px;padding:0 7px;width:100%）',
      expected: `恢复条高 ${design.restoreH}、左右内距 ${design.restorePad?.left}、宽 = 父容器宽`,
      run: async ({ page }) => {
        const collapse = page.locator(`${HEAD_ACTIONS} button[aria-label="收起结果"]`).first()
        if (await collapse.count() === 0) return { pass: false, actual: '未找到「收起结果」动作键，无法进入恢复态' }
        await collapse.click()
        const restore = page.locator('.db-result-restore').first()
        await restore.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
        const box = await measureRestore(page)
        if (!box) return { pass: false, actual: '收起后未渲染 .db-result-restore' }
        // 展开点按有 3s 上限：没渲染出来时不允许按默认 30s 拖到整条断言超时（超时会把「缺失」读成红因不明）。
        await restore.click({ timeout: 3000 }).catch(() => {})
        invalidate(page)
        return {
          pass: near(box.h, design.restoreH) && near(box.padLeft, design.restorePad.left) && near(box.w, box.parentW),
          actual: `高=${round(box.h)}（期望 ${design.restoreH}） 左内距=${round(box.padLeft)}（期望 ${design.restorePad.left}） 宽=${round(box.w)}/父=${round(box.parentW)}`,
        }
      },
    },
    {
      id: 'M06-A19', dim: 'C', mutation: '把结果头 border-bottom 颜色改成 --db-line-strong，断言必须变红',
      mutate: {
        file: 'src/client/style.css',
        find: 'border-bottom:var(--db-border-width) solid var(--db-line);background:var(--db-panel);overflow:hidden',
        replace: 'border-bottom:var(--db-border-width) solid var(--db-line-strong);background:var(--db-panel);overflow:hidden',
        description: '结果头底线 --db-line→--db-line-strong',
      },
      designRef: '设计 main-v2#L223（border-bottom:1px solid var(--db-line)）',
      expected: '结果头底部 1px 分隔线颜色 = 设计 --db-line',
      run: async ({ page, theme }) => {
        const snapshot = await measure(page)
        if (!snapshot) return { pass: false, actual: '未找到 .db-query-result-head' }
        const expected = hexToRgb(design.colors.line[theme] ?? '')
        return { pass: snapshot.head.borderBottomColor === expected, actual: `线色=${snapshot.head.borderBottomColor} 期望=${expected}` }
      },
    },
    {
      id: 'M06-A20', dim: 'C', mutation: '把激活页签的 font-weight 改回 400，断言必须变红',
      // 页签激活态有两条同名规则，真正生效的是带 .db-workbench 前缀的那条；
      // 改不带前缀的会被它覆盖，字重仍是 600 → 误读成「断言不敏感」。
      mutate: {
        file: 'src/client/style.css',
        find: '.db-workbench .db-query-result-tabs>button[aria-selected=true]{color:var(--db-text);font-weight:600}',
        replace: '.db-workbench .db-query-result-tabs>button[aria-selected=true]{color:var(--db-text);font-weight:400}',
        description: '激活页签字重 600→400（改生效规则那处）',
      },
      designRef: '设计 main-v2#L225/227/228（激活 600 字重、--db-text 字、--db-surface 底、2px --db-accent 下划线；未激活 --db-muted）',
      expected: '激活页签 600 + --db-text + --db-surface + 2px --db-accent；未激活 --db-muted',
      run: async ({ page, theme }) => {
        const snapshot = await measure(page)
        const items = snapshot?.tabItems ?? []
        const active = items.find((item) => item.selected)
        const idle = items.find((item) => !item.selected)
        if (!active || !idle) return { pass: false, actual: `页签=${items.map((item) => `${item.label}:${item.selected}`).join(',')}` }
        const text = hexToRgb(design.colors.text[theme] ?? '')
        const surface = hexToRgb(design.colors.surface[theme] ?? '')
        const muted = hexToRgb(design.colors.muted[theme] ?? '')
        const accent = hexToRgb(design.colors.accent[theme] ?? '')
        const pass = active.fontWeight === '600' && active.color === text && active.bg === surface &&
          near(active.underlineHeight, 2) && active.underlineColor === accent && idle.color === muted
        return {
          pass,
          actual: `激活=${active.fontWeight}/${active.color}/${active.bg}/下划线${round(active.underlineHeight)} ${active.underlineColor}；未激活=${idle.color}；期望=${text}/${surface}/${accent}/${muted}`,
        }
      },
    },
    {
      id: 'M06-A21', dim: 'C', mutation: '把状态 chip 字色 --db-ok 改成 --db-muted，配色断言必须变红',
      mutate: {
        file: 'src/client/style.css',
        find: 'padding:0 6px;font-size:12px;color:var(--db-ok);white-space:nowrap',
        replace: 'padding:0 6px;font-size:12px;color:var(--db-muted);white-space:nowrap',
        description: 'chip 字色 ok→muted（台账 C1 原文）',
      },
      designRef: '设计 main-v2#L238（.stat-chip{gap:4px;font-size:12px;color:var(--db-ok);padding:0 6px}，无底色无边框）',
      expected: `chip 必须存在：字 ${design.colors.ok.light}/${design.colors.ok.dark}（浅/深）、无底色、高 = 页签高、位于动作组左侧`,
      run: async ({ page, theme }) => {
        const snapshot = await measure(page)
        if (!snapshot?.status) return { pass: false, actual: '执行成功后应出现 .db-query-result-status，但未找到（健全性契约判红）' }
        const expected = hexToRgb(design.colors.ok[theme] ?? '')
        const transparent = ['rgba(0, 0, 0, 0)', 'transparent'].includes(snapshot.status.bg)
        const sameHeight = snapshot.tabs ? near(snapshot.status.h, snapshot.tabs.h) : false
        const leftOfActions = snapshot.actions ? snapshot.status.right <= snapshot.actions.left + 0.5 : false
        return {
          pass: snapshot.status.color === expected && transparent && sameHeight && leftOfActions,
          actual: `字色=${snapshot.status.color}（期望 ${expected}） 底色=${snapshot.status.bg} 高=${round(snapshot.status.h)}/页签=${round(snapshot.tabs?.h ?? NaN)} 贴页签行右侧=${leftOfActions}`,
        }
      },
    },
    {
      id: 'M06-A23', dim: 'F', mutation: '把页签的 onClick 去掉，断言必须变红',
      mutate: {
        file: 'src/client/workspace/parts/layout/query-result-frame.tsx',
        find: "onClick={() => onPaneChange('message')}",
        replace: 'onClick={() => undefined}',
        description: '「消息」页签点击不再切视图',
      },
      designRef: '设计 main-v2#L226-228（页签点击切换视图，激活态跟随所选）',
      expected: '点「消息」切到回执视图，再点结果页签切回网格，aria-selected 跟随',
      run: async ({ page }) => {
        await waitRunSettled(page)
        const messageTab = messagePaneTab(page)
        await messageTab.click()
        await waitTabSettled(page)
        const onMessage = await messageTab.getAttribute('aria-selected')
        const bodyText = (await page.locator('.db-query-result-body').innerText().catch(() => '')).slice(0, 40)
        await clickResultPane(page)
        await waitTabSettled(page)
        const onResult = await resultPaneTab(page).getAttribute('aria-selected')
        return { pass: onMessage === 'true' && onResult === 'true', actual: `消息选中=${onMessage} 结果选中=${onResult} 消息视图前 40 字=${bodyText.replace(/\n/g, ' ')}` }
      },
    },
    {
      id: 'M06-A24', dim: 'F',
      mutation: '把 resultTabs 的 steps.length>1 判定写死为单结果，断言必须变红',
      mutate: {
        file: 'src/client/sql-workspace-tab.tsx',
        find: 'resultTabs={steps.length > 1 ?',
        replace: 'resultTabs={steps.length > 99 ?',
        description: '多结果页签阈值改成 >99：两条语句也只剩单「结果」页签',
      },
      designRef: 'main-v2#L869-870「结果 1」「结果 2」各带 rtab-close；文档 §3.1 I-03（多语句 → 结果1..结果N，标签由 resultTabLabel 生成）',
      expected: `两条语句 → 消息 + 摘要 + 结果1/结果2，结果页签 ${FIXTURE.statementCount} 个`,
      run: async ({ page }) => {
        const labels = await readTabLabels(page)
        const resultLabels = labels.filter((label) => label.startsWith('结果'))
        const pass = resultLabels.length === FIXTURE.statementCount && resultLabels.join(',') === ['结果1', '结果2'].join(',')
        return { pass, actual: `页签=[${labels.join(' ')}] 结果页签=[${resultLabels.join(' ')}]` }
      },
    },
    {
      id: 'M06-A25', dim: 'F', mutation: '把二次确认加回关闭路径（removeResult 先 window.confirm），断言必须变红',
      mutate: {
        file: 'src/client/sql-workspace-tab.tsx',
        // find/replace 全部单行：源文件是 CRLF，带 \n 的多行 find 会因换行符不匹配而命中 0。
        find: 'const removeResult = (index: number) => {',
        replace: "const removeResult = (index: number) => { if (!window.confirm('删除结果？')) return",
        description: '关闭结果页签前弹原生确认框（有关闭确认即应红）',
      },
      designRef: '设计 main-v2#L869-870（「结果1」「结果2」各带 rtab-close）+ L231-235（关闭位三级显隐）；关闭单个结果集不设二次确认',
      expected: '点结果页签自身的 × 后只移除该结果集：结果页签 −1、其余页签原样、不出现确认框（无 role=dialog、无原生 dialog）、工作区任务页签数不变',
      run: async ({ page }) => {
        // 破坏性操作：关闭后该结果集移除，后续断言不应再依赖本次结果（runner reset 兜底）。
        const before = (await readTabLabels(page)).filter((label) => label.startsWith('结果'))
        if (before.length < 2) return { pass: false, actual: `结果页签=${before.length}，不足 2 枚，无法验证「关闭单个 −1」` }
        const taskTabsBefore = await countTaskTabs(page)
        // 原生 confirm 不会产生 role=dialog：两种确认框都要能判到，所以同时挂 dialog 监听。
        let nativeDialogs = 0
        const onDialog = (dialog) => { nativeDialogs += 1; dialog.dismiss().catch(() => {}) }
        page.on('dialog', onDialog)
        let clicked = true
        try {
          await page.locator(`${HEAD_TABS} [role=tab] button.rtab-close`).last().click({ timeout: 5000 }).catch(() => { clicked = false })
          await page.waitForFunction(({ selector, want }) => [...document.querySelectorAll(selector)]
            .filter((tab) => (tab.textContent || '').trim().startsWith('结果')).length === want,
            { selector: `${HEAD_TABS} [role=tab]`, want: before.length - 1 }, { timeout: 2500 }).catch(() => {})
          await settleFrames(page)
        } finally {
          page.off('dialog', onDialog)
        }
        const dialogVisible = await page.getByRole('dialog').first().isVisible().catch(() => false)
        const after = (await readTabLabels(page)).filter((label) => label.startsWith('结果'))
        const taskTabsAfter = await countTaskTabs(page)
        invalidate(page)
        // 「其余页签原样」比身份不比文案：工作区页签文案由命名规则生成，页签总数变化时
        // 幸存页签会从「结果1」变成「结果」（src/shared/sql-batch.ts:28-30 resultTabLabel）。
        // 脚本不能直接 import TS，这里放同规则副本，按关闭后的页签数推算期望文案。
        const resultTabLabel = (index, total) => (total > 1 ? `结果${index + 1}` : '结果')
        const keptOk = after.length === before.length - 1
          && before.slice(0, -1).every((_, index) => after[index] === resultTabLabel(index, after.length))
        const pass = clicked && keptOk && !dialogVisible && nativeDialogs === 0 && taskTabsAfter === taskTabsBefore
        return {
          pass,
          actual: `点×=${clicked} 关闭前=[${before.join(' ')}] 关闭后=[${after.join(' ')}] 其余原样=${keptOk} 确认框=${dialogVisible ? 'role=dialog 可见' : '无'} 原生dialog=${nativeDialogs} 任务页签=${taskTabsBefore}→${taskTabsAfter}`,
        }
      },
    },
    {
      id: 'M06-A27', dim: 'I', mutation: '去掉 moveResultTabFocus 绑定，断言必须变红',
      mutate: {
        file: 'src/client/workspace/parts/layout/query-result-frame.tsx',
        find: 'onKeyDown={moveResultTabFocus}',
        replace: 'onKeyDown={undefined}',
        description: 'tablist 不再绑定 ←/→/Home/End 处理',
      },
      designRef: '键盘契约 result-head-context.ts（←/→ 切结果区子页签；与工作区页签同一套按键约定）',
      expected: '焦点在结果页签上时，→ 激活下一个页签，← 回到上一个，Home/End 跳首尾',
      run: async ({ page }) => {
        await waitRunSettled(page)
        const tabs = page.locator(`${HEAD_TABS} [role=tab]`)
        const total = await tabs.count()
        if (total < 3) return { pass: false, actual: `页签数=${total}，不足「消息/摘要/结果」三枚，无法验证首尾跳转` }
        await tabs.first().focus()
        // 读「激活的是哪一枚」而非读 activeElement 文本：点击激活会触发重渲染，
        // 焦点可能落回 body，用 activeElement 判会把「已切换」误读成空串。
        const state = () => page.evaluate((selector) => {
          const items = [...document.querySelectorAll(selector)]
          const selected = items.findIndex((item) => item.getAttribute('aria-selected') === 'true')
          const active = document.activeElement
          return {
            selected,
            selectedLabel: selected >= 0 ? (items[selected].textContent || '').trim() : '',
            focusLabel: (active?.textContent || '').trim().slice(0, 12),
            focusRole: active?.getAttribute?.('role') ?? active?.tagName ?? '',
          }
        }, `${HEAD_TABS} [role=tab]`)
        await page.keyboard.press('ArrowRight')
        await waitTabSettled(page)
        const afterRight = await state()
        await page.keyboard.press('Home')
        await waitTabSettled(page)
        const afterHome = await state()
        await page.keyboard.press('End')
        await waitTabSettled(page)
        const afterEnd = await state()
        await page.keyboard.press('ArrowLeft')
        await waitTabSettled(page)
        const afterLeft = await state()
        // 默认激活「结果」（末位）：→ 应到摘要(1)，Home 到消息(0)，End 回末位，← 退一位。
        const pass = afterRight.selected === 1 && afterRight.selectedLabel === '摘要' &&
          afterHome.selected === 0 && afterHome.selectedLabel === '消息' &&
          afterEnd.selected === total - 1 &&
          afterLeft.selected === total - 2
        invalidate(page)
        return {
          pass,
          actual: `→=${afterRight.selectedLabel}(${afterRight.selected}) Home=${afterHome.selectedLabel}(${afterHome.selected}) End=${afterEnd.selectedLabel}(${afterEnd.selected}) ←=${afterLeft.selectedLabel}(${afterLeft.selected}) 焦点=${afterRight.focusRole}:${afterRight.focusLabel || '∅'}`,
        }
      },
    },
    {
      id: 'M06-A28', dim: 'I', mutation: '给页签点击加 event.detail>0 守卫（键盘 Enter 不再触发激活），断言必须变红',
      mutate: {
        file: 'src/client/workspace/parts/layout/query-result-frame.tsx',
        find: "onClick={() => onPaneChange('message')}",
        replace: "onClick={(event) => { if (event.detail > 0) onPaneChange('message') }}",
        description: '键盘触发的 click（detail=0）被守卫拦掉',
      },
      designRef: '键盘契约（Enter 激活当前页签）；设计 main-v2#L226-228 只定义点击激活',
      expected: '焦点在「消息」页签上按 Enter 后该页签被激活，视图随之切换',
      run: async ({ page }) => {
        await waitRunSettled(page)
        await clickResultPane(page)
        await waitTabSettled(page)
        const messageTab = messagePaneTab(page)
        await messageTab.focus()
        await page.keyboard.press('Enter')
        await waitTabSettled(page)
        const selected = await messageTab.getAttribute('aria-selected')
        await clickResultPane(page)
        return { pass: selected === 'true', actual: `Enter 后消息选中=${selected}` }
      },
    },
    {
      id: 'M06-A31', dim: 'F',
      mutation: '给单「结果」页签加回关闭位（单结果集不得有 ×），断言必须变红',
      mutate: {
        file: 'src/client/workspace/parts/layout/query-result-frame.tsx',
        find: ": <button type=\"button\" role=\"tab\" aria-selected={pane === 'result'} onClick={() => onPaneChange('result')}>",
        replace: ": <button type=\"button\" role=\"tab\" aria-selected={pane === 'result'} onClick={() => onPaneChange('result')}>{closeTab(resultLabel, onResultTabClose ? () => onResultTabClose(activeResultTab ?? '0') : undefined)}",
        description: '给单「结果」页签加回关闭位（用户 2026-11-15 裁决：单结果集不显示 ×）',
      },
      designRef: '设计 main-v2#L863-870（多结果页签 = span.rtab-label + button.rtab-close）；用户 2026-11-15 裁决覆盖 L231-235：一级单「结果」页签不渲染 ×，二级结果集页签保留',
      expected: '多结果时每个结果页签恰有 1 个 span.rtab-label + 1 个 button.rtab-close（1:1），aria-label 非空；(a) 关单个结果页签只移除该结果集、不弹确认、其余页签原样；(b) 只剩一枚时该「结果」页签不再有关闭位、点页签不移除结果；(c) 关闭后工作区任务页签数不变；消息/摘要页签不渲染关闭钮',
      run: async ({ page }) => {
        const snapshot = await measure(page)
        if (!snapshot) return { pass: false, actual: '未找到 .db-query-result-head' }
        const messageTabs = snapshot.tabItems.filter((item) => !item.label.startsWith('结果'))
        const leaked = messageTabs.filter((item) => item.close)
        if (leaked.length > 0) return { pass: false, actual: `消息/摘要页签不应有 .rtab-close，实际有 ${leaked.length} 个` }
        const resultTabs = snapshot.tabItems.filter((item) => item.label.startsWith('结果'))
        const pairOk = resultTabs.every((item) => item.labelCount === 1 && item.closeCount === 1)
        const ariaOk = resultTabs.every((item) => item.close && item.close.ariaLabel !== '')
        const result = await closeResultTabs(page, snapshot)
        return { pass: result.pass && pairOk && ariaOk, actual: `${result.actual} 1:1=${pairOk} aria-label 非空=${ariaOk}` }
      },
    },
    {
      id: 'M06-A32', dim: 'V', mutation: '把宽档 label 设 display:none，断言必须变红',
      mutate: {
        file: 'src/client/style.css',
        find: '.db-workbench .db-query-result-head-actions .db-result-action-label{display:inline}',
        replace: '.db-workbench .db-query-result-head-actions .db-result-action-label{display:none}',
        description: '宽档文字 label 隐藏（容器 ≥1024 也只剩图标）',
      },
      designRef: '设计 main-v2#L237 + 裁决 C-06-03（容器 ≥1024 用「图标 + 文字」，label 与图标间隙 4）',
      expected: '结果头宽 ≥1024 时每个动作键含可见文字 label，且 label.left ≥ icon.right + 4；动作组不溢出头部',
      run: async ({ page }) => {
        const snapshot = await measure(page)
        if (!snapshot?.actions) return { pass: false, actual: '未找到结果头动作组' }
        if (snapshot.head.w < 1024) return NA(`结果头宽 ${round(snapshot.head.w)} 不适用（宽档断言只在容器 ≥1024 判）`)
        const buttons = snapshot.actions.buttons
        const labelsOk = buttons.every((button) => button.text !== '' && button.labelNode && button.labelNode.display !== 'none')
        const gapOk = buttons.every((button) => button.labelNode && button.glyph && button.labelNode.left >= button.glyph.right + 4 - 0.5)
        const noOverflow = await page.evaluate((selector) => {
          const head = document.querySelector(selector)
          return head ? head.scrollWidth <= head.clientWidth + 0.5 : false
        }, HEAD)
        return {
          pass: labelsOk && gapOk && noOverflow,
          actual: `头宽=${round(snapshot.head.w)} label 可见=${labelsOk} 图标-文字间隙=${gapOk} 不溢出=${noOverflow} 标签=[${buttons.map((button) => button.text || '∅').join(',')}]`,
        }
      },
    },
    {
      id: 'M06-A33', dim: 'V', mutation: '把窄档动作键尺寸改成 22×22（含 min-* 四值），断言必须变红',
      mutate: {
        file: 'src/client/style.css',
        find: '.db-query-result-head-actions button{width:24px;height:24px;min-width:24px;min-height:24px',
        replace: '.db-query-result-head-actions button{width:22px;height:22px;min-width:22px;min-height:22px',
        // 与 A07 共用同一变异点（A07 在 575 走纯图标宽分支，任何宽度刀都会连带打红它，故不拆），汇总按 1 份证据计。
        description: '窄档动作键 24×24 → 22×22（四值同改）',
      },
      designRef: '设计 main-v2#L582（窄档 .res-actions .icon-btn{width:24px;height:24px}）+ L581（窄档隐藏文字）',
      expected: `窄档（结果头宽 <1024）：动作键 ${design.iconSize}×${design.iconSize}，label 不可见，每个键 aria-label 或 title 非空`,
      run: async ({ page }) => {
        const snapshot = await measure(page)
        if (!snapshot?.actions) return { pass: false, actual: '未找到结果头动作组' }
        if (snapshot.head.w >= 1024) return NA(`结果头宽 ${round(snapshot.head.w)} 不适用（窄档断言只在容器 <1024 判）`)
        const buttons = snapshot.actions.buttons
        const sizeOk = buttons.every((button) => near(button.w, design.iconSize) && near(button.h, design.iconSize))
        const labelHidden = buttons.every((button) => button.text === '' || (button.labelNode && button.labelNode.display === 'none'))
        const named = buttons.every((button) => button.label !== '' || button.title !== '')
        return {
          pass: sizeOk && labelHidden && named,
          actual: `头宽=${round(snapshot.head.w)} 尺寸=${buttons.map((button) => `${round(button.w)}×${round(button.h)}`).join(',')} 无文字=${labelHidden} 有名称=${named}`,
        }
      },
    },
    {
      id: 'M06-A35', dim: 'V', mutation: '改成两级显隐 / 改成 14×14 / 改成常显 / 绑 Ctrl+W / tooltip 写回 Ctrl+W，任一都必须变红',
      mutate: {
        file: 'src/client/style.css',
        find: '.db-query-result-tabs>.rtab-item>button.rtab-close{width:16px;height:16px',
        replace: '.db-query-result-tabs>.rtab-item>button.rtab-close{width:14px;height:14px',
        description: '关闭位 16×16 → 14×14（与顶部页签 .tab-close 混淆的那种错）',
      },
      designRef: '设计 main-v2#L231-235（16×16、字形 9、opacity:0，:hover/:active/.tab-running 为 1）；L1739 权威规则（Ctrl+W 全局与区级都不绑，title/aria-label 不写键位）',
      expected: '关闭钮 16×16：激活常显、非激活默认 0 悬停显、.tab-running 常显；title/aria-label 不含 Ctrl+W；按 Ctrl+W 后结果页签数不变',
      run: async ({ page }) => {
        const snapshot = await measure(page)
        if (!snapshot) return { pass: false, actual: '未找到 .db-query-result-head' }
        const items = snapshot.tabItems
        // 关闭位只挂在结果页签（消息/摘要不挂，见 A31）；多结果未实装（A24/A31 冻结），
        // 所以「非激活默认 0」用真实交互造：先切到「消息」，让结果页签自然变成非激活态。
        const resultItems = items.filter((item) => item.label.startsWith('结果'))
        const activeResult = resultItems.find((item) => item.selected) ?? resultItems[0]
        if (!activeResult?.close) return { pass: false, actual: `结果页签缺 .rtab-close（结果页签=${resultItems.length}，关闭钮=${resultItems.filter((item) => item.close).length}）` }

        const sizeOk = resultItems.filter((item) => item.close).every((item) => near(item.close.w, design.closeSize) && near(item.close.h, design.closeSize))
        const glyphOk = resultItems.filter((item) => item.close).every((item) => item.close.glyph && near(item.close.glyph.w, design.closeGlyph, 0.6))
        const activeOpacity = activeResult.close.opacity

        const tabs = page.locator(`${HEAD_TABS} [role=tab]`)
        await tabs.filter({ hasText: /^消息$/ }).first().click({ timeout: 5000 })
        invalidate(page)
        const idleSnapshot = await measure(page)
        const idleResult = (idleSnapshot?.tabItems ?? []).find((item) => item.label.startsWith('结果'))
        if (!idleResult?.close) return { pass: false, actual: '切到「消息」后结果页签或其关闭钮消失（关闭位应随页签常驻，仅改显隐）' }
        const defaultOpacity = idleResult.close.opacity
        const idleIndex = idleSnapshot.tabItems.indexOf(idleResult)

        // 非激活页签 hover → 关闭钮显；hover 前已在默认态读过 opacity。
        await tabs.nth(idleIndex).hover()
        const hoverOpacity = await page.evaluate((selector) => {
          const close = document.querySelector(selector)
          return close ? Number(getComputedStyle(close).opacity) : NaN
        }, `${HEAD_TABS} [role=tab]:nth-child(${idleIndex + 1}) button.rtab-close`)
        const hoveredOk = near(hoverOpacity, 1)

        // .tab-running 常显：临时加类读 CSS（不移交交互断言，只验样式规则）。
        await page.mouse.move(0, 0)
        const runningOpacity = await page.evaluate((selector) => {
          const tab = document.querySelector(selector)
          if (!tab) return NaN
          tab.classList.add('tab-running')
          const close = tab.querySelector('button.rtab-close')
          const value = close ? Number(getComputedStyle(close).opacity) : NaN
          tab.classList.remove('tab-running')
          return value
        }, `${HEAD_TABS} [role=tab]:nth-child(${idleIndex + 1})`)
        const runningOk = near(runningOpacity, 1)

        const noKeys = resultItems.filter((item) => item.close).every((item) => !/ctrl\s*\+\s*w/i.test(`${item.close.title} ${item.close.ariaLabel}`))

        // Ctrl+W 只在关闭钮存在时探；页面被浏览器关掉说明键位真被占用（产品不应绑定）。
        const beforeCount = await page.locator(`${HEAD_TABS} [role=tab]`).count()
        let afterCount = beforeCount
        try {
          await page.keyboard.press('Control+w')
          afterCount = await page.locator(`${HEAD_TABS} [role=tab]`).count()
        } catch (error) {
          return { pass: false, actual: `按 Ctrl+W 后页面不可用（${error?.message ?? error}）——结果区不应占用该组合` }
        }
        await page.mouse.move(0, 0)

        return {
          pass: sizeOk && glyphOk && near(activeOpacity, 1) && near(defaultOpacity, 0) && hoveredOk && runningOk && noKeys && afterCount === beforeCount,
          actual: `尺寸=${resultItems.filter((item) => item.close).map((item) => `${round(item.close.w)}×${round(item.close.h)}`).join(',')}（期望 ${design.closeSize}） 激活=${activeOpacity} 默认=${defaultOpacity} hover=${hoverOpacity} running=${runningOpacity} 无键位=${noKeys} Ctrl+W 前后页签=${beforeCount}→${afterCount}`,
        }
      },
    },
  ]

  return runModule('m06', {
    regions: REGIONS,
    viewports: VIEWPORTS,
    theme: THEMES,
    fixture: FIXTURE,
    checks,
    // 变异取证未跑；每条做完「改坏→红→还原→复绿」后从这里删 id。
    unverifiedByMutation: checks.map((check) => check.id),
  })
}

run().catch((error) => {
  console.error('[m06] 运行失败：', error?.stack || error)
  process.exitCode = 1
})
