/**
 * m01 模块验收用例草稿：侧栏头部与搜索条（我的连接 / 工具按钮 / 搜索框）。
 *
 * 契约：scripts/verify-modules/_runner.mjs 由 m00 交付，导出
 *   runModule(id, { regions, viewports, theme, fixture, checks })
 * 本文件在夹具接上 `fixture.build()` 之前只输出 `na: 未实现`，断言与设计取值已写死。
 *
 * 刻度出处（只认设计稿行号，不从现 CSS 倒推）：
 *   标题行 26      .trae/documents/ui-redesign-main-v2.html L110 `.side-head{height:26px;...padding:0 6px 0 9px}`
 *   标题字 10/700  L111 `.side-title{font-size:10px;font-weight:700;letter-spacing:.7px;color:var(--db-muted)}`
 *   工具条         L112 `.side-tools{gap:0}` / L113 `.side-tools .icon-btn{width:20px;height:20px}` / L114 `.ic{13px}`
 *   搜索行 24      L115 `.side-search{margin:0 7px 5px;...gap:5px;height:24px;padding:0 6px;border:1px ...}`
 *   搜索框文本     L117 `input{flex:1;min-width:0;border:0;background:none;outline:0;font-size:12px;color:var(--db-text)}`
 *   占位色         L118 `input::placeholder{color:var(--db-placeholder)}`
 *   放大镜 12      L119 `.side-search .ic{width:12px;height:12px}`
 *   命中数提示条   L120 `.search-notice{margin:0 7px 4px;padding:3px 5px;...}`
 *
 * 边界（E §2）：只测工具条几何与 SearchField 接口；输入后的过滤结果归 m09（workbench-shell 状态）。
 *
 * 已知偏差（本文件内标注，不静默放宽）：
 *   1) SearchField 没有 `onClear` 形参，清空走 `onChange(resetValue)`（SC-09 唯一实现，不另开第二条清空路径）。
 *   2) C2 的「标题行底 1px --db-line」在 main-v2 L110 中无 border 声明 → 记 DESIGN-GAP，不判绿也不判红。
 */
import { runModule } from './_runner.mjs'
import { createWorkbenchFixture, fixtureConnection } from '../lib/acceptance-shared.mjs'

const TOOLBAR = '.db-connection-search-toolbar'
const HEAD = `${TOOLBAR} .db-sidebar-head`
const TOOLS = `${TOOLBAR} .db-sidebar-tools`
const SEARCH = `${TOOLBAR} .db-sidebar-search>.db-catalog-search`
const INPUT = `${TOOLBAR} .db-sidebar-search input`
const SCALE = { head: 26, search: 24, toolButton: 20, toolIcon: 13, searchIcon: 12, margin: 7, padding: 6, gap: 5 }

/** 在页面内把任意颜色（含 color()/oklch()）落成真实像素，避免字符串比较造成的假绿。 */
const RESOLVE_COLOR = `(token) => {
  const host = document.querySelector('.db-workbench') || document.documentElement
  const raw = getComputedStyle(host).getPropertyValue(token).trim()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d')
  ctx.clearRect(0, 0, 1, 1)
  ctx.fillStyle = '#000'
  ctx.fillStyle = raw
  ctx.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
  return 'rgba(' + r + ',' + g + ',' + b + ',' + (a / 255).toFixed(3) + ')'
}`

const ok = (pass, actual, expected, extra = {}) => ({ pass, actual, expected, ...extra })

