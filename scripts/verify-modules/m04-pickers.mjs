/**
 * m04 命令条选择器与下拉浮层 · 22 条（V9 / C3 / F6 / I4）
 *
 * 入口（m00 交付 runner 后）：npm run verify:m04 → node scripts/verify-modules/m04-pickers.mjs
 * 本文件是**用例草稿**：只声明夹具、视口、断言与真实交互链路，宿主启动/注入/清理交给
 * m00 的 `./_runner.mjs`（runModule）。runner 尚未交付时直接 import 会失败，属预期。
 *
 * 契约（假设，m00 若调整需同步本文件）：
 *   runModule(id, { regions, viewports, theme, fixture, checks })
 *   每条 check: { id, dim, expected, designRef, mutation, run(ctx) => { actual, pass } | { actual, status } }
 *   ctx: { page, viewport, theme, fixture }
 *     - fixture.schemas   3 个库（app / sales_ops / x）
 *     - fixture.tables    库 → 5 张表
 *     - fixture.queries   3 条已保存查询（= 左树「查询」分组）
 *     - fixture.failTemplatesOnce() 可选：下一次 template-search 失败（F6 重试用）
 *
 * 硬规则：
 *   - 三态宽度必须靠真实点击/键入制造（打开下拉会清空输入、进入搜索态，这正是缩水根因），
 *     禁止 dispatchEvent 伪造、禁止直接改 DOM style；
 *   - 设计值取自设计稿行号，不在脚本里把实现实测值当设计值（DG-01 的 117/82 是裁决值，单独标注）；
 *   - 每条断言上线前做「改坏 → 红 → 还原 → 复绿」，未做进 unverifiedByMutation[]。
 */
import { readFile } from 'node:fs/promises'
import { runModule } from './_runner.mjs'
import { createWorkbenchFixture, fixtureConnection } from '../lib/acceptance-shared.mjs'

const DESIGN_MAIN = '.trae/documents/ui-redesign-main-v2.html'

/** 设计值：main-v2 L382 .picker-menu（宽 186、底色 --db-panel）；L383 .pm-item（高 23、padding 0 8、等宽 12）。 */
const E_MENU_WIDTH = 186
const E_ITEM_HEIGHT = 23
const E_ITEM_PADDING = '0px 8px'
const E_KEY_HEIGHT = 20
const E_MENU_MAX_HEIGHT = 280
/** DG-01 裁决值（设计未定义外框宽）：基准档 117、窄档 82。
 *  ≤640 的 44 是**外推保护值**（沿用 GA-04-L01 单行护栏），无设计出处，只用于「三态不缩水」判定，不得当设计值引用。 */
const E_PICKER_WIDTH_WIDE = 117
const E_PICKER_WIDTH_NARROW = 82
const E_PICKER_WIDTH_TINY = 44

const VIEWPORTS = [
  { width: 1440, height: 1000 },
  { width: 1024, height: 800 },
  { width: 575, height: 800 },
]
const THEMES = ['light', 'dark']
const REGIONS = ['R-M19', 'R-M20']

const PICKER = {
  schema: '.db-sql-toolbar .db-schema-picker input.db-search-select-input',
  table: '.db-sql-toolbar .db-table-picker input.db-search-select-input',
  query: '.db-sql-toolbar .db-template-toolbar-picker input.db-search-select-input',
}
const MENU = '.db-search-select-menu'
const ITEM = `${MENU} > button[role="option"]`

/** 当前视口应有的 picker 定宽（DG-01 三档）。 */
const pickerWidthFor = width => (width >= 1025 ? E_PICKER_WIDTH_WIDE : width >= 641 ? E_PICKER_WIDTH_NARROW : E_PICKER_WIDTH_TINY)

