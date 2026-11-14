/**
 * 第五闸门 UI-G1–G4 的可执行入口（区域级：存在性 / 几何 / 行为）。
 *
 * - 区域与时序断言全部来自 `.trae/documents/ui-verification/regions.json`；
 * - 只对 `geometry.scope === "auto"` 的区域做机器判定，其余 output 为 n/a 并写明原因；
 * - LA-02（toast × 固定条 / 网格列头·滚动条）作为固定回归用例，按 D8 裁决判定，禁止改成 skip；
 * - 有任一 fail 时进程退出码为 1，无人工干预。
 *
 * 运行：npm run test:ui-gate
 */
import { launchBrowser } from './lib/browser.mjs'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { applyProbeSabotage, prepareProbeSabotage } from './lib/probe-sabotage.mjs'
import { ACTIVATE_FAILURE_TEXT, formatOcclusion, overlapArea, summarizeOcclusion, TOAST_BOTTOM_OFFSET, TOAST_BOTTOM_TOLERANCE_PX, TOAST_FIXED_TARGETS, TOAST_GRID_TARGET, OCCLUSION_TOLERANCE_PX2 } from './lib/acceptance-shared.mjs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const REGIONS_FILE = '.trae/documents/ui-verification/regions.json'
const outdir = resolve('artifacts/ui/ui-gate')
const SQL_TEXT = 'SELECT order_id, customer, amount, status, created_at, channel, note, payload FROM business.records LIMIT 20'
/** 反向验证注入项（不设时为正常闸门运行）。 */
const SABOTAGE = process.env.UI_GATE_SABOTAGE || ''
/** 反向验证提速：只跑指定 id（逗号分隔）。未设置时照常跑全量。 */
const ONLY = (process.env.UI_GATE_ONLY || '').split(',').map(id => id.trim()).filter(Boolean)
const onlyMatch = id => !ONLY.length || ONLY.includes(id)

await mkdir(outdir, { recursive: true })
const doc = JSON.parse(await readFile(REGIONS_FILE, 'utf8'))
const autoRegions = doc.regions.filter(region => region.geometry && region.geometry.scope === 'auto')
const otherRegions = doc.regions.filter(region => !region.geometry || region.geometry.scope !== 'auto')

const sourceCss = await readFile('src/client/theme.css', 'utf8')
  + (await readFile('src/client/style.css', 'utf8')).replace("@import './theme.css';", '')

