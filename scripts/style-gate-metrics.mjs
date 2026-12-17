/**
 * 反傻大 + 窄宽闸门的实机测量。
 * collectStyleMetrics 会被 Playwright 序列化后在页面内执行，内部禁止引用模块作用域变量。
 */
export async function collectStyleMetrics({ page, mode, limits, exemptions = {}, heightExemptions = [], fontExemptions = [] }) {
  const root = document.querySelector('[data-instance=main]')
  if (!root) throw new Error('style gate root missing: [data-instance=main]')
  const viewport = { width: window.innerWidth, height: window.innerHeight }
  const canvas = document.createElement('canvas').getContext('2d')

  // 用真实像素读回颜色：canvas.fillStyle 归一化只认 #/rgba()，遇到 color()/color-mix()/oklch() 会返回 null，
  // 让断言被静默跳过。clearRect + fillRect + getImageData 由浏览器完成任意 CSS 颜色到 sRGB 的换算。
  const colorCache = new Map()
  function color(value) {
    if (!canvas || !value) return null
    if (colorCache.has(value)) return colorCache.get(value)
    canvas.clearRect(0, 0, 1, 1)
    // 透明哨兵：非法值会被浏览器忽略，fillStyle 停留在此，据此判定无效。
    canvas.fillStyle = 'rgba(0, 0, 0, 0)'
    canvas.fillStyle = value
    if (canvas.fillStyle === 'rgba(0, 0, 0, 0)') return null
    canvas.fillRect(0, 0, 1, 1)
    const data = canvas.getImageData(0, 0, 1, 1).data
    const rgba = { r: data[0], g: data[1], b: data[2], a: data[3] / 255 }
    colorCache.set(value, rgba)
    return rgba
  }

  const same = (a, b) => !!a && !!b && Math.abs(a.r - b.r) <= 1 && Math.abs(a.g - b.g) <= 1 && Math.abs(a.b - b.b) <= 1 && Math.abs(a.a - b.a) <= 0.02
  const composite = (top, bottom) => ({
    r: top.r * top.a + bottom.r * (1 - top.a),
    g: top.g * top.a + bottom.g * (1 - top.a),
    b: top.b * top.a + bottom.b * (1 - top.a),
    a: 1,
  })
  const luminance = ({ r, g, b }) => {
    const channel = value => {
      const v = value / 255
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
  }
  const ratio = (a, b) => {
    const x = luminance(a), y = luminance(b)
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
  }
  const intersectViewport = rect => rect.bottom > 0 && rect.top < viewport.height && rect.right > 0 && rect.left < viewport.width
  const visible = el => {
    if (el.closest('[data-style-demo],[aria-hidden=true]')) return false
    // 收起 details 内的内容在 Ctrl+F 下仍可被浏览器展开检索，属于产品可见内容；交给浏览器判定可见性。
    if (!(el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? true)) return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0 && intersectViewport(rect)
  }
  // 豁免键与违规描述共用同一条归一化管线：键只由 tag/id/class/aria-label 组成，
  // 描述再追加可见文本；title 不再参与键（它现在只在裁切时挂载，作为键会随内容漂移）。
  function describe(el, { text = true, title = true } = {}) {
    const tag = el.tagName.toLowerCase()
    const id = el.id ? '#' + el.id : ''
    const classes = [...el.classList].slice(0, 3).map(name => '.' + name).join('')
    const label = el.getAttribute('aria-label') || (title ? el.getAttribute('title') : '') || ''
    const content = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24)
    return tag + id + classes + (label ? `[aria-label="${label}"]` : '') + (text && content ? ` "${content}"` : '')
  }
  const describeKey = el => describe(el, { text: false, title: false })
  const exemptionsSeen = []
  function effectiveBackground(el) {
    const layers = []
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      const bg = color(getComputedStyle(node).backgroundColor)
      if (bg && bg.a > 0) {
        layers.push(bg)
        if (bg.a >= 0.999) break
      }
    }
    let base = { r: 255, g: 255, b: 255, a: 1 }
    for (let index = layers.length - 1; index >= 0; index--) base = composite(layers[index], base)
    return base
  }

  // 浮层（帮助/菜单等）挂在 body 下，但仍属于当前工作台，纳入同一轮实机测量。
  const portalRoots = [...document.querySelectorAll('.db-popover-layer')].filter(el => !root.contains(el) && !el.contains(root))
  const roots = [root, ...portalRoots]
  const queryAll = selector => roots.flatMap(node => [...node.querySelectorAll(selector)])

  const violations = [], counts = { containers: 0, controls: 0, texts: 0, hints: 0, rows: 0, headers: 0, textsContrast: 0, boundaries: 0, infoNotes: 0, warningNotes: 0 }
  const limited = new Map()
  function fail(rule, selector, measured, limit, debugHtml) {
    const list = limited.get(rule) || []
    limited.set(rule, list)
    counts[rule] = (counts[rule] || 0) + 1
    if (list.length < 10) list.push({ rule, selector, measured, limit, ...(debugHtml ? { debugHtml } : {}) })
  }

  // 这里只收集 CSSOM 解析出的 @container 供源码多重集对账，不做形状限制：
  // 匿名条件（现有 4 条，143/146/182/191）、多条件 and/or、style()/scroll-state() 都是合法写法。
  // 真正失效的规则（名称后缺空格、名称后缺查询组）不在 CSSOM 里，交由验收脚本的源码对账兜底。
  const containerSheets = []
  for (const sheet of [...document.styleSheets]) {
    let list
    try { list = sheet.cssRules } catch { continue }
    const rules = []
    // 记录规则所处的 @media/@supports 上下文是否在当前视口生效：
    // 不生效的 @container 不能算“参与”，但仍保留在 CSSOM 里供条数对账。
    const walk = (nodes, active) => {
      for (const rule of nodes) {
        let contextActive = active
        if (typeof CSSMediaRule !== 'undefined' && rule instanceof CSSMediaRule) {
          contextActive = active && matchMedia(rule.conditionText || rule.media.mediaText).matches
        } else if (typeof CSSSupportsRule !== 'undefined' && rule instanceof CSSSupportsRule) {
          contextActive = active && CSS.supports(rule.conditionText)
        }
        if (typeof rule.containerQuery === 'string') { rules.push({ rule, active: contextActive }); continue }
        if (rule.cssRules) walk(rule.cssRules, contextActive)
      }
    }
    walk(list, true)
    if (rules.length) containerSheets.push({ sheet, rules })
  }
  const containerRules = []
  for (const { rules } of containerSheets) {
    for (const { rule, active } of rules) {
      counts.containers++
      const selectors = [...(rule.cssRules || [])].map(inner => inner.selectorText).filter(Boolean)
      containerRules.push({ name: rule.containerName || '', query: rule.containerQuery || '', selector: selectors[0] || '', selectors, contextActive: active })
    }
  }

  // 运行时参与性：CSSOM 里有规则，不代表容器真的建立。逐元素读取计算值，只关心被规则引用的容器名：
  // 记录是否真正建立（container-type≠normal）、后代是否命中该名字下的任一规则选择器、内容盒尺寸。
  const namedSelectors = new Map()
  for (const rule of containerRules) {
    if (!rule.name) continue
    const list = namedSelectors.get(rule.name) || []
    for (const selector of rule.selectors) if (!list.includes(selector)) list.push(selector)
    namedSelectors.set(rule.name, list)
  }
  const containerHosts = [], seenHosts = new Set()
  if (namedSelectors.size) {
    for (const el of roots.flatMap(node => [node, ...node.querySelectorAll('*')])) {
      const style = getComputedStyle(el)
      const names = (style.containerName || '').split(/\s+/).filter(name => name && name !== 'none' && namedSelectors.has(name))
      if (!names.length) continue
      const type = style.containerType || 'normal'
      // 容器查询用的是内容盒尺寸；去掉边框与内边距，避免把 479/639 这类断点算偏。
      const rect = el.getBoundingClientRect()
      const insetX = (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.borderRightWidth) || 0) + (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
      const insetY = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0) + (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
      for (const name of names) {
        const matchedSelectors = namedSelectors.get(name).filter(selector => { try { return !!el.querySelector(selector) } catch { return false } })
        const host = { name, type, established: type !== 'normal', descendantMatched: matchedSelectors.length > 0, matchedSelectors, width: Math.max(0, rect.width - insetX), height: Math.max(0, rect.height - insetY), element: describe(el) }
        const key = [host.name, host.type, host.descendantMatched, host.element].join('|')
        if (seenHosts.has(key)) continue
        seenHosts.add(key)
        containerHosts.push(host)
      }
    }
  }

  // 多行输入框高度由内容决定，不参与控件高度上限。
  // 全屏遮罩按钮承担点击关闭，不是控件；列表项按钮的高度由行内容决定，按行口径校验。
  // 表头排序按钮撑满 30px 表头（2026-12-11 表头 27→30），属行类控件，不吃 28 上限。
  // 页签条与结果页签按容器满高（38 / 35），满高是有意设计，不吃 28 上限；命中区下限仍由页签条本身保证。
  // 页签条内的「对象/AI」入口与页签同样随条满高，按同族处理。
  // `.db-queries-row-main` 是 58 高的两行查询条目本体（设计 mockup-2026-12-17/query-redesign）：整行可点，不是 28 高的控件。
  const rowLikeControl = el => el.matches('.db-template-list-main,.db-ai-day-head,.db-ai-item-main,.db-queries-row-main,.db-grid th>button,.db-query-tab,.db-query-result-tabs>button') || (el.matches('button') && !!el.closest('.db-task-strip'))
  // 结果区子页签必须与 --db-rtab-height 同刻度（设计稿：页签行 25 = 24 + 1px 底线）。
  const resultTabHeight = parseFloat(getComputedStyle(root).getPropertyValue('--db-rtab-height')) || 24
  const controls = queryAll('button,input:not([type=checkbox]):not([type=radio]):not([type=hidden]),select,[role=button],[role=tab],[role=menuitem],[role=option]')
    .filter(el => !el.closest('.cm-editor,[contenteditable=true],[role=tooltip]'))
    // 页签外壳保持 32px（plugin-ui-acceptance 已锁定），页签项自身仍按 28px 校验。
    .filter(el => !el.matches('.db-task-strip,.db-query-tabs,.db-panel-backdrop'))
    // 结果页脚（22）、网格内查找条（19）按设计刻度是密集工具条，行号按钮与行同高（23），
    // 树折叠箭头按设计是 14×16 的步长列、所在行高 20，均放不下 24px 命中区，不参与 24px 下限。
    // 页签关闭按钮：v4 裁决视觉/布局 20×20（图标 14），指针命中区由 2px 伪元素补到 24×24；
    // 页签条已压到 26 满高，按钮若占 24 会把页签撑高，故按密集工具条例外。
    .filter(el => !el.closest('.db-query-result-foot,.db-grid-search,.db-row-number,.db-tree-twist,.db-query-tab .db-icon-button'))
    .filter(visible)
  for (const el of controls) {
    const rect = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    const iconOnly = !(el.textContent || '').trim() && !!el.querySelector('svg')
    const selector = describe(el)
    // 具名豁免只认冻结值：实测尺寸必须精确等于豁免登记的 size，数值一变立刻恢复按 24 判红。
    // 键用 describeKey（不含文本/title），与违规描述同一条归一化管线。
    const exemption = exemptions[describeKey(el)]
    const frozen = exemption ? exemption.size : undefined
    const heightScopeExempt = heightExemptions.find(item => rect.height === item.size && el.matches(item.scope))
    const heightExempt = frozen === rect.height || !!heightScopeExempt
    const iconExempt = frozen === rect.width && frozen === rect.height
    if (exemption) exemptionsSeen.push({ kind: 'icon', key: describeKey(el), page, mode, width: viewport.width, size: rect.height, frozen: exemption.size, matched: frozen === rect.height })
    if (rect.height < limits.interactiveMinHeight) {
      for (const item of heightExemptions) {
        if (el.matches(item.scope)) exemptionsSeen.push({ kind: 'height', scope: item.scope, page, mode, width: viewport.width, size: rect.height, frozen: item.size, matched: rect.height === item.size })
      }
    }
    counts.controls++
    if (!rowLikeControl(el) && rect.height > limits.controlMaxHeight) fail('control-max-height', selector, rect.height.toFixed(1) + 'px', '≤' + limits.controlMaxHeight + 'px')
    if (rect.height < limits.interactiveMinHeight && !heightExempt) fail('interactive-min-height', selector, rect.height.toFixed(1) + 'px', '≥' + limits.interactiveMinHeight + 'px')
    if (iconOnly && (rect.width < limits.iconMinSize || rect.height < limits.iconMinSize) && !iconExempt) {
      fail('icon-hit-area', selector, `${rect.width.toFixed(1)}×${rect.height.toFixed(1)}px`, `≥${limits.iconMinSize}×${limits.iconMinSize}px`)
    }
    if (el.closest('.db-query-result-tabs') && Math.abs(rect.height - resultTabHeight) > 0.5) {
      fail('result-tab-height', describe(el), rect.height.toFixed(1) + 'px', '=' + resultTabHeight + 'px')
    }
    if (mode === 'dark' && !el.disabled && !el.closest('[disabled]')) {
      const borderWidth = parseFloat(style.borderTopWidth) || 0
      if (borderWidth > 0 && style.borderTopStyle !== 'none') {
        const boundary = color(style.borderTopColor)
        if (boundary && boundary.a > 0.05) {
          counts.boundaries++
          // 边界对比度取“边框 vs 控件外侧背景”，避免填充按钮自身底色导致的 1.00 假失败。
          const outside = effectiveBackground(el.parentElement || root)
          const value = ratio(composite(boundary, outside), outside)
          if (value < limits.boundaryContrastMin) fail('control-boundary-contrast', describe(el), value.toFixed(2), '≥' + limits.boundaryContrastMin)
        }
      }
    }
  }

  const seenText = new Set()
  for (const walkRoot of roots) {
    const walker = document.createTreeWalker(walkRoot, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.nodeValue || '').trim()
      if (!text) continue
      const el = node.parentElement
      if (!el || seenText.has(el)) continue
      // 网格内查找条按设计稿是 10px 密集刻度，字号下限不覆盖该工具条。
      if (el.closest('[data-style-demo],[aria-hidden=true],script,style,text,.cm-gutters,.db-grid-search')) continue
      if (!visible(el)) continue
      const style = getComputedStyle(el)
      const fontSize = parseFloat(style.fontSize)
      if (!(fontSize > 0)) continue
      seenText.add(el)
      counts.texts++
      // 字号具名豁免只认冻结值 + 限定作用域与媒体档：11px 只在小屏命令条成立，别处仍是 ≥12。
      const fontExempt = fontExemptions.some(item => viewport.width <= item.maxWidth && fontSize === item.size && !!el.closest(item.scope))
      if (fontSize < limits.fontMin) {
        for (const item of fontExemptions) {
          if (viewport.width <= item.maxWidth && el.closest(item.scope)) exemptionsSeen.push({ kind: 'font', scope: item.scope, page, mode, width: viewport.width, size: fontSize, frozen: item.size, matched: fontSize === item.size })
        }
      }
      if (fontSize < limits.fontMin && !fontExempt) fail('font-min-size', describe(el), fontSize + 'px', '≥' + limits.fontMin + 'px')
      if (mode === 'dark' && !el.closest('[disabled]')) {
        const foreground = color(style.color)
        if (foreground && foreground.a > 0.05) {
          counts.textsContrast++
          const background = effectiveBackground(el)
          const value = ratio(composite(foreground, background), background)
          if (value < limits.textContrastMin) fail('text-contrast', describe(el), value.toFixed(2), '≥' + limits.textContrastMin)
        }
      }
    }
  }

  // 提示类只校验高度与视觉权重；安全提示允许换行，不断言 nowrap。
  const hintSelector = [
    '.db-muted', '.db-query-result-summary', '.db-query-result-hint', '.db-result-inline-note',
    '.db-info-note', '.db-tree-hint', '.db-config-diff-hint',
    '.db-resource-summary', '.db-resource-metadata', '[role=tooltip]',
  ].join(',')
  const mutedColor = color(getComputedStyle(root).getPropertyValue('--db-muted').trim())
  const bodyColor = color(getComputedStyle(root).getPropertyValue('--db-text').trim())
  const warnColor = color(getComputedStyle(root).getPropertyValue('--db-warn').trim())
  const warnTint = color(getComputedStyle(root).getPropertyValue('--db-warn-tint').trim())
  // 宽视口提示必须单行（防“大字报”）；≤480px 窄视口长提示必然换行，允许最多两行。
  // 上限按实际行高计算，三行及以上的大块提示仍然失败，不是单纯放宽阈值。
  const hintLines = viewport.width <= 480 ? 2 : 1
  // 命中两行豁免的提示逐条记账：豁免不等于静默，必须出现在运行摘要里接受人工复核。
  const hintWraps = []
  for (const el of queryAll(hintSelector).filter(visible)) {
    if (!(el.textContent || '').trim()) continue
    const rect = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    const lineHeight = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 12) * 1.5
    const hintLimit = viewport.width <= 480 ? Math.round(lineHeight * hintLines + 4) : limits.hintMaxHeight
    counts.hints++
    if (hintLines > 1 && rect.height > limits.hintMaxHeight && rect.height <= hintLimit) {
      hintWraps.push({ selector: describe(el), measured: rect.height.toFixed(1) + 'px', limit: hintLimit + 'px', lines: hintLines })
    }
    // 空态占位区由结果面板撑满，不是行内提示，不套用 24px 上限。
    if (!el.closest('.db-query-result-empty') && rect.height > hintLimit) fail('hint-max-height', describe(el), rect.height.toFixed(1) + 'px', '≤' + hintLimit + 'px' + (hintLines > 1 ? '（≤480px 允许两行）' : ''))
    const background = color(style.backgroundColor)
    if (background && background.a > 0.02) fail('hint-visual-weight', describe(el), '背景 ' + style.backgroundColor, '无实心底色')
    const border = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderRightWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0) + (parseFloat(style.borderLeftWidth) || 0)
    if (border > 0) fail('hint-visual-weight', describe(el), '边框 ' + border.toFixed(1) + 'px', '无边框')
    const foreground = color(style.color)
    if (mutedColor && foreground && foreground.a > 0.05 && !same(foreground, mutedColor)) {
      fail('hint-visual-weight', describe(el), '前景 ' + style.color, 'muted 前景')
    }
  }

  // 两类提示分别断言：普通说明必须低权重，安全/不完整提示必须保留左侧指示条与正文色。
  const safetyWords = /(结果未知|结果需核对|请先核对|未遍历|不完整|重复或遗漏|达到.{0,8}上限|信息不可用)/
  const loadingWords = /(加载中|正在加载|载入中|请稍候|正在读取|正在准备)/
  for (const el of queryAll('.db-info-note').filter(visible)) {
    const text = (el.textContent || '').trim().replace(/\s+/g, ' ')
    if (!text) continue
    const style = getComputedStyle(el)
    const fontSize = parseFloat(style.fontSize)
    const background = color(style.backgroundColor)
    const borders = ['Top', 'Right', 'Bottom', 'Left'].map(side => parseFloat(style['border' + side + 'Width']) || 0)
    const foreground = color(style.color)
    counts.infoNotes++
    if (Math.abs(fontSize - 12) > 0.5) fail('info-note-style', describe(el), fontSize + 'px', '12px')
    if (background && background.a > 0.02) fail('info-note-style', describe(el), '背景 ' + style.backgroundColor, '透明底')
    if (borders.some(width => width > 0)) fail('info-note-style', describe(el), '边框 ' + borders.join('/') + 'px', '无边框')
    if (mutedColor && foreground && foreground.a > 0.05 && !same(foreground, mutedColor)) fail('info-note-style', describe(el), '前景 ' + style.color, 'muted 前景')
    if (safetyWords.test(text)) fail('info-note-misuse', describe(el), text.slice(0, 24), '安全/不完整提示须使用 .db-warning-note')
  }
  for (const el of queryAll('.db-warning-note').filter(visible)) {
    const text = (el.textContent || '').trim().replace(/\s+/g, ' ')
    if (!text) continue
    const style = getComputedStyle(el)
    const fontSize = parseFloat(style.fontSize)
    const background = color(style.backgroundColor)
    const foreground = color(style.color)
    const left = parseFloat(style.borderLeftWidth) || 0
    const indicator = color(style.borderLeftColor)
    counts.warningNotes++
    if (Math.abs(fontSize - 12) > 0.5) fail('warning-note-style', describe(el), fontSize + 'px', '12px')
    // D30（2026-11-15 已裁决登记）：块级告警条（p/aside）采用「四边琥珀框 + 淡琥珀底」形态，
    // 形态本身（四边框 vs 单左条）不判绿不判红；此处只判可追到行号的颜色与线宽——
    // 底色 --db-warn-tint（main-v2 L16 浅 / L38 深）、其余三边 1px 与左边 2px、边色 --db-warn（L190/L425）。
    // 行内形态（如 .db-kafka-result-suffix）仍是透明底 + 单条 2px 左指示条，口径不变。
    const blockForm = el.tagName === 'P' || el.tagName === 'ASIDE'
    const sides = ['Top', 'Right', 'Bottom'].map(side => parseFloat(style['border' + side + 'Width']) || 0)
    if (blockForm) {
      if (!warnTint || !background || !same(background, warnTint)) fail('warning-note-style', describe(el), '背景 ' + style.backgroundColor, '块级 = --db-warn-tint')
      if (sides.some(width => Math.abs(width - 1) > 0.5)) fail('warning-note-style', describe(el), '上/右/下边框 ' + sides.join('/') + 'px', '各 1px')
    } else {
      if (background && background.a > 0.02) fail('warning-note-style', describe(el), '背景 ' + style.backgroundColor, '透明底')
      if (sides.some(width => width > 0)) fail('warning-note-style', describe(el), '其余边框 ' + sides.join('/') + 'px', '0px')
    }
    if (Math.abs(left - 2) > 0.5 || style.borderLeftStyle === 'none') fail('warning-note-style', describe(el), '左指示条 ' + style.borderLeftWidth, '2px')
    if (warnColor && indicator && !same(indicator, warnColor)) fail('warning-note-style', describe(el), '指示条 ' + style.borderLeftColor, '警告色')
    if (bodyColor && foreground && foreground.a > 0.05 && !same(foreground, bodyColor)) fail('warning-note-style', describe(el), '前景 ' + style.color, '正文色')
    if (loadingWords.test(text)) fail('warning-note-misuse', describe(el), text.slice(0, 24), '普通加载提示须使用 .db-info-note')
  }

  for (const table of queryAll('table')) {
    if (!visible(table)) continue
    for (const row of table.querySelectorAll('tbody tr')) {
      if (!visible(row)) continue
      counts.rows++
      const height = row.getBoundingClientRect().height
      if (height > limits.tableRowMaxHeight) {
        let debugHtml
        if (process.env.STYLE_GATE_DEBUG_HTML) {
          debugHtml = [...row.querySelectorAll('*')].map(n => ({ n, h: n.getBoundingClientRect().height }))
            .filter(x => x.h >= 27).sort((a, b) => b.h - a.h).slice(0, 4)
            .map(x => `${x.n.tagName}.${(x.n.className || '').toString().slice(0, 30)}:${x.h.toFixed(1)}:${getComputedStyle(x.n).display}/lh${getComputedStyle(x.n).lineHeight}`).join(' | ')
        }
        fail('table-row-height', describe(row) + ' @table', height.toFixed(1) + 'px', '≤' + limits.tableRowMaxHeight + 'px', debugHtml)
      }
    }
    for (const header of table.querySelectorAll('thead th')) {
      if (!visible(header)) continue
      counts.headers++
      const height = header.getBoundingClientRect().height
      // 带字段注释的列头是设计上的两行（名称 + 注释），整行 th 等高，因此按所在行判断档位；
      // 同行没有任何注释的普通表头仍受 27 上限约束。
      const commented = header.closest('tr')?.querySelector('.db-grid-column-comment') !== null
      const limit = commented ? limits.tableHeaderCommentMaxHeight : limits.tableHeaderMaxHeight
      if (height > limit) fail('table-header-height', describe(header) + ' @table', height.toFixed(1) + 'px', '≤' + limit + 'px')
    }
  }

  // 强调面积只统计真实页面中实际绘制的强调色块（背景填充），不统计文字字形与伪元素细线。
  const accentColor = color(getComputedStyle(root).getPropertyValue('--db-accent').trim())
  const accentRects = [], accentSamples = []
  if (accentColor && mode === 'light') {
    for (const el of queryAll('*')) {
      if (el.closest('[data-style-demo]')) continue
      const style = getComputedStyle(el)
      const bg = color(style.backgroundColor)
      if (!same(bg, accentColor) || !visible(el)) continue
      const rect = el.getBoundingClientRect()
      accentRects.push([rect.left, rect.top, rect.right, rect.bottom])
      if (accentSamples.length < 5) accentSamples.push({ selector: describe(el), area: Math.round(rect.width * rect.height) })
    }
  }
  function unionArea(rects) {
    const xs = [...new Set(rects.flatMap(r => [r[0], r[2]]))].sort((a, b) => a - b)
    let total = 0
    for (let index = 0; index < xs.length - 1; index++) {
      const left = xs[index], right = xs[index + 1]
      const bands = rects.filter(r => r[0] < right && r[2] > left).map(r => [r[1], r[3]]).sort((a, b) => a[0] - b[0])
      let covered = 0, start = null, end = null
      for (const band of bands) {
        if (end === null || band[0] > end) { if (end !== null) covered += end - start; start = band[0]; end = band[1] } else end = Math.max(end, band[1])
      }
      if (end !== null) covered += end - start
      total += covered * (right - left)
    }
    return total
  }
  const accentArea = unionArea(accentRects)
  const viewportArea = viewport.width * viewport.height
  const accentRatio = viewportArea ? accentArea / viewportArea : 0
  if (mode === 'light' && accentRatio > limits.accentMaxRatio) {
    fail('accent-area', 'root', `${(accentRatio * 100).toFixed(2)}% (${Math.round(accentArea)}px²)`, `≤${(limits.accentMaxRatio * 100).toFixed(1)}%`)
  }

  const documentOverflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth)
  const workbenchOverflow = Math.max(0, root.scrollWidth - root.clientWidth)
  if (documentOverflow > limits.overflowMax) fail('horizontal-overflow', 'documentElement', documentOverflow + 'px', '0px')
  if (workbenchOverflow > limits.overflowMax) fail('horizontal-overflow', '.db-workbench', workbenchOverflow + 'px', '0px')

  for (const list of limited.values()) violations.push(...list)
  return { page, mode, viewport, counts, violations, exemptionsSeen, containers: containerRules, containerHosts, hintWraps, accent: { color: accentColor, area: Math.round(accentArea), ratio: accentRatio, samples: accentSamples }, overflow: { document: documentOverflow, workbench: workbenchOverflow } }
}

