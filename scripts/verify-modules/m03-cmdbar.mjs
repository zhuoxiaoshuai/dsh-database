/**
 * m03 模块验收：SQL 命令条与执行编排（17 条）。
 *
 * 契约：scripts/verify-modules/_runner.mjs
 *   runModule(id, { regions, viewports, theme, fixture, checks })
 *   每条 check = { id, dim, expected, designRef, run(ctx), mutation? }；
 *   fixture.build() 统一走 m00 的 createWorkbenchFixture，不另写一套。
 *
 * 刻度出处（设计稿行号，不从现 CSS 倒推）：
 *   命令条 30 / 控件 25（宽屏），28 / 控件 24（≤1024）
 *     main-v2 L26 --h-ctl:25、L147 `.cmdbar{height:30px;gap:5px;padding:0 8px;border-bottom:1px solid}`、
 *     L148 `.btn{gap:4px;height:var(--h-ctl)}`；spec-v2 L113 / L336「30 / 控件 25 | 28 / 控件 24」。
 *     （E §4 引的是 L144/L145/L155，现行设计稿整体下移 3~4 行，内容一致。）
 *   按钮内部 gap 4、分隔线 1×14
 *     main-v2 L148 `.btn{gap:4px}`、L159 `.cmd-sep{width:1px;height:14px}`
 *   主按钮配色
 *     main-v2 L151 `.btn.primary{background:var(--db-accent);color:var(--db-on-accent)}`
 *   次按钮 hover
 *     main-v2 L154 `.btn.quiet:hover{background:var(--db-hover)}`
 *   禁用态
 *     main-v2 L206 `.btn[disabled],.icon-btn[disabled]{opacity:.45}`（E §4 记 40%）
 *
 * 探针坑（同 m09）：
 *   保留挂载的工作区（.db-retained-workspace）会有隐藏副本，单例查询必须带 VISIBLE /
 *   ACTIVE_TAB_BODY 前缀，否则读到上一条连接/上一个页签的命令条。
 *
 * 执行计数：
 *   夹具把同一个 bridge 对象同时交给宿主与 window.__fixture，断言在页面里包一层
 *   executeManual 计数（见 armBridge），用来验「Ctrl+Enter 一次执行」「连按不并行」
 *   「禁用不执行」「非 SELECT 不直发」这类行为，而不是只看 DOM。
 */
import { runModule } from './_runner.mjs'
import { createWorkbenchFixture, fixtureConnection } from '../lib/acceptance-shared.mjs'

/** 源码是 CRLF 检出行尾：多行变异点按行拼接时显式带 \r\n，否则会「命中 0 次」。 */
const crlf = (...lines) => lines.join('\r\n')
/** sql-cmdbar.tsx 是 LF 行尾：多行变异点显式用 \n，不能套 crlf。 */
const lf = (...lines) => lines.join('\n')

/** 只命中最外层可见工作区：隐藏的保留挂载副本不参与单例断言。 */
const VISIBLE = '.db-retained-workspace:not([hidden])'
/** 只命中当前可见页签内容。 */
const ACTIVE_TAB_BODY = `${VISIBLE} .db-tab-body:not([hidden])`
const TOOLBAR = `${ACTIVE_TAB_BODY} .db-sql-toolbar`
const EDITOR = `${ACTIVE_TAB_BODY} .db-sql-editor .cm-content`
const PRIMARY = `${TOOLBAR} .db-primary`
const GRID = `${ACTIVE_TAB_BODY} .db-data-grid`
const HINT = `${ACTIVE_TAB_BODY} .db-query-result-hint`
const FORMAT = `${TOOLBAR} button[aria-label="格式化全文"]`
const CLEAR = `${TOOLBAR} button[aria-label="清空查询与结果"]`


/** 夹具结果固定 10 行：F1 的期望值来自 E §4「运行 → 结果 10 行」，不是实测值。 */
const ROWS = 10
const RESULT_ROWS = Array.from({ length: ROWS }, (_, index) => [String(index + 1), `用户 ${index + 1}`])

/** 主按钮固定宽（sql-cmdbar.tsx 的 primaryWidth）：运行/执行选中/停止三态共用，避免选词后工具栏右移。 */
const PRIMARY_WIDTH = 48
/** 用户 2026-11-16 裁决：命令条主/文本按钮缩小 1/3（25→17），图标按钮与 picker 仍按 25/24。 */
const BUTTON_HEIGHT = 17

/**
 * 设计刻度按视口分档：>1024 取主稿（30/25），≤1024 取窄稿（28/24，spec-v2 L113/L336）。
 * 表格里的 640 档与 1024 档同值，575/1024 共用窄档。
 */
const metric = (width) => width > 1024
  ? { toolbar: 30, control: 25, tier: '宽屏 >1024' }
  : { toolbar: 28, control: 24, tier: '窄屏 ≤1024' }

/** 元素（或伪元素）颜色 + 指定 token 解算值，统一走 canvas 像素归一化，避免字符串比较假绿。 */
const probeColor = (page, selector, token, pseudo = null) => page.evaluate(([selector, token, pseudo]) => {
  const node = document.querySelector(selector)
  if (!node) return null
  const host = document.querySelector('.db-workbench') || document.documentElement
  const raw = getComputedStyle(host).getPropertyValue(token).trim()
  if (!raw) return null
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d')
  const sample = (color) => {
    ctx.clearRect(0, 0, 1, 1)
    // 用 transparent 归零，避免把任何色值字面量写进断言脚本。
    ctx.fillStyle = 'transparent'
    ctx.fillStyle = color
    ctx.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
    return [r, g, b, a]
  }
  const style = getComputedStyle(node, pseudo)
  return {
    actual: sample(style.backgroundColor),
    expected: sample(raw),
    color: sample(style.color),
    tokenColor: sample(raw),
  }
}, [selector, token, pseudo])