await build({
  stdin: {
    resolveDir: resolve('.'),
    sourcefile: 'ui-region-gate-fixture.tsx',
    loader: 'tsx',
    contents: `
      import React from 'react'
      import { createRoot } from 'react-dom/client'
      import { DatabaseWorkspace } from './src/client/workspace/shell/database-workspace.tsx'
      import { setWorkbenchTheme } from './src/client/workspace/parts/theme/workbench-theme.ts'

      const SOURCE_CSS = ${JSON.stringify(sourceCss)}
      const SQL_TEXT = ${JSON.stringify(SQL_TEXT)}
      const ACTIVATE_FAILURE_TEXT = ${JSON.stringify(ACTIVATE_FAILURE_TEXT)}
      const connection = { id: 'fixture-mysql', generation: 'g1', name: 'MySQL · local', dialect: 'mysql', environment: 'sit', database: 'business', version: '8.4', live: true, health: 'ready', workbench: { schema: 'business', queryTabs: [{ id: 'query', name: '查询 1', sql: SQL_TEXT }], activeTabId: 'query' } }
      const columns = ['order_id', 'customer', 'amount', 'status', 'created_at', 'channel', 'note', 'payload']
      const statuses = ['待支付', '已支付', '已发货', '已完成']
      const rows = Array.from({ length: 20 }, (_, i) => [
        String(10001 + i),
        ['林一', '陈二', '赵三', '钱四', '孙五'][i % 5],
        (99.5 + i * 37.25).toFixed(2),
        statuses[i % 4],
        '2026-11-' + String((i % 28) + 1).padStart(2, '0') + ' 09:' + String(i % 60).padStart(2, '0') + ':00',
        i % 2 ? 'web' : 'app',
        '正常备注',
        JSON.stringify({ orderId: 10001 + i }),
      ])
      const result = { columns, rows, truncated: false, elapsedMs: 23 }
      const bridge = {
        mode: 'host', conversationId: 'whole-page', connections: [connection], tables: () => [],
        execute: async () => { window.__executeCalls = (window.__executeCalls || 0) + 1; return result },
        executeManual: async () => { window.__executeCalls = (window.__executeCalls || 0) + 1; return result },
        listWorkspace: async () => ({ connections: [connection], folders: [], lastActiveId: connection.id, passwordStorage: true, revision: 1 }),
        templates: async () => ({ items: [] }),
        activate: async () => { if (window.__rejectActivate) throw new Error(ACTIVATE_FAILURE_TEXT) },
        catalog: async (_connection, input) => {
          if (input.kind === 'schemas') return { items: [{ name: 'business' }], more: false, collectedAt: '', source: 'live' }
          if (input.kind === 'tables') return { items: [{ name: 'records', type: 'BASE TABLE' }, { name: 'payments', type: 'BASE TABLE' }], more: false, collectedAt: '', source: 'live' }
          if (input.kind === 'table') return {
            columns: columns.map(name => ({ name, type: name === 'amount' ? 'DECIMAL(20,4)' : 'VARCHAR(80)', comment: 'fixture column' })),
            primaryKeys: ['order_id'],
            indexes: { status: 'actual', values: [{ name: 'PRIMARY', unique: true, type: 'BTREE', columns: ['order_id'] }] },
            constraints: { status: 'actual', values: [] },
            collectedAt: '', source: 'live',
          }
          return { items: [], more: false, collectedAt: '', source: 'live' }
        },
        browse: async () => ({ ...result, generatedSql: SQL_TEXT, warning: '' }),
        maintenance: async (_connection, input) => {
          // capability / enable 两种入参形状不同：capability 返回可编辑描述，enable 必须回 {enabled}，
          // 否则维护开关点完不翻转，行内编辑永远打不开（会把「夹具形状错」误报成产品缺陷）。
          if (input && input.kind === 'enable') return { enabled: Boolean(input.enabled) }
          if (input && input.kind === 'capability') {
            // 不可维护态：用来验证 aria-disabled=true、title 原因可读、点击仍给出原因。
            if (window.__blockMaintenance) return {
              id: 'fixture-blocked', source: 'query', canEnable: false, canInsert: false, canUpdate: false, canDelete: false,
              primaryKeys: [], resultPrimaryKeys: [], identityColumns: [],
              reason: '结果不含主键，无法定位要修改的行。',
              columns: columns.map(name => ({ resultColumn: name, sourceColumn: name, editable: false })),
            }
            return {
              id: 'fixture-capability', source: 'query', canEnable: true, canInsert: true, canUpdate: true, canDelete: true,
              primaryKeys: ['order_id'], resultPrimaryKeys: ['order_id'], identityColumns: [], reason: '',
              columns: columns.map(name => ({ resultColumn: name, sourceColumn: name, editable: name !== 'order_id' })),
            }
          }
          return {
            source: 'table', canEnable: true, canInsert: true, canUpdate: true, canDelete: true,
            primaryKeys: ['order_id'], resultPrimaryKeys: ['order_id'], identityColumns: [],
            columns: columns.map(name => ({ resultColumn: name, sourceColumn: name, editable: name !== 'order_id' })),
          }
        },
      }

      let sourceStyle
      function applySourceCss() {
        if (!sourceStyle || !sourceStyle.isConnected) {
          sourceStyle = document.createElement('style')
          sourceStyle.dataset.uiRegionGateSourceCss = ''
          sourceStyle.textContent = SOURCE_CSS
        }
        document.head.appendChild(sourceStyle)
      }

      const container = document.getElementById('app')
      const root = createRoot(container)
      root.render(React.createElement(DatabaseWorkspace, { conversationId: 'whole-page', bridge }))
      requestAnimationFrame(() => requestAnimationFrame(applySourceCss))

      window.fixture = {
        setTheme: mode => setWorkbenchTheme({ paletteId: 'mist-green', mode }),
        installSourceCss: applySourceCss,
        setRejectActivate: value => { window.__rejectActivate = value },
      }
      window.__step = 'boot'
    `,
  },
  bundle: true,
  format: 'esm',
  outdir,
  entryNames: 'fixture',
  assetNames: 'fixture',
})
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
page.setDefaultTimeout(10000)
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))
page.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text()) })

async function settled() {
  await page.evaluate(() => window.fixture.installSourceCss())
  await page.waitForTimeout(120)
}

