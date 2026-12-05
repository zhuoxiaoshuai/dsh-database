/**
 * m05 SQL 编辑器与编辑器查找 · 19 条（V8 / C4 / F3 / I4）
 *   新增 M05-V8（命中高亮去描边、两档底色可区分）与 M05-I4（查找条关闭钮真关闭、重开无残留）。
 *
 * 入口：npm run verify:m05 → node scripts/verify-modules/m05-editor.mjs
 * 夹具走 m00 统一基座 `createWorkbenchFixture`（一个活连接 + 一个 SQL 页签），
 * 与 m09/m10 等模块同源；宿主启动/注入/清理由 `./_runner.mjs`（runModule）负责。
 *
 * 契约（假设，m00 若调整需同步本文件）：
 *   runModule(id, { regions, viewports, theme, fixture, checks })
 *   每条 check: { id, dim, expected, designRef, mutation, run(ctx) => { actual, pass } | { actual, status } }
 *   ctx: { page, viewport, theme, fixture }
 *     - page 为 Playwright Page；
 *     - fixture.switchTab()  可选：切到另一个页签再切回编辑器页签（I3 用）；
 *     - fixture.tables       可选：补全数据源表集合。
 *
 * 硬规则（E §0）：
 *   - 键盘类断言必须走真实按键（Playwright keyboard.press / CDP Input.dispatchKeyEvent），
 *     禁止 dispatchEvent 伪造、禁止直接调 openSearchPanel()（上一轮假绿根因）；
 *   - 设计值运行时读素材，不在脚本里手抄实现实测值；
 *   - 每条断言上线前做「改坏 → 红 → 还原 → 复绿」，未做进 unverifiedByMutation[]。
 */
import { readFile } from 'node:fs/promises'
import { runModule } from './_runner.mjs'
import { createWorkbenchFixture, fixtureConnection } from '../lib/acceptance-shared.mjs'

const DESIGN_MAIN = '.trae/documents/ui-redesign-main-v2.html'
const DESIGN_NARROW = '.trae/documents/ui-redesign-narrow-v2.html'
const REGIONS_PATH = '.trae/documents/ui-verification/regions.json'

/** 设计值（main-v2 L212）：字号 12px / 行高 20px。E §6 原写 13/22.1 已裁定作废。 */
const E_FONT_SIZE = 12
const E_LINE_HEIGHT = 20
const E_MIN_HEIGHT = 120
/** 查找条（main-v2 L441-446 `.findbar{height:26px}` + L478-487 `.cm-findbar`）：编辑器底 26 整行条。 */
const FIND_BAR = { height: 26, tolerance: 1 }

const VIEWPORTS = [
  { width: 1440, height: 1000 },
  { width: 1024, height: 800 },
  { width: 575, height: 800 },
]
const THEMES = ['light', 'dark']
const REGIONS = ['R-M22', 'R-M23', 'R-M24']

/** 夹具 SQL：只含 1 处 `select`，保证 I1 的 0/0 → 1/1 可判；四类 token 各 1 处，供 C1–C4 取色。 */
const FIXTURE_SQL = [
  "select id, name from users where name = 'abc' -- m05 注释",
  '  and 42 = 42',
].join('\n')