/** RGBA 逐通道比较（容差 1，抗子像素/舍入）。 */
const sameRgba = (a, b) => !!a && !!b && a.every((value, index) => Math.abs(value - b[index]) <= 1)

/** 场景标签：同一断言会在 3 视口 × 2 主题下各跑一次，报告要能看出红在哪一档。 */
let SCENE = ''
const sceneOf = (actual) => (actual && typeof actual === 'object' && !Array.isArray(actual)
  ? { scene: SCENE, ...actual }
  : { scene: SCENE, value: actual })
const ok = (pass, actual, expected, extra = {}) => ({ pass, actual: sceneOf(actual), expected, ...extra })

/** 读 CodeMirror 文档正文：按 .cm-line 取行，避免 innerText 受折行/滚动影响。 */
const readEditorText = (page) => page.evaluate((selector) => {
  const node = document.querySelector(selector)
  if (!node) return null
  return [...node.querySelectorAll('.cm-line')].map((line) => line.textContent ?? '').join('\n')
}, EDITOR)

/** 用键盘改写正文（先全选），保证触发 CodeMirror 的 onChange 与 undo 历史。 */
const setEditorText = async (page, text) => {
  await page.click(EDITOR)
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText(text)
  await page.waitForTimeout(120)
}

/** 清空正文（C3 需要「无 SQL → 按钮禁用」的初始态）。 */
const clearEditor = async (page) => {
  await page.click(EDITOR)
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(120)
}

/** 工具栏内按可见文案找按钮（解释没有 aria-label，只能用文案）。 */
const toolbarButton = (page, text) => page.locator(TOOLBAR).locator('button').filter({ hasText: new RegExp(`^${text}$`) })

/**
 * 给夹具 bridge.executeManual 包一层计数/延迟壳。
 * delay > 0 时延迟返回，用于观察「运行中」与「连按不并行」；abort 时按真实桥的行为拒绝。
 * 每次 fixture.reset() 都会整页重载，所以每条断言自己在 run() 里重新武装。
 */
const armBridge = (page, delay = 0) => page.evaluate((delayMs) => {
  const bridge = window.__fixture && window.__fixture.bridge
  if (!bridge) throw new Error('夹具未暴露 window.__fixture.bridge')
  if (bridge.__m03Wrapped) return window.__m03Probe
  const probe = { calls: 0, aborted: 0, sqls: [], delay: delayMs }
  window.__m03Probe = probe
  const original = bridge.executeManual
  bridge.executeManual = (connection, sql, signal) => {
    probe.calls += 1
    probe.sqls.push(String(sql))
    if (!probe.delay) return original(connection, sql, signal)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        Promise.resolve(original(connection, sql, signal)).then(resolve, reject)
      }, probe.delay)
      signal?.addEventListener('abort', () => {
        probe.aborted += 1
        clearTimeout(timer)
        const error = new Error('已取消')
        error.name = 'AbortError'
        reject(error)
      }, { once: true })
    })
  }
  bridge.__m03Wrapped = true
  return probe
}, delay)

const readProbe = (page) => page.evaluate(() => window.__m03Probe
  ? { calls: window.__m03Probe.calls, aborted: window.__m03Probe.aborted, sqls: [...window.__m03Probe.sqls] }
  : null)

/** 跑一次并等到结果网格出现（断言自己点运行，夹具不开 autoRun）。 */
const runAndWait = async (page, rows = ROWS) => {
  await page.click(PRIMARY)
  await page.waitForFunction(([selector, count]) => {
    const grid = document.querySelector(selector)
    return !!grid && grid.querySelectorAll('tbody tr').length === count
  }, [GRID, rows], { timeout: 8000 })
}

/** 读工具栏直接子元素的几何（V6 单行/无横向溢出用）。 */
const toolbarGeometry = (page) => page.evaluate((selector) => {
  const node = document.querySelector(selector)
  if (!node) return null
  const rect = node.getBoundingClientRect()
  const visible = [...node.children].filter((child) => child.getClientRects().length > 0)
  return {
    height: rect.height,
    width: rect.width,
    right: rect.right,
    clientWidth: node.clientWidth,
    scrollWidth: node.scrollWidth,
    flexWrap: getComputedStyle(node).flexWrap,
    children: visible.length,
    overflowRight: visible.length ? Math.max(...visible.map((child) => child.getBoundingClientRect().right)) : rect.right,
  }
}, TOOLBAR)

