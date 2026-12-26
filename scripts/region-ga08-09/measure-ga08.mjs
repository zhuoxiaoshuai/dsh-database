import { DESIGN, VIEWPORTS, THEMES, colorDelta, dimension, evidenceDir, evidenceRel, makeItem, openResultPage, round, sameColor, shot } from './shared.mjs'

const SRC = {
  bar: 'ui-redesign-main-v2.html#L410-L411（.findbar 高 26 / 底色 / 上边线）',
  field: 'ui-redesign-main-v2.html#L412-L413（.fb-field 172×20 / 边框 --db-line-strong）',
  input: 'ui-redesign-main-v2.html#L415（字号 11 / --db-text）',
  count: 'ui-redesign-main-v2.html#L416 + ui-redesign-spec-v2.html#L944（10px / min-width 34 / 右对齐）',
  btn: 'ui-redesign-main-v2.html#L417 + ui-redesign-spec-v2.html#L944（19×19）',
  hint: 'ui-redesign-main-v2.html#L421-L422（右侧 Esc 键帽 + 清除）',
  icon: 'ui-redesign-main-v2.html#L826（.fb-field 内 i-search 图标）',
  order: 'ui-redesign-spec-v2.html#L861（网格 → 查找条 26 → 详情条）',
  hits: 'ui-redesign-main-v2.html#L423-L424（普通命中仅底色 / 当前命中 2px warn）',
}

const INPUT = '.db-query-result-search-slot .db-grid-search-input'
const COUNT = '.db-query-result-search-slot .db-grid-search-count'
const FIELD = '.db-query-result-search-slot .db-grid-search-field'
const SLOT = '.db-query-result-grid > .db-query-result-search-slot'

async function readStyles(page) {
  return page.evaluate(({ SLOT, INPUT, COUNT, FIELD }) => {
    const slot = document.querySelector(SLOT)
    const input = document.querySelector(INPUT)
    const count = document.querySelector(COUNT)
    const field = document.querySelector(FIELD)
    const buttons = [...document.querySelectorAll(`${SLOT} .db-grid-search-btn`)]
    const hint = document.querySelector(`${SLOT} .db-grid-search-hint`)
    const kbd = hint?.querySelector('kbd')
    const scroll = document.querySelector('.db-query-result-grid .db-grid-scroll')
    const tokens = getComputedStyle(document.querySelector('.db-workbench'))
    const style = el => el ? getComputedStyle(el) : null
    const box = el => {
      if (!el) return null
      const rect = el.getBoundingClientRect()
      return { w: rect.width, h: rect.height, top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right }
    }
    const slotStyle = style(slot)
    return {
      slot: { box: box(slot), bg: slotStyle?.backgroundColor, borderTopWidth: slotStyle?.borderTopWidth, borderTopColor: slotStyle?.borderTopColor, paddingLeft: slotStyle?.paddingLeft, paddingRight: slotStyle?.paddingRight },
      field: box(field),
      icon: box(slot?.querySelector('.db-grid-search-field > svg')),
      input: { box: box(input), borderWidth: style(input)?.borderTopWidth, borderColor: style(input)?.borderColor, color: style(input)?.color, fontSize: style(input)?.fontSize, padding: `${style(input)?.paddingLeft} ${style(input)?.paddingRight}` },
      count: { box: box(count), minWidth: style(count)?.minWidth, textAlign: style(count)?.textAlign, fontSize: style(count)?.fontSize, color: style(count)?.color, text: count?.textContent ?? null },
      buttons: buttons.map(button => ({ box: box(button), label: button.getAttribute('aria-label') })),
      hint: { exists: !!hint, text: hint?.textContent ?? null, color: style(hint)?.color, fontSize: style(hint)?.fontSize, right: box(hint)?.right ?? null, kbdText: kbd?.textContent ?? null },
      scroll: box(scroll),
      iconCount: slot ? [...slot.querySelectorAll('svg')].filter(svg => !svg.closest('button')).length : 0,
      tokens: { bg: tokens.getPropertyValue('--db-bg').trim(), line: tokens.getPropertyValue('--db-line').trim(), lineStrong: tokens.getPropertyValue('--db-line-strong').trim(), text: tokens.getPropertyValue('--db-text').trim(), muted: tokens.getPropertyValue('--db-muted').trim(), placeholder: tokens.getPropertyValue('--db-placeholder').trim(), warn: tokens.getPropertyValue('--db-warn').trim(), warnTint: tokens.getPropertyValue('--db-warn-tint').trim(), hover: tokens.getPropertyValue('--db-hover').trim(), accent: tokens.getPropertyValue('--db-accent').trim() },
    }
  }, { SLOT, INPUT, COUNT, FIELD })
}

