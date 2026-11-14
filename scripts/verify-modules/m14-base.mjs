/**
 * m14 全局主题与基础件 · verify 用例草稿（20 条：V6 / C9 / F3 / I2）
 *
 * 计数说明：E §15 登记 19 条（C8）。新增的 m14-C9 是「结果未知」告警条的跨模块共有判据
 * （m08-C2 / m13-V3 同一实现落在 m14-37 分片），不计入 E §15 的 19 条，需 Leader 同步
 * modules.json 的 assertions 与 E §15 表头。
 *
 * 契约与归属：
 * - 本次只写用例，不写 runner。`_runner.mjs`（含夹具注入、浏览器启动、断言汇总、退出码）归 m00，
 *   契约见 `.trae/documents/ui-verification/stage-c/E-每模块验收句.md` §0：
 *   `runModule(id, { regions, viewports, theme, fixture, checks })`。
 * - 公共判据不在这里重复实现（SC-11/SC-12/SC-13）；本文件只声明断言与测量。
 * - 夹具 `.db-base-*` 节点由本模块自建，约定见 FIXTURE_DOM（runner 注入后必须存在这些节点）。
 *
 * 口径（Leader 已裁定，2026-11-15）：
 * - 刻度：一律以设计稿为唯一来源 → 控件 25/窄屏 24、表行 23、表头 27、页签 26；
 *   m14 任务卡与 E §15 里的「26/28/24/28」「按钮 26/24」均无设计出处，已作废。
 * - 页级标题：设计稿未定义该元素，记 DESIGN-GAP-D21，不判绿红，实现保留 16/650；
 *   只保留比值护栏 ≥1.33，避免后续被降到与正文同高。
 * - 圆角：以设计稿为准 3 / 2 / 6；E §15 V3 的「仅 4/6 两档、浮层不用圆角」判为笔误，由设计侧回写。
 * - 没有设计依据的一律不许改实现；SCALE 保持单一常量，口径再变只改这一处。
 */

import { runModule } from './_runner.mjs'

export const MODULE_ID = 'm14'

/**
 * 刻度目标值。来源全部是设计稿原文，逐项贴行号：
 * - 控件高 25（主稿）/ 24（窄屏）：main-v2 L24 `--h-ctl:25px`；narrow-v2 L21 `--h-ctl:24px`；
 *   spec-v2 L105「控件高度 25」、L212「按钮 / 输入：25（主稿），24（窄屏图标按钮）」。
 * - 表行高 23：main-v2 L25 `--row-grid:23px`；narrow-v2 L22 同值；spec-v2 L214「网格行：23」。
 *   渲染高 = calc(--row-grid - 1px) = 22，1px 下边框含在 23 内（main-v2 L238 同算法）。
 * - 表头高 27：main-v2 L24 `--h-rhead:27px`；spec-v2 L104、L214、L245。
 * - 页签高 26：main-v2 L24 `--h-tab:26px`；narrow-v2 L21 同值；spec-v2 L103、L213。
 * - 按钮：主按钮/输入 25 = `--h-ctl`（main-v2 L144 `.btn`）；次级 ghost 24（main-v2 L79 `.ghost-btn`）；
 *   图标按钮 25（main-v2 L81 `.icon-btn`）。E §15 V2 的「26/24」无设计出处，已作废。
 * - 页级标题：**设计稿未定义**（12.5 是面板标题/品牌名，main-v2 L66、spec-v2 L185，不复用）。
 *   记 `DESIGN-GAP-D21`，不判绿红；只保留护栏「页级标题 / 正文 ≥ 1.33」（已落地排版规则，16/12 = 1.333），
 *   防止后续被降到与正文同高。
 * 同族但**不得与本组混用**：结果子页签容器 25（spec-v2 L213/L243）、树行 20（main-v2 L25）、
 * 状态栏 21（main-v2 L23）。窄屏档不改变表行/表头/页签，仅控件与图标按钮降到 24。
 */
