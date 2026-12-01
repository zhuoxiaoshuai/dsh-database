/**
 * GA-02 左树 · 颜色/功能/交互：token 对账、真实输入/右键/弹窗、真实悬停/点击/滚轮/键盘。
 */
import { getStyles, normalizeColors, hexToRgba, colorDiff, firstColor, shadowSpread, diffOf, round } from './measure.mjs'

const TOKENS = {
  light: { nav: '#E8EEF4', panel: '#FFFFFF', hover: '#EDF2F7', rowSel: '#EAF1FD', selLine: '#C2D3F9', accent: '#2563EB', text: '#283546', muted: '#5F6B78', ok: '#1F7A45', warn: '#9A4A08', info: '#1A5FA8' },
  dark: { nav: '#2C323B', panel: '#22272F', hover: '#343B46', rowSel: '#2F3E56', selLine: '#364C69', accent: '#6BAAFF', text: '#FFFFFF', muted: '#D7DEE8', ok: '#7BDD8A', warn: '#F0B75E', info: '#79BCF2' },
}

/** 读取元素计算色并用 canvas 归一化，避免 color-mix 等函数无法直接比较。 */
async function color(page, selector, prop, pseudo = '') {
  const styles = await getStyles(page, selector, [prop], pseudo)
  const [rgba] = await normalizeColors(page, [styles ? styles[prop] : ''])
  return { rgba, text: styles ? styles[prop] : '' }
}

/** 颜色：设计 token 与真实渲染像素逐项比对。 */
export async function measureTreeColors(page, { record, key, sidebarShot }) {
  const theme = key.endsWith('dark') ? 'dark' : 'light'
  const tokens = TOKENS[theme]
  const rows = [
    ['GA-02-C01', '左栏底色', '.db-object-sidebar', 'background-color', tokens.panel, '用户要求：背景白、选中蓝（面板底 --db-panel）'],
    ['GA-02-C02', '选中行底色', '.db-tree-conn>.db-tree-row.is-selected', 'background-color', tokens.rowSel, 'main-v2#L128（--db-row-sel）'],
    ['GA-02-C03', '节点文字色', '.db-tree-conn>.db-tree-row .db-tree-label', 'color', tokens.text, 'main-v2#L126（--db-text）'],
    ['GA-02-C04', '表图标色', '.db-tree-icon-table', 'color', tokens.muted, 'main-v2#L133 / L657（node-ic muted；仅选中行 accent）'],
    ['GA-02-C05', '文件夹图标色', '.db-tree-folder>.db-tree-row svg.db-tree-icon', 'color', tokens.muted, 'main-v2#L631（node-ic muted）'],
    ['GA-02-C06', '库图标色（非当前库）', '.db-tree-icon-schema:not(.is-current)', 'color', tokens.muted, 'main-v2#L626（node-ic muted）'],
    ['GA-02-C07', '连接类型图标色', '.db-tree-dialect', 'color', tokens.accent, 'main-v2#L621（node-ic accent）'],
    ['GA-02-C08', '在线状态点颜色', '.db-tree-status.is-live', 'background-color', tokens.ok, 'main-v2#L71（--db-ok）'],
  ]
  for (const [id, item, selector, prop, token, source] of rows) {
    const result = await color(page, selector, prop)
    const diff = colorDiff(result.rgba, hexToRgba(token))
    record.add('color', {
      id, item, designValue: token, designSource: source,
      measured: { [key]: result.text || '元素缺失' }, diff: Number.isNaN(diff) ? null : diff,
      verdict: diff <= 1 ? 'PASS' : 'FAIL', evidence: sidebarShot,
    })
  }

  const shadow = await getStyles(page, '.db-tree-conn>.db-tree-row.is-selected', ['box-shadow'])
  const [indicator] = await normalizeColors(page, [firstColor(shadow?.['box-shadow'])])
  const indicatorDiff = colorDiff(indicator, hexToRgba(tokens.selLine))
  // exec 对齐后选中态改为整圈 1px 描边：computed 顺序是 offset-x/offset-y/blur/spread，取第 4 个长度。
  const shadowSpreadValue = parseFloat((String(shadow?.['box-shadow'] || '').match(/[\d.]+px/g) || [])[3] || 'NaN')
  record.add('color', {
    id: 'GA-02-C09', item: '选中行整圈 1px 柔和描边',
    designValue: `1px ${tokens.selLine}`, designSource: '用户要求：选中遮罩减淡（accent 28% + panel）',
    measured: { [key]: shadow?.['box-shadow'] || '无' },
    diff: Number.isNaN(indicatorDiff) ? null : indicatorDiff,
    verdict: shadowSpreadValue === 1 && indicatorDiff <= 1 ? 'PASS' : 'FAIL', evidence: sidebarShot,
  })

  // 行底色有 140ms 过渡（style.css#L1304–L1308），必须等过渡结束再读，否则会读到起始透明色。
  const hoverRow = page.locator('.db-conn-tree .db-tree-row', { hasText: 'orders_01' }).first()
  await hoverRow.hover()
  await page.waitForTimeout(240)
  const hoverBg = await hoverRow.evaluate(node => getComputedStyle(node).backgroundColor)
  await page.mouse.move(0, 0)
  const [hoverRgba] = await normalizeColors(page, [hoverBg])
  const hoverDiff = colorDiff(hoverRgba, hexToRgba(tokens.hover))
  record.add('color', {
    id: 'GA-02-C10', item: '悬停底色', designValue: tokens.hover, designSource: 'main-v2#L127（--db-hover）',
    measured: { [key]: hoverBg || '未命中悬停行' }, diff: Number.isNaN(hoverDiff) ? null : hoverDiff,
    verdict: hoverDiff <= 1 ? 'PASS' : 'FAIL', evidence: sidebarShot,
  })
}