/** 单条断言求值。 */
async function evaluateAssert(locator, assertion) {
  if (assertion.type === 'present') return { pass: await locator.count() > 0, detail: '存在性' }
  if (assertion.type === 'rect') {
    const box = await locator.boundingBox()
    if (!box) return { pass: false, detail: '无 boundingBox' }
    const value = assertion.axis === 'width' ? box.width : assertion.axis === 'height' ? box.height : assertion.axis === 'x' ? box.x : box.y
    const pass = value >= assertion.min && value <= assertion.max
    return { pass, detail: `${assertion.axis}=${value.toFixed(1)} ∈ [${assertion.min}, ${assertion.max}]` }
  }
  if (assertion.type === 'text') {
    const text = (await locator.innerText().catch(() => '')) || ''
    return { pass: text.includes(assertion.contains), detail: `text="${text.trim().slice(0, 40)}"` }
  }
  if (assertion.type === 'computed') {
    const value = await locator.evaluate((node, property) => getComputedStyle(node)[property], assertion.property)
    // 数值属性（fontSize 等）允许区间判据：设计值与可读性下限冲突时保留「偏差已登记」，不静默放宽。
    if (typeof assertion.min === 'number' || typeof assertion.max === 'number') {
      const numeric = Number.parseFloat(value)
      const min = assertion.min ?? Number.NEGATIVE_INFINITY
      const max = assertion.max ?? Number.POSITIVE_INFINITY
      const pass = Number.isFinite(numeric) && numeric >= min && numeric <= max
      const delta = Number.isFinite(numeric) && typeof assertion.design === 'number' ? numeric - assertion.design : null
      const design = delta === null ? '' : `；设计 ${assertion.design}，Δ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}（偏差已登记）`
      return { pass, detail: `${assertion.property}=${value} ∈ [${min}, ${max}]${design}` }
    }
    return { pass: value === assertion.equals, detail: `${assertion.property}=${value}` }
  }
  if (assertion.type === 'pseudo') {
    // ::before/::after 没有 DOM 节点，只能读伪元素计算样式（gutter 握把 26×2 这类纯 CSS 图形）。
    const pseudo = assertion.pseudo || '::before'
    const property = assertion.property || 'width'
    const value = await locator.evaluate((node, config) => {
      const style = getComputedStyle(node, config.pseudo)
      return Number.parseFloat(style[config.property])
    }, { pseudo, property }).catch(() => null)
    if (value === null || !Number.isFinite(value)) return { pass: false, detail: `${pseudo} ${property} 不可读` }
    const pass = value >= assertion.min && value <= assertion.max
    return { pass, detail: `${pseudo} ${property}=${value.toFixed(1)} ∈ [${assertion.min}, ${assertion.max}]` }
  }
  if (assertion.type === 'clientWidth') {
    // 内容列宽：外框含拖拽缝/滚动槽/边框，不能拿外框比设计的内容列（见 08 §2.2）。
    const target = assertion.selector ? locator.locator(assertion.selector).first() : locator
    const value = await target.evaluate(node => node.clientWidth).catch(() => null)
    if (value === null) return { pass: false, detail: `未找到 ${assertion.selector || '自身'}（clientWidth 不可读）` }
    const pass = value >= assertion.min && value <= assertion.max
    return { pass, detail: `${assertion.selector || '自身'} clientWidth=${value} ∈ [${assertion.min}, ${assertion.max}]` }
  }
  if (assertion.type === 'rightEdge') {
    // 只认 :visible 的那一份，且必须贴住视口右缘（不能只看「没越界」）。
    const box = await locator.boundingBox()
    if (!box) return { pass: false, detail: '无 boundingBox' }
    const viewport = page.viewportSize()
    const right = box.x + box.width
    const tolerance = assertion.tolerancePx ?? 1
    const pass = Math.abs(right - viewport.width) <= tolerance
    return { pass, detail: `right=${right.toFixed(1)} viewport=${viewport.width} Δ=${(right - viewport.width).toFixed(1)}` }
  }
  if (assertion.type === 'withinViewport') {
    const box = await locator.boundingBox()
    if (!box) return { pass: false, detail: '无 boundingBox' }
    const viewport = page.viewportSize()
    const pass = box.x >= -0.5 && box.y >= -0.5 && box.x + box.width <= viewport.width + 0.5 && box.y + box.height <= viewport.height + 0.5
    return { pass, detail: `right=${(box.x + box.width).toFixed(1)} viewport=${viewport.width}` }
  }
  if (assertion.type === 'childWhitelist') {
    // 白名单式结构断言：容器只允许出现清单内的直接子块，清单外的块直接判红。
    // 用于「结果头多出一条不该有的空白栏」这类「只断言指定元素、不断言有没有多出东西」的缺口。
    // 清单必须来自设计稿/取证，不允许凭猜测填（见 07 §7.3）。
    const info = await locator.evaluate((node, config) => {
      const visible = [...node.children].filter(child => {
        const rect = child.getBoundingClientRect()
        const style = getComputedStyle(child)
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
      })
      const describe = child => `${child.tagName.toLowerCase()}${child.className ? '.' + String(child.className).trim().split(/\s+/).join('.') : ''}`
      const extras = visible.filter(child => !config.allowed.some(selector => child.matches(selector))).map(describe)
      return { total: visible.length, extras, blocks: visible.map(describe) }
    }, { allowed: assertion.allowed || [] })
    const pass = info.extras.length === 0
    return {
      pass,
      detail: `${pass ? '子块全部在清单内' : `清单外子块 ${info.extras.length} 个：${info.extras.join(' / ')}`}（共 ${info.total} 块：${info.blocks.join(' / ') || '无'}）`,
    }
  }
  if (assertion.type === 'gap') {
    // 中间区域宽度：取两个锚点块之间的水平空隙，用于「结果头中间多出一条空白栏」。
    if (!Array.isArray(assertion.between) || assertion.between.length !== 2) {
      return { pass: false, detail: 'gap 断言缺少 between: [左锚点, 右锚点]' }
    }
    const measured = await locator.evaluate((node, between) => {
      const left = node.querySelector(between[0])
      const right = node.querySelector(between[1])
      if (!left || !right) return null
      const a = left.getBoundingClientRect()
      const b = right.getBoundingClientRect()
      return { width: b.left - a.right }
    }, assertion.between).catch(() => null)
    if (!measured) return { pass: false, detail: `未找到锚点 ${assertion.between.join(' → ')}` }
    const pass = measured.width >= assertion.min && measured.width <= assertion.max
    return { pass, detail: `中间宽度=${measured.width.toFixed(1)} ∈ [${assertion.min}, ${assertion.max}]` }
  }
  if (assertion.type === 'absent') {
    // 设计要求「不该有」的块：命中数必须为 0（例如分栏缝合线里不允许出现按钮）。
    const target = assertion.selector ? locator.locator(assertion.selector) : locator
    const count = await target.count()
    return { pass: count === 0, detail: `命中 ${count} 个（期望 0）` }
  }
  if (assertion.type === 'edgeGap') {
    // 元素右缘到容器右缘的距离，用于「纯文本贴右」；edge 只支持 right。
    const gap = await locator.evaluate((node, containerSelector) => {
      const container = node.closest(containerSelector)
      if (!container) return null
      return container.getBoundingClientRect().right - node.getBoundingClientRect().right
    }, assertion.container).catch(() => null)
    if (gap === null) return { pass: false, detail: `未找到容器 ${assertion.container}` }
    const pass = gap >= assertion.min && gap <= assertion.max
    return { pass, detail: `距右缘=${gap.toFixed(1)} ∈ [${assertion.min}, ${assertion.max}]` }
  }
  if (assertion.type === 'attribute') {
    // 读取属性并断言（aria-disabled 等）；nonEmpty 用于 title 这类「原因必须可读」。
    const value = await locator.getAttribute(assertion.name).catch(() => null)
    const pass = assertion.nonEmpty ? !!value && value.trim() !== '' : value === assertion.equals
    return { pass, detail: `${assertion.name}=${JSON.stringify(value)}` }
  }
  if (assertion.type === 'countMatch') {
    // 命中计数分母必须等于命中格数量（交叉校验，防分母写死成常量）。
    const info = await page.evaluate(config => {
      const text = (document.querySelector(config.countSelector)?.textContent || '').trim()
      return { text, denominator: Number(text.split('/')[1]), cells: document.querySelectorAll(config.matchSelector).length }
    }, { countSelector: assertion.countSelector, matchSelector: assertion.matchSelector }).catch(() => null)
    if (!info) return { pass: false, detail: '计数或命中格不可读' }
    const pass = Number.isFinite(info.denominator) && info.denominator === info.cells
    return { pass, detail: `计数=${info.text || '空'} 分母=${info.denominator} 命中格=${info.cells}` }
  }
  return { pass: false, detail: '未知断言类型 ' + assertion.type }
}

