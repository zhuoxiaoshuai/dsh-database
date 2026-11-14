/**
 * m05 SQL 编辑器与编辑器查找 · 17 条（V5 / C4 / F3 / I3）
 *
 * 入口（m00 交付 runner 后）：npm run verify:m05 → node scripts/verify-modules/m05-editor.mjs
 * 本文件是**用例草稿**：只声明夹具、视口、断言与真实按键链路，宿主启动/注入/清理交给
 * m00 的 `./_runner.mjs`（runModule）。runner 尚未交付时直接 import 会失败，属预期。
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

const DESIGN_MAIN = '.trae/documents/ui-redesign-main-v2.html'
const DESIGN_NARROW = '.trae/documents/ui-redesign-narrow-v2.html'
const REGIONS_PATH = '.trae/documents/ui-verification/regions.json'

/** 设计值（main-v2 L212）：字号 12px / 行高 20px。E §6 原写 13/22.1 已裁定作废。 */
const E_FONT_SIZE = 12
const E_LINE_HEIGHT = 20
const E_MIN_HEIGHT = 120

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
  const token = name => [...main.matchAll(new RegExp(`--db-${name}\\s*:\\s*(#[0-9a-fA-F]{3,8})`, 'g'))].map(match => match[1])
  const gutterMain = Number(/\.gutter\{width:(\d+)px/.exec(main)?.[1] ?? NaN)
  const gutterNarrow = Number(/\.gutter\{width:(\d+)px/.exec(narrow)?.[1] ?? NaN)
  const regionBg = id => regions.find(region => region.id === id)?.design?.bg ?? ''
  /** 查找面板几何：设计 .cm-find（width/border）+ .cmf-row（行高）+ .cmf-foot（底栏）。 */
  const findPanel = source => {
    const block = pattern => new RegExp(pattern + '\\{([^}]*)\\}').exec(source)?.[1] ?? ''
    const px = (text, prop) => Number(new RegExp(`${prop}\\s*:\\s*(\\d+(?:\\.\\d+)?)px`).exec(text)?.[1] ?? NaN)
    const panel = block('\\.cm-find')
    return {
      width: px(panel, 'width'),
      border: Number.isFinite(px(panel, 'border')) ? px(panel, 'border') : 1,
      row: px(block('\\.cmf-row'), 'height'),
      foot: px(block('\\.cmf-foot'), 'height'),
    }
  }
  return {
    gutter: { wide: gutterMain, narrow: gutterNarrow },
    panel: { wide: findPanel(main), narrow: findPanel(narrow) },
    surface: { light: token('surface')[0], dark: token('surface')[1] },
    muted: { light: token('muted')[0], dark: token('muted')[1] },
    placeholder: { light: token('placeholder')[0], dark: token('placeholder')[1] },
    sqlKeyword: { light: token('sql-keyword')[0], dark: token('sql-keyword')[1] },
    sqlString: { light: token('sql-string')[0], dark: token('sql-string')[1] },
    sqlNumber: { light: token('sql-number')[0], dark: token('sql-number')[1] },
    editorBgLight: regionBg('R-M22'),
  }
}

const hexToRgb = hex => {
  const value = hex.replace('#', '')
  const full = value.length === 3 ? value.split('').map(char => char + char).join('') : value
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
      id: 'M05-V1', dim: 'V', designRef: 'main-v2 L210；narrow-v2 L146；E §6 V1',
      expected: '行号栏宽 38；≤1024 档 32（容差 ±1）',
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
        return { status: 'DESIGN-GAP-D19', actual: `selection=${actual.selection} token=${actual.token}→${actual.resolved}` }
      },
    },
    {
      id: 'M05-V5', dim: 'V', designRef: 'E §6 V5',
      expected: `最小高 ${E_MIN_HEIGHT}，纵向滚动条不压正文`,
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
      // 设计缺省见 deviations D38；高度由设计稿 width/行高/底栏/边框运行时推导，不手抄 76/71。
      id: 'M05-V6', dim: 'V', designRef: 'main-v2 L430-431（.cm-find 326 + border 1）、L433（.cmf-row 28）、L440（.cmf-foot 18）；narrow-v2 L251-253/L256',
      expected: '查找面板外框 326×76；≤1024 档 300×71（= 行高×2 + 底栏 + 边框×2，容差 ±1）',
      mutation: '删掉 .cm-search 的 row-gap:0（继承 CM 主题 gap:4px → 高度多 8px）→ 本条红；宽档把 .cm-panels width 改 300 → 本条红',
      run: async ({ page, viewport }) => {
        if ((await searchPanel(page).count()) === 0) {
          await content(page).click()
          await page.keyboard.press('Control+f')
          await waitForPanel(page)
        }
        const actual = await page.evaluate(() => {
          const node = document.querySelector('.db-editor .cm-panels')
          if (!node) return null
          const rect = node.getBoundingClientRect()
          return { width: rect.width, height: rect.height }
        })
        const spec = viewport.width <= 1024 ? design.panel.narrow : design.panel.wide
        const expectedWidth = spec.width
        const expectedHeight = spec.row * 2 + spec.foot + spec.border * 2
        const pass = Boolean(actual)
          && Math.abs(actual.width - expectedWidth) <= 1
          && Math.abs(actual.height - expectedHeight) <= 1
        return {
          actual: actual
            ? `面板=${actual.width.toFixed(1)}×${actual.height.toFixed(1)} 期望=${expectedWidth}×${expectedHeight}（视口 ${viewport.width}）`
            : '未取到 .cm-panels',
          pass,
        }
      },
    },
    {
      id: 'M05-V7', dim: 'V', designRef: 'main-v2 L760-774（快捷键栏独占第三行）；L440 .cmf-foot',
      expected: '快捷键栏顶边 ≥ 所有开关(label)底边，间距 ≥0；开关 3 个、底栏 1 条',
      mutation: '把 .db-cm-search-foot 改回 grid-area:1/…（与 Aa/.*/W 同格重叠）→ 本条红',
      run: async ({ page }) => {
        if ((await searchPanel(page).count()) === 0) {
          await content(page).click()
          await page.keyboard.press('Control+f')
          await waitForPanel(page)
        }
        const actual = await page.evaluate(() => {
          const foot = document.querySelector('.db-editor .cm-search > .db-cm-search-foot')
          const labels = [...document.querySelectorAll('.db-editor .cm-search > label')]
          if (!foot) return { foot: 0, labels: labels.length }
          const footRect = foot.getBoundingClientRect()
          const bottoms = labels.map(node => node.getBoundingClientRect().bottom)
          return {
            foot: 1,
            labels: labels.length,
            footTop: footRect.top,
            labelBottom: bottoms.length ? Math.max(...bottoms) : null,
            text: (foot.textContent || '').trim(),
          }
        })
        const pass = actual.foot === 1 && actual.labels === 3
          && actual.labelBottom !== null && actual.footTop - actual.labelBottom >= 0
        return {
          actual: actual.foot
            ? `底栏 top=${actual.footTop.toFixed(1)} 开关=${actual.labels} 最大底边=${actual.labelBottom?.toFixed(1)} 间距=${(actual.footTop - actual.labelBottom).toFixed(1)} 文本="${actual.text}"`
            : `底栏缺失，开关=${actual.labels}`,
          pass,
        }
      },
    },
    {
      id: 'M05-C1', dim: 'C', designRef: 'main-v2 L213（.kw → --db-sql-keyword）',
      expected: '关键字 token 色 = 设计 --db-sql-keyword',
      run: async ({ page, theme }) => {
        const colors = await contentColors(page)
        const expected = expectedColor(design.sqlKeyword, theme)
        return { actual: `关键字色集合含 ${expected}=${colors.includes(expected)}；实测集合 ${JSON.stringify(colors)}`, pass: colors.includes(expected) }
      },
    },
    {
      id: 'M05-C2', dim: 'C', designRef: 'main-v2 L215（.str → --db-sql-string）',
      expected: '字符串 token 色 = 设计 --db-sql-string',
      run: async ({ page, theme }) => {
        const colors = await contentColors(page)
        const expected = expectedColor(design.sqlString, theme)
        return { actual: `字符串色 ${expected} 命中=${colors.includes(expected)}`, pass: colors.includes(expected) }
      },
    },
    {
      id: 'M05-C3', dim: 'C', designRef: 'main-v2 L216（.num → --db-sql-number）',
      expected: '数字 token 色 = 设计 --db-sql-number',
      run: async ({ page, theme }) => {
        const colors = await contentColors(page)
        const expected = expectedColor(design.sqlNumber, theme)
        return { actual: `数字色 ${expected} 命中=${colors.includes(expected)}`, pass: colors.includes(expected) }
      },
    },
    {
      id: 'M05-C4', dim: 'C', designRef: 'main-v2 L217（.cmt → --db-placeholder）',
      expected: '注释 token 色 = 设计 --db-placeholder',
      run: async ({ page, theme }) => {
        const colors = await contentColors(page)
        const expected = expectedColor(design.placeholder, theme)
        return { actual: `注释色 ${expected} 命中=${colors.includes(expected)}`, pass: colors.includes(expected) }
      },
    },
    {
      id: 'M05-F1', dim: 'F', designRef: 'E §6 F1',
      expected: '真实键入 200 字符后正文 = 输入值',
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
      mutation: '删 history() 或把键入标成不可撤销注解 → 本条红',
      run: async ({ page }) => {
        const original = await editorText(page)
        await typeIntoEditor(page, 'y'.repeat(40))
        const attempts = await undoTo(page, original)
        const text = await editorText(page)
        return { actual: `撤销 ${attempts} 次后相等=${text === original}`, pass: text === original }
      },
    },
    {
      id: 'M05-F3', dim: 'F', designRef: 'DG-03；deviations D14',
      expected: '编辑器聚焦时真实按 Ctrl+F → .cm-search ≥1 且查找输入框获焦',
      mutation: '从 keymap 删除 ...searchKeymap → 本条红（2026-11-15 已做，见 reports/region GA-05）',
      run: async ({ page }) => {
        await content(page).click()
        await page.keyboard.press('Control+f')
        const count = await waitForPanel(page)
        const focused = await searchInput(page).first().evaluate(node => node === document.activeElement).catch(() => false)
        return { actual: `面板=${count} 输入聚焦=${focused}`, pass: count > 0 && focused }
      },
    },
    {
      id: 'M05-I1', dim: 'I', designRef: '真机实测 2026-11-15（0/0 → 1/1）',
      expected: '查找框真实键入 select 后计数 0/0 → 1/1，高亮 1 处',
      run: async ({ page }) => {
        // 承接 F3 打开的面板；若上一条未开则先真实按 Ctrl+F。
        let count = await searchPanel(page).count()
        if (!count) {
          await content(page).click()
          await page.keyboard.press('Control+f')
          count = await waitForPanel(page)
        }
        const before = await readCount(page)
        await searchInput(page).first().click()
        await page.keyboard.type('select')
        await page.waitForFunction(() => {
          const node = document.querySelector('.db-editor .db-cm-search-count')
          return /\/\s*[1-9]/.test(node?.textContent || '')
        }, { timeout: 3000 }).catch(() => {})
        const after = await readCount(page)
        const matches = await page.locator('.db-editor .cm-searchMatch').count()
        const pass = count > 0 && before.total === 0 && after.total === 1 && after.current === 1 && matches === 1
        return { actual: `计数 ${before.text}→${after.text} 高亮=${matches}`, pass }
      },
    },
    {
      id: 'M05-I2', dim: 'I', designRef: 'DG-03；E §6 I2',
      expected: 'Ctrl+Alt+F 打开同一面板；Esc 关闭后焦点回编辑器',
      mutation: '删除 Mod-Alt-f → 本条红',
      run: async ({ page }) => {
        await page.keyboard.press('Escape')
        await page.waitForTimeout(200)
        await content(page).click()
        await page.keyboard.press('Control+Alt+f')
        const opened = await waitForPanel(page)
        await page.keyboard.press('Escape')
        await page.waitForTimeout(200)
        const closed = (await searchPanel(page).count()) === 0
        const refocused = await focusInContent(page)
        return { actual: `打开=${opened} Esc关闭=${closed} 回焦=${refocused}`, pass: opened === 1 && closed && refocused }
      },
    },
    {
      id: 'M05-I3', dim: 'I', designRef: 'E §6 I3（Ctrl+Space 切页签后仍可用）',
      expected: '编辑器聚焦时真实按 Ctrl+Space 出现补全列表；切页签往返后仍出现',
      run: async ({ page, fixture }) => {
        const visible = async () => page.locator('.db-editor .cm-tooltip-autocomplete').first().isVisible().catch(() => false)
        const openList = async () => {
          await content(page).click()
          await page.keyboard.press('Control+a')
          await page.keyboard.type('select * from ')
          await page.keyboard.press('Control+Space')
          await page.locator('.db-editor .cm-tooltip-autocomplete').first().waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
          return visible()
        }
        const first = await openList()
        if (typeof fixture?.switchTab !== 'function') {
          return { status: 'NOT-QUANTIFIABLE', actual: '夹具未提供 switchTab()，无法制造切页签；首开补全=' + first }
        }
        await fixture.switchTab()
        const afterSwitch = await openList()
        return { actual: `首开=${first} 切页签后=${afterSwitch}`, pass: first && afterSwitch }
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
      // I3 需要「切到另一个页签再切回」；runner 落成后注入。
      switchTab: undefined,
    },
    checks,
  })
}

run().catch(error => {
  console.error('[m05] 运行失败：', error?.stack || error)
  process.exitCode = 1
})
