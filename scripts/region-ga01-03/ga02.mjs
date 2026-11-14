/**
 * GA-02 左树 · 布局维度：侧栏宽度、选中条通栏、行高/字号/缩进、箭头与图标、状态点、工具条、滚动条槽。
 * 颜色/功能/交互见 ga02-tree.mjs，避免单文件过长。
 */
import { getBox, getStyles, diffOf, round } from './measure.mjs'
import { measureTreeColors, measureTreeFunctions, measureTreeInteractions } from './ga02-tree.mjs'

/** 展开业务库，等表清单出现，保证节点行/滚动条测量有真实内容。 */
export async function prepareTree(page) {
  await page.waitForSelector('.db-object-tree.db-conn-tree')
  await page.waitForSelector('.db-tree-conn')
  const twist = page.locator('button[aria-label="展开 business"]')
  if (await twist.count()) await twist.first().click()
  await page.waitForSelector('.db-tree-icon-table', { timeout: 8000 })
  await page.waitForFunction(() => document.querySelectorAll('.db-tree-icon-table').length > 5, null, { timeout: 8000 })
}

export async function measureGa02(ctx) {
  const { page, viewport, theme, record, shot } = ctx
  const key = `${viewport}:${theme}`
  const expectedOuter = viewport <= 1024 ? 206 : 240
  const expectedContent = viewport <= 1024 ? 176 : 210
  const sidebarShot = await shot('sidebar', '.db-object-sidebar')

  const tree = await page.evaluate(() => {
    const el = document.querySelector('.db-object-tree.db-conn-tree')
    // 默认选中的是文件夹内的 MySQL 连接行，正好检验「嵌套行是否仍是通栏」。
    const sel = document.querySelector('.db-tree-conn>.db-tree-row.is-selected')
    const box = sel?.getBoundingClientRect()
    return {
      contentWidth: el ? el.clientWidth : 0, outerWidth: el ? el.offsetWidth : 0,
      scrollHeight: el ? el.scrollHeight : 0, clientHeight: el ? el.clientHeight : 0,
      rowWidth: box?.width || 0, rowX: box?.x || 0, treeX: el ? el.getBoundingClientRect().x : 0,
      rowHeight: box?.height || 0,
    }
  })

  if (theme === 'light') {
    const sidebar = await getBox(page, '.db-object-sidebar')
    record.add('layout', {
      id: 'GA-02-L01', item: '左栏外宽（内容 210/176 + 14 拖拽缝 + 15 滚动条槽 + 1 线）',
      designValue: `${expectedOuter}px`, designSource: 'spec-v2#L894 / #L116（外宽 240 / 206）',
      measured: { [viewport]: round(sidebar?.width) }, diff: round(diffOf(sidebar?.width, expectedOuter)),
      verdict: diffOf(sidebar?.width, expectedOuter) <= 0.5 ? 'PASS' : 'FAIL', evidence: sidebarShot,
    })
    record.add('layout', {
      id: 'GA-02-L02', item: '树内容宽（选中条基准）',
      designValue: `${expectedContent}px`, designSource: 'spec-v2#L894 / #L895（树内容宽 = 行宽）',
      measured: { [viewport]: tree.contentWidth }, diff: round(diffOf(tree.contentWidth, expectedContent)),
      verdict: diffOf(tree.contentWidth, expectedContent) <= 0.5 ? 'PASS' : 'FAIL', evidence: sidebarShot,
    })
    const selDiff = Math.max(diffOf(tree.rowWidth, tree.contentWidth), diffOf(tree.rowX, tree.treeX))
    record.add('layout', {
      id: 'GA-02-L03', item: '选中条通栏（文件夹内选中行也应铺满树宽、左偏移 0）',
      designValue: '行宽 = 树内容宽，左偏移 0（无逐级内缩）',
      designSource: 'spec-v2#L109 / #L139 / #L334 / #L360 / #L895；main-v2#L125 / #L128（padding-left 逐级增加，行本身不缩进）',
      measured: { [viewport]: `文件夹内选中行宽 ${round(tree.rowWidth)} / 树 ${tree.contentWidth}，左缩进 ${round(tree.rowX - tree.treeX)}` },
      diff: round(selDiff), verdict: selDiff <= 0.5 ? 'PASS' : 'FAIL', evidence: sidebarShot,
    })
    record.add('layout', {
      id: 'GA-02-L04', item: '节点行高',
      designValue: '20px', designSource: 'main-v2#L25 / #L125（--row-tree / height:20px）',
      measured: { [viewport]: round(tree.rowHeight) }, diff: round(diffOf(tree.rowHeight, 20)),
      verdict: diffOf(tree.rowHeight, 20) <= 0.5 ? 'PASS' : 'FAIL', evidence: sidebarShot,
    })
    const font = await getStyles(page, '.db-conn-tree .db-tree-row', ['font-size'])
    record.add('layout', {
      id: 'GA-02-L05', item: '节点行字号',
      designValue: '12px', designSource: 'main-v2#L126（font-size:12px）',
      measured: { [viewport]: font?.['font-size'] }, diff: round(diffOf(parseFloat(font?.['font-size']), 12)),
      verdict: diffOf(parseFloat(font?.['font-size']), 12) <= 0.5 ? 'PASS' : 'FAIL', evidence: sidebarShot,
    })

    const indents = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.db-conn-tree .db-tree-row'))
      const x = prefix => {
        const row = rows.find(node => (node.querySelector('.db-tree-label')?.textContent || '').trim().startsWith(prefix))
        return row?.querySelector('.db-tree-twist')?.getBoundingClientRect().x ?? null
      }
      return { folder: x('生产环境'), conn: x('MySQL ·'), schema: x('business'), group: x('表') }
    })
    const deltas = [indents.conn - indents.folder, indents.schema - indents.conn, indents.group - indents.schema]
    const indentDiff = Math.max(...deltas.map(value => Math.abs(value - 14)))
    record.add('layout', {
      id: 'GA-02-L06', item: '缩进步长（8 + depth×14）',
      designValue: '14px/级', designSource: 'main-v2#L124 / #L125；spec-v2#L57',
      measured: { [viewport]: `${round(indents.folder)}/${round(indents.conn)}/${round(indents.schema)}/${round(indents.group)}（步长 ${deltas.map(round).join('/')}）` },
      diff: round(indentDiff), verdict: indentDiff <= 0.5 ? 'PASS' : 'FAIL', evidence: sidebarShot,
    })

    const twist = await page.evaluate(() => {
      const button = document.querySelector('.db-conn-tree .db-tree-twist[aria-expanded="true"]')
        ?? document.querySelector('.db-conn-tree .db-tree-twist[aria-expanded]')
      const expanded = button?.getAttribute('aria-expanded') === 'true'
      // 两个箭头图标互斥显示，必须取当前可见的那个，否则会量到 display:none 的 0×0。
      const svg = button?.querySelector(expanded ? 'svg.db-twist-open' : 'svg.db-twist-closed')
      const box = button?.getBoundingClientRect()
      const icon = svg?.getBoundingClientRect()
      return { width: box?.width || 0, height: box?.height || 0, iconWidth: icon?.width || 0, iconHeight: icon?.height || 0 }
    })
    const twistDiff = Math.max(diffOf(twist.width, 14), diffOf(twist.height, 16), diffOf(twist.iconWidth, 10), diffOf(twist.iconHeight, 10))
    record.add('layout', {
      id: 'GA-02-L07', item: '展开箭头槽（14×16，图标 10）',
      designValue: '14×16 / 图标 10', designSource: 'main-v2#L130–L131',
      measured: { [viewport]: `${round(twist.width)}×${round(twist.height)} / 图标 ${round(twist.iconWidth)}×${round(twist.iconHeight)}` },
      diff: round(twistDiff), verdict: twistDiff <= 0.5 ? 'PASS' : 'FAIL', evidence: sidebarShot,
    })

    const icons = await page.evaluate(() => {
      const size = el => { const r = el?.getBoundingClientRect(); return r ? [r.width, r.height] : [0, 0] }
      return {
        folder: size(document.querySelector('.db-tree-folder>.db-tree-row svg.db-tree-icon')),
        schema: size(document.querySelector('.db-tree-icon-schema')),
        table: size(document.querySelector('.db-tree-icon-table')),
        dialect: size(document.querySelector('.db-tree-dialect')),
      }
    })
    const nodeDiff = Math.max(...['folder', 'schema', 'table'].map(name => Math.abs(icons[name][0] - 13)))
    record.add('layout', {
      id: 'GA-02-L08', item: '库/表/文件夹图标尺寸',
      designValue: '13×13', designSource: 'main-v2#L133（.node-ic）；spec-v2#L461 / #L468',
      measured: { [viewport]: `文件夹 ${round(icons.folder[0])}，库 ${round(icons.schema[0])}，表 ${round(icons.table[0])}` },
      diff: round(nodeDiff), verdict: nodeDiff <= 0.5 ? 'PASS' : 'FAIL', evidence: sidebarShot,
    })
    record.add('layout', {
      id: 'GA-02-L09', item: '数据源类型图标尺寸',
      designValue: '13×13', designSource: 'spec-v2#L462（MySQL 树内 13）',
      measured: { [viewport]: round(icons.dialect[0]) }, diff: round(Math.abs(icons.dialect[0] - 13)),
      verdict: Math.abs(icons.dialect[0] - 13) <= 0.5 ? 'PASS' : 'FAIL', evidence: sidebarShot,
    })

    const statusBox = await getBox(page, '.db-tree-status')
    record.add('layout', {
      id: 'GA-02-L10', item: '连接状态点尺寸',
      designValue: '5×5', designSource: 'main-v2#L71（.dot）',
      measured: { [viewport]: `${round(statusBox?.width)}×${round(statusBox?.height)}` },
      diff: round(Math.max(diffOf(statusBox?.width, 5), diffOf(statusBox?.height, 5))),
      verdict: Math.max(diffOf(statusBox?.width, 5), diffOf(statusBox?.height, 5)) <= 0.5 ? 'PASS' : 'FAIL', evidence: sidebarShot,
    })

    const search = await getBox(page, '.db-sidebar-toolbar input')
    record.add('layout', {
      id: 'GA-02-L11', item: '搜索框高度',
      designValue: '24px', designSource: 'main-v2#L115（.side-search height:24px）；spec-v2#L938 窄屏 24',
      measured: { [viewport]: round(search?.height) }, diff: round(diffOf(search?.height, 24)),
      verdict: diffOf(search?.height, 24) <= 0.5 ? 'PASS' : 'FAIL', evidence: sidebarShot,
    })

    const tool = await getBox(page, '.db-sidebar-toolbar .db-icon-button')
    const toolDiff = Math.max(diffOf(tool?.width, 20), diffOf(tool?.height, 20))
    record.add('layout', {
      id: 'GA-02-L12', item: '工具条按钮尺寸',
      designValue: '20×20', designSource: 'main-v2#L113（.side-tools .icon-btn）',
      measured: { [viewport]: `${round(tool?.width)}×${round(tool?.height)}` }, diff: round(toolDiff),
      verdict: toolDiff <= 0.5 ? 'PASS' : 'FAIL', evidence: sidebarShot,
    })

    const gutter = tree.outerWidth - tree.contentWidth
    record.add('layout', {
      id: 'GA-02-L13', item: '滚动条槽宽度（scrollbar-gutter: stable）',
      designValue: '15px', designSource: 'spec-v2#L932；theme-tokens --db-scrollbar-gutter',
      measured: { [viewport]: round(gutter) }, diff: round(diffOf(gutter, 15)),
      verdict: diffOf(gutter, 15) <= 0.5 ? 'PASS' : 'FAIL', evidence: sidebarShot,
    })
  }

  await measureTreeColors(page, { record, key, sidebarShot })
  await measureTreeFunctions(page, { record, key, shot })
  await measureTreeInteractions(page, { record, key })
}
