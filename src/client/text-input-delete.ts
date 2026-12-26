/**
 * 退格/删除的防御式兜底：目前未找到产品侧或宿主侧拦截 Backspace 的证据
 * （仓库里唯一「window 捕获 + preventDefault(Backspace)」的代码是
 * scripts/verify-modules/m08-result-strips.mjs 的测试模拟，宿主 app.asar 的
 * window 级键盘层也不拦它）。若将来确认上游确实在捕获阶段 preventDefault，
 * 浏览器不再派发 beforeinput，这里按 caret/选区替它完成一次删除，
 * 由调用方把 next 写回输入框并复位 caret。
 *
 * 只在 defaultPrevented 为真时介入；为假时一概不动原生删除与撤销栈。
 * 这是该能力的唯一实现：网格查找条与编辑器查找/替换框共用同一份，
 * 若最终证实这条补偿根本用不上，删掉这一处即可整体移除。
 */
export type SuppressedDeleteEdit = { next: string; caret: number }

export function compensateSuppressedDelete(
  event: KeyboardEvent,
  value: string,
  selectionStart: number,
  selectionEnd: number,
): SuppressedDeleteEdit | null {
  if (event.key !== 'Backspace' && event.key !== 'Delete') return null
  // 组词过程中的退格属于输入法，不能由产品代劳。
  if (!event.defaultPrevented || event.isComposing) return null
  const start = Math.max(0, Math.min(selectionStart, value.length))
  const end = Math.max(start, Math.min(selectionEnd, value.length))
  if (start !== end) return { next: value.slice(0, start) + value.slice(end), caret: start }
  if (event.key === 'Backspace') {
    if (start === 0) return null
    return { next: value.slice(0, start - 1) + value.slice(start), caret: start - 1 }
  }
  if (start >= value.length) return null
  return { next: value.slice(0, start) + value.slice(start + 1), caret: start }
}