/** 行为探针：全部使用真实按键/输入/点击。 */
const PROBES = {
  async ctrlF() {
    await page.locator('.db-query-result-grid tbody td').first().click()
    await page.keyboard.press('Control+f')
    const focused = await page.locator('.db-grid-search-input').evaluate(node => node === document.activeElement)
    return { pass: focused, detail: focused ? 'Ctrl+F 后焦点进入查找框' : 'Ctrl+F 后焦点未进入查找框' }
  },
  async searchTyping() {
    const input = page.locator('.db-grid-search-input').first()
    if (!(await input.count())) return { pass: false, detail: '查找框不存在（前置未打开）' }
    await input.click()
    await input.fill('')
    await page.keyboard.type('1000')
    const typed = await input.inputValue()
    for (let index = 0; index < 4; index++) await page.keyboard.press('Backspace')
    const cleared = await input.inputValue()
    await input.fill('10')
    await page.waitForTimeout(300)
    const count = (await page.locator('.db-grid-search-count').first().innerText().catch(() => '')).trim()
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
    // Esc = 清空 + 关闭（整条卸载）+ 回焦网格：关闭后不再读 inputValue，避免等待已卸载节点超时。
    const barGone = await page.locator('.db-grid-search').count() === 0
    const focusOnGrid = await page.evaluate(() => !!document.activeElement?.closest('.db-grid-scroll'))
    const pass = typed === '1000' && cleared === '' && barGone && focusOnGrid && count !== '' && count !== '0/0'
    return { pass, detail: `输入=${typed} 退格后="${cleared}" 计数=${count} Esc后条=${barGone ? '已卸载' : '仍在'} 焦点回网格=${focusOnGrid}` }
  },
  async editCell() {
    // 维护开关点击可能被同帧重渲染吞掉：重试到文案变成「关闭维护」为止，再双击可编辑单元格。
    const toggle = page.locator('button:has-text("维护")').first()
    if (!await toggle.count()) return { pass: false, detail: '未找到「开启维护」入口' }
    let label = ''
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await toggle.click({ timeout: 3000 }).catch(() => {})
      await page.waitForTimeout(700)
      label = (await page.locator('button:has-text("维护")').first().innerText().catch(() => '')).trim()
      if (/关闭维护/.test(label)) break
    }
    const cell = page.locator('.db-query-result-grid tbody td').nth(1)
    await cell.dblclick({ timeout: 3000 }).catch(() => {})
    await page.waitForTimeout(300)
    const editors = await page.locator('.db-query-result-grid input, .db-query-result-grid textarea, .db-query-result-grid [contenteditable="true"]').count()
    return { pass: editors > 0, detail: `维护态="${label}" 可编辑元素 ${editors} 个` }
  },
  async toggleRetain() {
    const button = page.locator('.db-sql-keep-result').first()
    const before = await button.getAttribute('aria-pressed')
    await button.click()
    await page.waitForTimeout(200)
    const after = await button.getAttribute('aria-pressed')
    return { pass: before !== after, detail: `aria-pressed ${before} → ${after}` }
  },
  async maintenanceBlocked() {
    // 裁决：不可维护只加 aria-disabled（不用原生 disabled）；title 原因可读，点击仍给出原因。
    await prepareBlockedMaintenance()
    const toggle = page.locator('.db-maintenance-toggle').first()
    if (!await toggle.count()) return { pass: false, detail: '不可维护态未渲染' }
    const state = await toggle.evaluate(node => ({
      ariaDisabled: node.getAttribute('aria-disabled'),
      title: node.getAttribute('title'),
      label: (node.textContent || '').trim(),
    }))
    // aria-disabled 会被 Playwright 判成不可点击：用 force 走真实 onClick，验证「仍给出原因」。
    await toggle.click({ force: true }).catch(() => {})
    await page.waitForTimeout(300)
    const hint = (await page.locator('.db-query-result-hint').first().innerText().catch(() => '')).trim()
    const pass = state.ariaDisabled === 'true' && state.label.startsWith('不可维护') && !!state.title && hint === state.title
    await page.evaluate(() => { window.__blockMaintenance = false })
    return { pass, detail: `aria-disabled=${state.ariaDisabled} label=${state.label} title=${JSON.stringify(state.title)} 点击提示=${JSON.stringify(hint)}` }
  },
}