async function countText(page) {
  return (await page.locator(COUNT).textContent()) ?? ''
}

async function hitStyles(page) {
  return page.evaluate(() => {
    const normal = document.querySelector('td.is-cell-match:not(.is-cell-match-current)')
    const current = document.querySelector('td.is-cell-match-current')
    const shadow = el => el ? getComputedStyle(el).boxShadow : ''
    return { normalBg: normal ? getComputedStyle(normal).backgroundColor : '', normalShadow: shadow(normal), currentShadow: shadow(current), currentBg: current ? getComputedStyle(current).backgroundColor : '' }
  })
}

async function pressCtrlF(page, selector) {
  await page.locator(selector).first().focus()
  await page.keyboard.press('Control+f')
  return page.evaluate(() => document.activeElement === document.querySelector('.db-query-result-search-slot .db-grid-search-input'))
}

/** Esc 会临时关闭查找条（用户裁决 2026-11-14），后续流程开始前用 Ctrl+F 重新打开。 */
async function ensureSearchOpen(page) {
  if (await page.locator(INPUT).isVisible()) return
  await page.locator('.db-query-result-grid .db-grid-scroll').focus()
  await page.keyboard.press('Control+f')
  await page.waitForTimeout(80)
}

async function runFindFlow(page) {
  await ensureSearchOpen(page)
  const input = page.getByLabel('在当前结果中查找')
  const out = {}
  await input.click()
  await input.pressSequentially('待支付', { delay: 15 })
  out.afterType = await countText(page)
  out.hitCount = await page.locator('td.is-cell-match').count()
  await page.keyboard.type('Z')
  out.zero = await countText(page)
  await page.keyboard.press('Backspace')
  out.restored = await countText(page)
  await page.getByRole('button', { name: '关闭查找' }).click()
  // 条尾「Esc 清除」提示与清除按钮已按用户 2026-11-15 裁决删除：关闭钮 = 清空查询并收起，
  // 条卸载后输入框读不到值（catch 回 ''），命中高亮应同时归零。
  out.afterClear = await page.locator('.db-grid-search-input').inputValue().catch(() => '') ?? ''
  out.clearHits = await page.locator('td.is-cell-match').count()
  return out
}

async function runCtrlFlow(page) {
  const out = {}
  out.fromGrid = await pressCtrlF(page, '.db-grid-scroll')
  await page.keyboard.press('Escape')
  out.fromHead = await pressCtrlF(page, '.db-query-result-head [role="tab"]')
  await page.keyboard.press('Escape')
  out.fromFoot = await pressCtrlF(page, '.db-query-result-foot button')
  await page.keyboard.press('Escape')
  await ensureSearchOpen(page)
  const input = page.getByLabel('在当前结果中查找')
  await input.fill('待支付')
  await page.locator('.db-grid-scroll').focus()
  await page.keyboard.press('Control+f')
  out.selectAll = await page.evaluate(() => {
    const el = document.activeElement
    return el?.classList.contains('db-grid-search-input') ? [el.selectionStart, el.selectionEnd, el.value.length] : null
  })
  await page.keyboard.press('Escape')
  out.esc = await page.evaluate(() => {
    const active = document.activeElement
    return {
      onGrid: !!active?.classList.contains('db-grid-scroll'),
      query: document.querySelector('.db-query-result-search-slot .db-grid-search-input')?.value ?? null,
      // 关闭后查找条不可见（保留 DOM 但 display:none；这里读真实可见性，不看节点是否存在）。
      visible: (() => { const el = document.querySelector('.db-query-result-search-slot .db-grid-search'); return !!el && el.getClientRects().length > 0 })(),
    }
  })
  return out
}

