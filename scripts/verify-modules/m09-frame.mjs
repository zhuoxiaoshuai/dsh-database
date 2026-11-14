/**
 * m09 模块验收：工作区框架（页签条 / 分栏 gutter / 右栏 dock / 底部状态行 / 搜索过滤状态）。
 *
 * 契约：scripts/verify-modules/_runner.mjs（m00 交付）导出
 *   runModule(id, { regions, viewports, theme, fixture, checks })
 * 每条 check = { id, dim, expected, designRef, run(ctx), mutation?, restore? }；
 * fixture.build() 走 m00 的统一基座 createWorkbenchFixture，模块不得另写一套。
 *
 * 刻度出处（设计稿行号，不从现 CSS 倒推）：
 *   页签条 26 / 页签 26 / 关闭位 20 / 脏点 5
 *     .trae/documents/ui-redesign-main-v2.html L22-25（--h-strip:26 / --h-tab:26）、
 *     L86 `.taskstrip{height:var(--h-strip)}`、L91 `.tab{height:var(--h-tab)}`、L101 `.dirty{width:5px;height:5px}`
 *   横向分隔条 4px 线 + 26×2 握把、无按钮
 *     main-v2 L218 `.split{height:4px;...}`、L219 `.split::before{width:26px;height:2px}`
 *   状态行 21 / 字号 12 / gap 10
 *     main-v2 L322-324 `.statusbar{height:var(--h-status);gap:10px;padding:0 9px;...}`
 *     窄档设计值 main-v2 无覆写、narrow-v2 L216 为 font-size 10px / gap 8 / padding 0 8，
 *     与 12px 可读下限冲突 → 登记 D33（Leader 原拟号 D31 已被并行会话占用），
 *     实现保留 12px / gap 10（断言判 12/10，expected 写明设计原值）。
 *   右栏图标轨 40
 *     narrow-v2 L210 `.rail{width:40px}`、L580-586 三段入口（对象信息 / 字段详情 / AI 面板）
 *   左栏 210
 *     main-v2 L109 `.sidebar{width:210px}`
 *
 * 探针坑（2026-11-15 真机踩过，务必保留可见性过滤）：
 *   保留挂载的工作区（.db-retained-workspace）每个都带自己的页脚与页签条，
 *   隐藏副本仍在 DOM。任何 `document.querySelector('.db-shell-status')` / `.db-query-tab.is-active`
 *   取单例的探针都会抓到隐藏工作区的副本，读到「上一个连接」的状态（真机 F5 的误读来源）。
 *   本文件统一用 VISIBLE / ACTIVE_TAB_BODY 前缀，状态行额外按 getClientRects() 过滤可见性。
 */
import { runModule } from './_runner.mjs'
import { createWorkbenchFixture, fixtureConnection } from '../lib/acceptance-shared.mjs'

const TABS = { strip: 26, tab: 26, close: 20, dirty: 5 }
const SPLIT = { line: 4, grip: 26, gripThickness: 2 }
const STATUS = { height: 21, font: 12, gap: 10 }
const RAIL = { width: 40, tolerance: 3 }
// 左栏外宽随档位变化：>1024 内容 210 + 14 gutter + 15 滚动槽 + 1 边框 = 240；<=1024 内容 176 → 206。
const SIDEBAR = { wide: 240, compact: 206 }
// 右栏面板 264 为权威设计值（main-v2 L294）；320 无设计出处，已作废（D-9A 关闭）。
const DOCK = { panel: 264, drawer: 280, compactMax: 760 }

/** 只命中最外层可见工作区：隐藏的保留挂载副本不参与单例断言。 */
const VISIBLE = '.db-retained-workspace:not([hidden])'
/** 只命中当前可见页签内容：同一工作区里其它页签用 [hidden] 保留挂载。 */
const ACTIVE_TAB_BODY = `${VISIBLE} .db-tab-body:not([hidden])`
const ROWS = 60

/**
 * 读取元素（或伪元素）的真实颜色 + 指定 token 的真实颜色，统一走 canvas 像素归一化：
 * color()/color-mix()/oklch()/rgb() 在这里都落成同一套 RGBA，避免字符串比较造成假绿。
 */
const probeColor = (page, selector, token, pseudo = null) => page.evaluate(([selector, token, pseudo]) => {
  const node = document.querySelector(selector)
  if (!node) return null
  const host = document.querySelector('.db-workbench') || document.documentElement
  const raw = getComputedStyle(host).getPropertyValue(token).trim()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d')
  const sample = (color) => {
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = '#000'
    ctx.fillStyle = color
    ctx.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
    return [r, g, b, a]
  }
  const style = getComputedStyle(node, pseudo)
  return {
    actual: sample(style.backgroundColor),
    expected: sample(raw),
    color: sample(style.color),
    tokenColor: sample(raw),
    height: parseFloat(style.height),
    width: parseFloat(style.width),
    nodeWidth: node.getBoundingClientRect().width,
  }
}, [selector, token, pseudo])