export const checks = [
  // ---------------------------- 视觉 6 ----------------------------
  {
    id: 'V1 命令条高度',
    dim: 'visual',
    expected: '命令条高 30（>1024）/ 28（≤1024 窄档）',
    // 变异判法：CSS 分片冻结期不改 m03-* 样式表，改在运行时加载的 TSX 上注入内联高度，
    // 命令条从 30/28 变成 34，V1 的 height 读数两档都红。
    designRef: 'main-v2 L144/L147（.cmdbar 30）；spec-v2 L113/L336（窄 28）',
    mutate: {
      file: 'src/client/sql-run-workspace.tsx',
      find: '<div className="db-catalog-tools db-sql-toolbar">',
      replace: '<div className="db-catalog-tools db-sql-toolbar" style={{ height: 34 }}>',
      description: '给命令条注入内联 height:34（等效把 30/28 改高），V1 的 height 读数变红',
    },
    async run({ page, viewport }) {
      const expected = metric(viewport.width)
      const m = await page.evaluate((selector) => {
        const node = document.querySelector(selector)
        if (!node) return null
        const rect = node.getBoundingClientRect()
        const style = getComputedStyle(node)
        return {
          height: rect.height,
          paddingY: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom),
          borderBottom: parseFloat(style.borderBottomWidth),
        }
      }, TOOLBAR)
      if (!m) return ok(false, { missing: TOOLBAR }, expected.toolbar)
      return ok(Math.abs(m.height - expected.toolbar) <= 0.5, { ...m, tier: expected.tier }, expected.toolbar)
    },
  },
  {
    id: 'V2 主按钮高度与固定宽',
    dim: 'visual',
    expected: `主按钮高 ${BUTTON_HEIGHT}；宽度固定 ${PRIMARY_WIDTH}（min-width ${PRIMARY_WIDTH}），运行/执行选中/停止同宽，不随选词变宽把工具栏顶出去`,
    // 变异判法：CSS 冻结期不改样式表，给主按钮注入内联固定 width，宽度不再等于固定 48，本条红。
    designRef: '用户 2026-11-15：选词后整条工具栏右移，主按钮必须定宽；用户 2026-11-16 裁决：按钮缩小 1/3，高 25→17、定宽 72→48；main-v2 L26 --h-ctl:25 / L148 .btn{height:var(--h-ctl)}',
    mutate: {
      file: 'src/client/sql-cmdbar.tsx',
      find: `: <Button variant="primary" disabled={runDisabled} style={primaryStyle} onClick={onRun}><FitLabel text={runLabel} /></Button>)}`,
      replace: `: <Button variant="primary" disabled={runDisabled} style={{ ...primaryStyle, width: 120 }} onClick={onRun}><FitLabel text={runLabel} /></Button>)}`,
      description: '给主按钮写死内联 width:120px，宽度不再等于 72，V2 判红',
    },
    async run({ page, viewport }) {
      const expected = metric(viewport.width)
      const m = await page.evaluate((selector) => {
        const node = document.querySelector(selector)
        if (!node) return null
        const rect = node.getBoundingClientRect()
        const style = getComputedStyle(node)
        return {
          label: (node.textContent || '').trim(),
          height: rect.height,
          width: rect.width,
          inlineWidth: node.style.width || '',
          cssWidth: style.width,
          minWidth: style.minWidth,
        }
      }, PRIMARY)
      if (!m) return ok(false, { missing: PRIMARY }, expected.control)
      const heightOk = Math.abs(m.height - BUTTON_HEIGHT) <= 0.5
      // 定宽：实测宽度恒等于 48（min-width 由 JSX 常量 primaryWidth 给出），且没有额外内联固定宽。
      const fixedOk = Math.abs(m.width - PRIMARY_WIDTH) <= 1
        && Math.abs(parseFloat(m.minWidth) - PRIMARY_WIDTH) <= 0.5
        && m.inlineWidth === ''
      return ok(heightOk && fixedOk, { ...m, tier: expected.tier }, `高 ${BUTTON_HEIGHT}，宽 ${PRIMARY_WIDTH}（固定）`)
    },
  },
  {
    id: 'V3 次按钮高度与图标',
    dim: 'visual',
    expected: `次按钮（文本）高 ${BUTTON_HEIGHT}（用户 2026-11-16 裁决缩小 1/3）；图标按钮高 25（>1024）/ 24（≤1024）；图标 13×13；维护开关 24 不计入本条`,
    // 变异判法：CSS 冻结期不改 m03-16 的 13px，给图标注入内联 15×15，图标读数变 15，本条红。
    designRef: '用户 2026-11-16 裁决：命令条文本按钮缩小 1/3（25→17）；main-v2 L148 .btn{height:var(--h-ctl)} / L51 .ic 13×13；spec-v2 L336（窄 24）',
    mutate: {
      file: 'src/client/sql-workspace-tab.tsx',
      find: '>{keepResults ? <Pin size={15} /> : <PinOff size={15} />}</IconButton>',
      replace: '>{keepResults ? <Pin size={15} style={{ width: 15, height: 15 }} /> : <PinOff size={15} style={{ width: 15, height: 15 }} />}</IconButton>',
      description: '把保留结果图标改成内联 15×15，V3 的 icon 读数从 13 变 15，判红',
    },
    async run({ page, viewport }) {
      const expected = metric(viewport.width)
      const m = await page.evaluate((selector) => {
        const toolbar = document.querySelector(selector)
        if (!toolbar) return null
        const metrics = (node) => {
          const rect = node.getBoundingClientRect()
          return { label: (node.getAttribute('aria-label') || node.textContent || '').trim(), height: rect.height }
        }
        return {
          text: [...toolbar.querySelectorAll('.db-text-button')].map(metrics),
          icon: [...toolbar.querySelectorAll('.db-icon-button')].map((node) => {
            const svg = node.querySelector('svg')
            const rect = svg?.getBoundingClientRect()
            return { label: (node.getAttribute('aria-label') || '').trim(), height: node.getBoundingClientRect().height, icon: rect ? [rect.width, rect.height] : null }
          }),
        }
      }, TOOLBAR)
      if (!m) return ok(false, { missing: TOOLBAR }, expected.control)
      if (!m.text.length || !m.icon.length) return ok(false, { empty: true, ...m }, expected.control)
      const heightOk = m.text.every((item) => Math.abs(item.height - BUTTON_HEIGHT) <= 0.5)
        && m.icon.every((item) => Math.abs(item.height - expected.control) <= 0.5)
      const iconOk = m.icon.every((item) => item.icon && Math.abs(item.icon[0] - 13) <= 0.5 && Math.abs(item.icon[1] - 13) <= 0.5)
      return ok(heightOk && iconOk, { ...m, tier: expected.tier }, `文本高 ${BUTTON_HEIGHT}，图标高 ${expected.control}，图标 13×13`)
    },
  },
  {
    id: 'V4 按钮内 gap 与组间分隔',
    dim: 'visual',
    expected: '主/次/图标按钮内部 gap 4；.db-cmd-sep 内层分隔线 1×14',
    // 变异判法：CSS 冻结期不改 m03-16/m03-15，给分隔线注入内联 2×18，本条红。
    designRef: 'main-v2 L144/L148（.btn gap:4）、L155/L159（.cmd-sep 1×14）',
    mutate: {
      file: 'src/client/sql-cmdbar.tsx',
      find: lf(
        '    <span className="db-cmd-sep" aria-hidden="true"><i /></span>',
        '    {actions.explain && onExplain && <Button variant="text" disabled={explainDisabled} onClick={() => onExplain?.()}>解释</Button>}',
      ),
      replace: lf(
        '    <span className="db-cmd-sep" aria-hidden="true"><i style={{ width: 2, height: 18 }} /></span>',
        '    {actions.explain && onExplain && <Button variant="text" disabled={explainDisabled} onClick={() => onExplain?.()}>解释</Button>}',
      ),
      description: '把组间分隔线改成内联 2×18，V4 的 sep 读数从 1×14 变红',
    },
    async run({ page }) {
      const m = await page.evaluate((selector) => {
        const toolbar = document.querySelector(selector)
        if (!toolbar) return null
        const buttons = [...toolbar.querySelectorAll('.db-primary, .db-text-button, .db-icon-button')]
        const gaps = buttons.map((node) => ({
          label: (node.getAttribute('aria-label') || node.textContent || '').trim(),
          gap: parseFloat(getComputedStyle(node).columnGap || getComputedStyle(node).gap),
        }))
        const seps = [...toolbar.querySelectorAll('.db-cmd-sep > i')].map((node) => {
          const rect = node.getBoundingClientRect()
          return { width: rect.width, height: rect.height }
        })
        return { gaps, seps }
      }, TOOLBAR)
      if (!m) return ok(false, { missing: TOOLBAR }, { gap: 4, sep: [1, 14] })
      if (!m.gaps.length || !m.seps.length) return ok(false, { empty: true, ...m }, { gap: 4, sep: [1, 14] })
      const gapOk = m.gaps.every((item) => Math.abs(item.gap - 4) <= 0.5)
      const sepOk = m.seps.every((item) => Math.abs(item.width - 1) <= 0.5 && Math.abs(item.height - 14) <= 0.5)
      return ok(gapOk && sepOk, m, { gap: 4, sep: [1, 14] })
    },
  },
  {
    id: 'V5 picker 槽高',
    dim: 'visual',
    expected: '库/表结构/模板 picker 槽高 25（>1024）/ 24（≤1024）；宽度归 m04，本条不判',
    // 变异判法：CSS 冻结期不改样式表，给 picker 外层槽注入内联 height:30，槽高离 25/24，本条红。
    designRef: 'main-v2 L162 .picker{height:var(--h-ctl)}；spec-v2 L336（窄 24）',
    mutate: {
      file: 'src/client/workspace/parts/controls/search-select.tsx',
      find: 'return <div className={`db-menu-owner db-search-select ${className}`.trim()} ref={box}>',
      replace: 'return <div className={`db-menu-owner db-search-select ${className}`.trim()} ref={box} style={{ height: 30 }}>',
      description: '把 picker 外层槽内联高度改成 30，V5 的 slot 读数从 25/24 变红',
    },
    async run({ page, viewport }) {
      const expected = metric(viewport.width)
      const m = await page.evaluate((selector) => {
        const toolbar = document.querySelector(selector)
        if (!toolbar) return null
        return [...toolbar.querySelectorAll('.db-search-select')].map((node) => {
          const rect = node.getBoundingClientRect()
          const input = node.querySelector('input')
          return {
            label: (input?.getAttribute('aria-label') || input?.title || input?.placeholder || node.className).trim(),
            slot: rect.height,
            input: input ? input.getBoundingClientRect().height : null,
          }
        })
      }, TOOLBAR)
      if (!m) return ok(false, { missing: TOOLBAR }, expected.control)
      if (!m.length) return ok(false, { empty: true, pickers: m }, expected.control)
      const pass = m.every((item) => Math.abs(item.slot - expected.control) <= 0.5 && (item.input === null || Math.abs(item.input - expected.control) <= 0.5))
      return ok(pass, { pickers: m, tier: expected.tier }, expected.control)
    },
  },
  {
    id: 'V6 窄视口命令条单行无横向滚动',
    dim: 'visual',
    expected: '575 视口：命令条单行（高 28，不换行增高）、scrollWidth ≤ clientWidth、最右子元素不越界',
    // 变异判法：往命令条注入一个 640px 且不可收缩的子元素，575 档立刻横向溢出（nowrap 不换行）。
    designRef: 'spec-v2 L336（窄 28）；GA-04-L01（640 下命令条单行且按钮全部可点）',
    mutate: {
      file: 'src/client/sql-run-workspace.tsx',
      find: crlf('    {toolbarEnd}', '  </div>'),
      replace: crlf('    {toolbarEnd}', "    <span style={{ flex: '0 0 640px', height: 1 }} />", '  </div>'),
      description: '向命令条注入 640px 不可收缩子元素，575 档 scrollWidth 溢出、overflowRight 越界，V6 判红',
    },
    async run({ page, viewport }) {
      const expected = metric(viewport.width)
      const m = await toolbarGeometry(page)
      if (!m) return ok(false, { missing: TOOLBAR }, { singleLine: true, overflow: false })
      const singleLine = Math.abs(m.height - expected.toolbar) <= 0.5
      const noScroll = m.scrollWidth <= m.clientWidth
      const inside = m.overflowRight <= m.right + 1
      return ok(singleLine && noScroll && inside, { ...m, singleLine, noScroll, inside, tier: expected.tier },
        { height: expected.toolbar, noHorizontalScroll: true, lastChildInside: true })
    },
  },

  // ---------------------------- 颜色 3 ----------------------------
  {
    id: 'C1 主按钮配色',
    dim: 'color',
    expected: '主按钮底色 = --db-accent，文字 = --db-on-accent',
    // 变异判法：CSS 冻结期不改样式表，给主按钮注入内联 background:--db-text，底色偏离 accent，本条红。
    designRef: 'main-v2 L151 .btn.primary{background:var(--db-accent);color:var(--db-on-accent)}',
    mutate: {
      file: 'src/client/sql-cmdbar.tsx',
      find: 'disabled={runDisabled} style={primaryStyle} onClick={onRun}',
      replace: "disabled={runDisabled} style={{ ...primaryStyle, background: 'var(--db-text)' }} onClick={onRun}",
      description: '把主按钮底色改成正文色 token，C1 的 background 读数偏离 --db-accent，判红',
    },
    async run({ page }) {
      const bg = await probeColor(page, PRIMARY, '--db-accent')
      const fg = await probeColor(page, PRIMARY, '--db-on-accent')
      if (!bg || !fg) return ok(false, { missing: PRIMARY }, { background: '--db-accent', color: '--db-on-accent' })
      const pass = sameRgba(bg.actual, bg.expected) && sameRgba(fg.color, fg.tokenColor)
      return ok(pass, { background: bg.actual, expectedBackground: bg.expected, color: fg.color, expectedColor: fg.tokenColor },
        { background: '--db-accent', color: '--db-on-accent' })
    },
  },
  {
    id: 'C2 次按钮 hover 背景',
    dim: 'color',
    expected: '次按钮 hover 背景 = --db-hover，且与静态背景不同',
    // 变异判法：CSS 冻结期不删 hover 规则，给格式化按钮注入内联透明底，hover 不再变 --db-hover，本条红。
    designRef: 'main-v2 L154 .btn.quiet:hover{background:var(--db-hover)}',
    mutate: {
      file: 'src/client/sql-cmdbar.tsx',
      find: `{actions.format && <Button variant="text" aria-label={formatSelection ? '格式化选中' : '格式化全文'} disabled={busy} onClick={onFormat}>格式化</Button>}`,
      replace: `{actions.format && <Button variant="text" aria-label={formatSelection ? '格式化选中' : '格式化全文'} disabled={busy} onClick={onFormat} style={{ background: 'transparent' }}>格式化</Button>}`,
      description: '给格式化按钮写死内联透明底，hover 背景恒等于静态背景，C2 判红',
    },
    async run({ page }) {
      const before = await probeColor(page, FORMAT, '--db-hover')
      if (!before) return ok(false, { missing: FORMAT }, { hover: '--db-hover' })
      await page.hover(FORMAT)
      await page.waitForTimeout(180)
      const after = await probeColor(page, FORMAT, '--db-hover')
      const pass = !!after && sameRgba(after.actual, after.expected) && !sameRgba(after.actual, before.actual)
      return ok(pass, { static: before.actual, hover: after?.actual, expected: after?.expected }, { hover: '--db-hover', differsFromStatic: true })
    },
  },
  {
    id: 'C3 禁用态透明度与不执行',
    dim: 'color',
    expected: '禁用主按钮透明度 ≈0.45（E §4 记 40%）且点击不触发执行',
    // 变异判法：CSS 冻结期不改样式表，给禁用主按钮注入内联 opacity:1，本条立刻红。
    designRef: 'main-v2 L206 .btn[disabled],.icon-btn[disabled]{opacity:.45}',
    mutate: {
      file: 'src/client/sql-cmdbar.tsx',
      find: 'disabled={runDisabled} style={primaryStyle} onClick={onRun}',
      replace: 'disabled={runDisabled} style={{ ...primaryStyle, opacity: 1 }} onClick={onRun}',
      description: '把禁用主按钮内联透明度改成 1，C3 的 opacity 读数从 0.45 变红',
    },
    async run({ page }) {
      await armBridge(page)
      await clearEditor(page)
      const m = await page.evaluate((selector) => {
        const node = document.querySelector(selector)
        if (!node) return null
        return {
          disabled: node.disabled === true,
          opacity: parseFloat(getComputedStyle(node).opacity),
          text: (node.textContent || '').trim(),
        }
      }, PRIMARY)
      if (!m) return ok(false, { missing: PRIMARY }, { opacity: 0.45 })
      // disabled 按钮在浏览器里不会派发 click；这里仍主动 .click()，用来证明「点不动」。
      await page.evaluate((selector) => document.querySelector(selector)?.click(), PRIMARY)
      await page.waitForTimeout(150)
      const probe = await readProbe(page)
      const opacityOk = Math.abs(m.opacity - 0.45) <= 0.06
      const pending = m.disabled && probe?.calls === 0
      return ok(opacityOk && pending, { ...m, calls: probe?.calls ?? null }, { opacity: 0.45, calls: 0 })
    },
  },

  // ---------------------------- 行为 5 ----------------------------
  {
    id: 'F1 运行返回 10 行',
    dim: 'behavior',
    expected: '点运行 → 执行 1 次、结果网格恰好 10 行',
    // 变异判法：结果网格渲染时少画最后一行（10→9），F1 的 rows 读数立刻红。
    designRef: 'E §4 F1；结果行数由夹具 result 固定 10 行',
    mutate: {
      file: 'src/client/data-grid.tsx',
      find: `{result.rows.slice(visibleRange.start, visibleRange.end).map((row, offset) => {`,
      replace: `{result.rows.slice(visibleRange.start, visibleRange.end).slice(0, -1).map((row, offset) => {`,
      replace: `{result.rows.slice(0, -1).map((row, r) => <tr key={r} className={selected?.row === r ? 'is-active' : ''}>`,
      description: '结果网格少渲染最后一行（10→9），F1 的 rows 读数变红',
    },
    async run({ page }) {
      await armBridge(page)
      await runAndWait(page)
      const rows = await page.evaluate((selector) => document.querySelector(selector)?.querySelectorAll('tbody tr').length ?? null, GRID)
      const probe = await readProbe(page)
      return ok(rows === ROWS && probe?.calls === 1, { rows, calls: probe?.calls ?? null }, { rows: ROWS, calls: 1 })
    },
  },
  {
    id: 'F2 解释非 SELECT 不执行且提示',
    dim: 'behavior',
    expected: '非 SELECT 点解释：不直发原语句，并给出可见提示（含 SELECT/仅支持/不支持）',
    // 变异判法：在 explain 前去掉 SELECT 守卫（现实现即如此），提示不会出现，本条红。
    designRef: 'E §4 F2（解释仅支持 SELECT，其余给文案）；GA-04-F02 只验 EXPLAIN 派发',
    mutate: {
      file: 'src/client/sql-workspace-tab.tsx',
      find: crlf(
        '    // E §4 F2：解释只支持 SELECT。非 SELECT 不包装、不发送，直接给可见提示。',
        '    if (ranges.some(range => classifyManualSql(range.sql) !== \'select\')) {',
        '      setResultOpen(true)',
        '      setGridHint(\'解释仅支持 SELECT 语句，当前语句未发送。\')',
        '      return',
        '    }',
      ),
      replace: '',
      description: '去掉 explain 的 SELECT 守卫，UPDATE 直接走 EXPLAIN 包装且不出现提示',
    },
    async run({ page }) {
      await setEditorText(page, "UPDATE t_user SET name = 'x' WHERE id = 1")
      await armBridge(page)
      await toolbarButton(page, '解释').click()
      await page.waitForTimeout(400)
      const probe = await readProbe(page)
      const hint = await page.evaluate((body) => {
        const nodes = [...document.querySelectorAll(`${body} [role=status], ${body} [role=alert]`)]
        return nodes.map((node) => (node.textContent || '').trim()).filter(Boolean)
      }, ACTIVE_TAB_BODY)
      // 危险语句不得原样直发；允许 EXPLAIN 包装（只读解释）但不允许 UPDATE/DELETE/INSERT 裸派发。
      const rawWrite = (probe?.sqls ?? []).some((sql) => /^\s*(update|delete|insert|replace)\b/i.test(sql))
      const prompted = hint.some((text) => /SELECT|仅支持|不支持|不能解释/i.test(text))
      return ok(!rawWrite && prompted, { rawWrite, sqls: probe?.sqls ?? [], hints: hint }, { rawWrite: false, prompt: '含 SELECT/仅支持' })
    },
  },
  {
    id: 'F3 格式化改写正文并可撤销',
    dim: 'behavior',
    expected: '点格式化 → 正文被改写；Ctrl+Z → 复原为原文',
    // 变异判法：格式化落盘前直接 return，正文不再被改写，本条红。
    designRef: 'E §4 F3；main-v2 命令条「格式化」动作',
    mutate: {
      file: 'src/client/sql-run-workspace.tsx',
      find: crlf('      request.apply(result)', '      onChange(result.text)'),
      replace: crlf('      return'),
      description: '格式化在 apply/onChange 前直接 return（空实现），F3 的 changed 读数变红',
    },
    async run({ page }) {
      const original = await readEditorText(page)
      if (!original) return ok(false, { missing: EDITOR }, { changed: true, restored: original })
      await page.click(FORMAT)
      await page.waitForTimeout(250)
      const changed = await readEditorText(page)
      if (!changed || changed === original) return ok(false, { original, changed, restored: null }, { changed: true, restored: original })
      await page.keyboard.press('Control+z')
      await page.waitForTimeout(250)
      const restored = await readEditorText(page)
      return ok(restored === original, { original, changed, restored }, { changed: true, restored: original })
    },
  },
  {
    id: 'F4 清空需二次确认',
    dim: 'behavior',
    expected: '点清空 → 出现确认对话框（正文未变）→ 确认后编辑器为空',
    // 变异判法：删掉清空前的 confirm（现实现即如此），对话框不会出现，本条红。
    designRef: 'E §4 F4（清空二次确认）；main-v2 命令条「清空」动作',
    mutate: {
      file: 'src/client/sql-run-workspace.tsx',
      find: crlf(
        '    const ok = await confirm({',
        '      title: \'清空查询与结果\',',
        '      body: \'清空后编辑器正文与本次执行结果都会被移除，且无法撤销。\',',
        '      confirmLabel: \'清空\',',
        '      danger: true,',
        '    })',
        '    if (!ok) return',
      ),
      replace: crlf(
        '    const ok = true',
        '    if (!ok) return',
      ),
      description: '去掉清空前的二次确认，点清空立即清空正文',
    },
    async run({ page }) {
      const before = await readEditorText(page)
      if (!before) return ok(false, { missing: EDITOR }, { dialog: true })
      await page.click(CLEAR)
      await page.waitForTimeout(350)
      const dialog = await page.evaluate(() => {
        const node = document.querySelector('[role=dialog]')
        if (!node || !node.getClientRects().length) return null
        return {
          label: node.getAttribute('aria-label') || '',
          text: (node.textContent || '').trim(),
          buttons: [...node.querySelectorAll('button')].map((item) => (item.textContent || '').trim()).filter(Boolean),
        }
      })
      const during = await readEditorText(page)
      if (!dialog) return ok(false, { dialog: null, textAfterClick: during }, { dialog: true, textBeforeConfirm: before })
      const confirm = page.locator('[role=dialog]').locator('button').filter({ hasText: /^(清空|确认|确定)$/ })
      if (!(await confirm.count())) return ok(false, { dialog, textBeforeConfirm: during }, { dialog: true, confirmButton: true })
      await confirm.first().click()
      await page.waitForTimeout(300)
      const after = await readEditorText(page)
      return ok(after === '' && during === before, { dialog, textBeforeConfirm: during, textAfterConfirm: after },
        { dialog: true, textBeforeConfirm: before, textAfterConfirm: '' })
    },
  },
  // F5「维护开关翻转并拦写」随入口删除而作废：功能已移除，断言废止（不再有 aria-pressed 可翻、也无开关可点）。

  // ---------------------------- 交互 3 ----------------------------
  {
    id: 'I1 编辑器 Ctrl+Enter 执行一次',
    dim: 'interaction',
    expected: '焦点在编辑器时按 Ctrl+Enter：execute 计数 +1（恰好 1 次）',
    // 变异判法：删掉 editor.tsx 的 Mod-Enter keymap，计数停在 0，本条红。
    designRef: 'E §4 I1；editor.tsx keymap Mod-Enter → onRun',
    mutate: {
      file: 'src/client/editor.tsx',
      find: lf(
        "        { key: 'Mod-Enter', run: editor => {",
        '          const selection = editor.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to)',
        "          current.current.onRun(selection.trim() ? selection : undefined, selection.trim() ? 'current' : 'all')",
        '          return true',
        '        } },',
      ),
      replace: '',
      description: '删掉编辑器 Mod-Enter 键位，Ctrl+Enter 不再派发执行，I1 的 calls 停在 0',
    },
    async run({ page }) {
      await armBridge(page)
      await page.click(EDITOR)
      await page.keyboard.press('Control+Enter')
      await page.waitForTimeout(500)
      const probe = await readProbe(page)
      return ok(probe?.calls === 1, { calls: probe?.calls ?? null, sqls: probe?.sqls ?? [] }, { calls: 1 })
    },
  },
  {
    id: 'I2 运行中显示停止且可中止',
    dim: 'interaction',
    expected: '执行挂起时主按钮文案变「停止」；点停止 → 中止 1 次、按钮回到「运行」',
    // 变异判法：删掉 busy&&cancel 的停止分支，按钮恒显示「运行」，本条红。
    designRef: 'E §4 I2；sql-cmdbar.tsx 停止分支 + onCancel→AbortController',
    mutate: {
      file: 'src/client/sql-cmdbar.tsx',
      find: lf(
        '    {actions.run && (cancelling',
        '      ? <Button variant="primary" style={primaryStyle} onClick={() => onCancel?.()}><FitLabel text={runLabel} /></Button>',
        `      : <Button variant="primary" disabled={runDisabled} style={primaryStyle} onClick={onRun}><FitLabel text={runLabel} /></Button>)}`,
      ),
      replace: lf(
        `    {actions.run && <Button variant="primary" disabled={runDisabled} style={primaryStyle} onClick={onRun}><FitLabel text={runLabel} /></Button>}`,
      ),
      description: '删掉执行中的「停止」分支，按钮恒定显示「运行」，I2 的 running 读数变红',
    },
    async run({ page }) {
      await armBridge(page, 2500)
      await page.click(PRIMARY)
      await page.waitForFunction((selector) => (document.querySelector(selector)?.textContent || '').trim() === '停止', PRIMARY, { timeout: 3000 })
      const running = (await page.textContent(PRIMARY) || '').trim()
      await page.click(PRIMARY)
      await page.waitForFunction((selector) => (document.querySelector(selector)?.textContent || '').trim() === '运行', PRIMARY, { timeout: 5000 })
      const settled = (await page.textContent(PRIMARY) || '').trim()
      const probe = await readProbe(page)
      return ok(running === '停止' && settled === '运行' && probe?.aborted === 1 && probe?.calls === 1,
        { running, settled, calls: probe?.calls ?? null, aborted: probe?.aborted ?? null },
        { running: '停止', settled: '运行', aborted: 1 })
    },
  },
  {
    id: 'I3 连按两次运行不并行',
    dim: 'interaction',
    expected: '执行挂起时连按两次运行：execute 计数仍为 1（第二次被 busy 拦下或转为停止，不另起并行执行）',
    // 变异判法：去掉 execute 的 busy 守卫并让第二次也 runBatch，计数变 2，本条红。
    designRef: 'E §4 I3；use-tab-execution / sql-workspace-tab execute 的 busy 守卫',
    mutate: {
      file: 'src/client/sql-workspace-tab.tsx',
      find: crlf(
        '  const execute = async (runSelection?: string, mode: \'current\' | \'all\' = \'all\') => {',
        '    if (busy || executionLock.current) return',
        '    const text = runSelection?.trim() ? runSelection : mode === \'current\' && selection.trim() ? selection : sql',
        '    if (!text.trim()) return',
        '    executionLock.current = true',
        '    const run = runBatch(createSqlBatch([text]), { keep: keepResults })',
        '    const sequence = runSeq.current',
        '    try { await run } finally { if (runSeq.current === sequence) executionLock.current = false }',
        '  }',
      ),
      replace: crlf(
        '  const execute = async (runSelection?: string, mode: \'current\' | \'all\' = \'all\') => {',
        '    if (busy) return',
        '    const text = runSelection?.trim() ? runSelection : mode === \'current\' && selection.trim() ? selection : sql',
        '    if (!text.trim()) return',
        '    await runBatch(createSqlBatch([text]), { keep: keepResults })',
        '  }',
      ),
      description: '去掉 execute 的同步执行锁，连按两次会发两次请求',
    },
    async run({ page }) {
      await armBridge(page, 1500)
      // 同一个事件循环里连点两次：模拟用户最快连按，绕过 Playwright 的逐步 actionability 等待。
      await page.evaluate((selector) => {
        const node = document.querySelector(selector)
        node?.click()
        node?.click()
      }, PRIMARY)
      await page.waitForTimeout(350)
      const probe = await readProbe(page)
      return ok(probe?.calls === 1, { calls: probe?.calls ?? null, aborted: probe?.aborted ?? null, sqls: probe?.sqls ?? [] }, { calls: 1 })
    },
  },
]