async function runStepFlow(page) {
  await ensureSearchOpen(page)
  const input = page.getByLabel('在当前结果中查找')
  const out = {}
  await input.fill('待支付')
  for (let index = 0; index < 5; index += 1) await page.getByLabel('下一条').click()
  out.sixth = await countText(page)
  out.scroll = await page.evaluate(() => {
    const cell = document.querySelector('.is-cell-match-current')
    const scroller = document.querySelector('.db-query-result-grid .db-grid-scroll')
    if (!cell || !scroller) return null
    const a = cell.getBoundingClientRect(), b = scroller.getBoundingClientRect()
    return { row: cell.getAttribute('data-row'), scrollTop: scroller.scrollTop, visible: a.top >= b.top - 1 && a.bottom <= b.bottom + 1 }
  })
  await page.getByLabel('上一条').click()
  out.fifth = await countText(page)
  await input.focus()
  await page.keyboard.press('Enter')
  out.enter = await countText(page)
  await page.keyboard.press('Shift+Enter')
  out.shiftEnter = await countText(page)
  await page.getByLabel('下一条').hover()
  await page.waitForTimeout(200)
  out.hoverBg = await page.evaluate(() => getComputedStyle(document.querySelector('.db-grid-search-btn[aria-label="下一条"]')).backgroundColor)
  return out
}

async function measureCombo(browser, { port, width, theme }) {
  const { page, errors } = await openResultPage(browser, { port, width, theme })
  try {
    const styles = await readStyles(page)
    const emptyCount = await countText(page)
    const find = await runFindFlow(page)
    const ctrl = await runCtrlFlow(page)
    const step = await runStepFlow(page)
    const hits = await hitStyles(page)
    // 键盘触发 Ctrl+F 后再读焦点样式：程序化 focus 只有在键盘模态下才会命中 :focus-visible。
    await page.locator('.db-query-result-grid .db-grid-scroll').focus()
    await page.keyboard.press('Control+f')
    await page.waitForTimeout(80)
    const focus = await page.evaluate(() => {
      const el = document.querySelector('.db-query-result-search-slot .db-grid-search-input')
      if (!el) return null
      const style = getComputedStyle(el)
      const container = el.closest('.db-grid-search')
      const cstyle = container ? getComputedStyle(container) : null
      return {
        active: document.activeElement === el,
        focusVisible: el.matches(':focus-visible'),
        outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, outlineColor: style.outlineColor,
        borderColor: style.borderTopColor,
        containerBorder: cstyle?.borderTopColor ?? null, containerBorderWidth: cstyle?.borderTopWidth ?? null,
      }
    })
    await page.getByLabel('在当前结果中查找').fill('待支付')
    await page.getByLabel('下一条').click()
    const evidence = await shot(page, evidenceDir('GA-08'), evidenceRel('GA-08'), `GA-08-${width}-${theme}.png`)
    return { raw: { styles, emptyCount, find, ctrl, step, hits, focus }, evidence, errors }
  } finally {
    await page.close()
  }
}

function sizeRow(combo, value, want) {
  const numeric = Number.parseFloat(value)
  return { key: `${combo.width}/${combo.theme}`, value: round(numeric), diff: round(numeric - want), ok: Math.abs(numeric - want) <= 0.5 }
}

function colorRow(combo, value, want) {
  const delta = colorDelta(value, want)
  return { key: `${combo.width}/${combo.theme}`, value, diff: delta, ok: delta === 0 }
}

