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
 *   右栏图标轨 40 / 面板 264
 *     main-v2 L582（`@media (max-width:1024px){.rail{width:40px}}`）、
 *     narrow-v2 L243-245（L243 注释「窄档 W4 常驻收起为 40px 图标轨」→ `.iconrail{width:40px}`）；
 *     面板 264 取 main-v2 L310 `.rail{width:264px}`（narrow-v2 全稿无 `.rail{`，原 L210 已作废）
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
import { UI } from '../lib/ui-contract.mjs'

// 刻度与左栏宽度取自 scripts/lib/ui-contract.mjs（唯一真源），不在本文件写死。
const TABS = UI.tabs
const SPLIT = { line: 4, grip: 26, gripThickness: 2 }
const STATUS = UI.status
const RAIL = { width: 40, tolerance: 3 }
// 左栏外宽随档位变化：内容宽 + 5 gutter + 15 滚动槽 + 1 边框。
const SIDEBAR = { wide: UI.sidebar.wide, compact: UI.sidebar.compact }
// 右栏面板 264 为权威设计值（main-v2 L310 `.rail{width:264px}`）；320 无设计出处，已作废（D-9A 关闭）。
const DOCK = { panel: 264, drawer: 280, compactMax: 760 }

/** 只命中最外层可见工作区：隐藏的保留挂载副本不参与单例断言。 */
const VISIBLE = '.db-retained-workspace:not([hidden])'
/**
 * 外层工作台页签条：SQL 查询页签已迁到 .db-shell-pane 的直接子节点。
 * 内层 .db-retained-workspace 里的 .db-task-strip 只保留 home/object/ai（源侧 keepTab 白名单），
 * 不应再用它验证查询页签的增删、激活、关闭与颜色。
 */