/**
 * 图标按钮具名豁免（2026-11-15 验收裁决）。
 * 键是 describeKey(el)（tag/id/class/aria-label，不含文本与 title），必须逐选择器命中。
 * 24px 仍是图标按钮通用下限（main-v2#L241 `.res-actions .icon-btn{width:24px;height:24px}`）。
 * 2026-11-15 复核：复制/收起结果/更多导出/CSV/JSON 已全部实测 24×24，原 23px 冻结豁免成为死条目，已删除；
 * 其中「更多导出」旧豁免引用的 main-v2#L231 实为 `.rtab.active`，真正 24×24 在 L241——随条目删除一并消失。
 * 语义是“冻结值”：只有实测尺寸精确等于 size 时才跳过 24px 下限，数值一变立即按 ≥24 判红。
 * 该清单随参数传入浏览器执行函数，函数内不引用此模块作用域。
 */
export const ICON_SIZE_EXEMPTIONS = Object.freeze({
  // 2026-12-11：侧栏工具按钮随控件刻度 25 → 26，已满足 24 下限，原先 20×20 的四条具名豁免
  // 全部失去命中对象（反证脚本判「死豁免」），整组删除。
})

/**
 * 窄档命令条字号具名豁免（2026-11-15 验收裁决）。
 * 出处：narrow-v2 L121 `.btn{font-size:11px}`、L123 `.btn.primary` 继承 11px。
 * 范围限定 `@media (max-width:640px)` 内 `.db-sql-toolbar` 的按钮；覆盖运行/解释/格式化全文/保存到查询/清空查询与结果。
 * 语义同为冻结值：只有实测字号精确等于 size 且命中该作用域才放行，改成 12/13 等立即按 ≥12 判红。
 * 注意：560 / 400 两档在设计稿里不存在（窄版稿是 1024×768 固定板），这两档的期望值属外推；
 * 这两档报红时先分辨「外推值错」还是「实现错」，不要混为一谈。
 */
