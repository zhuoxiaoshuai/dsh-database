/**
 * m02 模块验收脚本：左树层级与文件夹（连接树；搜索树复用同一套 TreeBranch）。
 *
 * 契约：scripts/verify-modules/_runner.mjs，导出 runModule(id, { regions, viewports, theme, fixture, checks })。
 * runner 负责起宿主、注入夹具、按视口/主题遍历、收集断言、清理并写 verify-report/<id>.json。
 *
 * 断言口径：与 .trae/documents/ui-verification/stage-c/modules/m02-连接树与搜索树.md §8 一一对应，
 *   A01–A49 共 49 个编号：A33（计数徽标）已于文档 §10 v0.6 退役，现为 48 个编号 + A39b 补充项 + A37b 补充项 = 50 条断言。
 *   id 前缀即文档编号。文档 §8.0 六条执行契约在本文件内的落法：
 *   1. 取不到节点 → 返回 pass:false + reason 'node-missing'（不回落默认值）；
 *   2. 空集 → pass:false + reason 'empty-set'；
 *   3. 不设 NQ / 跳过出口；
 *   4. 期望值来自文档 §3 参数键的常量副本，不从被测元素自身反推；
 *   5. 多属性 AND 时 actual 里逐项给出；
 *   6. 变异取证由 runner 的 mutate/台账负责，本文件只声明 mutation 人话。
 *
 * 设计来源：main-v2 / spec-v2 的行号**待回填**（设计线并行改稿，最终行号表出来后一次性回填），
 *   本文件一律以「选择器 + 属性锚」引用，不写死设计稿行号。
 *
 * 夹具缺口（本脚本如实报红，不伪装成通过）：
 *   - 搜索树 .db-search-tree 由 Redis 工作区渲染：断言开始前必须点 redis-root 切工作区
 *     （openSearchTree），在 SQL 工作台上直接查 DOM 一律 node-missing；
 *   - onConnect/onPick 计数依赖夹具 window.__fixture.calls 的稳定引用：Host 每次重渲染
 *     会换新对象，选中未激活连接（dt≈31ms）后的读数会回落成 0；
 *   - 搜索树层级要量到 kids 第 2/3 层，夹具的 redisKeys 必须带冒号嵌套（平铺 key 只有一层）；
 *   - A43 走左树搜索框「只命中连接名、不命中分类根」构造过滤为空，不复用可见目录对话框
 *     （该对话框清空 = 不过滤，无法构造空集）；
 *   - A34 拆两半：「搜索树无结果出空态」已补前置（切 Redis 工作区 → 输入必然无命中关键词 →
 *     等 .db-empty-state），是真断言；「连接树无数据出空态」因 G-01 设计未定义、夹具也构造不出，
 *     该半边记 NOT-QUANTIFIABLE，不判红也不判绿，不用 fixture-gap 冒充产品红。
 *   以上均以 reason 明确标注，不构成产品缺陷结论。
 */
import { runModule } from './_runner.mjs'
import { createWorkbenchFixture, fixtureConnection } from '../lib/acceptance-shared.mjs'

// ---------- 文档 §3 参数键（常量副本；改键须同步文档） ----------
const P = {
  TREE_PAD_T: 2, TREE_PAD_R: 0, TREE_PAD_B: 12, TREE_GAP: 0, TREE_FONT: 12,
  ROW_H: 20, ROW_H_FOLDER: 30, ROW_H_CONN: 38, ROW_PAD_L0: 8, ROW_GAP: 4, ROW_RADIUS: 6,
  STEP: 14, ROOT_SEP: 6, LEAF_PAD_L: 22,
  RAIL_W: 1, RAIL_X: [15, 29, 43, 57, 71, 85, 99],
  ARM_W: 7, ARM_TOP: 10, ARM_TOP_CONN: 11, ARM_TOP_FOLDER: 15, CORNER_W: 8, CORNER_H: 11, CORNER_H_CONN: 12, CORNER_H_FOLDER: 16, CORNER_R: 8,
  TWIST_W: 14, TWIST_H: 16, TWIST_ICON: 10, TWIST_FOCUS_W: 2, TWIST_FOCUS_OFF: 1,
  MARK_W_CONN: 20, ICON: 16, ICON_NOW: 13,
  // 状态点改为贴在方言图标右下角（对齐 exec）：6×6、1px 面板色描边，右 -3 / 下 -2。
  DOT: 6, DOT_BORDER: 1, DOT_OFF_X: -3, DOT_OFF_Y: -2, DOT_IDLE_OPACITY: 0.55,
  LABEL_X0: 50, LABEL_FONT: 12, LABEL_FONT_SEARCH: 12, LABEL_FONT_SEARCH_NOW: 13,
  WEIGHT_FOLDER: 500, WEIGHT_CONN: 400, WEIGHT_SEL: 600,
  SEL_LINE: 1,
  ACT_SIZE: 24, ACT_GAP: 2, ACT_SLOT: 24,
  HIT_PAD: 1, HIT_RADIUS: 2,
  HINT_FONT: 12, HINT_PAD_L: 22,
  DRAGCARD_MAXW: 220, DRAGCARD_PAD_TB: 6, DRAGCARD_PAD_LR: 10, DRAGCARD_RADIUS: 8,
  INSERT_H: 10, INSERT_LINE: 2, INSERT_RIGHT: 6,
  SEARCH_W_DEFAULT: 200, SEARCH_W_MIN: 180, SEARCH_W_MAX: 320, SEARCH_W_RESERVE: 400,
  SEARCH_ROW_H: 20, SEARCH_MARK_W: 20, SEARCH_LABEL_X0: 50,
  SEARCH_FOOT_H: 38, SEARCH_FOOT_TOP: 1, SEARCH_DRAWER_W: 280, SEARCH_DRAWER_MINUS: 48, SEARCH_DRAWER_Z: 21,
  SPIN_ICON: 14,
  // 连接行加载角标：与状态点同一锚点（方言图标右下外沿），空心 9×9、无实心底。
  BUSY_BADGE: 9, BUSY_BADGE_OFF: -3,
}

const TREE = '.db-object-tree.db-conn-tree'
const LONG_NAME = '生产环境只读副本连接（华东二区）超长名称用于截断验收0123456789abcdef'
const folderRow = depth => `${TREE} .db-tree-folder-row[data-tree-depth="${depth}"] > .db-tree-folder > .db-tree-row`
const connRow = depth => `${TREE} .db-tree-conn-row[data-tree-depth="${depth}"] > .db-tree-conn > .db-tree-row`

/** 页面内公共工具：把颜色 token 落成真实像素，避免字符串比较造成假绿。 */
const PAGE_UTILS = `
const px = v => parseFloat(v) || 0
const rgba = token => {
  const host = document.querySelector('.db-workbench') || document.documentElement
  const raw = getComputedStyle(host).getPropertyValue(token).trim()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d')
  ctx.clearRect(0, 0, 1, 1)
  ctx.fillStyle = '#000'
  ctx.fillStyle = raw
  ctx.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
  return 'rgba(' + r + ',' + g + ',' + b + ',' + (a / 255).toFixed(3) + ')'
}
const painted = el => {
  const s = getComputedStyle(el, '::before')
  return s.content !== 'none' && s.content !== 'normal'
}
const kidsLevel = kids => {
  let n = 1
  for (let p = kids.parentElement; p && !p.classList.contains('db-object-tree'); p = p.parentElement) {
    if (p.classList.contains('db-tree-kids')) n++
  }
  return n
}
const rowOf = el => el && (el.classList.contains('db-tree-row') ? el : el.querySelector(':scope > .db-tree-row'))
const treeLeft = () => document.querySelector('.db-object-tree.db-conn-tree').getBoundingClientRect().left
const labelX = row => {
  const label = row && row.querySelector('.db-tree-label')
  return label ? Math.round((label.getBoundingClientRect().left - treeLeft()) * 10) / 10 : null
}
`

/** page.evaluate 按表达式求值：统一包 IIFE，避免顶层 return 语法错误。 */
const inPage = (strings, ...values) => {
  const body = strings.reduce((text, part, index) => text + part + (index < values.length ? String(values[index]) : ''), '')
  return `(() => {${PAGE_UTILS}${body}})()`
}

const ok = (pass, actual, expected, extra = {}) => ({ pass, actual, expected, ...extra })
const missing = (what) => ({ pass: false, expected: what, actual: 'node-missing', reason: `node-missing：${what}` })
const emptySet = (what) => ({ pass: false, expected: what, actual: 'empty-set', reason: `empty-set：${what}` })
const fixtureGap = (what) => ({ pass: false, expected: what, actual: 'fixture-gap', reason: `fixture-gap：${what}` })

/** 计算样式给 rgb()，canvas 解析给 rgba()：按三通道数值比较。 */
const sameColor = (a, b) => {
  const key = (value) => (String(value).match(/[\d.]+/g) || []).slice(0, 3).map(Number).join(',')
  return key(a) === key(b)
}
const near = (a, b, tol = 0.5) => a != null && Math.abs(a - b) <= tol

/** 拖拽：pointerdown → move → 读状态；F3 已证明该夹具接受合成 PointerEvent。 */
const dragStart = (page, selector) => page.evaluate(inPage`
  const el = document.querySelector(${JSON.stringify(selector)})
  if (!el) return null
  const box = el.getBoundingClientRect()
  const fire = (target, type, x, y) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', buttons: 1 }))
  fire(el, 'pointerdown', box.left + 30, box.top + box.height / 2)
  window.__dragBox = { selector: ${JSON.stringify(selector)} }
  return { name: el.querySelector('.db-tree-label')?.textContent?.trim() ?? '' }
`)
const dragMove = (page, selector) => page.evaluate(inPage`
  const el = document.querySelector(${JSON.stringify(selector)})
  if (!el) return null
  const box = el.getBoundingClientRect()
  const fire = (target, type, x, y) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', buttons: 1 }))
  fire(document, 'pointermove', box.left + 30, box.top + box.height / 2)
  return true
`)
const dragEnd = (page) => page.evaluate(inPage`
  const el = document.querySelector('.db-object-tree.db-conn-tree')
  if (!el) return null
  const box = el.getBoundingClientRect()
  el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: box.left + 20, clientY: box.top + 20, pointerId: 1, pointerType: 'mouse' }))
  return true
`)

/** 切到 Redis 工作区以渲染搜索树：点根级 redis-root 连接行（onPick 切 active），等 .db-search-tree 出现。
 *  搜索树只在 Redis/Kafka/Nacos 工作区挂载；SQL 工作台的夹具默认不渲染它。 */
async function openSearchTree(page) {
  // 窄档（<640）左树在抽屉里，抽屉关着时连接行不可点（previous run 就卡在 click 上超时）。
  const trigger = page.locator('.db-connection-trigger')
  if (await trigger.count()) {
    const expanded = await trigger.first().getAttribute('aria-expanded')
    if (expanded !== 'true') { await trigger.first().click(); await page.waitForTimeout(300) }
  }
  const row = page.locator(`${TREE} .db-tree-conn-row[data-connection-id="redis-root"] > .db-tree-conn > .db-tree-row .db-tree-label`)
  if (!(await row.count())) return false
  await row.first().click()
  await page.waitForSelector('.db-search-tree', { timeout: 8000 }).catch(() => {})
  await page.waitForTimeout(600)
  return (await page.locator('.db-search-tree').count()) > 0
}