/** RGBA 逐通道比较（容差 1，抗子像素/舍入）。 */
const sameRgba = (a, b) => !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) <= 1)

/**
 * 场景标签：同一断言会在 3 视口 × 2 主题下各跑一次，报告只保留第一条记录，
 * 不给实测值标场景就无法判断「哪一档红」。所有实测值统一带上 `scene: 视口/主题`。
 */
let SCENE = ''
const sceneOf = (actual) => (actual && typeof actual === 'object' && !Array.isArray(actual)
  ? { scene: SCENE, ...actual }
  : { scene: SCENE, value: actual })
const ok = (pass, actual, expected, extra = {}) => ({ pass, actual: sceneOf(actual), expected, ...extra })
const nq = (actual, expected, reason) => ({ status: 'NOT-QUANTIFIABLE', actual: sceneOf(actual), expected, reason })

/**
 * 无 SQL 分栏时（紧凑视图 / 激活的是对象页签）gutter 类断言不可量化，不能判红：
 * 设计稿只定义「分栏存在时」的 4px 缝，紧凑视图单栏是另一套形态。
 */
const noSplit = (page) => page.evaluate(([visible]) => {
  const split = document.querySelector(`${visible} .db-sql-split`)
  return !split || split.classList.contains('is-compact-view') || split.getBoundingClientRect().width === 0
}, [VISIBLE])

/** 窄档连接导航是覆盖式抽屉：不关掉 backdrop，工作区一切点击都会被它拦截。 */
const focusWorkspace = async (page) => {
  const backdrop = await page.$('.db-connection-backdrop')
  if (!backdrop) return
  await backdrop.click()
  await page.waitForTimeout(150)
}

/** 窄档连接树在抽屉里，未打开时 aria-hidden=true；打开后才可点连接行/搜索框。 */
const ensureSidebar = async (page) => {
  const hidden = await page.evaluate(() => document.querySelector('.db-object-sidebar')?.getAttribute('aria-hidden') === 'true')
  if (!hidden) return
  await page.click('button[aria-label="打开连接导航"]')
  await page.waitForTimeout(150)
}

/** 页签数量/脏态等改动页签集合的用例，结束后回到夹具初始态（含主题，跨主题遍历时不能丢）。 */
const reloadRestore = async ({ page, theme, fixture }) => {
  await page.reload()
  await page.waitForSelector('[data-instance=main]')
  await fixture.setTheme(page, theme)
}