export async function verifyGa08({ browser, port }) {
  const combos = []
  for (const width of VIEWPORTS) for (const theme of THEMES) combos.push({ width, theme, ...(await measureCombo(browser, { port, width, theme })) })
  const evidence = [...new Set(combos.map(combo => combo.evidence))]
  const errors = combos.flatMap(combo => combo.errors)
  const layout = [
    makeItem({ id: 'GA-08-L01', item: '查找条高度 26', design: { value: 26, source: SRC.bar }, rows: combos.map(c => sizeRow(c, c.raw.styles.slot.box.h, 26)), evidence }),
    makeItem({ id: 'GA-08-L02', item: '外层水平内边距 8', design: { value: 8, source: SRC.bar }, rows: combos.map(c => sizeRow(c, c.raw.styles.slot.paddingLeft, 8)), evidence }),
    makeItem({ id: 'GA-08-L03', item: '字段容器 172×20（含图标/输入/计数）', design: { value: '172×20', source: SRC.field }, rows: combos.map(c => {
      // 元素身份修正：设计 .fb-field 是 172×20 的字段容器（输入框的边框带），不是孤立的 input。
      // 同时要求 input / count / icon 都在容器内，避免「容器 172」掩盖输入框被压窄（原 input 172 的真实约束会丢失）。
      const field = c.raw.styles.field
      if (!field) return { key: `${c.width}/${c.theme}`, value: '字段容器缺失', diff: '不可读', ok: false }
      const inside = [c.raw.styles.input.box, c.raw.styles.count.box, c.raw.styles.icon].every(box => box && box.left >= field.left - 0.5 && box.right <= field.right + 0.5 && box.top >= field.top - 0.5 && box.bottom <= field.bottom + 0.5)
      return { key: `${c.width}/${c.theme}`, value: `${round(field.w)}×${round(field.h)}`, diff: `${round(field.w - 172)}/${round(field.h - 20)}${inside ? '' : '/子件越界'}`, ok: Math.abs(field.w - 172) <= 0.5 && Math.abs(field.h - 20) <= 0.5 && inside }
    }), evidence }),
    makeItem({ id: 'GA-08-L04', item: '上/下条按钮 19×19', design: { value: '19×19', source: SRC.btn }, rows: combos.map(c => {
      const sizes = c.raw.styles.buttons.map(button => `${round(button.box.w)}×${round(button.box.h)}`)
      return { key: `${c.width}/${c.theme}`, value: sizes.join(' / '), diff: sizes.every(size => size === '19×19') ? 0 : '≠19×19', ok: sizes.length === 2 && sizes.every(size => size === '19×19') }
    }), evidence }),
    makeItem({ id: 'GA-08-L05', item: '计数块 min-width 34 / 右对齐', design: { value: '34 / right', source: SRC.count }, rows: combos.map(c => {
      const minWidth = Number.parseFloat(c.raw.styles.count.minWidth)
      const ok = minWidth === 34 && c.raw.styles.count.textAlign === 'right'
      return { key: `${c.width}/${c.theme}`, value: `${round(minWidth)} / ${c.raw.styles.count.textAlign}`, diff: ok ? 0 : '≠34/right', ok }
    }), evidence }),
    makeItem({ id: 'GA-08-L06', item: '输入框内搜索图标', design: { value: '1 个 i-search', source: SRC.icon }, rows: combos.map(c => {
      const count = c.raw.styles.iconCount
      return { key: `${c.width}/${c.theme}`, value: count, diff: count - 1, ok: count >= 1 }
    }), evidence }),
    makeItem({ id: 'GA-08-L07', item: '条尾不再渲染 Esc 键帽与「清除」提示', design: { value: '不渲染（用户 2026-11-15 裁决）', source: SRC.hint }, rows: combos.map(c => {
      const hint = c.raw.styles.hint
      const ok = !hint.exists
      return { key: `${c.width}/${c.theme}`, value: hint.exists ? `${hint.kbdText} + ${hint.text}` : '已删除', diff: ok ? 0 : '提示仍在', ok }
    }), evidence }),
    makeItem({ id: 'GA-08-L08', item: '查找条位于网格底边之下', design: { value: '网格 → 查找条', source: SRC.order }, rows: combos.map(c => {
      const ok = c.raw.styles.slot.box.top >= c.raw.styles.scroll.bottom - 1
      return { key: `${c.width}/${c.theme}`, value: `${round(c.raw.styles.slot.box.top)} / 网格底 ${round(c.raw.styles.scroll.bottom)}`, diff: round(c.raw.styles.slot.box.top - c.raw.styles.scroll.bottom), ok }
    }), evidence }),
    makeItem({ id: 'GA-08-L09', item: '空查询时计数不渲染数字', design: { value: '空文本', source: '任务口径（设计稿仅绘制有命中态）' }, rows: combos.map(c => {
      const text = c.raw.emptyCount
      return { key: `${c.width}/${c.theme}`, value: JSON.stringify(text), diff: text === '' ? 0 : text, ok: text === '' }
    }), evidence }),
  ]
  const color = [
    makeItem({ id: 'GA-08-C01', item: '条底色 --db-bg', design: { value: '--db-bg', source: SRC.bar }, rows: combos.map(c => colorRow(c, c.raw.styles.slot.bg, DESIGN[c.theme].bg)), evidence }),
    makeItem({ id: 'GA-08-C02', item: '上边线 1px --db-line', design: { value: '--db-line', source: SRC.bar }, rows: combos.map(c => ({ ...colorRow(c, c.raw.styles.slot.borderTopColor, DESIGN[c.theme].line), ok: colorRow(c, c.raw.styles.slot.borderTopColor, DESIGN[c.theme].line).ok && c.raw.styles.slot.borderTopWidth === '1px' })), evidence }),
    makeItem({ id: 'GA-08-C03', item: '输入框边框色 #B9C4D2（深色 #616B79）', design: { value: '#B9C4D2 / #616B79', source: SRC.field }, rows: combos.map(c => ({ ...colorRow(c, c.raw.styles.input.borderColor, DESIGN[c.theme].lineStrong), ok: colorRow(c, c.raw.styles.input.borderColor, DESIGN[c.theme].lineStrong).ok && c.raw.styles.input.borderWidth === '1px' })), evidence }),
    makeItem({ id: 'GA-08-C04', item: '输入文字色 --db-text', design: { value: '--db-text', source: SRC.input }, rows: combos.map(c => colorRow(c, c.raw.styles.input.color, DESIGN[c.theme].text)), evidence }),
    makeItem({ id: 'GA-08-C05', item: '计数文字色 --db-muted', design: { value: '--db-muted', source: SRC.count }, rows: combos.map(c => colorRow(c, c.raw.styles.count.color, DESIGN[c.theme].muted)), evidence }),
    makeItem({ id: 'GA-08-C06', item: '条尾提示已删除（不再有提示文字色）', design: { value: '不渲染（用户 2026-11-15 裁决）', source: SRC.hint }, rows: combos.map(c => ({ key: `${c.width}/${c.theme}`, value: c.raw.styles.hint.exists ? c.raw.styles.hint.color : '已删除', diff: c.raw.styles.hint.exists ? '提示仍在' : 0, ok: !c.raw.styles.hint.exists })), evidence }),
    makeItem({ id: 'GA-08-C07', item: '普通命中底色 --db-warn-tint', design: { value: '--db-warn-tint', source: SRC.hits }, rows: combos.map(c => colorRow(c, c.raw.hits.normalBg, DESIGN[c.theme].warnTint)), evidence }),
    makeItem({ id: 'GA-08-C08', item: '普通命中无描边', design: { value: '无描边', source: SRC.hits }, rows: combos.map(c => {
      const shadow = c.raw.hits.normalShadow
      return { key: `${c.width}/${c.theme}`, value: shadow || 'none', diff: shadow === 'none' ? 0 : '额外 1px 内描边', ok: shadow === 'none' }
    }), evidence }),
    makeItem({ id: 'GA-08-C09', item: '当前命中 2px --db-warn 内描边', design: { value: '2px --db-warn', source: SRC.hits }, rows: combos.map(c => {
      const shadow = c.raw.hits.currentShadow
      const ok = /inset/.test(shadow) && /2px/.test(shadow) && sameColor(shadow, DESIGN[c.theme].warn)
      return { key: `${c.width}/${c.theme}`, value: shadow, diff: ok ? 0 : '非 2px warn', ok }
    }), evidence }),
  ]
  const fn = [
    makeItem({ id: 'GA-08-F01', item: '输入「待支付」产生命中', design: { value: '1/6 · 6 格', source: SRC.count }, rows: combos.map(c => {
      const ok = c.raw.find.afterType === '1/6' && c.raw.find.hitCount === 6
      return { key: `${c.width}/${c.theme}`, value: `${c.raw.find.afterType} · ${c.raw.find.hitCount} 格`, diff: ok ? 0 : '计数/命中不一致', ok }
    }), evidence }),
    makeItem({ id: 'GA-08-F02', item: '无命中显示 0/0', design: { value: '0/0', source: 'spec-v2#L944 计数语义' }, rows: combos.map(c => ({ key: `${c.width}/${c.theme}`, value: c.raw.find.zero, diff: c.raw.find.zero === '0/0' ? 0 : c.raw.find.zero, ok: c.raw.find.zero === '0/0' })), evidence }),
    makeItem({ id: 'GA-08-F03', item: '退格删除后命中恢复', design: { value: '1/6', source: 'spec-v2#L944 计数语义' }, rows: combos.map(c => ({ key: `${c.width}/${c.theme}`, value: c.raw.find.restored, diff: c.raw.find.restored === '1/6' ? 0 : c.raw.find.restored, ok: c.raw.find.restored === '1/6' })), evidence }),
    makeItem({ id: 'GA-08-F04', item: '关闭钮清空查询与高亮', design: { value: '空 + 0 命中', source: '用户 2026-11-15 裁决（清除按钮退役，×/Esc 清空并收起）' }, rows: combos.map(c => {
      const ok = c.raw.find.afterClear === '' && c.raw.find.clearHits === 0
      return { key: `${c.width}/${c.theme}`, value: `${JSON.stringify(c.raw.find.afterClear)} · ${c.raw.find.clearHits} 格`, diff: ok ? 0 : '未清空', ok }
    }), evidence }),
    makeItem({ id: 'GA-08-F05', item: '上一条/下一条切换计数', design: { value: '6/6 → 5/6', source: SRC.btn }, rows: combos.map(c => {
      const ok = c.raw.step.sixth === '6/6' && c.raw.step.fifth === '5/6'
      return { key: `${c.width}/${c.theme}`, value: `${c.raw.step.sixth} → ${c.raw.step.fifth}`, diff: ok ? 0 : '计数未切换', ok }
    }), evidence }),
  ]
  const interaction = [
    makeItem({ id: 'GA-08-I01', item: 'Ctrl+F：网格内焦点打开并聚焦', design: { value: '打开 + 聚焦', source: 'query-result-grid.tsx L101-L109（覆盖 L98 焦点范围）' }, rows: combos.map(c => ({ key: `${c.width}/${c.theme}`, value: c.raw.ctrl.fromGrid, diff: c.raw.ctrl.fromGrid ? 0 : '未打开/未聚焦', ok: c.raw.ctrl.fromGrid })), evidence }),
    makeItem({ id: 'GA-08-I02', item: 'Ctrl+F：结果头焦点打开并聚焦', design: { value: '打开 + 聚焦', source: 'query-result-grid.tsx L101-L109' }, rows: combos.map(c => ({ key: `${c.width}/${c.theme}`, value: c.raw.ctrl.fromHead, diff: c.raw.ctrl.fromHead ? 0 : '未打开/未聚焦', ok: c.raw.ctrl.fromHead })), evidence }),
    makeItem({ id: 'GA-08-I03', item: 'Ctrl+F：页脚焦点打开并聚焦', design: { value: '打开 + 聚焦', source: 'query-result-grid.tsx L101-L109' }, rows: combos.map(c => ({ key: `${c.width}/${c.theme}`, value: c.raw.ctrl.fromFoot, diff: c.raw.ctrl.fromFoot ? 0 : '未打开/未聚焦', ok: c.raw.ctrl.fromFoot })), evidence }),
    makeItem({ id: 'GA-08-I04', item: 'Ctrl+F 全选已有查询文本', design: { value: '选中全文', source: 'grid-search/bar.tsx L18-L22' }, rows: combos.map(c => {
      const selection = c.raw.ctrl.selectAll
      const ok = Array.isArray(selection) && selection[0] === 0 && selection[1] === selection[2] && selection[2] === 3
      return { key: `${c.width}/${c.theme}`, value: JSON.stringify(selection), diff: ok ? 0 : '未全选', ok }
    }), evidence }),
    makeItem({ id: 'GA-08-I05', item: 'Esc 关闭并回焦网格', design: { value: '清空 + 关闭 + 焦点回网格', source: 'query-result-grid.tsx L129-L133' }, rows: combos.map(c => {
      const ok = c.raw.ctrl.esc?.onGrid === true && c.raw.ctrl.esc?.query === null && c.raw.ctrl.esc?.visible === false
      return { key: `${c.width}/${c.theme}`, value: `onGrid=${c.raw.ctrl.esc?.onGrid} / query=${JSON.stringify(c.raw.ctrl.esc?.query)} / visible=${c.raw.ctrl.esc?.visible}`, diff: ok ? 0 : '未关闭/未回焦/未清空', ok }
    }), evidence }),
    makeItem({ id: 'GA-08-I07', item: 'Enter / Shift+Enter 切换命中', design: { value: '6/6 ↔ 5/6', source: 'grid-search/bar.tsx L37-L41' }, rows: combos.map(c => {
      const ok = c.raw.step.enter === '6/6' && c.raw.step.shiftEnter === '5/6'
      return { key: `${c.width}/${c.theme}`, value: `${c.raw.step.enter} / ${c.raw.step.shiftEnter}`, diff: ok ? 0 : '键盘未切换', ok }
    }), evidence }),
    makeItem({ id: 'GA-08-I08', item: '上下条按钮 hover 底色 --db-hover', design: { value: '--db-hover', source: 'ui-redesign-main-v2.html#L418' }, rows: combos.map(c => colorRow(c, c.raw.step.hoverBg, DESIGN[c.theme].hover)), evidence }),
    makeItem({ id: 'GA-08-I09', item: '输入框键盘焦点可见', design: { value: '2px --db-accent 焦点指示', source: 'ui-redesign-main-v2.html#L414（设计用容器边框变色承载）' }, rows: combos.map(c => {
      const focus = c.raw.focus
      const outline = focus?.outlineStyle === 'solid' && focus.outlineWidth === '2px' && sameColor(focus.outlineColor, DESIGN[c.theme].accent)
      const border = sameColor(focus?.containerBorder, DESIGN[c.theme].accent) || sameColor(focus?.borderColor, DESIGN[c.theme].accent)
      const ok = focus?.active === true && (outline || border)
      return { key: `${c.width}/${c.theme}`, value: `${focus?.active} · focus-visible ${focus?.focusVisible} · outline ${focus?.outlineWidth} ${focus?.outlineStyle} ${focus?.outlineColor} · 边框 ${focus?.borderColor}`, diff: ok ? 0 : '无可见焦点指示', ok }
    }), evidence }),
  ]
  const dimensions = { layout: dimension(layout), color: dimension(color), function: dimension(fn), interaction: dimension(interaction) }
  return {
    region: 'GA-08', title: '网格查找条', viewports: VIEWPORTS, themes: THEMES,
    dimensions,
    regionVerdict: Object.values(dimensions).some(section => section.verdict === 'FAIL') ? 'FAIL' : Object.values(dimensions).some(section => section.verdict === 'PASS') ? 'PASS' : 'N/A',
    evidence,
    entry: 'node scripts/region-ga08-09/index.mjs --region GA-08',
    pageErrors: errors,
  }
}
