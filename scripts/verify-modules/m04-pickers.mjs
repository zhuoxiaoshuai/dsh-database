/**
 * m04 命令条选择器与下拉浮层 · 24 条（V9 / C3 / F6 / I4；V7→V7+V7g、F5→F5+F5g 按逻辑/几何维度拆分）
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

/** 设计值：main-v2 L413 .picker-menu（宽 186、底色 --db-panel）；L414 .pm-item（高 23、padding 0 8、等宽 12）。 */
const E_MENU_WIDTH = 186
const E_ITEM_HEIGHT = 23
const E_ITEM_PADDING = '0px 8px'
const E_KEY_HEIGHT = 20
/** DG-01 裁决值（设计未定义外框宽）：基准档 117、窄档 82。
 *  ≤640 的 44 是**外推保护值**（沿用 GA-04-L01 单行护栏），无设计出处，只用于「三态不缩水」判定，不得当设计值引用。 */
const E_PICKER_WIDTH_WIDE = 117
const E_PICKER_WIDTH_NARROW = 82
const E_PICKER_WIDTH_TINY = 44

/** 设计缺口 D48：选定库后回填表名 —— 三稿与模块文档均无原文，按实现现状登记，不判红。 */
const DESIGN_GAP_D48 = {
  id: 'DESIGN-GAP-D48',
  title: '选定库后自动回填表名',
  reason: 'main-v2 / narrow-v2 / spec-v2 三稿与 m04 模块文档均无「选定库后回填表名」原文，按实现现状（不回填）登记',
  keep: '实现现值：选库后表 picker 值保持为空',
  guardrail: '不立红项、不改产品；表浮层候选必须随所选库切换（由 M04-F2 判）',
}

/** 设计缺口 D49：查询项版本 tag —— 设计稿与本实现均无此元素，不判绿也不判红。 */
const DESIGN_GAP_D49 = {
  id: 'DESIGN-GAP-D49',
  title: '查询项版本 tag',
  reason: '设计稿与本实现均无此元素（原引 main-v2 L672-675 实为任务条 .task-new，见 deviations D45），不要求',
  keep: '实现现值：查询浮层选项无版本 tag',
  guardrail: '若后续新增版本 tag，需先补设计原文再立断言',
}


const VIEWPORTS = [
  { width: 1440, height: 1000 },
  { width: 1024, height: 800 },
  { width: 575, height: 800 },
]
const THEMES = ['light', 'dark']
const REGIONS = ['R-M19', 'R-M20']

// 三类 picker 的宿主不同，改刀前先认准：
//   schema / table → src/client/workspace/parts/controls/search-select.tsx（候选 = filtered，走 filtered.slice(0,40)）
//   query          → src/client/sql-toolbar-template-picker.tsx（候选 = 自己的 items 状态，来自 bridge.templates）
// 注意：`onMore` 全仓只有 src/client/kafka/builder-candidates.tsx 传，本组三个 picker 都不传，
// 因此 search-select 的 `onMore ? filtered : filtered.slice(0,40)` 在本组恒走 slice 分支——别再去 onMore 上找刀。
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
    // L413 的浮层描边是 --db-line-strong，仅记录不判（E §5 未登记该断言）。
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

/** 打开浮层量左右边界后按 Esc 关闭；取不到浮层返回 null（交给断言记 actual）。 */
async function measureMenuBounds(page, kind) {
  const opened = await openPicker(page, kind)
  if (!opened) return null
  const rect = await menu(page).evaluate(node => {
    const box = node.getBoundingClientRect()
    return { left: box.left, right: box.right, inner: window.innerWidth }
  }).catch(() => null)
  await page.keyboard.press('Escape')
  return rect
}

/**
 * 隔离宿主：主夹具固定 3 库（F1/F2/F4 的集合/计数断言依赖它），需要别的数据形态时自建一个宿主，用完即清。
 * 不需要失败注入，故不 attach，只借宿主 UI。
 */
