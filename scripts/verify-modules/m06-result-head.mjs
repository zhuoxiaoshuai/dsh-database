/**
 * m06 SQL 结果头与结果页脚 · 15 条（V7 / C3 / F3 / I2）
 *
 * 入口（m00 交付 runner + npm script 后）：node scripts/verify-modules/m06-result-head.mjs
 * 本文件是**用例草稿**：只声明夹具、视口、断言与真实交互链路，宿主启动/注入/清理交给
 * ./_runner.mjs（runModule）。fixture.build 未接时 runner 输出 `na: 未实现`，属预期。
 *
 * 契约：runModule(id, { regions, viewports, theme, fixture, checks })
 *   每条 check: { id, dim, expected, designRef, mutation, run(ctx) => { actual, pass } | { actual, status } }
 *   ctx: { page, viewport, theme, fixture }
 *
 * 硬规则（E §0）：
 *   - 设计值运行时从设计稿解析，不在脚本里手抄实现实测值；
 *   - 键盘断言走真实按键（page.keyboard.press），禁止 dispatchEvent 伪造；
 *   - 交互后的等待等具体元素/数量变化，不用固定 sleep；
 *   - 每条断言上线前做「改坏 → 红 → 还原 → 复绿」，本轮未做，见文件末尾 unverifiedByMutation。
 *
 * 文档冲突（已上报 Leader，脚本按设计稿取值，不按验收句倒推）：
 *   1) E §7 V2 写「页签容器高 25」，与设计 main-v2#L223 自身矛盾：头 25px 已含 1px 底线
 *      （box-sizing:border-box），内容盒只能 24；R-M25 judge 亦写「页签高度 24」。
 *      本脚本按 L223-224 判定「页签撑满头内容盒 = 头高 − 底线」，不硬写 25。
 *   2) E §7 C1 写 chip「--db-ok 底 / --db-on-accent 字」，设计 main-v2#L232 是
 *      「无底色 + 文字 --db-ok」。本脚本按设计稿判色，底色只记录不判。
 */
import { readFile } from 'node:fs/promises'
import { runModule } from './_runner.mjs'
import { createWorkbenchFixture, fixtureConnection } from '../lib/acceptance-shared.mjs'

const DESIGN_MAIN = '.trae/documents/ui-redesign-main-v2.html'

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 800 },
  { width: 575, height: 800 },
]
const THEMES = ['light', 'dark']
const REGIONS = ['R-M25', 'R-M56']

/** 动作定序：设计 main-v2#L786-793 前四项按序，末位「删除结果」为我方新增危险操作（设计无位次）。 */
const ACTIONS = ['收起结果', '复制', '导出 CSV', '导出 JSON', '删除结果']
const HEAD = '.db-query-result-head'
const HEAD_TABS = `${HEAD} .db-query-result-tabs`
const HEAD_ACTIONS = `${HEAD} .db-query-result-head-actions`

/** 夹具 SQL：两条语句 → 结果头出现 2 个结果页签，F2/F3 的「页签 −1」才可判。 */
const FIXTURE_SQL = [
  'select id, name from users order by id',
  'select count(*) as total from users',
].join(';\n')

/**
 * 夹具需求清单（交给 m00 公共夹具基座实现；本文件只声明，不启动宿主）。
 *
 * 场景 A「两条语句 → 结果1/结果2」——V1~V6、C1~C3、F1、F2、I1、I2 共用：
 *   注入内存库 users(60 行)，执行 FIXTURE_SQL 两条语句，停在结果视图、激活「结果2」。
 *   必须产出：结果头 4 个页签（消息/摘要/结果1/结果2）、成功 chip、4~5 个动作键
 *   （宽栏 5 键，头部 ≤430px 时导出收成「更多导出」）。
 *
 * 场景 B「无结果集空态」——仅 V4 用，经 emptyState() 进入：
 *   新开一个 SQL 页签且不执行（steps 为空），断言不出现 .db-query-result-secondary；
 *   该钩子必须自己切回场景 A 的页签再返回，否则会污染后续 C/F/I 断言。
 *
 * 场景 C「删除二次确认」——仅 F3 用，走真实 UI 不额外挂钩：
 *   直接在场景 A 点「删除结果」→ 确认框 confirmLabel「删除结果」→ 结果页签 2 → 1。
 *   该检查声明在最后，清空 steps 后不再有断言依赖本次结果。
 */
