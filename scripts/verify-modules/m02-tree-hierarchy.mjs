/**
 * m02 模块验收用例草稿：左树层级与文件夹（连接树；搜索树复用同一套 TreeBranch）。
 *
 * 契约：scripts/verify-modules/_runner.mjs 由 m00 交付，导出
 *   runModule(id, { regions, viewports, theme, fixture, checks })
 * runner 负责起宿主、注入夹具、按视口/主题遍历、收集断言、清理并写 verify-report/<id>.json。
 * fixture.build 未实现前 runner 会把本模块记为 na，本文件先按设计稿把断言与取值写死。
 *
 * 刻度出处（设计稿，不从现 CSS 倒推）：
 *   行高 20      .trae/documents/ui-redesign-main-v2.html L25 `--row-tree:20px`、L125 `.tree-row{height:var(--row-tree)}`
 *   步长/箭头 14 L26 `--indent:14px; --twist:14px`、L124 「单一缩进机制：padding-left = 8 + depth*14」
 *   行间距 4     L125 `.tree-row{...gap:4px}`
 *   图标 13      L133 `.node-ic{width:13px;height:13px}`
 *   箭头墨迹 10  L131 `.twist .ic{width:10px;height:10px}`
 *   选中         L128 `.tree-row.sel{background:var(--db-row-sel);box-shadow:inset 2px 0 0 var(--db-accent)}`
 *   悬停         L127 `.tree-row:hover{background:var(--db-hover)}`
 *   分组间距 6   L139 `.tree-gap{height:6px}`
 *   连接文件夹   L554 `#i-folder-conn`
 *
 * 连接线：设计稿只有缩进、没有阶层线（main-v2 全文 grep 连接线/导轨 = 0 命中）。
 *   本文件的连接线断言按 DG-02 裁决的合成口径：导轨 1px、色按档 --db-line（浅）/ --db-line-strong（深）、
 *   拐角半径 8、横臂 7（= 14/2，正好落到子级箭头列左缘）、步长仍为 14、末子项截断。
 *   这不是设计值，登记时必须按「设计缺省 + Navicat 惯例 + 用户明确要求」表述。
 *   实现落在共享层 SC-TREE-HIER（m02-29.css）：一套规则同时覆盖 .db-conn-tree（padding 缩进）与
 *   .db-search-tree-body.db-conn-tree（margin 缩进，导轨 x = 1px），m12/m13 只消费、不得再写第二份。
 *
 * 文档勘误（已按设计稿判，E 文档原文有误）：
 *   - C2「选中底色 = --db-tree-sel」有误，main-v2 L128 实为 --db-row-sel + inset 2px 0 0 --db-accent；
 *   - V7「行内图标 16」有误，main-v2 L133 实为 .node-ic 13px。
 *   - F2 不加「刷新」：文件夹没有可刷新的数据，加了就是死按钮。
 */
import { runModule } from './_runner.mjs'
import { createWorkbenchFixture, fixtureConnection } from '../lib/acceptance-shared.mjs'

const STEP = 14
const ROW_TREE = 20
const BASE_PAD = 8
const RAIL = { width: 1, arm: 7, radius: 8, stop: 11 }
const DEPTH_MAX = 6
const TREE = '.db-object-tree.db-conn-tree'
const folderRow = depth => `${TREE} .db-tree-folder-row[data-tree-depth="${depth}"] > .db-tree-folder > .db-tree-row`
const connRow = depth => `${TREE} .db-tree-conn-row[data-tree-depth="${depth}"] > .db-tree-conn > .db-tree-row`