/** 场景标签 + 重挂主题（fixture.reset() 是整页 goto，主题会掉回默认）。 */
for (const check of checks) {
  const run = check.run
  const beforeEach = check.beforeEach
  check.run = async (ctx) => {
    SCENE = `${ctx.viewport.width}/${ctx.theme}`
    return run(ctx)
  }
  check.beforeEach = async (ctx) => {
    if (beforeEach) await beforeEach(ctx)
    if (typeof ctx.fixture?.setTheme === 'function') await ctx.fixture.setTheme(ctx.page, ctx.theme)
  }
}

export const moduleSpec = {
  id: 'm03',
  name: 'SQL 命令条与执行编排',
  regions: ['R-M15', 'R-M16', 'R-M17', 'R-M18', 'R-M21', 'R-N04'],
  viewports: [
    { width: 575, label: '575 窄档（抽屉关闭）' },
    { width: 1024, label: '1024 窄档贴边' },
    { width: 1280, label: '1280 宽屏' },
  ],
  theme: ['light', 'dark'],
  fixture: {
    build: () => createWorkbenchFixture({
      connections: [
        fixtureConnection({
          id: 'app-mysql-live', name: 'app-mysql', database: 'app', live: true,
          queryTabs: [{ id: 'q1', name: '查询 1', sql: 'SELECT id, name FROM t_user' }],
        }),
      ],
      schemas: ['app'],
      tables: { app: ['t_user'] },
      columns: [{ name: 'id', type: 'bigint', key: 'PRI', comment: '' }, { name: 'name', type: 'varchar', key: '', comment: '名称' }],
      result: { columns: ['id', 'name'], rows: RESULT_ROWS },
      // 575 视口左栏是覆盖式抽屉：不关掉会拦截命令条点击（F1/I1/I2/I3 会 30s 超时）。
      drawerNarrow: 'closed',
      // 不开 autoRun：F1/I3 的 execute 计数必须从 0 起，断言自己点运行。
    }),
  },
  checks,
}

await runModule(moduleSpec.id, moduleSpec)
