/**
 * m08 结果底部条带（查找条 / 单元格详情 / 结果页脚）· 21 条（V8 / C3 / F6 / I4）
 *
 * 入口：node scripts/verify-modules/m08-result-strips.mjs（npm run verify:m08）
 * 本文件是**用例草稿**：只声明夹具、视口、断言与真实交互链路，宿主启动/注入/清理交给
 * ./_runner.mjs（runModule）。fixture.build 未接时 runner 输出 `na: 未实现`，属预期。
 *
 * 契约：runModule(id, { regions, viewports, theme, fixture, checks })
 *   每条 check: { id, dim, expected, designRef, mutation, run(ctx) => { actual, pass } | { actual, status } }
 *   ctx: { page, viewport, theme, fixture }
 *
 * 硬规则（E §0）：
 *   - 设计值运行时从设计稿解析，不在脚本里手抄实现实测值；
 *   - 键盘断言走真实按键（page.keyboard.press），禁止 dispatchEvent 伪造；
 *   - 交互后的等待等具体元素/数量变化，不用固定 sleep；
 *   - 每条断言上线前做「改坏 → 红 → 还原 → 复绿」，本轮未做，见文件末尾 unverifiedByMutation。
 *
 * 文档口径（2026-11-15 最终裁决，覆盖前两轮）：
 *   1) 「保存修改」收进「…更多维护操作」菜单：设计 main-v2#L1374 只有菜单项，不占常驻按钮位。
 *      实现改 `priority:'primary'` → `'overflow'`；页脚不再有直出按钮，断言按 menuitem 取（V8）。
 *      「新增」按 main-v2#L1372 一并收进菜单（D39，交互 1→2 次点击），页脚直出动作清零。
 *   2) 「人工 SQL · 按数据库账号权限执行」**删除**：旧稿 ui-redesign-main.html#L562 是**编辑器页脚**
 *      （editor-foot），现行 main-v2#L858-863 结果页脚未收录 —— 位置都变了，旧稿出处不构成保留理由。
 *   3) 设计 main-v2#L863 的「已选 N 列 / 共 N 条」：本仓网格无列多选，属功能缺口不是样式，
 *      在 V8 的 designGaps 里列示，不判红。
 *   4) E §9 C3 写的出处 R-M57 实为「Esc 清除提示」区域；命中高亮的真实出处是 main-v2#L423-424
 *      （`td.hit{background:var(--db-warn-tint)}`、当前命中 2px `--db-warn`），`--db-find-hit` 这个 token
 *      全仓不存在。本脚本按设计稿判，实现不用改（Leader 已派人修 E 的出处）。
 *   5) 分隔条与详情按**设计字面**判，不按 DOM 结构判：spec-v2#L861 是「查找条 26 → 分隔条 4 → 字段详情 150」
 *      三个串联块，详情内容 150 + 缝 4 = 面板总高 154。现 `DOCK_DEFAULT_HEIGHT=150` 是面板总高（缝嵌在面板内），
 *      正文只有 146 —— 登记 D29，属 m09 片待办；本脚本 V6 判「总高 154 且内容 150」，m09 改完自动复绿。
 *
 * 已知跨片缺口（不在 m08 写集，只判不改，Leader 已派人）：
 *   - V3 的「输入 172×20」：`width:150px` 在 m06-08.css（`.db-workbench .db-query-result-search-slot .db-grid-search-input`），归 m06。
 *   - C2 的「琥珀边框 + 淡琥珀底」：`.db-warning-note` 现只有 2px 左条，规则在 m14-37.css，归 m14。
 *   - V6 的「面板总高 154」：常量在 `query-detail-layout.ts` / `query-result-grid.tsx`，归 m09（见 D29）。
 */
import { readFile } from 'node:fs/promises'
import { runModule } from './_runner.mjs'

const DESIGN_MAIN = '.trae/documents/ui-redesign-main-v2.html'
const DESIGN_SPEC = '.trae/documents/ui-redesign-spec-v2.html'

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 800 },
  { width: 575, height: 800 },
  { width: 320, height: 800 },
]
const THEMES = ['light', 'dark']
const REGIONS = ['R-M35', 'R-M52', 'R-M57']

const FIND = '.db-query-result-search-slot .db-grid-search'
const FIELD = `${FIND} .db-grid-search-field`
const INPUT = `${FIND} .db-grid-search-input`
const COUNT = `${FIND} .db-grid-search-count`
const HINT = `${FIND} .db-grid-search-hint`
const FOOT = '.db-query-result-foot.db-sql-result-foot'
const ACTIONS = `${FOOT} .db-query-result-actions`
const PREVIEW = '.db-cell-preview-bar'
const VIEWER = '.db-cell-detail-viewer'
const RESIZER = '.db-cell-detail-resizer'
const WARNING_NOTE = '.db-warning-note'

/** 夹具需求：3 处命中（F1/F2 的 `n/3` 才可判）+ 1 个 NULL（C1）+ 长文本（I1 展开后滚动）。 */
const FIXTURE_SQL = 'select id, name, remark from users order by id'

/**
 * 夹具需求清单（交给 m00 公共夹具基座实现；本文件只声明，不启动宿主）。
 *
 * 场景 A「60 行结果」——V1~V8、C1、C3、F1~F5、I1~I4 共用：
 *   注入内存库 users(60 行)：id 1..60；name 第 3/17/41 行含 `abc`（共 3 处命中）；
 *   remark 第 2 行为 NULL，第 5 行为 2000 字长文本；执行 FIXTURE_SQL，停在结果视图。
 *   必须产出：网格已渲染行、查找条可经 Ctrl+F 打开（网格获焦）。
 *
 * 场景 B「未知写入警告」——仅 C2、F6 用，经 unknownNotice() 进入：
 *   渲染 `.db-warning-note`（UnknownGridNotice）后自行复原，否则会污染后续断言。
 */
