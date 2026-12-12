/**
 * GA-03 页签条：页签本体、激活态、脏点、关闭位、溢出滚动、右端动作。
 * 交互项全部为真实键鼠事件；脏点使用真实 WorkspaceTabs 探针覆盖 dirty 状态。
 */
import { getBox, getStyles, normalizeColors, hexToRgba, colorDiff, diffOf, waitStable, round } from './measure.mjs'
import { UI } from '../lib/ui-contract.mjs'

// 色值与刻度统一取自 scripts/lib/ui-contract.mjs（唯一真源）。
const TOKENS = {
  light: { panel: '#FFFFFF', nav: '#EEF2F7', hover: '#F1F5FA', lineStrong: '#C9D4DF', accent: '#2563EB', text: '#1B242E', muted: '#55616E', warn: '#9A4A08' },
  dark: { panel: '#1D222A', nav: '#222831', hover: '#2A313B', lineStrong: '#4A5460', accent: '#6BAAFF', text: '#F3F6FA', muted: '#B7C1CD', warn: '#F0B75E' },
}

const TAB_SOURCE = {
  height: `视觉口径：页签条满高 ${UI.tabs.strip}px`,
  minWidth: 'spec-v2#L605 / #L935（min-width:100px）',
  maxWidth: 'spec-v2#L605 / #L936（max-width:240px，最长 ≈229）',
}

async function color(page, selector, prop, pseudo = '') {
  const styles = await getStyles(page, selector, [prop], pseudo)
  const [rgba] = await normalizeColors(page, [styles ? styles[prop] : ''])
  return { rgba, text: styles ? styles[prop] : '' }
}

async function tabStats(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('#app .db-query-tab')).map(tab => {
    const label = tab.querySelector('.db-task-label')
    const style = label ? getComputedStyle(label) : undefined
    const rect = tab.getBoundingClientRect()
    return {
      text: (label?.textContent || '').trim(), width: rect.width, height: rect.height,
      labelWidth: label?.getBoundingClientRect().width || 0, labelScroll: label?.scrollWidth || 0,
      labelMaxWidth: style?.maxWidth || '', ellipsis: style?.textOverflow || '',
      active: tab.classList.contains('is-active'),
    }
  }))
}

async function closeGeometry(page, scope = '#app') {
  return page.evaluate(sel => {
    const button = document.querySelector(`${sel} .db-query-tab.is-active .db-icon-button[aria-label="关闭页签"]`)
    if (!button) return null
    const rect = button.getBoundingClientRect()
    const icon = button.querySelector('svg')?.getBoundingClientRect()
    const points = [[rect.left - 1, rect.top + rect.height / 2], [rect.right + 1, rect.top + rect.height / 2], [rect.left + rect.width / 2, rect.top - 1], [rect.left + rect.width / 2, rect.bottom + 1]]
    const hits = points.map(([x, y]) => { const node = document.elementFromPoint(x, y); return !!node && (node === button || button.contains(node)) })
    return {
      width: rect.width, height: rect.height, iconWidth: icon?.width || 0, iconHeight: icon?.height || 0, hits,
      labels: { aria: button.getAttribute('aria-label'), title: button.getAttribute('title') },
    }
  }, scope)
}

export async function measureGa03(ctx) {
  const { page, viewport, theme, record, shot } = ctx
  const key = `${viewport}:${theme}`
  const tokens = TOKENS[theme]

  await measureFew(page, { record, viewport, theme, key, tokens, shot, stripShot: await shot('strip', '#app .db-task-strip') })

  await page.evaluate(() => window.fixture.mount({ tabs: 'many' }))
  await waitStable(page)
  if (theme === 'light') await measureOverflowLayout(page, { record, viewport, stripShot: await shot('strip-many', '#app .db-task-strip') })
  await measureOverflowActions(page, { record, key })
  await measureProbe(page, { record, key, tokens, shot })
  await page.evaluate(() => window.fixture.mount({ tabs: 'few' }))
  await waitStable(page)
}