/** 设计素材解析：token 取 :root 第一段（浅色）与第二段（深色）。 */
async function readDesign() {
  const main = await readFile(DESIGN_MAIN, 'utf8')
  const token = name => [...main.matchAll(new RegExp(`--db-${name}\\s*:\\s*(#[0-9a-fA-F]{3,8})`, 'g'))].map(match => match[1])
  return {
    panel: { light: token('panel')[0], dark: token('panel')[1] },
    rowSel: { light: token('row-sel')[0], dark: token('row-sel')[1] },
    placeholder: { light: token('placeholder')[0], dark: token('placeholder')[1] },
    // L382 的浮层描边是 --db-line-strong，仅记录不判（E §5 未登记该断言）。
    lineStrong: { light: token('line-strong')[0], dark: token('line-strong')[1] },
  }
}

const hexToRgb = hex => {
  const value = hex.replace('#', '')
  const full = value.length === 3 ? value.split('').map(char => char + char).join('') : value
  return `rgb(${parseInt(full.slice(0, 2), 16)}, ${parseInt(full.slice(2, 4), 16)}, ${parseInt(full.slice(4, 6), 16)})`
}

const expectedColor = (pair, theme) => (pair[theme] ? hexToRgb(pair[theme]) : '')

const pickerInput = (page, kind) => page.locator(PICKER[kind]).first()
const menu = page => page.locator(MENU).last()
const items = page => page.locator(ITEM)
const keys = page => page.locator(`${MENU} .db-search-select-keys`).last()

const inputWidth = async (page, kind) => pickerInput(page, kind).evaluate(node => node.getBoundingClientRect().width)

/** 等浮层挂载；不抛错，让断言把「没打开」记成 actual。 */
async function waitForMenu(page) {
  await menu(page).waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
  return menu(page).count()
}

/** 打开指定 picker 的下拉（真实点击）。 */
async function openPicker(page, kind) {
  await pickerInput(page, kind).click()
  return waitForMenu(page)
}

/**
 * 三态宽度：关闭态（有值）→ 打开态（输入被清空，历史缩水点）→ 键入长短两个值。
 * 全流程真实点击 + 真实键入，不伪造事件。
 */
async function threeStateWidths(page, kind) {
  const closed = await inputWidth(page, kind)
  await openPicker(page, kind)
  await page.keyboard.press('Control+a')
  const openedEmpty = await inputWidth(page, kind)
  await page.keyboard.type('app')
  const shortTyped = await inputWidth(page, kind)
  await page.keyboard.type('_ops')
  const longTyped = await inputWidth(page, kind)
  await page.keyboard.press('Escape')
  return { closed, openedEmpty, shortTyped, longTyped }
}

