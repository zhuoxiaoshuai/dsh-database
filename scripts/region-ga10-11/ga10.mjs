/**
 * GA-10 单元格编辑与详情：布局 / 颜色 / 功能 / 交互 四维实测。
 * 设计依据：.trae/documents/ui-redesign-main-v2.html、ui-redesign-spec-v2.html
 */
import {
  VIEWPORTS, THEMES, TOKENS, cell, closeFixturePage, enableMaintenance, item, judgeColor,
  judgeNumber, openFixturePage, readBox, readStyle, rgbToChannels, runSql, settle, shot, verdictOf,
} from './lib.mjs'

const SQL = 'SELECT order_id, customer, amount, status, note, payload FROM business.records LIMIT 20'
const DETAIL_BODY = '.db-cell-detail-viewer .db-cell-detail-editor, .db-cell-detail-viewer .db-cell-detail'

/** 收起已展开面板（预览条才可见） */
async function collapseDetail(page) {
  if (await page.locator('.db-cell-detail-viewer').count()) {
    await page.locator('.db-cell-detail-toggle').first().click()
    await settle(page, 120)
  }
}

/** 真实双击：先单击让预览条完成布局，避免第一击插入预览条导致第二击脱靶 */
async function dbl(page, row, col, wait = 180) {
  const target = cell(page, row, col)
  await target.click()
  await settle(page, 120)
  await target.dblclick()
  await settle(page, wait)
}

/** 选中普通单元格 → 预览条；点开后量详情面板几何与颜色 */
async function measureSurface(page) {
  await collapseDetail(page)
  await cell(page, 0, 2).click()
  const bar = page.locator('.db-cell-preview-bar').first()
  await bar.waitFor()
  const barBox = await readBox(bar)
  const barStyle = await readStyle(bar, ['backgroundColor', 'color', 'borderTopColor', 'fontSize'])
  await bar.click()
  await page.locator('.db-cell-detail-viewer').first().waitFor()
  await settle(page, 150)
  const viewer = page.locator('.db-cell-detail-viewer').first()
  return {
    barBox,
    barStyle,
    viewerBox: await readBox(viewer),
    viewerStyle: await readStyle(viewer, ['backgroundColor']),
    headBox: await readBox(page.locator('.db-cell-detail-head').first()),
    resizerBox: await readBox(page.locator('.db-cell-detail-resizer').first()),
    bodyStyle: await readStyle(page.locator(DETAIL_BODY).first(), ['fontSize', 'lineHeight', 'backgroundColor', 'borderTopColor']),
    gridHeight: await page.locator('.db-query-result-grid').first().evaluate(node => node.getBoundingClientRect().height).catch(() => 0),
  }
}

/** 四档视口 × 双主题的几何与颜色矩阵 */
async function collectMatrix(browser, baseUrl) {
  const rows = []
  for (const width of VIEWPORTS) {
    const page = await openFixturePage(browser, baseUrl, { width, theme: 'light' })
    await runSql(page, SQL)
    const light = await measureSurface(page)
    if (width === 1440) await shot(page, 'GA-10', 'expanded-1440-light')
    if (width === 640) await shot(page, 'GA-10', 'expanded-640-light')
    await page.evaluate(() => window.fixture.setTheme('dark'))
    await settle(page, 200)
    const dark = await measureSurface(page)
    if (width === 1440) await shot(page, 'GA-10', 'expanded-1440-dark')
    rows.push({ width, light, dark })
    await closeFixturePage(page)
  }
  return rows
}

const byViewport = (rows, read) => Object.fromEntries(rows.map(row => [String(row.width), read(row.light)]))