/** 无溢出基线：26 满高、最小宽、关闭位、颜色、点击/键盘。 */
async function measureFew(page, { record, viewport, theme, key, tokens, shot, stripShot }) {
  const tabs = await tabStats(page)
  const strip = await getBox(page, '#app .db-task-strip')
  const short = tabs.find(tab => tab.text === 'SQL 1') || tabs[0]
  const close = await closeGeometry(page)

  if (theme === 'light') {
    record.add('layout', { id: 'GA-03-L01', item: '页签条高度', designValue: `${UI.tabs.strip}px`, designSource: TAB_SOURCE.height, measured: { [viewport]: round(strip?.height) }, diff: round(diffOf(strip?.height, UI.tabs.strip)), verdict: diffOf(strip?.height, UI.tabs.strip) <= 0.5 ? 'PASS' : 'FAIL', evidence: stripShot })
    record.add('layout', { id: 'GA-03-L02', item: '页签本体高度（满高）', designValue: `${UI.tabs.strip}px`, designSource: TAB_SOURCE.height, measured: { [viewport]: round(short?.height) }, diff: round(diffOf(short?.height, UI.tabs.strip)), verdict: diffOf(short?.height, UI.tabs.strip) <= 0.5 ? 'PASS' : 'FAIL', evidence: stripShot })
  }
  record.add('layout', { id: 'GA-03-L03', item: '页签最小宽', designValue: '100px', designSource: TAB_SOURCE.minWidth, measured: { [key]: `SQL 1 = ${round(short?.width)}` }, diff: round(diffOf(short?.width, 100)), verdict: diffOf(short?.width, 100) <= 0.5 ? 'PASS' : 'FAIL', evidence: stripShot })
  record.add('layout', { id: 'GA-03-L04', item: '关闭按钮视觉尺寸', designValue: '20×20', designSource: 'v4 裁决 style.css#L24；spec-v2#L601 旁注', measured: { [key]: `${round(close?.width)}×${round(close?.height)}` }, diff: round(Math.max(diffOf(close?.width, 20), diffOf(close?.height, 20))), verdict: Math.max(diffOf(close?.width, 20), diffOf(close?.height, 20)) <= 0.5 ? 'PASS' : 'FAIL', evidence: stripShot })
  record.add('layout', { id: 'GA-03-L05', item: '关闭按钮命中区 24×24（四角探针）', designValue: '24×24', designSource: 'spec-v2#L601 / #L937（::before inset:-2px）', measured: { [key]: close ? close.hits.map(hit => (hit ? '中' : '空')).join('') : '无关闭按钮' }, diff: null, verdict: close && close.hits.every(Boolean) ? 'PASS' : 'FAIL', evidence: stripShot })
  record.add('layout', { id: 'GA-03-L06', item: '关闭图标尺寸', designValue: '14×14', designSource: 'v4 裁决 style.css#L23–L26；spec-v2#L601', measured: { [key]: `${round(close?.iconWidth)}×${round(close?.iconHeight)}` }, diff: round(Math.max(diffOf(close?.iconWidth, 14), diffOf(close?.iconHeight, 14))), verdict: Math.max(diffOf(close?.iconWidth, 14), diffOf(close?.iconHeight, 14)) <= 0.5 ? 'PASS' : 'FAIL', evidence: stripShot })
  record.add('function', { id: 'GA-03-F01', item: '关闭按钮可访问名', designValue: 'aria-label=关闭页签', designSource: 'spec-v2#L934', measured: { [key]: close ? `aria=${close.labels.aria}，title=${close.labels.title}` : '缺失' }, diff: null, verdict: close?.labels.aria === '关闭页签' && (close?.labels.title || '').startsWith('关闭') ? 'PASS' : 'FAIL', evidence: '' })

  await measureTabColors(page, { record, key, tokens })

  const sql2 = page.locator('#app .db-query-tab').filter({ has: page.locator('.db-task-label', { hasText: /^SQL 2$/ }) }).first()
  await sql2.hover()
  // 页签底色有 140ms 过渡，等过渡结束再取色。
  await page.waitForTimeout(240)
  const hoverClose = await page.evaluate(() => {
    const tab = Array.from(document.querySelectorAll('#app .db-query-tab')).find(node => (node.querySelector('.db-task-label')?.textContent || '').trim() === 'SQL 2')
    const button = tab?.querySelector('.db-icon-button[aria-label="关闭页签"]')
    // 未激活页签自身背景透明，视觉底色继承自 .db-task-strip，需向上取有效底色。
    let bgNode = tab, bg = ''
    while (bgNode && (!bg || bg === 'rgba(0, 0, 0, 0)')) { bg = getComputedStyle(bgNode).backgroundColor; bgNode = bgNode.parentElement }
    return { visibility: button ? getComputedStyle(button).visibility : 'missing', tabBg: bg, tabHover: !!tab?.matches(':hover') }
  })
  const hoverRgba = (await normalizeColors(page, [hoverClose.tabBg]))[0]
  const hoverDiff = colorDiff(hoverRgba, hexToRgba(tokens.hover))
  record.add('interaction', { id: 'GA-03-I01', item: '悬停未激活页签：关闭位显现', designValue: '关闭位默认隐藏，悬停显现', designSource: 'main-v2#L403；style.css#L1175–L1176', measured: { [key]: `${hoverClose.tabHover ? 'hover 命中' : 'hover 未命中'}，关闭位 ${hoverClose.visibility}` }, diff: null, verdict: hoverClose.tabHover && hoverClose.visibility === 'visible' ? 'PASS' : 'FAIL', evidence: await shot('hover', '#app .db-task-strip') })
  record.add('color', { id: 'GA-03-C06', item: '页签悬停底色', designValue: tokens.hover, designSource: 'main-v2#L93（.tab:hover --db-hover）', measured: { [key]: hoverClose.tabBg }, diff: Number.isNaN(hoverDiff) ? null : hoverDiff, verdict: hoverDiff <= 1 ? 'PASS' : 'FAIL', evidence: '' })

  // 关闭位默认 visibility:hidden，Playwright 的可操作性等待会超时；改用真实指针坐标悬停。
  const closePoint = await page.evaluate(() => {
    const tab = Array.from(document.querySelectorAll('#app .db-query-tab')).find(node => (node.querySelector('.db-task-label')?.textContent || '').trim() === 'SQL 2')
    const rect = tab?.querySelector('.db-icon-button[aria-label="关闭页签"]')?.getBoundingClientRect()
    return rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null
  })
  if (closePoint) await page.mouse.move(closePoint.x, closePoint.y)
  await page.waitForTimeout(240)
  const closeHover = await page.evaluate(() => {
    const tab = Array.from(document.querySelectorAll('#app .db-query-tab')).find(node => (node.querySelector('.db-task-label')?.textContent || '').trim() === 'SQL 2')
    const button = tab?.querySelector('.db-icon-button[aria-label="关闭页签"]')
    if (!button) return null
    return { bg: getComputedStyle(button).backgroundColor, hover: button.matches(':hover'), visible: getComputedStyle(button).visibility }
  })
  const closeHoverRgba = (await normalizeColors(page, [closeHover?.bg || '']))[0]
  const closeHoverDiff = colorDiff(closeHoverRgba, hexToRgba(tokens.lineStrong))
  record.add('color', { id: 'GA-03-C07', item: '关闭按钮悬停底色', designValue: tokens.lineStrong, designSource: 'spec-v2#L603（hover 底色 --db-line-strong）', measured: { [key]: closeHover ? `${closeHover.bg}（hover=${closeHover.hover}，${closeHover.visible}）` : '未命中关闭位' }, diff: Number.isNaN(closeHoverDiff) ? null : closeHoverDiff, verdict: closeHoverDiff <= 1 ? 'PASS' : 'FAIL', evidence: '' })
  await page.mouse.move(0, 0)

  const beforeActive = (await tabStats(page)).find(tab => tab.active)?.text || ''
  await page.locator('#app .db-query-tab:not(.is-active)').first().click({ position: { x: 30, y: 13 } })
  await page.waitForTimeout(120)
  const afterActive = (await tabStats(page)).find(tab => tab.active)?.text || ''
  record.add('function', { id: 'GA-03-F02', item: '点击页签切换激活', designValue: '点击即激活', designSource: 'main-v2#L94', measured: { [key]: `${beforeActive} → ${afterActive}` }, diff: null, verdict: beforeActive && afterActive && beforeActive !== afterActive ? 'PASS' : 'FAIL', evidence: '' })

  const focused = await tabTo(page, { selector: '#app .db-query-tab button[role=tab]' })
  const focusStyle = focused ? await page.evaluate(() => {
    const el = document.activeElement
    const style = el ? getComputedStyle(el) : undefined
    return { visible: !!el?.matches?.(':focus-visible'), outlineWidth: style?.outlineWidth || '', outlineColor: style?.outlineColor || '' }
  }) : null
  record.add('interaction', { id: 'GA-03-I02', item: '键盘 Tab 聚焦页签并有可见焦点环', designValue: ':focus-visible 2px --db-accent', designSource: 'style.css#L68 / #L883 键盘可达性', measured: { [key]: focused ? `focus-visible=${focusStyle.visible}，outline=${focusStyle.outlineWidth} ${focusStyle.outlineColor}` : 'Tab 60 次未聚焦到页签' }, diff: null, verdict: focused && focusStyle.visible && parseFloat(focusStyle.outlineWidth) >= 2 ? 'PASS' : 'FAIL', evidence: '' })

  const beforeArrow = (await tabStats(page)).find(tab => tab.active)?.text || ''
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(120)
  const afterArrow = (await tabStats(page)).find(tab => tab.active)?.text || ''
  record.add('function', { id: 'GA-03-F03', item: '键盘 ←/→ 切换页签', designValue: '方向键移动并激活', designSource: 'workspace-tabs.tsx#L26–L30；spec-v2#L934', measured: { [key]: `${beforeArrow} → ${afterArrow}` }, diff: null, verdict: beforeArrow !== afterArrow ? 'PASS' : 'FAIL', evidence: '' })

  const countBefore = (await tabStats(page)).length
  const closeTarget = await page.evaluate(() => {
    const tab = Array.from(document.querySelectorAll('#app .db-query-tab')).find(node => (node.querySelector('.db-task-label')?.textContent || '').trim() === 'SQL 2')
    if (!tab) return null
    const rect = tab.querySelector('.db-icon-button[aria-label="关闭页签"]').getBoundingClientRect()
    return { x: rect.right + 1, y: rect.top + rect.height / 2 }
  })
  if (closeTarget) {
    await page.locator('#app .db-query-tab', { hasText: 'SQL 2' }).first().hover()
    await page.mouse.click(closeTarget.x, closeTarget.y)
    await page.waitForTimeout(150)
  }
  const countAfter = (await tabStats(page)).length
  record.add('interaction', { id: 'GA-03-I03', item: '视觉 20×20 外 1px 真实点击仍可关闭', designValue: '命中区 24×24', designSource: 'spec-v2#L601 / #L937', measured: { [key]: closeTarget ? `页签数 ${countBefore} → ${countAfter}` : '未找到 SQL 2 关闭位' }, diff: null, verdict: closeTarget && countAfter === countBefore - 1 ? 'PASS' : 'FAIL', evidence: '' })
}

