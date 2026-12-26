/**
 * 字段详情 textarea 的开发者快捷键纯函数：复制行、移动行、切换注释、删除行。
 * 返回新值与选区；无操作时返回 null，调用方交回浏览器默认行为。
 */
import { clamp, lineStartAt } from './textarea-edit-utils.ts'

export type TextareaDevEdit = { value: string; selectionStart: number; selectionEnd: number }

const COMMENT_MARKER = '//'

function lineIndexAt(value: string, index: number): number {
  let line = 0
  for (let at = value.indexOf('\n'); at >= 0 && at < index; at = value.indexOf('\n', at + 1)) line++
  return line
}

function normalized(value: string, rawStart: number, rawEnd: number): [number, number] {
  let start = clamp(rawStart, value.length)
  let end = clamp(rawEnd, value.length)
  if (start > end) [start, end] = [end, start]
  return [start, end]
}

/** Ctrl+D：有选区就在选区后复制一份并选中副本；无选区则整行复制到下一行，光标落在副本同列。 */
export function textareaDuplicateEdit(value: string, rawStart: number, rawEnd: number): TextareaDevEdit {
  const [start, end] = normalized(value, rawStart, rawEnd)
  if (start !== end) {
    const text = value.slice(start, end)
    return { value: value.slice(0, end) + text + value.slice(end), selectionStart: end, selectionEnd: end + text.length }
  }
  const lineStart = lineStartAt(value, start)
  const newline = value.indexOf('\n', lineStart)
  const lineEnd = newline < 0 ? value.length : newline
  const line = value.slice(lineStart, lineEnd)
  const insertedAt = lineEnd
  const column = start - lineStart
  return {
    value: value.slice(0, insertedAt) + '\n' + line + value.slice(insertedAt),
    selectionStart: insertedAt + 1 + column,
    selectionEnd: insertedAt + 1 + column,
  }
}

/** Alt+↑ / Alt+↓：整行（或多行选区）上移 / 下移一行，选区跟随移动。 */
export function textareaMoveLineEdit(value: string, rawStart: number, rawEnd: number, direction: -1 | 1): TextareaDevEdit | null {
  const [start, end] = normalized(value, rawStart, rawEnd)
  const lines = value.split('\n')
  const first = lineIndexAt(value, start)
  const lastTouched = end > start && value[end - 1] === '\n' ? end - 1 : end
  const last = lineIndexAt(value, lastTouched)
  if (direction < 0 && first === 0) return null
  if (direction > 0 && last === lines.length - 1) return null
  const block = lines.slice(first, last + 1)
  let nextLines: string[]
  let shift: number
  if (direction < 0) {
    const previous = lines[first - 1]
    nextLines = [...lines.slice(0, first - 1), ...block, previous, ...lines.slice(last + 1)]
    shift = -(previous.length + 1)
  } else {
    const next = lines[last + 1]
    nextLines = [...lines.slice(0, first), next, ...block, ...lines.slice(last + 2)]
    shift = next.length + 1
  }
  const nextValue = nextLines.join('\n')
  return {
    value: nextValue,
    selectionStart: clamp(start + shift, nextValue.length),
    selectionEnd: clamp(end + shift, nextValue.length),
  }
}

/** Ctrl+/：逐行在缩进后加 / 去掉 `// ` 注释；空行保持不动。 */
export function textareaToggleCommentEdit(value: string, rawStart: number, rawEnd: number): TextareaDevEdit | null {
  const [start, end] = normalized(value, rawStart, rawEnd)
  const firstLineStart = lineStartAt(value, start)
  const lastTouched = end > start && value[end - 1] === '\n' ? end - 1 : end
  const lastLineStart = lineStartAt(value, lastTouched)
  const records: { start: number; text: string }[] = []
  for (let pos = firstLineStart; ;) {
    const newline = value.indexOf('\n', pos)
    const lineEnd = newline < 0 ? value.length : newline
    records.push({ start: pos, text: value.slice(pos, lineEnd) })
    if (newline < 0 || newline >= lastLineStart || newline >= lastTouched) break
    pos = newline + 1
  }
  const picked = records.filter(line => line.text.trim())
  if (!picked.length) return null
  const commented = picked.every(line => {
    const indent = line.text.length - line.text.trimStart().length
    return line.text.startsWith(COMMENT_MARKER, indent)
  })
  const edits = picked.map(line => {
    const indent = line.text.length - line.text.trimStart().length
    const at = line.start + indent
    if (commented) {
      const remove = COMMENT_MARKER.length + (line.text[indent + COMMENT_MARKER.length] === ' ' ? 1 : 0)
      return { at, remove, insert: '' }
    }
    return { at, remove: 0, insert: `${COMMENT_MARKER} ` }
  })
  let next = ''
  let cursor = 0
  for (const edit of edits) {
    next += value.slice(cursor, edit.at) + edit.insert
    cursor = edit.at + edit.remove
  }
  next += value.slice(cursor)
  const map = (pos: number): number => {
    let out = pos
    for (const edit of edits) {
      if (edit.remove) {
        if (pos >= edit.at + edit.remove) out -= edit.remove
        else if (pos > edit.at) out -= pos - edit.at
      } else if (edit.at < pos) out += edit.insert.length
    }
    return clamp(out, next.length)
  }
  return { value: next, selectionStart: map(start), selectionEnd: map(end) }
}

/** Ctrl+Shift+K：删除当前行（多行选区删除整块），光标落在被删位置的行首。 */
export function textareaDeleteLineEdit(value: string, rawStart: number, rawEnd: number): TextareaDevEdit {
  const [start, end] = normalized(value, rawStart, rawEnd)
  const lines = value.split('\n')
  const first = lineIndexAt(value, start)
  const lastTouched = end > start && value[end - 1] === '\n' ? end - 1 : end
  const last = lineIndexAt(value, lastTouched)
  if (lines.length === 1) return { value: '', selectionStart: 0, selectionEnd: 0 }
  let next: string
  let cursor: number
  if (last < lines.length - 1) {
    const lineStart = lineStartAt(value, start)
    // 多行时从起始行行首删到结束行的下一行行首；单行时删掉含换行的整行。
    let removeTo = lineStart
    let line = first
    while (line <= last) {
      const newline = value.indexOf('\n', removeTo)
      removeTo = newline < 0 ? value.length : newline + 1
      line++
    }
    next = value.slice(0, lineStart) + value.slice(removeTo)
    cursor = lineStart
  } else {
    const lineStart = lineStartAt(value, start)
    const cut = lineStart > 0 ? lineStart - 1 : 0
    next = value.slice(0, cut)
    cursor = cut
  }
  return { value: next, selectionStart: cursor, selectionEnd: cursor }
}