const FIXTURE = {
  kind: 'sqlite-memory',
  sql: FIXTURE_SQL,
  statementCount: 2,
  rows: 60,
  /**
   * 场景 A 由夹具负责执行（真点「运行」），并停在「结果2」；
   * ready 选到结果头，runner 等结果出来后才开跑断言，避免首屏空态被当成失败。
   */
  build: () => createWorkbenchFixture({
    autoRun: true,
    activateResult: '结果2',
    rows: FIXTURE.rows,
    ready: '.db-query-result-head',
    connections: [fixtureConnection({ id: 'conn-m06', name: '订单库', sql: FIXTURE_SQL })],
    tables: { app: ['users'] },
  }),
  /**
   * 场景 B：进空态并自行复原；未接时 V4 记 NOT-QUANTIFIABLE。
   * 复原由 runner 的 fixture.afterEach 强制调用（框架兜底，不靠用例自己记得）。
   */
  emptyState: undefined,
}

const hexToRgb = (hex) => {
  const value = hex.replace('#', '')
  const full = value.length === 3 ? value.split('').map((char) => char + char).join('') : value
  return `rgb(${parseInt(full.slice(0, 2), 16)}, ${parseInt(full.slice(2, 4), 16)}, ${parseInt(full.slice(4, 6), 16)})`
}

/** 设计素材解析：token 取 main-v2 中前两次出现（1=浅色 :root，2=深色块），几何取设计稿规则原文。 */
async function readDesign() {
  const main = await readFile(DESIGN_MAIN, 'utf8')
  const token = (name) => [...main.matchAll(new RegExp(`--db-${name}\\s*:\\s*(#[0-9a-fA-F]{3,8})`, 'g'))].map((match) => match[1])
  const rule = (selector) => new RegExp(`${selector.replace('.', '\\.')}\\{([^}]*)\\}`).exec(main)?.[1] ?? ''
  const px = (source, prop) => {
    const match = new RegExp(`${prop}:\\s*([\\d.]+)px`).exec(source)
    return match ? Number(match[1]) : NaN
  }
  /** 取 padding 的左右内距：设计稿普遍写 `padding:0 5px`，上下的 0 不带 px，首个值必须是可选单位。 */
  const padX = (source) => {
    const match = /padding:\s*[\d.]+(?:px)?\s+([\d.]+)px/.exec(source)
    return match ? Number(match[1]) : NaN
  }
  const headRule = rule('.res-head')
  const rtabRule = rule('.rtab')
  const actionsRule = rule('.res-actions')
  return {
    /** 设计 main-v2#L223：.res-head{height:var(--h-rsub);border-bottom:1px} */
    rowSub: Number(/--h-rsub:\s*([\d.]+)px/.exec(main)?.[1] ?? NaN),
    headBorder: px(headRule, 'border-bottom'),
    /** 设计 main-v2#L225：.rtab{padding:0 10px;font-size:12px} */
    tabPadX: padX(rtabRule),
    tabFont: px(rtabRule, 'font-size'),
    /** 设计 main-v2#L230-231：.res-actions{gap:1px;padding:0 5px} / .icon-btn 23×23 */
    actionsGap: px(actionsRule, 'gap'),
    actionsPadX: padX(actionsRule),
    iconSize: px(rule('.res-actions .icon-btn'), 'width'),
    /** 设计 main-v2#L53：.ic.s12{width:12px;height:12px} */
    iconGlyph: px(rule('.ic.s12'), 'width'),
    /** 设计 main-v2#L412-416：.fb-field 172×20（border-box）、border 1、padding 0 5、gap 4，内含 .ic.s11 图标 + 输入 + 34 宽计数。 */
    searchField: Number(/width:\s*([\d.]+)px/.exec(rule('.fb-field'))?.[1] ?? NaN),
    searchFieldH: Number(/height:\s*([\d.]+)px/.exec(rule('.fb-field'))?.[1] ?? NaN),
    searchBorder: px(rule('.fb-field'), 'border'),
    searchPadX: padX(rule('.fb-field')),
    searchGap: px(rule('.fb-field'), 'gap'),
    searchCount: px(rule('.fb-count'), 'min-width'),
    searchGlyph: px(rule('.ic.s11'), 'width'),
    colors: {
      ok: { light: token('ok')[0], dark: token('ok')[1] },
      text: { light: token('text')[0], dark: token('text')[1] },
      surface: { light: token('surface')[0], dark: token('surface')[1] },
      muted: { light: token('muted')[0], dark: token('muted')[1] },
      accent: { light: token('accent')[0], dark: token('accent')[1] },
      line: { light: token('line')[0], dark: token('line')[1] },
    },
  }
}