const FIXTURE = {
  kind: 'sqlite-memory',
  sql: FIXTURE_SQL,
  rows: 60,
  findSeed: 'abc',
  findHits: 3,
  /** 场景 B：未接时 C2/F6 记 NOT-QUANTIFIABLE，不判绿也不判红。 */
  unknownNotice: undefined,
}

const hexToRgb = (hex) => {
  const value = String(hex ?? '').replace('#', '')
  const full = value.length === 3 ? value.split('').map((char) => char + char).join('') : value
  return `rgb(${parseInt(full.slice(0, 2), 16)}, ${parseInt(full.slice(2, 4), 16)}, ${parseInt(full.slice(4, 6), 16)})`
}

/** 设计素材解析：token 取 main-v2 中前两次出现（1=浅色 :root，2=深色块），几何取设计稿规则原文。 */
async function readDesign() {
  const [main, spec] = await Promise.all([readFile(DESIGN_MAIN, 'utf8'), readFile(DESIGN_SPEC, 'utf8')])
  const token = (name) => [...main.matchAll(new RegExp(`--db-${name}\\s*:\\s*(#[0-9a-fA-F]{3,8})`, 'g'))].map((match) => match[1])
  const rule = (selector) => new RegExp(`${selector.replace(/[.#]/g, '\\$&')}\\{([^}]*)\\}`).exec(main)?.[1] ?? ''
  const px = (source, prop) => {
    const match = new RegExp(`${prop}:\\s*([\\d.]+)px`).exec(source)
    return match ? Number(match[1]) : NaN
  }
  // spec-v2#L861：「网格 → 查找条 26 → 分隔条 4 → 字段详情 150（收起为 24 预览条）→ 结果页脚 24」
  const stripLine = /网格 → 查找条 (\d+) → 分隔条 (\d+) → 字段详情 (\d+)（收起为 (\d+) 预览条）→ 结果页脚 (\d+)/.exec(spec)?.[0] ?? ''
  const strip = /网格 → 查找条 (\d+) → 分隔条 (\d+) → 字段详情 (\d+)（收起为 (\d+) 预览条）→ 结果页脚 (\d+)/.exec(stripLine)
  const findRule = rule('.findbar')
  return {
    strip,
    findHeight: px(findRule, 'height'),
    findPadX: (() => {
      const match = /padding:\s*[\d.]+px\s+([\d.]+)px/.exec(findRule)
      return match ? Number(match[1]) : NaN
    })(),
    fieldWidth: px(rule('.fb-field'), 'width'),
    fieldHeight: px(rule('.fb-field'), 'height'),
    countMinWidth: px(rule('.fb-count'), 'min-width'),
    hintFont: px(rule('.fb-hint'), 'font-size'),
    /** 设计 main-v2#L251：.res-foot{height:24px;border-top:1px}；DEV-D1 裁决页脚实际 25。 */
    footHeight: px(rule('.res-foot'), 'height'),
    colors: {
      warn: { light: token('warn')[0], dark: token('warn')[1] },
      warnTint: { light: token('warn-tint')[0], dark: token('warn-tint')[1] },
      line: { light: token('line')[0], dark: token('line')[1] },
    },
  }
}

/**
 * 条带几何/样式快照：一次 evaluate 读完，V/C 类断言复用。
 * 交互类断言（I1 展开、I2 拖高）改动了面板后要 invalidate，否则读到旧值。
 */
const snapshots = new WeakMap()
function measure(page) {
  if (!snapshots.has(page)) {
    snapshots.set(page, page.evaluate((selectors) => {
      const box = (node) => {
        if (!node) return null
        const rect = node.getBoundingClientRect()
        return { top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom, w: rect.width, h: rect.height }
      }
      const styleOf = (node) => (node ? getComputedStyle(node) : null)
      const num = (value) => parseFloat(value) || 0
      const pick = (selector) => document.querySelector(selector)
      const bar = pick(selectors.find)
      const field = pick(selectors.field)
      const input = pick(selectors.input)
      const count = pick(selectors.count)
      const hint = pick(selectors.hint)
      const foot = pick(selectors.foot)
      const actions = pick(selectors.actions)
      const barStyle = styleOf(bar)
      const fieldStyle = styleOf(field)
      const countStyle = styleOf(count)
      const hintStyle = styleOf(hint)
      const footStyle = styleOf(foot)
      const hintNode = pick(selectors.warningNote)
      const hintNoteStyle = styleOf(hintNode)
      return {
        find: bar ? {
          ...box(bar),
          paddingLeft: num(barStyle?.paddingLeft),
          children: [...bar.children].map((node) => (typeof node.className === 'string' ? node.className : '')),
        } : null,
        field: field ? {
          ...box(field),
          borderTopWidth: num(fieldStyle?.borderTopWidth),
          borderLeftWidth: num(fieldStyle?.borderLeftWidth),
          paddingLeft: num(fieldStyle?.paddingLeft),
        } : null,
        input: input ? { ...box(input), value: input.value, fontSize: num(styleOf(input)?.fontSize) } : null,
        count: count ? {
          ...box(count),
          text: (count.textContent || '').trim(),
          minWidth: num(countStyle?.minWidth),
          textAlign: countStyle?.textAlign,
          fontSize: num(countStyle?.fontSize),
        } : null,
        hint: hint ? {
          ...box(hint),
          fontSize: num(hintStyle?.fontSize),
          borderTopWidth: num(hintStyle?.borderTopWidth),
          borderLeftWidth: num(hintStyle?.borderLeftWidth),
          display: hintStyle?.display,
        } : null,
        foot: foot ? {
          ...box(foot),
          clientHeight: foot.clientHeight,
          scrollHeight: foot.scrollHeight,
          text: (foot.textContent || '').trim(),
          buttons: [...foot.querySelectorAll('button')].map((button) => ({
            label: (button.getAttribute('aria-label') || button.textContent || '').trim(),
            ...box(button),
          })),
        } : null,
        actions: actions ? { ...box(actions), children: [...actions.children].map((node) => (typeof node.className === 'string' ? node.className : '')) } : null,
        preview: box(pick(selectors.preview)),
        viewer: box(pick(selectors.viewer)),
        resizer: box(pick(selectors.resizer)),
        warningNote: hintNode ? {
          ...box(hintNode),
          borderLeftWidth: num(hintNoteStyle?.borderLeftWidth),
          borderLeftColor: hintNoteStyle?.borderLeftColor,
          borderTopWidth: num(hintNoteStyle?.borderTopWidth),
          borderTopColor: hintNoteStyle?.borderTopColor,
          bg: hintNoteStyle?.backgroundColor,
          text: (hintNode.textContent || '').trim().slice(0, 30),
        } : null,
        findOpen: !!bar,
      }
    }, { find: FIND, field: FIELD, input: INPUT, count: COUNT, hint: HINT, foot: FOOT, actions: ACTIONS, preview: PREVIEW, viewer: VIEWER, resizer: RESIZER, warningNote: WARNING_NOTE }))
  }
  return snapshots.get(page)
}