/** 颜色：激活/未激活底色、文字、下划线、关闭图标。 */
async function measureTabColors(page, { record, key, tokens }) {
  const rows = [
    ['GA-03-C01', '激活页签底色', '#app .db-query-tab.is-active', 'background-color', tokens.panel, 'main-v2#L94（--db-panel）'],
    ['GA-03-C04', '未激活文字色', '#app .db-query-tab:not(.is-active) .db-task-label', 'color', tokens.muted, 'main-v2#L92（--db-muted）'],
    ['GA-03-C08', '关闭图标颜色', '#app .db-query-tab.is-active .db-icon-button[aria-label="关闭页签"]', 'color', tokens.muted, 'main-v2#L402（.tab-close 默认 muted）'],
  ]
  for (const [id, item, selector, prop, token, source] of rows) {
    const result = await color(page, selector, prop)
    const diff = colorDiff(result.rgba, hexToRgba(token))
    record.add('color', { id, item, designValue: token, designSource: source, measured: { [key]: result.text || '元素缺失' }, diff: Number.isNaN(diff) ? null : diff, verdict: diff <= 1 ? 'PASS' : 'FAIL', evidence: '' })
  }

  // 未激活页签自身透明，视觉底色继承页签条；按有效底色判定，避免把「视觉同色」误判为失败。
  const inactiveBg = await page.evaluate(() => {
    const tab = document.querySelector('#app .db-query-tab:not(.is-active)')
    let node = tab, bg = ''
    while (node && (!bg || bg === 'rgba(0, 0, 0, 0)')) { bg = getComputedStyle(node).backgroundColor; node = node.parentElement }
    return bg
  })
  const [inactiveRgba] = await normalizeColors(page, [inactiveBg])
  const inactiveDiff = colorDiff(inactiveRgba, hexToRgba(tokens.nav))
  record.add('color', { id: 'GA-03-C02', item: '未激活页签底色（有效底色）', designValue: tokens.nav, designSource: 'main-v2#L92（--db-nav）', measured: { [key]: inactiveBg || '透明' }, diff: Number.isNaN(inactiveDiff) ? null : inactiveDiff, verdict: inactiveDiff <= 1 ? 'PASS' : 'FAIL', evidence: '' })
  const underline = await getStyles(page, '#app .db-query-tab.is-active', ['background-color', 'height'], '::after')
  const [underlineRgba] = await normalizeColors(page, [underline?.['background-color']])
  const underlineDiff = colorDiff(underlineRgba, hexToRgba(tokens.accent))
  const heightDiff = diffOf(parseFloat(underline?.height), 2)
  record.add('color', { id: 'GA-03-C03', item: '激活下划线 2px 主色', designValue: `2px ${tokens.accent}`, designSource: 'main-v2#L95（::after 2px --db-accent）', measured: { [key]: `${underline?.['height'] || '无'} ${underline?.['background-color'] || ''}` }, diff: round(Math.max(heightDiff, Number.isNaN(underlineDiff) ? 0 : underlineDiff)), verdict: heightDiff <= 0.5 && underlineDiff <= 1 ? 'PASS' : 'FAIL', evidence: '' })
}