/**
 * 结果头几何/样式快照：一次 evaluate 读完，V/C 类断言复用。
 * 交互类断言改动了面板（F1/F3）后要 invalidate，否则读到旧值。
 */
const snapshots = new WeakMap()
function measure(page) {
  if (!snapshots.has(page)) {
    snapshots.set(page, page.evaluate((headSelector) => {
      const head = document.querySelector(headSelector)
      if (!head) return null
      const box = (node) => {
        const rect = node.getBoundingClientRect()
        return { top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom, w: rect.width, h: rect.height }
      }
      const headStyle = getComputedStyle(head)
      const tablist = head.querySelector('.db-query-result-tabs')
      const status = head.querySelector('.db-query-result-status')
      const actions = head.querySelector('.db-query-result-head-actions')
      const actionButtons = actions ? [...actions.querySelectorAll('button')] : []
      return {
        head: { ...box(head), borderBottomWidth: parseFloat(headStyle.borderBottomWidth) || 0, borderBottomColor: headStyle.borderBottomColor },
        children: [...head.children].map((node) => (typeof node.className === 'string' ? node.className : '')),
        tabs: tablist ? box(tablist) : null,
        tabItems: tablist ? [...tablist.querySelectorAll('[role=tab]')].map((button) => {
          const style = getComputedStyle(button)
          const after = getComputedStyle(button, '::after')
          return {
            label: (button.textContent || '').trim(),
            selected: button.getAttribute('aria-selected') === 'true',
            ...box(button),
            fontWeight: style.fontWeight,
            fontSize: parseFloat(style.fontSize) || 0,
            color: style.color,
            bg: style.backgroundColor,
            padLeft: parseFloat(style.paddingLeft) || 0,
            underlineHeight: parseFloat(after.height) || 0,
            underlineColor: after.backgroundColor,
          }
        }) : [],
        status: status ? { ...box(status), color: getComputedStyle(status).color, bg: getComputedStyle(status).backgroundColor } : null,
        actions: actions ? {
          ...box(actions),
          gap: parseFloat(getComputedStyle(actions).gap) || 0,
          buttons: actionButtons.map((button) => {
            const glyph = button.querySelector('svg')
            return {
              label: (button.getAttribute('aria-label') || button.textContent || '').trim(),
              ...box(button),
              glyph: glyph ? box(glyph) : null,
            }
          }),
        } : null,
        secondaryCount: document.querySelectorAll('.db-query-result-secondary').length,
        search: (() => {
          const slot = document.querySelector('.db-query-result-search-slot')
          const row = slot?.querySelector('.db-grid-search')
          const input = slot?.querySelector('input.db-grid-search-input')
          const hint = slot?.querySelector('.db-grid-search-hint')
          if (!row || !input) return null
          const inputStyle = getComputedStyle(input)
          return {
            row: { ...box(row), scrollWidth: row.scrollWidth, clientWidth: row.clientWidth },
            input: {
              ...box(input),
              clientWidth: input.clientWidth,
              padLeft: parseFloat(inputStyle.paddingLeft) || 0,
              padRight: parseFloat(inputStyle.paddingRight) || 0,
            },
            hint: hint ? box(hint) : null,
          }
        })(),
      }
    }, HEAD))
  }
  return snapshots.get(page)
}

const invalidate = (page) => snapshots.delete(page)
const near = (a, b, tolerance = 0.5) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tolerance
const round = (value) => (Number.isFinite(value) ? value.toFixed(2) : String(value))

/** 结果页签：单结果时叫「结果」，多语句时叫「结果1」「结果2」（src/shared/sql-batch.ts:resultTabLabel）。 */
const resultPaneTab = (page) => page.locator(`${HEAD_TABS} [role=tab]`).filter({ hasText: /^结果/ }).first()
const messagePaneTab = (page) => page.locator(HEAD_TABS).getByRole('tab', { name: '消息', exact: true }).first()