/** 页面内公共工具：把任意颜色 token 落成真实像素，避免字符串比较造成假绿。 */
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
/** kids 的嵌套层级：1 = 根行下一级 */
const kidsLevel = kids => {
  let n = 1
  for (let p = kids.parentElement; p && !p.classList.contains('db-object-tree'); p = p.parentElement) {
    if (p.classList.contains('db-tree-kids')) n++
  }
  return n
}
const kidsOf = d => [...document.querySelectorAll('.db-tree-folder-row[data-tree-depth="' + d + '"] > .db-tree-folder > .db-tree-kids')]
`

/**
 * 草稿缺陷修正（不改判据）：page.evaluate 的字符串按**表达式**求值，顶层 return 会抛
 * SyntaxError: Illegal return statement。这里统一包一层 IIFE，让 7 处 PAGE_UTILS 片段能跑。
 * 用标签模板写法（inPage`...`），调用处不需要多一层括号。
 */
const inPage = (strings, ...values) => {
  const body = strings.reduce((text, part, index) => text + part + (index < values.length ? String(values[index]) : ''), '')
  return `(() => {${PAGE_UTILS}${body}})()`
}

const ok = (pass, actual, expected, extra = {}) => ({ pass, actual, expected, ...extra })

/**
 * 草稿缺陷修正（判据未改）：计算样式给的是 rgb(r, g, b)，页面内 canvas resolve 出的是
 * rgba(r,g,b,1.000)；字符串直比会把同一颜色判成不同，这里按三通道数值比较。
 */
const sameColor = (a, b) => {
  const key = (value) => (String(value).match(/[\d.]+/g) || []).slice(0, 3).map(Number).join(',')
  return key(a) === key(b)
}

export const checks = [
  // ---------- layout 9 ----------
  {
    id: 'L1 行高 20',
    dimension: 'layout',
    statement: '连接树每行高度 = 设计刻度 20px（main-v2 L25/L125）',
    async run({ page }) {
      const rows = await page.evaluate(() => [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-row')]
        .map(el => el.getBoundingClientRect().height))
      return ok(rows.length > 0 && rows.every(h => Math.abs(h - 20) <= 1), { count: rows.length, rows: rows.slice(0, 6) }, 20)
    },
  },
  {
    id: 'L2 缩进阶梯 8 + depth×14',
    dimension: 'layout',
    statement: `depth 0–${DEPTH_MAX} 每层 padding-left = 8 + depth×14，相邻层严格差 14`,
    async run({ page }) {
      const got = await page.evaluate(depths => depths.map(d => {
        const row = document.querySelector('.db-tree-conn-row[data-tree-depth="' + d + '"] > .db-tree-conn > .db-tree-row')
        return row ? parseFloat(getComputedStyle(row).paddingLeft) : null
      }), [...Array(DEPTH_MAX + 1).keys()])
      const expected = got.map((_, d) => 8 + d * 14)
      return ok(got.every((v, d) => v != null && Math.abs(v - expected[d]) <= 0.5), got, expected)
    },
  },
  {
    id: 'L3 depth 6 不回落',
    dimension: 'layout',
    statement: '第 6 层缩进 = 92px 且严格大于第 5 层（原台阶只到 5 级，会与 78 重合）',
    async run({ page }) {
      const got = await page.evaluate(() => [5, 6].map(d => {
        const row = document.querySelector('.db-tree-conn-row[data-tree-depth="' + d + '"] > .db-tree-conn > .db-tree-row')
        return row ? parseFloat(getComputedStyle(row).paddingLeft) : null
      }))
      return ok(got[1] === 92 && got[1] > got[0], { d5: got[0], d6: got[1] }, { d5: 78, d6: 92 })
    },
  },
  {
    id: 'L4 缩进只有一套机制',
    dimension: 'layout',
    statement: '同深度的文件夹行与连接行 padding-left 相等；缩进只由行 padding 给出（kids margin-left = 0）',
    async run({ page }) {
      const got = await page.evaluate(depths => depths.map(d => {
        const pick = sel => {
          const el = document.querySelector(sel)
          return el ? parseFloat(getComputedStyle(el).paddingLeft) : null
        }
        const kids = document.querySelector('.db-tree-folder-row[data-tree-depth="' + d + '"] > .db-tree-folder > .db-tree-kids')
        return {
          d,
          folder: pick('.db-tree-folder-row[data-tree-depth="' + d + '"] > .db-tree-folder > .db-tree-row'),
          conn: pick('.db-tree-conn-row[data-tree-depth="' + d + '"] > .db-tree-conn > .db-tree-row'),
          kidsMargin: kids ? parseFloat(getComputedStyle(kids).marginLeft) : 0,
        }
      }), [0, 1, 2, 3])
      const pass = got.every(m => m.folder === m.conn && m.kidsMargin === 0) && got[0].conn === 8
      return ok(pass, got, { folderEqualsConn: true, kidsMargin: 0, rootPad: 8 })
    },
  },
  {
    id: 'L5 连接线存在',
    dimension: 'layout',
    statement: '每个展开子树的直接子项 ::before 都存在（content ≠ none），不再是零条线',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const kids = [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-kids')]
        const items = kids.flatMap(k => [...k.children].filter(el => el.querySelector('.db-tree-row')))
        return { kids: kids.length, items: items.length, painted: items.filter(painted).length }
      `)
      return ok(got.kids > 0 && got.items > 0 && got.painted === got.items, got, { painted: '= items 且 > 0' })
    },
  },
  {
    id: 'L6 导轨几何',
    dimension: 'layout',
    statement: `导轨宽 ${RAIL.width}px、x = 15 + 14×(父级深度−1)、色按档：浅色 --db-line / 深色 --db-line-strong`,
    async run({ page, theme }) {
      const token = theme === 'dark' ? '--db-line-strong' : '--db-line'
      const got = await page.evaluate(inPage`
        const line = rgba('${token}')
        return [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-kids')].flatMap(k => {
          const level = kidsLevel(k)
          const rows = [...k.children].filter(el => el.querySelector('.db-tree-row'))
          return rows.slice(0, 1).map(el => {
            const s = getComputedStyle(el, '::before')
            // 草稿缺陷修正（判据未改）：容器只有一个子项时，该项同时命中 :last-child 拐角规则，
            // ::before 变成 8px 的 └ 拐角而不是 1px 导轨；这种容器本条的「导轨宽 1」不适用，
            // 拐角几何由 L8 判定，这里标记后剔除。
            return { level, only: rows.length === 1, width: px(s.width), left: px(s.left), color: s.backgroundColor, want: 15 + 14 * (level - 1), line }
          })
        })
      `)
      const rails = got.filter((m) => !m.only)
      const pass = rails.length > 0 && rails.every(m => m.width === RAIL.width && Math.abs(m.left - m.want) <= 0.5 && sameColor(m.color, m.line))
      return ok(pass, rails, { width: RAIL.width, left: '15 + 14×(level-1)', color: token, skippedSingleChild: got.length - rails.length })
    },
  },
  {
    id: 'L7 横臂 7px 落到子级箭头列',
    dimension: 'layout',
    statement: `横臂宽 ${RAIL.arm}px，起点与导轨同 x，终点 = 子行箭头列左缘（导轨 + 7 = 子行 padding-left）`,
    async run({ page }) {
      const got = await page.evaluate(inPage`
        return [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-kids')].flatMap(k => {
          // 草稿缺陷修正：某些 kids 容器没有直接子行（仅嵌套分组），原来的 find 会拿到 undefined
          // 再喂给 getComputedStyle 而抛 TypeError；这里跳过这类容器，判据未改。
          const first = [...k.children].find(el => el.querySelector('.db-tree-row'))
          if (!first) return []
          const rail = px(getComputedStyle(first, '::before').left)
          return [...k.children].filter(el => el.querySelector('.db-tree-row')).map(el => {
            const arm = getComputedStyle(el, '::after')
            const row = el.querySelector('.db-tree-row')
            return {
              level: kidsLevel(k), armLeft: px(arm.left), armWidth: px(arm.width),
              rail,
              childPad: parseFloat(getComputedStyle(row).paddingLeft),
            }
          })
        })
      `)
      const pass = got.length > 0 && got.every(m => m.armWidth === RAIL.arm && m.armLeft === m.rail && m.childPad === m.rail + 7)
      return ok(pass, got.slice(0, 8), { armWidth: RAIL.arm, armLeft: '= rail', childPad: 'rail + 7' })
    },
  },
  {
    id: 'L8 末子项截断',
    dimension: 'layout',
    statement: `同一父级最后一子项竖线止于自身行中线（高 ${RAIL.stop}px）且短于父级子树高度；非末子项铺满自身高度`,
    async run({ page }) {
      const got = await page.evaluate(inPage`
        return [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-kids')].map(k => {
          const items = [...k.children].filter(el => el.querySelector('.db-tree-row'))
          const last = items[items.length - 1]
          const mid = items.slice(0, -1)
          return {
            items: items.length,
            lastHeight: last ? px(getComputedStyle(last, '::before').height) : null,
            lastRadius: last ? getComputedStyle(last, '::before').borderBottomLeftRadius : null,
            kidsHeight: k.getBoundingClientRect().height,
            midFull: mid.every(el => Math.abs(px(getComputedStyle(el, '::before').height) - el.getBoundingClientRect().height) <= 1),
          }
        })
      `)
      // 草稿缺陷修正：px() 只存在于页面上下文，Node 侧解析要自己 parseFloat（判据未改）。
      // 空容器（items 0）没有「末子项」可判，直接剔除，否则 lastHeight=null 会把整条判红。
      const checked = got.filter((m) => m.items > 0)
      const pass = checked.length > 0 && checked.every(m => m.lastHeight === RAIL.stop && m.lastHeight < m.kidsHeight && parseFloat(m.lastRadius) === RAIL.radius && m.midFull)
      return ok(pass, checked, { lastHeight: RAIL.stop, radius: RAIL.radius, midFull: true, skippedEmpty: got.length - checked.length })
    },
  },
  {
    id: 'L9 连接线不参与布局',
    dimension: 'layout',
    statement: '导轨/横臂均为 position:absolute 伪元素，行高与缩进阶梯不因连接线改变',
    async run({ page }) {
      const got = await page.evaluate(inPage`
        const item = [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-kids > *')].find(el => el.querySelector('.db-tree-row'))
        const row = item && item.querySelector('.db-tree-row')
        const depth = item ? Number(item.closest('[data-tree-depth]')?.dataset.treeDepth ?? 0) : null
        const root = document.querySelector('.db-object-tree.db-conn-tree > .db-tree-conn-row > .db-tree-conn > .db-tree-row, .db-object-tree.db-conn-tree > .db-tree-folder-row > .db-tree-folder > .db-tree-row')
        return {
          pos: item ? [getComputedStyle(item, '::before').position, getComputedStyle(item, '::after').position] : [],
          rowHeight: row ? row.getBoundingClientRect().height : null,
          rowPad: row ? parseFloat(getComputedStyle(row).paddingLeft) : null,
          // 草稿取值修正：缩进阶梯与 L2 同口径 = 8 + 14×depth，原公式多算一层（+1）与 L2 自相矛盾。
          wantPad: depth == null ? null : 8 + 14 * depth,
          rootPad: root ? parseFloat(getComputedStyle(root).paddingLeft) : null,
        }
      `)
      const pass = got.pos.length === 2 && got.pos.every(p => p === 'absolute') && Math.abs(got.rowHeight - ROW_TREE) <= 1 && got.rowPad === got.wantPad && got.rootPad === BASE_PAD
      return ok(pass, got, { position: 'absolute', rowHeight: ROW_TREE, rootPad: BASE_PAD })
    },
  },

  {
    id: 'L10 根分组缝 6',
    dimension: 'layout',
    statement: '根级「文件夹组 → 松散连接组」之间有 6px 缝（main-v2 L139 .tree-gap）；模型同层文件夹在连接之前，故仅此一处边界',
    async run({ page }) {
      const got = await page.evaluate(() => {
        const root = document.querySelector('.db-object-tree.db-conn-tree')
        const kids = [...root.children]
        const i = kids.findIndex(el => el.classList.contains('db-tree-conn-row'))
        const prev = i > 0 ? kids[i - 1] : null
        const isBoundary = !!prev && prev.classList.contains('db-tree-folder-row')
        return {
          boundary: isBoundary,
          gap: isBoundary ? parseFloat(getComputedStyle(kids[i]).marginTop) : null,
          rootCount: kids.length,
        }
      })
      return ok(got.boundary && got.gap === 6, got, { boundary: true, gap: 6 })
    },
  },

  // ---------- color 3 ----------
  {
    id: 'C1 图标语法可区分',
    dimension: 'color',
    statement: '含连接的文件夹图标与 schema 分组图标不是同一图形；行内图标 13px（main-v2 L554/L133）',
    async run({ page }) {
      const got = await page.evaluate(() => {
        const folder = document.querySelector('.db-object-tree.db-conn-tree .db-tree-folder > .db-tree-row .db-tree-icon')
        const schema = document.querySelector('.db-object-tree.db-conn-tree .db-tree-kids > .db-tree-branch > .db-tree-row .db-tree-icon')
        const key = el => el ? (el.getAttribute('class') || '') + '|' + [...el.querySelectorAll('path,circle,rect,line,polyline')].map(n => n.tagName).join(',') : null
        return {
          folder: key(folder),
          schema: key(schema),
          iconSize: folder ? folder.getBoundingClientRect().width : null,
        }
      })
      const pass = !!got.folder && !!got.schema && got.folder !== got.schema && Math.abs(got.iconSize - 13) <= 1
      return ok(pass, got, { distinguishable: true, iconSize: 13 })
    },
  },
  {
    id: 'C2 选中底色',
    dimension: 'color',
    statement: '选中行底色 = --db-row-sel，文字 = --db-text，左侧 2px --db-accent 指示条（main-v2 L128）',
    async run({ page }) {
      await page.click(`${TREE} .db-tree-conn-row[data-tree-depth="0"] > .db-tree-conn > .db-tree-row`)
      const got = await page.evaluate(inPage`
        const row = document.querySelector('.db-object-tree.db-conn-tree .db-tree-row.is-selected')
        if (!row) return null
        const s = getComputedStyle(row)
        return { bg: s.backgroundColor, color: s.color, shadow: s.boxShadow, want: rgba('--db-row-sel'), wantText: rgba('--db-text') }
      `)
      const pass = !!got && sameColor(got.bg, got.want) && sameColor(got.color, got.wantText) && got.shadow.includes('inset') && got.shadow.includes('2px')
      return ok(pass, got, { bg: '--db-row-sel', color: '--db-text', shadow: 'inset 2px 0 0 --db-accent' })
    },
  },
  {
    id: 'C3 悬停底色',
    dimension: 'color',
    statement: '悬停行底色 = --db-hover（main-v2 L127）',
    async run({ page }) {
      await page.hover(`${TREE} .db-tree-folder-row[data-tree-depth="0"] > .db-tree-folder > .db-tree-row`)
      const got = await page.evaluate(inPage`
        const row = document.querySelector('.db-object-tree.db-conn-tree .db-tree-folder > .db-tree-row:hover')
        return row ? { bg: getComputedStyle(row).backgroundColor, want: rgba('--db-hover') } : null
      `)
      return ok(!!got && sameColor(got.bg, got.want), got, { bg: '--db-hover' })
    },
  },

  // ---------- function 4 ----------
  {
    id: 'F1 展开/折叠 aria-expanded',
    dimension: 'function',
    statement: '点箭头后 aria-expanded 与子树存在性同步翻转，且不触发本行选中',
    async run({ page }) {
      // 草稿缺陷修正：原来用文档级 querySelector 找「任意文件夹的 kids」，树里还有其它已展开的
      // 文件夹，折叠 depth0 后仍能匹配到，翻转判据永远不成立。这里锁定被折叠的那个文件夹自身。
      const probe = () => page.evaluate(() => {
        const folder = document.querySelector('.db-object-tree.db-conn-tree .db-tree-folder-row[data-tree-depth="0"] > .db-tree-folder')
        const tw = folder && folder.querySelector('.db-tree-row .db-tree-twist')
        return tw ? { expanded: tw.getAttribute('aria-expanded'), kids: !!folder.querySelector('.db-tree-kids') } : null
      })
      const before = await probe()
      await page.click(`${TREE} .db-tree-folder-row[data-tree-depth="0"] > .db-tree-folder > .db-tree-row .db-tree-twist`)
      const after = await probe()
      return ok(!!before && !!after && before.expanded !== after.expanded && before.kids !== after.kids, { before, after }, { 翻转: true })
    },
  },
  {
    id: 'F2 文件夹右键菜单项',
    dimension: 'function',
    statement: '文件夹右键菜单包含 新建子文件夹 / 重命名 / 删除文件夹（不设「刷新」：文件夹没有可刷新的数据，加了就是死按钮）',
    async run({ page }) {
      await page.click(`${TREE} .db-tree-folder-row[data-tree-depth="0"] > .db-tree-folder > .db-tree-row`, { button: 'right' })
      await page.waitForSelector('[role=menu]')
      const items = await page.evaluate(() => [...document.querySelectorAll('[role=menu] [role=menuitem]')].map(el => el.textContent.trim()))
      const need = ['新建子文件夹', '重命名', '删除文件夹']
      return ok(need.every(n => items.some(t => t.includes(n))), items, need)
    },
  },
  {
    id: 'F3 拖拽落到文件夹子级',
    dimension: 'function',
    statement: '把连接拖到文件夹行上，落点父级 = 该文件夹，完成后连接位于其子级（depth + 1）',
    async run({ page }) {
      const kidsBefore = await page.evaluate(() => document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-kids').length)
      const moved = await page.evaluate(() => {
        const src = document.querySelector('.db-tree-conn-row[data-tree-depth="0"]')
        const dst = document.querySelector('.db-tree-folder-row[data-tree-depth="0"]')
        if (!src || !dst) return null
        const name = src.querySelector('.db-tree-label')?.textContent
        const box = dst.querySelector('.db-tree-row').getBoundingClientRect()
        const fire = (el, type, x, y) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse' }))
        const s = src.querySelector('.db-tree-row').getBoundingClientRect()
        fire(src.querySelector('.db-tree-row'), 'pointerdown', s.left + 12, s.top + s.height / 2)
        fire(document, 'pointermove', box.left + 40, box.top + box.height / 2)
        fire(document, 'pointerup', box.left + 40, box.top + box.height / 2)
        return { name }
      })
      await page.waitForTimeout(400)
      const depth = await page.evaluate(name => {
        const label = [...document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-conn-row .db-tree-label')].find(el => el.textContent.trim() === name)
        const row = label?.closest('.db-tree-conn-row')
        return row ? Number(row.dataset.treeDepth) : null
      }, moved && moved.name)
      return ok(depth != null && depth >= 1, { moved: moved && moved.name, depth, kidsBefore }, { depth: '≥ 1' })
    },
  },
  {
    id: 'F4 重命名后排序稳定',
    dimension: 'function',
    statement: '文件夹重命名后兄弟顺序不变，只改文字',
    async run({ page }) {
      const order = () => page.evaluate(() => [...document.querySelectorAll('.db-object-tree.db-conn-tree > .db-tree-folder-row .db-tree-label')].map(el => el.textContent.trim()))
      const before = await order()
      await page.click(`${TREE} .db-tree-folder-row[data-tree-depth="0"] > .db-tree-folder > .db-tree-row`, { button: 'right' })
      await page.getByRole('menuitem', { name: '重命名' }).click()
      const input = page.getByRole('dialog').getByRole('textbox')
      await input.fill('验收重命名')
      await page.getByRole('dialog').getByRole('button', { name: '保存' }).click()
      await page.waitForTimeout(300)
      const after = await order()
      const pass = after.length === before.length && after[0] === '验收重命名' && after.slice(1).join('|') === before.slice(1).join('|')
      return ok(pass, { before, after }, { 首项改名其余顺序不变: true })
    },
  },

  // ---------- interaction 4 ----------
  {
    id: 'I1 点箭头不选中',
    dimension: 'interaction',
    statement: '点折叠箭头只折叠，不改变当前选中行',
    async run({ page }) {
      const pick = () => page.evaluate(() => document.querySelector('.db-object-tree.db-conn-tree .db-tree-row.is-selected')?.textContent.trim() ?? null)
      const before = await pick()
      const twist = `${TREE} .db-tree-folder-row[data-tree-depth="0"] > .db-tree-folder > .db-tree-row .db-tree-twist`
      await page.click(twist)
      // 选中行可能就在被折叠的子树上，折叠后它不在 DOM 里，直接 null 会把「子树被藏起来」
      // 误判成「选中被改掉」。折叠再展开复原，比较的才是选中本身是否被箭头点击改动。
      await page.click(twist)
      const after = await pick()
      return ok(before === after, { before, after }, { 选中不变: true })
    },
  },
  {
    id: 'I2 双击连接打开工作台',
    dimension: 'interaction',
    statement: '双击连接行后工作台新增对应连接的页签',
    async run({ page }) {
      const tabsBefore = await page.evaluate(() => document.querySelectorAll('[role=tab]').length)
      const name = await page.evaluate(() => document.querySelector('.db-tree-conn-row .db-tree-label').textContent.trim())
      await page.dblclick('.db-object-tree.db-conn-tree .db-tree-conn-row .db-tree-row')
      await page.waitForTimeout(600)
      const got = await page.evaluate(() => ({ tabs: document.querySelectorAll('[role=tab]').length, labels: [...document.querySelectorAll('[role=tab]')].map(el => el.textContent.trim()) }))
      return ok(got.tabs > tabsBefore && got.labels.some(t => t.includes(name)), { tabsBefore, ...got }, { 页签数增加且标题含连接名: true })
    },
  },
  {
    id: 'I3 Esc 关闭右键菜单',
    dimension: 'interaction',
    statement: '右键打开菜单后按 Esc，菜单消失且焦点回到触发元素',
    async run({ page }) {
      await page.click(`${TREE} .db-tree-folder-row[data-tree-depth="0"] > .db-tree-folder > .db-tree-row`, { button: 'right' })
      await page.waitForSelector('[role=menu]')
      await page.keyboard.press('Escape')
      await page.waitForTimeout(200)
      const got = await page.evaluate(() => ({
        menu: !!document.querySelector('[role=menu]'),
        focusInTree: !!document.activeElement?.closest('.db-object-tree.db-conn-tree'),
      }))
      return ok(!got.menu && got.focusInTree, got, { menu: false, focusInTree: true })
    },
  },
  {
    id: 'I4 折叠后子行与连接线一起消失',
    dimension: 'interaction',
    statement: '折叠文件夹后其 kids 容器与内部连接线伪元素全部消失，不残留孤立导轨',
    async run({ page }) {
      const before = await page.evaluate(() => document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-kids').length)
      await page.click(`${TREE} .db-tree-folder-row[data-tree-depth="0"] > .db-tree-folder > .db-tree-row .db-tree-twist`)
      await page.waitForTimeout(200)
      const after = await page.evaluate(() => document.querySelectorAll('.db-object-tree.db-conn-tree .db-tree-kids').length)
      return ok(after < before, { before, after }, { after: '< before' })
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
    // 夹具需要：7 层嵌套文件夹（每层 1 个连接）、1 个含 3 个连接的文件夹、1 个空文件夹、
    // 1 个可供拖拽移动的未连接连接项、1 个已连接项（用于双击开工作台）。
    // 三类用例合并成同一棵树（超集），只起一次宿主。
    build: () => createWorkbenchFixture({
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
        fixtureConnection({ id: 'drag-source', name: '待拖拽连接', live: false }),
      ],
    }),
  },
  checks,
}

await runModule(moduleSpec.id, moduleSpec)