/** 溢出场景：最大宽、省略、右端动作、溢出滚动与高度保持。 */
async function measureOverflowLayout(page, { record, viewport, stripShot }) {
  const tabs = await tabStats(page)
  const longest = tabs.reduce((best, tab) => (tab.width > best.width ? tab : best), tabs[0])
  record.add('layout', { id: 'GA-03-L07', item: '页签最大宽', designValue: '≤240px', designSource: TAB_SOURCE.maxWidth, measured: { [viewport]: round(longest?.width) }, diff: round(diffOf(longest?.width, 240)), verdict: longest && longest.width <= 240.5 && longest.width >= 200 ? 'PASS' : 'FAIL', evidence: stripShot })
  record.add('layout', { id: 'GA-03-L08', item: '标题省略（label ≤180，ellipsis 生效）', designValue: 'max-width:180px; text-overflow:ellipsis', designSource: 'spec-v2#L605 / #L935', measured: { [viewport]: `label ${round(longest?.labelWidth)}/${longest?.labelMaxWidth}，ellipsis=${longest?.ellipsis}，截断=${longest?.labelScroll > longest?.labelWidth}` }, diff: null, verdict: parseFloat(longest?.labelMaxWidth) <= 180.5 && longest.ellipsis === 'ellipsis' && longest.labelScroll > longest.labelWidth ? 'PASS' : 'FAIL', evidence: stripShot })
  const rightActions = await page.evaluate(() => {
    const strip = document.querySelector('#app .db-task-strip')
    const rect = strip?.getBoundingClientRect()
    // 只统计页签列表之外的按钮，避免把右侧页签的关闭按钮误当右端动作组。
    const buttons = strip && rect ? Array.from(strip.querySelectorAll('button')).filter(node => !node.closest('.db-query-tabs')) : []
    const right = buttons.filter(node => { const r = node.getBoundingClientRect(); return r.left > rect.left + rect.width * 0.8 }).map(node => node.getAttribute('aria-label') || (node.textContent || '').trim())
    return { right, actionsLeft: Math.round((strip?.querySelector('.db-task-actions')?.getBoundingClientRect().left ?? 0) - (rect?.left ?? 0)), last: strip?.lastElementChild?.className || '' }
  })
  record.add('layout', { id: 'GA-03-L09', item: '页签条右端动作组（收起左栏/收起右栏）', designValue: '右端 2 个图标按钮', designSource: 'main-v2#L595–L598（.strip-right）', measured: { [viewport]: `右端按钮 ${JSON.stringify(rightActions.right)}；动作组左偏移 ${rightActions.actionsLeft}px；末位 .${rightActions.last}` }, diff: null, verdict: rightActions.right.length >= 2 ? 'PASS' : 'FAIL', evidence: stripShot })
  const overflow = await page.evaluate(() => {
    const list = document.querySelector('#app .db-query-tabs')
    const tab = document.querySelector('#app .db-query-tab')
    return { scrollWidth: list?.scrollWidth || 0, clientWidth: list?.clientWidth || 0, tabHeight: tab?.getBoundingClientRect().height || 0, overflowX: list ? getComputedStyle(list).overflowX : '' }
  })
  record.add('layout', { id: 'GA-03-L10', item: '溢出滚动（页签不换行）', designValue: '横向滚动，不换行', designSource: 'spec-v2#L899', measured: { [viewport]: `${overflow.scrollWidth}/${overflow.clientWidth}，overflow-x=${overflow.overflowX}` }, diff: null, verdict: overflow.scrollWidth > overflow.clientWidth && overflow.overflowX !== 'visible' ? 'PASS' : 'FAIL', evidence: stripShot })
  record.add('layout', { id: 'GA-03-L11', item: `溢出时页签仍 ${UI.tabs.strip} 满高`, designValue: `${UI.tabs.strip}px`, designSource: TAB_SOURCE.height, measured: { [viewport]: round(overflow.tabHeight) }, diff: round(diffOf(overflow.tabHeight, UI.tabs.strip)), verdict: diffOf(overflow.tabHeight, UI.tabs.strip) <= 0.5 ? 'PASS' : 'FAIL', evidence: stripShot })
}

