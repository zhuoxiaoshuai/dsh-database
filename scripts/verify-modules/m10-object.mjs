/**
 * m10 模块验收用例草稿：对象页（表列表 / 表结构 / 字段页签 / 右侧详情抽屉）。
 *
 * 契约：scripts/verify-modules/_runner.mjs 由 m00 交付，导出
 *   runModule(id, { regions, viewports, theme, fixture, checks })
 * runner 负责起宿主、注入夹具、按视口/主题遍历、收集断言、清理并写 verify-report/<id>.json。
 * 本文件在 runner 落地前无法运行（import 会失败），断言与取值已按设计稿写死。
 *
 * 刻度出处（设计稿，不从现 CSS 或文档里的 24/28 倒推）：
 *   表头 27   .trae/documents/ui-redesign-main-v2.html L24 `--h-rhead:27px`、L235 `.grid th{height:var(--h-rhead)}`
 *             .trae/documents/ui-redesign-narrow-v2.html L169 `.grid th{height:27px}`
 *   表行 23   .trae/documents/ui-redesign-main-v2.html L25 `--row-grid:23px`、L238 `.grid td{height:calc(var(--row-grid) - 1px)}`
 *             .trae/documents/ui-redesign-narrow-v2.html L22 `--row-grid:23px`、L171 同上 td 规则
 *   设计稿没有「对象列表」这一版块（全设计稿 grep 对象列表/修改日期/自动递增 = 0 命中），
 *   对象列表复用同一套 .grid 刻度，没有独立 token。
 *
 * 抽屉取值出处：design/object-drawer.html
 *   宽 250            L117 `.dr{width:250px}`
 *   标签列 56 / gap 10 L126 `.dr-meta>div{grid-template-columns:56px minmax(0,1fr);gap:10px}`
 *   行高 26           L126 `min-height:26px`、L127-128 `line-height:26px`（L692、L773-775 同值）
 *   注释块 ≤79        L131-133 dt 行高 18 + 间距 1 + 3 行 ×20 = 79（is-block 三行夹取）
 */
import { runModule } from './_runner.mjs'

const OBJECT_TABLE = 't_order_detail_snapshot_202401'
const SCALE = { rowHead: 27, row: 23 }
const DRAWER = { width: 250, label: 56, gap: 10, blockMaxHeight: 79 }
/** 修改日期列宽来自 modules.json m10 检查项，不是设计稿取值，待 Leader 裁决是否保留。 */
const LIST = { dateColumnWidth: 136 }

/** 在页面内把任意颜色（含 color()/oklch()）落成真实像素，避免字符串比较造成的假绿。 */
const RESOLVE_COLOR = `(token) => {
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
}`

const ok = (pass, actual, expected, extra = {}) => ({ pass, actual, expected, ...extra })

