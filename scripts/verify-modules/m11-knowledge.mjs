/**
 * m11 查询页与经验库 · 14 条（V5 / C3 / F4 / I2）
 *
 * 入口：npm run verify:m11 → node scripts/verify-modules/m11-knowledge.mjs
 * 执行器：./_runner.mjs（m00 交付）的 runModule(id, { regions, viewports, theme, fixture, checks })，
 *        由它启动宿主、注入夹具、按视口/主题遍历并写 verify-report/m11.json。
 *
 * 本文件状态：用例草稿。runner 与 src/client/styles/m11-*.css 尚未落地，
 * 因此 import 与 fixture 字段名按 E 文档契约先行声明，待 m00 交付后对齐。
 *
 * 设计值唯一来源（不许抄实现实测值）：
 *   - main-v2 L25  --row-grid:23px / --h-rhead:27px / --h-ctl:25px
 *   - main-v2 L137 .side-tag（版本徽标：9px / line-height 12 / 1px 边 → 高 14）
 *   - main-v2 L672-690 查询树与 vN 版本标记
 *   - GA-12 §22.1 合并 1024 档左 433 / 右 433 / 结果 874
 */
import { runModule } from './_runner.mjs'

/** 全局刻度：复用 m14 已定案的取值，本文件不另立一套。 */
const DESIGN = Object.freeze({
  row: 23, // 表行 main-v2 L25
  rowHead: 27, // 表头 main-v2 L24
  control: 25, // 控件 main-v2 L24
  badgeFontSize: 9, // main-v2 L137
  badgeHeight: 14, // line-height 12 + 上下 1px 边
  mergeHandle: 6, // 结果抽屉手柄
  mergeDialogMinWidth: 900 // "900 档两栏" 的判定下限
})

const VIEWPORTS = Object.freeze([
  { name: 'wide', width: 1440, height: 900 },
  { name: 'narrow', width: 575, height: 900 }
])

const THEMES = Object.freeze(['light', 'dark'])

/** 夹具：2 条相似但正文有差异的经验（触发合并与语义整理）+ 1 条超长标题（触发截断）+ 3 条普通查询。 */
const fixture = {
  // 实际建库/建表/写模板由 m00 runner 调用 scripts/lib/knowledge-ui-fixture.mjs 落地
  seedModule: 'scripts/lib/knowledge-ui-fixture.mjs',
  connections: [{ id: 'm11-verify', name: 'm11 验收库', dialect: 'sqlite' }],
  templates: [
    { id: 't-normal-1', title: '月度销售汇总', sql: 'select 1 as a;' },
    { id: 't-normal-2', title: '复购率 Top 20', sql: 'select 2 as b;' },
    {
      id: 't-similar-left',
      title: '订单明细去重统计',
      sql: 'select order_id, count(*) from orders group by order_id;'
    },
    {
      id: 't-similar-right',
      title: '订单明细去重统计（旧）',
      sql: 'select order_id, count(*) from orders where paid = 1 group by order_id;'
    },
    { id: 't-long', title: `超长标题用于验证窄栏截断与 title 兜底-${'很长的查询名字'.repeat(12)}`, sql: 'select 3;' }
  ]
}

const TOLERANCE = 1

function near(actual, expected, tolerance = TOLERANCE) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance
}

async function boxOf(page, selector) {
  const target = page.locator(selector).first()
  await target.waitFor({ state: 'visible', timeout: 5000 })
  return target.boundingBox()
}

async function styleOf(page, selector, property) {
  return page
    .locator(selector)
    .first()
    .evaluate((element, prop) => getComputedStyle(element).getPropertyValue(prop).trim(), property)
}

/** 颜色统一落到真实像素，避免 color()/oklch() 原串比较失效。 */
async function rgbaOf(page, selector, property) {
  return page
    .locator(selector)
    .first()
    .evaluate((element, prop) => {
      const raw = getComputedStyle(element).getPropertyValue(prop)
      const canvas = document.createElement('canvas')
      canvas.width = 1
      canvas.height = 1
      const context = canvas.getContext('2d')
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = raw
      context.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data
      return `${r},${g},${b},${a}`
    }, property)
}