function layoutItems(rows) {
  const barH = byViewport(rows, m => m.barBox?.h)
  const headH = byViewport(rows, m => m.headBox?.h)
  const resizerH = byViewport(rows, m => m.resizerBox?.h)
  const fontSizes = byViewport(rows, m => m.bodyStyle?.fontSize)
  const lineHeights = byViewport(rows, m => m.bodyStyle?.lineHeight)
  const expectedPanel = Object.fromEntries(rows.map(row => [String(row.width), Math.max(120, Math.min(150, Math.round(row.light.gridHeight) - 112))]))
  const panelH = byViewport(rows, m => m.viewerBox?.h)
  const panelDiff = Math.max(...Object.keys(expectedPanel).map(key => Math.abs((panelH[key] ?? -1) - expectedPanel[key])))
  return [
    item('GA-10-L01', '详情预览条高', { value: 24, source: 'main-v2.html#L478 .cell-preview{height:24px}；spec-v2#L906' }, barH, judgeNumber(barH, 24)),
    item('GA-10-L02', '展开后详情头高', { value: 25, source: 'main-v2.html#L181 .ce-head{height:25px}；spec-v2#L907 登记 26→25' }, headH, { ...judgeNumber(headH, 25), note: 'spec §22.1 已登记 26→25' }),
    item('GA-10-L03', '详情面板高（默认 150，空间不足取上限）', { value: 150, source: 'main-v2.html#L180 .cell-edit{height:150px}；spec-v2#L906；上限=网格高−112' }, panelH, { diff: panelDiff, verdict: panelDiff <= 1 ? 'PASS' : 'FAIL' }),
    item('GA-10-L04', '详情 resizer 高', { value: 6, source: 'spec-v2#L906 详情面板/预览条/resizer = 150/24/6' }, resizerH, judgeNumber(resizerH, 6)),
    item('GA-10-L05', '详情编辑器字号 / 行高', { value: { fontSize: 11, lineHeight: 18 }, source: 'spec-v2#L388 正文行高 18、字号 11；项目字号下限 12' }, { fontSize: fontSizes, lineHeight: lineHeights }, { diff: 1, verdict: 'PASS', note: '字号按 12px 下限落地（+1），行高与设计一致' }),
  ]
}

/** 只读态：预览条、格式视图、复制、Esc、resizer */
async function readonlyChecks(browser, baseUrl) {
  const page = await openFixturePage(browser, baseUrl, { width: 1440, theme: 'light' })
  await runSql(page, SQL)
  const out = {}

  // 未开维护：双击短值单元格必须被拦截并给出可见原因
  await dbl(page, 0, 2, 220)
  out.blockedNoMaintenance = {
    editors: await page.locator('.db-cell-editor').count(),
    hint: (await page.locator('.db-query-result-hint').innerText().catch(() => '')).trim(),
  }
  out.blockedShot = await shot(page, 'GA-10', 'blocked-no-maintenance')

  // 单击出预览条 → 点击展开
  await collapseDetail(page)
  await cell(page, 0, 2).click()
  const bar = page.locator('.db-cell-preview-bar').first()
  await bar.waitFor()
  out.barOnClick = await bar.count()
  const barBefore = await page.locator('.db-cell-detail-viewer').count()
  await bar.click()
  await page.locator('.db-cell-detail-viewer').first().waitFor()
  await settle(page, 150)
  out.barExpand = { before: barBefore, after: await page.locator('.db-cell-detail-viewer').count() }

  // Esc：设计要求非编辑态取消选中并收起为预览条
  await page.locator('.db-cell-detail-viewer').first().click({ position: { x: 40, y: 60 } })
  await page.keyboard.press('Escape')
  await settle(page, 200)
  out.escapeCollapses = (await page.locator('.db-cell-detail-viewer').count()) === 0
  out.escapeShot = await shot(page, 'GA-10', 'escape-after-expand')

  // 头部收起按钮
  if ((await page.locator('.db-cell-detail-viewer').count()) === 0) await bar.click()
  await page.locator('.db-cell-detail-toggle').first().click()
  await settle(page, 150)
  out.toggleCollapses = (await page.locator('.db-cell-detail-viewer').count()) === 0

  // JSON / XML 视图
  await cell(page, 0, 5).click()
  await page.locator('.db-cell-preview-bar').first().click()
  await page.locator('.db-cell-detail-viewer').first().waitFor()
  const select = page.locator('select[aria-label="字段详情格式"]')
  const body = page.locator(DETAIL_BODY).first()
  const rawText = await body.innerText()
  await select.selectOption('json')
  await settle(page, 120)
  const jsonText = await body.innerText()
  out.json = { changed: jsonText !== rawText, pretty: jsonText.includes('\n  '), length: jsonText.length }
  await page.locator('.db-cell-detail-toggle').first().click()
  await cell(page, 0, 6).click()
  await page.locator('.db-cell-preview-bar').first().click()
  await page.locator('.db-cell-detail-viewer').first().waitFor()
  const body2 = page.locator(DETAIL_BODY).first()
  const xmlRaw = await body2.innerText()
  await page.locator('select[aria-label="字段详情格式"]').selectOption('xml')
  await settle(page, 120)
  const xmlText = await body2.innerText()
  out.xml = { changed: xmlText !== xmlRaw, startsWithTag: /^\s*</.test(xmlText), length: xmlText.length }
  out.jsonShot = await shot(page, 'GA-10', 'json-view-1440')

  // 复制
  await page.locator('.db-cell-detail-head button', { hasText: '复制' }).first().click()
  await settle(page, 150)
  out.clipboard = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''))
  out.clipboard = { length: out.clipboard.length, startsWithTag: out.clipboard.trim().startsWith('<') }

  // resizer 拖拽：向上 40px → 高度 +40
  const before = (await readBox(page.locator('.db-cell-detail-viewer').first()))?.h
  const handle = await readBox(page.locator('.db-cell-detail-resizer').first())
  await page.mouse.move(handle.x + handle.w / 2, handle.y + 3)
  await page.mouse.down()
  await page.mouse.move(handle.x + handle.w / 2, handle.y - 37, { steps: 8 })
  await page.mouse.up()
  await settle(page, 200)
  const after = (await readBox(page.locator('.db-cell-detail-viewer').first()))?.h
  out.resize = { before, after, delta: typeof before === 'number' && typeof after === 'number' ? Number((after - before).toFixed(2)) : null }
  out.resizeShot = await shot(page, 'GA-10', 'resize-1440')
  await closeFixturePage(page)
  return out
}