export const FONT_SIZE_EXEMPTIONS = Object.freeze([
  // 2026-12-11：窄档命令条字号 11 → 12（正文档），原 `.db-sql-toolbar` 11px 豁免随之删除；
  // 640 下改为命令条横向滚动 + picker 收缩来保单行。
  // 2026-12-11：侧栏标题实现为 12px（正文档），原先 10px 的豁免已无命中对象，删除。
  // 版本徽章：main-v2#L104 `.ver{...font-size:9.5px...}`、narrow-v2#L95 同值。
  Object.freeze({ scope: '.db-queries-version', maxWidth: Number.POSITIVE_INFINITY, size: 9.5, design: 'main-v2#L104 .ver{font-size:9.5px}；narrow-v2#L95 同值' }),
  // 连接行副标题：2026-12-12 用户裁决改为「只留类型名（≤10 字）」，不再带 IP / 库名；
  // 字号 11px 元信息档，与 13px 名称拉开层级；只放行 .db-tree-conn-type 这一处，正文仍按 ≥12 判。
  Object.freeze({ scope: '.db-tree-conn-type', maxWidth: Number.POSITIVE_INFINITY, size: 11, design: '2026-12-12 用户裁决：行内只留类型名（≤10 字，11px），地址不再进树' }),
  // 连接名称后的环境角标：9px 徽标（用户 2026-12-12 裁决：名称后标注环境，不同环境不同颜色）。
  Object.freeze({ scope: '.db-tree-env', maxWidth: Number.POSITIVE_INFINITY, size: 9, design: '2026-12-12 用户裁决：名称后环境角标（9px，SIT/UAT/PVT/未设置）' }),
  // 状态栏读数：2026-12-11 视觉改版定为 11px 元信息档（等宽数字、右对齐）。
  Object.freeze({ scope: '.db-shell-status', maxWidth: Number.POSITIVE_INFINITY, size: 11, design: 'design/mockup-2026-12-10/workbench.html#.status（11px）' }),
  // 缺口说明（2026-11-15 裁决）：main-v2#L141 `.tree-row .side-tag{font-size:9px}` 目前实现未引入 .side-tag，
  // 因此不登记豁免——豁免必须挂在真实存在、可实测的元素上；引入该类时再登记并补验证。
])