export const SCALE = Object.freeze({
  bodyFontMin: 12,
  bodyFontMax: 13,
  controlHeight: 25,
  controlHeightNarrow: 24,
  tableRow: 23,
  tableHead: 27,
  tabHeight: 26,
  primaryButton: 25,
  secondaryButton: 25,
  ghostButton: 24,
  iconButton: 25,
  iconButtonNarrow: 24,
  /** 护栏：页级标题与正文的字号比下限（16/12 = 1.333）；标题目标值本身见 DESIGN-GAP-D21。 */
  titleBodyRatioMin: 1.33,
  subTabContainer: 25,
  treeRow: 20,
  statusBar: 21,
})

/** 设计稿窄屏板的宽度（narrow-v2 通栏 575）；≤ 此宽度按窄屏档取值。 */
const NARROW_MAX_WIDTH = 575

/** 设计稿 main-v2 L27（--r / --r-float / --r-board）+ L49（控件 3px）。 */
const RADIUS = Object.freeze({ control: 3, panel: 6, overlay: 2 })

/** 设计稿间距只走 4 的倍数（E §15 V4）。 */
const SPACING_STEPS = Object.freeze([0, 4, 8, 12, 16, 24, 32])

/** 对比度门槛；--db-placeholder 为 E §15 具名豁免项。 */
const CONTRAST_MIN = 4.5

const VIEWPORTS = Object.freeze([
  { name: 'wide', width: 1280, height: 800 },
  { name: 'narrow', width: 575, height: 800 },
])

const THEMES = Object.freeze(['light', 'dark'])

const REGIONS = Object.freeze(['R-M01', 'R-M03', 'R-M04'])

/**
 * 基础件选择器。DOM 契约：
 * - `[data-base-part]` 由夹具渲染，每个基础件至少一个实例；
 * - `.db-base-text-sample` 普通正文、`.db-base-selected-row` 行选中底；
 * - 页级标题直接复用产品真实标题类 `.db-resource-heading h3`，避免量到夹具默认字号（UA 16px）造成假信号；
 * - `.db-base-dialog-open` 打开一个 SC-04 弹窗用于 F2。
 */
const PART = Object.freeze({
  root: '.db-workbench',
  text: '.db-base-text-sample',
  pageTitle: '.db-resource-heading h3',
  primary: '.db-primary',
  secondary: '.db-btn',
  ghost: '.db-workbench .db-text-button',
  iconButton: '.db-icon-button',
  input: '.db-workbench input:not([type=checkbox])',
  tab: '[role=tab]',
  tableHead: '.db-grid th',
  tableRow: '.db-grid tbody tr',
  selectedRow: '.db-base-selected-row',
  empty: '.db-empty-state',
  error: '.db-resource-error',
  badgeOk: '.db-resource-badge.is-ok',
  badgeWarn: '.db-resource-badge.is-warn',
  badgeError: '.db-resource-badge.is-error',
  badgeInfo: '.db-resource-badge.is-info',
  loading: '.db-empty-state[aria-busy]',
  warnNote: 'p.db-warning-note, aside.db-warning-note',
})

/** 夹具必须提供的节点（runner 注入后自检，缺节点直接判红，不静默跳过）。 */
export const FIXTURE_DOM = Object.freeze([
  PART.text, PART.pageTitle, PART.primary, PART.secondary, PART.ghost, PART.iconButton, PART.input,
  PART.tab, PART.tableHead, PART.tableRow, PART.selectedRow, PART.empty, PART.error,
  PART.badgeOk, PART.badgeWarn, PART.badgeError, PART.badgeInfo, PART.loading, PART.warnNote,
])

/** C 组：8 组关键对比度，均取自真实渲染（前景元素 vs 最近不透明祖先底色）。 */
const CONTRAST_PAIRS = Object.freeze([
  { id: 'm14-C1', selector: PART.text, label: '正文 on 面板', designRef: 'main-v2 L12/L10（--db-text on --db-panel）' },
  { id: 'm14-C2', selector: PART.empty, label: '次级文字 on 面板', designRef: 'main-v2 L12（--db-muted on --db-panel）' },
  { id: 'm14-C3', selector: PART.selectedRow, label: '行选中底上的次级强文字', designRef: 'main-v2 L11/L12（--db-muted-strong on --db-row-sel）' },
  { id: 'm14-C4', selector: PART.primary, label: '主按钮文字 on 强调底', designRef: 'main-v2 L14（--db-on-accent on --db-accent）' },
  { id: 'm14-C5', selector: PART.badgeOk, label: '成功徽标', designRef: 'theme-tokens --db-ok + color-mix(--db-ok, --db-panel)' },
  { id: 'm14-C6', selector: PART.badgeWarn, label: '警告徽标', designRef: 'theme-tokens --db-warn + color-mix(--db-warn, --db-panel)' },
  { id: 'm14-C7', selector: PART.badgeError, label: '错误徽标', designRef: 'theme-tokens --db-error + color-mix(--db-error, --db-panel)' },
  { id: 'm14-C8', selector: PART.badgeInfo, label: '信息徽标', designRef: 'theme-tokens --db-info + color-mix(--db-info, --db-panel)' },
])