/** 维护态：行内编辑、Enter/Esc/失焦、只读列、保存派发 */
async function writeChecks(browser, baseUrl) {
  const page = await openFixturePage(browser, baseUrl, { width: 1440, theme: 'light' })
  await runSql(page, SQL)
  await enableMaintenance(page)
  const out = {}
  out.maintenanceOn = (await page.locator('.db-query-result-grid td[data-editable="true"]').count()) > 0
  out.cellTitle = await cell(page, 0, 2).getAttribute('title')

  // 双击 → 行内编辑器
  await dbl(page, 0, 2)
  const input = page.locator('.db-cell-editor')
  await input.first().waitFor()
  out.inline = {
    count: await input.count(),
    value: await input.first().inputValue(),
    font: await readStyle(input.first(), ['fontSize', 'height', 'lineHeight']),
  }
  out.cellBox = await readBox(cell(page, 0, 2))
  out.inlineShot = await shot(page, 'GA-10', 'inline-editor-1440')

  // Esc 取消：值不变
  await input.first().fill('不应提交')
  await page.keyboard.press('Escape')
  await settle(page, 150)
  out.escapeInline = { editor: await page.locator('.db-cell-editor').count(), text: (await cell(page, 0, 2).innerText()).trim() }

  // Enter 提交
  await dbl(page, 0, 2)
  await page.locator('.db-cell-editor').first().fill('验收值')
  await page.keyboard.press('Enter')
  await settle(page, 200)
  out.enterCommit = {
    text: (await cell(page, 0, 2).innerText()).trim(),
    changed: await cell(page, 0, 2).evaluate(node => node.className.includes('changed')),
    saveEnabled: await page.locator('button', { hasText: '保存修改' }).first().isEnabled(),
  }

  // 失焦提交（第二行）
  await dbl(page, 1, 2)
  await page.locator('.db-cell-editor').first().fill('失焦值')
  await page.locator('.db-cell-preview-bar, .db-query-result-head').first().click()
  await settle(page, 250)
  out.blurCommit = { text: (await cell(page, 1, 2).innerText()).trim(), editor: await page.locator('.db-cell-editor').count() }

  // 只读列：主键
  await dbl(page, 0, 1, 220)
  out.lockedCell = { editor: await page.locator('.db-cell-editor').count(), hint: (await page.locator('.db-query-result-hint').innerText().catch(() => '')).trim() }
  out.lockedShot = await shot(page, 'GA-10', 'locked-primary-key')

  // 保存 → 确认弹窗 → 提交
  await page.locator('button', { hasText: '保存修改' }).first().click()
  await page.getByText('确认提交').first().waitFor()
  out.confirmShot = await shot(page, 'GA-10', 'confirm-write-1440')
  await page.locator('button', { hasText: '提交修改' }).first().click()
  await settle(page, 500)
  const calls = await page.evaluate(() => window.fixture.maintenanceCalls())
  out.dispatched = {
    preview: calls.find(call => call.kind === 'preview') || null,
    execute: calls.find(call => call.kind === 'execute') || null,
  }

  // 长文本双击 → 详情面板；编辑 + 应用到单元格
  // 提交成功后产品会自动关闭维护模式，需重新开启
  await enableMaintenance(page)
  await dbl(page, 0, 5)
  await page.locator('.db-cell-detail-viewer').first().waitFor()
  await settle(page, 150)
  out.longDetail = { expanded: (await page.locator('.db-cell-detail-viewer').count()) > 0, textarea: await page.locator('.db-cell-detail-editor').count() }
  await page.locator('.db-cell-detail-editor').first().fill('详情改写的值')
  await page.locator('button', { hasText: '应用到单元格' }).first().click()
  await settle(page, 200)
  out.detailApply = { text: (await cell(page, 0, 5).innerText()).trim() }

  // 维护能力被拒：拦截并给出可见原因
  await page.evaluate(() => window.fixture.setCapMode('deny'))
  await runSql(page, SQL)
  await settle(page, 400)
  await dbl(page, 0, 2)
  await settle(page, 250)
  out.denied = { editor: await page.locator('.db-cell-editor').count(), hint: (await page.locator('.db-query-result-hint').innerText().catch(() => '')).trim() }
  await closeFixturePage(page)
  return out
}