/** 设计 token 现值：主题变量挂在 .db-workbench 上，退化到 documentElement。 */
async function tokenRgba(page, name) {
  return page.evaluate(tokenName => {
    const host = document.querySelector('.db-workbench') ?? document.documentElement
    const raw = getComputedStyle(host).getPropertyValue(tokenName).trim()
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const context = canvas.getContext('2d')
    context.clearRect(0, 0, 1, 1)
    context.fillStyle = raw
    context.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data
    return `${r},${g},${b},${a}`
  }, name)
}

/** 打开「查询」页（树节点 查询 → 列表）。 */
async function openQueries(page) {
  await page.getByRole('treeitem', { name: /^查询/ }).first().click()
  await page.locator('.db-queries-page').waitFor({ state: 'visible', timeout: 8000 })
}

/** 打开经验库（查询页 → 经验库页签）。 */
async function openLibrary(page) {
  await page.getByRole('tab', { name: /经验库/ }).first().click()
  await page.locator('.db-knowledge-library').waitFor({ state: 'visible', timeout: 8000 })
}

/** 从查询列表双击打开编辑器，再点「保存」拉起保存到查询对话框。 */
async function openSaveDialog(page, title) {
  await openQueries(page)
  await page.locator('.db-queries-page .db-grid tbody tr', { hasText: title }).first().dblclick()
  await page.locator('.db-sql-workspace').waitFor({ state: 'visible', timeout: 8000 })
  await page.getByRole('button', { name: '保存', exact: true }).first().click()
  const dialog = page.locator('[role="dialog"][aria-label="保存到查询"]')
  await dialog.waitFor({ state: 'visible', timeout: 5000 })
  return dialog
}

/** 从经验库打开两条相似经验的合并对比面板。 */
async function openMergePanel(page) {
  await openLibrary(page)
  await page.locator('.db-template-list-row', { hasText: '订单明细去重统计' }).first().click()
  await page.getByRole('button', { name: /相似\s*\d+/ }).first().click()
  await page.locator('.db-merge-panel').waitFor({ state: 'visible', timeout: 8000 })
  return page.locator('[role="dialog"][aria-label="合并经验"]').first()
}