/** 功能：搜索、右键、新建、状态/多库图标是否存在且可用。 */
export async function measureTreeFunctions(page, { record, key, shot }) {
  const input = page.locator('.db-sidebar-toolbar input[aria-label="搜索连接或对象"]')
  await input.click()
  await page.keyboard.type('orders_07', { delay: 15 })
  await page.waitForFunction(() => {
    const labels = Array.from(document.querySelectorAll('.db-conn-tree .db-tree-label')).map(node => (node.textContent || '').trim())
    return labels.filter(text => /^orders_\d/.test(text)).length === 1
  }, null, { timeout: 5000 }).catch(() => {})
  const filtered = await page.evaluate(() => Array.from(document.querySelectorAll('.db-conn-tree .db-tree-label')).map(node => (node.textContent || '').trim()).filter(text => /^orders_\d/.test(text)).length)
  const searchShot = await shot('search', '.db-object-sidebar')
  await page.locator('.db-sidebar-toolbar button[aria-label="清空搜索"]').click()
  await page.waitForFunction(() => document.querySelectorAll('.db-tree-label').length > 20, null, { timeout: 5000 }).catch(() => {})
  record.add('function', {
    id: 'GA-02-F01', item: '搜索框可输入并过滤节点（清空后恢复）',
    designValue: '过滤连接与对象', designSource: 'main-v2#L611–L615（side-search + 清空）',
    measured: { [key]: `命中 orders_* = ${filtered}` }, diff: null,
    verdict: filtered === 1 ? 'PASS' : 'FAIL', evidence: searchShot,
  })

  await page.locator('.db-tree-row', { hasText: 'orders_02' }).first().click({ button: 'right' })
  await page.waitForTimeout(150)
  const menuItems = await page.locator('[role=menuitem]').count()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(100)
  record.add('function', {
    id: 'GA-02-F02', item: '右键菜单可打开',
    designValue: '右键菜单作为对象操作入口', designSource: 'spec-v2#L260（右键菜单仍是唯一对象操作入口）',
    measured: { [key]: `菜单项 ${menuItems} 个，Esc 后 ${await page.locator('[role=menuitem]').count()} 个` }, diff: null,
    verdict: menuItems > 0 ? 'PASS' : 'FAIL', evidence: await shot('menu', '.db-object-sidebar'),
  })

  await page.locator('.db-sidebar-toolbar button[aria-label="新建连接"]').click()
  await page.waitForTimeout(150)
  const dialog = await page.evaluate(() => {
    const node = document.querySelector('[role=dialog], .db-dialog')
    return node ? (node.textContent || '').slice(0, 60) : ''
  })
  const dialogShot = await shot('dialog', 'page')
  if (await page.locator('[role=dialog], .db-dialog').count()) {
    await page.keyboard.press('Escape')
    await page.waitForTimeout(120)
    if (await page.locator('[role=dialog], .db-dialog').count()) {
      const cancel = page.locator('button', { hasText: '取消' }).first()
      if (await cancel.count()) await cancel.click()
    }
  }
  record.add('function', {
    id: 'GA-02-F03', item: '工具条「新建连接」可拉起表单',
    designValue: '新建连接入口', designSource: 'main-v2#L607',
    measured: { [key]: dialog ? `对话框：${dialog}` : '未出现对话框' }, diff: null,
    verdict: dialog.length > 0 ? 'PASS' : 'FAIL', evidence: dialogShot,
  })

  const refresh = await page.locator('.db-sidebar-toolbar button[aria-label*="刷新"]').count()
  record.add('function', {
    id: 'GA-02-F04', item: '工具条「刷新目录」入口',
    designValue: '存在刷新目录按钮', designSource: 'main-v2#L608（aria-label="刷新目录"）',
    measured: { [key]: refresh ? '存在' : '不存在（工具条仅新建连接/新建文件夹）' }, diff: null,
    verdict: refresh > 0 ? 'PASS' : 'FAIL', evidence: '',
  })

  const multi = await page.locator('.db-tree-icon-schema').count()
  record.add('function', {
    id: 'GA-02-F05', item: '多库节点（schema 图标）可见',
    designValue: '库/schema 行', designSource: 'spec-v2#L468（通用库/schema 图标）',
    measured: { [key]: `${multi} 个库节点` }, diff: null,
    verdict: multi >= 3 ? 'PASS' : 'FAIL', evidence: '',
  })

  const status = await page.evaluate(() => Array.from(document.querySelectorAll('.db-tree-status')).map(node => ({
    live: node.classList.contains('is-live'), off: node.classList.contains('is-off'), color: getComputedStyle(node).backgroundColor,
  })))
  record.add('function', {
    id: 'GA-02-F06', item: '连接状态图标区分在线/离线',
    designValue: '在线/离线可区分', designSource: 'main-v2#L71 状态点；spec-v2#L527 状态语义',
    measured: { [key]: JSON.stringify(status) }, diff: null,
    verdict: status.some(row => row.live) && status.some(row => row.off) ? 'PASS' : 'FAIL', evidence: '',
  })
}