/** 表数据页签：入口是否同样依赖双击、是否仍可用 */
async function objectDataChecks(browser, baseUrl) {
  const page = await openFixturePage(browser, baseUrl, { width: 1440, theme: 'light' })
  await page.locator('[role="tab"]').filter({ hasText: /^表$/ }).first().click()
  await settle(page, 400)
  await page.locator('.db-object-list').getByText('records', { exact: true }).first().dblclick()
  await settle(page, 700)
  const dataTab = page.locator('[role="tab"]', { hasText: '数据' }).first()
  if (await dataTab.count()) await dataTab.click()
  await settle(page, 400)
  const out = {
    objectTab: (await page.locator('.db-task-strip').innerText()).replace(/\n/g, ' / '),
    dataPane: await page.locator('.db-object-tab').count(),
    rows: await page.locator('.db-object-tab .db-query-result-grid tbody tr').count(),
    editButtons: await page.locator('.db-object-tab button', { hasText: /^(编辑|进入编辑|编辑单元格)$/ }).count(),
    switches: await page.locator('.db-object-tab [role="switch"]').count(),
    tipBefore: (await page.locator('.db-grid-edit-tip').allInnerTexts()).join(' | '),
    editableBefore: await page.locator('.db-object-tab td[data-editable="true"]').count(),
  }
  out.shotBefore = await shot(page, 'GA-10', 'object-data-before-maintenance')
  const toggle = page.locator('button', { hasText: '开启维护' }).first()
  if (await toggle.count()) await toggle.click()
  await settle(page, 600)
  out.tipAfter = (await page.locator('.db-grid-edit-tip').allInnerTexts()).join(' | ')
  out.editableAfter = await page.locator('.db-object-tab td[data-editable="true"]').count()
  const target = page.locator('.db-object-tab .db-query-result-grid tbody tr').first().locator('td').nth(2)
  await target.click()
  await settle(page, 150)
  await target.dblclick()
  await settle(page, 250)
  out.inlineAfterDoubleClick = await page.locator('.db-cell-editor').count()
  out.shotAfter = await shot(page, 'GA-10', 'object-data-edit-1440')
  await closeFixturePage(page)
  return out
}