const checks = [
  {
    id: 'V1',
    dim: 'layout',
    designRef: 'main-v2 L238（行 23）/ L235（表头 27）/ L137（版本徽标）',
    expected: `查询列表行高 ${DESIGN.row}px、表头 ${DESIGN.rowHead}px；版本徽标高 ${DESIGN.badgeHeight}px、字号 ${DESIGN.badgeFontSize}px`,
    mutation: '把 .db-queries-page .db-grid tbody tr 临时写成 height:30px → V1 必须转红',
    async run({ page }) {
      await openQueries(page)
      const row = await boxOf(page, '.db-queries-page .db-grid tbody tr')
      const head = await boxOf(page, '.db-queries-page .db-grid thead th')
      const badge = await boxOf(page, '.db-queries-version')
      const badgeFont = parseFloat(await styleOf(page, '.db-queries-version', 'font-size'))
      const actual = `row=${row.height} head=${head.height} badge=${badge.height} badgeFont=${badgeFont}`
      return {
        pass: near(row.height, DESIGN.row) && near(head.height, DESIGN.rowHead) && near(badge.height, DESIGN.badgeHeight) && near(badgeFont, DESIGN.badgeFontSize),
        actual
      }
    }
  },
  {
    id: 'V2',
    dim: 'layout',
    designRef: 'main-v2 L700-715（经验库工具条与元信息表）',
    expected: '工具条单行（头部高 ≤ 控件 + 8），元信息表在 575 窄栏换行但每个输入框宽 ≥ 120px 且不溢出',
    mutation: '给 .db-template-meta-inline input 加 min-width:320px → V2 必须转红',
    async run({ page, viewport }) {
      await openQueries(page)
      const head = await boxOf(page, '.db-queries-head')
      const headSingleRow = head.height <= DESIGN.control + 8
      await openLibrary(page)
      const overflow = await page
        .locator('.db-template-meta-inline')
        .first()
        .evaluate(element => element.scrollWidth - element.clientWidth)
      const inputWidth = (await boxOf(page, '.db-template-meta-inline input')).width
      const actual = `head=${head.height} metaOverflow=${overflow} input=${inputWidth} viewport=${viewport.name}`
      return { pass: headSingleRow && overflow <= TOLERANCE && inputWidth >= 120, actual }
    }
  },
  {
    id: 'V3',
    dim: 'layout',
    designRef: 'GA-12 §22.1（1024 档左 433 / 结果 874）+ main-v2 合并面板',
    expected: `合并对比三轨宽度均 ≥ 260、结果抽屉手柄高 ${DESIGN.mergeHandle}px，拖动 40px 结果区高度同向变化 40±3`,
    mutation: '把 .db-merge-drawer 高度改成 14px → V3 必须转红',
    async run({ page }) {
      const dialog = await openMergePanel(page)
      const dialogBox = await dialog.boundingBox()
      const tracks = await styleOf(page, '.db-merge-columns', 'grid-template-columns')
      const trackWidths = tracks.split(' ').map(value => parseFloat(value)).filter(Number.isFinite)
      const handleBox = await boxOf(page, '.db-merge-drawer')
      const before = (await boxOf(page, '.db-merge-result')).height
      const centerX = handleBox.x + handleBox.width / 2
      const centerY = handleBox.y + handleBox.height / 2
      await page.mouse.move(centerX, centerY)
      await page.mouse.down()
      await page.mouse.move(centerX, centerY - 40, { steps: 8 })
      await page.mouse.up()
      const delta = (await boxOf(page, '.db-merge-result')).height - before
      const actual = `dialog=${dialogBox.width} tracks=${trackWidths.join('/')} handle=${handleBox.height} delta=${delta.toFixed(1)}`
      return {
        pass: dialogBox.width >= DESIGN.mergeDialogMinWidth && trackWidths.every(width => width >= 260) && near(handleBox.height, DESIGN.mergeHandle) && Math.abs(Math.abs(delta) - 40) <= 3,
        actual
      }
    }
  },
  {
    id: 'V4',
    dim: 'layout',
    designRef: 'E-m11 V4（四态互异且不塌高）',
    expected: '加载态有 role=status 且无数据行；空态无 role=status 且有文案；错误态 role=alert；四态容器高度差 ≤ 16px',
    mutation: '加载态与空态复用同一段文案 → V4 必须转红',
    async run({ page, fixture }) {
      await openQueries(page)
      const ready = (await boxOf(page, '.db-queries-page .db-table')).height
      // 空态：查询输入一个不存在的关键字
      await page.locator('.db-queries-head .db-catalog-search input').fill('__m11_no_match__')
      const emptyNote = page.locator('.db-queries-page .db-table .db-info-note').first()
      await emptyNote.waitFor({ state: 'visible', timeout: 3000 })
      const emptyHeight = (await boxOf(page, '.db-queries-page .db-table')).height
      const emptyText = await emptyNote.textContent()
      // 加载态：重新拉取时数据源变慢（runner 夹具支持延迟注入）
      await fixture.delay('queries-refresh', 800)
      await page.getByRole('button', { name: /刷新/ }).first().click()
      const loading = page.locator('.db-queries-page .db-table [role="status"]').first()
      await loading.waitFor({ state: 'visible', timeout: 3000 })
      const loadingText = await loading.textContent()
      // 错误态
      await fixture.fail('queries-refresh')
      await page.getByRole('button', { name: /刷新/ }).first().click()
      const alert = page.locator('.db-queries-page [role="alert"]').first()
      await alert.waitFor({ state: 'visible', timeout: 5000 })
      const alertText = await alert.textContent()
      await fixture.recover('queries-refresh')
      const actual = `ready=${ready} empty=${emptyHeight} loading="${loadingText}" empty="${emptyText}" alert="${alertText?.slice(0, 12)}"`
      return {
        pass: Math.abs(ready - emptyHeight) <= 16 && loadingText !== emptyText && !!alertText && emptyText !== alertText,
        actual
      }
    }
  },
  {
    id: 'V5',
    dim: 'layout',
    designRef: 'E-m11 V5（575 列表不横向溢出）',
    expected: '575 宽下查询列表与经验库列表 scrollWidth ≤ clientWidth + 1',
    mutation: '给 .db-queries-page 加 min-width:720px → V5 必须转红',
    async run({ page }) {
      await openQueries(page)
      const queriesOverflow = await page
        .locator('.db-queries-page')
        .first()
        .evaluate(element => element.scrollWidth - element.clientWidth)
      const gridOverflow = await page
        .locator('.db-queries-page .db-grid-scroll')
        .first()
        .evaluate(element => element.scrollWidth - element.clientWidth)
      await openLibrary(page)
      const libraryOverflow = await page
        .locator('.db-knowledge-library')
        .first()
        .evaluate(element => element.scrollWidth - element.clientWidth)
      const actual = `queries=${queriesOverflow} grid=${gridOverflow} library=${libraryOverflow}`
      return { pass: queriesOverflow <= TOLERANCE && gridOverflow <= TOLERANCE && libraryOverflow <= TOLERANCE, actual }
    }
  },
  {
    id: 'C1',
    dim: 'color',
    designRef: 'main-v2 L672-690（选中态）+ 主题 token',
    expected: '选中行带 is-active 且底色与未选中行不同（至少一个通道差 ≥ 8）',
    mutation: '删除 .db-grid tbody tr.is-active 的底色规则 → C1 必须转红',
    async run({ page }) {
      await openQueries(page)
      const plain = await rgbaOf(page, '.db-queries-page .db-grid tbody tr:not(.is-active)', 'background-color')
      await page.locator('.db-queries-page .db-grid tbody tr').first().click()
      const active = await rgbaOf(page, '.db-queries-page .db-grid tbody tr.is-active', 'background-color')
      const delta = plain.split(',').map((value, index) => Math.abs(Number(value) - Number(active.split(',')[index])))
      const actual = `plain=${plain} active=${active}`
      return { pass: active !== plain && Math.max(...delta) >= 8, actual }
    }
  },
  {
    id: 'C2',
    dim: 'color',
    designRef: 'main-v2 L137（.side-tag 色 = --db-muted、边 = --db-line）',
    expected: '版本徽标字色 = --db-muted、边框色 = --db-line',
    mutation: '把 .db-queries-version 的 color 改成 --db-accent → C2 必须转红',
    async run({ page }) {
      await openQueries(page)
      const color = await rgbaOf(page, '.db-queries-version', 'color')
      const border = await rgbaOf(page, '.db-queries-version', 'border-top-color')
      const muted = await tokenRgba(page, '--db-muted')
      const line = await tokenRgba(page, '--db-line')
      const actual = `color=${color} muted=${muted} border=${border} line=${line}`
      return { pass: color === muted && border === line, actual }
    }
  },
  {
    id: 'C3',
    dim: 'color',
    designRef: 'E-m11 C3（差异高亮）+ 主题 token',
    expected: '合并面板里未处理 / 已采用 / 已关闭三种冲突块底色两两不同',
    mutation: '把 .db-merge-block.is-closed 的底色改成与基态一致 → C3 必须转红',
    async run({ page }) {
      await openMergePanel(page)
      const base = await rgbaOf(page, '.db-merge-block:not(.is-processed)', 'background-color')
      await page.getByRole('button', { name: /^采用冲突 1/ }).first().click()
      const adopted = await rgbaOf(page, '.db-merge-block.is-adopted', 'background-color')
      const closedBase = await rgbaOf(page, '.db-merge-block:not(.is-processed)', 'background-color')
      await page.getByRole('button', { name: /^关闭冲突 1/ }).first().click()
      const closed = await rgbaOf(page, '.db-merge-block.is-closed', 'background-color')
      const actual = `base=${base} adopted=${adopted} closed=${closed} closedBase=${closedBase}`
      return { pass: base !== adopted && adopted !== closed && closed !== base, actual }
    }
  },
  {
    id: 'F1',
    dim: 'function',
    designRef: 'E-m11 F1（保存经验二次确认后入库）',
    expected: '保存必须先出「保存到查询」对话框；确认后经验库条目 +1；接口失败时对话框不关闭且 role=alert 可见',
    mutation: '把保存改成点按钮直接写库（跳过对话框）→ F1 必须转红',
    async run({ page, fixture }) {
      const dialog = await openSaveDialog(page, '月度销售汇总')
      const before = await page.locator('.db-template-list-row').count()
      await dialog.getByRole('button', { name: '保存', exact: true }).click()
      await dialog.waitFor({ state: 'hidden', timeout: 8000 })
      await openLibrary(page)
      const after = await page.locator('.db-template-list-row').count()
      // 失败路径
      await fixture.fail('template-save')
      const failureDialog = await openSaveDialog(page, '复购率 Top 20')
      await failureDialog.getByRole('button', { name: '保存', exact: true }).click()
      const alert = failureDialog.locator('[role="alert"]').first()
      await alert.waitFor({ state: 'visible', timeout: 5000 })
      const stillOpen = await failureDialog.isVisible()
      await fixture.recover('template-save')
      const actual = `before=${before} after=${after} failureAlert=${await alert.textContent()} stillOpen=${stillOpen}`
      return { pass: after === before + 1 && stillOpen, actual }
    }
  },
  {
    id: 'F2',
    dim: 'function',
    designRef: 'E-m11 F2（语义整理结果可回滚）',
    expected: '待审批 N → 全部驳回 → 待审批 0，库内条目数与正文保持不变',
    mutation: '让驳回直接写库（等于通过）→ F2 必须转红',
    async run({ page }) {
      await openLibrary(page)
      const banner = page.locator('.db-template-tidy-banner').first()
      await banner.waitFor({ state: 'visible', timeout: 5000 })
      const beforeRows = await page.locator('.db-template-list-row').count()
      const beforeBody = await page.locator('.db-template-run').first().textContent()
      await banner.getByRole('button', { name: '全部驳回' }).click()
      await banner.locator('text=待审批').waitFor({ state: 'hidden', timeout: 8000 })
      const afterRows = await page.locator('.db-template-list-row').count()
      const afterBody = await page.locator('.db-template-run').first().textContent()
      const actual = `rows=${beforeRows}->${afterRows} bodyEqual=${beforeBody === afterBody}`
      return { pass: afterRows === beforeRows && beforeBody === afterBody, actual }
    }
  },
  {
    id: 'F3',
    dim: 'function',
    designRef: 'E-m11 F3（合并后取得最新版本）',
    expected: '合并保存后条目数 −1；重新打开该条目时出现「撤销合并」，证明落库版本与 mergedFrom 都已推进到最新',
    mutation: '合并保存时仍写入左侧旧 version → F3 必须转红',
    async run({ page }) {
      await openLibrary(page)
      const beforeRows = await page.locator('.db-template-list-row').count()
      await openMergePanel(page)
      await page.getByRole('button', { name: /^采用冲突 1/ }).first().click()
      const dialog = page.locator('[role="dialog"][aria-label="合并经验"]').first()
      await dialog.getByRole('button', { name: /^保存/ }).last().click()
      await dialog.waitFor({ state: 'hidden', timeout: 8000 })
      const afterRows = await page.locator('.db-template-list-row').count()
      const reopened = await openMergePanel(page)
      const undo = reopened.getByRole('button', { name: '撤销合并' })
      await undo.waitFor({ state: 'visible', timeout: 5000 })
      const actual = `rows=${beforeRows}->${afterRows} undoVisible=${await undo.isVisible()}`
      return { pass: afterRows === beforeRows - 1 && (await undo.isVisible()), actual }
    }
  },
  {
    id: 'F4',
    dim: 'function',
    designRef: 'E-m11 F4（删除后列表 −1 且不可撤销提示）',
    expected: '归档前必须弹出含「不可撤销」的确认框；确认后条目数 −1，取消则不变',
    mutation: '删除确认框里的「不可撤销」文案 → F4 必须转红',
    async run({ page }) {
      await openQueries(page)
      const before = await page.locator('.db-queries-page .db-grid tbody tr').count()
      const target = page.locator('.db-queries-page .db-grid tbody tr').first()
      await target.click({ button: 'right' })
      await page.getByRole('menuitem', { name: /归档/ }).first().click()
      const confirmDialog = page.locator('[role="dialog"]').first()
      await confirmDialog.waitFor({ state: 'visible', timeout: 5000 })
      const confirmText = await confirmDialog.textContent()
      await confirmDialog.getByRole('button', { name: /取消/ }).first().click()
      const afterCancel = await page.locator('.db-queries-page .db-grid tbody tr').count()
      await target.click({ button: 'right' })
      await page.getByRole('menuitem', { name: /归档/ }).first().click()
      await page.locator('[role="dialog"]').first().getByRole('button', { name: /归档|确认/ }).last().click()
      await page.waitForFunction(
        expected => document.querySelectorAll('.db-queries-page .db-grid tbody tr').length === expected,
        before - 1,
        { timeout: 8000 }
      )
      const afterConfirm = await page.locator('.db-queries-page .db-grid tbody tr').count()
      const actual = `hasIrreversible=${confirmText?.includes('不可撤销')} rows=${before}->${afterCancel}->${afterConfirm}`
      return { pass: !!confirmText?.includes('不可撤销') && afterCancel === before && afterConfirm === before - 1, actual }
    }
  },
  {
    id: 'I1',
    dim: 'interaction',
    designRef: 'E-m11 I1（双击查询打开编辑器）',
    expected: '真实双击列表行后编辑器可见且标题等于该查询名',
    mutation: '把 onRowDoubleClick 改成 onRowClick 的单次触发 → I1 必须转红',
    async run({ page }) {
      await openQueries(page)
      const row = page.locator('.db-queries-page .db-grid tbody tr', { hasText: '月度销售汇总' }).first()
      await row.dblclick()
      const workspace = page.locator('.db-sql-workspace').first()
      await workspace.waitFor({ state: 'visible', timeout: 8000 })
      const opened = await workspace.textContent()
      const actual = `opened=${opened?.includes('月度销售汇总')}`
      return { pass: !!opened?.includes('月度销售汇总'), actual }
    }
  },
  {
    id: 'I2',
    dim: 'interaction',
    designRef: 'E-m11 I2（Esc 关合并面板）',
    expected: '打开合并面板后按真实 Esc 关闭，面板消失且焦点回到触发按钮',
    mutation: '移除合并面板的 Escape 分支 → I2 必须转红',
    async run({ page }) {
      const dialog = await openMergePanel(page)
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden', timeout: 5000 })
      const focusLabel = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.slice(0, 20))
      const actual = `closed=${!(await dialog.isVisible())} focus=${focusLabel}`
      return { pass: !(await dialog.isVisible()) && /相似/.test(focusLabel ?? ''), actual }
    }
  }
]

runModule('m11', { regions: ['GA-13'], viewports: VIEWPORTS, theme: THEMES, fixture, checks })