/**
 * 树行高度具名豁免（2026-11-15 验收裁决）。
 * 24px 仍是通用下限（图标按钮等常规控件按 main-v2#L241 的 24×24），
 * 但设计稿明确把连接树/搜索树的树行定为 20px，物理放不下 24px 命中区：
 *   main-v2#L27 `--row-tree:20px`、main-v2#L129 `.tree-row{height:var(--row-tree)}`；
 *   narrow-v2#L24 同值、#L119 同名规则；spec-v2#L118「与 20 / 23 行高配套」；
 *   D-navicat对照.md#L71/L177 Navicat 树行 pitch 恒 20。
 * 语义同为冻结值：只有实测高度精确等于 size 且命中 scope 才放行，改成 19/21 立即按 ≥24 判红。
 */
export const HEIGHT_EXEMPTIONS = Object.freeze([
  // 2026-12-11：树行 20 → 28（连接行 46），树节点按钮已回到 24px 命中区下限之上；
  // 2026-11-16 的 17px 命令条豁免也已作废。两份豁免删除后本清单暂为空，保留结构以便后续按需登记。
])

export const STYLE_GATE_LIMITS = Object.freeze({
  controlMaxHeight: 28,
  interactiveMinHeight: 24,
  iconMinSize: 24,
  fontMin: 12,
  hintMaxHeight: 24,
  tableRowMaxHeight: 28,
  /** 表头 30：比数据行高 2px，靠底色 + 字重 + 下边线区分（2026-12-11 由 27 抬升）。 */
  tableHeaderMaxHeight: 30,
  /** 两行表头（字段名 + 注释）上限：名称 15px + 注释 13px + 行间 1px + 边框。 */
  tableHeaderCommentMaxHeight: 38,
  accentMaxRatio: 0.015,
  overflowMax: 0,
  textContrastMin: 4.5,
  boundaryContrastMin: 3,
})