const OUTER_STRIP = '.db-shell .db-shell-pane > .db-task-strip'
const OUTER_TABS = `${OUTER_STRIP} .db-query-tabs`
const OUTER_TAB = `${OUTER_TABS} .db-query-tab`
/** 外层条跨连接混排，三个夹具连接都有名为「查询 1」的持久化页签：按 id 定位主连接，避免文案歧义。 */
const APP_QUERY = (id) => `${OUTER_TAB}[data-tab-id="app-mysql-live:${id}"]`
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
  // ---------------------------- layout 9 ----------------------------
  {
    id: 'V1 页签条几何',
    dim: 'layout',
    expected: `外层页签条 ${TABS.strip}、页签高 ${TABS.tab}、页签关闭位 ${TABS.close}（脏点 ${TABS.dirty} 需绑定页签，见 E §10 未覆盖项）`,
    designRef: 'main-v2 L22-25 / L86 / L91 / L101',
    async run({ page }) {
      await focusWorkspace(page)
      const m = await page.evaluate(([stripSelector]) => {
        // 页签条是外层 .db-task-strip（含左侧「＋新建任务」），页签行是其中的 .db-query-tabs：
        // 两个都要量——只量内层时，外层加高不会被任何断言发现（2026-11-15 变异取证抓到的假绿）。
        const strip = document.querySelector(stripSelector)
        const tabs = strip?.querySelector('.db-query-tabs')
        // 外层条只列 SQL 查询页签，全部可关闭，取第一个带关闭按钮的页签量关闭位。
        const tab = tabs?.querySelector('.db-query-tab')
        const closable = Array.from(tabs?.querySelectorAll('.db-query-tab') ?? []).find(node => node.querySelector('.db-icon-button'))
        const closeBox = closable?.querySelector('.db-icon-button')
        const dirty = tabs?.querySelector('.db-unsaved-dot')
        const rect = (node) => node ? node.getBoundingClientRect() : null
        return {
          strip: rect(strip)?.height ?? null,
          tabs: rect(tabs)?.height ?? null,
          tab: rect(tab)?.height ?? null,
          close: rect(closeBox)?.width ?? null,
          dirty: rect(dirty)?.width ?? null,
        }
      }, [OUTER_STRIP])
      // 脏点只出现在「已绑定知识查询」的 SQL 页签，夹具无 binding 不产生该形态。
      // 评审 B-06/B-07：断言里不许留 NOT-QUANTIFIABLE 出口——三条可测几何照常判，
      // 脏点只作证据记录，缺形态由 E §10「未覆盖项」显式声明，不在这里放行。
      const pass = Math.abs((m.strip ?? 0) - TABS.strip) <= 1 && Math.abs((m.tabs ?? 0) - TABS.strip) <= 1 &&
        Math.abs((m.tab ?? 0) - TABS.tab) <= 1 && Math.abs((m.close ?? 0) - TABS.close) <= 1
      return ok(pass, m, { strip: TABS.strip, tabs: TABS.strip, tab: TABS.tab, close: TABS.close })
    },
  },
  {
    id: 'V2 页签间距与文字内边距',
    dim: 'layout',
    expected: `页签 gap ${TABS.gap}、页签文字左右内边距 ${TABS.padX}（design/mockup-2026-12-10/workbench.html .etab{padding:0 10px}）`,
    designRef: 'design/mockup-2026-12-10/workbench.html#L73 .etab',
    async run({ page }) {
      await focusWorkspace(page)
      const m = await page.evaluate(([stripSelector]) => {
        // 页签条已上移到外层工作台条：内层在无详情页签时不渲染，必须量外层。
        const tabs = document.querySelector(`${stripSelector} .db-query-tabs`)
        // 内边距在页签内的按钮上（.db-query-tab 自身只管 gap 与关闭位）。
        const tab = tabs?.querySelector('.db-query-tab > button[role=tab]')
        if (!tabs || !tab) return null
        const style = getComputedStyle(tabs)
        const tabStyle = getComputedStyle(tab)
        return { gap: parseFloat(style.columnGap), paddingLeft: parseFloat(tabStyle.paddingLeft), paddingRight: parseFloat(tabStyle.paddingRight) }
      }, [OUTER_STRIP])
      if (!m) return { pass: false, actual: null, expected: '页签条存在' }
      return ok(m.gap === TABS.gap && m.paddingLeft === TABS.padX && m.paddingRight === TABS.padX, m, { gap: TABS.gap, paddingLeft: TABS.padX, paddingRight: TABS.padX })
    },
  },
  {
    id: 'V9 外层工作台页签条与外层关闭位',
    dim: 'layout',
    expected: `外层 .db-shell-pane > .db-task-strip 高 ${TABS.strip}、页签高 ${TABS.tab}；唯一「对象」页签不可关闭，其余 SQL 页签都有 ${TABS.close}px 关闭位（aria-label="关闭页签"）`,
    designRef: 'main-v2 L86-101（页签条/页签/关闭位）；workbench-shell.tsx L522（外层 WorkspaceTabs 承载对象页签 + sqlStrip）',
    async run({ page }) {
      await focusWorkspace(page)
      // 外层条是 .db-shell-pane 的直接子节点；内层条在 .db-retained-workspace 里，不会命中。
      const m = await page.evaluate(([visible]) => {
        const strip = document.querySelector('.db-shell .db-shell-pane > .db-task-strip')
        const tabs = strip?.querySelector('.db-query-tabs')
        const rows = Array.from(tabs?.querySelectorAll('.db-query-tab') ?? [])
        const listRow = rows.find(node => node.dataset.tabKind === 'objects')
        const sqlRows = rows.filter(node => node.dataset.tabKind === 'sql')
        const closeWidths = sqlRows.map(node => node.querySelector('.db-icon-button')?.getBoundingClientRect().width ?? null)
        return {
          visible: !!document.querySelector(visible),
          present: !!strip,
          strip: strip?.getBoundingClientRect().height ?? null,
          tabs: tabs?.getBoundingClientRect().height ?? null,
          tab: rows[0]?.getBoundingClientRect().height ?? null,
          count: rows.length,
          listCount: listRow ? 1 : 0,
          listClosable: !!listRow?.querySelector('.db-icon-button'),
          sqlCount: sqlRows.length,
          closeWidths,
        }
      }, [VISIBLE])
      const geometry = Math.abs((m.strip ?? 0) - TABS.strip) <= 1 && Math.abs((m.tabs ?? 0) - TABS.strip) <= 1 &&
        Math.abs((m.tab ?? 0) - TABS.tab) <= 1
      // 回归点：外层页签关闭按钮曾整体消失。对象页签是全局固定项，不可关闭；
      // 其余 SQL 页签必须逐个带 20px 关闭位，不能因为多了一条对象页签就放宽成「有就行」。
      const closable = m.listCount === 1 && !m.listClosable && m.sqlCount > 0 &&
        m.closeWidths.every(width => Math.abs((width ?? 0) - TABS.close) <= 1)
      return ok(m.present && geometry && closable, m, { strip: TABS.strip, tabs: TABS.strip, tab: TABS.tab, close: TABS.close, listCount: 1, sqlCloseWidths: `${m.sqlCount} × ${TABS.close}` })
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
    designRef: 'main-v2 L582（≤1024 档 .rail{width:40px}）；narrow-v2 L244（.iconrail{width:40px}）+ L243 注释「窄档 W4 常驻收起为 40px 图标轨」',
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
    expected: `>1024 外宽 ${SIDEBAR.wide}（内容 210）；<=1024 外宽 ${SIDEBAR.compact}（内容 176）。右栏 264 为权威设计值（main-v2 L310），320 无出处已作废`,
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
      // 「修复左树点击被吞与对象页签不可达」之后：点连接行不切 active，外层只有一条全局「对象」页签。
      // 必须点它让第二个连接成为可见 scope，状态行才有意义。
      await focusWorkspace(page)
      const otherHome = page.locator(`${OUTER_TAB}[data-tab-kind="objects"]`).first()
      await otherHome.waitFor({ state: 'visible', timeout: 4000 })
      await otherHome.locator('button[role=tab]').click({ timeout: 4000 })
      await page.waitForFunction(name => [...document.querySelectorAll('.db-shell-status-name')]
        .some(node => node.getClientRects().length > 0 && (node.textContent || '').trim() === name), 'sit-mysql', { timeout: 15000 })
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
      if (!(await live.count())) return
      await ensureSidebar(page)
      await live.click()
      await page.waitForTimeout(200)
      await focusWorkspace(page)
      // 点连接行不再切 active；点外层唯一的「对象」页签把主连接重新置为可见 scope。
      const liveHome = page.locator(`${OUTER_TAB}[data-tab-kind="objects"]`).first()
      if (await liveHome.count()) await liveHome.locator('button[role=tab]').click({ timeout: 4000 })
      await page.waitForTimeout(200)
      await focusWorkspace(page)
    },
  },

  {
    id: 'V8 右栏不挤压中栏（行宽守恒）',
    dim: 'layout',
    expected: '中栏宽 + 右栏（轨 / 面板）宽 = 行宽（±1），行无横向溢出；行高 = 中栏高（右栏不额外撑高）',
    designRef: '无设计依据（实现不变式：中栏 + 右栏 = 行宽）；旁引 main-v2 L310（面板 264）、main-v2 L582（≤1024 轨 40）',
    // 变异判法：把右栏轨改成 position:absolute 脱离 flex 流 → 中栏吃掉 40px，
    // 「中栏 + 右栏」= 行宽 + 40，V8 必红（只判上界 / 不求和都抓不到这种挤压）。
    async run({ page }) {
      await focusWorkspace(page)
      const m = await page.evaluate(([visible]) => {
        const row = document.querySelector(`${visible} .db-shell-row`)
        const panes = row?.querySelector(':scope > .db-shell-panes')
        if (!row || !panes) return null
        const rect = (node) => node.getBoundingClientRect()
        return {
          rowWidth: Math.round(rect(row).width),
          rowHeight: Math.round(rect(row).height),
          panesWidth: Math.round(rect(panes).width),
          panesHeight: Math.round(rect(panes).height),
          // 压缩档右栏是「0 宽抽屉 + 40 轨」两兄弟，只统计真正占位的。
          sides: [...row.children].filter(node => node !== panes)
            .map(node => ({ cls: String(node.className).slice(0, 32), width: Math.round(rect(node).width) })),
          overflowX: row.scrollWidth - row.clientWidth,
        }
      }, [VISIBLE])
      if (!m) return { pass: false, actual: sceneOf(null), expected: '可见 .db-shell-row / .db-shell-panes' }
      const sides = m.sides.filter(item => item.width > 0)
      const sideWidth = sides.reduce((sum, item) => sum + item.width, 0)
      const pass = sides.length >= 1 && Math.abs(m.panesWidth + sideWidth - m.rowWidth) <= 1 &&
        m.overflowX <= 1 && Math.abs(m.rowHeight - m.panesHeight) <= 1
      return ok(pass, { ...m, sideWidth }, { sideWidth: m.rowWidth - m.panesWidth, overflowX: '<= 1', rowHeight: m.panesHeight })
    },
  },

  // ---------------------------- color 3 ----------------------------
  {
    id: 'C1 页签激活底色',
    dim: 'color',
    expected: '激活页签底色 = --db-panel',
    designRef: 'main-v2 L94',
    async run({ page }) {
      await focusWorkspace(page)
      await page.click(`${APP_QUERY('q1')} > button[role=tab]`)
      const m = await probeColor(page, `${OUTER_TAB}.is-active`, '--db-panel')
      if (!m) return { pass: false, actual: null, expected: '存在外层激活页签' }
      return ok(sameRgba(m.actual, m.expected), { actual: m.actual, expected: m.expected }, { backgroundColor: '--db-panel' })
    },
  },
  {
    id: 'C2 页签激活文字色',
    dim: 'color',
    expected: '激活页签文字色 = --db-text',
    designRef: 'main-v2 L94',
    async run({ page }) {
      await focusWorkspace(page)
      await page.click(`${APP_QUERY('q1')} > button[role=tab]`)
      const m = await probeColor(page, `${OUTER_TAB}.is-active > button[role=tab]`, '--db-text')
      if (!m) return { pass: false, actual: null, expected: '存在外层激活页签' }
      return ok(sameRgba(m.color, m.tokenColor), { actual: m.color, expected: m.tokenColor }, { color: '--db-text' })
    },
  },
  {
    id: 'C3 激活页签底线 2px 强调色',
    dim: 'color',
    expected: '激活页签底部 2px 强调线 = --db-accent，宽度 = 页签宽（容 1px 右边框与压缩后的亚像素）',
    designRef: 'main-v2 L95',
    async run({ page }) {
      await focusWorkspace(page)
      await page.click(`${APP_QUERY('q1')} > button[role=tab]`)
      const m = await probeColor(page, `${OUTER_TAB}.is-active`, '--db-accent', '::after')
      if (!m) return { pass: false, actual: null, expected: '存在外层激活页签' }
      // after 定位在 padding box 上，天然比页签窄 1px（border-right）；压缩后页签宽度带亚像素，再留 0.5px 余量。
      const pass = Math.abs(m.height - 2) <= 0.5 && sameRgba(m.actual, m.expected) && Math.abs(m.width - m.nodeWidth) <= 1.5
      return ok(pass, { height: m.height, actual: m.actual, expected: m.expected, width: m.width, nodeWidth: m.nodeWidth },
        { height: 2, color: '--db-accent', width: '= 页签宽' })
    },
  },

  // ---------------------------- function 13 ----------------------------
  {
    id: 'F1 新建页签 +1',
    dim: 'function',
    expected: '点击「＋」后页签数 +1（入口只剩一个动作，点下去直接建查询，不再弹菜单）',
    designRef: 'main-v2 L86-101',
    async run({ page }) {
      await focusWorkspace(page)
      const count = () => page.evaluate(([selector]) => document.querySelectorAll(selector).length, [OUTER_TAB])
      const before = await count()
      await page.click(`${OUTER_STRIP} .db-task-actions button[aria-label="新建任务"]`)
      await page.waitForFunction(([selector, n]) => document.querySelectorAll(selector).length === n, [OUTER_TAB, before + 1])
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
      // 每步显式 4s 超时：默认 30s 点击等待会被 runner 的 20s 超时截断，
      // 报告里只剩「超时」两个字，定位不到是哪一步被挡。逐步短超时能把步骤名带进实测值。
      const step = {}
      const act = async (name, fn) => { step.name = name; try { return await fn() } catch (error) { step.error = String(error?.message ?? error).split('\n')[0].slice(0, 160); return null } }
      const clickedTab = await act('激活页签', () => page.click(`${OUTER_TAB}.is-active > button[role=tab]`, { timeout: 4000 }))
      const editor = clickedTab === null ? null : await act('聚焦编辑器', () => page.click(`${VISIBLE} .cm-content`, { timeout: 4000 }))
      // 编辑器不可聚焦时不硬等：仍然验证「无脏点 ⇒ 关闭不拦截」，但把未输入作为证据写进实测。
      if (editor !== null) await act('输入 SQL', () => page.keyboard.type('select 1', { delay: 15 }))
      // dirty 只在「绑定知识查询」的 SQL 页签成立；夹具页签没有 binding，改动不会产生脏点。
      // 评审 B-06：不设 NQ 出口，改判「无脏点 → 不得拦截」这条可测行为；
      // 脏点确认分支由 E §10 未覆盖项声明（需 binding 夹具，跨 m09/知识库两片）。
      const dirty = await page.evaluate(([selector]) => !!document.querySelector(selector), [`${OUTER_TAB} .db-unsaved-dot`])
      if (dirty) return { pass: false, actual: sceneOf({ ...step, dirty }), expected: '夹具页签无 binding，不应出现脏点' }
      const count = () => page.evaluate(([selector]) => document.querySelectorAll(selector).length, [OUTER_TAB])
      const before = await count()
      await act('点关闭', () => page.click(`${OUTER_TAB}.is-active .db-icon-button`, { timeout: 4000 }))
      await page.waitForTimeout(300)
      const dialog = await page.$('[role=dialog]')
      const after = await count()
      return ok(!step.error && !dialog && after === before - 1, { ...step, dialog: !!dialog, before, after }, { dialog: false, after: before - 1 })
    },
    restore: reloadRestore,
  },
  {
    id: 'F3 刷新后页签恢复',
    dim: 'function',
    expected: '刷新后页签数 = 全部持久化查询（5，跨连接常驻）+ 全局对象页签 + 当前连接 AI 页签；内层不再重复列表页签，激活项回到夹具 activeTabId',
    designRef: 'main-v2 L86-101',
    async run({ page }) {
      await page.reload()
      await page.waitForSelector(OUTER_TAB)
      const m = await page.evaluate(([outer, visible]) => ({
        count: document.querySelectorAll(outer).length,
        lists: document.querySelectorAll(`${outer}[data-tab-kind="objects"]`).length,
        innerLists: document.querySelectorAll(`${visible} .db-task-strip .db-query-tab[data-tab-kind="objects"]`).length,
        active: document.querySelector(`${outer}.is-active`)?.textContent?.trim() ?? '',
      }), [OUTER_TAB, VISIBLE])
      // 外层条只列当前浏览连接的页签：3 个本连接查询 + 全局对象 + 本连接 AI = 5。
      return ok(m.count === 7 && m.lists === 1 && m.innerLists === 0 && m.active.includes('查询 1'), m, { count: 7, lists: 1, innerLists: 0, active: '含「查询 1」' })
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
      await page.click(`${APP_QUERY('q1')} > button[role=tab]`)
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
    mutation: '状态行连接态恒为「未连接」（模拟 live 丢失）',
    mutate: {
      file: 'src/client/workspace/source/source-workspace.tsx',
      find: "connection.live ? '已连接' : '未连接'",
      replace: "'未连接'",
      description: '有结果时强制显示未连接 → F8 必须红',
    },
    async run({ page }) {
      await focusWorkspace(page)
      await page.click(`${APP_QUERY('q1')} > button[role=tab]`)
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
    expected: '575 下对象页点「详情」：抽屉内有 对象/字段/AI 三个页签，可切到 AI 段（对象页签在外层按 data-tab-kind=objects 定位）',
    designRef: 'narrow-v2 L580-586',
    async run({ page }) {
      await focusWorkspace(page)
      const compact = await page.evaluate(([visible]) => !!document.querySelector(`${visible} .db-object-home.is-detail-compact, ${visible} .is-detail-compact`), [VISIBLE])
      if (!compact) return nq('非压缩档视口', '抽屉模式', '容器 ≥760，三入口由常驻页签条承担')
      await page.click(`${OUTER_TAB}[data-tab-kind="objects"] > button[role=tab]`)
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
    expected: '查询 1 出结果后切到未执行的查询 2：状态行第二组不得出现「N 行 · Nms」（不得串用查询 1 的结果）；切回查询 1 仍为原「N 行 · Nms」',
    designRef: 'E §10 F7（按页签 id 存 activeStatus）',
    async run({ page }) {
      await focusWorkspace(page)
      const detail = () => page.evaluate(() => {
        const bar = Array.from(document.querySelectorAll('.db-shell-status')).find(node => node.getClientRects().length > 0)
        return bar?.querySelector('.db-shell-status-detail')?.textContent?.trim() ?? ''
      })
      const pick = (id) => page.click(`${APP_QUERY(id)} > button[role=tab]`)
      await pick('q1')
      // 主动重跑一次，保证本用例不依赖前面用例是否留下结果。
      await page.click(`${VISIBLE} .db-sql-toolbar button:has-text("运行")`)
      await page.waitForFunction(() => {
        const bar = Array.from(document.querySelectorAll('.db-shell-status')).find(node => node.getClientRects().length > 0)
        const text = bar?.querySelector('.db-shell-status-detail')?.textContent ?? ''
        return /\d+\s*行/.test(text) && /ms/.test(text)
      }, null, { timeout: 15000 })
      const first = await detail()
      await pick('q2')
      await page.waitForTimeout(300)
      const other = await detail()
      await pick('q1')
      await page.waitForTimeout(300)
      const back = await detail()
      // 只判 other !== first 是假绿（2026-11-15 变异取证抓到）：状态行第二组本身就带页签名，
      // 「查询 2」与「查询 1」天然不同，串台时 other 仍 ≠ first。真正能分辨「按 id 存」的判据是：
      // 未执行过的查询 2 不得凭空出现行数/耗时；切回查询 1 必须逐字复原。
      const otherHasStatus = /\d+\s*行/.test(other) || /ms/.test(other)
      const pass = first.length > 0 && /\d+\s*行/.test(first) && back === first && !otherHasStatus
      return ok(pass, { first, other, back, otherHasStatus }, { back: first, other: '不含行数/耗时（该页签未执行）' })
    },
  },

  {
    // 写/状态机：收起 → 恢复条 → 恢复。F2 只覆盖「无脏点不拦截」的 absence 一侧，
    // 脏点确认需要 binding 夹具（跨 m09/知识库两片），这里改判同属「结果是否真丢了」的恢复条链路。
    id: 'F9 收起结果出现恢复条并可恢复',
    dim: 'function',
    expected: `点「收起结果」后出现 24 高恢复条、提示「${ROWS} 行」，点恢复条后恢复条消失、结果区回到可见`,
    designRef: 'spec-v2 L541（收起后留 24px 恢复条）、spec-v2 L823（恢复条高 24、左右内边距 7、图标 11、整条点击热区）、main-v2 L1468（结果区 / 字段详情收起条 24，热区全宽）',
    // 变异判法：删掉 resultHint → 恢复条文本不含「60 行」，F9 必红；
    // 或让恢复条 onExpand 不调 setResultOpen(true) → 点了恢复条仍不消失，F9 必红。
    async run({ page }) {
      await focusWorkspace(page)
      await page.click(`${APP_QUERY('q1')} > button[role=tab]`)
      // 主动重跑，保证本用例不依赖前面用例是否留下结果。
      await page.click(`${VISIBLE} .db-sql-toolbar button:has-text("运行")`)
      await page.waitForSelector(`${ACTIVE_TAB_BODY} [aria-label="收起结果"]`, { timeout: 15000 })
      await page.click(`${ACTIVE_TAB_BODY} [aria-label="收起结果"]`)
      await page.waitForSelector(`${ACTIVE_TAB_BODY} .db-result-restore`, { timeout: 4000 })
      const collapsed = await page.evaluate(([visible]) => {
        const body = document.querySelector(`${visible} .db-tab-body:not([hidden])`)
        const strip = body?.querySelector('.db-result-restore')
        const result = body?.querySelector('.db-sql-result')
        return {
          strip: strip ? { height: Math.round(strip.getBoundingClientRect().height), text: strip.textContent.trim(), label: strip.getAttribute('aria-label') } : null,
          resultHeight: result ? Math.round(result.getBoundingClientRect().height) : 0,
        }
      }, [VISIBLE])
      await page.click(`${ACTIVE_TAB_BODY} .db-result-restore`)
      await page.waitForFunction(([visible]) => {
        const body = document.querySelector(`${visible} .db-tab-body:not([hidden])`)
        return !!body && !body.querySelector('.db-result-restore') && !!body.querySelector('.db-query-result-frame')
      }, [VISIBLE], { timeout: 5000 })
      const back = await page.evaluate(([visible]) => {
        const body = document.querySelector(`${visible} .db-tab-body:not([hidden])`)
        const result = body?.querySelector('.db-sql-result')
        return { strip: !!body?.querySelector('.db-result-restore'), resultHeight: result ? Math.round(result.getBoundingClientRect().height) : 0 }
      }, [VISIBLE])
      const pass = !!collapsed.strip && Math.abs(collapsed.strip.height - 24) <= 1 && collapsed.strip.label === '展开结果' &&
        collapsed.strip.text.includes(`${ROWS} 行`) && collapsed.resultHeight === 0 &&
        back.strip === false && back.resultHeight > 0
      return ok(pass, { collapsed, back }, { stripHeight: 24, label: '展开结果', hint: `${ROWS} 行`, result: '收起 0 → 恢复 >0' })
    },
    restore: reloadRestore,
  },
  {
    id: 'F10 结果收起后运行自动展开',
    dim: 'function',
    expected: '结果收起（恢复条在）时点「运行」，结果区自动展开、恢复条消失',
    designRef: 'execution-workbench.tsx L46-53（resultKey 变化 → setResultOpen(true)）；sql-workspace-tab.tsx L374',
    // 变异判法：删掉运行成功后那行 setResultOpen(true) → 运行完恢复条仍在，F10 必红。
    async run({ page }) {
      await focusWorkspace(page)
      await page.click(`${APP_QUERY('q1')} > button[role=tab]`)
      await page.click(`${VISIBLE} .db-sql-toolbar button:has-text("运行")`)
      await page.waitForSelector(`${ACTIVE_TAB_BODY} [aria-label="收起结果"]`, { timeout: 15000 })
      await page.click(`${ACTIVE_TAB_BODY} [aria-label="收起结果"]`)
      await page.waitForSelector(`${ACTIVE_TAB_BODY} .db-result-restore`, { timeout: 4000 })
      await page.click(`${VISIBLE} .db-sql-toolbar button:has-text("运行")`)
      await page.waitForFunction(([visible]) => {
        const body = document.querySelector(`${visible} .db-tab-body:not([hidden])`)
        return !!body && !body.querySelector('.db-result-restore')
      }, [VISIBLE], { timeout: 15000 })
      const m = await page.evaluate(([visible]) => {
        const body = document.querySelector(`${visible} .db-tab-body:not([hidden])`)
        return {
          strip: !!body?.querySelector('.db-result-restore'),
          resultHeight: Math.round(body?.querySelector('.db-sql-result')?.getBoundingClientRect().height ?? 0),
          collapseEntry: !!body?.querySelector('[aria-label="收起结果"]'),
        }
      }, [VISIBLE])
      return ok(m.strip === false && m.resultHeight > 0 && m.collapseEntry, m, { strip: false, resultHeight: '>0', collapseEntry: true })
    },
    restore: reloadRestore,
  },
  {
    // 写/状态机：全局对话框壳（-heading / -body / -footer 三段）+ Esc 关闭 + 焦点归还触发按钮。
    id: 'F11 对话框三段壳 + Esc 关闭 + 焦点归位',
    dim: 'function',
    expected: '点「新建连接」出 .db-dialog（heading / body / footer 三段均有宽高、role=dialog、aria-modal），Esc 只关闭最上层对话框（连接抽屉保持打开），关闭后焦点回到触发按钮',
    designRef: 'dialog-frame.tsx L16-19（三段壳 + role/aria-modal）；dialog.ts L37-61（Esc 关 + 焦点归还原位）；dialog.ts（全局模态栈：Esc 仅栈顶响应）',
    // 变异判法：把 DialogFrame 的 footer 段去掉 → 三段缺一，F11 必红；
    // 或删掉 useDialog 清理里的 destination.focus() → 焦点停在 body，F11 必红。
    async run({ page }) {
      await ensureSidebar(page)
      const trigger = 'button[aria-label="新建连接"]'
      // 窄档下抽屉是对话框的宿主：Esc 只关对话框，抽屉必须保持原状。
      const drawerBefore = await page.evaluate(() => document.querySelectorAll('.db-connection-backdrop').length)
      await page.click(trigger, { timeout: 5000 })
      await page.waitForSelector('.db-dialog', { timeout: 5000 })
      const opened = await page.evaluate(() => {
        const dialog = document.querySelector('.db-dialog')
        if (!dialog) return null
        const part = (cls) => {
          const node = dialog.querySelector(`.${cls}`)
          const box = node?.getBoundingClientRect()
          return node ? { width: Math.round(box.width), height: Math.round(box.height) } : null
        }
        return {
          role: dialog.getAttribute('role'),
          modal: dialog.getAttribute('aria-modal'),
          heading: part('db-dialog-heading'),
          body: part('db-dialog-body'),
          footer: part('db-dialog-footer'),
        }
      })
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.querySelector('.db-dialog'), null, { timeout: 4000 })
      const closed = await page.evaluate(() => ({
        dialog: !!document.querySelector('.db-dialog'),
        focusLabel: document.activeElement?.getAttribute?.('aria-label') ?? '',
        drawer: document.querySelectorAll('.db-connection-backdrop').length,
      }))
      const segments = opened && [opened.heading, opened.body, opened.footer]
        .every(part => part && part.width > 0 && part.height > 0)
      const pass = !!opened && opened.role === 'dialog' && opened.modal === 'true' && segments &&
        closed.dialog === false && closed.focusLabel === '新建连接' && closed.drawer === drawerBefore
      return ok(pass, { opened, closed, drawerBefore }, { role: 'dialog', modal: 'true', segments: 'heading/body/footer 宽高 > 0', focus: '新建连接', drawer: '保持打开' })
    },
    restore: reloadRestore,
  },
  {
    // 负向：无结果页签不得出现「N 行」（第二组只由 rows / elapsedMs 决定，见 workspace-bindings L469-476）。
    id: 'F12 无结果页签状态行不出现「N 行」',
    dim: 'function',
    expected: '新建查询（无结果）成为激活项后，可见状态行第二组非空且不含「N 行」、不含「Nms」；「＋」直接建页签，不弹菜单',
    designRef: 'workspace-bindings.tsx L469-476（只有 rows/elapsedMs 存在时才拼进第二组）',
    // 变异判法：把第二组改成恒拼 `${activeStatus.rows ?? 0} 行` → 空结果也出现「0 行」，F12 必红。
    async run({ page }) {
      await focusWorkspace(page)
      const count = () => page.evaluate(([selector]) => document.querySelectorAll(selector).length, [OUTER_TAB])
      const before = await count()
      await page.click(`${OUTER_STRIP} .db-task-actions button[aria-label="新建任务"]`)
      // 新建入口只剩一个动作：点下去必须直接建页签，不能再退回成菜单。
      const menu = await page.evaluate(() => Array.from(document.querySelectorAll('.db-operation-menu [role=menuitem]')).map(item => item.textContent.trim()))
      await page.waitForFunction(([selector, n]) => document.querySelectorAll(selector).length === n, [OUTER_TAB, before + 1], { timeout: 8000 })
      const m = await page.evaluate(([selector]) => {
        const rows = Array.from(document.querySelectorAll(selector))
        const bar = Array.from(document.querySelectorAll('.db-shell-status')).find(node => node.getClientRects().length > 0)
        return {
          count: rows.length,
          activeIndex: rows.findIndex(row => row.classList.contains('is-active')),
          detail: bar?.querySelector('.db-shell-status-detail')?.textContent?.trim() ?? '',
          bar: !!bar,
        }
      }, [OUTER_TAB])
      const pass = m.count === before + 1 && m.activeIndex === m.count - 1 && m.bar && menu.length === 0 &&
        m.detail.length > 0 && !/\d+\s*行/.test(m.detail) && !/\d+\s*ms/.test(m.detail)
      return ok(pass, { ...m, menu }, { count: before + 1, activeIndex: m.count - 1, menu: '无菜单', detail: '非空且不含「N 行」「Nms」' })
    },
    restore: reloadRestore,
  },
  {
    // 写/状态机：关闭激活页签后的激活项迁移（workspace-navigation close 的落点规则）。
    id: 'F13 关闭激活页签后激活项落到剩余末位',
    dim: 'function',
    expected: '关闭激活的「查询 1」：查询页签数 5→4，激活项迁移到同源剩余末位 app-mysql-live:q3（查询 3），不留空白页',
    designRef: 'navigation-policy.ts L37-42（closeFallbackId 取同源剩余末位，无同源才落 fallback）；workspace-navigation.ts L31-36（close 用它算回退落点）',
    // 变异判法：关掉激活页签后把 active 改成 home → 激活项落在首页而非「查询 3」，F13 必红。
    async run({ page }) {
      await focusWorkspace(page)
      const read = () => page.evaluate(([selector]) => {
        // 只数服务页签：外层条还有全局「对象」与常驻「AI」，都不参与 3→2 的计数。
        const rows = Array.from(document.querySelectorAll(`${selector}:not([data-tab-kind="objects"]):not([data-tab-kind="ai"])`))
        const active = rows.find(row => row.classList.contains('is-active'))
        return { total: rows.length, index: rows.indexOf(active), id: active?.getAttribute('data-tab-id') ?? '', label: active?.textContent?.trim() ?? '' }
      }, [OUTER_TAB])
      await page.click(`${APP_QUERY('q1')} > button[role=tab]`)
      const before = await read()
      await page.click(`${OUTER_TAB}.is-active .db-icon-button`, { timeout: 4000 })
      await page.waitForFunction(([selector, n]) => document.querySelectorAll(`${selector}:not([data-tab-kind="objects"]):not([data-tab-kind="ai"])`).length === n, [OUTER_TAB, before.total - 1], { timeout: 5000 })
      const after = await read()
      // 外层条跨连接混排：只判「同源剩余末位」这个回退落点，不要求它是整条的最后一项。
      const pass = before.total === 5 && after.total === 4 && after.id === 'app-mysql-live:q3' && after.label.includes('查询 3')
      return ok(pass, { before, after }, { total: 4, active: 'app-mysql-live:q3（查询 3）' })
    },
    restore: reloadRestore,
  },
  {
    id: 'F14 新建查询后新页签成为激活项',
    dim: 'function',
    expected: '点「＋」后页签数 +1，激活项切到新增的末位页签（入口直达，不弹菜单）',
    designRef: 'workspace-navigation.ts L20-23（open 时 setActive(item.id)）；workbench-shell.tsx L228-235（新建查询经 openQuery 调 open）',
    // 变异判法：open 里去掉 setActive(item.id) → 激活项仍停在「查询 1」，F14 必红。
    // 生产新建查询走 workbenchShell.openQuery → navigation.open，workspace-bindings 的 openSql 在传了 openQuery 时提前返回，不能作为变异落点。
    async run({ page }) {
      await focusWorkspace(page)
      const read = () => page.evaluate(([selector]) => {
        const rows = Array.from(document.querySelectorAll(selector))
        const active = rows.find(row => row.classList.contains('is-active'))
        return { total: rows.length, index: rows.indexOf(active), label: active?.textContent?.trim() ?? '' }
      }, [OUTER_TAB])
      const before = await read()
      await page.click(`${OUTER_STRIP} .db-task-actions button[aria-label="新建任务"]`)
      const menu = await page.evaluate(() => Array.from(document.querySelectorAll('.db-operation-menu [role=menuitem]')).map(item => item.textContent.trim()))
      await page.waitForFunction(([selector, n]) => document.querySelectorAll(selector).length === n, [OUTER_TAB, before.total + 1], { timeout: 8000 })
      const after = await read()
      // 新页签名字由 openSql 生成（如 SQL-4），这里只判「末位 + 激活 + 换了一个页签」，
      // 不把命名细节（SQL-N）钉进断言，避免命名策略变化就误红。
      const pass = after.total === before.total + 1 && after.index === after.total - 1 && menu.length === 0 &&
        after.label.length > 0 && after.label !== before.label
      return ok(pass, { before, after, menu }, { total: before.total + 1, activeIndex: after.total - 1, menu: '无菜单', active: '末位且非原激活页签' })
    },
    restore: reloadRestore,
  },

  // ---------------------------- interaction 8 ----------------------------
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
      await page.click(`${OUTER_TAB} > button[role=tab]`)
      const read = () => page.evaluate(([selector]) => {
        const rows = Array.from(document.querySelectorAll(selector))
        return { index: rows.findIndex(row => row.classList.contains('is-active')), total: rows.length }
      }, [OUTER_TAB])
      const before = await read()
      await page.keyboard.press('Control+Tab')
      const after = await read()
      return ok(after.index === (before.index + 1) % before.total, { before, after }, { after: (before.index + 1) % before.total })
    },
  },
  {
    id: 'I4 窄档连接抽屉开合 + 遮罩关闭 + 焦点回位',
    dim: 'interaction',
    expected: '窄档（.db-shell 实测 clientWidth < 640）：触发按钮 aria-expanded false→true→false、遮罩 0→1→0、侧栏 aria-hidden true→null→true，点遮罩后焦点回触发按钮；≥640：无触发按钮、无遮罩（absence）',
    designRef: '无设计依据（实现不变式：窄档 .db-shell 实测宽 <640 时左栏改覆盖层抽屉——aria-expanded 开合、点遮罩关闭、关闭后焦点回触发按钮）；旁引 narrow-v2 L412（左栏 176）、spec-v2 L487（收起左栏）；该行为已登记为 D50',
    // 变异判法：把 aria-expanded 写死 false → 打开后仍读 false，I4 必红；
    // 或让 DrawerBackdrop 的 onClick 不关闭 → 遮罩点不掉，I4 必红。
    async run({ page }) {
      // 档位必须与实现同源：workbench-shell.tsx L66-67 是 usePanelSize(shellRef).clientWidth < 640，
      // 量的是外壳而不是 viewport；窄档下两者相差滚动条/外边距，用 viewport 比会判错档。
      const shellWidth = await page.evaluate(() => {
        const node = [...document.querySelectorAll('.db-shell')].find(element => element.getClientRects().length > 0)
        return node?.clientWidth ?? 0
      })
      if (!shellWidth) return { pass: false, actual: sceneOf({ shellWidth }), expected: '可见 .db-shell 已挂载且可量宽' }
      const narrow = shellWidth < 640
      // 抽屉触发按钮在 .db-shell-pane 里（不在 .db-retained-workspace 内），不能加 VISIBLE 前缀。
      const trigger = 'button[aria-label="打开连接导航"]'
      if (!narrow) {
        const wide = await page.evaluate(() => ({
          triggers: document.querySelectorAll('button[aria-label="打开连接导航"]').length,
          backdrop: document.querySelectorAll('.db-connection-backdrop').length,
          ariaHidden: document.querySelector('.db-object-sidebar')?.getAttribute('aria-hidden') ?? null,
        }))
        return ok(wide.triggers === 0 && wide.backdrop === 0 && wide.ariaHidden === null,
          { shellWidth, ...wide }, { shellWidth: '>=640', triggers: 0, backdrop: 0, ariaHidden: null })
      }
      // 夹具在窄档会由 openIfNarrow 自动开抽屉（acceptance-shared.mjs L294-311）；不先关就点 trigger，
      // 这一击等于 toggle 关闭，随后等遮罩必然超时。判 closed 之前显式关到底，不依赖夹具的时序。
      if (await page.$('.db-connection-backdrop')) {
        await page.click('.db-connection-backdrop', { timeout: 4000 })
        await page.waitForFunction(() => !document.querySelector('.db-connection-backdrop'), null, { timeout: 4000 })
      }
      const read = () => page.evaluate(() => ({
        expanded: document.querySelector('button[aria-label="打开连接导航"]')?.getAttribute('aria-expanded') ?? null,
        backdrop: document.querySelectorAll('.db-connection-backdrop').length,
        ariaHidden: document.querySelector('.db-object-sidebar')?.getAttribute('aria-hidden') ?? null,
        focusLabel: document.activeElement?.getAttribute?.('aria-label') ?? '',
      }))
      const closed = await read()
      await page.click(trigger, { timeout: 4000 })
      await page.waitForFunction(() => !!document.querySelector('.db-connection-backdrop'), null, { timeout: 4000 })
      const opened = await read()
      await page.click('.db-connection-backdrop', { timeout: 4000 })
      await page.waitForFunction(() => !document.querySelector('.db-connection-backdrop'), null, { timeout: 4000 })
      const after = await read()
      const pass = closed.expanded === 'false' && closed.backdrop === 0 &&
        opened.expanded === 'true' && opened.backdrop === 1 && opened.ariaHidden === null &&
        after.expanded === 'false' && after.backdrop === 0 && after.ariaHidden === 'true' && after.focusLabel === '打开连接导航'
      return ok(pass, { shellWidth, closed, opened, after }, { expanded: 'false→true→false', backdrop: '0→1→0', ariaHidden: 'true→null→true', focus: '打开连接导航' })
    },
    restore: reloadRestore,
  },
  {
    id: 'I5 右键连接行出操作菜单且不越出视口',
    dim: 'interaction',
    expected: '右键连接行：出现 .db-operation-menu（role=menu、菜单项 > 0），矩形四边完全落在视口内；Esc 关闭后焦点回到该连接行',
    designRef: 'menu.tsx L20-34（role=menu / Esc 关闭 / focus 归还）；connection-tree-branch.tsx L107-110（右键锚点）',
    // 变异判法：去掉 onContextMenu 的 event.preventDefault() 或 onOpenOverflow → 菜单不出现，I5 必红；
    // 把 fit 关掉让菜单越过右缘 → right > innerWidth，I5 必红。
    async run({ page }) {
      await ensureSidebar(page)
      // 关键：.db-tree-conn-row 的盒子含展开后的 schema 子树，点它的中心会落到子行上；
      // 右键必须打在该连接自己的标题行 .db-tree-row（onContextMenu 挂在它身上）。
      const header = page.locator('.db-tree-conn-row[data-connection-id="app-mysql-live"] .db-tree-conn > .db-tree-row').first()
      if (!(await header.count())) return { pass: false, actual: sceneOf({ row: 0 }), expected: '连接行 app-mysql 标题行' }
      // 右键不走拖拽：drag 的 begin 有 event.button !== 0 守卫（connection-tree-drag.ts L180）。
      await header.click({ button: 'right', timeout: 5000 })
      await page.waitForSelector('.db-operation-menu', { timeout: 4000 })
      const menu = await page.evaluate(() => {
        const node = document.querySelector('.db-operation-menu')
        if (!node) return null
        const box = node.getBoundingClientRect()
        return {
          role: node.getAttribute('role'),
          label: node.getAttribute('aria-label'),
          items: node.querySelectorAll('[role=menuitem]').length,
          left: Math.round(box.left), top: Math.round(box.top), right: Math.round(box.right), bottom: Math.round(box.bottom),
          viewport: { width: window.innerWidth, height: window.innerHeight },
        }
      })
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.querySelector('.db-operation-menu'), null, { timeout: 4000 })
      const after = await page.evaluate(() => ({
        menu: !!document.querySelector('.db-operation-menu'),
        connectionId: document.activeElement?.closest?.('.db-tree-conn-row')?.getAttribute('data-connection-id') ?? '',
      }))
      const inside = !!menu && menu.left >= 0 && menu.top >= 0 &&
        menu.right <= menu.viewport.width + 0.5 && menu.bottom <= menu.viewport.height + 0.5
      const pass = !!menu && menu.role === 'menu' && menu.items > 0 && inside &&
        after.menu === false && after.connectionId === 'app-mysql-live'
      return ok(pass, { menu, after }, { role: 'menu', items: '>0', rect: '四边在视口内', focus: 'app-mysql-live' })
    },
  },
  {
    id: 'I6 连接行 tooltip 悬停出现、移出消失',
    dim: 'interaction',
    expected: '长名连接名真被裁切时（scrollWidth > clientWidth + 1 且 title = 全名），悬停出现 .db-tooltip-layer（role=tooltip、文案 = 全名），指针移开后图层被移除',
    designRef: 'spec-v2 L578「单行省略，悬停看全文」；shared-components.md SC-01「title 属性委托成气泡」',
    note: '原 designRef 引 tooltip.tsx L32-51，属实现文件自我引用，已替换。navicat 侧「短名是否出提示」追不到，本判据不声称 navicat 支持，只按设计稿与共享件契约判定。',
    // 变异判法：把 show 的 delay 改成永不创建 → 悬停后无 .db-tooltip-layer，I6 必红；
    // 或删掉 leave 里的 hide() → 移开后图层仍在，I6 必红。
    async run({ page, viewport }) {
      const NAME = 'sales_operations_reporting_replica_sit_01'
      const row = '.db-tree-conn-row[data-connection-id="sales-replica-long"] .db-tree-label'
      await ensureSidebar(page)
      // tooltip 除了 pointerover，还会被 focusin 触发（tooltip.tsx L40）。抽屉打开时焦点落在
      // 抽屉关闭按钮上，会立刻顶出一个 tooltip；先 blur 掉，保证「悬停前」确实是干净的初始态。
      await page.evaluate(() => document.activeElement?.blur?.())
      // 中立点选右栏图标轨空白处：轨本身没有 title，不会触发 tooltip。
      const neutral = { x: viewport.width - 20, y: (viewport.height ?? 900) - 30 }
      await page.mouse.move(neutral.x, neutral.y)
      await page.waitForFunction(() => !document.querySelector('.db-tooltip-layer'), null, { timeout: 2000 })
      // 前置：先验「真裁切」。use-truncated-titles.ts 只在 scrollWidth > clientWidth + 1 时写 title，
      // 不裁切就 removeAttribute('title')，委托层根本不会建气泡——不先验裁切，这条断言测的是空气。
      const clip = await page.evaluate(selector => {
        const label = document.querySelector(selector)
        if (!label) return { missing: true }
        return {
          scrollWidth: label.scrollWidth,
          clientWidth: label.clientWidth,
          title: label.getAttribute('title'),
          clipped: label.scrollWidth > label.clientWidth + 1,
        }
      }, row)
      if (clip.missing || !clip.clipped || clip.title !== NAME) {
        // expected 必须带三个实测值：红了不用再跑一次才知道差多少。
        return { pass: false, actual: sceneOf(clip),
          expected: `裁切前置不成立：实测 scrollWidth=${clip.scrollWidth ?? '缺失'}、clientWidth=${clip.clientWidth ?? '缺失'}、title=${JSON.stringify(clip.title ?? null)}；要求 scrollWidth > clientWidth + 1 且 title = ${NAME}` }
      }
      await page.hover(row, { timeout: 4000 })
      await page.waitForSelector('.db-tooltip-layer', { timeout: 3000 })
      const shown = await page.evaluate(() => {
        const tip = document.querySelector('.db-tooltip-layer')
        return { text: tip?.textContent?.trim() ?? '', role: tip?.getAttribute('role') ?? '' }
      })
      await page.mouse.move(neutral.x, neutral.y)
      await page.waitForFunction(() => !document.querySelector('.db-tooltip-layer'), null, { timeout: 3000 })
      const hidden = await page.evaluate(() => document.querySelectorAll('.db-tooltip-layer').length)
      return ok(shown.text === NAME && shown.role === 'tooltip' && hidden === 0,
        { clip, shown, afterLeave: hidden }, { text: NAME, role: 'tooltip', afterLeave: 0 })
    },
  },
  {
    id: 'I7 连接行悬停才显示操作按钮',
    dim: 'interaction',
    expected: '非选中连接行的操作按钮默认 visibility:hidden，悬停后 visible，移开后重新 hidden',
    designRef: 'style.css L629-631（默认 hidden；:hover / :focus-within / 选中连接才 visible）',
    // 变异判法：把默认 visibility:hidden 改成 visible → 悬停前就是 visible，I7 必红；
    // 删掉 :hover 那行 → 悬停后仍 hidden，I7 必红。
    async run({ page, viewport }) {
      await ensureSidebar(page)
      const button = '.db-tree-conn-row[data-connection-id="sit-mysql-offline"] .db-tree-conn-actions .db-icon-button'
      const visibility = () => page.evaluate(([selector]) => {
        const node = document.querySelector(selector)
        return node ? getComputedStyle(node).visibility : null
      }, [button])
      const neutral = { x: viewport.width - 20, y: (viewport.height ?? 900) - 30 }
      await page.mouse.move(neutral.x, neutral.y)
      const idle = await visibility()
      await page.hover('.db-tree-conn-row[data-connection-id="sit-mysql-offline"]', { timeout: 4000 })
      const hovered = await visibility()
      await page.mouse.move(neutral.x, neutral.y)
      const left = await visibility()
      return ok(idle === 'hidden' && hovered === 'visible' && left === 'hidden', { idle, hovered, left }, { idle: 'hidden', hovered: 'visible', left: 'hidden' })
    },
  },
  {
    id: 'I8 紧凑视图切换隐藏横向 gutter',
    dim: 'interaction',
    expected: '分栏压到紧凑档（高 <420）时出现 .db-execution-view-switch；切到「结果」后宿主带 is-compact-view.showing-result、编辑区 display:none、横向 gutter display:none',
    designRef: 'execution-workbench.tsx L35（compact 判定）/L98-106；style.css L42-44',
    // 变异判法：删掉 style.css L42 `.is-compact-view>.db-sql-split>.db-pane-gutter-y{display:none}`
    // → 紧凑视图里 gutter 仍 display:flex，I8 必红。
    async run({ page, viewport }) {
      await focusWorkspace(page)
      const original = { width: viewport.width, height: viewport.height ?? 900 }
      try {
        await page.click(`${APP_QUERY('q1')} > button[role=tab]`)
        // 三档视口都不天然紧凑（分栏 535 宽、~700 高），把视口压矮最省事；restore 负责还原。
        await page.setViewportSize({ width: original.width, height: 400 })
        await page.waitForSelector(`${VISIBLE} .db-execution-view-switch`, { timeout: 6000 })
        // 压矮视口会触发夹具的窄档监听（openIfNarrow 每 50ms 重试一次）把抽屉打开；
        // 等它开完再关，避免「刚关掉又被夹具打开」导致点击被遮罩截走。
        await page.waitForTimeout(300)
        await focusWorkspace(page)
        await page.waitForTimeout(150)
        if (await page.$('.db-connection-backdrop')) await focusWorkspace(page)
        const backdrop = await page.$('.db-connection-backdrop')
        if (backdrop) return { pass: false, actual: sceneOf({ drawer: 'open' }), expected: '紧凑视图切换前抽屉已关闭' }
        await page.click(`${VISIBLE} .db-execution-view-switch button:has-text("结果")`, { timeout: 4000 })
        const m = await page.evaluate(([visible]) => {
          const sw = document.querySelector(`${visible} .db-execution-view-switch`)
          if (!sw) return null
          const wrap = sw.parentElement
          const split = wrap?.querySelector(':scope > .db-sql-split')
          if (!split) return { switch: true, wrapClass: String(wrap?.className ?? ''), split: false }
          const gutter = split.querySelector(':scope > .db-pane-gutter-y')
          const editor = split.querySelector(':scope > .db-sql-editor-row')
          const result = split.querySelector(':scope > .db-sql-result')
          const height = (node) => node ? Math.round(node.getBoundingClientRect().height) : 0
          return {
            switch: true,
            wrapClass: String(wrap.className),
            split: true,
            selected: Array.from(sw.querySelectorAll('button[role=tab]')).map(node => `${node.textContent.trim()}:${node.getAttribute('aria-selected') === 'true'}`),
            gutterDisplay: gutter ? getComputedStyle(gutter).display : null,
            gutterHeight: height(gutter),
            editorDisplay: editor ? getComputedStyle(editor).display : null,
            resultHeight: height(result),
          }
        }, [VISIBLE])
        const pass = !!m && m.switch && m.split && m.wrapClass.includes('is-compact-view') && m.wrapClass.includes('showing-result') &&
          m.selected.includes('结果:true') &&
          (m.gutterDisplay === null || m.gutterDisplay === 'none' || m.gutterHeight === 0) &&
          m.editorDisplay === 'none' && m.resultHeight > 0
        return ok(pass, m, { hostClass: 'is-compact-view + showing-result', selected: '结果:true', gutter: 'none', editor: 'none', result: '>0' })
      } finally {
        await page.setViewportSize(original)
      }
    },
    restore: reloadRestore,
  },
]