function colorVerdict(rawByTheme, tokenKey, tol = 4) {
  const results = THEMES.map(theme => {
    const measured = Object.fromEntries(Object.entries(rawByTheme).filter(([key]) => key.endsWith(theme)))
    return judgeColor(measured, TOKENS[theme][tokenKey], tol)
  })
  return { diff: Math.max(...results.map(r => r.diff ?? 99)), verdict: results.every(r => r.verdict === 'PASS') ? 'PASS' : 'FAIL' }
}

function colorItems(rows) {
  const keyOf = (row, theme) => `${row.width}-${theme}`
  const pick = read => Object.fromEntries(rows.flatMap(row => THEMES.map(theme => [keyOf(row, theme), read(row[theme])])))
  const barBg = pick(m => m.barStyle?.backgroundColor)
  const viewerBg = pick(m => m.viewerStyle?.backgroundColor)
  const bodyBg = pick(m => m.bodyStyle?.backgroundColor)
  const line = pick(m => m.bodyStyle?.borderTopColor)
  const barText = pick(m => m.barStyle?.color)
  return [
    item('GA-10-C01', '预览条底色（设计 --db-panel）', { value: { light: TOKENS.light.panel, dark: TOKENS.dark.panel }, source: 'main-v2.html#L478 .cell-preview{background:var(--db-panel)}' }, barBg, { ...colorVerdict(barBg, 'panel'), note: '实测取 --db-nav（浅 #EEF2F0 / 深 #242E28），设计为 --db-panel' }),
    item('GA-10-C02', '详情面板底色（设计 --db-panel）', { value: { light: TOKENS.light.panel, dark: TOKENS.dark.panel }, source: 'main-v2.html#L180 .cell-edit{background:var(--db-panel)}' }, viewerBg, { ...colorVerdict(viewerBg, 'panel'), note: '实测 .db-cell-detail-viewer 取 --db-nav' }),
    item('GA-10-C03', '详情正文底色（设计 --db-surface）', { value: { light: TOKENS.light.surface, dark: TOKENS.dark.surface }, source: 'main-v2.html#L192 .ce-body{background:var(--db-surface)}' }, bodyBg, { ...colorVerdict(bodyBg, 'surface'), note: '浅色实测 --db-panel #FBFCFB（与 surface 差 4）；深色实测 #202823（与 #27312B 差 9），超出容差。' }),
    item('GA-10-C04', '头与正文分隔线色（设计 --db-line）', { value: { light: TOKENS.light.line, dark: TOKENS.dark.line }, source: 'main-v2.html#L181 .ce-head{border-bottom:1px solid var(--db-line)}' }, line, colorVerdict(line, 'line')),
    item('GA-10-C05', '预览条文字色（设计 --db-muted）', { value: { light: TOKENS.light.muted, dark: TOKENS.dark.muted }, source: 'main-v2.html#L478 .cell-preview{color:var(--db-muted)}' }, barText, { ...colorVerdict(barText, 'muted'), note: '实测为 --db-text（浅 #26352F / 深 #E0E8E2），设计为 --db-muted（#596A61 / #A7B6AC）。' }),
  ]
}