const invalidate = (page) => snapshots.delete(page)
const near = (a, b, tolerance = 0.5) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tolerance
const round = (value) => (Number.isFinite(value) ? value.toFixed(2) : String(value))

/** 网格获焦后按 Ctrl+F 打开查找条；打开后等条带出现再返回。 */
async function openFind(page) {
  await page.locator('.db-grid-scroll').first().click({ position: { x: 40, y: 40 } }).catch(() => {})
  if (!(await page.locator(FIND).count())) await page.keyboard.press('Control+f')
  await page.locator(FIND).first().waitFor({ state: 'visible', timeout: 3000 })
  invalidate(page)
}

/** 选中第 row 行第 col 列（数字或为 1 起），并等预览条/详情面板出现。 */
async function selectCell(page, row, col) {
  const cell = page.locator(`.db-grid-scroll tbody tr:nth-child(${row}) td:nth-child(${col})`).first()
  await cell.click()
  await page.locator(`${PREVIEW}, ${VIEWER}`).first().waitFor({ state: 'visible', timeout: 3000 })
  invalidate(page)
  return cell
}

async function run() {
  const design = await readDesign()
  const [findBar, divider, detail, collapsed, foot] = (design.strip ?? []).slice(1).map(Number)
  const checks = [
    {
      id: 'M08-V1', dim: 'V', mutation: '把 .db-query-result-search-slot 移回页脚内（flex 行内），查找条会与页脚同行，顺序断言必须变红',
      designRef: `设计 spec-v2#L861（${design.strip?.[0] ?? '网格 → 查找条 26 → 分隔条 4 → 字段详情 150（收起为 24 预览条）→ 结果页脚 24'}）`,
      expected: `纵向顺序 网格 → 查找条 ${findBar} → 分隔条 ${divider} → 详情内容 ${detail}（面板总高 ${detail + divider}）→ 页脚 25（DEV-D1），各段不重叠`,
      run: async ({ page }) => {
        await openFind(page)
        const snapshot = await measure(page)
        if (!snapshot?.find || !snapshot.foot) return { pass: false, actual: '查找条或页脚未渲染' }
        const grid = await page.evaluate(() => {
          const node = document.querySelector('.db-grid-scroll')
          if (!node) return null
          const rect = node.getBoundingClientRect()
          return { bottom: rect.bottom, top: rect.top }
        })
        const barOk = near(snapshot.find.h, findBar)
        const footOk = near(snapshot.foot.h, 25, 0.6)
        const orderOk = !!grid && grid.bottom <= snapshot.find.top + 0.5 && snapshot.find.bottom <= snapshot.foot.top + 0.5
        return {
          pass: barOk && footOk && orderOk,
          actual: `查找条高=${round(snapshot.find.h)}（期望 ${findBar}）页脚高=${round(snapshot.foot.h)}（期望 25）网格底=${round(grid?.bottom)} 查找条=${round(snapshot.find?.top)}-${round(snapshot.find?.bottom)} 页脚顶=${round(snapshot.foot?.top)}`,
        }
      },
    },
    {
      id: 'M08-V2', dim: 'V', mutation: '把查找条塞进 .db-query-result-actions 里，节点归属断言必须变红',
      designRef: '设计 spec-v2#L861（查找条贴网格底边，独立一行）+ E §9 V2',
      expected: '查找条在 .db-query-result-search-slot 内、不在页脚内；页脚内不出现 .db-grid-search',
      run: async ({ page }) => {
        await openFind(page)
        const snapshot = await measure(page)
        const inFoot = await page.evaluate((selector) => document.querySelectorAll(`${selector} .db-grid-search`).length, FOOT)
        const inSlot = await page.evaluate((selector) => document.querySelectorAll(`.db-query-result-search-slot > ${selector}`).length, '.db-grid-search')
        return {
          pass: inFoot === 0 && inSlot === 1 && !!snapshot?.find,
          actual: `页脚内查找条=${inFoot}（期望 0）search-slot 直属=${inSlot}（期望 1）`,
        }
      },
    },
    {
      id: 'M08-V3', dim: 'V', mutation: '把 .db-grid-search-field 的 width 去掉，输入框几何断言必须变红',
      designRef: `设计 main-v2#L410-416（.findbar 高 ${design.findHeight}；.fb-field ${design.fieldWidth}×${design.fieldHeight}；.fb-count min-width ${design.countMinWidth} 右对齐）`,
      expected: `查找条高 ${design.findHeight}；字段 ${design.fieldWidth}×${design.fieldHeight} 且输入/计数都在字段内；计数 min-width ${design.countMinWidth} 右对齐`,
      run: async ({ page }) => {
        await openFind(page)
        await page.locator(`${FIND} .db-grid-search-input`).fill('abc')
        const snapshot = await measure(page)
        if (!snapshot?.field || !snapshot.input || !snapshot.count) return { pass: false, actual: '字段/输入/计数未渲染' }
        const insideInput = snapshot.input.left >= snapshot.field.left - 0.5 && snapshot.input.right <= snapshot.field.right + 0.5
        const insideCount = snapshot.count.left >= snapshot.field.left - 0.5 && snapshot.count.right <= snapshot.field.right + 0.5
        const pass = near(snapshot.find.h, design.findHeight) &&
          near(snapshot.field.w, design.fieldWidth) && near(snapshot.field.h, design.fieldHeight) &&
          insideInput && insideCount &&
          near(snapshot.count.minWidth, design.countMinWidth) && snapshot.count.textAlign === 'right'
        return {
          pass,
          actual: `条高=${round(snapshot.find?.h)} 字段=${round(snapshot.field.w)}×${round(snapshot.field.h)}（期望 ${design.fieldWidth}×${design.fieldHeight}）输入=${round(snapshot.input.w)}×${round(snapshot.input.h)} 在字段内=${insideInput} 计数=${round(snapshot.count.w)} min-width=${snapshot.count.minWidth} 对齐=${snapshot.count.textAlign} 在字段内=${insideCount}`,
        }
      },
    },
    {
      id: 'M08-V4', dim: 'V', mutation: '给 .db-grid-search-hint 加 1px 边框或去掉 margin-left:auto，断言必须变红',
      designRef: `设计 main-v2#L421（.fb-hint{margin-left:auto;font-size:${design.hintFont}px;color:var(--db-placeholder);white-space:nowrap}，无边框）+ D12（9.5 会破基线，取 10）`,
      expected: `Esc 提示字号 ${design.hintFont}–10（D12）、无边框、贴右（右端距条右端 ≈ ${design.findPadX}）`,
      run: async ({ page }) => {
        await openFind(page)
        const snapshot = await measure(page)
        if (!snapshot?.hint) return { pass: false, actual: '未找到 Esc 提示' }
        const fontOk = snapshot.hint.fontSize >= design.hintFont - 0.01 && snapshot.hint.fontSize <= 10.01
        const borderOk = snapshot.hint.borderTopWidth === 0 && snapshot.hint.borderLeftWidth === 0
        const rightOk = near(snapshot.find.right - snapshot.hint.right, design.findPadX, 1.5)
        return {
          pass: fontOk && borderOk && rightOk,
          actual: `字号=${snapshot.hint.fontSize}（期望 ${design.hintFont}–10）边框=${snapshot.hint.borderTopWidth}/${snapshot.hint.borderLeftWidth}（期望 0）右内距=${round((snapshot.find?.right ?? NaN) - snapshot.hint.right)}（期望 ${design.findPadX}）`,
        }
      },
    },
    {
      id: 'M08-V5', dim: 'V', mutation: '给 .db-sql-result-foot 去掉 flex-wrap:nowrap，575 下会换行、页脚高翻倍，断言必须变红',
      designRef: `设计 main-v2#L251（.res-foot 单行定高）+ DEV-D1（裁决 25）+ main-v2#L858-863（页脚无人工 SQL 说明）+ E §9 V5（≤300 隐资源动作）`,
      expected: '页脚 25 单行不换行；页脚不含「人工 SQL · 按数据库账号权限执行」（main-v2#L858-863）；≤300 容器隐藏资源动作入口',
      run: async ({ page }) => {
        const snapshot = await measure(page)
        if (!snapshot?.foot) return { pass: false, actual: '未找到结果页脚' }
        const single = near(snapshot.foot.h, 25, 0.6) && snapshot.foot.scrollHeight <= snapshot.foot.clientHeight + 1
        // 该说明节点已按设计删除；断言改成「不存在」，防止有人回填。
        const legacyHint = await page.evaluate((selector) => document.querySelectorAll(`${selector} .db-sql-foot-hint`).length, FOOT)
        const containerWidth = await page.evaluate((selector) => document.querySelector(selector)?.parentElement?.clientWidth ?? 0, FOOT)
        if (containerWidth > 300) {
          return { pass: single && legacyHint === 0, actual: `页脚高=${round(snapshot.foot.h)} scroll=${snapshot.foot.scrollHeight}/${snapshot.foot.clientHeight} 旧说明节点=${legacyHint}（期望 0）容器=${containerWidth}（>300，资源动作项不适用）` }
        }
        const actionNodes = await page.evaluate((selector) => [...document.querySelectorAll(`${selector} > .db-icon-button`)].map((node) => getComputedStyle(node).display), ACTIONS)
        return {
          pass: single && legacyHint === 0 && actionNodes.every((display) => display === 'none'),
          actual: `页脚高=${round(snapshot.foot.h)} 旧说明节点=${legacyHint} 容器=${containerWidth} 资源动作 display=[${actionNodes.join(',')}]`,
        }
      },
    },
    {
      id: 'M08-V6', dim: 'V', mutation: '把 DOCK_DEFAULT_HEIGHT 改成 120，详情高度断言必须变红',
      designRef: `设计 spec-v2#L861（查找条 ${findBar} → 分隔条 ${divider} → 字段详情 ${detail} 三个**串联块**，收起为 ${collapsed} 预览条）+ L364（只读 172）`,
      expected: `选中出 ${collapsed} 预览条；展开后面板总高 = 详情内容 ${detail} + 分隔条 ${divider} = ${detail + divider}；` +
        `现实现 DOCK_DEFAULT_HEIGHT=${detail} 是面板总高（含缝），故正文只有 ${detail - divider}，差 ${divider}px（待办属 m09 片）`,
      run: async ({ page }) => {
        await selectCell(page, 2, 2)
        const collapsedSnapshot = await measure(page)
        const previewOk = !!collapsedSnapshot?.preview && near(collapsedSnapshot.preview.h, collapsed)
        await page.getByRole('button', { name: '展开字段详情' }).first().click()
        await page.locator(VIEWER).first().waitFor({ state: 'visible', timeout: 3000 })
        invalidate(page)
        const expandedSnapshot = await measure(page)
        // 设计是三个串联块：详情**内容** 150 + 分隔条 4 → 面板总高 154。DOM 里分隔条嵌在面板内，
        // 所以内容高 = 面板总高 − 分隔条高，两个数都要判，不能只看总高。
        const panelTotal = expandedSnapshot?.viewer?.h ?? NaN
        const dividerHeight = expandedSnapshot?.resizer?.h ?? NaN
        const contentHeight = panelTotal - dividerHeight
        const panelOk = near(panelTotal, detail + divider)
        const contentOk = near(contentHeight, detail)
        const dividerOk = near(dividerHeight, divider)
        return {
          pass: previewOk && panelOk && contentOk && dividerOk,
          actual: `预览条=${round(collapsedSnapshot?.preview?.h)}（期望 ${collapsed}）面板总高=${round(panelTotal)}（期望 ${detail + divider}）` +
            `内容高=${round(contentHeight)}（期望 ${detail}）分隔条=${round(dividerHeight)}（期望 ${divider}）`,
        }
      },
    },
    {
      id: 'M08-V7', dim: 'V', mutation: '把页脚 overflow 改回 visible 并给动作组加超宽内容，裁切断言必须变红',
      designRef: 'E §9 V7（页脚动作组不被裁切；页脚 overflow:hidden 下所有按钮盒必须在页脚盒内）',
      expected: '页脚内每个按钮的四边都在页脚盒内，无被 overflow:hidden 切掉一半的键',
      run: async ({ page, viewport }) => {
        const snapshot = await measure(page)
        if (!snapshot?.foot) return { pass: false, actual: '未找到结果页脚' }
        const outside = snapshot.foot.buttons.filter((button) => button.right > snapshot.foot.right + 0.5 || button.left < snapshot.foot.left - 0.5 || button.bottom > snapshot.foot.bottom + 0.5)
        return {
          pass: outside.length === 0,
          actual: `视口=${viewport.width} 页脚按钮=[${snapshot.foot.buttons.map((button) => button.label).join(' | ')}] 越界=[${outside.map((button) => button.label).join(' | ') || '无'}]`,
        }
      },
    },
    {
      id: 'M08-V8', dim: 'V', mutation: '把「保存修改」或「新增」从维护菜单挪回页脚直出（去掉 priority:overflow），断言必须变红',
      designRef: '设计 main-v2#L858-863（页脚内容）+ #L1371-1375（维护菜单）+ D26 / D39',
      expected: '页脚无「人工 SQL · 按数据库账号权限执行」、无直出「保存修改 / 新增」；两者只作「…更多维护操作」菜单项；「已选 / 共 N 条」列功能缺口（不判红）',
      run: async ({ page }) => {
        const snapshot = await measure(page)
        if (!snapshot?.foot) return { pass: false, actual: '未找到结果页脚' }
        const hasHint = snapshot.foot.text.includes('人工 SQL · 按数据库账号权限执行')
        const directSave = snapshot.foot.buttons.some((button) => button.label === '保存修改')
        const directAdd = snapshot.foot.buttons.some((button) => button.label === '新增')
        // 保存修改/新增都是菜单项（role=menuitem），必须先展开「更多维护操作」才在 DOM 里。
        const more = page.getByRole('button', { name: '更多维护操作', exact: true })
        let menuSave = false
        let menuAdd = false
        if (await more.count()) {
          await more.first().click()
          const item = page.getByRole('menuitem', { name: '保存修改', exact: true })
          await item.waitFor({ state: 'visible', timeout: 2000 }).catch(() => {})
          menuSave = (await item.count()) > 0
          menuAdd = (await page.getByRole('menuitem', { name: '新增', exact: true }).count()) > 0
          await page.keyboard.press('Escape')
        }
        return {
          pass: !hasHint && !directSave && !directAdd && menuSave && menuAdd,
          actual: `页脚含人工 SQL=${hasHint}（期望 false）直出保存修改=${directSave}（期望 false）直出新增=${directAdd}（期望 false）菜单含保存修改=${menuSave} 新增=${menuAdd}（期望 true）`,
          designGaps: [{
            id: 'DESIGN-GAP-D26',
            title: '页脚「已选 N 列 / 共 N 条」',
            reason: '设计 main-v2#L863 有该组计数，但本仓网格无列多选能力，属功能缺口不是样式',
            keep: '页脚现为「共 N 行 · X ms」摘要',
            guardrail: '页脚摘要必须给出总行数（`共 N 行`），数字不得为 0 或空',
          }],
        }
      },
    },
    {
      id: 'M08-C1', dim: 'C', mutation: '把 CellDetailViewer 的 isNull 分支改成显示 "0"，断言必须变红',
      designRef: 'E §9 C1（未知「—」≠ 0；NULL 必须与数值 0 可区分）',
      expected: 'NULL 单元格在详情面板中的正文是可辨识的未知标记（NULL 或 —），不等于 "0"',
      run: async ({ page }) => {
        await selectCell(page, 2, 3)
        await page.getByRole('button', { name: '展开字段详情' }).first().click()
        await page.locator(`${VIEWER} .db-cell-detail`).first().waitFor({ state: 'visible', timeout: 3000 })
        const body = await page.locator(`${VIEWER} .db-cell-detail`).first().innerText()
        const text = body.trim()
        const pass = text !== '0' && (text === 'NULL' || text === '—' || text === 'null')
        return { pass, actual: `NULL 单元格正文="${text}"` }
      },
    },
    {
      id: 'M08-C2', dim: 'C', mutation: '把 .db-warning-note 的 border-left 去掉，断言必须变红',
      designRef: 'E §9 C2 + 裁决（「结果未知」= 2px 琥珀左指示条 + 琥珀边框 + 淡琥珀底，深浅两色都要能分辨）',
      expected: '未知写入警告：2px --db-warn 左条、上下边框为琥珀色、底色为淡琥珀（非透明）',
      run: async ({ page, theme, fixture }) => {
        if (typeof fixture?.unknownNotice !== 'function') {
          return { status: 'NOT-QUANTIFIABLE', actual: '夹具未提供 unknownNotice()，无法制造「结果未知」状态' }
        }
        await fixture.unknownNotice()
        invalidate(page)
        const snapshot = await measure(page)
        const note = snapshot?.warningNote
        if (!note) return { pass: false, actual: '未找到 .db-warning-note' }
        const warn = hexToRgb(design.colors.warn[theme] ?? '')
        const pass = near(note.borderLeftWidth, 2) && note.borderLeftColor === warn &&
          note.borderTopWidth > 0 && note.borderTopColor === warn &&
          note.bg !== 'rgba(0, 0, 0, 0)' && note.bg !== 'transparent'
        return {
          pass,
          actual: `左条=${note.borderLeftWidth}px/${note.borderLeftColor} 上框=${note.borderTopWidth}px/${note.borderTopColor} 底=${note.bg}；期望 2px/${warn} + 琥珀上框 + 淡琥珀底`,
        }
      },
    },
    {
      id: 'M08-C3', dim: 'C', mutation: '把 td.is-cell-match 的 background 改回旧 --db-search-match，断言必须变红',
      designRef: '设计 main-v2#L423-424（td.hit → --db-warn-tint；当前命中 inset 2px --db-warn）；E 的 R-M57 出处有误，已上报',
      expected: '命中单元格底色 = --db-warn-tint；当前命中额外有 2px --db-warn 内描边',
      run: async ({ page, theme }) => {
        await openFind(page)
        await page.locator(`${FIND} .db-grid-search-input`).fill('abc')
        await page.waitForFunction(() => document.querySelectorAll('td.is-cell-match').length > 0, undefined, { timeout: 5000 }).catch(() => {})
        const hits = await page.evaluate(() => {
          const match = document.querySelector('td.is-cell-match')
          const current = document.querySelector('td.is-cell-match-current')
          const note = (node) => (node ? getComputedStyle(node) : null)
          return {
            count: document.querySelectorAll('td.is-cell-match').length,
            matchBg: match ? note(match).backgroundColor : null,
            currentShadow: current ? note(current).boxShadow : null,
          }
        })
        const tint = hexToRgb(design.colors.warnTint[theme] ?? '')
        const warn = hexToRgb(design.colors.warn[theme] ?? '')
        const pass = hits.count > 0 && hits.matchBg === tint && !!hits.currentShadow &&
          hits.currentShadow.includes('2px') && hits.currentShadow.includes(warn)
        return { pass, actual: `命中=${hits.count} 底色=${hits.matchBg}（期望 ${tint}）当前命中描边=${hits.currentShadow}（期望含 2px ${warn}）` }
      },
    },
    {
      id: 'M08-F1', dim: 'F', mutation: '把 match.ts 的比较改成区分大小写，abc 命中数会变 1，断言必须变红',
      designRef: `设计 main-v2#L829（Esc 前显示「1 / 3」）+ 实现计数格式 n/m`,
      expected: `真实键入 abc → 命中 ${FIXTURE.findHits} 处，计数显示 1/${FIXTURE.findHits}`,
      run: async ({ page }) => {
        await openFind(page)
        const input = page.locator(INPUT).first()
        await input.click()
        await page.keyboard.type('abc', { delay: 20 })
        await page.waitForFunction((selector) => /^\d+\/\d+$/.test(document.querySelector(selector)?.textContent?.trim() ?? ''), COUNT, { timeout: 3000 }).catch(() => {})
        const snapshot = await measure(page)
        const hits = await page.evaluate(() => document.querySelectorAll('td.is-cell-match').length)
        return { pass: snapshot?.count?.text === `1/${FIXTURE.findHits}` && hits === FIXTURE.findHits, actual: `计数=${snapshot?.count?.text}（期望 1/${FIXTURE.findHits}）命中格=${hits}` }
      },
    },
    {
      id: 'M08-F2', dim: 'F', mutation: '去掉 onNext 的滚动逻辑，流转后网格不滚动，断言必须变红',
      designRef: '设计 spec-v2#L674（n / m 与上一条/下一条归查找条）+ E §9 F2',
      expected: '↓/↑ 与「下一条」按钮切换当前命中，计数随之变化，网格滚到命中处',
      run: async ({ page }) => {
        await openFind(page)
        await page.locator(INPUT).first().fill('abc')
        await page.waitForFunction(() => document.querySelectorAll('td.is-cell-match').length > 0, undefined, { timeout: 3000 }).catch(() => {})
        const scrollBefore = await page.evaluate(() => document.querySelector('.db-grid-scroll')?.scrollTop ?? 0)
        await page.getByRole('button', { name: '下一条' }).first().click()
        await page.waitForFunction(() => (document.querySelector('.db-grid-search-count')?.textContent ?? '').trim().startsWith('2/'), undefined, { timeout: 3000 }).catch(() => {})
        const afterNext = (await page.locator(COUNT).first().innerText()).trim()
        const scrollAfter = await page.evaluate(() => document.querySelector('.db-grid-scroll')?.scrollTop ?? 0)
        await page.getByRole('button', { name: '上一条' }).first().click()
        await page.waitForFunction(() => (document.querySelector('.db-grid-search-count')?.textContent ?? '').trim().startsWith('1/'), undefined, { timeout: 3000 }).catch(() => {})
        const afterPrev = (await page.locator(COUNT).first().innerText()).trim()
        const moving = afterNext === '2/3' && afterPrev === '1/3'
        return { pass: moving && scrollAfter >= scrollBefore, actual: `下一条=${afterNext} 上一条=${afterPrev} scrollTop ${scrollBefore}→${scrollAfter}` }
      },
    },
    {
      id: 'M08-F3', dim: 'F', mutation: '去掉 compensateDelete 分支，宿主拦截 Backspace 后值不变，断言必须变红',
      designRef: 'E §9 F3（真机曾红：宿主任 window 捕获阶段 preventDefault(Backspace)，产品需自己补偿删除）',
      expected: '真实键入 abc 后按一次 Backspace，输入值变为 ab（不是整段清空、也不是原样不动）',
      run: async ({ page }) => {
        await openFind(page)
        const input = page.locator(INPUT).first()
        await input.click()
        await page.keyboard.type('abc', { delay: 20 })
        await page.keyboard.press('Backspace')
        await page.waitForFunction((selector) => document.querySelector(selector)?.value === 'ab', INPUT, { timeout: 3000 }).catch(() => {})
        const value = await input.inputValue()
        return { pass: value === 'ab', actual: `Backspace 后值="${value}"（期望 "ab"）` }
      },
    },
    {
      id: 'M08-F4', dim: 'F', mutation: '把 Esc 分支改成只 stopPropagation 不调 onClose，断言必须变红',
      designRef: '设计 spec-v2#L666（Esc 只关查找条，不改网格选中）',
      expected: '按 Esc 后查找条关闭、输入清空，网格选中不变',
      run: async ({ page }) => {
        await selectCell(page, 2, 2)
        const selectedBefore = await page.evaluate(() => document.querySelectorAll('.db-grid-scroll td.is-selected, .db-grid-scroll td[aria-selected="true"]').length)
        await openFind(page)
        await page.locator(INPUT).first().fill('abc')
        await page.locator(INPUT).first().press('Escape')
        await page.locator(FIND).first().waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
        invalidate(page)
        const snapshot = await measure(page)
        const selectedAfter = await page.evaluate(() => document.querySelectorAll('.db-grid-scroll td.is-selected, .db-grid-scroll td[aria-selected="true"]').length)
        return {
          pass: snapshot?.findOpen !== true && (selectedAfter > 0) === (selectedBefore > 0),
          actual: `查找条仍在=${snapshot?.findOpen} 选中格 ${selectedBefore}→${selectedAfter}`,
        }
      },
    },
    {
      id: 'M08-F5', dim: 'F', mutation: '把 copy() 改成复制空串，断言必须变红',
      designRef: '设计 spec-v2#L274（详情面板含「复制」）+ E §9 F5（E 写「复制摘要」，设计无该入口，缺口见 designGaps）',
      expected: '点详情面板「复制」后剪贴板 = 该单元格原文',
      run: async ({ page }) => {
        await selectCell(page, 3, 2)
        const cellText = (await page.locator('.db-grid-scroll tbody tr:nth-child(3) td:nth-child(2)').first().innerText()).trim()
        await page.getByRole('button', { name: '展开字段详情' }).first().click()
        await page.locator(VIEWER).first().waitFor({ state: 'visible', timeout: 3000 })
        await page.evaluate(() => {
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__copied = text } } })
        })
        await page.locator(`${VIEWER} .db-cell-detail-actions`).getByRole('button', { name: /复制/ }).first().click()
        await page.waitForFunction(() => typeof window.__copied === 'string', undefined, { timeout: 3000 }).catch(() => {})
        const copied = await page.evaluate(() => window.__copied ?? null)
        return {
          pass: typeof copied === 'string' && copied.trim() === cellText,
          actual: `剪贴板=${JSON.stringify(copied)} 单元格=${JSON.stringify(cellText)}`,
          designGaps: [{
            id: 'DESIGN-GAP-m08-F5',
            title: '「复制摘要」入口',
            reason: '设计 main-v2#L858-863 页脚无复制动作，复制在结果头（m06）与详情面板（spec-v2#L274）；E §9 F5 的「复制摘要」无设计出处',
            keep: '详情面板「复制」',
            guardrail: '详情面板复制必须与单元格原文逐字一致',
          }],
        }
      },
    },
    {
      id: 'M08-F6', dim: 'F', mutation: '把 UnknownGridNotice 的渲染条件改成 false，断言必须变红',
      designRef: 'E §9 F6（超限/未知写入时出现「结果未知」提示）',
      expected: '出现「结果未知」警告块，且块内给出原操作与核验入口',
      run: async ({ page, fixture }) => {
        if (typeof fixture?.unknownNotice !== 'function') {
          return { status: 'NOT-QUANTIFIABLE', actual: '夹具未提供 unknownNotice()，无法制造「结果未知」状态' }
        }
        await fixture.unknownNotice()
        invalidate(page)
        const snapshot = await measure(page)
        const note = snapshot?.warningNote
        const hasAction = await page.locator(`${WARNING_NOTE} button`).count()
        return { pass: !!note && note.text.includes('结果未知') && hasAction > 0, actual: `警告文案="${note?.text ?? ''}" 核验按钮=${hasAction}` }
      },
    },
    {
      id: 'M08-I1', dim: 'I', mutation: '把「展开字段详情」按钮的 onClick 去掉，断言必须变红',
      designRef: `设计 spec-v2#L378/L424（预览条 ↔ 展开面板）+ L861（${collapsed} ↔ ${detail}）`,
      expected: '点预览条「展开字段详情」从 24 条切到 150 面板；点面板「收起字段详情」回到 24 条',
      run: async ({ page }) => {
        await selectCell(page, 2, 2)
        await page.getByRole('button', { name: '展开字段详情' }).first().click()
        await page.locator(VIEWER).first().waitFor({ state: 'visible', timeout: 3000 })
        invalidate(page)
        const expandedHeight = (await measure(page))?.viewer?.h
        await page.getByRole('button', { name: '收起字段详情' }).first().click()
        await page.locator(PREVIEW).first().waitFor({ state: 'visible', timeout: 3000 })
        invalidate(page)
        const collapsedHeight = (await measure(page))?.preview?.h
        return { pass: near(expandedHeight, detail) && near(collapsedHeight, collapsed), actual: `展开=${round(expandedHeight)}（期望 ${detail}）收起=${round(collapsedHeight)}（期望 ${collapsed}）` }
      },
    },
    {
      id: 'M08-I2', dim: 'I', mutation: '把 onResize 的像素换算改成 ×2，断言必须变红',
      designRef: '设计 spec-v2#L861（字段详情可拖高）+ E §9 I2（位移 1:1）',
      expected: `拖分隔条上移 40px，面板高度 +40（150→190），误差 ≤1`,
      run: async ({ page }) => {
        await selectCell(page, 2, 2)
        await page.getByRole('button', { name: '展开字段详情' }).first().click()
        await page.locator(RESIZER).first().waitFor({ state: 'visible', timeout: 3000 })
        invalidate(page)
        const before = (await measure(page))?.viewer?.h
        const box = await page.locator(RESIZER).first().boundingBox()
        if (!box) return { pass: false, actual: '未找到分隔条' }
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await page.mouse.down()
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 40, { steps: 8 })
        await page.mouse.up()
        await page.waitForFunction(([selector, expected]) => {
          const node = document.querySelector(selector)
          return node ? Math.abs(node.getBoundingClientRect().height - expected) <= 1 : false
        }, [VIEWER, (before ?? detail) + 40], { timeout: 3000 }).catch(() => {})
        invalidate(page)
        const after = (await measure(page))?.viewer?.h
        return { pass: near(after - before, 40, 1), actual: `拖前=${round(before)} 拖后=${round(after)} 差=${round(after - before)}（期望 40）` }
      },
    },
    {
      id: 'M08-I3', dim: 'I', mutation: '把维护开关从 <button> 换成 <span>，断言必须变红',
      designRef: 'E §9 I3（页脚按钮可 Tab 到、Enter 可触发）+ 设计 main-v2#L264（.foot-toggle 是 button[aria-pressed]）',
      expected: '页脚「维护模式」按钮可被聚焦，Enter 后 aria-pressed 翻转，再按 Enter 复原',
      run: async ({ page }) => {
        const toggle = page.locator(`${FOOT} button`).filter({ hasText: /维护/ }).first()
        if (!(await toggle.count())) return { pass: false, actual: '页脚未找到维护模式按钮' }
        await toggle.focus()
        const focused = await page.evaluate((selector) => document.activeElement?.closest(selector) !== null, FOOT)
        const before = await toggle.getAttribute('aria-pressed')
        await page.keyboard.press('Enter')
        await page.waitForFunction((selector) => document.querySelector(selector)?.getAttribute('aria-pressed') !== null, `${FOOT} button`, { timeout: 3000 }).catch(() => {})
        const after = await toggle.getAttribute('aria-pressed')
        await page.keyboard.press('Enter')
        const restored = await toggle.getAttribute('aria-pressed')
        return { pass: focused && before !== after && restored === before, actual: `聚焦=${focused} aria-pressed ${before}→${after}→${restored}` }
      },
    },
    {
      id: 'M08-I4', dim: 'I', mutation: '把 onClose 里的 grid focus 去掉，断言必须变红',
      designRef: '设计 spec-v2#L666（Esc 关查找条）+ E §9 I4（关闭后焦点回网格）',
      expected: 'Esc 关闭查找条后，焦点回到 .db-grid-scroll（可继续用键盘导航）',
      run: async ({ page }) => {
        await openFind(page)
        await page.locator(INPUT).first().press('Escape')
        await page.locator(FIND).first().waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
        const focused = await page.evaluate(() => !!document.activeElement?.closest('.db-grid-scroll'))
        invalidate(page)
        return { pass: focused, actual: `关闭后焦点在网格=${focused}（activeElement=${await page.evaluate(() => document.activeElement?.className ?? document.activeElement?.tagName ?? '')})` }
      },
    },
  ]

  return runModule('m08', {
    regions: REGIONS,
    viewports: VIEWPORTS,
    theme: THEMES,
    fixture: FIXTURE,
    checks,
    // 本轮只交草稿，未做「改坏 → 红 → 还原 → 复绿」；每条做完后从这里删 id。
    unverifiedByMutation: [
      'M08-V1', 'M08-V2', 'M08-V3', 'M08-V4', 'M08-V5', 'M08-V6', 'M08-V7', 'M08-V8',
      'M08-C1', 'M08-C2', 'M08-C3',
      'M08-F1', 'M08-F2', 'M08-F3', 'M08-F4', 'M08-F5', 'M08-F6',
      'M08-I1', 'M08-I2', 'M08-I3', 'M08-I4',
    ],
  })
}

run().catch((error) => {
  console.error('[m08] 运行失败：', error?.stack || error)
  process.exitCode = 1
})
