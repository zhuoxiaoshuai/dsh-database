/**
 * 探针反向验证用的「运行时破坏注入」。
 *
 * 只在 `UI_GATE_SABOTAGE=<id>` 时由 ui-region-gate.mjs 调用，改的是运行中的 DOM/CSS，
 * 不触碰 `src/`。每条破坏对应一处理应判红的实现，用来证明修好的探针不是恒绿。
 *
 * 分两段注入：
 * - `prepareProbeSabotage` 在 `page.goto` 之前调用，用 addInitScript 抢在应用脚本之前注册；
 *   否则应用在 window 捕获阶段注册的 Esc 监听会先执行，注入拦不住。
 * - `applyProbeSabotage` 在页面启动完成后调用，处理样式覆盖与 DOM 属性破坏。
 */
export const SABOTAGE_IDS = ['searchTyping', 'maintenanceBlocked', 'R-M56', 'R-M57', 'LA-02', 'LA-02-header']

const STYLE_SABOTAGE = {
  // 握把尺寸偏离 26×2 → R-M56 的 pseudo 断言必须红。
  'R-M56': '.db-workbench .db-pane-gutter-y::before{width:40px !important;height:6px !important}',
  // 条尾提示已删除（用户 2026-11-15 裁决）：改坏关闭钮尺寸，R-M57 的区域几何必须红。
  'R-M57': '.db-workbench .db-query-result-search-slot .db-grid-search>button.db-grid-search-close{font-size:30px !important;width:30px !important;height:30px !important}',
}

/** 按目标元素实测位置把 toast 钉到要遮挡的条上（写死像素会随视口漂移）。 */
const PIN_TOAST_SCRIPT = anchorSelector => `
  (() => {
    const pin = () => {
      const toast = document.querySelector('.db-workspace-toast')
      const anchor = document.querySelector(${JSON.stringify(anchorSelector)})
      if (!toast || !anchor) return
      const rect = anchor.getBoundingClientRect()
      toast.style.setProperty('bottom', 'auto', 'important')
      toast.style.setProperty('top', Math.max(0, Math.round(rect.top)) + 'px', 'important')
    }
    // toast 从挂载到取样可能只有几十毫秒：MutationObserver 捕捉挂载瞬间，16ms 定时器兜住后续渲染。
    new MutationObserver(pin).observe(document.body, { childList: true, subtree: true })
    window.__probeSabotageTimer = setInterval(pin, 16)
    pin()
  })()
`

export function assertSabotageId(id) {
  if (!SABOTAGE_IDS.includes(id)) throw new Error(`未知反向验证项：${id}`)
}

/**
 * 导航前注入：必须在应用脚本注册监听之前抢占。
 * @param {import('playwright').Page} page
 * @param {string} id
 */
export async function prepareProbeSabotage(page, id) {
  if (!id) return
  assertSabotageId(id)
  // Esc 只清空、不卸载：抢在应用前吞掉 Esc（应用用 window 捕获阶段监听）。
  if (id === 'searchTyping') {
    await page.addInitScript(() => {
      window.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return
        event.stopImmediatePropagation()
        event.stopPropagation()
        event.preventDefault()
      }, true)
    })
  }
}

/**
 * 启动后注入。
 * @param {import('playwright').Page} page
 * @param {string} id
 */
export async function applyProbeSabotage(page, id) {
  if (!id) return
  assertSabotageId(id)
  if (STYLE_SABOTAGE[id]) {
    await page.addStyleTag({ content: STYLE_SABOTAGE[id] })
    return
  }
  if (id === 'LA-02') {
    // 压住命令条：固定条组必须红。
    await page.evaluate(PIN_TOAST_SCRIPT('.db-sql-toolbar'))
    return
  }
  if (id === 'LA-02-header') {
    // 上移盖住列头：网格组「不许盖列头」必须红。
    await page.evaluate(PIN_TOAST_SCRIPT('.db-query-result-grid .db-grid thead'))
    return
  }
  await page.evaluate(sabotage => {
    if (sabotage === 'maintenanceBlocked') {
      // 持续剥掉 aria-disabled 与 title：复现「不可维护缺少禁用语义与原因」的坏实现。
      window.__probeSabotageTimer = setInterval(() => {
        const toggle = document.querySelector('.db-maintenance-toggle')
        if (!toggle) return
        if (toggle.getAttribute('aria-disabled') === 'true') toggle.setAttribute('aria-disabled', 'false')
        if (toggle.hasAttribute('title')) toggle.removeAttribute('title')
      }, 16)
    }
  }, id)
}
