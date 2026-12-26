/** 文本域 Tab / Shift+Tab 缩进：纯函数，便于单测与保持 textarea 选区一致。 */
import { clamp, lineStartAt } from './textarea-edit-utils.ts'

export const TEXTAREA_TAB_TEXT = '  '
export type TextareaTabEdit = { value: string; selectionStart: number; selectionEnd: number }

/**
 * 计算 textarea 按下 Tab（indent）或 Shift+Tab（outdent）后的值和新选区。
 * - 无选区按 Tab：在光标处插入两个空格；
 * - 有选区（或 Shift+Tab）：逐行缩进 / 去掉一级缩进（一个 Tab 或最多两个空格）；
 * - 选区结束在下一行行首时，不把下一行算进缩进范围。
 */
export function textareaTabEdit(value: string, rawStart: number, rawEnd: number, outdent = false): TextareaTabEdit {
  const length = value.length
  let start = clamp(rawStart, length)
  let end = clamp(rawEnd, length)
  if (start > end) [start, end] = [end, start]

  if (!outdent && start === end) {
    return {
      value: value.slice(0, start) + TEXTAREA_TAB_TEXT + value.slice(end),
      selectionStart: start + TEXTAREA_TAB_TEXT.length,
      selectionEnd: start + TEXTAREA_TAB_TEXT.length,
    }
  }

  const firstLineStart = lineStartAt(value, start)
  const lastTouched = end > start && value[end - 1] === '\n' ? end - 1 : end
  const lineStarts: number[] = []
  for (let pos = firstLineStart; ;) {
    lineStarts.push(pos)
    const newline = value.indexOf('\n', pos)
    if (newline < 0 || newline >= lastTouched) break
    pos = newline + 1
  }

  if (!outdent) {
    let next = ''
    let cursor = 0
    let startShift = 0
    let endShift = 0
    for (const lineStart of lineStarts) {
      next += value.slice(cursor, lineStart) + TEXTAREA_TAB_TEXT
      cursor = lineStart
      if (lineStart < start) startShift += TEXTAREA_TAB_TEXT.length
      if (lineStart < end) endShift += TEXTAREA_TAB_TEXT.length
    }
    next += value.slice(cursor)
    return { value: next, selectionStart: start + startShift, selectionEnd: end + endShift }
  }

  let next = ''
  let cursor = 0
  let startShift = 0
  let endShift = 0
  for (const lineStart of lineStarts) {
    next += value.slice(cursor, lineStart)
    const rest = value.slice(lineStart)
    let remove = 0
    if (rest.startsWith('\t')) remove = 1
    else if (rest.startsWith('  ')) remove = 2
    else if (rest.startsWith(' ')) remove = 1
    cursor = lineStart + remove
    if (lineStart < start) startShift += Math.min(remove, start - lineStart)
    if (lineStart < end) endShift += Math.min(remove, end - lineStart)
  }
  next += value.slice(cursor)
  return { value: next, selectionStart: start - startShift, selectionEnd: end - endShift }
}