/** 每个 check 的变异验证方案：改坏 → 期望哪条变红（未做的进 unverifiedByMutation，不计绿）。 */
const MUTATION_PLAN = Object.freeze({
  'm14-V1': '把 --db-row-height 改 30px / 把页级标题降到 12px（比值 1.00）→ V1 红',
  'm14-V2': '把 .db-primary 高度改 28 / .db-text-button min-height 改 28 → V2 红',
  'm14-V3': '把 --db-radius-control 改 8 → V3 红',
  'm14-V4': '把空态 padding 改 6px 10px → V4 红',
  'm14-V5': '给按钮加 white-space:normal 并在 575 下塞长文案 → V5 红',
  'm14-V6': '删掉 dark 里的 --db-info → V6 红',
  'm14-C1': '把 --db-text 调成 #8A968F → C1 红',
  'm14-C2': '把 --db-muted 调成 #9AA79F → C2 红',
  'm14-C3': '把 --db-muted-strong 调成 --db-muted 取值 → C3 红',
  'm14-C4': '把 --db-on-accent 调成 #B9C6BE → C4 红',
  'm14-C5': '把 --db-ok 调成 #7FA98C → C5 红',
  'm14-C6': '把 --db-warn 调成 #B08E52 → C6 红',
  'm14-C7': '把 --db-error 调成 #C07777 → C7 红',
  'm14-C8': '把 --db-info 调成 #7893AC → C8 红',
  'm14-C9': '删掉 m14-37 的块级告警条规则（去底色/去边框）→ C9 红',
  'm14-F1': '把 dark 的 --db-panel 写成浅色 #FBFCFB → F1 红',
  'm14-F2': '删掉弹窗的 Esc 监听 → F2 红',
  'm14-F3': '把 loading 态的 aria-busy 去掉 → F3 红',
  'm14-I1': '把 focus-visible 轮廓改成 outline:none → I1 红',
  'm14-I2': '删掉 prefers-reduced-motion 规则 → I2 红',
})

/**
 * 读取 CSSOM 里浅色/深色两份 token 声明，返回 { light, dark } 两份「变量名 → 原值」。
 * 跨源样式表读不到 cssRules，按浏览器边界跳过（不是吞错）。
 */
const READ_TOKEN_RULES = () => {
  const collect = (isDark) => {
    const out = {}
    for (const sheet of document.styleSheets) {
      let rules
      try {
        rules = [...sheet.cssRules]
      } catch {
        continue
      }
      for (const rule of rules) {
        const selector = rule.selectorText || ''
        if (!selector.includes('.db-workbench')) continue
        // 只采集生成器产出的 token 块（theme.css 的 :where(...)）：分片里的几何 token 只声明一次，
        // 若一并采集会被误判成「仅浅色声明的键」，V6 假红。
        if (!selector.trim().startsWith(':where(')) continue
        if (/dark/i.test(selector) !== isDark) continue
        for (const prop of [...rule.style]) if (prop.startsWith('--db-')) out[prop] = rule.style.getPropertyValue(prop).trim()
      }
    }
    return out
  }
  return { light: collect(false), dark: collect(true) }
}

/** 取首个可见实例的几何与样式；不存在返回 null，由调用方判红而不是静默通过。 */
const READ_PART = (selector, props) => {
  const el = [...document.querySelectorAll(selector)].find((node) => {
    const rect = node.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  })
  if (!el) return null
  const style = getComputedStyle(el)
  const rect = el.getBoundingClientRect()
  const picked = {}
  for (const prop of props) picked[prop] = style.getPropertyValue(prop)
  return {
    width: rect.width,
    height: rect.height,
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    style: picked,
  }
}