/** 溢出动作：任务列表折叠菜单、新建入口直达、横向滚轮。 */
async function measureOverflowActions(page, { record, key }) {
  const listButton = page.locator('#app .db-task-actions button[aria-label="任务列表"]')
  const exists = await listButton.count()
  let menuItems = 0
  let switched = ''
  if (exists) {
    await listButton.first().click()
    await page.waitForTimeout(150)
    menuItems = await page.locator('[role=menuitem]').count()
    if (menuItems > 1) { await page.locator('[role=menuitem]').nth(1).click(); await page.waitForTimeout(150) }
    switched = await page.evaluate(() => (document.querySelector('#app .db-query-tab.is-active .db-task-label')?.textContent || '').trim())
  }
  record.add('function', { id: 'GA-03-F04', item: '溢出时「任务列表」菜单可切换页签', designValue: '溢出折叠为任务列表', designSource: 'spec-v2#L899；workspace-tabs.tsx#L24', measured: { [key]: exists ? `菜单项 ${menuItems}，切换后「${switched}」` : '任务列表按钮不存在' }, diff: null, verdict: exists && menuItems > 1 && switched ? 'PASS' : 'FAIL', evidence: '' })

  const newTask = page.locator('#app .db-task-actions button[aria-label="新建任务"]')
  const hasNew = await newTask.count()
  const tabsBefore = await page.locator('#app .db-query-tabs [role=tab]').count()
  if (hasNew) { await newTask.first().click(); await page.waitForTimeout(300) }
  const tabsAfter = await page.locator('#app .db-query-tabs [role=tab]').count()
  const created = tabsAfter > tabsBefore
  await page.keyboard.press('Escape')
  record.add('function', { id: 'GA-03-F05', item: '「新建任务」入口直达新建', designValue: '新建入口可用', designSource: 'main-v2#L82 / workspace-tabs.tsx#L23', measured: { [key]: hasNew ? `页签 ${tabsBefore}→${tabsAfter}` : '按钮不存在（actions 为空）' }, diff: null, verdict: created ? 'PASS' : 'FAIL', evidence: '' })

  const strip = await page.locator('#app .db-query-tabs').boundingBox()
  await page.mouse.move(strip.x + strip.width / 2, strip.y + strip.height / 2)
  await page.mouse.wheel(320, 0)
  await page.waitForTimeout(200)
  const scrollLeft = await page.evaluate(() => document.querySelector('#app .db-query-tabs').scrollLeft)
  record.add('interaction', { id: 'GA-03-I04', item: '横向滚轮滚动页签条', designValue: '溢出时可横向滚动', designSource: 'spec-v2#L899', measured: { [key]: `scrollLeft=${round(scrollLeft)}` }, diff: null, verdict: scrollLeft > 0 ? 'PASS' : 'FAIL', evidence: '' })
  await page.evaluate(() => { const el = document.querySelector('#app .db-query-tabs'); if (el) el.scrollLeft = 0 })
}