/**
 * LA-02 固定回归（D8 裁决 2026-11-14）：
 * - 允许 toast 只遮结果网格可视区；命令条 / 查找条 / 结果页脚 / 状态栏一律 ≤1px²；
 * - 网格可视区可相交，但不许盖列头、不许盖横向/纵向滚动条；
 * - toast 必须可关闭（自动或手动）；
 * - toast 底边距视口底 = 80，实测不符时登记 D8 差值，不静默接受。
 * 旧判据只测命令条；toast 移到底部后命令条天然不相交，原判据遗漏要保留在 detail 里。
 */
async function checkToastOverlap() {
  // 新前提：1440×768 档结果面板会默认收起，取样前必须先执行 SQL 让结果面板与查找条出现。
  await ensureResultPanel()
  await openGridSearch()
  await page.evaluate(() => window.fixture.setRejectActivate(true))
  await page.getByText('MySQL · local', { exact: true }).first().click()
  const toast = page.locator('.db-workspace-toast').first()
  const shown = await toast.waitFor({ timeout: 4000 }).then(() => true).catch(() => false)
  if (!shown) {
    await page.evaluate(() => window.fixture.setRejectActivate(false))
    return { status: 'fail', detail: 'toast 未出现，无法验证遮挡' }
  }
  // 连接点击失败后会 reload 工作区，可能把结果面板收回去：取样前再确保一次面板与查找条存在。
  await ensureResultPanel()
  await openGridSearch()
  const sample = await page.evaluate(({ fixed, gridSelector }) => {
    const rectOf = element => {
      if (!element) return null
      const r = element.getBoundingClientRect()
      const visible = element.checkVisibility ? element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true
      if (!visible || r.width === 0 || r.height === 0) return null
      return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom }
    }
    const fixedRects = fixed.map(target => ({ ...target, rect: rectOf(document.querySelector(target.selector)) }))
    const gridRect = rectOf(document.querySelector(gridSelector))
    let headerRect = rectOf(document.querySelector('.db-query-result-grid .db-grid thead'))
    if (!headerRect) {
      // 兼容无 thead 的实现：取全部列头单元格的并集。
      const heads = [...document.querySelectorAll('.db-query-result-grid .db-grid th')].map(rectOf).filter(Boolean)
      if (heads.length) {
        const left = Math.min(...heads.map(r => r.left)), top = Math.min(...heads.map(r => r.top))
        const right = Math.max(...heads.map(r => r.right)), bottom = Math.max(...heads.map(r => r.bottom))
        headerRect = { left, top, right, bottom, width: right - left, height: bottom - top }
      }
    }
    const scroller = document.querySelector(gridSelector)
    const scrollRect = scroller?.getBoundingClientRect()
    const vertical = scroller ? Math.max(0, scroller.offsetWidth - scroller.clientWidth) : 0
    const horizontal = scroller ? Math.max(0, scroller.offsetHeight - scroller.clientHeight) : 0
    const scrollbars = []
    if (scrollRect && vertical > 0) scrollbars.push({ id: 'LA-02.8', label: '纵向滚动条', rect: { left: scrollRect.right - vertical, top: scrollRect.top, width: vertical, height: scrollRect.height - horizontal, right: scrollRect.right, bottom: scrollRect.bottom - horizontal } })
    if (scrollRect && horizontal > 0) scrollbars.push({ id: 'LA-02.9', label: '横向滚动条', rect: { left: scrollRect.left, top: scrollRect.bottom - horizontal, width: scrollRect.width - vertical, height: horizontal, right: scrollRect.right - vertical, bottom: scrollRect.bottom } })
    return { toast: rectOf(document.querySelector('.db-workspace-toast')), fixed: fixedRects, grid: gridRect, header: headerRect, scrollbars, viewportHeight: window.innerHeight }
  }, { fixed: TOAST_FIXED_TARGETS, gridSelector: TOAST_GRID_TARGET.selector })
  // 可关闭性：先取样，再点关闭按钮，确认 toast 真的消失。
  const closeButton = page.getByRole('button', { name: '关闭提示' })
  const hasClose = await closeButton.count() > 0
  if (hasClose) await closeButton.first().click().catch(() => {})
  const dismissed = hasClose && await toast.waitFor({ state: 'detached', timeout: 2000 }).then(() => true).catch(() => false)
  await page.evaluate(() => window.fixture.setRejectActivate(false))

  const fixedReport = summarizeOcclusion(sample.toast, sample.fixed)
  const areaOf = rect => !sample.toast || !rect ? null : Math.round(overlapArea(sample.toast, rect) * 10) / 10
  const gridArea = areaOf(sample.grid)
  const headerArea = areaOf(sample.header)
  const scrollbarRows = sample.scrollbars.map(bar => ({ ...bar, area: areaOf(bar.rect) }))
  const bottomOffset = sample.toast ? Math.round((sample.viewportHeight - sample.toast.bottom) * 10) / 10 : null
  const bottomDelta = bottomOffset === null ? null : Math.round((bottomOffset - TOAST_BOTTOM_OFFSET) * 10) / 10
  const viewport = page.viewportSize()
  const fixedText = formatOcclusion(fixedReport.rows)
  const scrollbarText = scrollbarRows.length ? scrollbarRows.map(row => `${row.label}=${row.area}px²`).join('；') : '无滚动条'
  const detail = `[视口 ${viewport.width}×${viewport.height}] 固定条：${fixedText}；网格可视区=${gridArea === null ? '缺失' : `${gridArea}px²`}；列头=${headerArea === null ? '缺失' : `${headerArea}px²`}；${scrollbarText}；底边偏移=${bottomOffset === null ? '缺失' : bottomOffset}（D8 设计 ${TOAST_BOTTOM_OFFSET}，Δ${bottomDelta === null ? '-' : bottomDelta}）；可关闭=${dismissed}`

  const problems = []
  if (!fixedReport.pass) problems.push(`固定条相交 >${OCCLUSION_TOLERANCE_PX2}px²（${fixedReport.blocked.map(row => row.label).join('、')}）`)
  if (headerArea === null || headerArea > OCCLUSION_TOLERANCE_PX2) problems.push('盖住列头')
  if (scrollbarRows.some(row => row.area === null || row.area > OCCLUSION_TOLERANCE_PX2)) problems.push('盖住滚动条')
  if (!dismissed) problems.push('toast 关不掉')
  if (bottomOffset === null || Math.abs(bottomDelta) > TOAST_BOTTOM_TOLERANCE_PX) problems.push(`底边偏移偏离 D8（Δ${bottomDelta}）`)
  // 旧判据只覆盖命令条：命令条绿、其他固定条红 → 属原判据遗漏，不是本次回归。
  const legacyMissed = fixedReport.blocked.length > 0 && !fixedReport.blocked.some(row => row.legacy)
  return {
    status: problems.length ? 'fail' : 'pass',
    detail: problems.length ? `${detail}（${problems.join('；')}${legacyMissed ? '；原判据遗漏' : ''}）` : detail,
    targets: fixedReport.rows.concat(scrollbarRows.map(row => ({ id: row.id, label: row.label, legacy: false, rect: row.rect, area: row.area }))),
  }
}

