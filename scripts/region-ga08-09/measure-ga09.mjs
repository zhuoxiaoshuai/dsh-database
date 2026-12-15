import { readFile } from 'node:fs/promises'
import { DESIGN, VIEWPORTS, THEMES, colorDelta, dimension, evidenceDir, evidenceRel, makeItem, openResultPage, round, sameColor, shot } from './shared.mjs'

const SRC = {
  foot: 'ui-redesign-spec-v2.html#L943（页脚恒定 25 单行）；main-v2.html#L251（底色 --db-panel / 上边线 --db-line）',
  summary: 'ui-redesign-spec-v2.html#L943 + main-v2.html#L251（行数/耗时文案）',
  hint: 'ui-redesign-main-v2.html#L858-863（页脚只画 行数/耗时 + 维护 + ⋯ + 已选/共 N 条，无人工 SQL 说明；旧稿该句在编辑器页脚 editor-foot，位置不符）',
  maint: 'ui-redesign-main-v2.html#L264-L265（维护开关 + aria-pressed 强调态）',
  actions: 'ui-redesign-spec-v2.html#L943 + main-v2.html#L861-L863（页脚右侧动作区）',
  primary: 'ui-redesign-main-v2.html#L147（.btn.primary accent / on-accent）',
  reason: 'ui-redesign-main-v2.html#L264（.foot-toggle 短词单行）+ ui-redesign-spec-v2.html#L943（长提示整段省略，不切半句）',
}

const REASON = '只能维护单条有效 SELECT 结果。'

async function readFoot(page) {
  return page.evaluate(() => {
    const foot = document.querySelector('.db-query-result-foot')
    const actions = document.querySelector('.db-query-result-actions')
    const style = el => el ? getComputedStyle(el) : null
    const box = el => {
      if (!el) return null
      const rect = el.getBoundingClientRect()
      return { w: rect.width, h: rect.height, top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right }
    }
    const field = el => el ? {
      text: el.textContent?.trim() ?? '', visibleText: el.innerText?.trim() ?? '', title: el.getAttribute('title'),
      display: style(el).display, color: style(el).color, bg: style(el).backgroundColor, fontSize: style(el).fontSize,
      scrollW: el.scrollWidth, clientW: el.clientWidth, scrollH: el.scrollHeight, clientH: el.clientHeight,
      ariaPressed: el.getAttribute('aria-pressed'), ariaDisabled: el.getAttribute('aria-disabled'), box: box(el),
    } : null
    const buttons = [...(actions?.querySelectorAll('button') || [])].map(el => ({ ...field(el), action: el.getAttribute('data-db-action'), name: el.getAttribute('aria-label') || el.textContent?.trim() || '' }))
    const footStyle = style(foot)
    return {
      foot: { ...box(foot), bg: footStyle?.backgroundColor, borderTopColor: footStyle?.borderTopColor, borderTopWidth: footStyle?.borderTopWidth, paddingLeft: footStyle?.paddingLeft, paddingRight: footStyle?.paddingRight, flexWrap: footStyle?.flexWrap, scrollW: foot?.scrollWidth, clientW: foot?.clientWidth, scrollH: foot?.scrollHeight, clientH: foot?.clientHeight, color: footStyle?.color, fontSize: footStyle?.fontSize },
      summary: field(document.querySelector('.db-query-result-summary')),
      hint: field(document.querySelector('.db-sql-foot-hint')),
      maint: field(document.querySelector('.db-maintenance-reason')?.parentElement),
      actions: { box: box(actions), scrollW: actions?.scrollWidth, clientW: actions?.clientWidth },
      buttons,
    }
  })
}

async function readState(page) {
  return page.evaluate(() => ({
    sqlCalls: window.__fixture?.sqlCalls ?? 0,
    previews: (window.__fixture?.operations || []).length,
    calls: [...(window.__fixture?.maintenanceCalls || [])],
  }))
}

async function download(page, name) {
  const [event] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.getByRole('button', { name, exact: true }).click()])
  const file = await event.path()
  return { name: event.suggestedFilename(), content: file ? await readFile(file, 'utf8') : '' }
}