async function run() {
  const design = await readDesign()

  const checks = [
    {
      id: 'M04-V1', dim: 'V', designRef: 'DG-01（设计未定义外框宽，main-v2 L162 只约束 .val）；F 真机基线 117',
      expected: `≥1025 档三 picker 外框定宽 ${E_PICKER_WIDTH_WIDE}，空/短/长三态差 ≤1`,
      mutation: '恢复 field-sizing:content + max-width:96 → 本条红',
      run: async ({ page, viewport }) => {
        if (viewport.width < 1025) return { status: 'NOT-QUANTIFIABLE', actual: `本条只在 ≥1025 档判，当前视口 ${viewport.width}` }
        const rows = []
        let pass = true
        for (const kind of Object.keys(PICKER)) {
          const widths = await threeStateWidths(page, kind)
          const spread = Math.max(...Object.values(widths)) - Math.min(...Object.values(widths))
          const baseOk = Math.abs(widths.closed - E_PICKER_WIDTH_WIDE) <= 1
          pass = pass && spread <= 1 && baseOk
          rows.push(`${kind}:${Object.values(widths).map(value => value.toFixed(2)).join('/')} 极差=${spread.toFixed(2)}`)
        }
        return { actual: rows.join(' | '), pass }
      },
    },
    {
      id: 'M04-V2', dim: 'V', designRef: 'DG-01；真机 117→67.33→52.48 即此项不成立',
      expected: '打开下拉前后外框 width 差 ≤1',
      mutation: '恢复 field-sizing:content → 本条红',
      run: async ({ page }) => {
        const closed = await inputWidth(page, 'schema')
        await openPicker(page, 'schema')
        const opened = await inputWidth(page, 'schema')
        await page.keyboard.press('Escape')
        return { actual: `关闭=${closed.toFixed(2)} 打开=${opened.toFixed(2)} 差=${Math.abs(closed - opened).toFixed(2)}`, pass: Math.abs(closed - opened) <= 1 }
      },
    },
    {
      id: 'M04-V3', dim: 'V', designRef: 'DG-01 分档：≥1025=117 / 641–1024=82 / ≤640=44（外推保护值，无设计出处）',
      expected: '当前视口档位内三 picker 定宽且三态差 ≤1（1024 档 82；575 档 44 仅验「不缩水」）',
      run: async ({ page, viewport }) => {
        const expected = pickerWidthFor(viewport.width)
        const rows = []
        let pass = true
        for (const kind of Object.keys(PICKER)) {
          const widths = await threeStateWidths(page, kind)
          const spread = Math.max(...Object.values(widths)) - Math.min(...Object.values(widths))
          pass = pass && spread <= 1 && Math.abs(widths.closed - expected) <= 1
          rows.push(`${kind}:${Object.values(widths).map(value => value.toFixed(2)).join('/')}`)
        }
        const tier = expected === E_PICKER_WIDTH_WIDE ? '裁决值 117' : expected === E_PICKER_WIDTH_NARROW ? '裁决值 82' : '外推保护值 44（无设计出处）'
        return { actual: `${rows.join(' | ')} 期望=${expected}（${tier}）`, pass }
      },
    },
    {
      id: 'M04-V4', dim: 'V', designRef: 'main-v2 L382 .picker-menu{width:186px}；真机 280/320 过宽',
      expected: `三个 picker 浮层宽均 ${E_MENU_WIDTH}`,
      mutation: 'width:280 改回 280（或模板选择器 320）→ 本条红',
      run: async ({ page }) => {
        const rows = []
        let pass = true
        for (const kind of Object.keys(PICKER)) {
          await openPicker(page, kind)
          const width = await menu(page).evaluate(node => node.getBoundingClientRect().width).catch(() => 0)
          await page.keyboard.press('Escape')
          pass = pass && Math.abs(width - E_MENU_WIDTH) <= 1
          rows.push(`${kind}=${width.toFixed(2)}`)
        }
        return { actual: rows.join(' | '), pass }
      },
    },
    {
      id: 'M04-V5', dim: 'V', designRef: 'main-v2 L383 .pm-item{height:23px}；真机 32（查询浮层无设计行号，按同排 picker 一致）',
      expected: `三个 picker 浮层选项行高均 ${E_ITEM_HEIGHT}`,
      mutation: '行高改回 32 → 本条红',
      run: async ({ page }) => {
        const rows = []
        let pass = true
        for (const kind of Object.keys(PICKER)) {
          await openPicker(page, kind)
          const heights = await items(page).evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height))
          await page.keyboard.press('Escape')
          const bad = heights.filter(height => Math.abs(height - E_ITEM_HEIGHT) > 1)
          pass = pass && heights.length > 0 && bad.length === 0
          rows.push(`${kind}=[${heights.map(height => height.toFixed(1)).join(',')}]`)
        }
        return { actual: rows.join(' | '), pass }
      },
    },
    {
      id: 'M04-V6', dim: 'V', designRef: 'main-v2 L383 .pm-item{padding:0 8px}；真机 6px 8px',
      expected: `选项 padding 为 ${E_ITEM_PADDING}`,
      run: async ({ page }) => {
        await openPicker(page, 'schema')
        const padding = await items(page).first().evaluate(node => {
          const style = getComputedStyle(node)
          return `${style.paddingTop} ${style.paddingRight} ${style.paddingBottom} ${style.paddingLeft}`
        }).catch(() => '')
        await page.keyboard.press('Escape')
        // 上下为 0、左右为 8；四个方向分开判，避免「6px 8px」这种上下多 6 的写法蒙混。
        const values = padding.split(' ').map(text => parseFloat(text))
        const pass = values.length === 4 && values[0] === 0 && values[2] === 0 && values[1] === 8 && values[3] === 8
        return { actual: `padding=${padding}`, pass }
      },
    },
    {
      id: 'M04-V7', dim: 'V', designRef: 'main-v2 L386 .pm-key{height:20px} + L986「3 个库 · 输入可过滤」/ L997「随库加载 · 可搜索」',
      expected: `浮层键盘页脚高 ${E_KEY_HEIGHT} 且文案按设计分档（库=「N 个库 · 输入可过滤」、表=「随库加载 · 可搜索」）`,
      mutation: '删除 .db-search-select-keys 节点，或把文案写回统一「N 项」→ 本条红',
      run: async ({ page }) => {
        await openPicker(page, 'schema')
        const schemaKeys = await keys(page).evaluate(node => ({ height: node.getBoundingClientRect().height, text: node.textContent.trim() })).catch(() => null)
        await page.keyboard.press('Escape')
        await openPicker(page, 'table')
        const tableKeys = await keys(page).evaluate(node => node.textContent.trim()).catch(() => '')
        await page.keyboard.press('Escape')
        const heightOk = Boolean(schemaKeys) && Math.abs(schemaKeys.height - E_KEY_HEIGHT) <= 1
        const schemaCopy = /^\d+ 个库 · 输入可过滤$/.test(schemaKeys?.text ?? '')
        const tableCopy = tableKeys === '随库加载 · 可搜索'
        return { actual: `高=${schemaKeys ? schemaKeys.height.toFixed(1) : '-'} 库文案="${schemaKeys?.text ?? ''}" 表文案="${tableKeys}"`, pass: heightOk && schemaCopy && tableCopy }
      },
    },
    {
      id: 'M04-V8', dim: 'V', designRef: 'main-v2 L382（浮层高度未定义，E §5 取 280 上限）',
      expected: `选项超过 12 项时浮层 ≤${E_MENU_MAX_HEIGHT} 且内部滚动`,
      run: async ({ page, fixture }) => {
        const many = fixture?.schemas?.length >= 12
        if (!many) return { status: 'NOT-QUANTIFIABLE', actual: `夹具库数 ${fixture?.schemas?.length ?? 0} < 12，无法触发滚动` }
        await openPicker(page, 'schema')
        const actual = await menu(page).evaluate(node => {
          const style = getComputedStyle(node)
          return { height: node.getBoundingClientRect().height, scroll: node.scrollHeight > node.clientHeight, overflowY: style.overflowY }
        }).catch(() => null)
        await page.keyboard.press('Escape')
        const pass = Boolean(actual) && actual.height <= E_MENU_MAX_HEIGHT + 1 && actual.scroll && actual.overflowY === 'auto'
        return { actual: actual ? `高=${actual.height.toFixed(1)} 可滚动=${actual.scroll} overflow-y=${actual.overflowY}` : '未取到浮层', pass }
      },
    },
    {
      id: 'M04-V9', dim: 'V', designRef: 'R-N14（575 浮层不出视口）',
      expected: '575 档浮层左右各留 ≥8',
      run: async ({ page, viewport }) => {
        await openPicker(page, 'query')
        const rect = await menu(page).evaluate(node => {
          const box = node.getBoundingClientRect()
          return { left: box.left, right: box.right, width: window.innerWidth }
        }).catch(() => null)
        await page.keyboard.press('Escape')
        if (!rect) return { actual: '未取到浮层', pass: false }
        const pass = rect.left >= 8 && rect.right <= rect.width - 8
        return { actual: `left=${rect.left.toFixed(1)} right=${rect.right.toFixed(1)} 视口=${rect.width}（视口 ${viewport.width}）`, pass }
      },
    },
    {
      id: 'M04-C1', dim: 'C', designRef: 'main-v2 L385 .pm-item.is-active{background:--db-row-sel;font-weight:600}',
      expected: '激活项底色 --db-row-sel、字重 600、字色仍 --db-text',
      mutation: 'is-active 改回 --db-tint/--db-accent → 本条红',
      run: async ({ page, theme }) => {
        await openPicker(page, 'schema')
        const actual = await page.locator(`${ITEM}.is-active`).first().evaluate(node => {
          const style = getComputedStyle(node)
          const probe = document.createElement('span')
          probe.style.color = 'var(--db-text)'
          document.body.append(probe)
          const textColor = getComputedStyle(probe).color
          probe.remove()
          return { bg: style.backgroundColor, weight: style.fontWeight, color: style.color, textColor }
        }).catch(() => null)
        await page.keyboard.press('Escape')
        const expectedBg = expectedColor(design.rowSel, theme)
        const pass = Boolean(actual) && actual.bg === expectedBg && actual.weight === '600' && actual.color === actual.textColor
        return { actual: actual ? `bg=${actual.bg}（期望 ${expectedBg}）字重=${actual.weight} 字色=${actual.color}（--db-text=${actual.textColor}）` : '无激活项', pass }
      },
    },
    {
      id: 'M04-C2', dim: 'C', designRef: 'main-v2 L163 .picker.is-empty .val{color:--db-placeholder}',
      expected: '无值态文字色 --db-placeholder',
      run: async ({ page, theme }) => {
        const color = await pickerInput(page, 'schema').evaluate(node => getComputedStyle(node, '::placeholder').color)
        const expected = expectedColor(design.placeholder, theme)
        return { actual: `placeholder 色=${color}（期望 ${expected}）`, pass: color === expected }
      },
    },
    {
      id: 'M04-C3', dim: 'C', designRef: 'main-v2 L382-383（底色 --db-panel、等宽 12）；真机 #FFFFFF / UI 12',
      expected: '浮层底色 --db-panel、字体等宽 12',
      mutation: '底色改回 --db-overlay-panel → 本条红',
      run: async ({ page, theme }) => {
        await openPicker(page, 'schema')
        const actual = await menu(page).evaluate(node => {
          const style = getComputedStyle(node)
          return { bg: style.backgroundColor, size: parseFloat(style.fontSize), family: style.fontFamily }
        }).catch(() => null)
        await page.keyboard.press('Escape')
        const expectedBg = expectedColor(design.panel, theme)
        const mono = /mono|consolas|courier|menlo/i.test(actual?.family ?? '')
        const pass = Boolean(actual) && actual.bg === expectedBg && actual.size === 12 && mono
        return { actual: actual ? `bg=${actual.bg}（期望 ${expectedBg}）字号=${actual.size} 字族=${actual.family.slice(0, 40)}` : '未取到浮层', pass }
      },
    },
    {
      id: 'M04-F1', dim: 'F', designRef: 'E §5 F1（库列表 = 连接下全部库）',
      expected: '库浮层选项集合 = 夹具 3 个库',
      run: async ({ page, fixture }) => {
        await openPicker(page, 'schema')
        const texts = await items(page).evaluateAll(nodes => nodes.map(node => node.textContent.trim()))
        await page.keyboard.press('Escape')
        const expected = [...(fixture?.schemas ?? [])]
        const same = texts.length === expected.length && expected.every(name => texts.includes(name))
        return { actual: `选项=${JSON.stringify(texts)} 期望=${JSON.stringify(expected)}`, pass: same }
      },
    },
    {
      id: 'M04-F2', dim: 'F', designRef: 'E §5 F2（表列表随库切换）',
      expected: '选 app 后表浮层 5 张表',
      run: async ({ page, fixture }) => {
        await openPicker(page, 'schema')
        await items(page).filter({ hasText: 'app' }).first().click()
        await openPicker(page, 'table')
        const texts = await items(page).evaluateAll(nodes => nodes.map(node => node.textContent.trim()))
        await page.keyboard.press('Escape')
        const expected = (fixture?.tables?.app ?? []).length
        return { actual: `表选项数=${texts.length} 期望=${expected}`, pass: texts.length === expected }
      },
    },
    {
      id: 'M04-F3', dim: 'F', designRef: 'main-v2 L718-742（命令条 picker 有值时不得停留占位符）',
      expected: '库选定后表结构 picker 不再显示占位符（值或候选至少一项非空）',
      run: async ({ page }) => {
        const state = await pickerInput(page, 'table').evaluate(node => ({ value: node.value, placeholder: node.placeholder }))
        await openPicker(page, 'table')
        const count = await items(page).count()
        await page.keyboard.press('Escape')
        const stuck = state.value === '' && count === 0
        return { actual: `表结构值="${state.value}" 候选=${count}`, pass: !stuck }
      },
    },
    {
      id: 'M04-F4', dim: 'F', designRef: 'main-v2 L672-675（查询分组）；E §5 F4',
      expected: '查询浮层项集合 = 左树「查询」分组，差集为空',
      run: async ({ page, fixture }) => {
        if (!fixture?.queries?.length) return { status: 'NOT-QUANTIFIABLE', actual: '夹具未提供已保存查询' }
        await openPicker(page, 'query')
        const texts = await items(page).evaluateAll(nodes => nodes.map(node => node.textContent.trim()))
        await page.keyboard.press('Escape')
        const missing = fixture.queries.filter(title => !texts.some(text => text.includes(title)))
        return { actual: `浮层=${JSON.stringify(texts)} 缺=${JSON.stringify(missing)}`, pass: texts.length > 0 && missing.length === 0 }
      },
    },
    {
      id: 'M04-F5', dim: 'F', designRef: 'DG-04（保留第三 picker）；版本 tag 仅左树 side-tag 有设计（main-v2 L672-675）',
      expected: '第三个「查询」picker 保留、宽度同档；版本 tag 记 DESIGN-GAP',
      note: 'DESIGN-GAP：命令条查询菜单整块无设计，版本 tag 只有左树 side-tag（L672-675）有出处，按裁决不自造 → 本条只判「picker 保留 + 宽度同档」，版本 tag 不计绿也不计红。',
      designGap: ['查询项版本 tag —— 仅左树 side-tag 有设计（main-v2 L672-675），命令条查询菜单无设计出处'],
      run: async ({ page, viewport }) => {
        const widths = []
        for (const kind of Object.keys(PICKER)) widths.push(await inputWidth(page, kind))
        const expectedWidth = pickerWidthFor(viewport.width)
        const sameTier = widths.length === 3 && widths.every(width => Math.abs(width - expectedWidth) <= 1)
        await openPicker(page, 'query')
        const count = await items(page).count()
        await page.keyboard.press('Escape')
        return { actual: `三 picker 宽度=${widths.map(width => width.toFixed(1)).join('/')}（期望 ${expectedWidth}）查询项=${count}；版本 tag=DESIGN-GAP（仅 L672-675 左树有设计）`, pass: count > 0 && sameTier }
      },
    },
    {
      id: 'M04-F6', dim: 'F', designRef: 'E §5 F6（加载失败显示重试）',
      expected: '查询浮层加载失败走公共 ResourceError（同 SearchSelect 的 .db-resource-error）并给「重试加载」入口，点击后恢复候选',
      run: async ({ page, fixture }) => {
        if (typeof fixture?.failTemplatesOnce !== 'function') return { status: 'NOT-QUANTIFIABLE', actual: '夹具未提供 failTemplatesOnce()，无法制造失败态' }
        await fixture.failTemplatesOnce()
        await openPicker(page, 'query')
        const retry = page.locator(`${MENU} button`, { hasText: '重试加载' }).first()
        const visible = await retry.isVisible().catch(() => false)
        if (visible) await retry.click()
        await page.waitForTimeout(300)
        const recovered = await items(page).count()
        await page.keyboard.press('Escape')
        return { actual: `重试入口=${visible} 恢复候选=${recovered}`, pass: visible && recovered > 0 }
      },
    },
    {
      id: 'M04-I1', dim: 'I', designRef: 'E §5 I1（↑↓ 移动、Enter 选中）',
      expected: '打开后 ↓ 高亮首项、Enter 选中并回填值',
      run: async ({ page }) => {
        await pickerInput(page, 'schema').click()
        await waitForMenu(page)
        await page.keyboard.press('ArrowDown')
        const focused = await page.evaluate(() => document.activeElement?.getAttribute('role'))
        await page.keyboard.press('Enter')
        await page.waitForTimeout(120)
        const value = await pickerInput(page, 'schema').inputValue()
        const closed = (await page.locator(MENU).count()) === 0
        return { actual: `焦点 role=${focused} 选中值="${value}" 关闭=${closed}`, pass: focused === 'option' && value !== '' && closed }
      },
    },
    {
      id: 'M04-I2', dim: 'I', designRef: 'E §5 I2（Esc 关闭且焦点回输入框）',
      expected: 'Esc 关闭后 activeElement 为 picker 输入框',
      run: async ({ page }) => {
        await openPicker(page, 'schema')
        await page.keyboard.press('Escape')
        await page.waitForTimeout(120)
        const state = await page.evaluate(() => ({
          closed: document.querySelectorAll('.db-search-select-menu').length === 0,
          focused: document.activeElement?.classList?.contains('db-search-select-input') ?? false,
        }))
        return { actual: `关闭=${state.closed} 回焦=${state.focused}`, pass: state.closed && state.focused }
      },
    },
    {
      id: 'M04-I3', dim: 'I', designRef: 'E §5 I3（点浮层外关闭，不误触下方按钮）',
      expected: '点浮层外关闭且下方按钮点击计数为 0',
      run: async ({ page }) => {
        await page.evaluate(() => {
          window.__m04Clicks = 0
          const probe = document.createElement('button')
          probe.id = 'm04-probe'
          probe.textContent = 'probe'
          probe.style.cssText = 'position:fixed;left:8px;bottom:8px;width:40px;height:24px;z-index:5'
          probe.addEventListener('click', () => { window.__m04Clicks += 1 })
          document.body.append(probe)
        })
        await openPicker(page, 'schema')
        await page.mouse.click(20, page.viewportSize().height - 20)
        await page.waitForTimeout(150)
        const clicks = await page.evaluate(() => window.__m04Clicks ?? 0)
        const closed = (await page.locator(MENU).count()) === 0
        await page.evaluate(() => document.getElementById('m04-probe')?.remove())
        return { actual: `关闭=${closed} 下方点击计数=${clicks}`, pass: closed && clicks === 0 }
      },
    },
    {
      id: 'M04-I4', dim: 'I', designRef: 'DG-01（选中后宽度不变，独立于 V2）',
      expected: '选中某项后 picker 外框宽度与选中前一致（≤1）',
      run: async ({ page }) => {
        const before = await inputWidth(page, 'schema')
        await openPicker(page, 'schema')
        await items(page).first().click()
        await page.waitForTimeout(120)
        const after = await inputWidth(page, 'schema')
        return { actual: `选中前=${before.toFixed(2)} 选中后=${after.toFixed(2)}`, pass: Math.abs(before - after) <= 1 }
      },
    },
  ]

  return runModule('m04', {
    regions: REGIONS,
    viewports: VIEWPORTS,
    theme: THEMES,
    fixture: {
      kind: 'sqlite-memory',
      schemas: ['app', 'sales_ops', 'x'],
      tables: {
        app: ['orders', 'order_items', 'customers', 'products', 'payments'],
        sales_ops: ['daily', 'monthly', 'targets', 'regions', 'channels'],
        x: ['t1', 't2', 't3', 't4', 't5'],
      },
      queries: ['月度销售汇总', '复购率 Top 20', '库存周转'],
      // F6 通过 fixture.failTemplatesOnce() 在页面内武装失败，不需要重建宿主。
      build: () => createWorkbenchFixture({
        // 窄档（575）左栏是覆盖式抽屉，会把工具栏点击全部拦掉；本模块测 SQL 工具条，抽屉保持关闭。
        drawerNarrow: 'closed',
        connections: [fixtureConnection({ id: 'conn-pickers', name: '订单库', sql: 'SELECT * FROM orders' })],
        schemas: ['app', 'sales_ops', 'x'],
        tables: {
          app: ['orders', 'order_items', 'customers', 'products', 'payments'],
          sales_ops: ['daily', 'monthly', 'targets', 'regions', 'channels'],
          x: ['t1', 't2', 't3', 't4', 't5'],
        },
        queries: ['月度销售汇总', '复购率 Top 20', '库存周转'],
      }),
    },
    checks,
  })
}

run().catch(error => {
  console.error('[m04] 运行失败：', error?.stack || error)
  process.exitCode = 1
})