/** 结果面板可能在矮视口/连接 reload 后默认收起：按需执行 SQL 让结果网格重新出现。 */
async function ensureResultPanel() {
  const rows = page.locator('.db-query-result-grid tbody tr')
  const gridVisible = await page.locator('.db-query-result-grid').first().isVisible().catch(() => false)
  const rowVisible = gridVisible && await rows.first().isVisible().catch(() => false)
  if (rowVisible) return
  const editor = page.locator('[aria-label="SQL 编辑器"]')
  if (!(await editor.count())) return
  await editor.click({ timeout: 5000 }).catch(() => {})
  await page.keyboard.press('Control+A')
  await page.keyboard.type(SQL_TEXT)
  await page.keyboard.press('Control+Enter')
  await rows.first().waitFor({ timeout: 6000 }).catch(() => {})
  await page.waitForTimeout(300)
}

/** 打开结果网格查找条（R-M35/R-M57 结构断言的前置；已存在但查询为空时补填）。 */
async function openGridSearch() {
  const bar = page.locator('.db-grid-search').first()
  const input = page.locator('.db-grid-search-input').first()
  if (await bar.count()) {
    if (!(await input.inputValue().catch(() => ''))) {
      await input.fill('10').catch(() => {})
      await page.waitForTimeout(250)
    }
    return
  }
  const cell = page.locator('.db-query-result-grid tbody td').first()
  if (!(await cell.count())) return
  await cell.click()
  await page.keyboard.press('Control+f')
  if (!(await input.count())) return
  // Ctrl+F 可能被行内编辑器抢焦点：校验后兜底点击输入框再 fill，避免盲打落空。
  const focused = await input.evaluate(node => node === document.activeElement).catch(() => false)
  if (!focused) await input.click().catch(() => {})
  await input.fill('10').catch(() => {})
  await page.waitForTimeout(250)
}