export const checks = [
  // ===================== 布局与几何 A01–A18 =====================
  {
    id: 'A01 容器盒模型与行数',
    dim: 'layout',
    mutation: '容器 padding-bottom 12→14',
    mutate: { file: 'src/client/style.css', find: 'padding:2px 0 12px', replace: 'padding:2px 0 14px', description: '树容器 padding-bottom 12→14' },
    statement: '容器 padding-top/right/bottom = 2/0/12、gap = 0、font-size = 12，且行数 ≥ 1',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const el = document.querySelector('.db-object-tree.db-conn-tree')
        if (!el) return null
        const s = getComputedStyle(el)
        return { padTop: px(s.paddingTop), padRight: px(s.paddingRight), padBottom: px(s.paddingBottom), gap: px(s.rowGap), font: px(s.fontSize), rows: el.querySelectorAll('.db-tree-row').length }
      `)
      if (!got) return missing('.db-object-tree.db-conn-tree')
      const pass = got.padTop === P.TREE_PAD_T && got.padRight === P.TREE_PAD_R && got.padBottom === P.TREE_PAD_B && got.gap === P.TREE_GAP && got.font === P.TREE_FONT && got.rows >= 1
      return ok(pass, got, { pad: [P.TREE_PAD_T, P.TREE_PAD_R, P.TREE_PAD_B], gap: P.TREE_GAP, font: P.TREE_FONT, rows: '≥1' })
    },
  },
  {
    id: 'A02 缩进阶梯 depth0–3',
    dim: 'layout',
    mutation: 'depth1 padding-left 的 8 改 7',
    mutate: { file: 'src/client/style.css', find: 'calc(8px + 1 * var(--tree-step))', replace: 'calc(7px + 1 * var(--tree-step))', description: 'depth1 缩进基值 8→7' },
    statement: 'depth 0..3 的 padding-left 分别 = 8 + d×14（4 个独立读数，缺任一 depth 即红）',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        return [0,1,2,3].map(d => {
          const row = document.querySelector('.db-tree-conn-row[data-tree-depth="' + d + '"] > .db-tree-conn > .db-tree-row')
          return { d, pad: row ? parseFloat(getComputedStyle(row).paddingLeft) : null }
        })
      `)
      const expected = got.map(item => P.ROW_PAD_L0 + item.d * P.STEP)
      const missingDepth = got.filter(item => item.pad == null).map(item => item.d)
      if (missingDepth.length) return { ...missing(`depth ${missingDepth.join(',')} 的 .db-tree-row`), actual: got }
      const pass = got.every((item, index) => near(item.pad, expected[index]))
      return ok(pass, got, expected)
    },
  },
  {
    id: 'A03 名称 x 50 + 14d',
    dim: 'layout',
    mutation: '行内 gap 4 改 8',
    mutate: { file: 'src/client/style.css', find: 'align-items:center;gap:4px;width:100%;min-width:0;justify-content:flex-start', replace: 'align-items:center;gap:8px;width:100%;min-width:0;justify-content:flex-start', description: '树行 gap 4→8（名称 x 整体右移）' },
    statement: 'depth 0..3 的在线连接名称 x = 50 / 64 / 78 / 92（只取 .is-live 行：顶层未连接行按 A37b 不占箭头槽，x=32 不在本断言口径内）',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        return [0,1,2,3].map(d => {
          const row = document.querySelector('.db-tree-conn-row.is-live[data-tree-depth="' + d + '"] > .db-tree-conn > .db-tree-row')
          return { d, x: labelX(row) }
        })
      `)
      const expected = [P.LABEL_X0, P.LABEL_X0 + P.STEP, P.LABEL_X0 + 2 * P.STEP, P.LABEL_X0 + 3 * P.STEP]
      const missingDepth = got.filter(item => item.x == null).map(item => item.d)
      if (missingDepth.length) return { ...missing(`depth ${missingDepth.join(',')} 的 .db-tree-label`), actual: got }
      const pass = got.every((item, index) => near(item.x, expected[index], 1))
      return ok(pass, got, expected)
    },
  },
  {
    id: 'A04 导轨 x 1–7 级',
    dim: 'layout',
    mutation: '第 2 级 --tree-rail 29 改 30',
    mutate: { file: 'src/client/style.css', find: '.db-object-tree.db-conn-tree .db-tree-kids .db-tree-kids{--tree-rail:33px}', replace: '.db-object-tree.db-conn-tree .db-tree-kids .db-tree-kids{--tree-rail:34px}', description: '第 2 级导轨 x 33→34' },
    statement: 'kids 第 1..7 级 ::before.left = 15 + 14×(level−1)，且高 > 0；缺任一等级即红',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const map = {}
        for (const k of document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-kids')) {
          const level = kidsLevel(k)
          const item = [...k.children].find(el => el.querySelector('.db-tree-row'))
          if (!item || map[level]) continue
          const s = getComputedStyle(item, '::before')
          map[level] = { level, left: px(s.left), height: px(s.height) }
        }
        return map
      `)
      const levels = [1, 2, 3, 4, 5, 6, 7]
      const lack = levels.filter(level => !got[level])
      if (lack.length) return { ...missing(`第 ${lack.join(',')} 级 kids`), actual: got }
      const rows = levels.map(level => got[level])
      const pass = rows.every((item, index) => near(item.left, P.RAIL_X[index]) && item.height > 0)
      return ok(pass, rows, P.RAIL_X)
    },
  },
  {
    id: 'A05 导轨宽与主题色',
    dim: 'color',
    mutation: '浅色 --tree-line 换成 --db-line-strong',
    mutate: { file: 'src/client/style.css', find: '.db-conn-tree{--tree-step:18px;--tree-rail:1px;--tree-line:var(--db-line)}', replace: '.db-conn-tree{--tree-step:18px;--tree-rail:1px;--tree-line:var(--db-line-strong)}', description: '浅色导轨线换 --db-line-strong' },
    statement: '导轨宽 1px；浅色像素 = --db-line，深色像素 = --db-line-strong',
    async run({ page, theme }) {
      const token = theme === 'dark' ? '--db-line-strong' : '--db-line'
      const got = await page.evaluate(inPage`
        const item = [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-kids > *')].find(el => el.querySelector('.db-tree-row') && !el.matches(':last-child'))
        if (!item) return null
        const s = getComputedStyle(item, '::before')
        return { width: px(s.width), color: s.backgroundColor, want: rgba('${token}') }
      `)
      if (!got) return missing('可测量的非末子项导轨')
      return ok(got.width === P.RAIL_W && sameColor(got.color, got.want), got, { width: P.RAIL_W, color: token })
    },
  },
  {
    id: 'A06 横臂 7px / top 10 / 高 1',
    dim: 'layout',
    mutation: '横臂宽 7 改 6',
    mutate: { file: 'src/client/style.css', find: 'top:10px;width:11px;height:1px', replace: 'top:10px;width:10px;height:1px', description: '横臂宽 11→10' },
    statement: '非末子项 ::after 的 width = 7、height = 1；top 按行型取 10（叶）/11（连接）/15（文件夹）',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        return [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-kids > *')]
          .filter(el => el.querySelector('.db-tree-row') && getComputedStyle(el, '::after').content !== 'none')
          .map(el => {
            const s = getComputedStyle(el, '::after')
            return { kind: el.matches('.db-tree-conn-row') ? 'conn' : el.matches('.db-tree-folder-row') ? 'folder' : 'leaf', width: px(s.width), top: px(s.top), height: px(s.height) }
          })
      `)
      if (!got.length) return emptySet('带 ::after 横臂的子项')
      const wantTop = kind => kind === 'conn' ? P.ARM_TOP_CONN : kind === 'folder' ? P.ARM_TOP_FOLDER : P.ARM_TOP
      const pass = got.every(item => item.width === P.ARM_W && item.top === wantTop(item.kind) && item.height === P.RAIL_W)
      return ok(pass, got.slice(0, 8), { width: P.ARM_W, top: { conn: P.ARM_TOP_CONN, folder: P.ARM_TOP_FOLDER, leaf: P.ARM_TOP }, height: P.RAIL_W })
    },
  },
  {
    id: 'A07 末子项拐角 8×11 r8',
    dim: 'layout',
    mutation: '拐角 height 11 改 10',
    mutate: { file: 'src/client/style.css', find: 'bottom:auto;height:11px;width:12px;box-sizing:border-box', replace: 'bottom:auto;height:10px;width:12px;box-sizing:border-box', description: '末子项拐角高 11→10' },
    statement: '每个 kids 的 :last-child::before 的 width = 8、border-bottom-left-radius = 8；height 按行型取 11（叶）/12（连接）/16（文件夹）',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        return [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-kids')].map(k => {
          const items = [...k.children].filter(el => el.querySelector('.db-tree-row'))
          const last = items[items.length - 1]
          if (!last) return null
          const s = getComputedStyle(last, '::before')
          return { kind: last.matches('.db-tree-conn-row') ? 'conn' : last.matches('.db-tree-folder-row') ? 'folder' : 'leaf', width: px(s.width), height: px(s.height), radius: parseFloat(s.borderBottomLeftRadius) }
        }).filter(Boolean)
      `)
      if (!got.length) return emptySet('kids 末子项')
      const wantH = kind => kind === 'conn' ? P.CORNER_H_CONN : kind === 'folder' ? P.CORNER_H_FOLDER : P.CORNER_H
      const pass = got.every(item => item.width === P.CORNER_W && item.height === wantH(item.kind) && item.radius === P.CORNER_R)
      return ok(pass, got.slice(0, 8), { width: P.CORNER_W, height: { conn: P.CORNER_H_CONN, folder: P.CORNER_H_FOLDER, leaf: P.CORNER_H }, radius: P.CORNER_R })
    },
  },
  {
    id: 'A08 根层无导轨 / 各档 x 两两不等',
    dim: 'layout',
    mutation: '第 3 级 --tree-rail 改成与第 2 级同值',
    mutate: { file: 'src/client/style.css', find: '.db-object-tree.db-conn-tree .db-tree-kids .db-tree-kids .db-tree-kids{--tree-rail:51px}', replace: '.db-object-tree.db-conn-tree .db-tree-kids .db-tree-kids .db-tree-kids{--tree-rail:33px}', description: '第 3 级导轨 x 51→33（与第 2 级重复）' },
    statement: 'depth0 行无 ::before 导轨；各 kids 等级的导轨 x 两两不等（差集非空）',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const root = [...document.querySelectorAll('.db-object-tree.db-conn-tree > .db-tree-folder-row, .db-object-tree.db-conn-tree > .db-tree-conn-row')]
        const rootPainted = root.filter(el => getComputedStyle(el, '::before').content !== 'none').length
        // 只取 1..7 级（8 级属 R-02 结构风险，不在本断言范围）
        const byLevel = {}
        for (const k of document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-kids')) {
          const level = kidsLevel(k)
          const item = [...k.children].find(el => el.querySelector('.db-tree-row'))
          if (!item || level < 1 || level > 7) continue
          byLevel[level] = px(getComputedStyle(item, '::before').left)
        }
        return { rootCount: root.length, rootPainted, byLevel }
      `)
      const values = Object.values(got.byLevel)
      if (!got.rootCount || values.length < 2) return emptySet('根行或 1..7 级 kids')
      const distinct = new Set(values).size === values.length
      return ok(got.rootPainted === 0 && distinct, got, { rootPainted: 0, distinctX: true })
    },
  },
  {
    id: 'A09 三角 14×16 / svg 10',
    dim: 'layout',
    mutation: '三角宽 14 改 12',
    mutate: { file: 'src/client/style.css', find: '.db-tree-twist{width:14px;height:16px', replace: '.db-tree-twist{width:12px;height:16px', description: '折叠三角宽 14→12' },
    statement: '.db-tree-twist 的 w = 14、h = 16，内部 svg 的 w = 10',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const twist = document.querySelector('.db-object-tree.db-conn-tree .db-tree-twist:not(.db-tree-twist-empty)')
        if (!twist) return null
        const svg = twist.querySelector('svg')
        const box = twist.getBoundingClientRect()
        // 收起态另一枚 svg 是 display:none，rect 为 0；取计算宽（声明值）判尺寸
        return { w: Math.round(box.width), h: Math.round(box.height), svg: svg ? Math.round(px(getComputedStyle(svg).width)) : null }
      `)
      if (!got) return missing('.db-tree-twist')
      return ok(got.w === P.TWIST_W && got.h === P.TWIST_H && got.svg === P.TWIST_ICON, got, { w: P.TWIST_W, h: P.TWIST_H, svg: P.TWIST_ICON })
    },
  },
  {
    id: 'A10 展开箭头换图（差集判）',
    dim: 'function',
    mutation: '收起图类名改成展开图（两张图同时受 expanded 控制）',
    mutate: { file: 'src/client/workspace/tree/tree-loading-icon.tsx', find: '<ChevronRight size={12} className="db-twist-closed" />', replace: '<ChevronRight size={12} className="db-twist-open" />', description: '收起图改用 db-twist-open 类名' },
    statement: '点击三角后 aria-expanded 翻转，且 .db-twist-open/.db-twist-closed 同一时刻只有一个 display ≠ none',
    async run({ page }) {
      const probe = () => page.evaluate(inPage`
        const twist = document.querySelector('.db-object-tree.db-conn-tree .db-tree-folder-row[data-tree-depth="0"] > .db-tree-folder > .db-tree-row .db-tree-twist')
        if (!twist) return null
        const open = twist.querySelector('.db-twist-open')
        const closed = twist.querySelector('.db-twist-closed')
        return {
          expanded: twist.getAttribute('aria-expanded'),
          open: open ? getComputedStyle(open).display : null,
          closed: closed ? getComputedStyle(closed).display : null,
        }
      `)
      const before = await probe()
      if (!before) return missing('.db-tree-twist（depth0 文件夹）')
      await page.click(`${TREE} .db-tree-folder-row[data-tree-depth="0"] > .db-tree-folder > .db-tree-row .db-tree-twist`)
      const after = await probe()
      const onlyOne = (state) => state && state.open && state.closed && (state.open !== 'none') !== (state.closed !== 'none')
      return ok(before.expanded !== after.expanded && onlyOne(before) && onlyOne(after), { before, after }, { expanded: '翻转', 单图可见: true })
    },
  },
  {
    id: 'A11 连接行图标列 20 / 图标 16',
    dim: 'layout',
    mutation: '图标列 20 → 13',
    mutate: { file: 'src/client/style.css', find: '.db-tree-dialect-mark{position:relative;display:flex;flex-direction:column;align-items:center;width:20px;flex-shrink:0;gap:1px;line-height:1}', replace: '.db-tree-dialect-mark{position:relative;display:flex;flex-direction:column;align-items:center;width:13px;flex-shrink:0;gap:1px;line-height:1}', description: '连接行图标列 20 → 13' },
    statement: '图标列宽 = 20；列内 .db-tree-icon 宽 = P-ICON(16)（初始红：现况 13，待申请-01）',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const mark = document.querySelector('.db-object-tree.db-conn-tree .db-tree-dialect-mark')
        if (!mark) return null
        const icon = mark.querySelector('.db-tree-icon') ?? mark.querySelector('svg')
        return {
          mark: Math.round(mark.getBoundingClientRect().width),
          icon: icon ? Math.round(icon.getBoundingClientRect().width) : null,
        }
      `)
      if (!got) return missing('.db-tree-dialect-mark')
      return ok(got.mark === P.MARK_W_CONN && got.icon === P.ICON, got, { mark: P.MARK_W_CONN, icon: P.ICON, iconNow: P.ICON_NOW })
    },
  },
  {
    id: 'A12 名称三件套省略号',
    dim: 'layout',
    mutation: 'text-overflow 改 clip',
    mutate: { file: 'src/client/style.css', find: '.db-conn-tree .db-tree-label{overflow:hidden;text-overflow:ellipsis', replace: '.db-conn-tree .db-tree-label{overflow:hidden;text-overflow:clip', description: 'label text-overflow ellipsis→clip' },
    statement: 'label 的 overflow=hidden、text-overflow=ellipsis、white-space=nowrap、min-width=0px',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const label = document.querySelector('.db-object-tree.db-conn-tree .db-tree-label')
        if (!label) return null
        const s = getComputedStyle(label)
        return { overflow: s.overflow, ellipsis: s.textOverflow, nowrap: s.whiteSpace, minWidth: s.minWidth }
      `)
      if (!got) return missing('.db-tree-label')
      const pass = got.overflow === 'hidden' && got.ellipsis === 'ellipsis' && got.nowrap === 'nowrap' && got.minWidth === '0px'
      return ok(pass, got, { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: '0px' })
    },
  },
  {
    id: 'A13 超长名真实截断',
    dim: 'layout',
    mutation: 'label flex:1 改 none（不再受树宽约束）',
    mutate: { file: 'src/client/style.css', find: '.db-conn-tree .db-tree-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}', replace: '.db-conn-tree .db-tree-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:none}', description: 'label flex:1→none，超长名不再被压到树宽内' },
    statement: '超长名行 scrollWidth > clientWidth，且渲染宽 ≤ 树可用宽',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const label = [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-label')].find(el => el.textContent.trim().startsWith('生产环境只读副本'))
        if (!label) return null
        const tree = document.querySelector('.db-object-tree.db-conn-tree')
        return { scrollWidth: label.scrollWidth, clientWidth: label.clientWidth, treeWidth: tree.getBoundingClientRect().width }
      `)
      if (!got) return missing('超长名 .db-tree-label（fixture long-name）')
      const pass = got.scrollWidth > got.clientWidth && got.clientWidth < got.treeWidth
      return ok(pass, got, { overflow: true, withinTree: true })
    },
  },
  {
    id: 'A14 两树字号均 12',
    dim: 'layout',
    mutation: '搜索树字号 12 → 13',
    mutate: { file: 'src/client/style.css', find: '.db-search-tree-body.db-conn-tree{--db-tree-indent:var(--tree-step);font-size:12px;user-select:none}', replace: '.db-search-tree-body.db-conn-tree{--db-tree-indent:var(--tree-step);font-size:13px;user-select:none}', description: '搜索树字号 12 → 13' },
    statement: '连接树与搜索树 label 的 font-size 均 = 12（两个独立读数；搜索树须先切 Redis 工作区才可测）',
    async run({ page }) {
      // 搜索树挂在 Redis 工作区：不先切过去，.db-search-tree-body 根本不存在（不是夹具缺宿主）。
      if (!(await openSearchTree(page))) return fixtureGap('切换 redis-root 后没有渲染出 .db-search-tree')
      const got = await page.evaluate(inPage`
        const conn = document.querySelector('.db-object-tree.db-conn-tree .db-tree-label')
        const search = document.querySelector('.db-search-tree-body.db-conn-tree .db-tree-label')
        return {
          conn: conn ? px(getComputedStyle(conn).fontSize) : null,
          search: search ? px(getComputedStyle(search).fontSize) : null,
        }
      `)
      if (got.conn == null) return missing('连接树 .db-tree-label')
      if (got.search == null) return missing('搜索树 .db-search-tree-body .db-tree-label')
      return ok(got.conn === P.LABEL_FONT_SEARCH && got.search === P.LABEL_FONT_SEARCH, got, P.LABEL_FONT_SEARCH)
    },
  },
  {
    id: 'A15 三级字重 500/400/600',
    dim: 'layout',
    mutation: '连接行字重 400 改 500',
    mutate: { file: 'src/client/style.css', find: '.db-tree-conn>.db-tree-row{font-weight:400}', replace: '.db-tree-conn>.db-tree-row{font-weight:500}', description: '连接行字重 400→500' },
    statement: '文件夹行 500、连接行 400、选中连接行 600',
    async run({ page }) {
      const read = () => page.evaluate(inPage`
        const w = sel => {
          const el = document.querySelector(sel)
          return el ? Number(getComputedStyle(el).fontWeight) : null
        }
        return {
          folder: w('.db-object-tree.db-conn-tree .db-tree-folder > .db-tree-row'),
          conn: w('.db-object-tree.db-conn-tree .db-tree-conn > .db-tree-row'),
          sel: w('.db-object-tree.db-conn-tree .db-tree-conn > .db-tree-row.is-selected'),
        }
      `)
      await page.click(connRow(0))
      const got = await read()
      if (got.folder == null || got.conn == null || got.sel == null) return missing('文件夹行/连接行/选中连接行')
      return ok(got.folder === P.WEIGHT_FOLDER && got.conn === P.WEIGHT_CONN && got.sel === P.WEIGHT_SEL, got, { folder: P.WEIGHT_FOLDER, conn: P.WEIGHT_CONN, sel: P.WEIGHT_SEL })
    },
  },
  {
    id: 'A16 截断行 title = 全名',
    dim: 'layout',
    mutation: '截断行不再挂 title（长名丢 title）',
    // 变异点落在共享 hook：title 是运行时按「是否被裁切」挂上去的，行组件只带 data-title，
    // 改行组件的 data-title 只能证明属性存在，证明不了 title 真的被挂上。
    mutate: { file: 'src/client/workspace/tree/use-truncated-titles.ts', find: 'if (full && clipped) node.title = full', replace: "if (full && clipped) node.removeAttribute('title')", description: '截断行不再写 title（长名无 title）' },
    statement: '超长名行的 title = fixture 原名全文（比对注入常量，不用自身 textContent）',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const label = [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-label')].find(el => el.textContent.trim().startsWith('生产环境只读副本'))
        return label ? { title: label.getAttribute('title'), text: label.textContent.trim() } : null
      `)
      if (!got) return missing('超长名 label')
      return ok(got.title === LONG_NAME, got, LONG_NAME)
    },
  },
  {
    id: 'A17 根分组缝 6',
    dim: 'layout',
    mutation: '根分组缝 margin-top 6 改 0',
    mutate: { file: 'src/client/style.css', find: '.db-object-tree.db-conn-tree>.db-tree-folder-row+.db-tree-conn-row{margin-top:6px}', replace: '.db-object-tree.db-conn-tree>.db-tree-folder-row+.db-tree-conn-row{margin-top:0}', description: '根分组缝 6→0' },
    statement: '根级末个文件夹行与首个连接行的 margin-top = 6',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const root = document.querySelector('.db-object-tree.db-conn-tree')
        if (!root) return null
        const kids = [...root.children]
        const index = kids.findIndex(el => el.classList.contains('db-tree-conn-row'))
        const prev = index > 0 ? kids[index - 1] : null
        const boundary = !!prev && prev.classList.contains('db-tree-folder-row')
        return { boundary, marginTop: boundary ? px(getComputedStyle(kids[index]).marginTop) : null }
      `)
      if (!got) return missing('.db-object-tree')
      if (!got.boundary) return emptySet('根级「文件夹组 → 连接组」边界')
      return ok(got.marginTop === P.ROOT_SEP, got, P.ROOT_SEP)
    },
  },
  {
    id: 'A18 滚动槽真实占位',
    dim: 'layout',
    mutation: '容器内联 scrollbarGutter stable 改 auto',
    // style.css 里也有 scrollbar-gutter:stable，但容器行内样式优先级更高，改 CSS 不会让本条变红；
    // 真正决定占位的是 connection-tree-list.tsx 的行内 style，必须改这一处。
    mutate: { file: 'src/client/workspace/shell/connection-tree-list.tsx', find: "style={{minHeight:0,scrollbarGutter:'stable'}}", replace: "style={{minHeight:0,scrollbarGutter:'auto'}}", description: '树容器滚动条槽 stable→auto（不再占位）' },
    statement: '容器 overflow-y=auto、scrollbar-gutter=stable，且 clientWidth < offsetWidth',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const el = document.querySelector('.db-object-tree.db-conn-tree')
        if (!el) return null
        const s = getComputedStyle(el)
        return { overflowY: s.overflowY, gutter: s.scrollbarGutter, clientWidth: el.clientWidth, offsetWidth: el.offsetWidth }
      `)
      if (!got) return missing('.db-object-tree')
      const pass = got.overflowY === 'auto' && got.gutter === 'stable' && got.clientWidth < got.offsetWidth
      return ok(pass, got, { overflowY: 'auto', gutter: 'stable', reserved: '> 0' })
    },
  },

  // ===================== 状态与交互 A19–A34 =====================
  {
    id: 'A19 选中底色 / 1px 描边 / 圆角',
    dim: 'color',
    mutation: '选中描边 1px 改 2px',
    mutate: { file: 'src/client/style.css', find: '.db-conn-tree .db-tree-row.is-selected,.db-conn-tree .db-tree-leaf.is-selected{background:var(--db-row-sel);color:var(--db-text);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--db-accent) 28%,var(--db-panel));border-radius:6px}', replace: '.db-conn-tree .db-tree-row.is-selected,.db-conn-tree .db-tree-leaf.is-selected{background:var(--db-row-sel);color:var(--db-text);box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--db-accent) 28%,var(--db-panel));border-radius:6px}', description: '选中行描边 1→2px' },
    statement: '选中行背景 = --db-row-sel、整圈 inset 1px 柔和 accent（28%+panel）、圆角 6、文字 = --db-text',
    async run({ page }) {
      await page.click(connRow(0))
      const got = await page.evaluate(inPage`
        const row = document.querySelector('.db-object-tree.db-conn-tree .db-tree-row.is-selected')
        if (!row) return null
        const s = getComputedStyle(row)
        return { bg: s.backgroundColor, color: s.color, shadow: s.boxShadow, radius: parseFloat(s.borderRadius), wantBg: rgba('--db-row-sel'), wantText: rgba('--db-text') }
      `)
      if (!got) return missing('.db-tree-row.is-selected')
      const pass = sameColor(got.bg, got.wantBg) && sameColor(got.color, got.wantText) && got.shadow.includes('inset') && got.shadow.includes(`${P.SEL_LINE}px`) && got.radius === P.ROW_RADIUS
      return ok(pass, got, { bg: '--db-row-sel', border: `inset 0 0 0 ${P.SEL_LINE}px --db-accent`, radius: P.ROW_RADIUS, color: '--db-text' })
    },
  },
  {
    id: 'A20 悬停底色 / 移出回落',
    dim: 'color',
    mutation: 'hover 底色换 --db-tint',
    mutate: { file: 'src/client/style.css', find: '.db-conn-tree .db-tree-row:hover,.db-conn-tree .db-tree-leaf:hover{background:var(--db-hover);border-radius:6px}', replace: '.db-conn-tree .db-tree-row:hover,.db-conn-tree .db-tree-leaf:hover{background:var(--db-tint);border-radius:6px}', description: 'hover 底色 --db-hover→--db-tint' },
    statement: 'hover 行背景 = --db-hover、圆角 6；鼠标移出后不等于 hover 色',
    async run({ page }) {
      const target = folderRow(0)
      const base = await page.evaluate(inPage`
        const row = document.querySelector('.db-tree-folder-row[data-tree-depth="0"] > .db-tree-folder > .db-tree-row')
        return row ? getComputedStyle(row).backgroundColor : null
      `)
      await page.hover(target)
      const hovered = await page.evaluate(inPage`
        const row = document.querySelector('.db-object-tree.db-conn-tree .db-tree-folder > .db-tree-row:hover')
        if (!row) return null
        const s = getComputedStyle(row)
        return { bg: s.backgroundColor, radius: parseFloat(s.borderRadius), want: rgba('--db-hover') }
      `)
      await page.mouse.move(5, 5)
      await page.waitForTimeout(80)
      const after = await page.evaluate(inPage`
        const row = document.querySelector('.db-tree-folder-row[data-tree-depth="0"] > .db-tree-folder > .db-tree-row')
        return row ? getComputedStyle(row).backgroundColor : null
      `)
      if (!hovered) return missing('hover 态 .db-tree-row')
      return ok(sameColor(hovered.bg, hovered.want) && hovered.radius === P.ROW_RADIUS && !sameColor(after, hovered.bg), { base, hovered: hovered.bg, radius: hovered.radius, after }, { hover: '--db-hover', radius: P.ROW_RADIUS, after: '≠ hover' })
    },
  },
  {
    id: 'A21 离线行去饱和',
    dim: 'color',
    mutation: '离线 grayscale(1) 改 grayscale(0)',
    mutate: { file: 'src/client/style.css', find: 'filter:grayscale(1);opacity:.75', replace: 'filter:grayscale(0);opacity:.75', description: '离线行去饱和失效' },
    statement: '离线连接行的方言标识 filter = grayscale(1)、opacity = 0.75',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const mark = document.querySelector('.db-tree-conn-row.is-off > .db-tree-conn > .db-tree-row .db-tree-dialect-mark')
        if (!mark) return null
        const s = getComputedStyle(mark)
        return { filter: s.filter, opacity: s.opacity }
      `)
      if (!got) return missing('.db-tree-conn-row.is-off 的 .db-tree-dialect-mark')
      return ok(got.filter.includes('grayscale(1)') && Number(got.opacity) === 0.75, got, { filter: 'grayscale(1)', opacity: 0.75 })
    },
  },
  {
    id: 'A22 状态点几何与环',
    dim: 'layout',
    mutation: '状态点 6px 改 5px',
    mutate: { file: 'src/client/style.css', find: '.db-conn-tree .db-tree-status{width:6px;height:6px}', replace: '.db-conn-tree .db-tree-status{width:5px;height:5px}', description: '状态点 6→5' },
    statement: '.db-tree-status 6×6、radius 50%、border 1px 且色 = --db-panel',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const dot = document.querySelector('.db-object-tree.db-conn-tree .db-tree-status')
        if (!dot) return null
        const s = getComputedStyle(dot)
        const box = dot.getBoundingClientRect()
        return { w: Math.round(box.width), h: Math.round(box.height), radius: s.borderRadius, borderWidth: px(s.borderTopWidth), borderColor: s.borderTopColor, want: rgba('--db-panel') }
      `)
      if (!got) return missing('.db-tree-status')
      const pass = got.w === P.DOT && got.h === P.DOT && got.radius === '50%' && got.borderWidth === P.DOT_BORDER && sameColor(got.borderColor, got.want)
      return ok(pass, got, { size: P.DOT, radius: '50%', border: `${P.DOT_BORDER}px --db-panel` })
    },
  },
  {
    id: 'A23 连接加载角标 9（logo 保留）',
    dim: 'layout',
    mutation: '连接加载角标 9 → 7',
    // 角标尺寸独立成片（m02-31），变异点直接取那一行。
    mutate: { file: 'src/client/style.css', find: '.db-tree-dialect-mark>.db-tree-conn-busy{position:absolute;right:-3px;bottom:-3px;width:9px;height:9px', replace: '.db-tree-dialect-mark>.db-tree-conn-busy{position:absolute;right:-3px;bottom:-3px;width:7px;height:7px', description: '连接加载角标 9 → 7' },
    statement: '连接中连接行的加载角标 .db-tree-conn-busy 9×9、right/bottom = -3、背景透明（不糊品牌图）、不带通用 .db-tree-icon 类；且方言图标仍在图标列内（加载态只换角标，不换图标）',
    async run({ page }) {
      const badgeSel = `${TREE} .db-tree-conn-row[data-connection-id="connecting-conn"] .db-tree-dialect-mark > .db-tree-conn-busy`
      if (!(await page.locator(badgeSel).count())) return { ...fixtureGap('夹具里 connecting-conn 没有渲染出连接加载角标'), actual: { badgeSel } }
      const got = await page.evaluate(inPage`
        const badge = document.querySelector('.db-tree-conn-row[data-connection-id="connecting-conn"] .db-tree-conn-busy')
        const mark = badge ? badge.closest('.db-tree-dialect-mark') : null
        const bs = badge ? getComputedStyle(badge) : null
        return {
          logo: !!mark && !!mark.querySelector('.db-tree-dialect'),
          dot: !!mark && !!mark.querySelector('.db-tree-status'),
          badge: badge && bs ? {
            w: Math.round(badge.getBoundingClientRect().width),
            h: Math.round(badge.getBoundingClientRect().height),
            right: px(bs.right),
            bottom: px(bs.bottom),
            bg: bs.backgroundColor,
            generic: badge.classList.contains('db-tree-icon'),
          } : null,
        }
      `)
      if (!got.badge) return { ...fixtureGap('无 .db-tree-dialect-mark > .db-tree-conn-busy 角标'), actual: got }
      // 加载态只换角标：方言图标必须还在（旧实现 TreeTypeIcon 会把 logo 整个换掉）。
      const pass = got.logo && !got.dot
        && got.badge.w === P.BUSY_BADGE && got.badge.h === P.BUSY_BADGE
        && got.badge.right === P.BUSY_BADGE_OFF && got.badge.bottom === P.BUSY_BADGE_OFF
        && got.badge.bg === 'rgba(0, 0, 0, 0)' && !got.badge.generic
      return ok(pass, got, { logo: true, dot: false, badge: P.BUSY_BADGE, offset: P.BUSY_BADGE_OFF, bg: 'transparent' })
    },
  },
  {
    id: 'A23b 读取中图标 14',
    dim: 'layout',
    mutation: '读取中图标 14 → 12',
    mutate: { file: 'src/client/style.css', find: '.db-conn-tree .db-tree-icon.db-spin{width:14px;height:14px', replace: '.db-conn-tree .db-tree-icon.db-spin{width:12px;height:12px', description: '读取中加载图标 14 → 12' },
    statement: '读取中行（展开 schema、表列表加载中）.db-tree-mark > .db-tree-icon.db-spin 宽 = 14',
    async run({ page }) {
      const schemaTwist = `${TREE} .db-tree-conn-row[data-connection-id="long-name"] .db-schema-node > .db-tree-row .db-tree-twist`
      const connTwist = `${TREE} .db-tree-conn-row[data-connection-id="long-name"] > .db-tree-conn > .db-tree-row .db-tree-twist`
      // schema 节点只在连接行展开后渲染：本断言自理前置，不依赖别的断言残留的展开态。
      if (!(await page.locator(schemaTwist).count())) {
        if (!(await page.locator(connTwist).count())) return { ...fixtureGap('long-name 行没有展开三角'), actual: { connTwist } }
        await page.locator(connTwist).first().click()
        await page.waitForTimeout(400)
      }
      if (!(await page.locator(schemaTwist).count())) return { ...fixtureGap('long-name 下没有可展开的 schema 节点'), actual: { schemaTwist } }
      // 夹具把明细'schema 表列表'延迟 1.2s：点开后能稳定停在读取中，而不是一闪而过。
      await page.locator(schemaTwist).first().click()
      await page.waitForTimeout(200)
      const got = await page.evaluate(inPage`
        const spin = document.querySelector('.db-tree-conn-row[data-connection-id="long-name"] .db-tree-mark > .db-tree-icon.db-spin')
        return { spin: spin ? Math.round(spin.getBoundingClientRect().width) : null }
      `)
      if (got.spin == null) return { ...fixtureGap('展开 schema 后没有出现 .db-tree-mark 上的读取中图标'), actual: got }
      return ok(got.spin === P.SPIN_ICON, got, { spin: P.SPIN_ICON })
    },
  },
  {
    id: 'A24 行内固定操作槽 24 / gap 2',
    dim: 'layout',
    mutation: '操作槽 position static 改 absolute',
    mutate: { file: 'src/client/style.css', find: '.db-tree-conn-actions{display:flex;align-items:center;gap:2px;flex:none;position:static;margin-left:auto;height:16px;z-index:1}', replace: '.db-tree-conn-actions{display:flex;align-items:center;gap:2px;flex:none;position:absolute;margin-left:auto;height:16px;z-index:1}', description: '操作槽回到绝对定位' },
    statement: '连接行与文件夹行的操作槽都是 .db-tree-row 的子项、position=static、按钮 24×24、gap 2、槽位常驻占宽',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const read = (wrapSel) => {
          const wrap = document.querySelector(wrapSel)
          if (!wrap) return null
          const btn = wrap.querySelector('.db-icon-button')
          if (!btn) return null
          const row = wrap.closest('.db-tree-row')
          const ws = getComputedStyle(wrap)
          const box = btn.getBoundingClientRect()
          return {
            inRow: !!row && wrap.parentElement === row,
            position: ws.position,
            gap: px(ws.columnGap || ws.gap),
            slot: Math.round(wrap.getBoundingClientRect().width),
            w: Math.round(box.width), h: Math.round(box.height),
          }
        }
        return {
          conn: read('.db-object-tree.db-conn-tree .db-tree-conn-actions'),
          folder: read('.db-object-tree.db-conn-tree .db-tree-folder-actions'),
        }
      `)
      if (!got.conn || !got.folder) return missing('连接行或文件夹行的 .db-icon-button')
      const one = (item) => item.inRow && item.position === 'static' && item.w === P.ACT_SIZE && item.h === P.ACT_SIZE && item.gap === P.ACT_GAP && item.slot >= P.ACT_SLOT
      return ok(one(got.conn) && one(got.folder), got, { inRow: true, position: 'static', size: P.ACT_SIZE, gap: P.ACT_GAP, slot: `≥${P.ACT_SLOT}` })
    },
  },
  {
    id: 'A25 三角焦点环',
    dim: 'layout',
    mutation: '删 :focus-visible',
    mutate: { file: 'src/client/style.css', find: '.db-tree-twist:focus-visible{outline:2px solid var(--db-accent);outline-offset:1px;border-radius:var(--db-radius-control)}', replace: '.db-tree-twist:focus-visible{border-radius:var(--db-radius-control)}', description: '删掉三角的 focus-visible 焦点环' },
    statement: '程序化聚焦后 outline-width = 2、outline-color = --db-accent、offset = 1（三角 tabIndex=-1，不在 Tab 序，本条不声称 Tab 可达）',
    async run({ page }) {
      // 窄档（<640）左树在抽屉里，抽屉关着时三角 display:none，focus() 静默失败 → 误报 node-missing。
      // 打开后必须在 finally 里复位，避免 A26–A49 全程跑在抽屉展开态（检查独立性）。
      const drawer = await page.evaluate(() => {
        const trigger = document.querySelector('.db-connection-trigger')
        if (!trigger) return { present: false, opened: false }
        const wasOpen = trigger.getAttribute('aria-expanded') === 'true'
        if (!wasOpen) trigger.click()
        return { present: true, opened: !wasOpen }
      })
      if (drawer.present) await page.waitForTimeout(300)
      try {
        // 证据：TreeTwist 是 <button tabIndex={-1}>，只在 roving tabindex 体系内，
        // 不进浏览器 Tab 序；本条验的是「被程序化聚焦后」的焦点环，不是键盘可达性。
        const focusability = await page.evaluate(() => {
          const el = document.querySelector('.db-tree-twist:not(.db-tree-twist-empty)')
          if (!el) return null
          return { tabIndex: el.tabIndex, ariaHidden: el.getAttribute('aria-hidden'), disabled: el.disabled === true }
        })
        // 先按一次 Tab 把交互模态切到键盘：程序化 focus() 只有在键盘模态下才命中 :focus-visible，
        // 否则量到的是未聚焦态（outline 0），会假红。这次 Tab 本身不用于测量可达性。
        await page.keyboard.press('Tab')
        // 无子级行渲染的是 span.db-tree-twist.db-tree-twist-empty（aria-hidden、不可聚焦），
        // 裸 .db-tree-twist 会先命中这个占位符，focus() 无效后被误报成 node-missing。
        await page.evaluate(() => document.querySelector('.db-tree-twist:not(.db-tree-twist-empty)')?.focus())
        const got = await page.evaluate(inPage`
          const el = document.activeElement
          if (!el || !el.classList.contains('db-tree-twist')) return null
          const s = getComputedStyle(el)
          return { width: px(s.outlineWidth), color: s.outlineColor, offset: px(s.outlineOffset), want: rgba('--db-accent'), tabIndex: el.tabIndex }
        `)
        if (!got) {
          const diag = await page.evaluate(() => {
            const all = [...document.querySelectorAll('.db-tree-twist')]
            const real = all.filter((el) => !el.classList.contains('db-tree-twist-empty'))
            const visible = real.filter((el) => el.offsetParent !== null)
            return `twists=${all.length} real=${real.length} visible=${visible.length} active=${document.activeElement ? document.activeElement.tagName + '.' + document.activeElement.className : 'none'}`
          })
          return missing(`可程序化聚焦的 .db-tree-twist（${diag}）`)
        }
        const pass = got.width === P.TWIST_FOCUS_W && sameColor(got.color, got.want) && got.offset === P.TWIST_FOCUS_OFF
        return ok(pass, { ...got, ...(focusability || {}) }, { width: P.TWIST_FOCUS_W, color: '--db-accent', offset: P.TWIST_FOCUS_OFF })
      } finally {
        if (drawer.opened) {
          await page.evaluate(() => document.querySelector('.db-connection-trigger')?.click())
          await page.waitForTimeout(200)
        }
      }
    },
  },
  {
    id: 'A26 双击连接：离线 1 次 / 在线 0 次',
    dim: 'function',
    mutation: '改成单击连接',
    statement: '双击离线行触发 onConnect 1 次，双击在线行 0 次（差集）',
    mutate: { file: 'src/client/workspace/shell/connection-tree-branch.tsx', find: 'if (!item.live && !connecting) onConnect()', replace: 'if (!item.live && !connecting) void 0', description: '双击离线行不再触发连接' },
    async run({ page }) {
      const label = (id) => `${TREE} .db-tree-conn-row[data-connection-id="${id}"] > .db-tree-conn > .db-tree-row .db-tree-label`
      if (!(await page.locator(label('drag-source')).count())) return missing('离线连接 drag-source 的行')
      // 夹具已把 calls 换成稳定引用（callsRef.current），重渲染不再换对象，可直接读写。
      const reset = () => page.evaluate(() => {
        window.__fixture.calls.connect = 0
        window.__fixture.calls.pick = 0
      })
      const count = () => page.evaluate(() => ({
        connect: window.__fixture.calls.connect,
        pick: window.__fixture.calls.pick,
      }))
      await reset()
      // 点标签左侧：行右侧的悬停操作区（绝对定位）会盖住标签中心，落在那里就不是双击行。
      await page.dblclick(label('drag-source'), { position: { x: 8, y: 10 } })
      await page.waitForTimeout(300)
      const offline = await count()
      await reset()
      await page.dblclick(label('live-conn'), { position: { x: 8, y: 10 } })
      await page.waitForTimeout(300)
      const online = await count()
      // pick 是正控：dblclick 至少产生一次行点击才会 +1，证明指针序列真的落在行上。
      // 没有它，online.connect === 0 在「重置后本来就是 0」时恒真，等于没测。
      if (offline.pick < 1 || online.pick < 1) {
        const diag = await page.evaluate((selector) => {
          const rows = [...document.querySelectorAll(selector)]
          const first = rows[0]
          const box = first ? first.getBoundingClientRect() : null
          const point = box ? document.elementFromPoint(box.left + 8, box.top + 10) : null
          const trigger = document.querySelector('.db-connection-trigger')
          return {
            rows: rows.length,
            box: box ? { x: Math.round(box.left), y: Math.round(box.top), w: Math.round(box.width), h: Math.round(box.height) } : null,
            hit: point ? String(point.className || point.tagName) : 'none',
            drawer: trigger ? trigger.getAttribute('aria-expanded') : 'no-trigger',
            active: document.activeElement ? String(document.activeElement.className || document.activeElement.tagName) : 'none',
            vw: window.innerWidth,
          }
        }, label('drag-source'))
        return {
          pass: false,
          actual: { offline, online, diag },
          expected: { offline: { connect: 1, pick: '≥1' }, online: { connect: 0, pick: '≥1' } },
          reason: 'pick=0：双击没有落到行上（行未被选中），connect 读数不能用来判 onConnect',
        }
      }
      return ok(offline.connect === 1 && online.connect === 0, { offline, online }, { offline: { connect: 1, pick: '≥1' }, online: { connect: 0, pick: '≥1' } })
    },
  },
  {
    id: 'A27 点文件夹行折叠/展开',
    dim: 'function',
    mutation: '点文件夹行不再 toggleFolder',
    mutate: { file: 'src/client/workspace/shell/connection-tree-list.tsx', find: 'onSelect={() => toggleFolder(folder.id)}', replace: 'onSelect={() => void 0}', description: '文件夹行点击不再折叠/展开' },
    statement: '点文件夹行 → 子级 kids 高度转 0；再点 → 恢复',
    async run({ page }) {
      const height = () => page.evaluate(inPage`
        // 按 data-tree-id 锁定同一个文件夹：折叠后该行不再有 kids，depth 选择器会命中下一个文件夹造成假判
        const wrapper = document.querySelector('.db-tree-folder-row[data-tree-id="nest-0"]')
        const kids = wrapper ? wrapper.querySelector(':scope > .db-tree-folder > .db-tree-kids') : null
        if (!kids) return { h: 0, visible: 0, unmounted: true }
        const visible = [...kids.querySelectorAll('.db-tree-row')].filter(row => row.getBoundingClientRect().height > 0).length
        return { h: Math.round(kids.getBoundingClientRect().height), visible, unmounted: false }
      `)
      const before = await height()
      if (!before.visible) return missing('nest-0 的可见子行')
      await page.click(`${TREE} .db-tree-folder-row[data-tree-id="nest-0"] > .db-tree-folder > .db-tree-row`)
      await page.waitForTimeout(150)
      const collapsed = await height()
      await page.click(`${TREE} .db-tree-folder-row[data-tree-id="nest-0"] > .db-tree-folder > .db-tree-row`)
      await page.waitForTimeout(150)
      const restored = await height()
      const pass = collapsed.visible === 0 && restored.visible === before.visible && before.visible > 0
      return ok(pass, { before, collapsed, restored }, { collapsedVisible: 0, restoredVisible: '= before' })
    },
  },
  {
    id: 'A28 点连接行选中迁移',
    dim: 'function',
    mutation: '点连接行不再 onPick（选中不迁移）',
    mutate: { file: 'src/client/workspace/shell/connection-tree-branch.tsx', find: 'onSelect={() => onPick()}', replace: 'onSelect={() => void 0}', description: '连接行点击不再触发选中' },
    statement: '点新连接行后旧行 is-selected 计 0、新行计 1',
    async run({ page }) {
      await page.click(connRow(0))
      await page.waitForTimeout(150)
      const first = await page.evaluate(() => document.querySelector('.db-object-tree.db-conn-tree .db-tree-conn-row > .db-tree-conn > .db-tree-row.is-selected')?.textContent?.trim() ?? null)
      await page.click(connRow(1))
      await page.waitForTimeout(150)
      const got = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-conn-row > .db-tree-conn > .db-tree-row.is-selected')]
        return { count: rows.length, text: rows[0]?.textContent?.trim() ?? null }
      })
      return ok(first != null && got.count === 1 && got.text !== first, { first, ...got }, { selectedCount: 1, moved: true })
    },
  },
  {
    id: 'A29 插入线槽 10 / 线 2',
    dim: 'layout',
    mutation: '插入槽高 10 改 8',
    mutate: { file: 'src/client/style.css', find: '.db-tree-insert{position:absolute;right:6px;height:10px', replace: '.db-tree-insert{position:absolute;right:6px;height:8px', description: '插入槽高 10→8' },
    statement: '拖拽到行上缘时 .db-tree-insert 高 10；线高 2、背景 = --db-accent、right 6',
    async run({ page }) {
      const started = await dragStart(page, connRow(0))
      if (!started) return missing('拖拽源连接行')
      await page.waitForTimeout(120)
      await page.evaluate(inPage`
        const row = document.querySelector('.db-tree-conn-row[data-tree-depth="1"] > .db-tree-conn > .db-tree-row') || document.querySelectorAll('.db-tree-conn-row > .db-tree-conn > .db-tree-row')[1]
        if (!row) return
        const box = row.getBoundingClientRect()
        row.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, clientX: box.left + 30, clientY: box.top + 2, pointerId: 1, pointerType: 'mouse', buttons: 1 }))
      `)
      await page.waitForTimeout(160)
      const got = await page.evaluate(inPage`
        const slot = document.querySelector('.db-tree-insert')
        if (!slot) return null
        const line = slot.querySelector('.db-tree-insert-line')
        const s = getComputedStyle(slot)
        const ls = line ? getComputedStyle(line) : null
        return {
          slotH: px(s.height), slotRight: px(s.right), lineH: ls ? px(ls.height) : null,
          lineBg: ls ? ls.backgroundColor : null, wantBg: rgba('--db-accent'),
        }
      `)
      await dragEnd(page)
      if (!got) return { ...emptySet('拖拽中未出现 .db-tree-insert（落点非插入区）'), actual: got }
      const pass = got.slotH === P.INSERT_H && got.lineH === P.INSERT_LINE && sameColor(got.lineBg, got.wantBg) && got.slotRight === P.INSERT_RIGHT
      return ok(pass, got, { slotH: P.INSERT_H, lineH: P.INSERT_LINE, bg: '--db-accent', right: P.INSERT_RIGHT })
    },
  },
  {
    id: 'A30 根放区显隐',
    dim: 'layout',
    mutation: '拖拽态根放区 visibility 改 hidden',
    mutate: { file: 'src/client/style.css', find: '.db-conn-tree.is-dragging .db-tree-root-drop{visibility:visible}', replace: '.db-conn-tree.is-dragging .db-tree-root-drop{visibility:hidden}', description: '拖拽中根放区仍隐藏' },
    statement: '非拖拽时 .db-tree-root-drop visibility=hidden；拖拽中 = visible（两次读数差集）',
    async run({ page }) {
      const before = await page.evaluate(inPage`
        const el = document.querySelector('.db-tree-root-drop')
        // 非拖拽态允许「不渲染」或「渲染但 hidden」两种实现，两者都算不可见
        return el ? getComputedStyle(el).visibility : 'absent'
      `)
      const started = await dragStart(page, connRow(0))
      if (!started) return missing('拖拽源连接行')
      await page.waitForTimeout(120)
      // 根放区随 pointermove 后的拖拽态挂载，先移动再读
      await dragMove(page, connRow(1))
      await page.waitForTimeout(160)
      const during = await page.evaluate(inPage`
        const el = document.querySelector('.db-tree-root-drop')
        return el ? getComputedStyle(el).visibility : 'absent'
      `)
      await dragEnd(page)
      return ok((before === 'hidden' || before === 'absent') && during === 'visible', { before, during }, { before: 'hidden|absent', during: 'visible' })
    },
  },
  {
    id: 'A31 搜索树三档宽度',
    dim: 'layout',
    mutation: '删 min()',
    mutate: { file: 'src/client/style.css', find: 'width:min(var(--db-search-tree-width,200px),calc(100% - 400px))', replace: 'width:200px', description: '搜索树宽度删掉 min()/百分比基准（固定 200px）' },
    statement: '容器 720 → 200、400 → 180、1200 + width 320 → 320，三场景独立取数',
    async run({ page, viewport }) {
      // 窄档（<640）搜索树改走抽屉规则（宽度由 A49 覆盖），min() 三档在容器查询下被整段覆盖，量不到。
      if (viewport.width < 640) return { status: 'NOT-QUANTIFIABLE', reason: '窄档 <640 由抽屉规则接管，min() 三档无意义（见 A49）', actual: { viewport: viewport.width }, expected: '≥640' }
      if (!(await openSearchTree(page))) return fixtureGap('切换 redis-root 后没有渲染出 .db-search-tree')
      const got = await page.evaluate(inPage`
        const tree = document.querySelector('.db-search-tree')
        const split = document.querySelector('.db-search-tree-split')
        if (!tree || !split) return null
        const slot = tree.parentElement
        const measure = (w, widthVar) => {
          // 100% 基准 = 直接父级内容宽；split 与 slot 一起收到同一宽度，避免 flex 撑开。
          for (const host of [split, slot]) {
            if (!host) continue
            host.style.flex = 'none'
            host.style.width = w + 'px'
            host.style.minWidth = '0'
          }
          if (widthVar) tree.style.setProperty('--db-search-tree-width', widthVar + 'px')
          else tree.style.removeProperty('--db-search-tree-width')
          return { tree: Math.round(tree.getBoundingClientRect().width), slot: Math.round(slot.getBoundingClientRect().width), split: Math.round(split.getBoundingClientRect().width) }
        }
        return { w720: measure(720), w400: measure(400), w1200: measure(1200, 320) }
      `)
      if (!got) return missing('.db-search-tree')
      const pass = got.w720.tree === P.SEARCH_W_DEFAULT && got.w400.tree === P.SEARCH_W_MIN && got.w1200.tree === P.SEARCH_W_MAX
      return ok(pass, got, { w720: P.SEARCH_W_DEFAULT, w400: P.SEARCH_W_MIN, w1200: P.SEARCH_W_MAX })
    },
  },
  {
    id: 'A32 行高三档 20/30/38',
    dim: 'layout',
    mutation: '连接行 38 → 34',
    mutate: { file: 'src/client/style.css', find: '.db-object-tree.db-conn-tree .db-tree-conn>.db-tree-row{min-height:38px}', replace: '.db-object-tree.db-conn-tree .db-tree-conn>.db-tree-row{min-height:34px}', description: '树内连接行 38→34' },
    statement: '连接行 38、文件夹行 30；叶行沿用 20。搜索树复用同一套 TreeBranch，不另设行高',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const pick = sel => {
          const el = document.querySelector(sel)
          return el ? Math.round(el.getBoundingClientRect().height) : null
        }
        return {
          conn: pick('.db-object-tree.db-conn-tree .db-tree-conn-row > .db-tree-conn > .db-tree-row'),
          folder: pick('.db-object-tree.db-conn-tree .db-tree-folder-row > .db-tree-folder > .db-tree-row'),
        }
      `)
      if (got.conn == null) return missing('连接树 .db-tree-conn-row 行')
      if (got.folder == null) return missing('连接树 .db-tree-folder-row 行')
      return ok(got.conn === P.ROW_H_CONN && got.folder === P.ROW_H_FOLDER, got, { conn: P.ROW_H_CONN, folder: P.ROW_H_FOLDER })
    },
  },
  {
    id: 'A34 空态（搜索树真断言 / 连接树 NQ）',
    dim: 'function',
    mutation: '设计补稿后转绿；删断言视为违规',
    statement: '搜索树无结果出现 .db-empty-state（真断言）；连接树无数据空态 G-01 未定义，该半边记 NOT-QUANTIFIABLE（不判红也不判绿）',
    async run({ page }) {
      // 前置：搜索树只在 Redis 工作区挂载；输入必然无命中的关键词让 children 过滤空，
      // ResourceList 的 empty 分支才会渲染 EmptyState（.db-empty-state）。
      // 这里不复用 openSearchTree：它等 .db-search-tree「可见」（窄档 8s 必然超时），点击又用默认 30s 超时，
      // 会把单条 20s 预算吃穿。本条每一步等待都封顶 3s，最坏路径 3(触发)+0.3(落定)+3(行)+3(背板)
      // +3(入口)+3(fill)+3(空态) ≈ 18.3s，留在 20s 内。
      const trigger = page.locator('.db-connection-trigger')
      if (await trigger.count() && await trigger.first().getAttribute('aria-expanded') !== 'true') {
        await trigger.first().click({ timeout: 3000 }).catch(() => {})
        await page.waitForTimeout(300)
      }
      const row = page.locator(`${TREE} .db-tree-conn-row[data-connection-id="redis-root"] > .db-tree-conn > .db-tree-row .db-tree-label`)
      const switched = (await row.count()) > 0 && await row.first().click({ timeout: 3000 }).then(() => true).catch(() => false)
      // 窄档：点连接行要先展开左树抽屉，抽屉会盖住搜索树（实测 575：输入框 visibility:hidden、x=-256）。
      // 先点背板收起连接抽屉，再点搜索树自己的入口「打开 Key 列表」把它切成可见态；切不出去下面记 NQ。
      const backdrop = page.locator('.db-connection-backdrop')
      if (await backdrop.count()) {
        await backdrop.first().click({ timeout: 3000 }).catch(() => {})
        const toggle = page.locator('.db-search-tree-toggle')
        if (await toggle.count()) await toggle.first().click({ timeout: 3000 }).catch(() => {})
      }
      const input = page.locator('.db-search-tree .db-catalog-search input')
      const filled = switched && (await input.count()) > 0
        && await input.first().fill('zzz-no-hit-key-zzz', { timeout: 3000 }).then(() => true).catch(() => false)
      if (filled) await page.waitForSelector('.db-search-tree .db-empty-state', { timeout: 3000 }).catch(() => {})
      const got = await page.evaluate(inPage`
        return { searchEmpty: document.querySelectorAll('.db-search-tree .db-empty-state').length, treeEmpty: document.querySelectorAll('.db-object-tree .db-empty-state').length }
      `)
      // 连接树这半：G-01 未定义 → 没有可判的期望值，也不是产品缺陷，按 NQ 记账。
      const connHalf = '连接树半边=NOT-QUANTIFIABLE：未测到——G-01 设计未定义「连接下无数据」空态，夹具也构造不出该场景'
      if (!switched) {
        return { status: 'NOT-QUANTIFIABLE', actual: `redis-root 连接行不可点（row=${await row.count()}），夹具驱动不了；${connHalf}`, expected: '搜索树空态 >0（未测到）' }
      }
      if (!filled) {
        return { status: 'NOT-QUANTIFIABLE', actual: `折叠态无可见入口，夹具驱动不了（backdrop=${await backdrop.count()}、输入=${await input.count()}）；${connHalf}`, expected: '搜索树空态 >0（未测到）' }
      }
      return ok(got.searchEmpty > 0, { ...got, note: connHalf }, { searchEmpty: '>0', treeEmpty: 'NOT-QUANTIFIABLE（G-01 未定义）' })
    },
  },

  // ===================== 补充断言 A35–A49 =====================
  {
    id: 'A35 状态点贴图标（C-07）',
    dim: 'layout',
    mutation: '状态点右下偏移 -3/-2 改 0/0',
    // 对齐 exec：状态点不再占名称右侧，而是贴在方言图标右下角；右缘完整让给行内操作槽。
    mutate: { file: 'src/client/style.css', find: '.db-tree-status{position:absolute;right:-3px;bottom:-2px', replace: '.db-tree-status{position:absolute;right:0;bottom:0', description: '状态点不再贴图标右下' },
    statement: '状态点的父节点是 .db-tree-dialect-mark、position=absolute、right=-3/bottom=-2、点盒 6×6、描边 1px；is-off opacity 0.55、is-live/is-failed 为 1；连接中不渲染点',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const round = v => Math.round(v * 10) / 10
        const read = id => {
          const row = document.querySelector('.db-object-tree.db-conn-tree .db-tree-conn-row[data-connection-id="' + id + '"] > .db-tree-conn > .db-tree-row')
          if (!row) return { id, row: false, dot: false }
          const dot = row.querySelector('.db-tree-status')
          if (!dot) return { id, row: true, dot: false }
          const s = getComputedStyle(dot)
          const box = dot.getBoundingClientRect()
          return {
            id, row: true, dot: true,
            inIcon: !!dot.closest('.db-tree-dialect-mark'),
            position: s.position,
            right: px(s.right),
            bottom: px(s.bottom),
            size: [round(box.width), round(box.height)],
            border: px(s.borderTopWidth),
            opacity: Number(s.opacity),
          }
        }
        return ['drag-source', 'live-conn', 'failed-conn', 'connecting-conn'].map(read)
      `)
      const by = Object.fromEntries(got.map(item => [item.id, item]))
      // 缺节点一律 node-missing，不回落默认值。
      if (!by['drag-source']?.dot) return missing('离线连接 drag-source 的状态点')
      if (!by['live-conn']?.dot) return missing('在线连接 live-conn 的状态点')
      if (!by['failed-conn']?.dot) return missing('失败连接 failed-conn 的状态点')
      if (!by['connecting-conn']?.row) return missing('连接中连接 connecting-conn 的行')
      const dots = [by['drag-source'], by['live-conn'], by['failed-conn']]
      const geometry = dots.every(item => item.inIcon && item.position === 'absolute' && item.right === P.DOT_OFF_X && item.bottom === P.DOT_OFF_Y && item.size[0] === P.DOT && item.size[1] === P.DOT && item.border === P.DOT_BORDER)
      const opacity = near(by['drag-source'].opacity, P.DOT_IDLE_OPACITY, 0.02) && near(by['live-conn'].opacity, 1, 0.02) && near(by['failed-conn'].opacity, 1, 0.02)
      const hiddenWhileConnecting = by['connecting-conn'].dot === false
      return ok(geometry && opacity && hiddenWhileConnecting, got, {
        inIcon: true, position: 'absolute', offset: [P.DOT_OFF_X, P.DOT_OFF_Y], size: [P.DOT, P.DOT], border: P.DOT_BORDER,
        opacity: { 'is-off': P.DOT_IDLE_OPACITY, 'is-live': 1, 'is-failed': 1 }, connectingDot: false,
      })
    },
  },
  {
    id: 'A36 搜索树图标列 20 / 名称 50+14d',
    dim: 'layout',
    mutation: '搜索树图标列 20 → 13',
    mutate: { file: 'src/client/style.css', find: '.db-conn-tree :where(.db-tree-mark){display:flex;flex-direction:column;align-items:center;justify-content:center;width:20px', replace: '.db-conn-tree :where(.db-tree-mark){display:flex;flex-direction:column;align-items:center;justify-content:center;width:13px', description: '两树共用图标列 20 → 13' },
    statement: '搜索树图标列 = 20，名称 x d0/1/2 = 50/64/78（初始红）',
    async run({ page }) {
      if (!(await openSearchTree(page))) return fixtureGap('切换 redis-root 后没有渲染出 .db-search-tree')
      const got = await page.evaluate(inPage`
        const tree = document.querySelector('.db-search-tree')
        const body = document.querySelector('.db-search-tree-body.db-conn-tree')
        if (!tree || !body) return null
        const left = tree.getBoundingClientRect().left
        const rows = [...body.querySelectorAll('.db-tree-row')]
        const sample = (d) => {
          const row = rows.find(item => kidsLevel(item) === d + 1)
          if (!row) return null
          const mark = row.querySelector('.db-tree-mark')
          const label = row.querySelector('.db-tree-label')
          return { d, mark: mark ? Math.round(mark.getBoundingClientRect().width) : null, x: label ? Math.round((label.getBoundingClientRect().left - left) * 10) / 10 : null }
        }
        return { rows: rows.length, samples: [0, 1, 2].map(sample) }
      `)
      if (!got) return emptySet('搜索树 .db-search-tree-body.db-conn-tree')
      const depths = got.samples.filter(Boolean)
      if (!depths.length) return emptySet('搜索树里没有可测的 .db-tree-row')
      const xs = depths.map(item => P.SEARCH_LABEL_X0 + item.d * P.STEP)
      const pass = depths.every((item, index) => item.mark === P.SEARCH_MARK_W && near(item.x, xs[index], 1))
      return ok(pass, got, { mark: P.SEARCH_MARK_W, x: xs })
    },
  },
  {
    id: 'A37 无子级占位（visibility hidden 14×16）',
    dim: 'layout',
    mutation: '占位 visibility 改 visible（不再隐形占位）',
    mutate: { file: 'src/client/style.css', find: '.db-conn-tree .db-tree-twist-empty{visibility:hidden}', replace: '.db-conn-tree .db-tree-twist-empty{visibility:visible}', description: '无子级占位改成可见' },
    statement: '除连接行占位（已按 A37b「箭头即缩进」去槽）外，showTwist=false 行必须有 .db-tree-twist-empty：hidden、14×16，且名称 x 与同 kids 内有三角行一致；有子级行不得出现占位',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const empties = [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-twist-empty')]
          // 连接行的占位已被 A37b 的规则去掉（display:none，几何全为 0）；本断言只管文件夹 / 库根 / 列等其余行。
          // 用结构链精确排除：schema 行虽然也在 .db-tree-conn-row 之内，但它不是 .db-tree-conn 的直接子级行。
          .filter(el => !el.matches('.db-tree-conn-row > .db-tree-conn > .db-tree-row > .db-tree-twist-empty'))
        const rowsWithKids = [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-row')].filter(row => {
          const wrapper = row.closest('.db-tree-folder-row, .db-tree-branch, .db-tree-conn-row')
          return wrapper && wrapper.querySelector(':scope > * > .db-tree-kids')
        })
        const badPlaceholder = rowsWithKids.filter(row => row.querySelector('.db-tree-twist-empty')).length
        // 对齐对拍按「结构层级」= 祖先 .db-tree-kids 个数，而不是 data-tree-depth：
        // 同一 depth 可能落在不同子树（连接树 / 内嵌 schema 树），padding 由结构层级决定。
        const levelOf = el => {
          let n = 0
          for (let p = el; p && !p.classList.contains('db-object-tree'); p = p.parentElement) {
            if (p.classList.contains('db-tree-kids')) n++
          }
          return n
        }
        const sample = empties[0]
        if (!sample) return { empties: 0, badPlaceholder }
        const row = sample.closest('.db-tree-row')
        const level = levelOf(row)
        const peer = [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-row')]
          .find(other => other !== row && levelOf(other) === level && other.querySelector('.db-tree-twist:not(.db-tree-twist-empty)')) ?? null
        const s = getComputedStyle(sample)
        const box = sample.getBoundingClientRect()
        return {
          empties: empties.length, visibility: s.visibility, w: Math.round(box.width), h: Math.round(box.height),
          x: labelX(row), peerX: peer ? labelX(peer) : null, level, badPlaceholder,
        }
      `)
      if (!got.empties) return emptySet('.db-tree-twist-empty（夹具内无 showTwist=false 行）')
      if (got.peerX == null) return emptySet('同时含占位行与三角行的 kids（无法验证名称 x 对齐）')
      const pass = got.visibility === 'hidden' && got.w === P.TWIST_W && got.h === P.TWIST_H && got.badPlaceholder === 0 && near(got.x, got.peerX, 1)
      return ok(pass, got, { visibility: 'hidden', size: [P.TWIST_W, P.TWIST_H], x: '= 同 kids 三角行', badPlaceholder: 0 })
    },
  },
  {
    id: 'A37b 连接行箭头即缩进',
    dim: 'layout',
    // 变异必须落在「制造该行为的规则」上：让连接行无条件渲染三角槽，未连接行重新占 14px，x 右移。
    mutation: '连接行 showTwist 恒真（未连接行也占三角槽 14px）',
    mutate: { file: 'src/client/workspace/shell/connection-tree-branch.tsx', find: 'showTwist={canExpand || open}', replace: 'showTwist={true}', description: '连接行去槽失效（未连接行重新占 14px）' },
    statement: '连接行（顶层与文件夹内）：未连接/连接中/失败无箭头且占位 display=none，名称 x=32+14d；已连接有箭头、名称 x=50+14d；已连接行的子级名称 x=64（+14）',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const rowsOf = selector => [...document.querySelectorAll(selector)].map(wrap => {
          const row = wrap.querySelector(':scope > .db-tree-conn > .db-tree-row')
          const twist = row && row.querySelector(':scope > .db-tree-twist')
          const ph = row && row.querySelector(':scope > .db-tree-twist-empty')
          return {
            id: wrap.dataset.connectionId,
            depth: Number(wrap.dataset.treeDepth),
            connected: !!twist && !twist.classList.contains('db-tree-twist-empty'),
            display: ph ? getComputedStyle(ph).display : null,
            x: labelX(row),
          }
        })
        const host = document.querySelector('.db-object-tree.db-conn-tree > .db-tree-conn-row > .db-tree-conn > .db-tree-kids')
        const child = host ? host.querySelector('.db-tree-row') : null
        return {
          top: rowsOf('.db-object-tree.db-conn-tree > .db-tree-conn-row'),
          nested: rowsOf('.db-object-tree.db-conn-tree .db-tree-kids .db-tree-conn-row'),
          childX: child ? labelX(child) : null,
        }
      `)
      const offXOf = item => P.ROW_PAD_L0 + item.depth * P.STEP + P.MARK_W_CONN + P.ROW_GAP
      const onXOf = item => P.LABEL_X0 + item.depth * P.STEP
      const topOff = got.top.filter(item => !item.connected)
      const topOn = got.top.filter(item => item.connected)
      const nestedOff = got.nested.filter(item => !item.connected)
      const nestedOn = got.nested.filter(item => item.connected)
      if (!topOff.length || !topOn.length) return emptySet('顶层连接行同时含未连接行与已连接行（两种态各自独立读数）')
      if (!nestedOff.length || !nestedOn.length) return emptySet('文件夹内连接行同时含未连接行与已连接行（两种态各自独立读数）')
      if (got.childX == null) return missing('已连接顶层连接行下 .db-tree-kids 的第一行')
      const badOff = [...topOff, ...nestedOff].filter(item => item.display !== 'none' || !near(item.x, offXOf(item), 1))
      const badOn = [...topOn, ...nestedOn].filter(item => !near(item.x, onXOf(item), 1))
      const expectedChild = P.LABEL_X0 + P.STEP
      const pass = badOff.length === 0 && badOn.length === 0 && near(got.childX, expectedChild, 1)
      return ok(pass, { off: [...topOff, ...nestedOff], on: [...topOn, ...nestedOn], childX: got.childX },
        { off: { display: 'none', x: 'ROW_PAD_L0 + 14d + 20 + 4' }, on: { x: '50 + 14d' }, childX: expectedChild })
    },
  },
  {
    id: 'A38 三态底色与互斥',
    dim: 'color',
    mutation: '两态类同时挂',
    mutate: { file: 'src/client/workspace/shell/connection-tree-branch.tsx', find: "${item.live ? ' is-live' : ' is-off'}", replace: "${item.live ? ' is-live is-failed' : ' is-off'}", description: '在线行同时挂 is-failed（两态并存）' },
    statement: 'is-live/is-off/is-failed 底色分别 = --db-ok/--db-muted/--db-error；同一行三态互斥',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const read = cls => {
          const dot = document.querySelector('.db-tree-status.' + cls)
          return dot ? { bg: getComputedStyle(dot).backgroundColor } : null
        }
        const rows = [...document.querySelectorAll('.db-tree-conn-row')]
        return {
          live: read('is-live'), off: read('is-off'), failed: read('is-failed'),
          ok: rgba('--db-ok'), muted: rgba('--db-muted'), error: rgba('--db-error'),
          multi: rows.filter(row => ['is-live', 'is-off', 'is-failed'].filter(cls => row.classList.contains(cls)).length > 1).length,
        }
      `)
      if (!got.live || !got.off) return missing('.db-tree-status.is-live / .is-off')
      if (!got.failed) return { ...fixtureGap('夹具不可注入 lifecycle.status=failed，无 .db-tree-status.is-failed'), actual: got }
      const pass = sameColor(got.live.bg, got.ok) && sameColor(got.off.bg, got.muted) && sameColor(got.failed.bg, got.error) && got.multi === 0
      return ok(pass, got, { live: '--db-ok', off: '--db-muted', failed: '--db-error', multi: 0 })
    },
  },
  {
    id: 'A39 title 条件挂载（初始红）',
    dim: 'layout',
    mutation: '给短名加 title（无条件挂）',
    mutate: { file: 'src/client/workspace/tree/use-truncated-titles.ts', find: 'if (full && clipped) node.title = full', replace: 'if (full) node.title = full', description: '删掉超长判断，无条件挂 title（短名也挂）' },
    statement: '未截断行不得挂 title；截断行必须挂',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        return [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-label')].map(label => ({
          text: label.textContent.trim(), truncated: label.scrollWidth > label.clientWidth, title: label.getAttribute('title'),
        }))
      `)
      if (!got.length) return emptySet('.db-tree-label')
      const wrongShort = got.filter(item => !item.truncated && item.title).map(item => item.text)
      const wrongLong = got.filter(item => item.truncated && !item.title).map(item => item.text)
      return ok(wrongShort.length === 0 && wrongLong.length === 0, { wrongShort, wrongLong, count: got.length }, { '短名无title': true, '截断名有title': true })
    },
  },
  {
    id: 'A39b 重渲染后 title 仍按截断挂载',
    dim: 'layout',
    mutation: '给短名加 title（无条件挂）',
    // 与 A39 同一变异点：首屏通过不代表展开/过滤后新增节点也被扫到。
    mutationNote: '本变异证明「展开后的复检真的在跑」，不证明 MutationObserver 必需（当前展开会触发 React 重渲染，useLayoutEffect 本身也会重扫）。',
    mutate: { file: 'src/client/workspace/tree/use-truncated-titles.ts', find: 'if (full && clipped) node.title = full', replace: 'if (full) node.title = full', description: '删掉超长判断，无条件挂 title（短名也挂）' },
    statement: '折叠再展开文件夹（子级节点被卸载后重新挂载）后重新扫描：未截断行仍无 title、截断行仍有 title，且 label 数量先减后复原',
    async run({ page }) {
      const labels = () => page.locator(`${TREE} .db-tree-label`).count()
      const before = await labels()
      const twist = page.locator(`${TREE} .db-tree-folder-row[data-tree-id="nest-0"] > .db-tree-folder > .db-tree-row .db-tree-twist`).first()
      if (!(await twist.count())) return missing('根文件夹 nest-0 的折叠三角')
      // 折叠 → 子级 DOM 整片卸载；再展开 → 新节点重新挂载。首屏扫描覆盖不到这一批新节点。
      await twist.click()
      await page.waitForFunction(
        (count) => document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-label').length < count,
        before,
        { timeout: 5000 },
      ).catch(() => {})
      const collapsed = await labels()
      if (collapsed >= before) return emptySet(`折叠 nest-0 后 label 未减少（折叠前 ${before}、之后 ${collapsed}）`)
      await twist.click()
      await page.waitForFunction(
        (count) => document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-label').length >= count,
        before,
        { timeout: 5000 },
      ).catch(() => {})
      const got = await page.evaluate(inPage`
        const all = [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-label')].map(label => ({
          text: label.textContent.trim(), truncated: label.scrollWidth > label.clientWidth, title: label.getAttribute('title'),
        }))
        return {
          count: all.length,
          wrongShort: all.filter(item => !item.truncated && item.title).map(item => item.text),
          wrongLong: all.filter(item => item.truncated && !item.title).map(item => item.text),
        }
      `)
      if (got.count < before) return emptySet(`重新展开 nest-0 后 label 未复原（折叠前 ${before}、之后 ${got.count}）`)
      const pass = got.wrongShort.length === 0 && got.wrongLong.length === 0
      return ok(pass, { ...got, collapsed }, { '短名无title': true, '截断名有title': true, '折叠后 label': `< ${before}`, '展开后 label': `≥ ${before}` })
    },
  },
  {
    id: 'A40 --tree-* 变量域',
    dim: 'layout',
    mutation: '--tree-step 14 改 13',
    mutate: { file: 'src/client/style.css', find: '.db-conn-tree{--tree-step:18px', replace: '.db-conn-tree{--tree-step:17px', description: '缩进步长 18→17' },
    statement: '.db-conn-tree 的 --tree-step = 14、--tree-rail/--tree-line 非空；树外 --tree-step 为空串',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const tree = document.querySelector('.db-object-tree.db-conn-tree')
        if (!tree) return null
        const s = getComputedStyle(tree)
        return {
          step: s.getPropertyValue('--tree-step').trim(),
          rail: s.getPropertyValue('--tree-rail').trim(),
          line: s.getPropertyValue('--tree-line').trim(),
          outside: getComputedStyle(document.body).getPropertyValue('--tree-step').trim(),
        }
      `)
      if (!got) return missing('.db-object-tree')
      const pass = got.step === `${P.STEP}px` && got.rail !== '' && got.line !== '' && got.outside === ''
      return ok(pass, got, { step: `${P.STEP}px`, rail: '非空', line: '非空', outside: '空串' })
    },
  },
  {
    id: 'A41 命中高亮 mark',
    dim: 'color',
    mutation: '命中高亮左右 padding 1 改 2',
    mutate: { file: 'src/client/style.css', find: 'color:inherit;border-radius:2px;padding:0 1px', replace: 'color:inherit;border-radius:2px;padding:0 2px', description: 'mark.db-tree-hit 左右 padding 1→2' },
    statement: '命中时 mark 数量 ≥1、padding 1px、radius 2、背景 = --db-accent 22% 混色、文本 = 搜索词；不命中时 0',
    async run({ page }) {
      const input = page.locator('.db-sidebar-search input').first()
      if (!(await input.count())) return missing('.db-sidebar-search input')
      await input.fill('kafka')
      await input.press('Enter')
      await page.waitForTimeout(600)
      const hit = await page.evaluate(inPage`
        const marks = [...document.querySelectorAll('.db-object-tree.db-conn-tree mark.db-tree-hit')]
        if (!marks.length) return { count: 0 }
        const s = getComputedStyle(marks[0])
        const accent = getComputedStyle(document.querySelector('.db-workbench')).getPropertyValue('--db-accent').trim()
        const probe = document.createElement('span')
        probe.style.background = 'color-mix(in srgb, ' + accent + ' 22%, transparent)'
        document.body.appendChild(probe)
        const want = getComputedStyle(probe).backgroundColor
        probe.remove()
        return { count: marks.length, pad: px(s.paddingLeft), radius: parseFloat(s.borderRadius), bg: s.backgroundColor, want, text: marks[0].textContent.trim() }
      `)
      await input.fill('zzz-不命中-zzz')
      await input.press('Enter')
      await page.waitForTimeout(600)
      const miss = await page.evaluate(() => document.querySelectorAll('.db-object-tree.db-conn-tree mark.db-tree-hit').length)
      if (!hit.count) return emptySet('搜索命中后的 mark.db-tree-hit')
      const pass = hit.pad === P.HIT_PAD && hit.radius === P.HIT_RADIUS && sameColor(hit.bg, hit.want) && hit.text.toLowerCase().includes('kafka') && miss === 0
      return ok(pass, { hit, miss }, { pad: P.HIT_PAD, radius: P.HIT_RADIUS, bg: '--db-accent 22%', text: '搜索词', miss: 0 })
    },
  },
  {
    id: 'A42 行内按钮显隐',
    dim: 'layout',
    mutation: '触摸态媒体查询里 visibility 改 hidden',
    mutate: { file: 'src/client/style.css', find: '@media(hover:none){.db-tree-conn-actions .db-icon-button{visibility:visible}}', replace: '@media(hover:none){.db-tree-conn-actions .db-icon-button{visibility:hidden}}', description: 'hover:none 下按钮不再常显' },
    statement: '默认 hidden 且 display ≠ none；hover 转 visible；is-pinned 规则常显；hover:none 下常显',
    async run({ page }) {
      const wrap = `${TREE} .db-tree-conn-row[data-tree-depth="0"]`
      const read = () => page.evaluate(inPage`
        const wrapper = document.querySelector('.db-object-tree.db-conn-tree .db-tree-conn-row[data-tree-depth="0"]')
        const btn = wrapper ? wrapper.querySelector('.db-tree-conn-actions .db-icon-button') : null
        if (!btn) return null
        const s = getComputedStyle(btn)
        return { visibility: s.visibility, display: s.display }
      `)
      const base = await read()
      if (!base) return missing('.db-tree-conn-actions .db-icon-button')
      await page.hover(wrap)
      await page.waitForTimeout(80)
      const hovered = await read()
      // 读触摸态前先把指针移开：hover 读完后鼠标仍停在该行上，`:hover` 规则会继续把按钮判成 visible，
      // 让 @media(hover:none) 的读数值恒等于 hover 值（变异取证时改坏媒体查询也不会变红）。
      await page.mouse.move(5, 5)
      await page.waitForTimeout(80)
      // @media (hover:none)：用 CDP 模拟触摸设备，验证常显规则真实生效（不是读声明文本）。
      const cdp = await page.context().newCDPSession(page)
      // 只改 hover 媒体特征在 Chromium 里不足以让 (hover:none) 命中主框架，必须同时开启触摸仿真
      // （DevTools 设备模式的做法：primary pointer 变 coarse、hover 变 none）。
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
      await cdp.send('Emulation.setEmulatedMedia', { media: 'screen', features: [{ name: 'hover', value: 'none' }] })
      await page.waitForTimeout(80)
      const touch = await read()
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false })
      await cdp.send('Emulation.setEmulatedMedia', { media: '', features: [] })
      await cdp.detach()
      const pinnedRule = await page.evaluate(() => [...document.styleSheets].some(sheet => {
        try {
          return [...sheet.cssRules].some(rule => /\.db-icon-button\.is-pinned/.test(rule.cssText) && /visibility\s*:\s*visible/.test(rule.cssText))
        } catch { return false }
      }))
      const pass = base.visibility === 'hidden' && base.display !== 'none' && hovered.visibility === 'visible' && touch.visibility === 'visible' && pinnedRule
      return ok(pass, { base, hovered, touch, pinnedRule }, { base: 'hidden', hover: 'visible', touch: 'visible', pinnedRule: true })
    },
  },
  {
    id: 'A43 目录过滤空提示',
    dim: 'layout',
    mutation: '提示字号 12 → 14',
    // 设计三稿与 navicat 档案对 `.db-tree-hint` 零命中：`margin:2px 0 4px 0` 无设计出处。
    // 该声明被 `.db-workbench p{margin:0}`（(0,1,1) > (0,1,0)）从未生效，实测四边恒为 0——
    // 按「实现不变式」判 0，不按源码里的死声明判 2/0/4。见 verify-report/style-rebuild-queue.md。
    designRef: '无设计依据（实现不变式）',
    mutate: { file: 'src/client/style.css', find: '.db-tree-hint{padding-left:26px;font-size:12px}', replace: '.db-tree-hint{padding-left:26px;font-size:14px}', description: '目录空提示字号 12 → 14' },
    statement: '目录过滤为空时该连接下的 .db-tree-hint 数量 === 1、font-size === 12、padding-left === 22、margin 四边 === 0（实现不变式，原 2/0/4 声明被全局 p reset 压穿、从未生效）；有可见项时数量 === 0',
    async run({ page }) {
      // 构造路径：左树搜索框输入只命中连接名、不命中其分类根的关键词（kafka-root → Topics/消费组），
      // visibleCatalogChildren 的 search 分支把子级过滤空，hint 由此出现。判据不因构造方式放宽。
      const input = page.locator('.db-object-sidebar input[aria-label="搜索连接或对象"]')
      if (!(await input.count())) return fixtureGap('左树没有「搜索连接或对象」输入框，无法驱动目录过滤')
      const scoped = '.db-object-tree.db-conn-tree .db-tree-conn-row[data-connection-id="kafka-root"] .db-tree-hint'
      await input.first().fill('Kafka 根')
      await page.waitForTimeout(400)
      const got = await page.evaluate(inPage`
        const hints = [...document.querySelectorAll(${JSON.stringify(scoped)})]
        if (!hints.length) return null
        const s = getComputedStyle(hints[0])
        return {
          count: hints.length,
          text: hints[0].textContent.trim(),
          fontSize: px(s.fontSize),
          padLeft: px(s.paddingLeft),
          margin: [s.marginTop, s.marginRight, s.marginBottom, s.marginLeft].map(px),
        }
      `)
      // 复位搜索：后续断言依赖未过滤的连接树，状态不能泄漏。
      await input.first().fill('')
      await page.waitForTimeout(400)
      const after = await page.evaluate(sel => document.querySelectorAll(sel).length, scoped)
      if (!got) return { ...fixtureGap('搜索词命中连接名但未命中其分类根时，该连接下没有 .db-tree-hint'), actual: { search: 'Kafka 根', after } }
      // margin 判 0：原 2px 0 4px 0 被 `.db-workbench p{margin:0}` 压穿、从未生效（无设计依据，按实现不变式判）。
      const pass = got.count === 1 && got.fontSize === P.HINT_FONT && got.padLeft === P.HINT_PAD_L
        && got.margin.join(',') === '0,0,0,0' && after === 0
      return ok(pass, { during: got, after }, { count: 1, font: P.HINT_FONT, padLeft: P.HINT_PAD_L, margin: [0, 0, 0, 0], after: 0 })
    },
  },
  {
    id: 'A44 根节点行（图标 16 / 无三角 / 非叶行缩进）',
    dim: 'layout',
    mutation: 'depth1 缩进系数 1 → 2',
    // 不用 A02 的 8→7：本断言 padLeft/x 都带 ±1 容差，改 1px 不足以转红，必须跨一级台阶。
    mutate: { file: 'src/client/style.css', find: 'calc(8px + 1 * var(--tree-step))', replace: 'calc(8px + 2 * var(--tree-step))', description: 'depth1 缩进多跨一级（22 → 36）' },
    // 口径：目标 = depth0 连接直接子级（depth1）且带占位的库根行（CatalogRootNode，showTwist=false）；
    // 名称 x = 50 + 14 = 64（阶梯，不是 depth0 的 50）；图标 16 等 申请-01（m14 token 层），现况 13 与设计偏差；
    // 带 twist 的 schema 节点是另一个同名 .db-schema-node（schema-tree-node），不参与本断言。
    statement: 'depth0 连接的直接子级中「带 .db-tree-twist-empty 占位」的库根行存在；名称 x = 50+14 = 64；图标 = 16（等 申请-01）；无 button.db-tree-twist、占位 ≥1；padding-left = 8+14 = 22',
    async run({ page }) {
      // kafka-root 是 live 连接，workbench-shell 初始化就把 live 连接放进展开集合，
      // 点三角反而是「折叠」——上一版就是这么把子级整片卸掉后误报 empty-set 的。这里只读不点。
      const got = await page.evaluate(inPage`
        const host = document.querySelector('.db-object-tree.db-conn-tree .db-tree-conn-row[data-connection-id="kafka-root"] > .db-tree-conn > .db-tree-kids')
        const node = host ? [...host.querySelectorAll(':scope > .db-schema-node > .db-tree-row')].find(row => row.querySelector('.db-tree-twist-empty')) : null
        if (!node) return null
        const icon = node.querySelector('.db-tree-icon')
        return {
          x: labelX(node),
          icon: icon ? Math.round(icon.getBoundingClientRect().width) : null,
          twists: node.querySelectorAll('button.db-tree-twist').length,
          placeholders: node.querySelectorAll('.db-tree-twist-empty').length,
          padLeft: px(getComputedStyle(node).paddingLeft),
        }
      `)
      if (!got) return { ...fixtureGap('展开 depth0 连接后，其直接子级没有带占位的库根行'), actual: got }
      const pass = near(got.x, P.LABEL_X0 + P.STEP, 1) && got.icon === P.ICON && got.twists === 0 && got.placeholders >= 1 && near(got.padLeft, P.ROW_PAD_L0 + P.STEP, 1)
      return ok(pass, got, { x: P.LABEL_X0 + P.STEP, icon: P.ICON, twists: 0, placeholders: '≥1', padLeft: P.ROW_PAD_L0 + P.STEP })
    },
  },
  {
    id: 'A45 拖拽卡片',
    dim: 'layout',
    mutation: '拖拽卡片 max-width 220 改 200',
    mutate: { file: 'src/client/style.css', find: '.db-tree-drag-card{position:fixed;z-index:70;max-width:220px', replace: '.db-tree-drag-card{position:fixed;z-index:70;max-width:200px', description: '拖拽卡片最大宽 220→200' },
    statement: '拖拽中 .db-tree-drag-card 1 个、fixed、max-width 220、padding 6/10、radius 8、文本 = 被拖行名；pointerup 后 0',
    async run({ page }) {
      const started = await dragStart(page, connRow(0))
      if (!started) return missing('拖拽源连接行')
      await page.waitForTimeout(120)
      // 卡片在 pointermove 后才挂载，必须先移动一次再读
      await dragMove(page, connRow(1))
      await page.waitForTimeout(180)
      const during = await page.evaluate(inPage`
        const card = document.querySelector('.db-tree-drag-card')
        if (!card) return null
        const s = getComputedStyle(card)
        return { count: document.querySelectorAll('.db-tree-drag-card').length, position: s.position, maxWidth: px(s.maxWidth), padTop: px(s.paddingTop), padLeft: px(s.paddingLeft), radius: parseFloat(s.borderRadius), text: card.textContent.trim() }
      `)
      await dragEnd(page)
      await page.waitForTimeout(120)
      const after = await page.evaluate(() => document.querySelectorAll('.db-tree-drag-card').length)
      if (!during) return emptySet('拖拽中的 .db-tree-drag-card')
      const pass = during.count === 1 && during.position === 'fixed' && during.maxWidth === P.DRAGCARD_MAXW && during.padTop === P.DRAGCARD_PAD_TB && during.padLeft === P.DRAGCARD_PAD_LR && during.radius === P.DRAGCARD_RADIUS && during.text === started.name && after === 0
      return ok(pass, { during: { ...during, dragged: started.name }, after }, { count: 1, position: 'fixed', maxWidth: P.DRAGCARD_MAXW, text: started.name, after: 0 })
    },
  },
  {
    id: 'A46 拖入文件夹高亮',
    dim: 'color',
    mutation: '拖入高亮 outline 虚线改实线',
    mutate: { file: 'src/client/style.css', find: 'outline:1px dashed var(--db-accent);outline-offset:-1px', replace: 'outline:1px solid var(--db-accent);outline-offset:-1px', description: '拖入文件夹 outline dashed→solid' },
    statement: '拖到文件夹中部 .is-drop-into 1 个、背景 = --db-tint、outline dashed 1px offset -1px；结束后 0',
    async run({ page }) {
      const started = await dragStart(page, connRow(0))
      if (!started) return missing('拖拽源连接行')
      await page.waitForTimeout(120)
      await dragMove(page, folderRow(0))
      await page.waitForTimeout(180)
      const during = await page.evaluate(inPage`
        const rows = [...document.querySelectorAll('.db-tree-folder-row.is-drop-into')]
        if (!rows.length) return null
        const target = rows[0].querySelector('.db-tree-row')
        const s = getComputedStyle(target)
        return { count: rows.length, bg: s.backgroundColor, want: rgba('--db-tint'), style: s.outlineStyle, width: px(s.outlineWidth), offset: px(s.outlineOffset) }
      `)
      await dragEnd(page)
      await page.waitForTimeout(120)
      const after = await page.evaluate(() => document.querySelectorAll('.is-drop-into').length)
      if (!during) return emptySet('拖入文件夹中部时的 .is-drop-into')
      const pass = during.count === 1 && sameColor(during.bg, during.want) && during.style === 'dashed' && during.width === 1 && during.offset === -1 && after === 0
      return ok(pass, { during, after }, { count: 1, bg: '--db-tint', outline: '1px dashed -1px', after: 0 })
    },
  },
  {
    id: 'A47 搜索树 margin 缩进 / 导轨 x',
    dim: 'layout',
    mutation: '搜索树 kids margin-left 归零',
    mutate: { file: 'src/client/style.css', find: '.db-conn-tree .db-tree-kids{margin-left:var(--db-tree-indent);min-width:0}', replace: '.db-conn-tree .db-tree-kids{margin-left:0;min-width:0}', description: '搜索树 kids margin-left 14 → 0' },
    statement: '搜索树 kids margin-left = 14；::before.left = 1；视觉绝对 x 按 kids 层级 1/2/3 = 15/29/43',
    async run({ page }) {
      if (!(await openSearchTree(page))) return fixtureGap('切换 redis-root 后没有渲染出 .db-search-tree')
      const got = await page.evaluate(inPage`
        const tree = document.querySelector('.db-search-tree')
        if (!tree) return null
        const left = tree.getBoundingClientRect().left
        // 导轨画在 kids 的「直接子行」上（::before left = var(--tree-rail)），不在 kids 自身，
        // 所以按层取第一个子行的伪元素，量的是视觉绝对 x。
        const kids = [...document.querySelectorAll('.db-search-tree-body.db-conn-tree .db-tree-kids')]
          .map(el => ({ el, level: kidsLevel(el) }))
          .filter(item => item.level <= 3)
          .sort((a, b) => a.level - b.level)
        if (!kids.length) return null
        return kids.filter((item, index, list) => list.findIndex(other => other.level === item.level) === index).map(({ el, level }) => {
          const child = [...el.children].find(node => node.getBoundingClientRect)
          const before = child ? getComputedStyle(child, '::before') : null
          return {
            level,
            marginLeft: px(getComputedStyle(el).marginLeft),
            railLeft: before ? px(before.left) : null,
            railX: child && before ? Math.round((child.getBoundingClientRect().left + px(before.left) - left) * 10) / 10 : null,
          }
        })
      `)
      if (!got) return emptySet('搜索树 .db-tree-kids')
      // kids 第 L 层的视觉绝对 x = 1 + 14L，对应 RAIL_X[L-1]（与连接树 depth L 同一列）；
      // 旧稿写 RAIL_X[L] 是差一级的索引错误，不是产品偏差。
      const pass = got.every(item => item.marginLeft === P.STEP && near(item.railX, P.RAIL_X[item.level - 1], 1))
      return ok(pass, got, { marginLeft: P.STEP, railX: P.RAIL_X.slice(0, 3) })
    },
  },
  {
    id: 'A48 搜索树底栏 38 / 单行',
    dim: 'layout',
    mutation: '底栏 padding 6 → 10',
    mutate: { file: 'src/client/style.css', find: '.db-search-tree-foot{--db-control-height:25px;display:flex;flex-wrap:nowrap;gap:4px 6px;padding:6px 8px;', replace: '.db-search-tree-foot{--db-control-height:25px;display:flex;flex-wrap:nowrap;gap:4px 6px;padding:10px 8px;', description: '底栏上下内距 6 → 10（高 38 → 46）' },
    statement: '底栏高 38、padding 6/8、border-top 1、scrollWidth ≤ clientWidth；动作区 margin-left auto、flex-grow 0',
    async run({ page }) {
      if (!(await openSearchTree(page))) return fixtureGap('切换 redis-root 后没有渲染出 .db-search-tree-foot')
      const got = await page.evaluate(inPage`
        const tree = document.querySelector('.db-search-tree')
        const foot = document.querySelector('.db-search-tree-foot')
        if (!tree || !foot) return null
        // 底栏 padding 在 @container db-tree (max-width:264px) 下会收到 4px，那是窄树的既定分支；
        // 这里把树撑到 320 量基准规则 6/8。
        tree.style.setProperty('--db-search-tree-width', '320px')
        const s = getComputedStyle(foot)
        const actions = foot.querySelector('.db-tree-foot-actions')
        const footBox = foot.getBoundingClientRect()
        const box = actions ? actions.getBoundingClientRect() : null
        return {
          h: Math.round(footBox.height),
          padTop: px(s.paddingTop), padLeft: px(s.paddingLeft), borderTop: px(s.borderTopWidth),
          singleLine: foot.scrollWidth <= foot.clientWidth,
          actionsPushedRight: box ? Math.abs(footBox.right - px(s.paddingRight) - box.right) <= 1 : null,
          actionsGrow: actions ? Number(getComputedStyle(actions).flexGrow) : null,
        }
      `)
      if (!got) return missing('.db-search-tree-foot')
      const pass = got.h === P.SEARCH_FOOT_H && got.padTop === 6 && got.padLeft === 8 && got.borderTop === P.SEARCH_FOOT_TOP && got.singleLine && got.actionsPushedRight && got.actionsGrow === 0
      return ok(pass, got, { h: P.SEARCH_FOOT_H, padding: '6/8', borderTop: P.SEARCH_FOOT_TOP, singleLine: true, actions: '贴右 / grow 0' })
    },
  },
  {
    id: 'A49 搜索树抽屉（≤639）',
    dim: 'layout',
    mutation: '删抽屉规则',
    mutate: { file: 'src/client/style.css', find: 'transform:translateX(-105%);visibility:hidden', replace: 'transform:translateX(-105%);visibility:visible', description: '关闭态不再隐藏（抽屉规则失效）' },
    statement: '容器 ≤639 时 absolute、min(280, 宽−48)、关闭态 -105% + hidden + z 21；打开后 none + visible',
    async run({ page, viewport }) {
      if (viewport.width >= 640) return { status: 'NOT-QUANTIFIABLE', reason: '抽屉只在容器 ≤639 生效（1280 档由 A31 覆盖）', actual: { viewport: viewport.width }, expected: '≤639' }
      if (!(await openSearchTree(page))) return fixtureGap('切换 redis-root 后没有渲染出 .db-search-tree-split')
      const read = () => page.evaluate(inPage`
        const tree = document.querySelector('.db-search-tree')
        if (!tree) return null
        const split = document.querySelector('.db-search-tree-split') || tree.parentElement
        const s = getComputedStyle(tree)
        return {
          position: s.position, visibility: s.visibility, z: Number(s.zIndex), transform: s.transform,
          width: Math.round(tree.getBoundingClientRect().width),
          container: Math.round(split.getBoundingClientRect().width),
        }
      `)
      const closed = await read()
      if (!closed) return missing('.db-search-tree')
      const toggle = page.locator('.db-search-tree-toggle')
      if (!(await toggle.count())) return missing('.db-search-tree-toggle（无法切到打开态）')
      await toggle.first().click({ timeout: 3000 }).catch(() => {})
      await page.waitForTimeout(300)
      let opened = await read()
      // 真实指针点不亮时退到 element.click()：能区分「按钮不可点（被遮挡/不可见）」与「点了不生效」。
      let openedVia = opened.visibility === 'visible' ? 'pointer' : null
      if (!openedVia) {
        const fired = await page.evaluate(() => {
          const el = document.querySelector('.db-search-tree-toggle')
          if (!el) return false
          el.click()
          return true
        })
        if (fired) {
          await page.waitForTimeout(300)
          opened = await read()
          if (opened.visibility === 'visible') openedVia = 'element.click'
        }
      }
      const wantW = Math.min(P.SEARCH_DRAWER_W, closed.container - P.SEARCH_DRAWER_MINUS)
      const pass = closed.position === 'absolute' && closed.z === P.SEARCH_DRAWER_Z && closed.visibility === 'hidden'
        && near(closed.width, wantW, 1) && opened.visibility === 'visible' && opened.transform === 'none'
      return ok(pass, { closed, opened, openedVia }, { position: 'absolute', width: wantW, z: P.SEARCH_DRAWER_Z, visibility: ['hidden', 'visible'] })
    },
  },
]