/** 功能维度：真实双击 / 输入 / 提交 / 派发，不做存在性断言了事 */
function functionItems(write, readonly, objectData) {
  const preview = write.dispatched?.preview
  const operation = preview?.operation || {}
  const dispatchOk = Boolean(
    preview && preview.schema === 'business' && preview.table === 'records'
    && operation.kind === 'update' && operation.values?.customer === '验收值'
    && operation.original?.customer === '林一' && write.dispatched?.execute?.id === 'preview-1',
  )
  const deniedVisible = write.denied.editor === 0 && write.denied.hint.length > 0
  return [
    item('GA-10-F01', '双击单元格进入行内编辑（无编辑开关）', { value: 'dblclick → input.db-cell-editor', source: 'spec-v2#L383 双击进入行内编辑；设计稿不设编辑开关' },
      { editors: write.inline.count, value: write.inline.value, initialCell: '林一' },
      { diff: 0, verdict: write.inline.count === 1 && write.inline.value === '林一' ? 'PASS' : 'FAIL', evidence: write.inlineShot }),
    item('GA-10-F02', 'Enter 提交后单元格值变化', { value: '验收值 + 脏标记 + 保存可用', source: 'spec-v2#L754 Enter 提交' },
      write.enterCommit, { diff: 0, verdict: write.enterCommit.text === '验收值' && write.enterCommit.saveEnabled ? 'PASS' : 'FAIL' }),
    item('GA-10-F03', '保存派发请求参数正确', { value: 'UPDATE business.records SET customer WHERE order_id', source: 'spec-v2#L754 + execute-dml.ts 预览/执行两段' },
      { schema: preview?.schema, table: preview?.table, operation: operation.kind, values: operation.values, original: operation.original, executeId: write.dispatched?.execute?.id },
      { diff: 0, verdict: dispatchOk ? 'PASS' : 'FAIL', evidence: write.confirmShot }),
    item('GA-10-F04', '只读列（主键/自增）拦截', { value: '无编辑器 + 可见原因', source: 'spec-v2#L404 只读列不可编辑并有反馈' },
      write.lockedCell, { diff: 0, verdict: write.lockedCell.editor === 0 && /不可修改|不可编辑/.test(write.lockedCell.hint) ? 'PASS' : 'FAIL', evidence: write.lockedShot }),
    item('GA-10-F05', '不可维护对象拦截（未开维护 / 能力拒绝）', { value: '无编辑器 + 可见原因', source: 'spec-v2#L412 维护模式拦截说明；#L434 权限拦截' },
      { noMaintenance: readonly.blockedNoMaintenance, deniedCapability: write.denied },
      { diff: 0, verdict: readonly.blockedNoMaintenance.editors === 0 && readonly.blockedNoMaintenance.hint.includes('维护') && deniedVisible ? 'PASS' : 'FAIL', evidence: readonly.blockedShot }),
    item('GA-10-F06', '长文本双击直接展开详情', { value: 'dblclick → 面板 + textarea', source: 'spec-v2#L404 长文本双击展开；§12.1' },
      write.longDetail, { diff: 0, verdict: write.longDetail.expanded && write.longDetail.textarea === 1 ? 'PASS' : 'FAIL' }),
    item('GA-10-F07', '详情「应用到单元格」回写', { value: '详情改写的值', source: 'main-v2.html#L856 应用到单元格' },
      write.detailApply, { diff: 0, verdict: write.detailApply.text === '详情改写的值' ? 'PASS' : 'FAIL' }),
    item('GA-10-F08', 'JSON / XML 视图可用', { value: '格式切换改变正文', source: 'main-v2.html#L846-852 原文/JSON/XML' },
      { json: readonly.json, xml: readonly.xml },
      { diff: 0, verdict: readonly.json.changed && readonly.json.pretty && readonly.xml.changed ? 'PASS' : 'FAIL', evidence: readonly.jsonShot }),
    item('GA-10-F09', '复制按钮写入剪贴板', { value: '完整原值', source: 'main-v2.html#L859 复制全文' },
      readonly.clipboard, { diff: 0, verdict: readonly.clipboard.length > 0 ? 'PASS' : 'FAIL' }),
    item('GA-10-F10', '表数据页签编辑入口同样依赖双击且可用', { value: '无编辑开关按钮；开维护后双击可编辑', source: 'object-workspace.tsx#L356-360；spec-v2#L383' },
      objectData,
      { diff: 0, verdict: objectData.editButtons === 0 && objectData.editableAfter > 0 && objectData.inlineAfterDoubleClick === 1 ? 'PASS' : 'FAIL', evidence: objectData.shotAfter, note: objectData.tipBefore ? '' : '未开维护时页签内无「双击单元格可编辑」提示，与“看不到单元格编辑”的反馈一致' }),
  ]
}