/**
 * 变异取证（21 条逐条声明「文件 + 唯一 find 串」）：
 * 装置只改实现、不改断言——改坏 → 该条必须红 → 还原 → 必须复绿 → 写 verify-report/mutations.json。
 * CSS 变异点落在 src/client/style.css：夹具入口 `import './src/client/style.css'` 直接加载它
 * （生产走 style-css.ts 生成常量），改分片不重跑生成物对运行期无效，所以这里只认生成物。
 * 生成物由分片确定性生成，m00 重跑后 find 原文不变，台账不会失效。
 */
const MUTATIONS = {
  'V1 页签条几何': {
    mutation: '页签条高 26 → 28',
    mutate: { file: 'src/client/style.css', find: 'height:var(--db-tab-height);min-height:var(--db-tab-height)', replace: 'height:28px;min-height:28px', description: '页签条加高 → V1 必须红' },
  },
  'V2 页签间距与文字内边距': {
    mutation: '页签文字左右内边距 8 → 14',
    mutate: { file: 'src/client/style.css', find: '.db-query-tab>button[role=tab]{font-size:12px;gap:8px;flex:1;justify-content:flex-start;height:100%;padding:0 8px}', replace: '.db-query-tab>button[role=tab]{font-size:12px;gap:8px;flex:1;justify-content:flex-start;height:100%;padding:0 14px}', description: '页签内边距加宽 → V2 必须红' },
  },
  'V9 外层工作台页签条与外层关闭位': {
    mutation: '外层页签 closable true → false（关闭按钮消失）',
    mutate: { file: 'src/client/workspace/shell/workbench-shell.tsx', find: "kind: 'sql', closable: true", replace: "kind: 'sql', closable: false", description: '外层 sqlStrip 页签不再渲染关闭位 → V9 必须红' },
  },
  'V3 横向分隔条几何': {
    mutation: '横向 gutter 4 → 9px',
    mutate: { file: 'src/client/style.css', find: '.db-pane-gutter-y{height:4px;width:100%', replace: '.db-pane-gutter-y{height:9px;width:100%', description: '分隔条加粗 → V3 必须红' },
  },
  'V4 握把命中区不越出 gutter': {
    mutation: '横向 gutter 4 → 9px',
    mutate: { file: 'src/client/style.css', find: '.db-pane-gutter-y{height:4px;width:100%', replace: '.db-pane-gutter-y{height:9px;width:100%', description: '分隔条矩形越界 → V4 必须红' },
  },
  'V5 右栏图标轨宽度与贴边': {
    mutation: '右栏图标轨 40 → 56',
    mutate: { file: 'src/client/object-detail-pane.tsx', find: 'const DETAIL_RAIL_WIDTH = 40', replace: 'const DETAIL_RAIL_WIDTH = 56', description: '图标轨改宽 → V5 必须红' },
  },
  'V6 左栏分档外宽': {
    mutation: '紧凑档左栏内容 176 → 200',
    mutate: { file: 'src/client/workspace/shell/workbench-shell.tsx', find: 'compactTier ? 176 :', replace: 'compactTier ? 200 :', description: '紧凑档左栏内容加宽 → V6 必须红' },
  },
  'V7 状态行高 21 且唯一（窄档 12 / gap 10）': {
    mutation: '状态行高 21 → 25',
    mutate: { file: 'src/client/style.css', find: '.db-shell-status{height:21px;min-height:21px', replace: '.db-shell-status{height:25px;min-height:25px', description: '状态行加高 → V7 必须红' },
  },
  'C1 页签激活底色': {
    mutation: '激活页签底色 --db-panel → --db-nav',
    mutate: { file: 'src/client/style.css', find: '.db-query-tab.is-active{background:var(--db-panel)}', replace: '.db-query-tab.is-active{background:var(--db-nav)}', description: '激活页签失去面板底色 → C1 必须红' },
  },
  'C2 页签激活文字色': {
    mutation: '激活页签文字 --db-text → --db-muted',
    mutate: { file: 'src/client/style.css', find: '.db-workbench .db-query-tab.is-active>button[role=tab]{color:var(--db-text);text-shadow:0 0 .35px currentColor}', replace: '.db-workbench .db-query-tab.is-active>button[role=tab]{color:var(--db-muted);text-shadow:0 0 .35px currentColor}', description: '激活页签文字弱化 → C2 必须红' },
  },
  'C3 激活页签底线 2px 强调色': {
    mutation: '激活底线 2 → 6px',
    mutate: { file: 'src/client/style.css', find: ".db-query-tab.is-active:after{content:'';position:absolute;height:2px;", replace: ".db-query-tab.is-active:after{content:'';position:absolute;height:6px;", description: '激活底线下沉 6px → C3 必须红' },
  },
  'F1 新建页签 +1': {
    mutation: '任务菜单项不触发打开',
    mutate: { file: 'src/client/workspace/parts/layout/workspace-tabs.tsx', find: 'onClick={action.onOpen}', replace: 'onClick={() => undefined}', description: '新建菜单失效 → F1 必须红' },
  },
  'F2 无脏点页签关闭不拦截': {
    mutation: '关闭页签不调用 onClose',
    mutate: { file: 'src/client/workspace/parts/layout/workspace-tabs.tsx', find: 'onClose?.(tab.id)', replace: 'void 0', description: '关闭按钮失效 → F2 必须红' },
  },
  'F3 刷新后页签恢复': {
    mutation: '恢复时把激活项设成第二个持久化页签（查询 2）而非 activeTabId（查询 1）',
    mutate: { file: 'src/client/workspace/shell/workbench-shell.tsx', find: 'if (persistedActiveTabId && restored.some(tab => tab.id === persistedActiveTabId)) return persistedActiveTabId', replace: 'if (persistedActiveTabId && restored.some(tab => tab.id === persistedActiveTabId)) return restored[1].id', description: '恢复后激活项变成查询 2 而不是持久化 activeTabId（查询 1）→ F3 必须红。原先改 workspace-bindings 的 initialActive 会被本 effect 覆盖，属不可达落点。' },
  },
  'F4 搜索过滤连接行': {
    mutation: '搜索词恒为空（不过滤）',
    mutate: { file: 'src/client/workspace/shell/connection-tree-model.ts', find: 'text.toLowerCase().includes(search)', replace: "text.toLowerCase().includes('')", description: '搜索不过滤 → F4 必须红' },
  },
  'F5 状态行与活动页签结果一致': {
    mutation: '环境前缀「/ 」丢失',
    mutate: { file: 'src/client/workspace/source/source-workspace.tsx', find: '<span className="db-shell-status-env">/ {connection.environment.toUpperCase()}</span>', replace: '<span className="db-shell-status-env">{connection.environment.toUpperCase()}</span>', description: '环境前缀丢失 → F5 必须红' },
  },
  'F6 压缩档详情抽屉保留三段入口': {
    mutation: '右栏段数 3 → 4（多加入口）',
    mutate: { file: 'src/client/object-detail-pane.tsx', find: "{ id: 'ai', label: 'AI', icon: Sparkles },", replace: "{ id: 'ai', label: 'AI', icon: Sparkles }, { id: 'ai-dup', label: 'AI 副本', icon: Sparkles },", description: '抽屉段数不符 → F6 必须红' },
  },
  'F7 切页签再切回保留该页签的行数与耗时': {
    mutation: '状态行取第一个结果而非活动页签',
    mutate: { file: 'src/client/sql/workspace-bindings.tsx', find: 'const activeStatus: ResultStatus = (activeTab && status[activeTab.id]) || {}', replace: "const activeStatus: ResultStatus = (activeTab && status[Object.keys(status)[0] ?? '']) || {}", description: '状态行跨页签串台 → F7 必须红' },
  },
  'I1 拖 gutter 改宽 1:1': {
    mutation: '横向 gutter 按下不生效',
    mutate: { file: 'src/client/workspace/shell/pane-gutter.tsx', find: 'onPointerDown={onRailDown}', replace: 'onPointerDown={() => {}}', description: '拖拽失效 → I1 必须红' },
  },
  'I2 双击 gutter 恢复': {
    mutation: '双击复位不生效',
    mutate: { file: 'src/client/workspace/shell/pane-gutter.tsx', find: 'onDoubleClick={onReset}', replace: 'onDoubleClick={() => {}}', description: '双击不复位 → I2 必须红' },
  },
  'I3 Ctrl+Tab 切页签': {
    mutation: 'Ctrl+Tab 快捷键分支失效',
    mutate: { file: 'src/client/workspace/parts/layout/workspace-tabs.tsx', find: "if (event.ctrlKey && !event.altKey && !event.metaKey && event.key === 'Tab') {", replace: 'if (false) {', description: '快捷键失效 → I3 必须红' },
  },

  // ---- rev6 新增 12 条（V8 / F9–F14 / I4–I8）的变异点 ----
  // CSS 变异一律落 src/client/style.css：装置只认运行时加载的产物，改分片会被 assertRuntimeTarget 拒跑。
  'V8 右栏不挤压中栏（行宽守恒）': {
    mutation: '中栏强制 100% 宽抢掉右栏空间',
    mutate: { file: 'src/client/style.css', find: '.db-shell-panes{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}', replace: '.db-shell-panes{flex:none;width:100%;min-width:0;min-height:0;display:flex;flex-direction:column}', description: '中栏吃掉右栏 40px → 行宽求和不成立，V8 必须红' },
  },
  'F9 收起结果出现恢复条并可恢复': {
    mutation: '恢复条 24 → 30 高',
    mutate: { file: 'src/client/style.css', find: '.db-result-restore{height:24px', replace: '.db-result-restore{height:30px', description: '恢复条高度偏离设计 24 → F9 必须红' },
  },
  'F10 结果收起后运行自动展开': {
    mutation: '运行成功不重置结果展开态',
    mutate: { file: 'src/client/sql-workspace-tab.tsx', find: "setPane('result')\r\n    setResultOpen(true)", replace: "setPane('result')\r\n    void 0", description: '执行成功路径不再 setResultOpen(true)（与 execution-workbench 的 resultKey 副作用无关，实测该副作用不承担此行为）→ F10 必须红' },
  },
  'F11 对话框三段壳 + Esc 关闭 + 焦点归位': {
    mutation: '对话框关闭不归还焦点',
    mutate: { file: 'src/client/workspace/parts/overlay/dialog.ts', find: 'if(destination?.isConnected)destination.focus({preventScroll:true})', replace: 'void destination', description: '焦点停在 body → F11 必须红' },
  },
  'F12 无结果页签状态行不出现「N 行」': {
    mutation: '无结果也拼「0 行」',
    mutate: { file: 'src/client/sql/workspace-bindings.tsx', find: "activeStatus.rows !== undefined ? `${activeStatus.rows} 行` : ''", replace: '`${activeStatus.rows ?? 0} 行`', description: '空结果出现 0 行 → F12 必须红' },
  },
  'F13 关闭激活页签后激活项落到剩余末位': {
    mutation: '关闭激活页签回退到 home 而非同源剩余末位',
    mutate: { file: 'src/client/workspace/source/navigation-policy.ts', find: '  return sameOwner.at(-1)?.id ?? fallback', replace: '  return fallback', description: '激活项落回默认首页 → F13 必须红' },
  },
  'F14 新建查询后新页签成为激活项': {
    mutation: 'open 新建页签后不切激活',
    mutate: { file: 'src/client/workspace/source/workspace-navigation.ts', find: '    setActive(item.id)', replace: '    void 0', description: 'open 只追加页签不切激活 → 激活项仍停在原页签，F14 必须红' },
  },
  'I4 窄档连接抽屉开合 + 遮罩关闭 + 焦点回位': {
    mutation: '抽屉 aria-expanded 恒 false',
    mutate: { file: 'src/client/workspace/shell/workbench-shell.tsx', find: 'aria-expanded={drawerOpen}', replace: 'aria-expanded={false}', description: '打开后仍读 false → I4 必须红' },
  },
  'I5 右键连接行出操作菜单且不越出视口': {
    mutation: '菜单角色退化为 dialog',
    mutate: { file: 'src/client/workspace/parts/overlay/menu.tsx', find: 'role="menu" aria-label={label} tabIndex={-1}', replace: 'role="dialog" aria-label={label} tabIndex={-1}', description: 'role 不是 menu → I5 必须红' },
  },
  'I6 连接行 tooltip 悬停出现、移出消失': {
    mutation: 'tooltip 延迟 300ms → 60s',
    mutate: { file: 'src/client/workspace/parts/overlay/tooltip.tsx', find: '},delay)', replace: '},60000)', description: '悬停 3s 内不出图层 → I6 必须红' },
  },
  'I7 连接行悬停才显示操作按钮': {
    mutation: '操作按钮默认可见',
    mutate: { file: 'src/client/style.css', find: '.db-tree-conn-actions .db-icon-button{width:24px;height:24px;visibility:hidden}', replace: '.db-tree-conn-actions .db-icon-button{width:24px;height:24px;visibility:visible}', description: '悬停前就 visible → I7 必须红' },
  },
  'I8 紧凑视图切换隐藏横向 gutter': {
    mutation: '紧凑视图仍显示横向 gutter',
    mutate: { file: 'src/client/style.css', find: '.is-compact-view>.db-sql-split>.db-pane-gutter-y{display:none}', replace: '.is-compact-view>.db-sql-split>.db-pane-gutter-y{display:flex}', description: 'gutter 不隐藏 → I8 必须红' },
  },
}
// F8 的 mutate 已随断言内联声明（P0 缺陷取证），这里不重复覆盖。
for (const check of checks) {
  const spec = MUTATIONS[check.id]
  if (!spec) continue
  check.mutation = spec.mutation
  check.mutate = spec.mutate
}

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
    // 三个连接（两活/两停混合，第三个刻意 live:false）→ 切连接后保留挂载工作区同时在 DOM，V7 才能验「只留一个状态行」；
    // 第三条用超长名，只服务 I6 的「真裁切才挂 title」前置，非活连接不污染 V7（只留一个状态行）与 F8（有结果不得显示未连接）。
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
        fixtureConnection({ id: 'sales-replica-long', name: 'sales_operations_reporting_replica_sit_01', database: 'sales', live: false }),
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