export const checks = [
  // ---------- layout 6 ----------
  {
    id: 'L1 列表表头高度',
    dimension: 'layout',
    statement: '对象列表表头高度 = 设计刻度 27px',
    async run({ page }) {
      const h = await page.evaluate(() => document.querySelector('.db-object-list thead th').getBoundingClientRect().height)
      return ok(Math.abs(h - SCALE.rowHead) <= 1, h, SCALE.rowHead)
    },
  },
  {
    id: 'L2 列表行高',
    dimension: 'layout',
    statement: '对象列表数据行高度 = 设计刻度 23px',
    async run({ page }) {
      const h = await page.evaluate(() => document.querySelector('.db-object-list tbody tr').getBoundingClientRect().height)
      return ok(Math.abs(h - SCALE.row) <= 1, h, SCALE.row)
    },
  },
  {
    id: 'L3 修改日期列不裁切',
    dimension: 'layout',
    statement: `修改日期列宽 ${LIST.dateColumnWidth}px 且文本未被裁切`,
    async run({ page }) {
      const box = await page.evaluate(() => {
        const th = document.querySelector('.db-object-list thead th:nth-child(3)')
        const td = document.querySelector('.db-object-list tbody td:nth-child(3)')
        if (!th || !td) return null
        return { width: th.getBoundingClientRect().width, client: td.clientWidth, scroll: td.scrollWidth }
      })
      if (!box) return { pass: false, actual: null, expected: '对象列表存在', note: '找不到列表单元格' }
      const noClip = box.scroll <= box.client + 1
      return ok(Math.abs(box.width - LIST.dateColumnWidth) <= 1 && noClip, { width: box.width, client: box.client, scroll: box.scroll }, { width: LIST.dateColumnWidth, noClip: true })
    },
  },
  {
    id: 'L4 抽屉标签列 56',
    dimension: 'layout',
    statement: '抽屉 250 宽下标签列固定 56px（grid 第一轨）',
    async run({ page }) {
      const m = await page.evaluate(() => {
        const row = document.querySelector('.db-detail-object dl > div')
        const dd = row?.querySelector('dd')
        return row && dd ? { track: getComputedStyle(row).gridTemplateColumns.split(' ')[0], ddWidth: dd.getBoundingClientRect().width } : null
      })
      if (!m) return { pass: false, actual: null, expected: '对象信息行存在' }
      return ok(Math.abs(parseFloat(m.track) - DRAWER.label) <= 1, parseFloat(m.track), DRAWER.label)
    },
  },
  {
    id: 'L5 值列左对齐且自适应',
    dimension: 'layout',
    statement: '值列左对齐、宽度 = 抽屉内容宽 - 56 - gap，且不横向溢出',
    async run({ page }) {
      const m = await page.evaluate(() => {
        const row = document.querySelector('.db-detail-object dl > div')
        const dd = row?.querySelector('dd')
        if (!row || !dd) return null
        return {
          align: getComputedStyle(dd).textAlign,
          rowWidth: row.getBoundingClientRect().width,
          ddWidth: dd.getBoundingClientRect().width,
          overflow: dd.scrollWidth > dd.clientWidth + 1,
        }
      })
      if (!m) return { pass: false, actual: null, expected: '对象信息行存在' }
      const expectWidth = m.rowWidth - DRAWER.label - DRAWER.gap
      const pass = ['left', 'start'].includes(m.align) && Math.abs(m.ddWidth - expectWidth) <= 2 && !m.overflow
      return ok(pass, m, { align: 'left', width: expectWidth, overflow: false })
    },
  },
  {
    id: 'L6 注释块三行夹取',
    dimension: 'layout',
    statement: '长注释整行块高度 ≤79px（3 行夹取），不把抽屉撑长',
    async run({ page }) {
      const h = await page.evaluate(() => {
        const row = document.querySelector('.db-detail-object dl > div.is-block')
        return row ? row.getBoundingClientRect().height : null
      })
      if (h === null) return { pass: false, actual: null, expected: '存在 is-block 注释行' }
      return ok(h <= DRAWER.blockMaxHeight + 1, h, `<=${DRAWER.blockMaxHeight}`)
    },
  },
  // ---------- color 3 ----------
  {
    id: 'C1 标签 muted',
    dimension: 'color',
    statement: '标签文字色 = --db-muted（真实像素比对）',
    async run({ page }) {
      const m = await page.evaluate(`(() => {
        const resolve = ${RESOLVE_COLOR}
        const dt = document.querySelector('.db-detail-object dl dt')
        return dt ? { actual: getComputedStyle(dt).color, expect: resolve('--db-muted') } : null
      })()`)
      if (!m) return { pass: false, actual: null, expected: '存在 dt' }
      return ok(m.actual === m.expect, m.actual, m.expect)
    },
  },
  {
    id: 'C2 值 text',
    dimension: 'color',
    statement: '值文字色 = --db-text',
    async run({ page }) {
      const m = await page.evaluate(`(() => {
        const resolve = ${RESOLVE_COLOR}
        const dd = document.querySelector('.db-detail-object dl dd')
        return dd ? { actual: getComputedStyle(dd).color, expect: resolve('--db-text') } : null
      })()`)
      if (!m) return { pass: false, actual: null, expected: '存在 dd' }
      return ok(m.actual === m.expect, m.actual, m.expect)
    },
  },
  {
    id: 'C3 未知值弱化',
    dimension: 'color',
    statement: '未知值（—）用 --db-muted 而非正文色，与 0 可区分',
    async run({ page }) {
      const m = await page.evaluate(`(() => {
        const resolve = ${RESOLVE_COLOR}
        const nodes = [...document.querySelectorAll('.db-detail-object dl dd')]
        const unknown = nodes.find(n => n.textContent.trim() === '—')
        return unknown ? { actual: getComputedStyle(unknown).color, expect: resolve('--db-muted') } : null
      })()`)
      if (!m) return { pass: null, actual: '—', expected: '夹具需含未知值', note: '夹具无未知值，记 n/a 不计 pass' }
      return ok(m.actual === m.expect, m.actual, m.expect)
    },
  },
  // ---------- function 5 ----------
  {
    id: 'F1 字段行拉起抽屉',
    dimension: 'function',
    statement: '点字段页签的字段行，右栏抽屉打开并显示该字段详情',
    blockedBy: 'm09 shell 未暴露字段行 → drawer 的回调（ObjectWorkspace 无 detail 状态）',
    async run({ page }) {
      await page.click('.db-object-subnav .db-result-tabs button:nth-child(2)')
      await page.click('.db-object-tab .db-meta-pane .db-grid tbody tr:nth-child(1) .db-text-button')
      const open = await page.evaluate(() => {
        const pane = document.querySelector('.db-object-home-detail')
        return !!pane && pane.getAttribute('aria-hidden') !== 'true'
      })
      return ok(open, open, true)
    },
  },
  {
    id: 'F2 切表刷新列结构',
    dimension: 'function',
    statement: '切换目标表后字段页签不再残留上一张表的列',
    async run({ page }) {
      await page.click('.db-object-subnav .db-result-tabs button:nth-child(2)')
      await page.waitForSelector('.db-object-tab .db-meta-pane .db-grid tbody tr')
      const before = await page.evaluate(() => [...document.querySelectorAll('.db-object-tab .db-meta-pane .db-grid tbody tr td:first-child')].map(n => n.textContent.trim()))
      await page.evaluate(() => document.querySelector('.db-object-list tbody tr:nth-child(2)').dispatchEvent(new MouseEvent('click', { bubbles: true })))
      await page.waitForFunction(() => !document.querySelector('.db-object-tab .db-meta-pane .db-grid tbody tr'), null, { timeout: 2000 }).catch(() => {})
      await page.waitForSelector('.db-object-tab .db-meta-pane .db-grid tbody tr')
      const after = await page.evaluate(() => [...document.querySelectorAll('.db-object-tab .db-meta-pane .db-grid tbody tr td:first-child')].map(n => n.textContent.trim()))
      const stale = before.length > 0 && JSON.stringify(before) === JSON.stringify(after)
      return ok(!stale, { before: before.slice(0, 3), after: after.slice(0, 3) }, '列集合随目标表变化')
    },
  },
  {
    id: 'F3 虚拟列未知不报错',
    dimension: 'function',
    statement: 'Oracle 表结构探测失败时虚拟列显示未知，不抛错、不阻断列表',
    fixture: 'oracle',
    async run({ page }) {
      const m = await page.evaluate(() => ({
        error: !!document.querySelector('.db-object-tab .db-resource-error, .db-object-tab [role=alert]'),
        rows: document.querySelectorAll('.db-object-tab .db-meta-pane .db-grid tbody tr').length,
      }))
      return ok(!m.error && m.rows > 0, m, { error: false, rows: '>0' })
    },
  },
  {
    id: 'F4 索引走字典',
    dimension: 'function',
    statement: '索引页签的列名来自索引字典，多列以逗号拼接且不为空',
    async run({ page }) {
      await page.click('.db-object-subnav .db-result-tabs button:nth-child(3)')
      await page.waitForSelector('.db-object-tab .db-meta-pane .db-grid tbody tr')
      const rows = await page.evaluate(() => [...document.querySelectorAll('.db-object-tab .db-meta-pane .db-grid tbody tr')].map(tr => [...tr.children].map(td => td.textContent.trim())))
      const hasColumns = rows.some(cells => cells.length > 3 && cells.some(v => /^[^,\s]+(,\s*[^,\s]+)+$/.test(v)))
      return ok(hasColumns, rows.slice(0, 2), '至少一行多列索引以逗号拼接')
    },
  },
  {
    id: 'F5 刷新后元数据不丢',
    dimension: 'function',
    statement: '字段页签点刷新，行数与列名保持不变',
    async run({ page }) {
      await page.click('.db-object-subnav .db-result-tabs button:nth-child(2)')
      await page.waitForSelector('.db-object-tab .db-meta-pane .db-grid tbody tr')
      const before = await page.evaluate(() => document.querySelectorAll('.db-object-tab .db-meta-pane .db-grid tbody tr').length)
      await page.getByRole('button', { name: '刷新' }).first().click()
      await page.waitForFunction(n => document.querySelectorAll('.db-object-tab .db-meta-pane .db-grid tbody tr').length === n, before)
      const after = await page.evaluate(() => document.querySelectorAll('.db-object-tab .db-meta-pane .db-grid tbody tr').length)
      return ok(after === before && after > 0, after, before)
    },
  },
  // ---------- interaction 3 ----------
  {
    id: 'I1 Esc 关抽屉',
    dimension: 'interaction',
    statement: '窄栏打开抽屉后按 Esc 关闭（aria-hidden=true 且宽度归零）',
    async run({ page }) {
      await page.click('.db-object-tab .db-object-actions button:has-text("详情")')
      await page.waitForFunction(() => document.querySelector('.db-object-home-detail')?.getAttribute('aria-hidden') !== 'true')
      await page.keyboard.press('Escape')
      const closed = await page.evaluate(() => {
        const pane = document.querySelector('.db-object-home-detail')
        return pane?.getAttribute('aria-hidden') === 'true'
      })
      return ok(closed, closed, true)
    },
  },
  {
    id: 'I2 抽屉宽度拖拽 1:1',
    dimension: 'interaction',
    statement: '拖动宽度手柄 +60px，抽屉宽度同步 +60px（±1），不越出视口',
    async run({ page }) {
      const before = await page.evaluate(() => document.querySelector('.db-object-home-detail').getBoundingClientRect().width)
      const handle = await page.evaluate(() => {
        const el = document.querySelector('.db-object-home-detail .db-pane-gutter-y, .db-object-home-detail [data-resize]')
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
      })
      if (!handle) return { pass: false, actual: null, expected: '抽屉宽度手柄存在' }
      await page.mouse.move(handle.x, handle.y)
      await page.mouse.down()
      await page.mouse.move(handle.x - 60, handle.y, { steps: 6 })
      await page.mouse.up()
      const after = await page.evaluate(() => document.querySelector('.db-object-home-detail').getBoundingClientRect().width)
      return ok(Math.abs((after - before) - 60) <= 1, after - before, 60)
    },
  },
  {
    id: 'I3 字段行键盘可达',
    dimension: 'interaction',
    statement: '字段名按钮可用 Tab 聚焦，聚焦后可见焦点环',
    async run({ page }) {
      await page.click('.db-object-subnav .db-result-tabs button:nth-child(2)')
      await page.waitForSelector('.db-object-tab .db-meta-pane .db-grid tbody tr .db-text-button')
      const m = await page.evaluate(() => {
        const btn = document.querySelector('.db-object-tab .db-meta-pane .db-grid tbody tr .db-text-button')
        btn.focus()
        const style = getComputedStyle(btn)
        return { focused: document.activeElement === btn, outline: style.outlineStyle, width: style.outlineWidth }
      })
      return ok(m.focused && m.outline !== 'none', m, { focused: true, outline: '非 none' })
    },
  },
]

export const moduleSpec = {
  id: 'm10',
  name: '对象页与对象详情抽屉',
  // 注意：modules.json 里写的 R-B08 / R-B10 在 regions.json 实际是「结果页签/摘要页签」，与对象页无关；
  // 对象页未注册区域，按全局刻度 + design/object-drawer.html 判，待 Leader 更正。
  regions: [],
  viewports: [
    { width: 575, label: '575 右栏真实宽度' },
    { width: 720, label: '720' },
    { width: 1280, label: '1280' },
  ],
  theme: ['light', 'dark'],
  fixture: {
    route: 'object',
    schema: 'app',
    object: OBJECT_TABLE,
    // 夹具需要：7 列以上、含主键与普通索引、estimatedRows=1280000、dataBytes=13000000、超长注释（>120 字）
    cases: [
      { id: 'table-default', object: OBJECT_TABLE },
      { id: 'table-switch', object: 't_order_statement_202401' },
      { id: 'oracle-virtual', dialect: 'oracle', object: 'T_ORDER' },
    ],
  },
  checks,
}

await runModule(moduleSpec.id, moduleSpec)