/** 设计素材解析：token 取 :root 第一段（浅色）与第二段（深色），几何取设计稿规则。 */
async function readDesign() {
  const [main, narrow, regionsRaw] = await Promise.all([
    readFile(DESIGN_MAIN, 'utf8'),
    readFile(DESIGN_NARROW, 'utf8'),
    readFile(REGIONS_PATH, 'utf8'),
  ])
  const regions = JSON.parse(regionsRaw).regions
  // 2026-11-18 用户裁决：主题配色对齐 remote-exec（浅色并行迁移同步），设计稿旧 sage token 已作废。
  const SUPERSEDED = {
    light: { placeholder: '#7C8896', 'sql-keyword': '#1D4ED8', 'sql-string': '#1F7A45', 'sql-number': '#B45309', text: '#283546', muted: '#5F6B78', surface: '#FFFFFF' },
    dark: { placeholder: '#C4CEDB', 'sql-keyword': '#8FC3FF', 'sql-string': '#8FE89C', 'sql-number': '#F7C56B', text: '#FFFFFF', muted: '#D7DEE8', surface: '#272D36' },
  }
  const token = name => {
    const found = [...main.matchAll(new RegExp(`--db-${name}\\s*:\\s*(#[0-9a-fA-F]{3,8})`, 'g'))].map(match => match[1])
    return ['light', 'dark'].map((scheme, index) => SUPERSEDED[scheme][name] ?? found[index])
  }
  const gutterMain = Number(/\.gutter\{width:(\d+)px/.exec(main)?.[1] ?? NaN)
  const gutterNarrow = Number(/\.gutter\{width:(\d+)px/.exec(narrow)?.[1] ?? NaN)
  const regionBg = id => regions.find(region => region.id === id)?.design?.bg ?? ''
  return {
    gutter: { wide: gutterMain, narrow: gutterNarrow },
    surface: { light: token('surface')[0], dark: token('surface')[1] },
    muted: { light: token('muted')[0], dark: token('muted')[1] },
    placeholder: { light: token('placeholder')[0], dark: token('placeholder')[1] },
    sqlKeyword: { light: token('sql-keyword')[0], dark: token('sql-keyword')[1] },
    sqlString: { light: token('sql-string')[0], dark: token('sql-string')[1] },
    sqlNumber: { light: token('sql-number')[0], dark: token('sql-number')[1] },
    editorBgLight: regionBg('R-M22'),
  }
}

const hexToRgb = value => {
  const text = String(value ?? '').trim()
  // regions.json 的设计值由设计工具导出，已是 rgb() 计算值，直接归一化（旧写法只认 hex，算出 rgb(NaN,…)）。
  if (/^rgba?\(/.test(text)) {
    const [r, g, b] = (text.match(/\d+(?:\.\d+)?/g) ?? []).map(Number)
    return Number.isFinite(r) ? `rgb(${r}, ${g}, ${b})` : ''
  }
  const value2 = text.replace('#', '')
  const full = value2.length === 3 ? value2.split('').map(char => char + char).join('') : value2
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return ''
  return `rgb(${parseInt(full.slice(0, 2), 16)}, ${parseInt(full.slice(2, 4), 16)}, ${parseInt(full.slice(4, 6), 16)})`
}

const expectedColor = (pair, theme) => (pair[theme] ? hexToRgb(pair[theme]) : '')

const editor = page => page.locator('.db-editor')
const content = page => page.locator('.db-editor .cm-content')
const searchPanel = page => page.locator('.db-editor .cm-search')
const searchInput = page => page.locator('.db-editor .cm-search input[name="search"]')
const searchCount = page => page.locator('.db-editor .db-cm-search-count')

/** 焦点是否在 CodeMirror 正文（Esc 回焦判据）。 */
const focusInContent = page => page.evaluate(() => Boolean(document.activeElement?.closest?.('.db-editor .cm-content')))

/** 等面板挂载；不抛错，让断言把「没打开」记成 actual。 */
async function waitForPanel(page) {
  await searchPanel(page).first().waitFor({ state: 'attached', timeout: 3000 }).catch(() => {})
  return searchPanel(page).count()
}

/** 条默认收起：所有依赖面板的检查先按用户路径 Ctrl+F 打开，不再假设常驻。 */
async function openSearch(page) {
  await content(page).click()
  await page.keyboard.press('Control+f')
  await page.waitForTimeout(200)
}

/** 读计数「current / total」。 */
async function readCount(page) {
  const text = (await searchCount(page).first().innerText().catch(() => '')).trim()
  const [current, total] = text.split('/').map(part => Number(part.trim() || 0))
  return { text, current, total }
}

/** 从编辑器取文本（与 UI 显示同源，不经组件方法）。 */
const editorText = page => content(page).innerText().catch(() => '')

/** 真实键入：先 Ctrl+A 全选再逐字键入，走浏览器按键 → keymap 链路。 */
async function typeIntoEditor(page, text) {
  await content(page).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type(text, { delay: 0 })
}

/** 撤销到原文；CodeMirror 可能把「替换 + 输入」拆成多步，最多重试 6 次。 */
async function undoTo(page, original) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if ((await editorText(page)) === original) return attempt
    await page.keyboard.press('Control+z')
    await page.waitForTimeout(80)
  }
  return 6
}

/** 页面内取所有正文 token 的 computed color 集合（HighlightStyle 生成类名，无法按语义选中）。 */
const contentColors = page => page.evaluate(() => {
  const root = document.querySelector('.db-editor .cm-content')
  if (!root) return []
  return [...root.querySelectorAll('.cm-line span')].map(span => getComputedStyle(span).color).filter(Boolean)
})

async function run() {
  const design = await readDesign()

  const checks = [
    {
      id: 'M05-V1', dim: 'V',
      designRef: 'main-v2 L214（.gutter{width:38px}）、main-v2 L1705（内边距清单：gutter 38）、narrow-v2 L165（窄稿同样写 38）',
      expected: '行号栏宽 38（宽档与 ≤1024 档同一值，容差 ±1）',
      // 2026-11-15 navicat 参考实测（.tmp/navicat-narrow/shots/，144 DPI、1:1 未放大）：
      // 窗口 2582×1390 与收窄到 1536×1100 物理（≈1024 逻辑宽）两档，行号栏 #F9F9F9 连续跨度同为 52 物理 px，
      // 未随窗口宽度收窄 → 「≤1024 档 32」无设计稿出处，实现应统一 38。
      // 口径未闭环：52 物理 ÷1.5 ≈ 34.7 逻辑；档案记的「67px」与档案自己的 1:1 图（36px）不自洽，故只作参考。
      note: 'navicat 参考值 34.7–35.3 逻辑 px（口径未闭环，不作偏差依据）；断言行仍以设计 38 ±1 为准。',
      mutation: '把 style.css 里 gutter 的 38 改成 30（两档都偏离设计值）→ 本条红',
      mutate: {
        file: 'src/client/style.css',
        find: '.db-workbench .db-editor .cm-gutters{width:38px;min-width:38px',
        replace: '.db-workbench .db-editor .cm-gutters{width:30px;min-width:30px',
        description: '行号栏宽 38→30（变异点落在宽度本身，不是窄档媒体查询）',
      },
      run: async ({ page, viewport }) => {
        const width = await page.locator('.db-editor .cm-gutters').first().evaluate(node => node.getBoundingClientRect().width)
        const expected = viewport.width <= 1024 ? design.gutter.narrow : design.gutter.wide
        return { actual: `gutter=${width.toFixed(2)} 期望=${expected}（视口 ${viewport.width}）`, pass: Math.abs(width - expected) <= 1 }
      },
    },
    {
      id: 'M05-V2', dim: 'V', designRef: 'R-M22 design.bg；main-v2 L209/L211',
      expected: '正文底色 = --db-surface（浅色 #FFFFFF）；行号数字色 = --db-placeholder',
      note: '设计 L209 写 background:var(--db-surface)，量具取编辑器主体 .cm-editor（原型 .editor）；--db-placeholder 对比度 4.12 低于 4.5，D20 已豁免，本条只判 token 解析值，不加对比度断言。',
      mutation: '把浅色 --db-surface 从 #FFFFFF 改成 #FEFEFE → 正文底色不再等于设计值，本条红',
      mutate: {
        file: 'src/client/workspace/parts/theme/theme-tokens.ts',
        find: "'--db-surface': '#FFFFFF'",
        replace: "'--db-surface': '#FEFEFE'",
        description: '浅色正文底色 token 偏离设计 #FFFFFF',
      },
      run: async ({ page, theme }) => {
        const actual = await page.evaluate(() => {
          const editorNode = document.querySelector('.db-editor .cm-editor')
          const lineNumber = [...document.querySelectorAll('.db-editor .cm-lineNumbers .cm-gutterElement')]
            .find(node => node.textContent.trim())
          return {
            bg: editorNode ? getComputedStyle(editorNode).backgroundColor : '',
            gutterColor: lineNumber ? getComputedStyle(lineNumber).color : '',
          }
        })
        const bgExpected = theme === 'light' ? hexToRgb(design.editorBgLight || design.surface.light) : hexToRgb(design.surface.dark)
        const placeholderExpected = expectedColor(design.placeholder, theme)
        const pass = actual.bg === bgExpected && actual.gutterColor === placeholderExpected
        return { actual: `正文底色=${actual.bg}（期望 ${bgExpected}）行号色=${actual.gutterColor}（期望 ${placeholderExpected}）`, pass }
      },
    },
    {
      id: 'M05-V3', dim: 'V', designRef: 'main-v2 L212（字号 12 / 行高 20）',
      expected: `字号 ${E_FONT_SIZE}px、行高 ${E_LINE_HEIGHT}`,
      mutation: '把 --db-code-size 从 12px 改成 13px → 正文不再等于设计字号，本条红',
      mutate: {
        file: 'src/client/style.css',
        find: '--db-code-size:12px',
        replace: '--db-code-size:13px',
        description: '编辑器正文刻度偏离设计 12px',
      },
      run: async ({ page }) => {
        const actual = await page.evaluate(() => {
          const node = document.querySelector('.db-editor .cm-content')
          if (!node) return { size: 0, line: 0 }
          const style = getComputedStyle(node)
          // line-height 可能由 .cm-scroller 继承；normal 时回退到 scroller 计算值。
          const scroller = document.querySelector('.db-editor .cm-scroller')
          const line = Number.isFinite(parseFloat(style.lineHeight))
            ? parseFloat(style.lineHeight)
            : parseFloat(scroller ? getComputedStyle(scroller).lineHeight : '0')
          return { size: parseFloat(style.fontSize), line }
        })
        return { actual: `fontSize=${actual.size} lineHeight=${actual.line}`, pass: actual.size === E_FONT_SIZE && Math.abs(actual.line - E_LINE_HEIGHT) <= 0.2 }
      },
    },
    {
      id: 'M05-V4', dim: 'V', designRef: 'DESIGN-GAP-D19（设计未定义 --db-selection）',
      expected: '设计缺口 D19：沿用实现现值记录，不计绿也不算红',
      run: async ({ page }) => {
        await content(page).click()
        await page.keyboard.press('Control+a')
        const actual = await page.evaluate(() => {
          const layer = document.querySelector('.db-editor .cm-selectionBackground')
          const token = getComputedStyle(document.querySelector('.db-editor') || document.documentElement).getPropertyValue('--db-selection').trim()
          const probe = document.createElement('span')
          probe.style.color = token
          document.body.append(probe)
          const resolved = getComputedStyle(probe).color
          probe.remove()
          return { selection: layer ? getComputedStyle(layer).backgroundColor : '', token, resolved }
        })
        // D19：设计稿无 --db-selection，不自造设计值；只记录实现现值，runner 不得记绿/红。
        // 事实固定在这里，避免「缺口被描述成设计已定」：
        // 三稿命中 0（main-v2 浅 L9-22 / 深 L33-45、narrow-v2 浅 L9-20、spec-v2 §04 L158 起），
        // 最近的只有网格行选中 --db-row-sel（#EAF1FD/#2F3E56），实现现值与它同色 → 借用而非瞎配。
        // 受影响判据仅本条 V4；旁证 m13-13.css:7 复用同 token（命令编辑器选区），当前无断言覆盖。
        return {
          status: 'DESIGN-GAP-D19',
          actual: `selection=${actual.selection} token=${actual.token}→${actual.resolved}`,
          reason: '设计三稿 --db-selection 命中 0：main-v2 浅色 token 块 L9-22、深色块 L33-45，narrow-v2 浅色 L9-20，spec-v2 §04 语义色表 L158 起，均无该 token；最近的只有网格行选中 --db-row-sel（#EAF1FD/#2F3E56），实现现值与之同色，属借用而非自造。受影响判据仅 V4；旁证 m13-13.css:7 复用同 token（命令编辑器选区），无断言覆盖。',
          guardrail: '维持 designGap：不判绿不判红、不补设计值、不改判据绕过；待设计方补一条 --db-selection 后才可判。',
        }
      },
    },
    {
      id: 'M05-V5', dim: 'V', designRef: 'E §6 V5',
      expected: `最小高 ${E_MIN_HEIGHT}，纵向滚动条不压正文`,
      mutation: '给 .db-editor 加 max-height:100px → 编辑器高度低于设计最小高，本条红',
      mutate: {
        file: 'src/client/style.css',
        find: '.db-editor{min-height:0;flex:1;overflow:hidden}',
        replace: '.db-editor{min-height:0;flex:1;overflow:hidden;max-height:100px}',
        description: '编辑区被压到 100 高（低于设计最小高 120）',
      },
      run: async ({ page }) => {
        const actual = await page.evaluate(() => {
          const scroller = document.querySelector('.db-editor .cm-scroller')
          const contentNode = document.querySelector('.db-editor .cm-content')
          if (!scroller || !contentNode) return null
          const scrollerRect = scroller.getBoundingClientRect()
          const contentRect = contentNode.getBoundingClientRect()
          return {
            height: scrollerRect.height,
            scrollbar: scroller.offsetWidth - scroller.clientWidth,
            overlap: contentRect.right - (scrollerRect.left + scroller.clientLeft + scroller.clientWidth),
          }
        })
        const pass = Boolean(actual) && actual.height >= E_MIN_HEIGHT && actual.overlap <= 0.5
        return { actual: actual ? `高=${actual.height.toFixed(1)} 滚动条=${actual.scrollbar}px 正文越界=${actual.overlap.toFixed(1)}px` : '未取到编辑器', pass }
      },
    },
    {
      // v4.3 契约：旧 `.cm-find` / `.cmf-*` 右上浮层已作废（narrow-v2 L298-299、spec-v2 L724 / L1156），
      // 查找条改为编辑器底部 26 整行条（main-v2 L441-446 `.findbar` + L478-487 `.cm-findbar`）。
      id: 'M05-V6', dim: 'V',
      designRef: 'main-v2 L441-446（.findbar{…height:26px…}）、main-v2 L478-487（.cm-findbar 贴编辑器底）；narrow-v2 L298-299（旧 .cm-find / .cmf-* 右上浮层已作废）；spec-v2 L724、L1156（26 高整行，326×76 已作废）',
      expected: `底部整行条：.cm-panels-bottom 高 ${FIND_BAR.height}（±${FIND_BAR.tolerance}）、position:static、宽 = 编辑器宽、顶边贴 .cm-content 底边（相交面积 0）`,
      mutation: '把 editor.tsx 的 search({ top: false }) 改成 search({ top: true })（面板移到编辑器顶部，class 变 cm-panels-top）→ 本条必红',
      mutate: {
        file: 'src/client/workspace/parts/controls/editor-search.ts',
        find: 'search({top: false}),',
        replace: 'search({top: true}),',
        description: '查找条从编辑器底移到顶（不再是底部整行条）',
      },
      run: async ({ page }) => {
        // 条默认收起：先按用户路径 Ctrl+F 打开，再量几何。
        await openSearch(page)
        await page.locator('.db-editor .cm-panels').first().waitFor({ state: 'attached', timeout: 3000 }).catch(() => {})
        const actual = await page.evaluate(() => {
          // 保留挂载的工作区会留隐藏副本，只认真正占位的可见条。
          const panels = [...document.querySelectorAll('.db-editor .cm-panels')].find(node => node.getClientRects().length > 0)
          const editor = panels?.closest('.cm-editor')
          const contentNode = editor?.querySelector('.cm-content')
          if (!panels || !editor || !contentNode) return null
          const p = panels.getBoundingClientRect()
          const c = contentNode.getBoundingClientRect()
          const e = editor.getBoundingClientRect()
          return {
            bottom: panels.classList.contains('cm-panels-bottom'),
            height: p.height,
            width: p.width,
            editorWidth: e.width,
            position: getComputedStyle(panels).position,
            gap: p.top - c.bottom,
            flush: e.bottom - p.bottom,
            overlap: Math.max(0, Math.min(p.bottom, c.bottom) - Math.max(p.top, c.top)) *
              Math.max(0, Math.min(p.right, c.right) - Math.max(p.left, c.left)),
          }
        })
        if (!actual) return { pass: false, actual: '未找到可见的 .db-editor .cm-panels' }
        const pass = actual.bottom
          && Math.abs(actual.height - FIND_BAR.height) <= FIND_BAR.tolerance
          && actual.position === 'static'
          && Math.abs(actual.width - actual.editorWidth) <= 1
          && Math.abs(actual.gap) <= 0.5
          && Math.abs(actual.flush) <= 0.5
          && actual.overlap === 0
        return {
          actual: `class=cm-panels${actual.bottom ? '-bottom' : '-top'} 高=${actual.height.toFixed(1)}（期望 ${FIND_BAR.height}） 宽=${actual.width.toFixed(1)}/编辑器=${actual.editorWidth.toFixed(1)} position=${actual.position} 贴正文底偏差=${actual.gap.toFixed(1)} 贴编辑器底偏差=${actual.flush.toFixed(1)} 与正文相交面积=${actual.overlap}`,
          pass,
        }
      },
    },
    {
      // 用户 2026-11-15 裁决：关闭（删除）钮前置到最左、条尾提示文字整段删除、
      // 查找框与替换框同列等长并加长（查找列最长 320）。旧 .db-cm-search-foot 已不再生成。
      id: 'M05-V7', dim: 'V',
      designRef: 'main-v2 L441-446（.findbar 单行 26）、L448（.fb-btn 19×19）、L450（三个钩选项内联）、L478-487（.cm-findbar）；用户 2026-11-15：关闭钮前置 / 去提示 / 双框等长加长',
      expected: '关闭钮在最左（left 小于所有其它子元素）；DOM 无 .db-cm-search-foot；三个开关同排（顶边差 ≤1）且不溢出条高；展开替换后查找框与替换框等长（±1）且查找框不短于 120',
      mutation: '把 style.css 里关闭钮的 grid-area:1/1 改成 1/10（关闭钮回到条尾）→ 关闭钮不再是第一列，本条必红',
      mutate: {
        file: 'src/client/style.css',
        find: '.db-workbench :is(.db-editor,.db-nacos-editor) .cm-search>button[name=close]{grid-area:1/1;position:static}',
        replace: '.db-workbench :is(.db-editor,.db-nacos-editor) .cm-search>button[name=close]{grid-area:1/10;position:static}',
        description: '关闭钮移回条尾（不再前置）',
      },
      async run({ page }) {
        await openSearch(page)
        await searchPanel(page).first().waitFor({ state: 'attached', timeout: 3000 }).catch(() => {})
        // 展开替换区才能量两框：开关是原生 button，点击即翻转 aria-pressed。
        await page.locator('.db-editor .cm-search>button.db-cm-replace-toggle').first().click()
        await page.waitForTimeout(120)
        const actual = await page.evaluate(() => {
          const panel = [...document.querySelectorAll('.db-editor .cm-search')].find(node => node.getClientRects().length > 0)
          if (!panel) return null
          const labels = [...panel.children].filter(node => node.tagName === 'LABEL')
          const close = panel.querySelector(':scope > button[name="close"]')
          const search = panel.querySelector(':scope > input[name="search"]')
          const replace = panel.querySelector(':scope > input[name="replace"]')
          const panelRect = panel.getBoundingClientRect()
          const labelRects = labels.map(node => node.getBoundingClientRect())
          const closeRect = close ? close.getBoundingClientRect() : null
          const searchRect = search ? search.getBoundingClientRect() : null
          const replaceRect = replace ? replace.getBoundingClientRect() : null
          const visible = rect => rect.width > 0 && rect.height > 0
          const others = [...panel.children]
            .filter(node => node !== close && node.tagName !== 'BR')
            .map(node => node.getBoundingClientRect())
            .filter(visible)
          return {
            replacing: panel.classList.contains('db-replace-on'),
            hasFoot: Boolean(panel.querySelector('.db-cm-search-foot')),
            closeLeft: closeRect ? closeRect.left : null,
            firstOtherLeft: others.length ? Math.min(...others.map(rect => rect.left)) : null,
            labels: labels.length,
            visibleLabels: labelRects.filter(visible).length,
            topSpread: labelRects.length ? Math.max(...labelRects.map(rect => rect.top)) - Math.min(...labelRects.map(rect => rect.top)) : null,
            overflow: others.length ? Math.max(...others.map(rect => rect.bottom)) - panelRect.bottom : null,
            searchWidth: searchRect ? searchRect.width : null,
            replaceWidth: replaceRect ? replaceRect.width : null,
          }
        })
        if (!actual) return { pass: false, actual: '未找到可见的 .db-editor .cm-search' }
        const closeOk = actual.closeLeft !== null && actual.firstOtherLeft !== null
          && actual.closeLeft <= actual.firstOtherLeft + 0.5
        const rowOk = actual.labels === 3 && actual.visibleLabels === 3
          && actual.topSpread !== null && actual.topSpread <= 1
          && actual.overflow !== null && actual.overflow <= 0.5
        const pairOk = actual.replacing && actual.searchWidth !== null && actual.replaceWidth !== null
          && Math.abs(actual.searchWidth - actual.replaceWidth) <= 1
          && actual.searchWidth >= 120
        return {
          actual: `替换展开=${actual.replacing} 关闭钮 left=${actual.closeLeft?.toFixed(1)} / 其余最左=${actual.firstOtherLeft?.toFixed(1)} 提示元素=${actual.hasFoot ? '仍在' : '已删除'} 开关=${actual.visibleLabels}/${actual.labels} 顶边差=${actual.topSpread?.toFixed(1)} 溢出=${actual.overflow?.toFixed(1)} 查找宽=${actual.searchWidth?.toFixed(1)} 替换宽=${actual.replaceWidth?.toFixed(1)}`,
          pass: closeOk && rowOk && pairOk && !actual.hasFoot,
        }
      },
    },
    {
      id: 'M05-V8', dim: 'V', designRef: 'navicat 17 实测（选区 #D7EACA / 全部命中 #FFFFCD / 当前命中用选区色，均无描边）；用户 D-01「这个边框没必要」',
      expected: '命中高亮零描边（box-shadow/outline/border 全无）；普通命中暖底与当前命中 --db-selection 两档可区分',
      mutation: '把 editor.tsx 的 .cm-searchMatch 重新加回 1px inset 描边 → 命中出现边框，本条红',
      mutate: {
        file: 'src/client/editor.tsx',
        find: "'.cm-searchMatch': { background: 'var(--db-warn-tint)' },",
        replace: "'.cm-searchMatch': { background: 'var(--db-warn-tint)', boxShadow: 'inset 0 0 0 1px var(--db-warn)' },",
        description: '命中重新带上 1px inset 描边',
      },
      run: async ({ page }) => {
        await openSearch(page)
        const input = searchInput(page).first()
        await input.click()
        // CM 查找框只在 change/keyup 提交查询，fill() 只发 input 不会生效：必须走真实按键。
        await page.keyboard.type('name')
        await page.waitForFunction(() => document.querySelectorAll('.db-editor .cm-searchMatch').length >= 2, undefined, { timeout: 3000 }).catch(() => {})
        // CM 只有走一次「下一个」才把某一处标成当前命中（cm-searchMatch-selected）；
        // 不按这一下，所有命中都只是普通命中，两档底色根本无从比较。
        await page.keyboard.press('Enter')
        await page.waitForFunction(() => document.querySelectorAll('.db-editor .cm-searchMatch-selected').length === 1, undefined, { timeout: 3000 }).catch(() => {})
        const actual = await page.evaluate(() => {
          const root = document.querySelector('.db-editor')
          const probe = document.createElement('span')
          probe.style.background = 'var(--db-selection)'
          root.appendChild(probe)
          const selectionRgb = getComputedStyle(probe).backgroundColor
          probe.remove()
          const read = (node) => {
            const cs = getComputedStyle(node)
            return {
              bg: cs.backgroundColor,
              shadow: cs.boxShadow,
              // outline-style:none 时计算 width 仍可能是默认 3px，但不可见：只认 style 为 none/宽度 0 这两种「无描边」。
              outline: cs.outlineStyle === 'none' ? '0px none' : `${cs.outlineWidth} ${cs.outlineStyle}`,
              border: `${cs.borderTopWidth} ${cs.borderLeftWidth}`,
              selected: node.classList.contains('cm-searchMatch-selected'),
            }
          }
          const hits = [...document.querySelectorAll('.db-editor .cm-searchMatch')].map(read)
          const normal = hits.filter(hit => !hit.selected)
          const selected = hits.find(hit => hit.selected) ?? null
          return { selectionRgb, hits: hits.length, normal: normal.length, normalBg: normal[0]?.bg ?? '', selected }
        })
        const boxes = actual.hits > 0
        const noBorder = actual.selected
          ? actual.selected.shadow === 'none' && actual.selected.outline === '0px none' && actual.selected.border === '0px 0px'
          : false
        const twoTones = actual.normal > 0 && !!actual.selected
          && actual.normalBg !== '' && actual.selected.bg === actual.selectionRgb
          && actual.normalBg !== actual.selected.bg
        const pass = boxes && noBorder && twoTones
        return {
          actual: `命中=${actual.hits}（普通 ${actual.normal}）普通底=${actual.normalBg} 当前底=${actual.selected?.bg ?? '—'} --db-selection=${actual.selectionRgb} 当前 shadow=${actual.selected?.shadow ?? '—'} outline=${actual.selected?.outline ?? '—'} border=${actual.selected?.border ?? '—'}`,
          pass,
        }
      },
    },
    {
      id: 'M05-I4', dim: 'I', designRef: '用户 D-02：编辑器面板 × 必须真关闭；Esc 同样关闭；再次打开状态干净',
      expected: '可见 × 关闭钮（title=关闭查找）点击后面板消失、高亮清空、焦点回正文；Ctrl+F 重开时输入值/计数均为空',
      mutation: '把 closeEditorSearch 的 closeSearchPanel(editor) 改成 editor.focus()（只清空不关）→ 点 × 后面板仍在，本条红',
      mutate: {
        file: 'src/client/workspace/parts/controls/editor-search.ts',
        find: '  closeSearchPanel(editor)',
        replace: '  editor.focus()',
        description: '关闭钮只清空不收起面板',
      },
      run: async ({ page }) => {
        await openSearch(page)
        const input = searchInput(page).first()
        await input.click()
        // 同 V8：真实按键才会触发 CM 的 keyup 提交，先造出命中再验「关闭后清空」。
        await page.keyboard.type('name')
        await page.waitForFunction(() => document.querySelectorAll('.db-editor .cm-searchMatch').length > 0, undefined, { timeout: 3000 }).catch(() => {})
        const matchesBefore = await page.locator('.db-editor .cm-searchMatch').count()
        const close = page.locator('.db-editor .cm-search > button[name="close"]').first()
        const title = await close.getAttribute('title').catch(() => null)
        const aria = await close.getAttribute('aria-label').catch(() => null)
        await close.click()
        await page.waitForTimeout(250)
        const afterClose = await page.evaluate(() => ({
          panels: [...document.querySelectorAll('.db-editor .cm-search')].filter(node => node.getClientRects().length > 0).length,
          matches: document.querySelectorAll('.db-editor .cm-searchMatch').length,
          focusInContent: Boolean(document.activeElement?.closest?.('.db-editor .cm-content')),
        }))
        await page.keyboard.press('Control+f')
        await page.waitForTimeout(200)
        const reopened = await page.evaluate(() => {
          const panel = [...document.querySelectorAll('.db-editor .cm-search')].find(node => node.getClientRects().length > 0)
          return {
            visible: !!panel,
            value: panel?.querySelector('input[name="search"]')?.value ?? '',
            count: (document.querySelector('.db-editor .db-cm-search-count')?.textContent ?? '').trim(),
            matches: document.querySelectorAll('.db-editor .cm-searchMatch').length,
          }
        })
        const pass = title === '关闭查找' && aria === '关闭查找' && matchesBefore > 0
          && afterClose.panels === 0 && afterClose.matches === 0 && afterClose.focusInContent
          && reopened.visible && reopened.value === '' && reopened.count === '0 / 0' && reopened.matches === 0
        return {
          actual: `关闭钮 title=${title} aria=${aria}；关闭前命中=${matchesBefore} 关闭后 面板=${afterClose.panels} 命中=${afterClose.matches} 焦点在正文=${afterClose.focusInContent}；重开 可见=${reopened.visible} 值="${reopened.value}" 计数="${reopened.count}" 命中=${reopened.matches}`,
          pass,
        }
      },
    },
    {
      id: 'M05-C1', dim: 'C', designRef: 'main-v2 L213（.kw → --db-sql-keyword）',
      expected: '关键字 token 色 = 设计 --db-sql-keyword',
      mutation: '把浅色 --db-sql-keyword 从 #1D4ED8 改成 #675883 → 本条红',
      mutate: {
        file: 'src/client/workspace/parts/theme/theme-tokens.ts',
        find: "'--db-sql-keyword': '#1D4ED8'",
        replace: "'--db-sql-keyword': '#675883'",
        description: '关键字 token 偏离设计色',
      },
      run: async ({ page, theme }) => {
        const colors = await contentColors(page)
        const expected = expectedColor(design.sqlKeyword, theme)
        return { actual: `关键字色集合含 ${expected}=${colors.includes(expected)}；实测集合 ${JSON.stringify(colors)}`, pass: colors.includes(expected) }
      },
    },
    {
      id: 'M05-C2', dim: 'C', designRef: 'main-v2 L215（.str → --db-sql-string）',
      expected: '字符串 token 色 = 设计 --db-sql-string',
      mutation: '把浅色 --db-sql-string 从 #1F7A45 改成 #47705B → 本条红',
      mutate: {
        file: 'src/client/workspace/parts/theme/theme-tokens.ts',
        find: "'--db-sql-string': '#1F7A45'",
        replace: "'--db-sql-string': '#47705B'",
        description: '字符串 token 偏离设计色',
      },
      run: async ({ page, theme }) => {
        const colors = await contentColors(page)
        const expected = expectedColor(design.sqlString, theme)
        return { actual: `字符串色 ${expected} 命中=${colors.includes(expected)}`, pass: colors.includes(expected) }
      },
    },
    {
      id: 'M05-C3', dim: 'C', designRef: 'main-v2 L216（.num → --db-sql-number）',
      expected: '数字 token 色 = 设计 --db-sql-number',
      mutation: '把浅色 --db-sql-number 从 #B45309 改成 #89602F → 本条红',
      mutate: {
        file: 'src/client/workspace/parts/theme/theme-tokens.ts',
        find: "'--db-sql-number': '#B45309'",
        replace: "'--db-sql-number': '#89602F'",
        description: '数字 token 偏离设计色',
      },
      run: async ({ page, theme }) => {
        const colors = await contentColors(page)
        const expected = expectedColor(design.sqlNumber, theme)
        return { actual: `数字色 ${expected} 命中=${colors.includes(expected)}`, pass: colors.includes(expected) }
      },
    },
    {
      id: 'M05-C4', dim: 'C', designRef: 'main-v2 L217（.cmt → --db-placeholder）',
      expected: '注释 token 色 = 设计 --db-placeholder',
      mutation: '把浅色 --db-placeholder 从 #7C8896 改成 #6E7F76 → 本条红',
      mutate: {
        file: 'src/client/workspace/parts/theme/theme-tokens.ts',
        find: "'--db-placeholder': '#7C8896'",
        replace: "'--db-placeholder': '#6E7F76'",
        description: '注释 token 偏离设计色',
      },
      run: async ({ page, theme }) => {
        const colors = await contentColors(page)
        const expected = expectedColor(design.placeholder, theme)
        return { actual: `注释色 ${expected} 命中=${colors.includes(expected)}`, pass: colors.includes(expected) }
      },
    },
    {
      id: 'M05-F1', dim: 'F', designRef: 'E §6 F1',
      expected: '真实键入 200 字符后正文 = 输入值',
      mutation: '给扩展注入 EditorState.readOnly.of(true) → 键入不落地，本条红',
      mutate: {
        file: 'src/client/editor.tsx',
        find: '      lineNumbers(), history(), drawSelection(), EditorView.lineWrapping, ...interaction.extensions,',
        replace: '      EditorView.editable.of(false), lineNumbers(), history(), drawSelection(), EditorView.lineWrapping, ...interaction.extensions,',
        description: '编辑器被置为只读，200 字符键入不生效',
      },
      run: async ({ page }) => {
        const typed = 'x'.repeat(200)
        await typeIntoEditor(page, typed)
        const text = await editorText(page)
        return { actual: `长度=${text.length} 相等=${text === typed}`, pass: text === typed }
      },
    },
    {
      id: 'M05-F2', dim: 'F', designRef: 'E §6 F2',
      expected: 'Ctrl+Z 撤销后恢复原文',
      mutation: '摘掉产品 history() 扩展（只留浏览器原生撤销）→ Ctrl+Z 不再能恢复到原文，本条红',
      mutate: {
        file: 'src/client/editor.tsx',
        find: 'lineNumbers(), history(), drawSelection()',
        replace: 'lineNumbers(), drawSelection()',
        description: '移除产品 history 扩展，撤销只剩浏览器原生兜底',
      },
      run: async ({ page }) => {
        const original = await editorText(page)
        await typeIntoEditor(page, 'y'.repeat(40))
        const attempts = await undoTo(page, original)
        const text = await editorText(page)
        return { actual: `撤销 ${attempts} 次后相等=${text === original}`, pass: text === original }
      },
    },
    {
      id: 'M05-F3', dim: 'F', designRef: '用户 D-02（条可按需开合）；main-v2 L441-446（.findbar）、L478-487（.cm-findbar）',
      expected: 'Ctrl+F 由 CM 真实注册 1 个 .cm-search（.cm-panels-bottom、五类输入齐全），且 searchPanelExtras 补出计数与可见关闭钮；替换区默认收起，点「替换」开关后在第二行展开（不与查找同行），再点收起',
      mutation: '从扩展列表移除 searchPanelExtras（计数/关闭钮增强路径）→ 面板仍开但无计数与关闭钮，本条红',
      mutate: {
        file: 'src/client/workspace/parts/controls/editor-search.ts',
        find: '    searchPanelExtras(replace),',
        replace: '      // searchPanelExtras,',
        description: '移除查找条增强（计数与关闭钮），面板不再具备可关闭入口',
      },
      run: async ({ page }) => {
        // 条默认收起：按用户路径 Ctrl+F 打开，再验证它确实由 CM 面板容器承载，
        // 这样才排除「脚本/样式注入出一个假 .cm-search」的假绿。
        await openSearch(page)
        const count = await waitForPanel(page)
        const shape = await page.evaluate(() => {
          const panel = [...document.querySelectorAll('.db-editor .cm-search')].find(node => node.getClientRects().length > 0)
          if (!panel) return null
          const host = panel.closest('.cm-panels')
          const close = panel.querySelector(':scope > button[name="close"]')
          return {
            bottom: !!host?.classList.contains('cm-panels-bottom'),
            names: [...panel.querySelectorAll('input')].map(node => node.name).sort().join(','),
            closeTitle: close?.getAttribute('title') ?? '',
            counter: panel.querySelector('.db-cm-search-count')?.textContent?.trim() ?? '',
          }
        })
        const pass = count === 1 && !!shape && shape.bottom
          && shape.names === 'case,re,replace,search,word'
          && shape.closeTitle === '关闭查找' && shape.counter === '0 / 0'
        // 替换区默认收起；点「替换」开关后在第二行展开（用户 2026-11-15 裁决），再点收起。
        const toggle = page.locator('.db-editor .cm-search button.db-cm-replace-toggle').first()
        const replaceShown = () => page.evaluate(() => [...document.querySelectorAll('.db-editor .cm-search > input[name=replace]')]
          .some(node => node.getClientRects().length > 0))
        const hiddenBefore = !(await replaceShown())
        await toggle.click({ timeout: 3000 })
        const pressedOn = await toggle.getAttribute('aria-pressed')
        const shownAfter = await replaceShown()
        const rowLayout = await page.evaluate(() => {
          const panel = [...document.querySelectorAll('.db-editor .cm-search')].find(node => node.getClientRects().length > 0)
          const search = panel?.querySelector(':scope > input[name=search]')
          const replace = panel?.querySelector(':scope > input[name=replace]')
          if (!search || !replace || !replace.getClientRects().length) return null
          const a = search.getBoundingClientRect(); const b = replace.getBoundingClientRect()
          return { below: b.top >= a.bottom - 1, sameLeft: Math.abs(a.left - b.left) <= 1 }
        })
        await toggle.click({ timeout: 3000 })
        const pressedOff = await toggle.getAttribute('aria-pressed')
        const hiddenAfter = !(await replaceShown())
        const replaceToggleOk = hiddenBefore && pressedOn === 'true' && shownAfter && pressedOff === 'false' && hiddenAfter
        const replaceRowOk = !!rowLayout && rowLayout.below && rowLayout.sameLeft
        return { actual: shape ? `面板=${count} 底部容器=${shape.bottom} 输入=${shape.names} 关闭钮=${shape.closeTitle} 计数=${shape.counter} 替换默认收起=${hiddenBefore} 展开=${shownAfter} 替换换行=${rowLayout?.below ?? false} 再收起=${hiddenAfter}` : `面板=${count}`, pass: pass && replaceToggleOk && replaceRowOk }
      },
    },
    {
      id: 'M05-I1', dim: 'I', designRef: '真机实测 2026-11-15（0/0 → 1/1）',
      expected: '查找框真实键入 select 后计数 0/0 → 1/1，高亮 1 处',
      mutation: '把计数文本固定写成 `0 / 0` → 键入后计数不更新，本条红',
      mutate: {
        file: 'src/client/workspace/parts/controls/editor-search.ts',
        find: 'count.textContent = `${current} / ${total}`',
        replace: "count.textContent = '0 / 0'",
        description: '查找计数不再同步真实匹配数',
      },
      run: async ({ page }) => {
        // F1 会把正文替换成 200 个 x，F2 只撤销回「替换后的正文」，夹具原文已不在；
        // I1 需要可预期的匹配数，先用真实按键把正文改成只含一处 select，再打开并清空查找框。
        await content(page).click()
        await page.keyboard.press('Control+a')
        await page.keyboard.type('select 1;')
        await page.waitForTimeout(150)
        await page.keyboard.press('Control+f')
        const count = await waitForPanel(page)
        await searchInput(page).first().click()
        await page.keyboard.press('Control+a')
        await page.keyboard.press('Backspace')
        await page.waitForTimeout(200)
        const before = await readCount(page)
        await page.keyboard.type('select')
        // waitForFunction 的第二个参数是 pageFunction 实参，不是选项；旧写法把 {timeout} 传成实参，
        // 实际按默认 30s 等，runner 20s 判超时，掩盖了真实计数。
        await page.waitForFunction(() => {
          const node = document.querySelector('.db-editor .db-cm-search-count')
          return /\/\s*[1-9]/.test(node?.textContent || '')
        }, undefined, { timeout: 3000 }).catch(() => {})
        const after = await readCount(page)
        const matches = await page.locator('.db-editor .cm-searchMatch').count()
        const pass = count > 0 && before.total === 0 && after.total === 1 && after.current === 1 && matches === 1
        return { actual: `计数 ${before.text}→${after.text} 高亮=${matches}`, pass }
      },
    },
    {
      id: 'M05-I2', dim: 'I', designRef: 'DG-03；E §6 I2',
      expected: 'Ctrl+Alt+F 被产品键位消费（事件 defaultPrevented）；Esc 后焦点回编辑器正文',
      mutation: '把 Mod-Alt-f 改成 return false（不消费按键）→ Ctrl+Alt+F 不再被产品键位处理，本条红',
      mutate: {
        file: 'src/client/workspace/parts/controls/editor-search.ts',
        find: "{key: 'Mod-Alt-f', run: editor => { openEditorSearch(editor); return true }},",
        replace: "{key: 'Mod-Alt-f', run: () => false},",
        description: '摘除 Ctrl+Alt+F 键位绑定',
      },
      run: async ({ page }) => {
        await page.keyboard.press('Escape')
        await page.waitForTimeout(150)
        await content(page).click()
        // 常驻条下「打开」恒真，改判键位本身：CM keymap 命中后会 preventDefault
        // （@codemirror/view runHandlers），在 document 冒泡阶段读到的 defaultPrevented
        // 能区分「产品键位消费了 Ctrl+Alt+F」与「没绑定、事件被放行」。
        await page.evaluate(() => {
          window.__m05I2 = { prevented: null }
          document.addEventListener('keydown', event => {
            if (event.ctrlKey && event.altKey && event.code === 'KeyF') {
              window.__m05I2 = { prevented: event.defaultPrevented }
            }
          })
        })
        await page.keyboard.press('Control+Alt+f')
        const prevented = await page.evaluate(() => window.__m05I2?.prevented === true)
        await page.keyboard.press('Escape')
        await page.waitForTimeout(150)
        const refocused = await focusInContent(page)
        return { actual: `键位被消费=${prevented} Esc 回焦=${refocused}`, pass: prevented === true && refocused }
      },
    },
    {
      id: 'M05-I3', dim: 'I', designRef: 'E §6 I3（Ctrl+Space 切页签后仍可用）',
      expected: '编辑器聚焦时真实按 Ctrl+Space 出现补全列表；切页签往返（查询 1→查询 2→查询 1）后仍出现',
      mutation: '摘掉补全交互扩展（...interaction.extensions）→ Ctrl+Space 不再弹列表，本条红',
      mutate: {
        file: 'src/client/editor.tsx',
        find: 'lineNumbers(), history(), drawSelection(), EditorView.lineWrapping, ...interaction.extensions,',
        replace: 'lineNumbers(), history(), drawSelection(), EditorView.lineWrapping,',
        description: '移除补全交互扩展，Ctrl+Space 无列表',
      },
      run: async ({ page, fixture }) => {
        // 补全工具条的挂载点是 tooltips({parent: document.body})（completion/interaction.ts:40），
        // 不在 .db-editor 内，限定编辑器作用域会永远查不到。
        const list = () => page.locator('.cm-tooltip-autocomplete')
        const visible = async () => list().first().isVisible().catch(() => false)
        const openList = async () => {
          await content(page).click()
          await page.keyboard.press('Control+a')
          await page.keyboard.type('select * from ')
          await page.keyboard.press('Control+Space')
          await list().first().waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
          return visible()
        }
        const tabs = await page.evaluate(() => [...document.querySelectorAll('.db-query-tabs [role=tab]')].map(node => (node.textContent || '').trim()))
        const first = await openList()
        const switched = await fixture.switchTab()
        const afterSwitch = await openList()
        return { actual: `页签=${JSON.stringify(tabs)} 首开=${first} 切换成功=${switched} 切页签后=${afterSwitch}`, pass: switched && first && afterSwitch }
      },
    },
  ]

  return runModule('m05', {
    regions: REGIONS,
    viewports: VIEWPORTS,
    theme: THEMES,
    fixture: {
      kind: 'sqlite-memory',
      sql: FIXTURE_SQL,
      tables: [{ name: 'users', kind: 'BASE TABLE' }],
      // 统一基座：一个活连接 + 一个 SQL 页签，编辑器即挂载；V6 的查找条随编辑器常驻展开。
      build: async () => {
        const base = await createWorkbenchFixture({
          connections: [fixtureConnection({ id: 'm05-mysql-live', name: 'app-mysql', database: 'app', live: true, sql: FIXTURE_SQL })],
          folders: [],
          schemas: ['app'],
          tables: { app: ['users'] },
          columns: [{ name: 'id', type: 'bigint', key: 'PRI', comment: '' }, { name: 'name', type: 'varchar', key: '', comment: '' }],
        })
        return {
          ...base,
          // 575 窄档默认展开连接列表浮层（.db-connection-backdrop 覆盖工作区），先关掉再测编辑器：
          // 否则 Playwright 的点击被浮层拦截，键盘类断言在窄视口全部 20s 超时。
          attach: async page => {
            // 必须调基座的 attach：switchTab() 等页面能力都靠它记住 page，只写自己的 attach 会让它们全部报「尚未 attach」。
            base.attach(page)
            if (page.isClosed()) return
            // 575 窄档左栏是抽屉：整页复位后遮罩是异步出现的，查得太早会漏关，
            // 之后所有点击都被 .db-connection-backdrop 拦到 20s 超时。窄档先等它出现再关。
            if ((page.viewportSize()?.width ?? 0) < 640) {
              const backdrop = page.locator('.db-connection-backdrop')
              await backdrop.first().waitFor({ state: 'visible', timeout: 1500 }).catch(() => {})
              if (await backdrop.count()) await backdrop.first().click({ timeout: 3000 }).catch(() => {})
            }
            await page.waitForTimeout(150)
          },
        }
      },
    },
    checks,
  })
}

run().catch(error => {
  console.error('[m05] 运行失败：', error?.stack || error)
  process.exitCode = 1
})