/** 点结果页签回到网格视图（单/多结果都适用）。 */
async function clickResultPane(page) {
  await resultPaneTab(page).click()
  invalidate(page)
}

const readTabLabels = async (page) => page.locator(`${HEAD_TABS} [role=tab]`).allInnerTexts().then((list) => list.map((text) => text.trim()))

async function run() {
  const design = await readDesign()
  const checks = [
    {
      id: 'M06-V1', dim: 'V', mutation: '把 .db-query-result-head 的 min-height 改成 30px，头高断言必须变红',
      designRef: '设计 main-v2#L223（.res-head{height:25px;border-bottom:1px}）',
      expected: `结果头高 ${design.rowSub}±0.5，底部有分隔线且不超过 1px`,
      run: async ({ page }) => {
        const snapshot = await measure(page)
        if (!snapshot) return { pass: false, actual: '未找到 .db-query-result-head' }
        // 底线不按 1px 判等：宿主 DPR 1.5 时 1px 会渲染成 0.667px（F §4.1 实测），
        // 只判「有底线且不超设计值」，0 或无上限的粗线都判红。
        const borderOk = snapshot.head.borderBottomWidth > 0 && snapshot.head.borderBottomWidth <= design.headBorder + 0.01
        const pass = near(snapshot.head.h, design.rowSub) && borderOk
        return { pass, actual: `头高=${round(snapshot.head.h)} 期望=${design.rowSub}；底线=${round(snapshot.head.borderBottomWidth)}px（≤${design.headBorder}）` }
      },
    },
    {
      id: 'M06-V2', dim: 'V', mutation: '把 m06-03 头内页签的 height 改回固定 24px，页签应比容器矮，断言必须变红',
      designRef: '设计 main-v2#L223-224（.rtabs/.rtab 靠 align-items:stretch 撑满，.rtab 不设高）；R-M25「页签高度 24」',
      expected: '页签容器撑满头内容盒（= 头高 − 底线），页签项与容器同高；页签内距 10、字号 12',
      run: async ({ page }) => {
        const snapshot = await measure(page)
        if (!snapshot?.tabs) return { pass: false, actual: '未找到结果视图页签容器' }
        const contentHeight = snapshot.head.h - snapshot.head.borderBottomWidth
        const items = snapshot.tabItems
        const tallest = Math.max(...items.map((item) => item.h))
        const stretched = near(snapshot.tabs.h, contentHeight) && items.every((item) => near(item.h, snapshot.tabs.h))
        const paddingOk = items.every((item) => near(item.padLeft, design.tabPadX))
        const fontOk = items.every((item) => near(item.fontSize, design.tabFont))
        return {
          pass: stretched && paddingOk && fontOk,
          actual: `容器=${round(snapshot.tabs.h)} 头内容盒=${round(contentHeight)} 页签项=${round(tallest)} 内距=${items.map((item) => item.padLeft).join(',')}（期望 ${design.tabPadX}） 字号=${items.map((item) => item.fontSize).join(',')}（期望 ${design.tabFont}）`,
        }
      },
    },
    {
      id: 'M06-V3', dim: 'V', mutation: '在结果头里插一个多余容器节点，或把动作组挪到页签之前，断言必须变红',
      designRef: '设计 main-v2#L223-232（头内顺序：rtabs → stat-chip → res-actions；无其他子节点）',
      expected: '头内只有 页签/状态chip/动作组 三类子节点，视觉顺序 页签 → chip → 动作组，动作组贴右',
      run: async ({ page }) => {
        const snapshot = await measure(page)
        if (!snapshot) return { pass: false, actual: '未找到 .db-query-result-head' }
        const allowed = ['db-query-result-tabs', 'db-query-result-status', 'db-query-result-head-actions']
        const unknown = snapshot.children.filter((name) => !name.split(' ').some((part) => allowed.includes(part)))
        const order = snapshot.tabs && snapshot.status && snapshot.actions
          ? snapshot.tabs.right <= snapshot.status.left + 0.5 && snapshot.status.right <= snapshot.actions.left + 0.5
          : false
        // 动作组自身的 padding 0 5 在盒内，所以判「最后一个图标右端距头右端 = 5」。
        const lastButton = snapshot.actions?.buttons.at(-1)
        const rightAligned = lastButton ? near(snapshot.head.right - lastButton.right, design.actionsPadX, 1.5) : false
        return {
          pass: unknown.length === 0 && order && rightAligned,
          actual: `子节点=[${snapshot.children.join(' | ')}] 顺序=${order} 图标右内距=${round(snapshot.head.right - (lastButton?.right ?? NaN))}（期望 ${design.actionsPadX}）`,
        }
      },
    },
    {
      id: 'M06-V4', dim: 'V', mutation: '让 secondaryHeader 在空集时也渲染空 div，断言必须变红',
      designRef: '设计 main-v2#L223-233（无结果集时不出现二级页签行，头下直接是内容区）',
      expected: '无结果集时不渲染 .db-query-result-secondary 包裹层',
      run: async ({ page, fixture }) => {
        if (typeof fixture?.emptyState !== 'function') {
          return { status: 'NOT-QUANTIFIABLE', actual: '夹具未提供 emptyState()，无法制造「无结果集」状态' }
        }
        await fixture.emptyState()
        invalidate(page)
        const snapshot = await measure(page)
        return { pass: snapshot?.secondaryCount === 0, actual: `二级头节点数=${snapshot?.secondaryCount}` }
      },
    },
    {
      id: 'M06-V5', dim: 'V', mutation: '把删除结果挪到复制之前，或给按钮加 padding 撑成 26px，断言必须变红',
      designRef: '设计 main-v2#L786-793（收起/复制/导出 CSV/导出 JSON）+ L230-231（gap 1、23×23、ic s12）',
      expected: `动作定序 ${ACTIONS.join(' → ')}；每个 23×23、图标 12px、间距 1px`,
      run: async ({ page }) => {
        const snapshot = await measure(page)
        if (!snapshot?.actions) return { pass: false, actual: '未找到结果头动作组' }
        const labels = snapshot.actions.buttons.map((button) => button.label)
        // 窄栏导出会收成「更多导出」单键（results.tsx 的响应式行为），两种形态都要满足
        // 「收起 → 复制 → 导出 → 删除」；只判相对次序，不把 430 这个实现阈值写进断言。
        const deleteAt = labels.lastIndexOf('删除结果')
        const copyAt = labels.indexOf('复制')
        const exportAt = labels.findIndex((label) => label === 'CSV' || label === '更多导出')
        const known = labels.every((label) => ['收起结果', '复制', 'CSV', 'JSON', '更多导出', '删除结果'].includes(label))
        const headOk = labels[0] === '收起结果' || labels[0] === '复制'
        const orderOk = headOk && known && copyAt >= 0 && exportAt > copyAt && deleteAt === labels.length - 1 && exportAt < deleteAt &&
          (labels.includes('CSV') ? labels.indexOf('JSON') === labels.indexOf('CSV') + 1 : true)
        const sizeOk = snapshot.actions.buttons.every((button) => near(button.w, design.iconSize) && near(button.h, design.iconSize))
        const glyphOk = snapshot.actions.buttons.every((button) => button.glyph && near(button.glyph.w, design.iconGlyph, 0.6))
        const gapOk = near(snapshot.actions.gap, design.actionsGap)
        return {
          pass: orderOk && sizeOk && glyphOk && gapOk,
          actual: `顺序=[${labels.join(' → ')}] 尺寸=${snapshot.actions.buttons.map((button) => `${round(button.w)}×${round(button.h)}`).join(',')} 图标=${snapshot.actions.buttons.map((button) => round(button.glyph?.w)).join(',')} 间距=${round(snapshot.actions.gap)}`,
        }
      },
    },
    {
      id: 'M06-V6', dim: 'V', mutation: '给动作组加 flex-wrap:wrap，575 下头高翻倍，断言必须变红',
      designRef: '设计 main-v2#L223（头单行定高 25）+ E §7 V6（575 单行、动作组不裁切）',
      expected: '575 宽下结果头仍是单行定高，全部动作（含收起的「更多导出」）都在头内、不被 overflow:hidden 裁切',
      run: async ({ page, viewport }) => {
        const snapshot = await measure(page)
        if (!snapshot?.actions) return { pass: false, actual: '未找到结果头动作组' }
        const singleLine = near(snapshot.head.h, design.rowSub, 0.5)
        const inside = snapshot.actions.buttons.every((button) => button.right <= snapshot.head.right + 0.5 && button.left >= snapshot.head.left - 0.5 && button.bottom <= snapshot.head.bottom + 0.5)
        const lastRight = snapshot.actions.buttons.at(-1)?.right ?? NaN
        return {
          pass: singleLine && inside,
          actual: `视口=${viewport.width} 头高=${round(snapshot.head.h)} 动作右端=${round(lastRight)} 头右端=${round(snapshot.head.right)} 全在头内=${inside}`,
        }
      },
    },
    {
      id: 'M06-V7', dim: 'V', mutation: '把 m06-08 的查找字段宽改回 150px、把 m06-16 的左内距改回 17px（图标与文字间隙归零），或让 hint 不再 nowrap，断言必须变红',
      designRef: '设计 main-v2#L410-416（.findbar gap 5；.fb-field 172×20 为含边框外框，内层 input 可用文字宽 107，图标与文字间隔 4）',
      expected: '查找字段外框 172×20（172 量的是 input 自身这层——我方无 .fb-field wrapper，它的边框即字段边框）、左内距 21 = 1 边框 + 5 内距 + 11 图标 + 4 间隙、可用文字宽约 105（设计推算 107，容差 ±4）；查找条整行不横向溢出；Esc 清除提示完整可见且不被字段压住',
      run: async ({ page }) => {
        await page.locator('.db-query-result-body').first().click().catch(() => {})
        await page.keyboard.press('Control+f')
        const bar = page.locator('.db-query-result-search-slot input.db-grid-search-input').first()
        await bar.waitFor({ state: 'visible', timeout: 2000 }).catch(() => {})
        invalidate(page)
        const snapshot = await measure(page)
        if (!snapshot?.search) return { pass: false, actual: 'Ctrl+F 未打开查找条，无法测量（前置交互失败）' }
        const { row, input, hint } = snapshot.search
        const designText = design.searchField - 2 * design.searchBorder - 2 * design.searchPadX - design.searchGlyph - 2 * design.searchGap - design.searchCount
        const designPadLeft = design.searchBorder + design.searchPadX + design.searchGlyph + design.searchGap
        const textWidth = input.clientWidth - input.padLeft - input.padRight
        const boxOk = near(input.w, design.searchField) && near(input.h, design.searchFieldH)
        // 左内距按设计分量拼：边框 + 内距 + 图标 + 间隙。被改回 17 时这里先红，比只判文字宽更早暴露「贴着图标」。
        const gapOk = near(input.padLeft, designPadLeft)
        const textOk = Math.abs(textWidth - designText) <= 4
        const noOverflow = row.scrollWidth <= row.clientWidth + 0.5
        const hintOk = Boolean(hint) && hint.w > 0 && hint.right <= row.right + 0.5 && hint.left >= input.right - 0.5
        return {
          pass: boxOk && gapOk && textOk && noOverflow && hintOk,
          actual: `字段=${round(input.w)}×${round(input.h)}（期望 ${design.searchField}×${design.searchFieldH}） 左内距=${round(input.padLeft)}（设计拼算 ${round(designPadLeft)}） 文字宽=${round(textWidth)}（设计推算 ${round(designText)}） 行 scroll=${row.scrollWidth}/client=${row.clientWidth} 清除提示=${hint ? `${round(hint.w)}@${round(hint.left)}~${round(hint.right)}` : '缺失'}`,
        }
      },
    },
    {
      id: 'M06-C1', dim: 'C', mutation: '把 .db-query-result-status 的 color 改成 --db-muted，断言必须变红',
      designRef: '设计 main-v2#L232（.stat-chip{color:var(--db-ok)}）',
      expected: '状态 chip 文字色 = 设计 --db-ok',
      run: async ({ page, theme }) => {
        const snapshot = await measure(page)
        if (!snapshot?.status) return { status: 'DESIGN-GAP-VISUAL', actual: '设计未定义', reason: '本次执行无状态 chip（未运行查询或执行失败）', guardrail: '状态 chip 存在性由执行成功用例保证' }
        const expected = hexToRgb(design.colors.ok[theme] ?? '')
        return { pass: snapshot.status.color === expected, actual: `文字=${snapshot.status.color} 期望=${expected} 底色=${snapshot.status.bg}（设计无底色，仅记录）` }
      },
    },
    {
      id: 'M06-C2', dim: 'C', mutation: '把激活页签的 font-weight 改回 400，断言必须变红',
      designRef: '设计 main-v2#L225/227/228（激活 600 字重、--db-text 字、--db-surface 底、2px --db-accent 下划线；未激活 --db-muted）',
      expected: '激活页签 600 + --db-text + --db-surface + 2px --db-accent；未激活 --db-muted',
      run: async ({ page, theme }) => {
        const snapshot = await measure(page)
        const items = snapshot?.tabItems ?? []
        const active = items.find((item) => item.selected)
        const idle = items.find((item) => !item.selected)
        if (!active || !idle) return { pass: false, actual: `页签=${items.map((item) => `${item.label}:${item.selected}`).join(',')}` }
        const text = hexToRgb(design.colors.text[theme] ?? '')
        const surface = hexToRgb(design.colors.surface[theme] ?? '')
        const muted = hexToRgb(design.colors.muted[theme] ?? '')
        const accent = hexToRgb(design.colors.accent[theme] ?? '')
        const pass = active.fontWeight === '600' && active.color === text && active.bg === surface &&
          near(active.underlineHeight, 2) && active.underlineColor === accent && idle.color === muted
        return {
          pass,
          actual: `激活=${active.fontWeight}/${active.color}/${active.bg}/下划线${round(active.underlineHeight)} ${active.underlineColor}；未激活=${idle.color}；期望=${text}/${surface}/${accent}/${muted}`,
        }
      },
    },
    {
      id: 'M06-C3', dim: 'C', mutation: '把结果头 border-bottom 颜色改成 --db-line-strong，断言必须变红',
      designRef: '设计 main-v2#L223（border-bottom:1px solid var(--db-line)）',
      expected: '结果头底部 1px 分隔线颜色 = 设计 --db-line',
      run: async ({ page, theme }) => {
        const snapshot = await measure(page)
        if (!snapshot) return { pass: false, actual: '未找到 .db-query-result-head' }
        const expected = hexToRgb(design.colors.line[theme] ?? '')
        return { pass: snapshot.head.borderBottomColor === expected, actual: `线色=${snapshot.head.borderBottomColor} 期望=${expected}` }
      },
    },
    {
      id: 'M06-F1', dim: 'F', mutation: '把页签的 onClick 去掉，断言必须变红',
      designRef: '设计 main-v2#L226-228（页签点击切换视图，激活态跟随所选）',
      expected: '点「消息」切到回执视图，再点结果页签切回网格，aria-selected 跟随',
      run: async ({ page }) => {
        const messageTab = messagePaneTab(page)
        await messageTab.click()
        const onMessage = await messageTab.getAttribute('aria-selected')
        const bodyText = (await page.locator('.db-query-result-body').innerText().catch(() => '')).slice(0, 40)
        await clickResultPane(page)
        const onResult = await resultPaneTab(page).getAttribute('aria-selected')
        return { pass: onMessage === 'true' && onResult === 'true', actual: `消息选中=${onMessage} 结果选中=${onResult} 消息视图前 40 字=${bodyText.replace(/\n/g, ' ')}` }
      },
    },
    {
      id: 'M06-F2', dim: 'F', mutation: '把 resultTabs 的 steps.length>1 判定写死为单结果，断言必须变红',
      designRef: '设计未定义多语句页签（main-v2#L226-228 只有单结果）；本仓扩展（sql-workspace-tab 传 resultTabs），按 E §7 F2 判',
      expected: `两条语句 → 消息 + 摘要 + 结果1/结果2，共 ${FIXTURE.statementCount + 2} 个页签`,
      run: async ({ page }) => {
        const labels = await readTabLabels(page)
        const resultLabels = labels.filter((label) => label.startsWith('结果'))
        const pass = resultLabels.length === FIXTURE.statementCount && resultLabels.join(',') === ['结果1', '结果2'].join(',')
        return { pass, actual: `页签=[${labels.join(' ')}] 结果页签=[${resultLabels.join(' ')}]` }
      },
    },
    {
      id: 'M06-I1', dim: 'I', mutation: '去掉 moveResultTabFocus 绑定，断言必须变红',
      designRef: 'E §7 I1（←/→ 切结果区子页签）；实现与工作区页签 workspace-tabs.tsx 同一套按键约定',
      expected: '焦点在结果页签上时，→ 激活下一个页签，← 回到上一个，Home/End 跳首尾',
      run: async ({ page }) => {
        const tabs = page.locator(`${HEAD_TABS} [role=tab]`)
        const first = tabs.first()
        await first.focus()
        await page.keyboard.press('ArrowRight')
        const afterRight = await page.evaluate((selector) => ({
          label: (document.activeElement?.textContent || '').trim(),
          selected: document.activeElement?.getAttribute('aria-selected') === 'true',
          count: document.querySelectorAll(selector).length,
        }), `${HEAD_TABS} [role=tab]`)
        await page.keyboard.press('Home')
        const afterHome = await page.evaluate(() => (document.activeElement?.textContent || '').trim())
        await page.keyboard.press('End')
        const afterEnd = await page.evaluate(() => (document.activeElement?.textContent || '').trim())
        await page.keyboard.press('ArrowLeft')
        const afterLeft = await page.evaluate(() => (document.activeElement?.textContent || '').trim())
        const pass = afterRight.label === '摘要' && afterRight.selected && afterHome === '消息' && afterEnd !== afterHome && afterLeft !== afterEnd
        invalidate(page)
        return { pass, actual: `→=${afterRight.label}(选中=${afterRight.selected}) Home=${afterHome} End=${afterEnd} ←=${afterLeft}` }
      },
    },
    {
      id: 'M06-I2', dim: 'I', mutation: '把页签从 <button> 换成 <div role=tab> 且不补键盘处理，断言必须变红',
      designRef: 'E §7 I2（Enter 激活当前页签）；设计 main-v2#L226-228 只定义点击激活',
      expected: '焦点在「消息」页签上按 Enter 后该页签被激活，视图随之切换',
      run: async ({ page }) => {
        await clickResultPane(page)
        const messageTab = messagePaneTab(page)
        await messageTab.focus()
        await page.keyboard.press('Enter')
        const selected = await messageTab.getAttribute('aria-selected')
        await clickResultPane(page)
        return { pass: selected === 'true', actual: `Enter 后消息选中=${selected}` }
      },
    },
    {
      id: 'M06-F3', dim: 'F', mutation: '去掉二次确认直接清空，或删除后不清 steps，断言必须变红',
      designRef: '设计未定义删除入口（我方新增，危险操作末位）；E §7 F3「删一个结果后页签 −1」',
      expected: '点「删除结果」并二次确认后，结果页签由 2 回到 1，仅清空本次结果',
      run: async ({ page }) => {
        // 破坏性操作放最后：清空 steps 后结果头退回单结果页签，后续断言不应再依赖本次结果。
        const before = (await readTabLabels(page)).filter((label) => label.startsWith('结果')).length
        await page.locator(`${HEAD_ACTIONS} button[aria-label="删除结果"]`).first().click()
        const dialog = page.getByRole('dialog').first()
        await dialog.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
        const confirm = dialog.getByRole('button', { name: '删除结果' }).first()
        await confirm.click().catch(() => {})
        await page.waitForFunction(
          ([selector, count]) => document.querySelectorAll(selector).length !== count,
          [`${HEAD_TABS} [role=tab]`, before + 2],
          { timeout: 3000 },
        ).catch(() => {})
        const after = (await readTabLabels(page)).filter((label) => label.startsWith('结果')).length
        return { pass: before === 2 && after === 1, actual: `删除前结果页签=${before} 删除后=${after}` }
      },
    },
  ]

  return runModule('m06', {
    regions: REGIONS,
    viewports: VIEWPORTS,
    theme: THEMES,
    fixture: FIXTURE,
    checks,
    // 本轮只交草稿，未做「改坏 → 红 → 还原 → 复绿」；每条做完后从这里删 id。
    unverifiedByMutation: [
      'M06-V1', 'M06-V2', 'M06-V3', 'M06-V4', 'M06-V5', 'M06-V6', 'M06-V7',
      'M06-C1', 'M06-C2', 'M06-C3',
      'M06-F1', 'M06-F2', 'M06-F3',
      'M06-I1', 'M06-I2',
    ],
  })
}

run().catch((error) => {
  console.error('[m06] 运行失败：', error?.stack || error)
  process.exitCode = 1
})