/** 脏点探针：真实 WorkspaceTabs，覆盖 dirty 与关闭位共存。 */
async function measureProbe(page, { record, key, tokens, shot }) {
  await page.evaluate(() => window.fixture.showProbe(true))
  // React 渲染是异步的，先等脏点真实出现再测量/截图，否则会拿到 0 高容器。
  await page.waitForSelector('#tab-probe .db-query-tab .db-unsaved-dot', { timeout: 5000 })
  await waitStable(page, '#tab-probe .db-workbench')
  // 探针里 p1 是激活且脏，必须取未激活的脏页签，才能对上设计中未激活脏点色。
  const dirtyTab = page.locator('#tab-probe .db-query-tab').filter({ has: page.locator('.db-unsaved-dot') }).nth(1)
  await dirtyTab.hover()
  await page.waitForTimeout(240)
  const probeShot = await shot('probe', '#tab-probe .db-workbench')
  const dot = await page.evaluate(() => {
    const tab = Array.from(document.querySelectorAll('#tab-probe .db-query-tab')).find(node => node.querySelector('.db-unsaved-dot') && !node.classList.contains('is-active'))
    const dotNode = tab?.querySelector('.db-unsaved-dot')
    if (!dotNode) return null
    const rect = dotNode.getBoundingClientRect()
    const close = tab.querySelector('.db-icon-button[aria-label="关闭页签"]')
    return { width: rect.width, height: rect.height, color: getComputedStyle(dotNode).backgroundColor, closeVisible: close ? getComputedStyle(close).visibility : 'missing', tabText: (tab.querySelector('.db-task-label')?.textContent || '').trim() }
  })
  record.add('layout', { id: 'GA-03-L12', item: '脏点尺寸（与关闭位共存）', designValue: '5×5', designSource: 'main-v2#L101；spec-v2#L604', measured: { [key]: dot ? `${round(dot.width)}×${round(dot.height)}，关闭位 ${dot.closeVisible}` : '未渲染脏点' }, diff: dot ? round(Math.max(diffOf(dot.width, 5), diffOf(dot.height, 5))) : null, verdict: dot && Math.abs(dot.width - 5) <= 0.5 && Math.abs(dot.height - 5) <= 0.5 && dot.closeVisible === 'visible' ? 'PASS' : 'FAIL', evidence: probeShot })
  const dotRgba = dot ? (await normalizeColors(page, [dot.color]))[0] : null
  const dotDiff = colorDiff(dotRgba, hexToRgba(tokens.warn))
  record.add('color', { id: 'GA-03-C05', item: '脏点颜色（未激活页签）', designValue: tokens.warn, designSource: 'main-v2#L101（--db-warn）', measured: { [key]: dot?.color || '未渲染' }, diff: Number.isNaN(dotDiff) ? null : dotDiff, verdict: dotDiff <= 1 ? 'PASS' : 'FAIL', evidence: probeShot })
  const probeClose = await closeGeometry(page, '#tab-probe')
  record.add('layout', { id: 'GA-03-L13', item: '关闭位几何（20×20 / 命中 24×24 / 图标 14）', designValue: '20×20；24×24；14', designSource: 'spec-v2#L601 / #L937；v4 裁决 style.css#L23–L26', measured: { [key]: probeClose ? `${round(probeClose.width)}×${round(probeClose.height)}；命中 ${probeClose.hits.map(hit => (hit ? '中' : '空')).join('')}；图标 ${round(probeClose.iconWidth)}` : '缺失' }, diff: null, verdict: probeClose && Math.abs(probeClose.width - 20) <= 0.5 && probeClose.hits.every(Boolean) && Math.abs(probeClose.iconWidth - 14) <= 0.5 ? 'PASS' : 'FAIL', evidence: probeShot })
  await page.evaluate(() => window.fixture.showProbe(false))
}

async function tabTo(page, { selector, includes = '' }, max = 400) {
  await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
  for (let index = 0; index < max; index += 1) {
    await page.keyboard.press('Tab')
    const hit = await page.evaluate(({ sel, text }) => {
      const el = document.activeElement
      return !!el && typeof el.matches === 'function' && el.matches(sel) && (!text || (el.textContent || '').includes(text))
    }, { sel: selector, text: includes })
    if (hit) return true
  }
  return false
}