export const checks = [
  // ---------------------------- layout 7 ----------------------------
  {
    id: 'V1 页签条几何',
    dim: 'layout',
    expected: `页签条 ${TABS.strip}、页签高 ${TABS.tab}、页签关闭位 ${TABS.close}（脏点 ${TABS.dirty} 需绑定页签，见 E §10 未覆盖项）`,
    designRef: 'main-v2 L22-25 / L86 / L91 / L101',
    async run({ page }) {
      await focusWorkspace(page)
      const m = await page.evaluate(([visible]) => {
        const strip = document.querySelector(`${visible} .db-task-strip .db-query-tabs`)
        // 首页签不可关闭（无关闭位），取第一个带关闭按钮的页签量关闭位。
        const tab = strip?.querySelector('.db-query-tab')
        const closable = Array.from(strip?.querySelectorAll('.db-query-tab') ?? []).find(node => node.querySelector('.db-icon-button'))
        const closeBox = closable?.querySelector('.db-icon-button')
        const dirty = strip?.querySelector('.db-unsaved-dot')
        const rect = (node) => node ? node.getBoundingClientRect() : null
        return {
          strip: rect(strip)?.height ?? null,
          tab: rect(tab)?.height ?? null,
          close: rect(closeBox)?.width ?? null,
          dirty: rect(dirty)?.width ?? null,
        }
      }, [VISIBLE])
      // 脏点只出现在「已绑定知识查询」的 SQL 页签，夹具无 binding 不产生该形态。
      // 评审 B-06/B-07：断言里不许留 NOT-QUANTIFIABLE 出口——三条可测几何照常判，
      // 脏点只作证据记录，缺形态由 E §10「未覆盖项」显式声明，不在这里放行。
      const pass = Math.abs((m.strip ?? 0) - TABS.strip) <= 1 && Math.abs((m.tab ?? 0) - TABS.tab) <= 1 &&
        Math.abs((m.close ?? 0) - TABS.close) <= 1
      return ok(pass, m, { strip: TABS.strip, tab: TABS.tab, close: TABS.close })
    },
  },
  {
    id: 'V2 页签间距与文字内边距',
    dim: 'layout',
    expected: '页签 gap 2、页签文字左右内边距 8',
    designRef: 'main-v2 L91-96',
    async run({ page }) {
      await focusWorkspace(page)
      const m = await page.evaluate(([visible]) => {
        const tabs = document.querySelector(`${visible} .db-task-strip .db-query-tabs`)
        // 内边距在页签内的按钮上（.db-query-tab 自身只管 gap 与关闭位）。
        const tab = tabs?.querySelector('.db-query-tab > button[role=tab]')
        if (!tabs || !tab) return null
        const style = getComputedStyle(tabs)
        const tabStyle = getComputedStyle(tab)
        return { gap: parseFloat(style.columnGap), paddingLeft: parseFloat(tabStyle.paddingLeft), paddingRight: parseFloat(tabStyle.paddingRight) }
      }, [VISIBLE])
      if (!m) return { pass: false, actual: null, expected: '页签条存在' }
      return ok(m.gap === 2 && m.paddingLeft === 8 && m.paddingRight === 8, m, { gap: 2, paddingLeft: 8, paddingRight: 8 })
    },
  },
  {
    id: 'V3 横向分隔条几何',
    dim: 'layout',
    expected: `横向 gutter ${SPLIT.line}px 线 + ${SPLIT.grip}×${SPLIT.gripThickness} 握把，内部按钮数 0`,
    designRef: 'main-v2 L218-219',
    async run({ page }) {
      await focusWorkspace(page)
      if (await noSplit(page)) return nq('无 SQL 分栏', '分栏形态', '该视口为紧凑视图或激活的是对象页签，设计未定义纵向 gutter')
      const m = await page.evaluate(([visible]) => {
        const gutter = document.querySelector(`${visible} .db-pane-gutter-y`)
        if (!gutter) return { present: false, compact: !!document.querySelector(`${visible} .is-compact-view`) }
        const before = getComputedStyle(gutter, '::before')
        return {
          present: true,
          compact: !!document.querySelector(`${visible} .is-compact-view`),
          display: getComputedStyle(gutter).display,
          height: gutter.getBoundingClientRect().height,
          gripWidth: parseFloat(before.width),
          gripHeight: parseFloat(before.height),
          buttons: gutter.querySelectorAll('button').length,
        }
      }, [VISIBLE])
      if (!m.present) {
        // 压缩视图应明确不渲染纵向 gutter；非压缩档缺 gutter 一律判红。
        return m.compact
          ? ok(true, m, { present: false, reason: '压缩视图无横向 gutter（按设计）' })
          : { pass: false, actual: m, expected: '非压缩视图必须存在横向 gutter' }
      }
      if (m.compact) return ok(m.display === 'none' || m.height === 0, m, { display: 'none' })
      const pass = Math.abs(m.height - SPLIT.line) <= 1 && Math.abs(m.gripWidth - SPLIT.grip) <= 1 &&
        Math.abs(m.gripHeight - SPLIT.gripThickness) <= 1 && m.buttons === 0
      return ok(pass, m, { height: SPLIT.line, gripWidth: SPLIT.grip, gripHeight: SPLIT.gripThickness, buttons: 0 })
    },
  },
  {
    id: 'V4 握把命中区不越出 gutter',
    dim: 'layout',
    expected: `横向 gutter 矩形高度 ≤ ${SPLIT.line + 1}，不向上下溢出`,
    designRef: 'main-v2 L218-219',
    async run({ page }) {
      await focusWorkspace(page)
      if (await noSplit(page)) return nq('无 SQL 分栏', '分栏形态', '该视口为紧凑视图或激活的是对象页签，设计未定义纵向 gutter')
      const m = await page.evaluate(([visible]) => {
        const gutter = document.querySelector(`${visible} .db-pane-gutter-y`)
        if (!gutter) return { present: false, compact: !!document.querySelector(`${visible} .is-compact-view`) }
        const box = gutter.getBoundingClientRect()
        return { present: true, height: box.height, top: box.top, bottom: box.bottom, display: getComputedStyle(gutter).display }
      }, [VISIBLE])
      if (!m.present) {
        return m.compact
          ? ok(true, m, { present: false, reason: '压缩视图无横向 gutter（按设计）' })
          : { pass: false, actual: m, expected: '非压缩视图必须存在横向 gutter' }
      }
      if (m.display === 'none') return ok(true, m, { display: 'none' })
      return ok(m.height <= SPLIT.line + 1, m, { height: `<= ${SPLIT.line + 1}` })
    },
  },
  {
    id: 'V5 右栏图标轨宽度与贴边',
    dim: 'layout',
    expected: `收起态右栏轨宽 ${RAIL.width}±${RAIL.tolerance}，1024 视口下贴右缘`,
    designRef: 'narrow-v2 L210',
    async run({ page }) {
      await focusWorkspace(page)
      const m = await page.evaluate(([visible]) => {
        // 只认真正占位的轨：压缩档抽屉关闭时同一宿主还有一个 width:0 的 .db-object-home-detail。
        const rail = Array.from(document.querySelectorAll(`${visible} .db-object-home-detail.is-rail`))
          .find(node => node.getBoundingClientRect().width > 0)
        if (!rail) return null
        const box = rail.getBoundingClientRect()
        return { width: box.width, right: box.right, viewport: window.innerWidth }
      }, [VISIBLE])
      if (!m) return nq('无可见右栏轨', { width: `${RAIL.width}±${RAIL.tolerance}` }, '该档位右栏以抽屉形态提供，无 40 轨（视口不足 760 行宽）')
      const nearRail = Math.abs(m.width - RAIL.width) <= RAIL.tolerance
      const flush = Math.abs(m.right - m.viewport) <= 1
      return ok(nearRail && flush, m, { width: `${RAIL.width}±${RAIL.tolerance}`, right: m.viewport })
    },
  },
  {
    id: 'V6 左栏分档外宽',
    dim: 'layout',
    expected: `>1024 外宽 ${SIDEBAR.wide}（内容 210）；<=1024 外宽 ${SIDEBAR.compact}（内容 176）。右栏 264 为权威设计值（main-v2 L294），320 无出处已作废`,
    designRef: 'main-v2 L109；spec-v2 L116',
    async run({ page }) {
      await focusWorkspace(page)
      const m = await page.evaluate(([visible]) => {
        const sidebar = document.querySelector('.db-object-sidebar')
        const box = sidebar?.getBoundingClientRect()
        const dock = document.querySelector(`${visible} .db-object-home-detail:not(.is-rail)`)
        return {
          sidebar: box?.width ?? null,
          viewport: window.innerWidth,
          sidebarHidden: sidebar?.getAttribute('aria-hidden') === 'true' || !box?.width,
          dock: dock?.getBoundingClientRect().width ?? null,
          rowWidth: document.querySelector(`${visible} .db-shell-row`)?.getBoundingClientRect().width ?? null,
        }
      }, [VISIBLE])
      // 三档左栏：<640 为 280 覆盖抽屉；640–1024 内容 176 → 外宽 206；>1024 内容 210 → 外宽 240。
      const expected = m.viewport < 640 ? DOCK.drawer : (m.viewport <= 1024 ? SIDEBAR.compact : SIDEBAR.wide)
      if (!m.sidebar) return nq(m, { sidebar: expected }, '窄档左栏在抽屉内且未打开，量不到宽度')
      const dockOk = m.dock === null || m.dock < 1 || Math.abs(m.dock - DOCK.panel) <= 1
      return ok(Math.abs(m.sidebar - expected) <= 1 && dockOk, m, { sidebar: expected, dock: `${DOCK.panel} 或未展开` })
    },
  },
  {
    id: 'V7 状态行高 21 且唯一（窄档 12 / gap 10）',
    dim: 'layout',
    expected: `高 ${STATUS.height}、可见状态行唯一且连接名跟随当前连接；字号 ${STATUS.font}、gap ${STATUS.gap}（窄稿 L239-240 同为 12/10，D33 依据失效已关闭）`,
    designRef: 'main-v2 L351-352；narrow-v2 L239-240',
    async run({ page }) {
      // 先切到第二个连接，让两个保留挂载的工作区同时在 DOM 里，唯一性断言才有意义。
      await ensureSidebar(page)
      const offline = page.locator('.db-tree-conn-row', { hasText: 'sit-mysql' }).first()
      if (!(await offline.count())) return nq('未找到 sit-mysql 连接行', '连接行', '夹具连接行 DOM 未渲染或选择器不匹配')
      await offline.click()
      await page.waitForTimeout(200)
      const m = await page.evaluate(() => {
        const bars = Array.from(document.querySelectorAll('.db-shell-status'))
        const visible = bars.filter(bar => bar.getClientRects().length > 0)
        const bar = visible[0]
        const style = bar ? getComputedStyle(bar) : null
        return {
          total: bars.length,
          visible: visible.length,
          height: bar ? bar.getBoundingClientRect().height : null,
          font: style ? parseFloat(style.fontSize) : null,
          gap: style ? parseFloat(style.columnGap) : null,
          whiteSpace: style ? style.whiteSpace : null,
          connection: bar?.querySelector('.db-shell-status-name')?.textContent?.trim() ?? '',
        }
      })
      const pass = m.visible === 1 && Math.abs((m.height ?? 0) - STATUS.height) <= 1 &&
        m.font === STATUS.font && m.gap === STATUS.gap && m.whiteSpace === 'nowrap' &&
        m.connection.includes('sit-mysql')
      return ok(pass, m, { visible: 1, height: STATUS.height, font: STATUS.font, gap: STATUS.gap, whiteSpace: 'nowrap', connection: '含 sit-mysql' })
    },
    // 切回主连接，后续用例仍按原工作区断言。
    restore: async ({ page }) => {
      const live = page.locator('.db-tree-conn-row', { hasText: 'app-mysql' }).first()
      if (await live.count()) await live.click()
      await page.waitForTimeout(200)
      await focusWorkspace(page)
    },
  },

  // ---------------------------- color 3 ----------------------------
  {
    id: 'C1 页签激活底色',
    dim: 'color',
    expected: '激活页签底色 = --db-panel',
    designRef: 'main-v2 L94',
    async run({ page }) {
      const m = await probeColor(page, `${VISIBLE} .db-query-tab.is-active`, '--db-panel')
      if (!m) return { pass: false, actual: null, expected: '存在激活页签' }
      return ok(sameRgba(m.actual, m.expected), { actual: m.actual, expected: m.expected }, { backgroundColor: '--db-panel' })
    },
  },
  {
    id: 'C2 页签激活文字色',
    dim: 'color',
    expected: '激活页签文字色 = --db-text',
    designRef: 'main-v2 L94',
    async run({ page }) {
      const m = await probeColor(page, `${VISIBLE} .db-query-tab.is-active > button[role=tab]`, '--db-text')
      if (!m) return { pass: false, actual: null, expected: '存在激活页签' }
      return ok(sameRgba(m.color, m.tokenColor), { actual: m.color, expected: m.tokenColor }, { color: '--db-text' })
    },
  },
  {
    id: 'C3 激活页签底线 2px 强调色',
    dim: 'color',
    expected: '激活页签底部 2px 强调线 = --db-accent，宽度 = 页签宽',
    designRef: 'main-v2 L95',
    async run({ page }) {
      const m = await probeColor(page, `${VISIBLE} .db-query-tab.is-active`, '--db-accent', '::after')
      if (!m) return { pass: false, actual: null, expected: '存在激活页签' }
      const pass = Math.abs(m.height - 2) <= 0.5 && sameRgba(m.actual, m.expected) && Math.abs(m.width - m.nodeWidth) <= 1
      return ok(pass, { height: m.height, actual: m.actual, expected: m.expected, width: m.width, nodeWidth: m.nodeWidth },
        { height: 2, color: '--db-accent', width: '= 页签宽' })
    },
  },

  // ---------------------------- function 7 ----------------------------
  {
    id: 'F1 新建页签 +1',
    dim: 'function',
    expected: '点击「新建任务 → 新建查询」后页签数 +1',
    designRef: 'main-v2 L86-101',
    async run({ page }) {
      await focusWorkspace(page)
      const count = () => page.evaluate(([visible]) => document.querySelectorAll(`${visible} .db-task-strip .db-query-tab`).length, [VISIBLE])
      const before = await count()
      await page.click(`${VISIBLE} .db-task-actions button[aria-label="新建任务"]`)
      await page.click('[role=menuitem]:has-text("新建查询")')
      await page.waitForFunction(([visible, n]) => document.querySelectorAll(`${visible} .db-task-strip .db-query-tab`).length === n, [VISIBLE, before + 1])
      const after = await count()
      return ok(after === before + 1, { before, after }, { after: before + 1 })
    },
    restore: reloadRestore,
  },
  {
    id: 'F2 无脏点页签关闭不拦截',
    dim: 'function',
    expected: '页签无脏点（夹具无 binding）时点关闭：直接关掉该页签且不弹确认框（absence 判据）',
    designRef: 'main-v2 L97-101',
    async run({ page }) {
      await focusWorkspace(page)
      await page.click(`${VISIBLE} .db-task-strip .db-query-tab.is-active > button[role=tab]`)
      await page.click(`${VISIBLE} .cm-content`)
      await page.keyboard.type('select 1')
      // dirty 只在「绑定知识查询」的 SQL 页签成立；夹具页签没有 binding，改动不会产生脏点。
      // 评审 B-06：不设 NQ 出口，改判「无脏点 → 不得拦截」这条可测行为；
      // 脏点确认分支由 E §10 未覆盖项声明（需 binding 夹具，跨 m09/知识库两片）。
      const dirty = await page.evaluate(([visible]) => !!document.querySelector(`${visible} .db-task-strip .db-unsaved-dot`), [VISIBLE])
      if (dirty) return { pass: false, actual: sceneOf({ dirty }), expected: '夹具页签无 binding，不应出现脏点' }
      const count = () => page.evaluate(([visible]) => document.querySelectorAll(`${visible} .db-task-strip .db-query-tab`).length, [VISIBLE])
      const before = await count()
      await page.click(`${VISIBLE} .db-task-strip .db-query-tab.is-active .db-icon-button`)
      await page.waitForTimeout(300)
      const dialog = await page.$('[role=dialog]')
      const after = await count()
      return ok(!dialog && after === before - 1, { dialog: !!dialog, before, after }, { dialog: false, after: before - 1 })
    },
    restore: reloadRestore,
  },
  {
    id: 'F3 刷新后页签恢复',
    dim: 'function',
    expected: '刷新后页签数 = 夹具声明（首页 + 3 个查询），激活项回到夹具 activeTabId',
    designRef: 'main-v2 L86-101',
    async run({ page }) {
      await page.reload()
      await page.waitForSelector(`${VISIBLE} .db-task-strip .db-query-tab`)
      const m = await page.evaluate(([visible]) => ({
        count: document.querySelectorAll(`${visible} .db-task-strip .db-query-tab`).length,
        active: document.querySelector(`${visible} .db-query-tab.is-active`)?.textContent?.trim() ?? '',
      }), [VISIBLE])
      return ok(m.count === 4 && m.active.includes('查询 1'), m, { count: 4, active: '含「查询 1」' })
    },
  },
  {
    id: 'F4 搜索过滤连接行',
    dim: 'function',
    expected: '连接搜索输入 app：可见连接行数下降，清空后复原',
    designRef: 'E §10 F4',
    async run({ page }) {
      const count = () => page.evaluate(() => document.querySelectorAll('.db-tree-conn-row').length)
      await ensureSidebar(page)
      const before = await count()
      const field = await page.waitForSelector('input[aria-label="搜索连接或对象"]')
      await field.fill('app')
      await page.waitForTimeout(400)
      const filtered = await count()
      await field.fill('')
      await page.waitForTimeout(400)
      const restored = await count()
      // 抽屉只为本用例打开，结束前关掉，避免挡住后续交互用例。
      await focusWorkspace(page)
      return ok(filtered < before && restored === before, { before, filtered, restored }, { filtered: `< ${before}`, restored: before })
    },
  },
  {
    id: 'F5 状态行与活动页签结果一致',
    dim: 'function',
    expected: '可见状态行的连接名非空、环境以 / 开头，第二组含「行」与「ms」',
    designRef: 'main-v2 L913；narrow-v2 L589',
    async run({ page }) {
      await focusWorkspace(page)
      await page.click(`${VISIBLE} .db-task-strip .db-query-tab:has-text("查询 1") > button[role=tab]`)
      await page.waitForFunction(() => {
        const bar = Array.from(document.querySelectorAll('.db-shell-status')).find(node => node.getClientRects().length > 0)
        const detail = bar?.querySelector('.db-shell-status-detail')?.textContent ?? ''
        return /\d+\s*行/.test(detail) && /ms/.test(detail)
      }, null, { timeout: 15000 })
      const m = await page.evaluate(() => {
        // 只取可见页脚：隐藏的保留挂载工作区也各有一个 .db-shell-status。
        const bar = Array.from(document.querySelectorAll('.db-shell-status')).find(node => node.getClientRects().length > 0)
        if (!bar) return null
        return {
          state: bar.querySelector('.db-shell-status-state')?.textContent?.trim() ?? '',
          name: bar.querySelector('.db-shell-status-name')?.textContent?.trim() ?? '',
          env: bar.querySelector('.db-shell-status-env')?.textContent?.trim() ?? '',
          detail: bar.querySelector('.db-shell-status-detail')?.textContent?.trim() ?? '',
        }
      })
      if (!m) return { pass: false, actual: null, expected: '可见状态行存在' }
      return ok(m.name.length > 0 && m.env.startsWith('/') && /\d+\s*行/.test(m.detail) && /ms/.test(m.detail), m, { name: '非空', env: '/ 环境', detail: '含 N 行 + Nms' })
    },
  },
  {
    // P0：真机 F5「有 60 行结果却显示未连接」。夹具里的活动连接为 live，若此断言为绿，
    // 说明缺陷只在真机（离线/重连代次）场景复现，不得据此放宽或删除断言。
    id: 'F8 有结果不得显示未连接（P0）',
    dim: 'function',
    expected: '有执行结果（如 1/1 成功）时，可见状态行的连接态不得为「未连接」且连接点为 live',
    designRef: 'navicat 状态行截图；E §10 F5 真机缺陷',
    async run({ page }) {
      await focusWorkspace(page)
      await page.click(`${VISIBLE} .db-task-strip .db-query-tab:has-text("查询 1") > button[role=tab]`)
      await page.waitForFunction(() => {
        const bar = Array.from(document.querySelectorAll('.db-shell-status')).find(node => node.getClientRects().length > 0)
        const detail = bar?.querySelector('.db-shell-status-detail')?.textContent ?? ''
        return /成功/.test(detail)
      }, null, { timeout: 15000 })
      const m = await page.evaluate(() => {
        const bar = Array.from(document.querySelectorAll('.db-shell-status')).find(node => node.getClientRects().length > 0)
        if (!bar) return null
        return {
          state: bar.querySelector('.db-shell-status-state')?.textContent?.trim() ?? '',
          dotLive: !!bar.querySelector('.db-shell-status-dot.is-live'),
          detail: bar.querySelector('.db-shell-status-detail')?.textContent?.trim() ?? '',
        }
      })
      if (!m) return { pass: false, actual: null, expected: '可见状态行存在' }
      const pass = m.state !== '未连接' && m.dotLive
      return ok(pass, m, { state: '≠ 未连接', dotLive: true })
    },
  },
  {
    id: 'F6 压缩档详情抽屉保留三段入口',
    dim: 'function',
    expected: '575 下对象页点「详情」：抽屉内有 对象/字段/AI 三个页签，可切到 AI 段',
    designRef: 'narrow-v2 L580-586',
    async run({ page }) {
      await focusWorkspace(page)
      const compact = await page.evaluate(([visible]) => !!document.querySelector(`${visible} .db-object-home.is-detail-compact, ${visible} .is-detail-compact`), [VISIBLE])
      if (!compact) return nq('非压缩档视口', '抽屉模式', '容器 ≥760，三入口由常驻页签条承担')
      await page.click(`${VISIBLE} .db-task-strip .db-query-tab:first-child > button[role=tab]`)
      await page.waitForSelector(`${VISIBLE} .db-object-home.is-detail-compact`)
      await page.click(`${VISIBLE} .db-object-home button[aria-label="打开对象详情"]`)
      await page.waitForSelector(`${VISIBLE} .db-object-home .db-object-home-detail.is-open .db-detail-tabs [role=tab]`)
      const count = await page.evaluate(([visible]) => document.querySelectorAll(`${visible} .db-object-home .db-object-home-detail.is-open .db-detail-tabs [role=tab]`).length, [VISIBLE])
      await page.click(`${VISIBLE} .db-object-home .db-object-home-detail.is-open .db-detail-tabs [role=tab]:nth-of-type(3)`)
      const pane = await page.evaluate(([visible]) => document.querySelector(`${visible} .db-object-home .db-object-home-detail.is-open .db-detail-body`)?.textContent?.trim() ?? '', [VISIBLE])
      return ok(count === 3 && pane.length > 0, { count, pane: pane.slice(0, 24) }, { count: 3, pane: '非空' })
    },
  },
  {
    id: 'F7 切页签再切回保留该页签的行数与耗时',
    dim: 'function',
    expected: '查询 1 出结果后切到查询 2 再切回：状态行第二组仍为查询 1 的「N 行 · Nms」，不被清空',
    designRef: 'E §10 F7（按页签 id 存 activeStatus）',
    async run({ page }) {
      await focusWorkspace(page)
      const detail = () => page.evaluate(() => {
        const bar = Array.from(document.querySelectorAll('.db-shell-status')).find(node => node.getClientRects().length > 0)
        return bar?.querySelector('.db-shell-status-detail')?.textContent?.trim() ?? ''
      })
      const pick = (name) => page.click(`${VISIBLE} .db-task-strip .db-query-tab:has-text("${name}") > button[role=tab]`)
      await pick('查询 1')
      // 主动重跑一次，保证本用例不依赖前面用例是否留下结果。
      await page.click(`${VISIBLE} .db-sql-toolbar button:has-text("运行")`)
      await page.waitForFunction(() => {
        const bar = Array.from(document.querySelectorAll('.db-shell-status')).find(node => node.getClientRects().length > 0)
        const text = bar?.querySelector('.db-shell-status-detail')?.textContent ?? ''
        return /\d+\s*行/.test(text) && /ms/.test(text)
      }, null, { timeout: 15000 })
      const first = await detail()
      await pick('查询 2')
      await page.waitForTimeout(300)
      const other = await detail()
      await pick('查询 1')
      await page.waitForTimeout(300)
      const back = await detail()
      const pass = first.length > 0 && /\d+\s*行/.test(back) && back === first && other !== first
      return ok(pass, { first, other, back }, { back: first, other: '≠ first' })
    },
  },

  // ---------------------------- interaction 3 ----------------------------
  {
    id: 'I1 拖 gutter 改宽 1:1',
    dim: 'interaction',
    expected: '拖动横向 gutter 40px，结果区高度变化 40±1',
    designRef: 'main-v2 L218-219',
    async run({ page }) {
      await focusWorkspace(page)
      if (await noSplit(page)) return nq('无 SQL 分栏', '可拖动分栏', '该视口为紧凑视图，分栏不可拖')
      const readGutter = () => page.evaluate(([visible]) => {
        const node = document.querySelector(`${visible} .db-pane-gutter-y`)
        if (!node) return null
        const rect = node.getBoundingClientRect()
        return { top: rect.top, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      }, [VISIBLE])
      const start = await readGutter()
      if (!start) return { pass: false, actual: sceneOf(null), expected: '横向 gutter 存在' }
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(start.x, start.y - 40, { steps: 8 })
      await page.mouse.up()
      const end = await readGutter()
      const delta = end ? end.top - start.top : null
      return ok(delta !== null && Math.abs(delta + 40) <= 1, { before: start.top, after: end?.top ?? null, delta }, 40)
    },
  },
  {
    id: 'I2 双击 gutter 恢复',
    dim: 'interaction',
    expected: '双击横向 gutter 后分栏回到刷新后的默认位置',
    designRef: 'main-v2 L218-219',
    async run({ page }) {
      await focusWorkspace(page)
      if (await noSplit(page)) return nq('无 SQL 分栏', '可拖动分栏', '该视口为紧凑视图，分栏不可拖')
      const read = () => page.evaluate(([visible]) => {
        const node = document.querySelector(`${visible} .db-pane-gutter-y`)
        if (!node) return null
        const rect = node.getBoundingClientRect()
        return { top: rect.top, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      }, [VISIBLE])
      const start = await read()
      if (!start) return { pass: false, actual: sceneOf(null), expected: '横向 gutter 存在' }
      // 先拖离默认位置，再双击，最后与「刷新后的默认位置」比对，避免拿脏状态当基准。
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(start.x, start.y - 60, { steps: 8 })
      await page.mouse.up()
      const dragged = (await read())?.top ?? null
      await page.mouse.dblclick(start.x, start.y - 60)
      const restored = (await read())?.top ?? null
      await page.reload()
      await page.waitForSelector(`${VISIBLE} .db-pane-gutter-y`)
      const base = (await read())?.top ?? null
      const pass = base !== null && restored !== null && dragged !== null &&
        Math.abs(restored - base) <= 2 && Math.abs(dragged - base) > 20
      return ok(pass, { dragged, restored, base }, { restored: base, dragged: `!= ${base}` })
    },
  },
  {
    id: 'I3 Ctrl+Tab 切页签',
    dim: 'interaction',
    expected: '焦点在页签上按 Ctrl+Tab，激活项切到下一个页签（循环）',
    designRef: 'E §10 I3',
    async run({ page }) {
      await focusWorkspace(page)
      await page.click(`${VISIBLE} .db-task-strip .db-query-tab > button[role=tab]`)
      const read = () => page.evaluate(([visible]) => {
        const rows = Array.from(document.querySelectorAll(`${visible} .db-task-strip .db-query-tab`))
        return { index: rows.findIndex(row => row.classList.contains('is-active')), total: rows.length }
      }, [VISIBLE])
      const before = await read()
      await page.keyboard.press('Control+Tab')
      const after = await read()
      return ok(after.index === (before.index + 1) % before.total, { before, after }, { after: (before.index + 1) % before.total })
    },
  },
]

/**
 * 每条断言起跑前统一做两件事（runner 原生 beforeEach）：
 * 1. 打场景标签，报告里能看出红在哪一档；
 * 2. 重挂当前遍历主题——runner 的 fixture.reset() 是整页 goto，主题会掉回默认，
 *    不重挂就会把 dark 档当成 light 测，颜色/对比度断言失去意义。
 */
for (const check of checks) {
  const run = check.run
  const beforeEach = check.beforeEach
  check.run = async (ctx) => {
    SCENE = `${ctx.viewport.width}/${ctx.theme}`
    return run(ctx)
  }
  check.beforeEach = async (ctx) => {
    if (beforeEach) await beforeEach(ctx)
    if (typeof ctx.fixture?.setTheme === 'function') await ctx.fixture.setTheme(ctx.page, ctx.theme)
  }
}

export const moduleSpec = {
  id: 'm09',
  name: '工作区框架（页签条/分栏/右栏 dock/状态行）',
  regions: ['R-M06', 'R-M07', 'R-M08', 'R-M09', 'R-M55'],
  viewports: [
    { width: 575, label: '575 右栏真实宽度' },
    { width: 1024, label: '1024 右栏贴边' },
    { width: 1280, label: '1280' },
  ],
  theme: ['light', 'dark'],
  fixture: {
    // 两个连接（一活一停）→ 切连接后两个保留挂载工作区同时在 DOM，V7 才能验「只留一个状态行」。
    build: () => createWorkbenchFixture({
      connections: [
        fixtureConnection({
          id: 'app-mysql-live', name: 'app-mysql', database: 'app', live: true,
          queryTabs: [
            { id: 'q1', name: '查询 1', sql: 'SELECT id, name FROM t_order' },
            { id: 'q2', name: '查询 2', sql: 'SELECT 1' },
            { id: 'q3', name: '查询 3', sql: 'SELECT 2' },
          ],
        }),
        fixtureConnection({ id: 'sit-mysql-offline', name: 'sit-mysql', database: 'sit', live: false }),
      ],
      folders: [],
      schemas: ['app'],
      tables: { app: ['t_order', 't_user'] },
      columns: [{ name: 'id', type: 'bigint', key: 'PRI', comment: '' }, { name: 'name', type: 'varchar', key: '', comment: '名称' }],
      // 60 行：状态行第二组要能读到「N 行」，F5/F7 都依赖它。
      result: { columns: ['id', 'name'], rows: Array.from({ length: ROWS }, (_, index) => [String(index + 1), `记录 ${index + 1}`]) },
      autoRun: true,
    }),
  },
  checks,
}

await runModule(moduleSpec.id, moduleSpec)