async function editCell(page, row, column, label, value) {
  await page.locator(`td[data-row="${row}"][data-col="${column}"]`).dblclick()
  const editor = page.getByLabel(`编辑 ${label}`)
  await editor.fill(value)
  await editor.press('Enter')
  await page.waitForTimeout(60)
}

async function enableMaintenance(page) {
  // 维护入口已删除：能力检查完成后 td[data-editable="true"] 自然出现，写入时按需惰性重绑。
  await page.waitForSelector('.db-query-result-grid td[data-editable="true"]', { timeout: 15000 })
  return page.evaluate(() => {
    const reason = document.querySelector('.db-maintenance-reason')
    if (!reason) return { text: '', visibleText: '', color: null, bg: null, scrollW: 0, clientW: 0 }
    const host = reason.parentElement
    const style = getComputedStyle(reason)
    return { text: host.textContent.trim(), visibleText: reason.innerText.trim(), color: style.color, bg: style.backgroundColor, scrollW: reason.scrollWidth, clientW: reason.clientWidth }
  })
}

async function submitSave(page) {
  // 四个维护动作已直出页脚；定位只用冻结锚点 data-db-action，不依赖会变的 aria-label / 会被 tooltip 搬走的 title。
  await clickAction(page, '保存修改')
  await page.getByRole('dialog').waitFor()
  const dialog = (await page.getByRole('dialog').innerText()) || ''
  await page.getByRole('button', { name: '提交修改' }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  return dialog
}

const ACTION_BY_NAME = { 新增: 'row-add', 删除: 'row-delete', 保存修改: 'row-save', 撤销修改: 'row-discard' }

async function clickAction(page, name) {
  const action = ACTION_BY_NAME[name]
  await page.locator(`.db-query-result-foot .db-query-result-actions [data-db-action="${action}"]`).click()
  return 'direct'
}

async function runUpdate(page) {
  await editCell(page, 0, 3, 'amount', '999.00')
  await page.locator('td[data-row="0"][data-col="3"].is-cell-changed').waitFor()
  // 主按钮只在有未保存修改时可用；禁用→启用的底色有过渡，等稳定后再取实色。
  await page.waitForTimeout(300)
  // 「保存修改」已直出，直接读 row-save 的实色即可（菜单已移除，无展开这步）。
  const saveColors = await page.locator('.db-query-result-foot .db-query-result-actions [data-db-action="row-save"]').evaluate(node => {
    const style = getComputedStyle(node)
    return { bg: style.backgroundColor, color: style.color, fg: style.webkitTextFillColor, weight: style.fontWeight }
  })
  const tabs = await readTabOrder(page)
  const before = await readState(page)
  await clickAction(page, '保存修改')
  await page.getByRole('dialog').waitFor()
  const cancelDialog = (await page.getByRole('dialog').innerText()) || ''
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  const cancel = { dialog: cancelDialog, previewBefore: before.previews, previewAfter: (await readState(page)).previews }
  const sqlBefore = (await readState(page)).sqlCalls
  const dialog = await submitSave(page)
  await page.waitForFunction(() => (window.__fixture?.operations || []).length >= 1, null, { timeout: 15000 })
  await page.waitForFunction(() => document.querySelector('td[data-row="0"][data-col="3"]')?.textContent?.trim() === '999.00', null, { timeout: 15000 })
  const state = await readState(page)
  return {
    cancel, dialog, sqlBefore, sqlAfter: state.sqlCalls, saveColors, tabs,
    op: await page.evaluate(() => window.__fixture.operations[0]),
    cellText: await page.locator('td[data-row="0"][data-col="3"]').innerText(),
  }
}

async function runInsert(page) {
  const where = await clickAction(page, '新增')
  await page.locator('td[data-row="-1"]').first().waitFor()
  await editCell(page, -1, 0, 'id', '41')
  await editCell(page, -1, 1, 'customer_name', '新客户')
  const dialog = await submitSave(page)
  await page.waitForFunction(() => (window.__fixture?.operations || []).length >= 2, null, { timeout: 15000 })
  await page.waitForFunction(() => document.querySelector('.db-query-result-summary')?.textContent?.includes('41 行'), null, { timeout: 15000 })
  return {
    where, dialog,
    op: await page.evaluate(() => window.__fixture.operations[1]),
    summary: await page.locator('.db-query-result-summary').innerText(),
    lastRow: (await page.locator('td[data-row="40"]').allInnerTexts()).join(' '),
  }
}

async function runDeleteConfirm(page) {
  // ⋯ 维护菜单已移除，但「删除行」仍需二次确认：改为直点 row-delete 验证弹窗与取消不产生 preview。
  await page.locator('td[data-row="1"][data-col="1"]').click()
  const before = (await readState(page)).previews
  await clickAction(page, '删除')
  await page.getByRole('dialog').waitFor()
  const deleteDialog = true
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  const after = (await readState(page)).previews
  return { deleteDialog, deleteNoPreview: before === after }
}

async function scanTruncated(page) {
  return page.evaluate(() => [...document.querySelectorAll('.db-query-result-foot *')].filter(el => {
    const style = getComputedStyle(el)
    return style.textOverflow === 'ellipsis' && style.display !== 'none' && el.getClientRects().length && el.scrollWidth > el.clientWidth + 1
  }).map(el => ({ cls: String(el.className), text: (el.textContent || '').trim().slice(0, 40), scrollW: el.scrollWidth, clientW: el.clientWidth })))
}

async function readTabOrder(page) {
  await page.locator('.db-query-result-foot button').first().focus()
  const names = []
  for (let index = 0; index < 8; index += 1) {
    await page.keyboard.press('Tab')
    names.push(await page.evaluate(() => {
      const el = document.activeElement
      const label = el?.getAttribute('aria-label')
      if (label) return label
      // 焦点跑出页脚后 body 会把整页文字拼进来，只保留控件名，避免污染证据。
      return el?.tagName === 'BUTTON' ? (el.textContent?.trim() || '').slice(0, 20) : el?.tagName?.toLowerCase() || ''
    }))
  }
  return names
}
async function measureMain(browser, { port, width, theme }) {
  const { page, errors } = await openResultPage(browser, { port, width, theme })
  try {
    const initial = await readFoot(page)
    const csv = await download(page, 'CSV').catch(error => ({ error: String(error) }))
    const json = await download(page, 'JSON').catch(error => ({ error: String(error) }))
    // 维护入口已删除：等能力检查完成（可编辑列出现）后再执行写操作，写入时按需惰性重绑。
    await enableMaintenance(page)
    const calls = (await readState(page)).calls
    const update = await runUpdate(page)
    const insert = await runInsert(page)
    const remove = await runDeleteConfirm(page)
    const after = await readFoot(page)
    const scan = await scanTruncated(page)
    const evidence = await shot(page, evidenceDir('GA-09'), evidenceRel('GA-09'), `GA-09-${width}-${theme}.png`)
    return { initial, calls, csv, json, update, insert, remove, after, scan, evidence, errors }
  } finally {
    await page.close()
  }
}

async function measureNoCap(browser, { port, width, theme }) {
  const { page, errors } = await openResultPage(browser, { port, width, theme, cap: 'no' })
  try {
    await page.waitForFunction(() => (document.querySelector('.db-maintenance-reason')?.parentElement?.textContent || '').includes('不可维护'), null, { timeout: 15000 })
    const maint = await page.evaluate(() => {
      const reason = document.querySelector('.db-maintenance-reason')
      if (!reason) return null
      const host = reason.parentElement
      return {
        display: getComputedStyle(host).display,
        visibleText: host.innerText.trim(),
        text: host.textContent.trim(),
        title: host.getAttribute('title'),
        scrollW: host.scrollWidth,
        clientW: host.clientWidth,
      }
    })
    const hint = maint
    const evidence = await shot(page, evidenceDir('GA-09'), evidenceRel('GA-09'), `GA-09-${width}-${theme}-nomaint.png`)
    return { maint, hint, evidence, errors }
  } finally {
    await page.close()
  }
}

async function bookField(page, selector) {
  return page.evaluate(sel => {
    const el = document.querySelector(sel)
    if (!el) return null
    const style = getComputedStyle(el)
    return { text: el.textContent?.trim() ?? '', visibleText: el.innerText?.trim() ?? '', title: el.getAttribute('title'), display: style.display, color: style.color, bg: style.backgroundColor, scrollW: el.scrollWidth, clientW: el.clientWidth }
  }, selector)
}

function sizeRow(combo, value, want) {
  const numeric = Number.parseFloat(value)
  return { key: `${combo.width}/${combo.theme}`, value: round(numeric), diff: round(numeric - want), ok: Math.abs(numeric - want) <= 0.5 }
}

function colorRow(combo, value, want) {
  return { key: `${combo.width}/${combo.theme}`, value, diff: colorDelta(value, want), ok: sameColor(value, want) }
}

export async function verifyGa09({ browser, port }) {
  const combos = []
  for (const width of VIEWPORTS) for (const theme of THEMES) {
    const main = await measureMain(browser, { port, width, theme })
    const noCap = await measureNoCap(browser, { port, width, theme })
    combos.push({ width, theme, main, noCap })
  }
  const evidence = combos.flatMap(combo => [combo.main.evidence, combo.noCap.evidence])
  const key = combo => `${combo.width}/${combo.theme}`
  const errors = combos.flatMap(combo => [...combo.main.errors, ...combo.noCap.errors])
  const reachable = (combo, label) => combo.main.after.buttons.some(button => button.name === label && button.display !== 'none' && button.box?.h > 0) || combo.main.menu.items.some(item => item.name === label)
  const layout = [
    makeItem({ id: 'GA-09-L01', item: '页脚高度恒定 25', design: { value: 25, source: SRC.foot }, rows: combos.map(c => sizeRow(c, c.main.initial.foot.h, 25)), evidence }),
    makeItem({ id: 'GA-09-L02', item: '页脚单行不换行', design: { value: 'nowrap / 单行', source: SRC.foot }, rows: combos.map(c => {
      const foot = c.main.after.foot
      const ok = foot.flexWrap === 'nowrap' && foot.scrollH <= foot.clientH + 1
      return { key: key(c), value: `${foot.flexWrap} · ${foot.scrollH}/${foot.clientH}`, diff: ok ? 0 : '换行/溢出', ok }
    }), evidence }),
    makeItem({ id: 'GA-09-L03', item: '行数与耗时完整可读', design: { value: '共 40 行 · 42 ms', source: SRC.summary }, rows: combos.map(c => {
      const summary = c.main.initial.summary
      const ok = summary?.visibleText === '共 40 行 · 42 ms' && summary.scrollW <= summary.clientW + 1
      return { key: key(c), value: `${summary?.visibleText} (${summary?.scrollW}/${summary?.clientW})`, diff: ok ? 0 : '文案/裁切异常', ok }
    }), evidence }),
    makeItem({ id: 'GA-09-L04', item: '页脚不含「人工 SQL · 按数据库账号权限执行」说明', design: { value: '页脚只有 行数/耗时 + 维护 + ⋯ + 已选/共 N 条', source: SRC.hint }, rows: combos.map(c => {
      // 2026-11-15 裁决：该句出处是旧稿编辑器页脚（ui-redesign-main.html#L562），现行 main-v2#L858-863 结果页脚未收录，按设计删除。
      const hint = c.main.initial.hint
      const ok = hint === null
      return { key: key(c), value: hint === null ? '不存在' : `${hint.display} · ${JSON.stringify(hint.visibleText)}`, diff: ok ? 0 : '页脚多出设计外说明', ok }
    }), evidence }),
    // GA-09-L05「维护状态短词完整（开启/关闭）」随入口删除而作废：功能已移除，断言废止。
    makeItem({ id: 'GA-09-L06', item: '不可维护原因宽档完整（窄档整段隐藏）', design: { value: '不切半句', source: SRC.reason }, rows: combos.map(c => {
      const maint = c.noCap.maint
      const wide = c.width === 1440
      const ok = wide ? maint.scrollW <= maint.clientW + 1 : maint.visibleText === '不可维护' && maint.scrollW <= maint.clientW + 1
      return { key: key(c), value: `${maint.visibleText} (${maint.scrollW}/${maint.clientW})`, diff: ok ? 0 : wide ? '原因被 168px 截断' : '短词被截断', ok }
    }), evidence }),
    makeItem({ id: 'GA-09-L07', item: '维护动作直出四按钮齐备且顺序固定，导出只在结果头', design: { value: 'row-add → row-delete → row-save → row-discard；CSV/JSON 仅结果头', source: `${SRC.actions} + 2026-11-15 冻结契约（data-db-action）` }, rows: combos.map(c => {
      const actions = c.main.after.buttons.filter(button => button.action).map(button => button.action)
      const order = actions.join(',')
      const leaked = c.main.after.buttons.filter(button => button.display !== 'none' && ['CSV', 'JSON'].includes(button.name)).map(button => button.name)
      const clipped = c.main.after.foot.scrollW > c.main.after.foot.clientW + 1
      const ok = order === 'row-add,row-delete,row-save,row-discard' && leaked.length === 0 && !clipped
      return { key: key(c), value: `actions ${order || '（无）'} / 页脚重复导出 ${leaked.join(',') || '无'} / foot ${c.main.after.foot.scrollW}/${c.main.after.foot.clientW}`, diff: ok ? 0 : `顺序/齐备 ${order} / 页脚重复导出 ${leaked.join(',') || '无'} / 裁切 ${clipped}`, ok }
    }), evidence }),
    makeItem({ id: 'GA-09-L08', item: '窄档无半句 ellipsis 截断', design: { value: '0 处截断', source: SRC.reason }, rows: combos.map(c => {
      const list = c.main.scan
      const ok = list.length === 0
      return { key: key(c), value: list.length ? list.map(entry => `${entry.cls}:${entry.text}`).join(' | ') : '0 处', diff: list.length, ok }
    }), evidence }),
  ]
  const color = [
    makeItem({ id: 'GA-09-C01', item: '页脚底色 --db-panel', design: { value: '--db-panel', source: SRC.foot }, rows: combos.map(c => colorRow(c, c.main.initial.foot.bg, DESIGN[c.theme].panel)), evidence }),
    makeItem({ id: 'GA-09-C02', item: '上边线 1px --db-line', design: { value: '--db-line', source: SRC.foot }, rows: combos.map(c => {
      const row = colorRow(c, c.main.initial.foot.borderTopColor, DESIGN[c.theme].line)
      return { ...row, ok: row.ok && c.main.initial.foot.borderTopWidth === '1px' }
    }), evidence }),
    makeItem({ id: 'GA-09-C03', item: '摘要文字色 --db-muted', design: { value: '--db-muted', source: SRC.summary }, rows: combos.map(c => colorRow(c, c.main.initial.summary.color, DESIGN[c.theme].muted)), evidence }),
    // GA-09-C04「维护启用态 aria-pressed + accent/tint」随入口删除而作废：功能已移除，断言废止。
    // GA-09-C05「保存修改菜单项 accent 强调」随 ⋯ 菜单移除而作废：菜单项已不存在，直出按钮的强调色不在本轮冻结契约内。
    // 原文保留：item「「保存修改」菜单项 accent 强调」/ design「accent 文字 + 600（main-v2#L276 .maint-item.primary + #L1374）」。
  ]
  const fn = [
    makeItem({ id: 'GA-09-F01', item: '保存修改派发 update 并落库', design: { value: 'preview update → execute → 回读', source: 'execute-dml.ts#L22-L47' }, rows: combos.map(c => {
      const { update } = c.main
      const ok = update.op?.kind === 'update' && update.op?.values?.amount === '999.00' && update.cellText === '999.00' && update.sqlAfter > update.sqlBefore
      return { key: key(c), value: `${update.op?.kind} amount=${update.op?.values?.amount} → ${update.cellText} · 回读 ${update.sqlBefore}→${update.sqlAfter}`, diff: ok ? 0 : '未派发/未回读', ok }
    }), evidence }),
    makeItem({ id: 'GA-09-F02', item: '新增派发 insert 并落库', design: { value: 'preview insert → execute → 41 行', source: 'editable-grid-state.ts#L16-L20' }, rows: combos.map(c => {
      const { insert } = c.main
      const ok = insert.op?.kind === 'insert' && insert.op?.values?.customer_name === '新客户' && insert.summary.includes('41 行') && insert.lastRow.includes('新客户')
      return { key: key(c), value: `${insert.where} · ${insert.op?.kind} → ${insert.summary} · 末行 ${JSON.stringify(insert.lastRow)}`, diff: ok ? 0 : '未插入/未回读', ok }
    }), evidence }),
    makeItem({ id: 'GA-09-F03', item: 'CSV 真实下载', design: { value: 'query-loaded-40.csv', source: 'results.tsx#L13-L15' }, rows: combos.map(c => {
      const csv = c.main.csv
      const lines = (csv.content || '').split(/\r?\n/).filter(Boolean).length
      const ok = !csv.error && String(csv.name).endsWith('.csv') && lines >= 41 && csv.content.includes('customer_name')
      return { key: key(c), value: csv.error ? csv.error : `${csv.name} · ${lines} 行`, diff: ok ? 0 : '未下载/内容异常', ok }
    }), evidence }),
    makeItem({ id: 'GA-09-F04', item: 'JSON 真实下载', design: { value: 'query-loaded-40.json', source: 'results.tsx#L13-L15' }, rows: combos.map(c => {
      const json = c.main.json
      let parsed = null
      try { parsed = JSON.parse(json.content) } catch { parsed = null }
      // 导出契约为 {truncated, columns, rows}，不是裸数组。
      const ok = !json.error && String(json.name).endsWith('.json') && Array.isArray(parsed?.rows) && parsed.rows.length === 40 && String(parsed.rows[0]?.[0]) === '1' && (parsed.columns || []).includes('customer_name')
      return { key: key(c), value: json.error ? json.error : `${json.name} · ${Array.isArray(parsed?.rows) ? parsed.rows.length : 'invalid'} 行`, diff: ok ? 0 : '未下载/内容异常', ok }
    }), evidence }),
    makeItem({ id: 'GA-09-F05', item: '直出四个维护动作齐备，删除仍二次确认', design: { value: 'row-add/row-delete/row-save/row-discard 常驻；点删除出确认框、Esc 取消不产生 preview', source: `${SRC.actions} + 2026-11-15 冻结契约（data-db-action）` }, rows: combos.map(c => {
      const actions = c.main.after.buttons.filter(button => button.action).map(button => button.action)
      const complete = ['row-add', 'row-delete', 'row-save', 'row-discard'].every(action => actions.includes(action))
      const ok = complete && c.main.remove.deleteDialog && c.main.remove.deleteNoPreview
      return { key: key(c), value: `${actions.join(',') || '（无）'} · 删除弹窗 ${c.main.remove.deleteDialog}`, diff: ok ? 0 : `缺项 ${complete ? '无' : '有'} / 删除弹窗 ${c.main.remove.deleteDialog} / 取消产生 preview ${!c.main.remove.deleteNoPreview}`, ok }
    }), evidence }),
    // GA-09-F06「维护开关真实切换」随入口删除而作废：功能已移除，断言废止（无开启/关闭两态可量）。
    // GA-09-F07「不可维护点击有可见提示」随入口删除而作废：功能已移除，无点击目标；可见性由 L06 覆盖。
    makeItem({ id: 'GA-09-F08', item: '行数/耗时与实际结果一致', design: { value: '共 40/41 行 · 42 ms', source: SRC.summary }, rows: combos.map(c => {
      const ok = c.main.initial.summary?.visibleText === '共 40 行 · 42 ms' && c.main.insert.summary === '共 41 行 · 42 ms'
      return { key: key(c), value: `${c.main.initial.summary?.visibleText} → ${c.main.insert.summary}`, diff: ok ? 0 : '数值不一致', ok }
    }), evidence }),
    makeItem({ id: 'GA-09-F09', item: '页脚无设计外说明节点（含 title）', design: { value: '无该说明', source: SRC.hint }, rows: combos.map(c => {
      // 节点删除后 title 也不会存在；断言保留并改成判「不存在」，防止有人把说明偷偷加回页脚。
      const hint = c.main.initial.hint
      const ok = hint === null
      return { key: key(c), value: hint === null ? null : hint.title, diff: ok ? 0 : '说明节点仍在', ok }
    }), evidence }),
  ]
  const interaction = [
    makeItem({ id: 'GA-09-I01', item: '保存修改需确认，Esc 取消不提交', design: { value: '确认后提交', source: 'confirm-write-dialog.tsx' }, rows: combos.map(c => {
      const cancel = c.main.update.cancel
      const ok = cancel.dialog.length > 0 && cancel.previewBefore === cancel.previewAfter
      return { key: key(c), value: `弹窗 ${cancel.dialog.length > 0} · preview ${cancel.previewBefore}→${cancel.previewAfter}`, diff: ok ? 0 : '取消仍提交', ok }
    }), evidence }),
    makeItem({ id: 'GA-09-I02', item: '确认提交后自动回读刷新', design: { value: '提交 → 回读', source: 'sql-workspace-tab.tsx#L565-L568' }, rows: combos.map(c => {
      const { update } = c.main
      const ok = update.sqlAfter > update.sqlBefore && update.cellText === '999.00'
      return { key: key(c), value: `sqlCalls ${update.sqlBefore}→${update.sqlAfter} · ${update.cellText}`, diff: ok ? 0 : '未刷新', ok }
    }), evidence }),
    makeItem({ id: 'GA-09-I03', item: '新增真实点击产生草稿行', design: { value: '点击 → NEW 行', source: 'sql-workspace-tab.tsx#L527-L532' }, rows: combos.map(c => {
      const ok = c.main.insert.op?.kind === 'insert'
      return { key: key(c), value: `${c.main.insert.where} · ${c.main.insert.op?.kind}`, diff: ok ? 0 : '未产生草稿/未提交', ok }
    }), evidence }),
    // GA-09-I04「⋯ 菜单 Esc / 外部点击关闭」随 ⋯ 菜单移除而作废：菜单已不存在，断言废止。
    // 原文保留：item「⋯ 菜单 Esc / 外部点击关闭」/ design「可关闭（menu.tsx#L26-L29）」。
    // GA-09-I05「维护按钮 hover 底色」随入口删除而作废：功能已移除，断言废止。
    makeItem({ id: 'GA-09-I06', item: '页脚维护动作键盘 Tab 可达（导出动作在结果头）', design: { value: 'row-add/row-delete/row-save/row-discard', source: '键盘可达性（任务口径）+ 2026-11-15 冻结契约：CSV/JSON 只在结果头' }, rows: combos.map(c => {
      const tabs = c.main.update.tabs
      const actions = ['新增行', '删除行', '保存修改', '撤销修改']
      // 四个动作已直出：Tab 必须能到至少一个可用动作（禁用按钮不可聚焦），且不得在页脚重复导出 CSV/JSON。
      const ok = tabs.some(label => actions.includes(label)) && !tabs.includes('CSV') && !tabs.includes('JSON')
      return { key: key(c), value: tabs.filter(Boolean).join(' → '), diff: ok ? 0 : 'Tab 顺序缺失或仍在页脚重复导出', ok }
    }), evidence }),
    makeItem({ id: 'GA-09-I07', item: '窄档不可维护 title 可读（替代反馈）', design: { value: 'title=原因全文', source: SRC.reason }, rows: combos.map(c => {
      const ok = c.noCap.maint?.title === REASON && c.main.initial.maint === null
      return { key: key(c), value: c.noCap.maint?.title ?? null, diff: ok ? 0 : 'title 缺失/异常', ok }
    }), evidence }),
  ]
  const dimensions = { layout: dimension(layout), color: dimension(color), function: dimension(fn), interaction: dimension(interaction) }
  return {
    region: 'GA-09', title: '结果页脚', viewports: VIEWPORTS, themes: THEMES,
    dimensions,
    regionVerdict: Object.values(dimensions).some(section => section.verdict === 'FAIL') ? 'FAIL' : Object.values(dimensions).some(section => section.verdict === 'PASS') ? 'PASS' : 'N/A',
    evidence,
    entry: 'node scripts/region-ga08-09/index.mjs --region GA-09',
    pageErrors: errors,
  }
}