/** 前景色 vs 最近不透明祖先底色，返回 WCAG 对比度。 */
const READ_CONTRAST = (selector) => {
  const parse = (value) => {
    const probe = document.createElement('span')
    probe.style.color = value
    document.body.appendChild(probe)
    const resolved = getComputedStyle(probe).color
    probe.remove()
    const nums = resolved.match(/[\d.]+/g)
    return nums ? nums.slice(0, 3).map(Number) : null
  }
  const alpha = (value) => {
    const nums = value.match(/[\d.]+/g)
    return nums && nums.length > 3 ? Number(nums[3]) : 1
  }
  const luminance = (rgb) => {
    const channel = rgb.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * channel[0] + 0.7152 * channel[1] + 0.0722 * channel[2]
  }
  const blend = (front, back, a) => front.map((v, i) => Math.round(v * a + back[i] * (1 - a)))

  const el = [...document.querySelectorAll(selector)].find((node) => {
    const rect = node.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  })
  if (!el) return null
  const foreground = parse(getComputedStyle(el).color)
  const background = (() => {
    let current = el
    while (current) {
      const style = getComputedStyle(current)
      const rgb = parse(style.backgroundColor)
      if (rgb && alpha(style.backgroundColor) > 0.05) return blend(rgb, [255, 255, 255], alpha(style.backgroundColor))
      current = current.parentElement
    }
    return [255, 255, 255]
  })()
  if (!foreground) return null
  const front = blend(foreground, background, alpha(getComputedStyle(el).color))
  const light = luminance(front)
  const dark = luminance(background)
  return (Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05)
}

/** 断言封装：runner 负责汇总与退出码，这里只给出 { expected, actual, pass }。 */
function assertion(id, dim, designRef, expected, run) {
  return { id, dim, designRef, mutation: MUTATION_PLAN[id], expected, run }
}

function ok(actual, pass) {
  return { actual, pass }
}

