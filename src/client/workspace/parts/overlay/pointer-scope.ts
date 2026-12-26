/**
 * 浮层与宿主的边界判据（纯函数，不依赖 React，测试直接引用）。
 *
 * 插件是宿主里的一栏：可见性判据与「这次点击归谁」都必须能越过插件边界讨论，
 * 否则就会出现「宿主已经收起这一栏，遮罩/焦点还留在宿主界面中间」。
 */

/** 元素是否真的显示在视口里：`display:none` 与 `visibility:hidden` 都算不可见。 */
export function isRendered(node: Element | null): boolean {
  if (!node) return false
  const check = (node as Element & { checkVisibility?: (options?: Record<string, boolean>) => boolean }).checkVisibility
  if (typeof check === 'function') {
    try { return check.call(node, { checkVisibilityCSS: true }) } catch { /* 旧实现不认扩展参数，退回矩形判据 */ }
  }
  return node.getClientRects().length > 0
}

/**
 * 关闭浮层的那次点击是否落在插件里。
 *
 * 只有插件内的「关浮层顺手按下同面板按钮」需要拦；宿主区域的点击一律放行——
 * 插件没有资格吞掉宿主聊天区/页签的一次点击。
 */
export function dismissClickInside(owner: Element | null, target: Node | null): boolean {
  return !!owner && !!target && owner.contains(target)
}