export const checks = [
  // ---------- V 布局 7 ----------
  {
    id: 'V1',
    dim: 'layout',
    mutation: '标题行 26 → 32，head 高度读数必须变红',
    mutate: {
      file: 'src/client/style.css',
      find: '.db-connection-search-toolbar .db-sidebar-head{height:26px;',
      replace: '.db-connection-search-toolbar .db-sidebar-head{height:32px;',
      description: '标题行 height 26→32（m01-10.css:17）',
    },
    expected: '标题行 26 + 搜索行 24，且搜索行在标题行下方',
    designRef: 'main-v2 L110 .side-head{height:26px}；L115 .side-search{height:24px}',
    async run({ page }) {
      const m = await page.evaluate(([HEAD_, SEARCH_]) => {
        const head = document.querySelector(HEAD_)
        const search = document.querySelector(SEARCH_)
        if (!head || !search) return null
        const h = head.getBoundingClientRect()
        const s = search.getBoundingClientRect()
        return { head: h.height, search: s.height, stacked: s.top >= h.bottom - 0.5 }
      }, [HEAD, SEARCH])
      if (!m) return ok(false, null, '标题行与搜索行同时存在')
      return ok(Math.abs(m.head - SCALE.head) <= 1 && Math.abs(m.search - SCALE.search) <= 1 && m.stacked, m, { head: SCALE.head, search: SCALE.search, stacked: true })
    },
  },
  {
    id: 'V2',
    dim: 'layout',
    mutation: '工具条容器 flex-direction 改 row（工具行与搜索行同排），separate 必须变红',
    mutate: {
      file: 'src/client/style.css',
      find: '.db-sidebar-toolbar.db-connection-search-toolbar{display:flex;flex-direction:column;',
      replace: '.db-sidebar-toolbar.db-connection-search-toolbar{display:flex;flex-direction:row;',
      description: '两行纵向布局改横排（m01-10.css:16）',
    },
    expected: '搜索框独占一行，纵向不与工具按钮同排（搜索行顶 ≥ 工具行底）',
    designRef: 'main-v2 L115-119',
    async run({ page }) {
      const m = await page.evaluate(([TOOLS_, SEARCH_]) => {
        const tools = document.querySelector(TOOLS_)
        const search = document.querySelector(SEARCH_)
        if (!tools || !search) return null
        const t = tools.getBoundingClientRect()
        const s = search.getBoundingClientRect()
        return { separate: s.top >= t.bottom - 0.5, sameParent: tools.parentElement === search.parentElement }
      }, [TOOLS, SEARCH])
      if (!m) return ok(false, null, '工具组与搜索框同时存在')
      return ok(m.separate && !m.sameParent, m, { separate: true, sameParent: false })
    },
  },
  {
    id: 'V3',
    dim: 'layout',
    mutation: '搜索行左右外边距 7 → 20，宽度读数必须变红',
    mutate: {
      file: 'src/client/style.css',
      find: '.db-connection-search-toolbar .db-sidebar-search{display:flex;flex:none;min-width:0;margin:0 7px 5px}',
      replace: '.db-connection-search-toolbar .db-sidebar-search{display:flex;flex:none;min-width:0;margin:0 20px 5px}',
      description: '搜索行 margin 7→20（m01-10.css:22）',
    },
    expected: '搜索框宽 = 内容列宽 − 14（±2）',
    designRef: 'main-v2 L115 margin:0 7px 5px；design-measure.json#MAIN/sidebar/.side-search（195×24）',
    async run({ page }) {
      const m = await page.evaluate(([TOOLBAR_, SEARCH_]) => {
        const bar = document.querySelector(TOOLBAR_)
        const search = document.querySelector(SEARCH_)
        if (!bar || !search) return null
        return { column: bar.clientWidth, width: search.getBoundingClientRect().width }
      }, [TOOLBAR, SEARCH])
      if (!m) return ok(false, null, '工具条与搜索框同时存在')
      const expect = m.column - SCALE.margin * 2
      return ok(Math.abs(m.width - expect) <= 2, { width: m.width, column: m.column }, { width: expect })
    },
  },
  {
    id: 'V4',
    dim: 'layout',
    mutation: '搜索框 gap 5 → 9，gap 读数必须变红',
    mutate: {
      file: 'src/client/style.css',
      find: '.db-connection-search-toolbar .db-sidebar-search>.db-catalog-search{flex:1;min-width:0;height:24px;padding:0 6px;gap:5px;',
      replace: '.db-connection-search-toolbar .db-sidebar-search>.db-catalog-search{flex:1;min-width:0;height:24px;padding:0 6px;gap:9px;',
      description: '搜索框 column-gap 5→9（m01-10.css:23）',
    },
    expected: '搜索框 1px 边、padding 0 6、gap 5',
    designRef: 'main-v2 L115-116',
    async run({ page }) {
      const m = await page.evaluate(([SEARCH_]) => {
        const el = document.querySelector(SEARCH_)
        if (!el) return null
        const style = getComputedStyle(el)
        return { border: parseFloat(style.borderTopWidth), borderStyle: style.borderTopStyle, left: parseFloat(style.paddingLeft), right: parseFloat(style.paddingRight), gap: parseFloat(style.columnGap) }
      }, [SEARCH])
      if (!m) return ok(false, null, '搜索框存在')
      const pass = m.border === 1 && m.borderStyle === 'solid' && m.left === SCALE.padding && m.right === SCALE.padding && m.gap === SCALE.gap
      return ok(pass, m, { border: 1, padding: SCALE.padding, gap: SCALE.gap })
    },
  },
  {
    id: 'V5',
    dim: 'layout',
    mutation: '工具按钮 20 → 26，按钮尺寸读数必须变红',
    mutate: {
      file: 'src/client/style.css',
      find: '.db-connection-search-toolbar .db-sidebar-tools>.db-icon-button{width:20px;height:20px;min-width:20px;min-height:20px}',
      replace: '.db-connection-search-toolbar .db-sidebar-tools>.db-icon-button{width:26px;height:26px;min-width:26px;min-height:26px}',
      description: '工具按钮 20→26（m01-10.css:21）',
    },
    expected: '放大镜 12×12、工具按钮 20×20、工具图标 13×13、清空按钮命中区 24×24（图标 10）',
    designRef: 'main-v2 L113-114 / L119；清空命中区为设计缺省（无障碍 ≥24，Leader 裁决 2026-11-15）',
    async run({ page }) {
      const m = await page.evaluate(([SEARCH_, TOOLS_]) => {
        const search = document.querySelector(SEARCH_)
        const searchIcon = search?.querySelector(':scope>svg')
        const clearBox = search?.querySelector(':scope>button')
        const clearIcon = clearBox?.querySelector('svg')
        const buttons = [...document.querySelectorAll(`${TOOLS_}>button`)].map(button => {
          const box = button.getBoundingClientRect()
          const icon = button.querySelector('svg')?.getBoundingClientRect()
          return { w: box.width, h: box.height, iw: icon?.width ?? null, ih: icon?.height ?? null }
        })
        const size = (el) => {
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { w: r.width, h: r.height }
        }
        return { searchIcon: size(searchIcon), buttons, clear: size(clearBox), clearIcon: size(clearIcon) }
      }, [SEARCH, TOOLS])
      if (!m || !m.searchIcon) return ok(false, null, '放大镜存在')
      const near = (value, target, tol) => value !== null && value !== undefined && Math.abs(value - target) <= tol
      const iconOk = near(m.searchIcon.w, SCALE.searchIcon, 0.5) && near(m.searchIcon.h, SCALE.searchIcon, 0.5)
      const buttonsOk = m.buttons.length >= 2 && m.buttons.every(b => near(b.w, SCALE.toolButton, 1) && near(b.h, SCALE.toolButton, 1) && near(b.iw, SCALE.toolIcon, 0.5))
      // 清空按钮只在有输入时存在，这里用「存在则必须达标」的守卫式断言，不造输入。
      const clearOk = !m.clear || (near(m.clear.w, 24, 0.5) && near(m.clear.h, 24, 0.5) && near(m.clearIcon?.w, 10, 0.5))
      return ok(iconOk && buttonsOk && clearOk, m, { searchIcon: SCALE.searchIcon, button: SCALE.toolButton, icon: SCALE.toolIcon, clear: 24, clearIcon: 10 })
    },
  },
  {
    id: 'V6',
    dim: 'layout',
    mutation: '标题字号 12 → 10，字号读数必须变红',
    mutate: {
      file: 'src/client/style.css',
      find: '.db-connection-search-toolbar .db-sidebar-title{font-size:12px;font-weight:600;letter-spacing:0;',
      replace: '.db-connection-search-toolbar .db-sidebar-title{font-size:10px;font-weight:600;letter-spacing:0;',
      description: '标题 font-size 12→10（m01-10.css:19）',
    },
    expected: '标题「我的连接 · N」12px / 600 / 字距 0',
    designRef: '用户要求：连接树对齐 exec（标题 12/600，带连接数）',
    async run({ page }) {
      const m = await page.evaluate(([HEAD_]) => {
        const el = document.querySelector(`${HEAD_} .db-sidebar-title`)
        if (!el) return null
        const style = getComputedStyle(el)
        // Chrome 把 letter-spacing:0 序列化成 normal；这里统一成 0 再判，避免 NaN。
        return { text: el.textContent.trim(), size: parseFloat(style.fontSize), weight: parseFloat(style.fontWeight), spacing: style.letterSpacing === 'normal' ? 0 : parseFloat(style.letterSpacing) }
      }, [HEAD])
      if (!m) return ok(false, null, '标题元素存在')
      const pass = m.text.startsWith('我的连接') && Math.abs(m.size - 12) <= 0.5 && m.weight >= 600 && Math.abs(m.spacing) <= 0.1
      return ok(pass, m, { text: '我的连接 · N', size: 12, weight: 600, spacing: 0 })
    },
  },
  {
    id: 'V7',
    dim: 'layout',
    mutation: '工具组右外边距 -80px（挤出标题行右边界），toolsOut 必须变红',
    mutate: {
      file: 'src/client/style.css',
      find: '.db-connection-search-toolbar .db-sidebar-tools{display:flex;align-items:center;gap:0;flex:none}',
      replace: '.db-connection-search-toolbar .db-sidebar-tools{display:flex;align-items:center;gap:0;flex:none;margin-right:-80px}',
      description: '工具组外扩 80px 出标题行（m01-10.css:20）',
    },
    expected: '575 窄栏下头部不换行、不横向溢出、按钮不出框',
    designRef: 'main-v2 L110 / L115（R-M12 判据）',
    async run({ page }) {
      const m = await page.evaluate(([HEAD_, TOOLS_, TOOLBAR_, SEARCH_]) => {
        const head = document.querySelector(HEAD_)
        const tools = document.querySelector(TOOLS_)
        const bar = document.querySelector(TOOLBAR_)
        const search = document.querySelector(SEARCH_)
        if (!head || !tools || !bar || !search) return null
        const h = head.getBoundingClientRect()
        const t = tools.getBoundingClientRect()
        const b = bar.getBoundingClientRect()
        const s = search.getBoundingClientRect()
        return {
          headOverflow: head.scrollHeight > head.clientHeight + 1 || head.scrollWidth > head.clientWidth + 1,
          toolsOut: t.right > h.right + 0.5,
          searchOut: s.right > b.right + 0.5 || s.left < b.left - 0.5,
          headHeight: h.height,
        }
      }, [HEAD, TOOLS, TOOLBAR, SEARCH])
      if (!m) return ok(false, null, '头部结构存在')
      return ok(!m.headOverflow && !m.toolsOut && !m.searchOut && Math.abs(m.headHeight - SCALE.head) <= 1, m, { headOverflow: false, toolsOut: false, searchOut: false, headHeight: SCALE.head })
    },
  },
  // ---------- C 颜色 2 ----------
  {
    id: 'C1',
    dim: 'color',
    mutation: '输入文本色 --db-text → --db-muted，颜色比对必须变红',
    mutate: {
      file: 'src/client/style.css',
      find: '.db-connection-search-toolbar .db-sidebar-search>.db-catalog-search input{border:0;background:none;outline:0;padding:0;font-size:12px;color:var(--db-text)}',
      replace: '.db-connection-search-toolbar .db-sidebar-search>.db-catalog-search input{border:0;background:none;outline:0;padding:0;font-size:12px;color:var(--db-muted)}',
      description: '输入文本色换 token（m01-10.css:25）',
    },
    expected: '输入文本 --db-text、占位 --db-placeholder、边框 --db-line、底色 --db-panel',
    designRef: 'main-v2 L115-117',
    async run({ page }) {
      const m = await page.evaluate(`(() => {
        const resolve = ${RESOLVE_COLOR}
        const input = document.querySelector('${INPUT}')
        const box = document.querySelector('${SEARCH}')
        if (!input || !box) return null
        return {
          text: getComputedStyle(input).color,
          textExpect: resolve('--db-text'),
          placeholder: getComputedStyle(input, '::placeholder').color,
          placeholderExpect: resolve('--db-placeholder'),
          border: getComputedStyle(box).borderTopColor,
          borderExpect: resolve('--db-line'),
          fill: getComputedStyle(box).backgroundColor,
          fillExpect: resolve('--db-panel'),
        }
      })()`)
      if (!m) return ok(false, null, '输入框与搜索框存在')
      // 比较取三通道数值：计算值是 rgb(r, g, b)，页面内 resolve 出的是 rgba(r,g,b,1.000)，
      // 字符串直比会把同一颜色判成不同（草稿缺陷，判据仍是「颜色 = token」不变）。
      const rgbKey = (value) => (String(value).match(/[\d.]+/g) || []).slice(0, 3).map(Number).join(',')
      const pass = ['text', 'placeholder', 'border', 'fill'].every((key) => rgbKey(m[key]) === rgbKey(m[`${key}Expect`]))
      return ok(pass, m, { text: '--db-text', placeholder: '--db-placeholder', border: '--db-line', fill: '--db-panel' })
    },
  },
  {
    id: 'C2',
    dim: 'color',
    mutation: '工具条底边 0 → 1px --db-line，toolbarBottom 必须变红',
    mutate: {
      file: 'src/client/style.css',
      find: '.db-sidebar-toolbar.db-connection-search-toolbar{display:flex;flex-direction:column;align-items:stretch;gap:0;padding:0;border-bottom:0;min-width:0}',
      replace: '.db-sidebar-toolbar.db-connection-search-toolbar{display:flex;flex-direction:column;align-items:stretch;gap:0;padding:0;border-bottom:1px solid var(--db-line);min-width:0}',
      description: '工具条补回底边（m01-10.css:16）',
    },
    expected: '搜索行底无分隔线（工具条不再自带 border-bottom，下方节点也无上边线）',
    designRef: 'main-v2 L115-116（搜索框自带 1px 边，行底不再叠分隔线）',
    async run({ page }) {
      const m = await page.evaluate((TOOLBAR_) => {
        const bar = document.querySelector(TOOLBAR_)
        if (!bar) return null
        const next = bar.nextElementSibling
        const barStyle = getComputedStyle(bar)
        const nextStyle = next ? getComputedStyle(next) : null
        return {
          toolbarBottom: parseFloat(barStyle.borderBottomWidth),
          nextTop: nextStyle ? parseFloat(nextStyle.borderTopWidth) : 0,
          next: next && (next.className || '').trim(),
        }
      }, TOOLBAR)
      if (!m) return ok(false, null, '工具条存在')
      return ok(m.toolbarBottom === 0 && m.nextTop === 0, m, { toolbarBottom: 0, nextTop: 0 })
    },
  },
  {
    id: 'C2b',
    dim: 'color',
    expected: '标题行底 1px --db-line（E §2 C2 原文）',
    designRef: 'DESIGN-GAP（main-v2 L110 无 border 声明，编号由 Leader 登记）',
    async run() {
      return {
        status: 'DESIGN-GAP',
        actual: '0px（按设计 L110 未加底边）',
        reason: '设计 L110 的 .side-head 只有 height/flex/padding/justify-content，没有 border-bottom；E 句 C2 的「标题行底 1px」是从实现倒推，已裁决不加边',
        guardrail: '标题行 26 高 + 搜索行 24 高的结构存在性由 V1 覆盖',
      }
    },
  },
  {
    id: 'V8',
    dim: 'layout',
    mutation: '关闭按钮 top 1 → 20（压到搜索行），overlap 必须变红',
    mutate: {
      file: 'src/client/style.css',
      find: '.db-connection-drawer-close{position:absolute;right:4px;top:1px;z-index:2}',
      replace: '.db-connection-drawer-close{position:absolute;right:4px;top:20px;z-index:2}',
      description: '关闭按钮下移 19px 侵入搜索行（m01-02.css:3）',
    },
    expected: '窄抽屉（is-connection-compact）关闭按钮与搜索行命中区不重叠',
    designRef: '设计缺省（Leader 裁决：不重叠为硬要求）；关闭按钮 24、top 1，搜索行顶 ≥ 关闭按钮底',
    async run({ page }) {
      const m = await page.evaluate(([SEARCH_]) => {
        const close = document.querySelector('.db-connection-drawer-close')
        const search = document.querySelector(SEARCH_)
        if (!close || !search) return null
        const c = close.getBoundingClientRect()
        const s = search.getBoundingClientRect()
        const hit = !(c.right <= s.left || c.left >= s.right || c.bottom <= s.top || c.top >= s.bottom)
        return { overlap: hit, close: { top: c.top, bottom: c.bottom, left: c.left, right: c.right, h: c.height }, search: { top: s.top, left: s.left, right: s.right, h: s.height } }
      }, [SEARCH])
      if (!m) {
        return { status: 'NOT-QUANTIFIABLE', actual: null, reason: '当前视口未渲染窄抽屉关闭按钮（.db-connection-drawer-close），该条只在窄视口 + 抽屉形态下可测' }
      }
      return ok(!m.overlap, m, { overlap: false, closeTop: 1 })
    },
  },
  // ---------- F 功能 2 ----------
  {
    id: 'F1',
    dim: 'function',
    mutation: '清空按钮回写 onChange(value)（值不清空），cleared.value 必须变红',
    mutate: {
      file: 'src/client/workspace/parts/controls/search-field.tsx',
      find: 'onClick={()=>{onChange(resetValue);input.current?.focus()}}',
      replace: 'onClick={()=>{onChange(value);input.current?.focus()}}',
      description: '清空回调回写当前值（search-field.tsx:17）',
    },
    expected: '受控生效：输入后回显并出现清空按钮，点清空后回空且按钮消失（清空走 onChange(resetValue)，无 onClear 形参）',
    designRef: 'main-v2 L115-119；偏差见文件头「已知偏差 1」',
    async run({ page }) {
      await page.fill(INPUT, 'zzz-no-such-connection')
      const typed = await page.evaluate(([INPUT_, SEARCH_]) => {
        const input = document.querySelector(INPUT_)
        const box = document.querySelector(SEARCH_)
        return {
          value: input.value,
          clear: !!box.querySelector(':scope>button'),
          // 设计 L115-119：图标-输入-清除 三段式
          order: [...box.children].map(node => node.tagName.toLowerCase()),
        }
      }, [INPUT, SEARCH])
      const clear = await page.$(`${SEARCH}>button`)
      if (!clear) return ok(false, typed, { value: 'zzz-no-such-connection', clear: true, order: ['svg', 'input', 'button'] })
      await clear.click()
      const cleared = await page.evaluate(([INPUT_, SEARCH_]) => {
        const input = document.querySelector(INPUT_)
        return { value: input.value, clear: !!document.querySelector(`${SEARCH_}>button`) }
      }, [INPUT, SEARCH])
      const orderOk = typed.order.join(',') === 'svg,input,button'
      const pass = typed.value === 'zzz-no-such-connection' && typed.clear && orderOk && cleared.value === '' && !cleared.clear
      return ok(pass, { typed, cleared }, { typed: 'zzz-no-such-connection', order: 'svg,input,button', cleared: '' })
    },
  },
  {
    id: 'F2',
    dim: 'function',
    mutation: '命中数提示条 display:flex → none，visible 必须变红',
    mutate: {
      file: 'src/client/style.css',
      find: '.db-conn-search-notice{display:flex;flex-wrap:wrap;',
      replace: '.db-conn-search-notice{display:none;flex-wrap:wrap;',
      description: '提示条不渲染（m01-07.css:2）',
    },
    expected: '无匹配时空态文案可见（命中数提示条显示 0 条，非空白）',
    designRef: 'main-v2 L120 .search-notice（搜索结果提示条）',
    async run({ page }) {
      await page.fill(INPUT, 'zzz-no-such-connection')
      await page.waitForSelector('.db-conn-search-notice', { timeout: 4000 }).catch(() => {})
      const m = await page.evaluate(() => {
        const notice = document.querySelector('.db-conn-search-notice')
        if (!notice) return null
        const box = notice.getBoundingClientRect()
        return { text: notice.textContent.trim(), visible: box.height > 0 && box.width > 0 }
      })
      if (!m) return ok(false, null, '命中数提示条出现')
      return ok(m.visible && /0/.test(m.text), m, { visible: true, text: '含「0 条」' })
    },
  },
  // ---------- I 交互 3 ----------
  {
    id: 'I1',
    dim: 'interaction',
    mutation: '清空后不再 focus 输入框，activeElement 读数必须变红',
    mutate: {
      file: 'src/client/workspace/parts/controls/search-field.tsx',
      find: 'onClick={()=>{onChange(resetValue);input.current?.focus()}}',
      replace: 'onClick={()=>{onChange(resetValue)}}',
      description: '删掉清空后的 focus 回填（search-field.tsx:17）',
    },
    expected: '点清空(x) 后焦点仍在输入框',
    designRef: 'E §2 I1（期望 activeElement = input）',
    async run({ page }) {
      await page.fill(INPUT, 'zzz-no-such-connection')
      await page.click(`${SEARCH}>button`)
      const m = await page.evaluate(([INPUT_]) => {
        const input = document.querySelector(INPUT_)
        return { focused: document.activeElement === input, active: document.activeElement?.className || document.activeElement?.tagName }
      }, [INPUT])
      return ok(m.focused, m, { focused: true })
    },
  },
  {
    id: 'I2',
    dim: 'interaction',
    mutation: 'Esc 守卫恒真（Esc 不再清空），value 读数必须变红',
    mutate: {
      file: 'src/client/workspace/parts/controls/search-field.tsx',
      find: "if(event.key!=='Escape'||!value||value===resetValue)return",
      replace: "if(event.key!=='Escape'||true)return",
      description: 'Esc 分支提前返回（search-field.tsx:10）',
    },
    expected: 'Esc 清空且焦点回到树容器（.db-object-sidebar 内）',
    designRef: 'E §2 I2（activeElement 在树容器）',
    async run({ page }) {
      await page.fill(INPUT, 'zzz-no-such-connection')
      await page.focus(INPUT)
      await page.keyboard.press('Escape')
      const m = await page.evaluate(([INPUT_]) => {
        const input = document.querySelector(INPUT_)
        const sidebar = document.querySelector('.db-object-sidebar')
        return { value: input.value, inTree: !!sidebar && !!document.activeElement && (document.activeElement === sidebar || sidebar.contains(document.activeElement)), active: document.activeElement?.className || document.activeElement?.tagName }
      }, [INPUT])
      return ok(m.value === '' && m.inTree, m, { value: '', inTree: true })
    },
  },
  {
    id: 'I3',
    dim: 'interaction',
    mutation: '新建连接按钮去掉 onClick，.db-dialog 必须不出现',
    mutate: {
      file: 'src/client/workspace/shell/connection-tree-toolbar.tsx',
      find: 'aria-label="新建连接" title="新建连接" onClick={onAddConnection}',
      replace: 'aria-label="新建连接" title="新建连接"',
      description: '解绑新建连接的点击（connection-tree-toolbar.tsx:23）',
    },
    expected: '新建连接按钮打开弹窗（.db-dialog 出现）',
    designRef: 'E §2 I3；main-v2 L113 工具按钮',
    async run({ page }) {
      await page.click(`${TOOLS}>button[aria-label="新建连接"]`)
      await page.waitForSelector('.db-dialog', { timeout: 4000 }).catch(() => {})
      const m = await page.evaluate(() => {
        const dialog = document.querySelector('.db-dialog')
        if (!dialog) return null
        const box = dialog.getBoundingClientRect()
        return { visible: box.height > 0, label: dialog.getAttribute('aria-label') }
      })
      if (!m) return ok(false, null, '.db-dialog 出现')
      return ok(m.visible, m, { visible: true })
    },
  },
]

