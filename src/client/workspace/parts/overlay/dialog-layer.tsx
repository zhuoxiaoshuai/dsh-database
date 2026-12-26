/**
 * 视口级弹框层。
 *
 * 弹框原先原地渲染在工作台内部，遮罩与宽度都被最近的定位祖先（常是 180–320px 的连接侧栏）
 * 夹住，窄侧栏下几乎不可用。`.db-workbench` 又带 `container-type:inline-size`（等价 layout containment），
 * 会把自己变成 fixed 后代的包含块，因此不能在原树里用 `position:fixed` 跳出去，必须真的挂到 body。
 *
 * 全文档共用同一层，并沿用 `.db-workbench` 类名以获得 token、字体与按钮基线；
 * 于是 `useDialog` 里的 `closest('.db-workbench')` 仍能拿到同一个 owner，多个弹框（含嵌套确认框）
 * 共享同一套键盘堆栈。
 */
let layer: HTMLDivElement | undefined
let compareLayer: HTMLDivElement | undefined

export function dialogLayer(): HTMLDivElement {
  if (layer?.isConnected) return layer
  const next = document.createElement('div')
  next.className = 'db-workbench db-dialog-layer'
  next.dataset.dbDialogLayer = ''
  document.body.appendChild(next)
  layer = next
  return next
}

/**
 * 比对弹框独占更高一层：变更对比自身是视口级浮层（z-index 200），
 * 挂在普通 dialogLayer 里会被压在下面，放大后的详情比对就不可见了。
 */
export function compareDialogLayer(): HTMLDivElement {
  if (compareLayer?.isConnected) return compareLayer
  const next = document.createElement('div')
  next.className = 'db-workbench db-dialog-layer db-compare-dialog-layer'
  next.dataset.dbDialogLayer = ''
  next.dataset.dbCompareDialogLayer = ''
  document.body.appendChild(next)
  compareLayer = next
  return next
}