/** 交互：真实悬停/点击/滚轮/键盘，只断言几何与状态变化。 */
export async function measureTreeInteractions(page, { record, key }) {
  const theme = key.endsWith('dark') ? 'dark' : 'light'
  const hoverRow = page.locator('.db-conn-tree .db-tree-row', { hasText: 'orders_03' }).first()
  const before = await hoverRow.boundingBox()
  await hoverRow.hover()
  await page.waitForTimeout(240)
  const hovered = await hoverRow.evaluate(node => ({ height: node.getBoundingClientRect().height, bg: getComputedStyle(node).backgroundColor }))
  await page.mouse.move(0, 0)
  const [hoverRgba] = await normalizeColors(page, [hovered.bg])
  const hoverDiff = colorDiff(hoverRgba, hexToRgba(TOKENS[theme].hover))
  record.add('interaction', {
    id: 'GA-02-I01', item: '悬停节点：换底色且几何不变',
    designValue: `只换底色为 ${TOKENS[theme].hover}，不改行高`, designSource: 'main-v2#L127；spec-v2#L139',
    measured: { [key]: `悬停前 ${round(before?.height)} → ${round(hovered.height)}，底色 ${hovered.bg}` },
    diff: round(Math.max(diffOf(hovered.height, before?.height), hoverDiff)),
    verdict: hoverDiff <= 1 && Math.abs(hovered.height - (before?.height || 0)) <= 0.5 ? 'PASS' : 'FAIL', evidence: '',
  })

  await hoverRow.click()
  await page.waitForTimeout(200)
  const clicked = await page.evaluate(() => {
    const node = Array.from(document.querySelectorAll('.db-tree-row.is-selected')).find(el => (el.textContent || '').includes('orders_03'))
    return node ? { height: node.getBoundingClientRect().height, shadow: getComputedStyle(node).boxShadow } : null
  })
  record.add('interaction', {
    id: 'GA-02-I02', item: '点击节点出现选中条且行高不变',
    designValue: '选中条 通栏 + 2px 主色，20px 行高', designSource: 'main-v2#L128；spec-v2#L109',
    measured: { [key]: clicked ? `行高 ${round(clicked.height)}，shadow=${clicked.shadow}` : '未出现选中态' }, diff: null,
    verdict: clicked && Math.abs(clicked.height - 20) <= 0.5 ? 'PASS' : 'FAIL', evidence: '',
  })

  await page.locator('button[aria-label="折叠 business"]').first().click()
  await page.waitForTimeout(150)
  const afterCollapse = await page.locator('.db-tree-icon-table').count()
  await page.locator('button[aria-label="展开 business"]').first().click()
  await page.waitForFunction(() => document.querySelectorAll('.db-tree-icon-table').length > 5, null, { timeout: 5000 }).catch(() => {})
  const afterExpand = await page.locator('.db-tree-icon-table').count()
  record.add('interaction', {
    id: 'GA-02-I03', item: '展开/折叠箭头真实生效',
    designValue: '点击箭头切换 aria-expanded 与子节点', designSource: 'main-v2#L130（twist 可点）',
    measured: { [key]: `折叠后表图标 ${afterCollapse} → 展开后 ${afterExpand}` }, diff: null,
    verdict: afterCollapse < 3 && afterExpand > 5 ? 'PASS' : 'FAIL', evidence: '',
  })

  const tree = await page.locator('.db-object-tree.db-conn-tree').boundingBox()
  await page.mouse.move(tree.x + tree.width / 2, tree.y + tree.height / 2)
  await page.mouse.wheel(0, 600)
  await page.waitForTimeout(200)
  const scrolled = await page.evaluate(() => {
    const el = document.querySelector('.db-object-tree.db-conn-tree')
    return { top: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
  })
  record.add('interaction', {
    id: 'GA-02-I04', item: '滚轮滚动树内容',
    designValue: '内容超高时可滚动，滚动条槽常驻', designSource: 'spec-v2#L932',
    measured: { [key]: `scrollTop=${round(scrolled.top)}，${scrolled.scrollHeight}/${scrolled.clientHeight}` }, diff: null,
    verdict: scrolled.scrollHeight > scrolled.clientHeight && scrolled.top > 0 ? 'PASS' : 'FAIL', evidence: '',
  })
  await page.evaluate(() => { document.querySelector('.db-object-tree.db-conn-tree').scrollTop = 0 })

  // 文件夹折叠只隐藏其子连接；根级 Oracle 仍在，因此比较前后数量而不是断言归零。
  const beforeFold = await page.locator('.db-tree-conn').count()
  await page.locator('button[aria-label="折叠 生产环境"]').first().click()
  await page.waitForTimeout(150)
  const folded = await page.locator('.db-tree-conn').count()
  await page.locator('button[aria-label="展开 生产环境"]').first().click()
  await page.waitForTimeout(150)
  const restored = await page.locator('.db-tree-conn').count()
  record.add('interaction', {
    id: 'GA-02-I05', item: '文件夹展开/折叠',
    designValue: '文件夹可折叠且状态可恢复', designSource: 'main-v2#L553（连接文件夹）',
    measured: { [key]: `展开 ${beforeFold} → 折叠 ${folded} → 再展开 ${restored}` }, diff: null,
    verdict: folded < beforeFold && restored === beforeFold ? 'PASS' : 'FAIL', evidence: '',
  })

  const reached = await tabTo(page, { selector: '.db-tree-row', includes: 'Oracle' })
  if (reached) await page.keyboard.press('Enter')
  await page.waitForTimeout(180)
  const keyboard = await page.evaluate(() => ({
    selected: Array.from(document.querySelectorAll('.db-tree-row.is-selected')).map(node => (node.textContent || '').trim()),
    focused: typeof document.activeElement?.className === 'string' ? document.activeElement.className : '',
  }))
  record.add('interaction', {
    id: 'GA-02-I06', item: '键盘 Tab 进入树行 + Enter 选中',
    designValue: '树行可聚焦，Enter 选中', designSource: 'main-v2#L619（role=treeitem）；tree-branch.tsx 键盘处理',
    measured: { [key]: reached ? `选中：${keyboard.selected.join(' | ')}` : 'Tab 60 次未聚焦到 Oracle 行' }, diff: null,
    verdict: reached && keyboard.selected.some(text => text.includes('Oracle')) ? 'PASS' : 'FAIL', evidence: '',
  })
}

/** 真实 Tab 键轮转：最多 max 次，聚焦到 selector（可带文本）后返回 true。 */
async function tabTo(page, { selector, includes = '' }, max = 60) {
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