export const moduleSpec = {
  id: 'm01',
  name: '侧栏头部与搜索条',
  // modules.json 的 R-M11 / R-M12 落在 regions.json 的「左树」区域；region 级断言由 m02 承接，这里只测头部几何。
  regions: [],
  viewports: [
    { width: 575, height: 900, label: '575 窄栏' },
    { width: 1280, height: 900, label: '1280' },
  ],
  theme: ['light', 'dark'],
  fixture: {
    route: 'connection-tree',
    // 夹具需要：2 连接 + 1 文件夹 + 6 个连接名（含 1 个超长名），跑完删除。
    // 一次建 6 个连接即可同时覆盖 default 与 long-name 两档，不重复起宿主。
    build: () => createWorkbenchFixture({
      folders: [{ id: 'folder-prod', name: '生产环境' }],
      connections: [
        fixtureConnection({ id: 'conn-orders', name: '订单库', folderId: 'folder-prod' }),
        fixtureConnection({ id: 'conn-report', name: '报表库', folderId: 'folder-prod' }),
        fixtureConnection({ id: 'conn-logs', name: '日志归档库' }),
        fixtureConnection({ id: 'conn-long', name: '华东生产环境订单主库（只读副本，禁止写入）' }),
        fixtureConnection({ id: 'conn-sandbox', name: '沙箱' }),
        fixtureConnection({ id: 'conn-warehouse', name: '数仓' }),
      ],
    }),
  },
  checks,
}

await runModule(moduleSpec.id, moduleSpec)