/** 构造「不可维护」态：capability 只在「关闭维护」或重跑查询时刷新，点单元格不会刷新。 */
async function prepareBlockedMaintenance() {
  // 标记必须先置位：关闭维护会触发 detectEditable，此时返回的才是 canEnable=false。
  await page.evaluate(() => { window.__blockMaintenance = true })
  const toggle = page.locator('.db-maintenance-toggle').first()
  const blocked = page.locator('.db-maintenance-toggle').filter({ hasText: '不可维护' }).first()
  const label = (await toggle.innerText().catch(() => '')).trim()
  if (/关闭维护/.test(label)) {
    await toggle.click({ force: true }).catch(() => {})
    await blocked.waitFor({ timeout: 5000 }).catch(() => {})
  }
  // 维护本来就是关闭态时没有刷新入口：重跑一次查询触发 detectEditable。
  if (!(await blocked.count())) {
    const editor = page.locator('[aria-label="SQL 编辑器"]')
    if (await editor.count()) {
      await editor.click({ timeout: 5000 }).catch(() => {})
      await page.keyboard.press('Control+A')
      await page.keyboard.type(SQL_TEXT)
      await page.keyboard.press('Control+Enter')
      await page.waitForTimeout(1500)
    }
  }
  await blocked.waitFor({ timeout: 5000 }).catch(() => {})
  await page.waitForTimeout(150)
}