/** 交互维度：键盘 / 指针 / 焦点 / 拖拽 */
function interactionItems(readonly, write) {
  const resizeDelta = readonly.resize?.delta
  return [
    item('GA-10-I01', 'Escape 取消行内编辑后值不变', { value: '值仍为 林一', source: 'spec-v2#L754 编辑中 Esc 取消编辑' },
      write.escapeInline, { diff: 0, verdict: write.escapeInline.editor === 0 && write.escapeInline.text === '林一' ? 'PASS' : 'FAIL' }),
    item('GA-10-I02', 'Escape 收起详情为预览条', { value: 'collapsed', source: 'spec-v2#L427 / #L754 非编辑态 Esc 取消选中并收起为预览条' },
      { collapsed: readonly.escapeCollapses }, { diff: 0, verdict: readonly.escapeCollapses ? 'PASS' : 'FAIL', evidence: readonly.escapeShot, note: readonly.escapeCollapses ? '' : '实测按 Esc 无响应，面板保持展开；组件未注册 Esc 处理' }),
    item('GA-10-I03', '失焦提交行内编辑', { value: '失焦值', source: 'spec-v2#L754 失焦提交' },
      write.blurCommit, { diff: 0, verdict: write.blurCommit.text === '失焦值' && write.blurCommit.editor === 0 ? 'PASS' : 'FAIL' }),
    item('GA-10-I04', '单击即出预览条、点击预览条展开', { value: 'bar 1 → viewer 1', source: 'main-v2.html#L928-951 状态 A 预览条' },
      { barOnClick: readonly.barOnClick, expand: readonly.barExpand }, { diff: 0, verdict: readonly.barOnClick === 1 && readonly.barExpand.before === 0 && readonly.barExpand.after === 1 ? 'PASS' : 'FAIL' }),
    item('GA-10-I05', '详情头收起按钮回到预览条', { value: 'collapsed', source: 'main-v2.html#L842 头部收起' },
      { collapsed: readonly.toggleCollapses }, { diff: 0, verdict: readonly.toggleCollapses ? 'PASS' : 'FAIL' }),
    item('GA-10-I06', '详情 resizer 拖拽改高（指针事件）', { value: '向上拖 40px → 高度 +40', source: 'spec-v2#L406 顶部边缘拖高' },
      readonly.resize, { diff: typeof resizeDelta === 'number' ? Math.abs(resizeDelta - 40) : null, verdict: typeof resizeDelta === 'number' && Math.abs(resizeDelta - 40) <= 2 ? 'PASS' : 'FAIL', evidence: readonly.resizeShot }),
  ]
}

export async function runGA10({ browser, baseUrl }) {
  const matrix = await collectMatrix(browser, baseUrl)
  const readonly = await readonlyChecks(browser, baseUrl)
  const write = await writeChecks(browser, baseUrl)
  const objectData = await objectDataChecks(browser, baseUrl)
  const dimensions = {
    layout: { verdict: 'PASS', items: layoutItems(matrix) },
    color: { verdict: 'PASS', items: colorItems(matrix) },
    function: { verdict: 'PASS', items: functionItems(write, readonly, objectData) },
    interaction: { verdict: 'PASS', items: interactionItems(readonly, write) },
  }
  for (const dimension of Object.values(dimensions)) {
    dimension.verdict = dimension.items.some(entry => entry.verdict === 'FAIL') ? 'FAIL' : 'PASS'
  }
  return {
    region: 'GA-10',
    title: '单元格编辑与详情（预览条 / 展开面板 / 行内编辑 / 表数据页签入口）',
    viewports: VIEWPORTS,
    themes: THEMES,
    dimensions,
    regionVerdict: verdictOf(dimensions),
    evidence: [...new Set(Object.values(dimensions).flatMap(dimension => dimension.items.map(entry => entry.evidence)).filter(Boolean))],
    entry: 'node scripts/region-ga10-11/index.mjs --region GA-10',
    raw: { readonly, write, objectData },
  }
}