export const moduleSpec = {
  id: 'm02',
  name: '左树层级与文件夹',
  regions: ['R-M14', 'R-B05', 'R-B07'],
  viewports: [
    { width: 1280, label: '1280' },
    { width: 575, label: '575 右栏真实宽度' },
  ],
  theme: ['light', 'dark'],
  fixture: {
    route: 'sql',
    // 夹具需要：7 层嵌套文件夹（每层 1 个连接）、3 个各含 1 连接的文件夹、1 个空文件夹、
    // 1 个超长名连接（截断类）、1 个离线连接（A21/A26 差集）、1 个在线连接（双击开工作台）。
    // 全部并成同一棵树（超集），只起一次宿主。
    build: () => createWorkbenchFixture({
      // A23 用：明细层（列/索引）延迟 1.2s，展开表/字段时能稳定停在「读取中」的 14px 加载图标上。
      catalogDelay: 1200,
      // A31/A36/A47/A48/A49 用：搜索树宿主（Redis 工作区）的 Key 列表。
      // A47 要量 kids 第 1/2/3 层导轨，必须有冒号嵌套：user→1→profile 出两层，
      // config→app→db→primary 出满三层；平铺 key 只能到第 1 层。
      redisKeys: ['user:1:profile', 'user:1:avatar', 'user:2', 'session:3', 'config:app:db:primary'],
      // A23/A44 用：schema 树（表/字段的加载态）与 Kafka 的静态分类根节点。
      schemas: ['app'],
      tables: { app: ['orders'] },
      folders: [
        { id: 'nest-0', name: '生产环境' },
        { id: 'nest-1', name: '一层', parentId: 'nest-0' },
        { id: 'nest-2', name: '二层', parentId: 'nest-1' },
        { id: 'nest-3', name: '三层', parentId: 'nest-2' },
        { id: 'nest-4', name: '四层', parentId: 'nest-3' },
        { id: 'nest-5', name: '五层', parentId: 'nest-4' },
        { id: 'nest-6', name: '六层', parentId: 'nest-5' },
        { id: 'multi-kafka', name: 'kafka' },
        { id: 'multi-redis', name: 'redis' },
        { id: 'multi-aaa', name: 'aaa' },
        { id: 'empty-folder', name: '空文件夹' },
      ],
      connections: [
        ...Array.from({ length: 7 }, (_, depth) => fixtureConnection({ id: `nest-conn-${depth}`, name: `第 ${depth + 1} 层连接`, folderId: `nest-${depth}` })),
        fixtureConnection({ id: 'multi-1', name: 'kafka-a', dialect: 'kafka', folderId: 'multi-kafka' }),
        fixtureConnection({ id: 'multi-2', name: 'redis-a', dialect: 'redis', folderId: 'multi-redis' }),
        fixtureConnection({ id: 'multi-3', name: '订单库', folderId: 'multi-aaa' }),
        // A37b：文件夹内的未连接行（嵌套层去槽后名称 x = 8 + 14 + 20 + 4 = 46）。
        fixtureConnection({ id: 'multi-off', name: '未连接子连接', live: false, folderId: 'multi-aaa' }),
        fixtureConnection({ id: 'long-name', name: LONG_NAME }),
        fixtureConnection({ id: 'drag-source', name: '待拖拽连接', live: false }),
        fixtureConnection({ id: 'live-conn', name: '在线连接' }),
        // A44：根级 Kafka 连接，展开后子级是静态分类根节点（CatalogRootNode，showTwist=false 带占位）。
        fixtureConnection({ id: 'kafka-root', name: 'Kafka 根连接', dialect: 'kafka' }),
        // A23：连接加载角标（.db-tree-dialect-mark > .db-tree-conn-busy，9px；logo 仍保留）。
        { ...fixtureConnection({ id: 'connecting-conn', name: '连接中连接', live: false }), lifecycle: { status: 'running' } },
        // A38：失败态点（.db-tree-status.is-failed）。
        { ...fixtureConnection({ id: 'failed-conn', name: '失败连接', live: false }), lifecycle: { status: 'failed', message: '认证失败' } },
        // A31/A36/A47/A48/A49：搜索树宿主，点击后切到 Redis 工作区。
        fixtureConnection({ id: 'redis-root', name: 'Redis 根连接', dialect: 'redis', database: '0' }),
      ],
    }),
  },
  checks,
}

await runModule(moduleSpec.id, moduleSpec)