const results = []
try {
  // 反向验证：先于 goto 注入（Esc 监听必须抢在应用之前），页面就绪后再注入其余破坏项。
  await prepareProbeSabotage(page, SABOTAGE)
  await page.goto(`http://127.0.0.1:${(await startFixtureServer(outdir)).address().port}/`)
  await page.locator('[data-conversation="whole-page"]').waitFor()
  await page.getByText('MySQL · local', { exact: true }).first().waitFor()
  await page.locator('[aria-label="SQL 编辑器"]').waitFor()
  await page.waitForTimeout(800)
  await settled()
  // 反向验证：运行时破坏实现，确认对应探针会红；正常跑闸门不注入。
  if (SABOTAGE) await applyProbeSabotage(page, SABOTAGE)
  const editor = page.locator('[aria-label="SQL 编辑器"]')
  await editor.click({ timeout: 15000 })
  await page.keyboard.press('Control+A')
  await page.keyboard.type(SQL_TEXT)
  await page.waitForTimeout(300)
  await page.keyboard.press('Control+Enter')
  await page.locator('.db-query-result-grid tbody tr').nth(4).waitFor({ timeout: 6000 }).catch(async () => {
    // 兜底：再执行一次，并把当前界面文本写入 summary，便于定位是"没派发"还是"没渲染"。
    await editor.click()
    await page.keyboard.press('Control+Enter')
    await page.waitForTimeout(1500)
  })
  await page.locator('.db-query-result-grid tbody tr').nth(4).waitFor()
  await settled()

  for (const region of autoRegions) {
    if (!onlyMatch(region.id)) continue
    const viewportWidth = region.geometry.viewportWidth || 1440
    if (page.viewportSize().width !== viewportWidth) {
      await page.setViewportSize({ width: viewportWidth, height: 768 })
      await settled()
    }
    if (region.prepare === 'openGridSearch') await openGridSearch()
    if (region.prepare === 'blockedMaintenance') await prepareBlockedMaintenance()
    const selector = region.selectors.implementation[0]
    const locator = page.locator(selector).first()
    const count = await page.locator(selector).count()
    const visible = count > 0 && await locator.isVisible().catch(() => false)
    const row = { id: region.id, name: region.name, selector, existence: visible ? 'pass' : 'fail', geometry: 'n/a', behavior: 'n/a', geometryDetail: '', behaviorDetail: '' }

    if (visible) {
      const parts = []
      let geometryPass = true
      for (const assertion of region.geometry.assert) {
        const outcome = await evaluateAssert(locator, assertion)
        parts.push(outcome.detail)
        if (!outcome.pass) geometryPass = false
      }
      row.geometry = geometryPass ? 'pass' : 'fail'
      row.geometryDetail = parts.join('；')
    } else {
      row.geometry = 'fail'
      row.geometryDetail = '元素不可见，几何无法判定'
    }

    if (!visible) {
      row.behavior = region.behavior.length ? 'fail' : 'n/a'
      row.behaviorDetail = region.behavior.length ? '前置元素缺失，行为无法执行' : '该区域未定义行为探针'
    } else if (!region.behavior.length) {
      row.behavior = 'n/a'
      row.behaviorDetail = '该区域未定义行为探针'
    } else {
      const details = []
      let behaviorPass = true
      for (const behavior of region.behavior) {
        try {
          const outcome = await PROBES[behavior.probe]()
          details.push(`${behavior.id}:${outcome.pass ? 'pass' : 'fail'}（${outcome.detail}）`)
          if (!outcome.pass) behaviorPass = false
        } catch (error) {
          details.push(`${behavior.id}:fail（探针异常：${error instanceof Error ? error.message : String(error)}）`)
          behaviorPass = false
        }
      }
      row.behavior = behaviorPass ? 'pass' : 'fail'
      row.behaviorDetail = details.join('；')
    }
    results.push(row)
  }

  if (onlyMatch('LA-02')) {
    const la02 = await checkToastOverlap()
    results.push({ id: 'LA-02', name: 'toast 只允许遮网格可视区（固定条 0px²，不盖列头/滚动条）', selector: '.db-workspace-toast', existence: 'pass', geometry: la02.status, behavior: 'n/a', geometryDetail: la02.detail, behaviorDetail: '固定回归用例，禁止改为 skip（D8 裁决）', geometryTargets: la02.targets })
  }
} catch (error) {
  const snapshot = await page.evaluate(() => document.body.innerText.slice(0, 400)).catch(() => '')
  const executeCalls = await page.evaluate(() => window.__executeCalls || 0).catch(() => -1)
  results.push({
    id: 'RUN',
    name: '闸门执行',
    selector: '',
    existence: 'fail',
    geometry: 'n/a',
    behavior: 'n/a',
    geometryDetail: (error instanceof Error ? error.message.split('\n')[0] : String(error)) + ' | CALLS:' + executeCalls + ' | ERR:' + pageErrors.slice(0, 3).join(' / ') + ' | TEXT:' + snapshot.replace(/\s+/g, ' ').slice(0, 200),
    behaviorDetail: '',
  })
} finally {
  await browser.close()
}

const failed = results.filter(row => [row.existence, row.geometry, row.behavior].includes('fail'))
const summary = {
  status: failed.length ? 'FAIL' : 'PASS',
  command: 'npm run test:ui-gate',
  sabotage: SABOTAGE || null,
  only: ONLY.length ? ONLY : null,
  autoRegions: autoRegions.length,
  pendingRegions: otherRegions.length,
  counts: {
    pass: results.filter(row => ![row.existence, row.geometry, row.behavior].includes('fail')).length,
    fail: failed.length,
  },
  failed: failed.map(row => row.id),
  results,
}
await writeFile(resolve(outdir, 'gate-summary.json'), JSON.stringify(summary, null, 2))

console.log(`[ui-gate] auto=${autoRegions.length} pending=${otherRegions.length} pass=${summary.counts.pass} fail=${summary.counts.fail}`)
for (const row of results) console.log(`${row.id}\t存在=${row.existence}\t几何=${row.geometry}\t行为=${row.behavior}\t${row.geometryDetail}${row.behaviorDetail ? ' | ' + row.behaviorDetail : ''}`)
console.log(JSON.stringify({ status: summary.status, failed: summary.failed }))
if (failed.length) process.exitCode = 1