async function withIsolatedHost(page, options, run) {
  const isolated = await createWorkbenchFixture(options)
  // 必须用独立 context：只关 page 时 Chromium 仍保留 keep-alive 连接，
  // fixture 的 server.close() 会一直等连接断开（实测卡满 60s，把断言拖成「超时」）。
  const viewport = page.viewportSize()
  const context = await page.context().browser().newContext(viewport ? { viewport } : {})
  try {
    const local = await context.newPage()
    await local.goto(isolated.url)
    await local.waitForSelector('[data-instance=main]')
    return await run(local, isolated)
  } finally {
    await context.close()
    await isolated.cleanup()
  }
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
      mutate: {
        file: 'src/client/style.css',
        find: 'field-sizing:fixed;width:117px;min-width:117px;max-width:117px',
        replace: 'field-sizing:content;max-width:96px',
        description: '取消定宽（117 → 内容自适应 + max-width:96）→ 空/短/长三态宽度拉开 → 本条红',
      },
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
      mutate: {
        file: 'src/client/style.css',
        find: 'field-sizing:fixed;width:117px;min-width:117px;max-width:117px',
        replace: 'field-sizing:content;max-width:96px',
        description: '取消定宽（117 → 内容自适应）→ 关闭态有值、打开态被清空，前后宽度不等 → 本条红',
      },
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
      mutation: '中档宽度 82→92（只动水平）→ 1024 档读数偏离该档期望 → 本条红',
      mutate: {
        file: 'src/client/style.css',
        find: 'width:82px;min-width:82px;max-width:82px',
        replace: 'width:92px;min-width:92px;max-width:92px',
        description: '641–1024 档定宽 82→92 → 1024 档三 picker 宽度不符档位 → 本条红',
      },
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
      id: 'M04-V4', dim: 'V', designRef: 'main-v2 L413 .picker-menu{width:186px}；真机 280/320 过宽',
      expected: `三个 picker 浮层宽均 ${E_MENU_WIDTH}`,
      mutation: 'width:280 改回 280（或模板选择器 320）→ 本条红',
      mutate: {
        file: 'src/client/sql-toolbar-template-picker.tsx',
        find: "surface:menu,width:186,align:'start'",
        replace: "surface:menu,width:320,align:'start'",
        description: '查询浮层宽 186→320 → 三个 picker 不再同宽 → 本条红',
      },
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
      id: 'M04-V5', dim: 'V', designRef: 'main-v2 L414 .pm-item{height:23px}；真机 32（查询浮层无设计行号，按同排 picker 一致）',
      expected: `三个 picker 浮层选项行高均 ${E_ITEM_HEIGHT}`,
      mutation: '行高改回 32 → 本条红',
      mutate: {
        file: 'src/client/style.css',
        find: 'height:23px;min-height:23px;padding:0 8px;line-height:23px',
        replace: 'height:32px;min-height:32px;padding:0 8px;line-height:32px',
        description: '选项行高 23→32 → 三个浮层选项高度读数 32 → 本条红',
      },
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
      id: 'M04-V6', dim: 'V', designRef: 'main-v2 L414 .pm-item{padding:0 8px}；真机 6px 8px',
      expected: `选项 padding 为 ${E_ITEM_PADDING}`,
      mutation: '左右内距 8→6（只动水平）→ paddingLeft/Right 读数 6 → 本条红',
      mutate: {
        file: 'src/client/style.css',
        find: 'padding:0 8px;line-height:23px;font-family:var(--db-mono,Consolas,monospace)',
        replace: 'padding:0 6px;line-height:23px;font-family:var(--db-mono,Consolas,monospace)',
        description: '选项左右内距 8→6（纵向上内距仍为 0）→ padding 四向读数不符 → 本条红',
      },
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
      id: 'M04-V7', dim: 'V', designRef: 'main-v2 L986「3 个库 · 输入可过滤」/ L997「随库加载 · 可搜索」',
      expected: '浮层键盘页脚文案按设计分档（库=「N 个库 · 输入可过滤」、表=「随库加载 · 可搜索」）',
      note: '拆分留痕：原 M04-V7 同时判「页脚高 20 + 文案分档」，几何维度已拆到 M04-V7g，本条只判逻辑维度。',
      mutate: {
        file: 'src/client/sql-toolbar-schema-table.tsx',
        find: 'keysHint={`${schemaOptions.length} 个库 · 输入可过滤`}',
        replace: 'keysHint={`${schemaOptions.length} 项`}',
        description: '库浮层页脚文案写回统一「N 项」→ 本条红（逻辑维度）',
      },
      run: async ({ page }) => {
        await openPicker(page, 'schema')
        const schemaText = await keys(page).evaluate(node => node.textContent.trim()).catch(() => '')
        await page.keyboard.press('Escape')
        await openPicker(page, 'table')
        const tableText = await keys(page).evaluate(node => node.textContent.trim()).catch(() => '')
        await page.keyboard.press('Escape')
        const schemaCopy = /^\d+ 个库 · 输入可过滤$/.test(schemaText)
        const tableCopy = tableText === '随库加载 · 可搜索'
        return { actual: `库文案="${schemaText}" 表文案="${tableText}"`, pass: schemaCopy && tableCopy }
      },
    },
    {
      id: 'M04-V7g', dim: 'V', designRef: 'main-v2 L417 .pm-key{height:20px}',
      expected: `浮层键盘页脚高 ${E_KEY_HEIGHT}`,
      note: '几何维度（自 M04-V7 拆出）；取值为样式，取证需等样式写锁释放。',
      mutate: {
        file: 'src/client/style.css',
        find: 'height:20px;padding:0 8px;border-top:1px solid var(--db-line);font-size:9px',
        replace: 'height:24px;padding:0 8px;border-top:1px solid var(--db-line);font-size:9px',
        description: '页脚高 20→24 → 本条红（第 2 类，等样式窗口）',
      },
      run: async ({ page }) => {
        await openPicker(page, 'schema')
        const height = await keys(page).evaluate(node => node.getBoundingClientRect().height).catch(() => null)
        await page.keyboard.press('Escape')
        return { actual: `高=${height === null ? '-' : height.toFixed(1)}`, pass: height !== null && Math.abs(height - E_KEY_HEIGHT) <= 1 }
      },
    },
    {
      id: 'M04-V8', dim: 'V', designRef: 'main-v2 L413（浮层高度设计未定义；原「≤280」判据已作废）',
      expected: '13 个库时浮层：候选超出可用高度必须真可滚动（scrollHeight>clientHeight 且 overflow-y:auto），且上下边界不越出视口（实现不变式，无设计依据）',
      note: '【判据作废留痕】原判据「13 个库时浮层 ≤280 且内部滚动」中的 280 来自实现 src/client/style.css 的 '
        + '`.db-search-select-menu{...max-height:280px;overflow:auto...}`；main-v2 / narrow-v2 / spec-v2 三稿均无该原文'
        + '（main-v2 L413 .picker-menu 只有 width/border/background/shadow）→ 拿自家常量当设计判据等于自证，已作废。'
        + '替代判据是实现不变式（无设计依据）：可滚动 + 不越视口上下边界。'
        + '实测根因：浮层高度由 floating-surface.tsx 的内联 maxHeight = Math.min(desired, below) 决定，内联值覆盖 CSS 的 max-height，'
        + '故 CSS 的 280 实际不生效（13 项实测 319），本轮不再拿它判红。'
        + '仅 1440 档实跑，其余档具名 NQ。',
      mutation: '等样式写锁释放后取证：把 style.css 该规则的 overflow:auto 改成 overflow:visible → 可滚动/overflow-y 判据红（第 2 类）',
      mutate: {
        file: 'src/client/style.css',
        find: '.db-search-select-menu{box-sizing:border-box;max-height:280px;overflow:auto;padding:4px',
        replace: '.db-search-select-menu{box-sizing:border-box;max-height:280px;overflow:visible;padding:4px',
        description: '浮层不再内部滚动 → 可滚动/overflow-y 判据红（第 2 类，等样式窗口）',
      },
      run: async ({ page, viewport }) => {
        if (viewport.width !== 1440) {
          return { status: 'NOT-QUANTIFIABLE', actual: `仅 1440 档实跑；当前 ${viewport.width} 未跑（13 库隔离夹具每次需重新打包，6 次成本过高）` }
        }
        const many = Array.from({ length: 13 }, (_, index) => `db${String(index + 1).padStart(2, '0')}`)
        const actual = await withIsolatedHost(page, {
          drawerNarrow: 'closed',
          connections: [fixtureConnection({ id: 'conn-m04-v8', name: '多库连接', sql: 'SELECT 1' })],
          schemas: many,
          tables: Object.fromEntries(many.map(name => [name, ['t1']])),
          queries: ['q1'],
        }, async local => {
          await openPicker(local, 'schema')
          return menu(local).evaluate(node => {
            const box = node.getBoundingClientRect()
            return {
              top: box.top,
              bottom: box.bottom,
              innerHeight: window.innerHeight,
              scrollHeight: node.scrollHeight,
              clientHeight: node.clientHeight,
              overflowY: getComputedStyle(node).overflowY,
            }
          }).catch(() => null)
        })
        if (!actual) return { actual: '未取到浮层', pass: false }
        const scrollable = actual.scrollHeight > actual.clientHeight
        const inViewport = actual.top >= 0 && actual.bottom <= actual.innerHeight + 1
        const pass = scrollable && actual.overflowY === 'auto' && inViewport
        return {
          actual: `库数=13 高=${(actual.bottom - actual.top).toFixed(1)} 可滚动=${scrollable}`
            + `（scrollHeight=${actual.scrollHeight}/clientHeight=${actual.clientHeight}） overflow-y=${actual.overflowY}`
            + ` top=${actual.top.toFixed(1)} bottom=${actual.bottom.toFixed(1)} 视口高=${actual.innerHeight}`,
          pass,
        }
      },
    },
    {
      id: 'M04-V9', dim: 'V', designRef: 'R-N14（575 浮层不出视口）',
      expected: '575 档浮层左右各留 ≥8（480 档仅作夹紧逻辑取证件，无设计依据）',
      note: '两档判的不是同一件事：575 档是设计句档位，判「浮层不出视口」（设计判据，照原判）；'
        + '480 档是追加取证件（无设计依据），判「夹紧机制本身是否真的生效」。'
        + '根因：实测 575 档 321+186=507 < 567，右界夹紧未触发，去掉 Math.min 也不会越界；'
        + '故在 575 原位判定之外，另在 480 档真实测量一次（未夹紧会溢出 35px），专供变异取证。'
        + '两档都按「左右各留 ≥8」判；480 档结果单列在 actual 的【取证件·无设计依据】里。',
      mutate: {
        file: 'src/client/workspace/parts/overlay/floating-surface.tsx',
        find: 'Math.max(left,Math.min(x,right-actualWidth))',
        replace: 'Math.max(left,x)',
        description: '去掉右界夹紧（Math.min）→ 480 取证件越界 → 本条红（575 设计档本身不需夹紧，取不到红）',
      },
      run: async ({ page, viewport }) => {
        const designRect = await measureMenuBounds(page, 'query')
        let evidence = null
        const evidenceScene = viewport.width === 575
        if (evidenceScene) {
          await page.setViewportSize({ width: 480, height: viewport.height })
          await page.waitForFunction(() => window.innerWidth === 480)
          // 这里清焦点，是为了让 480 档能干净地量「夹紧几何」，而不是让 575 档的焦点状态漏进来。
          // 该 blur 绕过了真实交互缺陷——Esc 关闭后点输入框不会重开（浮层只有 onChange/onFocus 入口，无 onClick）——
          // 已登记 D51（deviations.md）；产品补 onClick 打开入口后，本夹具不再需要 blur。
          await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
          evidence = await measureMenuBounds(page, 'query')
          await page.setViewportSize(viewport)
          await page.waitForFunction(width => window.innerWidth === width, viewport.width)
        }
        if (!designRect) return { actual: '未取到浮层', pass: false }
        const inBounds = rect => rect.left >= 8 && rect.right <= rect.inner - 8
        const designPass = inBounds(designRect)
        // 取证件只有在真取到浮层时才谈绿：null 一律判红，不许「没测到 = 放行」。
        // 该分支只在 575 档进入；1440/1024 档 evidence 恒为 null 但不走这里，原路径行为不变。
        if (evidenceScene && !evidence) {
          return { actual: `left=${designRect.left.toFixed(1)} right=${designRect.right.toFixed(1)} 视口=${designRect.inner}（设计档 ${viewport.width}） ｜【取证件·无设计依据】480 取证件未取到浮层 → 判红`, pass: false }
        }
        const evidencePass = evidence ? inBounds(evidence) : true
        const evidenceText = evidence ? ` ｜【取证件·无设计依据】480: left=${evidence.left.toFixed(1)} right=${evidence.right.toFixed(1)} 视口=${evidence.inner}` : ' ｜取证件：本档不测'
        return { actual: `left=${designRect.left.toFixed(1)} right=${designRect.right.toFixed(1)} 视口=${designRect.inner}（设计档 ${viewport.width}）${evidenceText}`, pass: designPass && evidencePass }
      },
    },
    {
      id: 'M04-C1', dim: 'C', designRef: 'main-v2 L416 .pm-item.is-active{background:--db-row-sel;font-weight:600}',
      expected: '激活项底色 --db-row-sel、字重 600、字色仍 --db-text',
      mutation: 'is-active 改回 --db-tint/--db-accent → 本条红',
      mutate: {
        file: 'src/client/workspace/parts/controls/search-select.tsx',
        find: "className={name === value ? 'is-active' : ''} title={name}",
        replace: "className={name === value ? 'is-active' : ''} style={{color:'var(--db-muted)'}} title={name}",
        description: '浮层选项字色改成 --db-muted（等价于 is-active 字色偏离 --db-text）→ 本条红',
      },
      run: async ({ page, theme }) => {
        await openPicker(page, 'schema')
        const actual = await page.locator(`${ITEM}.is-active`).first().evaluate(node => {
          const style = getComputedStyle(node)
          // 浮层是 createPortal(…, document.body)，祖先链里没有 .db-workbench，token 是内联在浮层根节点上的
          // （search-select.tsx 给浮层挂了 theme.style）。探针挂 body 取不到 --db-text，会解析成 rgb(0,0,0)，
          // 把「字色正确」误判成红（本轮 m04-C1 假红根因）。探针必须挂到真正承载变量的浮层根节点内。
          const host = node.closest('.db-search-select-menu') ?? node.parentElement ?? document.body
          const probe = document.createElement('span')
          probe.style.cssText = 'position:absolute;width:0;height:0;color:var(--db-text)'
          host.append(probe)
          const textColor = getComputedStyle(probe).color
          probe.remove()
          return { bg: style.backgroundColor, weight: style.fontWeight, color: style.color, textColor, host: host.className }
        }).catch(() => null)
        await page.keyboard.press('Escape')
        const expectedBg = expectedColor(design.rowSel, theme)
        const pass = Boolean(actual) && actual.bg === expectedBg && actual.weight === '600' && actual.color === actual.textColor
        return { actual: actual ? `bg=${actual.bg}（期望 ${expectedBg}）字重=${actual.weight} 字色=${actual.color}（--db-text=${actual.textColor}，探针宿主=${actual.host}）` : '无激活项', pass }
      },
    },
    {
      id: 'M04-C2', dim: 'C', designRef: 'main-v2 L163 .picker.is-empty .val{color:--db-placeholder}',
      expected: '无值态文字色 --db-placeholder',
      mutation: 'placeholder 色 --db-placeholder→--db-muted → 本条红',
      mutate: {
        file: 'src/client/style.css',
        find: '.db-workbench input:not([type=checkbox])::placeholder,.db-workbench textarea::placeholder{color:var(--db-placeholder);-webkit-text-fill-color:var(--db-placeholder);opacity:.55}',
        replace: '.db-workbench input:not([type=checkbox])::placeholder,.db-workbench textarea::placeholder{color:var(--db-muted);-webkit-text-fill-color:var(--db-muted);opacity:.55}',
        description: 'placeholder 色 --db-placeholder(#7C8896)→--db-muted(#5F6B78) → 两主题读数都变 → 本条红',
      },
      run: async ({ page, theme }) => {
        const color = await pickerInput(page, 'schema').evaluate(node => getComputedStyle(node, '::placeholder').color)
        const expected = expectedColor(design.placeholder, theme)
        return { actual: `placeholder 色=${color}（期望 ${expected}）`, pass: color === expected }
      },
    },
    {
      id: 'M04-C3', dim: 'C', designRef: 'main-v2 L413-414（底色 --db-panel、等宽 12）；真机 #FFFFFF / UI 12',
      expected: '浮层底色 --db-panel、字体等宽 12',
      mutation: '底色改回 --db-overlay-panel → 本条红',
      mutate: {
        file: 'src/client/style.css',
        // 旧刀砍在 L427 那份同名声明上：L1153-1155 还有一份同特异性的后置声明，实际胜出的是它，
        // 改 L427 时 computed 底色仍是 rgb(251,252,251)（实测空操作，已换刀）。新刀对准真正生效的 L1155。
        find: '.db-search-select-menu.db-template-picker-menu{background:var(--db-panel)}',
        replace: '.db-search-select-menu.db-template-picker-menu{background:var(--db-overlay-panel)}',
        description: '三 picker 浮层底色 --db-panel(#FFFFFF)→--db-overlay-panel(#FFFFFF) → 本条红',
      },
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
      mutate: {
        file: 'src/client/workspace/parts/controls/search-select.tsx',
        find: 'filtered.slice(0, 40)',
        replace: 'filtered.slice(1)',
        description: '库列表丢掉首项（3→2）→ 集合不等 → 本条红',
      },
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
      expected: '选 app 后表浮层 5 张表，且候选集合 ⊆ app 表集合（无外库/臆造表名）',
      note: '判据加强留痕：「候选 ⊆ 该库表集合」自 M04-F3 挪来（其设计出处是 E §5 F2，非 F3），旧口径只比数量。',
      mutate: {
        file: 'src/client/workspace/parts/controls/search-select.tsx',
        find: 'filtered.slice(0, 40)',
        replace: "['bogus_table', ...filtered.slice(0, 4)]",
        description: '塞入外库臆造表名（数量仍是 5）→ 只有集合判据能抓到 → 本条红',
      },
      run: async ({ page, fixture }) => {
        await openPicker(page, 'schema')
        await items(page).filter({ hasText: 'app' }).first().click()
        await openPicker(page, 'table')
        const texts = await items(page).evaluateAll(nodes => nodes.map(node => node.textContent.trim()))
        await page.keyboard.press('Escape')
        const expected = [...(fixture?.tables?.app ?? [])]
        const outside = texts.filter(name => !expected.includes(name))
        const pass = texts.length === expected.length && outside.length === 0
        return { actual: `表选项数=${texts.length} 期望=${expected.length} 不在 app 集合=${JSON.stringify(outside)}`, pass }
      },
    },
    {
      id: 'M04-F3', dim: 'F', designRef: 'E §5 F3（表结构不因表列表为空而长期占位；真机只出「没有匹配项。」）',
      expected: '选到零表库后表浮层候选为 0 且给出「没有匹配项。」空态，不停在占位符',
      note: '【判据重写留痕】旧判据原文：stuck = state.value === \'\' && count === 0；pass = !stuck。'
        + '它只判「不同时为空」，单点改坏打不红（去掉回填但候选仍在 → 仍绿），已作废替换。'
        + '新判据按设计原句语义：零表场景下必须出现「没有匹配项。」空态、候选为 0；不改产品、不因无原文的期望转红。'
        + '「选定库后自动回填表名」在 main-v2 / narrow-v2 / E 稿与模块文档均无原文，按实现现状（不回填）登记为设计缺口，不立红项。'
        + '「候选 ⊆ 该库表集合」的设计出处是 E §5 F2，已挪去加强 M04-F2。',
      mutate: {
        file: 'src/client/workspace/parts/controls/search-select.tsx',
        find: '!loading && !filtered.length && !(emptyLabel && value)',
        replace: 'false && !loading && !filtered.length && !(emptyLabel && value)',
        description: '去掉「没有匹配项。」空态 → 零表库下浮层只剩页脚 → 本条红',
      },
      run: async ({ page, viewport }) => {
        if (viewport.width !== 1440) {
          return {
            status: 'NOT-QUANTIFIABLE',
            actual: `仅 1440 档实跑；当前 ${viewport.width} 未跑（零表隔离夹具每次需重新打包，6 次成本过高；空态与宽度无关）`,
            designGaps: [DESIGN_GAP_D48],
          }
        }
        // 主夹具 3 库都有表，造不出「零表」→ 自建隔离宿主（同 V8 做法），用完即清，不动主夹具。
        let state
        try {
          state = await withIsolatedHost(page, {
            drawerNarrow: 'closed',
            connections: [fixtureConnection({ id: 'conn-m04-f3', name: '空库连接', sql: 'SELECT 1' })],
            schemas: ['app', 'empty_db'],
            tables: { app: ['orders', 'order_items', 'customers', 'products', 'payments'], empty_db: [] },
            queries: ['q1'],
          }, async local => {
            await openPicker(local, 'schema')
            await items(local).filter({ hasText: 'empty_db' }).first().click()
            const value = await pickerInput(local, 'table').inputValue()
            await openPicker(local, 'table')
            // 先渲染「正在加载…」，等文案落定为「没有匹配项。」再读，避免把加载态当结果。
            await local.waitForFunction(selector => {
              const node = [...document.querySelectorAll(selector)].pop()
              return Boolean(node) && node.textContent.trim() === '没有匹配项。'
            }, `${MENU} .db-muted`, { timeout: 5000 }).catch(() => {})
            const emptyText = await local.locator(`${MENU} .db-muted`).last().textContent().catch(() => '')
            const count = await items(local).count()
            await local.keyboard.press('Escape')
            return { value, emptyText: (emptyText ?? '').trim(), count }
          })
        } catch (error) {
          // 隔离宿主失败要报出具体原因，不要退化成「超时」丢掉证据。
          return {
            actual: `隔离宿主或交互失败：${error instanceof Error ? error.message : String(error)}`,
            pass: false,
            designGaps: [DESIGN_GAP_D48],
          }
        }
        const pass = state.count === 0 && state.emptyText === '没有匹配项。'
        return {
          actual: `表 picker 值="${state.value}"（仅记录，不判） 候选=${state.count} 空态="${state.emptyText}"`,
          pass,
          designGaps: [DESIGN_GAP_D48],
        }
      },
    },
    {
      id: 'M04-F4', dim: 'F', designRef: '无设计依据（DG-04）；L672-675 实为任务条 .task-new（见 deviations D45）；E §5 F4',
      expected: '查询浮层项集合 = 左树「查询」分组，差集为空',
      mutate: {
        file: 'src/client/sql-toolbar-template-picker.tsx',
        find: 'setItems(result.items || [])',
        replace: 'setItems((result.items || []).slice(1))',
        description: '查询浮层数据源丢首项 → 浮层选项 N→N-1 → 与左树分组差集非空 → 本条红',
      },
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
      id: 'M04-F5', dim: 'F', designRef: 'DG-04（保留第三 picker）；版本 tag 无设计依据（L672-675 实为任务条 .task-new，见 deviations D45）',
      expected: '第三个「查询」picker 保留且有候选；版本 tag 记 DESIGN-GAP',
      note: '拆分留痕：原 M04-F5 同时判「picker 保留 + 宽度同档」，几何维度已拆到 M04-F5g，本条只判逻辑维度。'
        + 'DESIGN-GAP：命令条查询菜单整块无设计；版本 tag 设计稿与本实现均无（L672-675 实为任务条 .task-new，见 deviations D45），按裁决不自造 → 版本 tag 不计绿也不计红。',
      mutate: {
        file: 'src/client/sql-toolbar-template-picker.tsx',
        find: 'setItems(result.items || [])',
        replace: 'setItems([])',
        description: '查询浮层数据源清空 → 选项 N→0 → 本条红（逻辑维度）',
      },
      run: async ({ page }) => {
        await openPicker(page, 'query')
        const count = await items(page).count()
        await page.keyboard.press('Escape')
        return { actual: `查询项=${count}；版本 tag=无（设计稿与实现均无）`, pass: count > 0, designGaps: [DESIGN_GAP_D49] }
      },
    },
    {
      id: 'M04-F5g', dim: 'F', designRef: 'DG-01 裁决值（117/82/44）；main-v2 L162 只约束 .val',
      expected: '三 picker 宽度同档：≥1025 为 117、641–1024 为 82、≤640 为 44',
      note: '几何维度（自 M04-F5 拆出）；取值为样式，取证需等样式写锁释放。',
      mutate: {
        file: 'src/client/style.css',
        find: 'field-sizing:fixed;width:117px;min-width:117px;max-width:117px',
        replace: 'field-sizing:fixed;width:96px;min-width:96px;max-width:96px',
        description: '基准档宽度 117→96 → 本条红（第 2 类，等样式窗口）',
      },
      run: async ({ page, viewport }) => {
        const widths = []
        for (const kind of Object.keys(PICKER)) widths.push(await inputWidth(page, kind))
        const expectedWidth = pickerWidthFor(viewport.width)
        const sameTier = widths.length === 3 && widths.every(width => Math.abs(width - expectedWidth) <= 1)
        return { actual: `三 picker 宽度=${widths.map(width => width.toFixed(1)).join('/')}（期望 ${expectedWidth}）`, pass: sameTier }
      },
    },
    {
      id: 'M04-F6', dim: 'F', designRef: 'E §5 F6（加载失败显示重试）',
      expected: '查询浮层加载失败走公共 ResourceError（同 SearchSelect 的 .db-resource-error）并给「重试加载」入口，点击后恢复候选',
      mutate: {
        file: 'src/client/sql-toolbar-template-picker.tsx',
        find: "actions={<button type=\"button\" onClick={() => { void load(query) }}>重试加载</button>}",
        replace: 'actions={null}',
        description: '删掉失败态的「重试加载」入口 → 本条红',
      },
      run: async ({ page, fixture }) => {
        if (typeof fixture?.failTemplatesOnce !== 'function') return { status: 'NOT-QUANTIFIABLE', actual: '夹具未提供 failTemplatesOnce()，无法制造失败态' }
        await fixture.failTemplatesOnce()
        await openPicker(page, 'query')
        const retry = page.locator(`${MENU} button`, { hasText: '重试加载' }).first()
        // 失败态要等 300ms 防抖那次加载落地才渲染：打开后立刻读 isVisible() 会读到「还没失败」，
        // 把「取样太早」误记成「没有重试入口」（本轮 重试入口=false 的根因）。这里等失败态真正出现。
        const visible = await retry.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false)
        const errorShown = (await page.locator(`${MENU} .db-resource-error`).count()) > 0
        if (visible) await retry.click()
        // 失败时候选已被清空，重试后候选恢复 = 真的重新发起了加载，而不是只关上浮层。
        const recovered = await items(page).first().waitFor({ state: 'visible', timeout: 5000 }).then(() => items(page).count()).catch(() => 0)
        await page.keyboard.press('Escape')
        return { actual: `错误态=${errorShown} 重试入口=${visible} 恢复候选=${recovered}`, pass: visible && recovered > 0 }
      },
    },
    {
      id: 'M04-I1', dim: 'I', designRef: 'E §5 I1（↑↓ 移动、Enter 选中）',
      expected: '打开后 ↓ 高亮首项、Enter 选中并回填值',
      mutate: {
        file: 'src/client/workspace/parts/controls/search-select.tsx',
        find: '        listboxKeyDown(event,menu.current,()=>close(true))\r\n      }}',
        replace: '      }}',
        description: '摘掉输入框的键盘导航 → ↓ 不移动焦点、Enter 不选中 → 本条红',
      },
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
      mutate: {
        file: 'src/client/workspace/parts/controls/search-select.tsx',
        find: 'input.current?.focus({preventScroll:true})',
        replace: 'void input.current',
        description: '掐掉 restoreFocus 的唯一落点（不再把焦点还给输入框）→ Esc 后焦点留在 body → 本条红',
      },
      run: async ({ page }) => {
        await openPicker(page, 'schema')
        // 必须先把焦点移进浮层（ArrowDown 走到第一个选项），回焦才有观察点：
        // 焦点若一直停在输入框，菜单卸载后它仍是 activeElement，删掉回焦也打不红（notRed 根因）。
        await page.keyboard.press('ArrowDown')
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
      mutate: {
        file: 'src/client/workspace/parts/overlay/overlay-events.ts',
        find: 'if(swallowClick)swallowDismissClick()',
        replace: 'void swallowClick',
        description: '去掉「关闭浮层的那次 click 不传下层」的拦截 → 本条红',
      },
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
      mutation: '追加「选中后输入框获焦即改宽」规则（117→96，只动水平）→ 本条红',
      mutate: {
        file: 'src/client/style.css',
        find: '.db-workbench .db-sql-toolbar .db-template-toolbar-picker input.db-search-select-input{field-sizing:fixed;width:117px;min-width:117px;max-width:117px}',
        replace: '.db-workbench .db-sql-toolbar .db-template-toolbar-picker input.db-search-select-input{field-sizing:fixed;width:117px;min-width:117px;max-width:117px}'
          + '\n.db-workbench .db-sql-toolbar .db-schema-picker input.db-search-select-input:focus{width:96px;min-width:96px;max-width:96px}',
        description: '选中后 pick 会回焦输入框，:focus 规则把宽度换成 96 → 选中前后宽度差 21 → 本条红'
          + '（选中前后除焦点外无其它可观测差异，故刀必须挂在 :focus 上）',
      },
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
    // 默认 20s 对常规断言够用；F3/V8 每次要另建隔离宿主（每次重新打包）并在 6 个视口×主题组合上跑，
    // 单条累计会超时，这里放宽到 60s（仍有界，防挂死）。
    timeout: 60000,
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