const checks = [
  assertion('m14-V1', 'layout', 'main-v2 L24（--h-ctl:25 / --h-rhead:27）L25（--row-grid:23）L238；narrow-v2 L21/L22；spec-v2 L104/L105/L214；页级标题目标值缺失见 DESIGN-GAP-D21，仅保留比值护栏 ≥1.33（16/12）', '正文 12–13px；控件 25（窄屏 24）；表行 23；表头 27；页级标题/正文 ≥1.33（目标值记 DESIGN-GAP-D21，不判绿红）', async (ctx) => {
    const controlHeight = ctx.viewport.width <= NARROW_MAX_WIDTH ? SCALE.controlHeightNarrow : SCALE.controlHeight
    const facts = await ctx.page.evaluate((selectors) => {
      const read = (selector) => {
        const el = [...document.querySelectorAll(selector)].find((node) => {
          const rect = node.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
        if (!el) return null
        const style = getComputedStyle(el)
        return { fontSize: parseFloat(style.fontSize), fontWeight: Number(style.fontWeight), height: el.getBoundingClientRect().height }
      }
      const root = document.querySelector(selectors.root)
      const token = (name) => (root ? getComputedStyle(root).getPropertyValue(name).trim() : '')
      return {
        body: read(selectors.text),
        title: read(selectors.pageTitle),
        input: read(selectors.input),
        row: read(selectors.tableRow),
        head: read(selectors.tableHead),
        tokens: { control: token('--db-control-height'), row: token('--db-row-height'), head: token('--db-row-head'), tab: token('--db-tab-height') },
      }
    }, PART)
    const problems = []
    if (!facts.body) problems.push('缺正文样本节点')
    else if (facts.body.fontSize < SCALE.bodyFontMin || facts.body.fontSize > SCALE.bodyFontMax) problems.push(`正文 ${facts.body.fontSize}px`)
    // 页级标题：设计稿未定义目标字号 → 只判比值护栏，不判具体值。
    const ratio = facts.title && facts.body ? facts.title.fontSize / facts.body.fontSize : null
    if (ratio === null) problems.push('缺节点，无法计算页级标题/正文比值')
    else if (ratio < SCALE.titleBodyRatioMin) problems.push(`页级标题/正文 ${ratio.toFixed(3)} < ${SCALE.titleBodyRatioMin}`)
    const designGaps = [facts.title
      ? `DESIGN-GAP-D21 页级标题：设计稿未定义该元素目标字号（12.5 属面板标题/品牌名，不复用）；实现现值 ${facts.title.fontSize}px/${facts.title.fontWeight}，仅记缺口，不判绿红`
      : 'DESIGN-GAP-D21 页级标题：缺 .db-resource-heading h3，无法记录实现现值']
    if (!facts.input) problems.push('缺输入节点')
    else if (Math.round(facts.input.height) !== controlHeight) problems.push(`控件高 ${facts.input.height}px≠${controlHeight}`)
    if (!facts.row) problems.push('缺表行节点')
    else if (Math.round(facts.row.height) !== SCALE.tableRow) problems.push(`表行高 ${facts.row.height}px≠${SCALE.tableRow}`)
    if (!facts.head) problems.push('缺表头节点')
    else if (Math.round(facts.head.height) !== SCALE.tableHead) problems.push(`表头高 ${facts.head.height}px≠${SCALE.tableHead}`)
    const tokenText = `token 控件${facts.tokens.control}/行${facts.tokens.row}/表头${facts.tokens.head}/页签${facts.tokens.tab}`
    return {
      actual: `${problems.length ? problems.join('；') : '可判项全部命中'}（${tokenText}；标题/正文比 ${ratio === null ? '不可算' : ratio.toFixed(3)}）`,
      pass: problems.length === 0,
      // designGaps 由 runner 单独列示：不计入 pass、不计入 FAIL，也不能顶替绿（E §0 词汇表之外的 DESIGN-GAP 桶）。
      designGaps,
    }
  }),

  assertion('m14-V2', 'layout', 'main-v2 L144（.btn = --h-ctl 25）L79（.ghost-btn 24）L81（.icon-btn 25）L24（--h-tab:26）；narrow-v2 L21（--h-ctl:24）；spec-v2 L103/L212/L213', '主按钮 25（窄屏 24）；次按钮 25（窄屏 24）；ghost 24；图标按钮 25（窄屏 24）；输入 25（窄屏 24）；页签 26', async (ctx) => {
    const controlHeight = ctx.viewport.width <= NARROW_MAX_WIDTH ? SCALE.controlHeightNarrow : SCALE.controlHeight
    const iconHeight = ctx.viewport.width <= NARROW_MAX_WIDTH ? SCALE.iconButtonNarrow : SCALE.iconButton
    const heights = await ctx.page.evaluate((selectors) => {
      const read = (selector) => {
        const el = [...document.querySelectorAll(selector)].find((node) => {
          const rect = node.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
        return el ? Math.round(el.getBoundingClientRect().height * 100) / 100 : null
      }
      return {
        primary: read(selectors.primary),
        secondary: read(selectors.secondary),
        ghost: read(selectors.ghost),
        iconButton: read(selectors.iconButton),
        input: read(selectors.input),
        tab: read(selectors.tab),
      }
    }, PART)
    const expected = { primary: controlHeight, secondary: controlHeight, ghost: SCALE.ghostButton, iconButton: iconHeight, input: controlHeight, tab: SCALE.tabHeight }
    const offenders = Object.entries(heights).filter(([key, value]) => value !== expected[key]).map(([key, value]) => `${key} ${value}≠${expected[key]}`)
    return ok(offenders.length ? offenders.join('；') : JSON.stringify(heights), offenders.length === 0)
  }),

  assertion('m14-V3', 'layout', 'main-v2 L27（--r:3 / --r-float:2 / --r-board:6）+ L49', '按钮/输入/页签圆角 3（浮层 2 与面板 6 无基础件夹具，归 m04 浮层断言）', async (ctx) => {
    const radii = await ctx.page.evaluate((selectors) => {
      const read = (selector) => {
        const el = [...document.querySelectorAll(selector)].find((node) => {
          const rect = node.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
        return el ? parseFloat(getComputedStyle(el).borderTopLeftRadius) : null
      }
      return { secondary: read(selectors.secondary), iconButton: read(selectors.iconButton), input: read(selectors.input), tab: read(selectors.tab) }
    }, PART)
    const offenders = Object.entries(radii).filter(([, value]) => value !== RADIUS.control).map(([key, value]) => `${key} ${value}`)
    return ok(offenders.length ? offenders.join('；') : JSON.stringify(radii), offenders.length === 0)
  }),

  assertion('m14-V4', 'layout', 'E §15 V4（间距只用 4 的倍数）', `padding/gap ∈ {${SPACING_STEPS.join(',')}}`, async (ctx) => {
    const spacing = await ctx.page.evaluate((selectors) => {
      const read = (selector) => {
        const el = [...document.querySelectorAll(selector)].find((node) => {
          const rect = node.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
        if (!el) return null
        const style = getComputedStyle(el)
        return {
          selector,
          padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map((v) => parseFloat(v) || 0),
          gap: parseFloat(style.rowGap) || 0,
          columnGap: parseFloat(style.columnGap) || 0,
        }
      }
      return [read(selectors.primary), read(selectors.input), read(selectors.empty), read(selectors.badgeOk)].filter(Boolean)
    }, PART)
    const offenders = []
    for (const item of spacing) {
      for (const value of [...item.padding, item.gap, item.columnGap]) {
        if (!SPACING_STEPS.includes(Math.round(value))) offenders.push(`${item.selector} ${value}px`)
      }
    }
    return ok(offenders.length ? offenders.join('；') : '全部为 4 的倍数', offenders.length === 0)
  }),

  assertion('m14-V5', 'layout', 'R-M01/R-M03/R-M04 判据（575 基础件不换行）', '各档视口下基础件无横向/纵向溢出（575 为主战场）', async (ctx) => {
    const overflow = await ctx.page.evaluate((selectors) => {
      const read = (selector) => {
        const el = [...document.querySelectorAll(selector)].find((node) => {
          const rect = node.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
        if (!el) return null
        return { selector, dx: el.scrollWidth - el.clientWidth, dy: el.scrollHeight - el.clientHeight }
      }
      return [read(selectors.primary), read(selectors.input), read(selectors.badgeOk), read(selectors.empty)].filter(Boolean)
    }, PART)
    const offenders = overflow.filter((item) => item.dx > 1 || item.dy > 1).map((item) => `${item.selector} dx=${item.dx} dy=${item.dy}`)
    return ok(offenders.length ? offenders.join('；') : '无溢出', offenders.length === 0)
  }),

  assertion('m14-V6', 'color', 'theme-tokens.ts（shared + light/dark 一一对应）', '浅色与深色 token 键集合完全一致', async (ctx) => {
    const rules = await ctx.page.evaluate(READ_TOKEN_RULES)
    const light = Object.keys(rules.light).sort()
    const dark = Object.keys(rules.dark).sort()
    const onlyLight = light.filter((key) => !dark.includes(key))
    const onlyDark = dark.filter((key) => !light.includes(key))
    const empty = light.length === 0 || dark.length === 0
    const pass = !empty && onlyLight.length === 0 && onlyDark.length === 0
    return ok(empty ? '未从 CSSOM 读到 token 规则' : `light ${light.length} / dark ${dark.length}；仅浅色 ${onlyLight.join(',') || '无'}；仅深色 ${onlyDark.join(',') || '无'}`, pass)
  }),

  ...CONTRAST_PAIRS.map((pair) => assertion(pair.id, 'color', pair.designRef, `${pair.label} 对比度 ≥${CONTRAST_MIN}`, async (ctx) => {
    const ratio = await ctx.page.evaluate(READ_CONTRAST, pair.selector)
    if (ratio === null) return ok(`缺节点 ${pair.selector}`, false)
    return ok(`${ratio.toFixed(2)}（${pair.selector}）`, ratio >= CONTRAST_MIN)
  })),

  assertion('m14-C9', 'color', '跨模块共有判据（m08-C2 / m13-V3 同一实现，落在 m14-37 分片）：底色 --db-warn-tint、边色 --db-warn（main-v2 L16 浅色 / L38 深色；warn 底用法 spec-v2 L519），边线 1px（main-v2 L190 / L425 1px 琥珀描边），左侧指示条 2px（m13 V3 定稿）', '块级告警条：底色 = --db-warn-tint 解析值；上/右/下 1px solid --db-warn；左边框 2px', async (ctx) => {
    const picked = await ctx.page.evaluate((selector) => {
      const el = [...document.querySelectorAll(selector)].find((node) => {
        const rect = node.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0
      })
      if (!el) return null
      const root = document.querySelector('.db-workbench')
      const probe = document.createElement('span')
      document.body.appendChild(probe)
      // 用探针把 token 原值解析成浏览器归一化后的 rgb()，再与 computed 值同格式比较。
      const resolve = (value) => {
        probe.style.color = value
        return getComputedStyle(probe).color
      }
      const token = (name) => (root ? getComputedStyle(root).getPropertyValue(name).trim() : '')
      const style = getComputedStyle(el)
      const facts = {
        tag: el.tagName.toLowerCase(),
        background: style.backgroundColor,
        expectedBackground: resolve(token('--db-warn-tint')),
        borderTop: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`,
        expectedBorder: `1px solid ${resolve(token('--db-warn'))}`,
        borderLeftWidth: style.borderLeftWidth,
        borderRightWidth: style.borderRightWidth,
        borderBottomWidth: style.borderBottomWidth,
      }
      probe.remove()
      return facts
    }, PART.warnNote)
    if (!picked) return ok(`缺节点 ${PART.warnNote}`, false)
    const offenders = []
    if (picked.background !== picked.expectedBackground) offenders.push(`底色 ${picked.background}≠${picked.expectedBackground}`)
    if (picked.borderTop !== picked.expectedBorder) offenders.push(`上边框 ${picked.borderTop}≠${picked.expectedBorder}`)
    if (picked.borderLeftWidth !== '2px') offenders.push(`左边框 ${picked.borderLeftWidth}≠2px`)
    if (picked.borderRightWidth !== '1px' || picked.borderBottomWidth !== '1px') offenders.push(`右/下边框 ${picked.borderRightWidth}/${picked.borderBottomWidth}≠1px`)
    return ok(offenders.length ? offenders.join('；') : `${picked.tag} 底色与四边描边全部命中`, offenders.length === 0)
  }),

  assertion('m14-F1', 'function', 'F1 主题切换无残留旧色', '任一主题下基础件都不得出现「只属于另一主题」的 token 取值', async (ctx) => {
    // 两段 evaluate：token 规则先在页面侧读出，再作为入参传回页面侧比较，避免跨上下文引用。
    const rules = await ctx.page.evaluate(READ_TOKEN_RULES)
    const residue = await ctx.page.evaluate(({ selectors, tokens }) => {
      const probe = document.createElement('span')
      document.body.appendChild(probe)
      const toRgb = (value) => {
        probe.style.color = value
        return getComputedStyle(probe).color
      }
      const other = {}
      for (const scheme of ['light', 'dark']) {
        const currentValues = new Set(Object.values(tokens[scheme]))
        const opposite = scheme === 'light' ? tokens.dark : tokens.light
        other[scheme] = new Set(Object.values(opposite).filter((value) => !currentValues.has(value)).map(toRgb))
      }
      const active = document.querySelector('.db-workbench')?.getAttribute('data-db-scheme') === 'dark' ? 'dark' : 'light'
      const forbidden = other[active]
      const offenders = []
      for (const selector of [selectors.empty, selectors.error, selectors.badgeOk, selectors.secondary, selectors.text]) {
        const el = [...document.querySelectorAll(selector)].find((node) => {
          const rect = node.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
        if (!el) continue
        const style = getComputedStyle(el)
        for (const prop of ['color', 'backgroundColor', 'borderTopColor']) {
          const value = style.getPropertyValue(prop)
          if (forbidden.has(value)) offenders.push(`${active}/${selector} ${prop}=${value}`)
        }
      }
      probe.remove()
      return offenders
    }, { selectors: PART, tokens: rules })
    const empty = Object.keys(rules.light).length === 0 || Object.keys(rules.dark).length === 0
    if (empty) return ok('未从 CSSOM 读到 token 规则', false)
    return ok(residue.length ? residue.join('；') : '无跨主题残留取值', residue.length === 0)
  }),

  assertion('m14-F2', 'function', 'E §15 F2（灯箱/弹窗 Esc 关闭）', '打开弹窗后按 Esc，弹窗消失', async (ctx) => {
    await ctx.page.click('.db-base-dialog-open')
    const opened = await ctx.page.locator('.db-dialog, [role=dialog]').count()
    await ctx.page.keyboard.press('Escape')
    const closed = await ctx.page.locator('.db-dialog, [role=dialog]').count()
    return ok(`打开后 ${opened} 个，Esc 后 ${closed} 个`, opened > 0 && closed === 0)
  }),

  assertion('m14-F3', 'function', 'E §15 F3（空/加载/错误/正常四态形态互异）', '四种状态节点各自存在且形态可区分', async (ctx) => {
    const states = await ctx.page.evaluate((selectors) => {
      const read = (selector) => {
        const el = [...document.querySelectorAll(selector)].find((node) => {
          const rect = node.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
        if (!el) return null
        const style = getComputedStyle(el)
        return { role: el.getAttribute('role') || '', ariaBusy: el.getAttribute('aria-busy') || '', background: style.backgroundColor, border: style.borderTopWidth }
      }
      return { empty: read(selectors.empty), loading: read(selectors.loading), error: read(selectors.error), normal: read(selectors.text) }
    }, PART)
    const missing = Object.entries(states).filter(([, value]) => !value).map(([key]) => key)
    const loadingFlagged = states.loading?.ariaBusy === 'true' && states.loading?.role === 'status'
    const errorAlert = states.error?.role === 'alert'
    const distinct = new Set([states.empty?.background, states.loading?.background, states.error?.background, states.normal?.background]).size > 1
    const pass = missing.length === 0 && loadingFlagged && errorAlert && distinct
    return ok(`缺 ${missing.join(',') || '无'}；loading aria-busy/role=${states.loading?.ariaBusy}/${states.loading?.role}；error role=${states.error?.role}；底色档数 ${new Set([states.empty?.background, states.loading?.background, states.error?.background, states.normal?.background]).size}`, pass)
  }),

  assertion('m14-I1', 'interaction', 'E §15 I1（Tab 焦点环可见）', 'Tab 落到基础件后 outline 可见且宽度 ≥2px', async (ctx) => {
    await ctx.page.focus('body')
    for (let step = 0; step < 12; step++) {
      await ctx.page.keyboard.press('Tab')
      const hit = await ctx.page.evaluate(() => {
        const el = document.activeElement
        if (!el || el === document.body) return null
        const style = getComputedStyle(el)
        return { selector: el.className || el.tagName, outlineStyle: style.outlineStyle, outlineWidth: parseFloat(style.outlineWidth) || 0, boxShadow: style.boxShadow }
      })
      if (!hit) continue
      const visible = (hit.outlineStyle !== 'none' && hit.outlineWidth >= 2) || (hit.boxShadow !== 'none' && hit.boxShadow !== '')
      if (visible) return ok(`${hit.selector} outline ${hit.outlineWidth}px ${hit.outlineStyle}`, true)
    }
    return ok('12 次 Tab 内未命中可见焦点环', false)
  }),

  assertion('m14-I2', 'interaction', 'E §15 I2（prefers-reduced-motion 动效降级）', '降级模式下加载动效时长 0s 或 animation-name: none', async (ctx) => {
    await ctx.page.emulateMedia({ reducedMotion: 'reduce' })
    const motion = await ctx.page.evaluate((selector) => {
      const el = [...document.querySelectorAll(selector)].find((node) => {
        const rect = node.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0
      })
      if (!el) return null
      const style = getComputedStyle(el, '::before')
      return { name: style.animationName, duration: parseFloat(style.animationDuration) || 0, transition: parseFloat(style.transitionDuration) || 0 }
    }, PART.loading)
    await ctx.page.emulateMedia({ reducedMotion: 'no-preference' })
    if (!motion) return ok(`缺节点 ${PART.loading}`, false)
    const pass = motion.name === 'none' || (motion.duration === 0 && motion.transition === 0)
    return ok(`animation=${motion.name} ${motion.duration}s，transition=${motion.transition}s`, pass)
  }),
]

runModule(MODULE_ID, {
  regions: REGIONS,
  viewports: VIEWPORTS,
  themes: THEMES,
  fixture: 'base-parts',
  fixtureDom: FIXTURE_DOM,
  checks,
})
