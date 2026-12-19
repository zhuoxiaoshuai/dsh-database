/** 合并对比的行级切块：只做纯文本计算，不依赖 React，便于单独替换布局。 */

export type MergeSegment =
  | { kind: 'same'; lines: string[]; folded?: boolean }
  | { kind: 'change'; block: number; left: string[]; right: string[] }

export type MergeLayout = {
  segments: MergeSegment[]
  /** 冲突块：同一序号在左栏、右栏、结果栏三处共用。 */
  blocks: { left: string[]; right: string[] }[]
  /** true 表示文本过大，已退化成“前后缀 + 中间整块”，界面需要标注。 */
  degraded: boolean
}

/** 行数上限：超过则不做 O(n·m) 对齐，避免长脚本把界面卡住。 */
const LCS_CELL_LIMIT = 4_000_000
const LARGE_TEXT_LINES = 2000
/** 相同段达到该行数时默认折叠，避免大段未改动内容淹没冲突块。 */
export const SAME_FOLD_MIN = 3

export function splitLines(text: string): string[] {
  const normalized = String(text).replace(/\r\n?/g, '\n')
  return normalized.length ? normalized.split('\n') : []
}

function foldMark(segments: MergeSegment[]): MergeSegment[] {
  return segments.map(segment => segment.kind === 'same' && segment.lines.length >= SAME_FOLD_MIN ? { ...segment, folded: true } : segment)
}

function prefixSuffixLayout(left: string[], right: string[]): MergeLayout {
  let head = 0
  while (head < left.length && head < right.length && left[head] === right[head]) head += 1
  let tail = 0
  while (tail < left.length - head && tail < right.length - head
    && left[left.length - 1 - tail] === right[right.length - 1 - tail]) tail += 1
  const segments: MergeSegment[] = []
  if (head) segments.push({ kind: 'same', lines: left.slice(0, head) })
  const leftMiddle = left.slice(head, left.length - tail)
  const rightMiddle = right.slice(head, right.length - tail)
  if (leftMiddle.length || rightMiddle.length) segments.push({ kind: 'change', block: 0, left: leftMiddle, right: rightMiddle })
  if (tail) segments.push({ kind: 'same', lines: left.slice(left.length - tail) })
  return {
    segments: foldMark(segments),
    blocks: leftMiddle.length || rightMiddle.length ? [{ left: leftMiddle, right: rightMiddle }] : [],
    degraded: true,
  }
}

type Op = { kind: 'same'; line: string } | { kind: 'left'; line: string } | { kind: 'right'; line: string }

function align(left: string[], right: string[]): Op[] {
  const rows = left.length + 1
  const cols = right.length + 1
  const table = new Int32Array(rows * cols)
  const at = (row: number, col: number) => row * cols + col
  for (let row = left.length - 1; row >= 0; row -= 1) {
    for (let col = right.length - 1; col >= 0; col -= 1) {
      table[at(row, col)] = left[row] === right[col]
        ? table[at(row + 1, col + 1)] + 1
        : Math.max(table[at(row + 1, col)], table[at(row, col + 1)])
    }
  }
  const ops: Op[] = []
  let row = 0
  let col = 0
  while (row < left.length && col < right.length) {
    if (left[row] === right[col]) { ops.push({ kind: 'same', line: left[row] }); row += 1; col += 1 }
    else if (table[at(row + 1, col)] >= table[at(row, col + 1)]) { ops.push({ kind: 'left', line: left[row] }); row += 1 }
    else { ops.push({ kind: 'right', line: right[col] }); col += 1 }
  }
  while (row < left.length) { ops.push({ kind: 'left', line: left[row] }); row += 1 }
  while (col < right.length) { ops.push({ kind: 'right', line: right[col] }); col += 1 }
  return ops
}

/** 把两边正文切成「相同段 + 冲突块」；连续的不等行合并成同一个冲突块。 */
export function diffSegments(leftText: string, rightText: string): MergeLayout {
  const left = splitLines(leftText)
  const right = splitLines(rightText)
  if (left.length > LARGE_TEXT_LINES || right.length > LARGE_TEXT_LINES || (left.length + 1) * (right.length + 1) > LCS_CELL_LIMIT) {
    return prefixSuffixLayout(left, right)
  }
  const ops = align(left, right)
  const segments: MergeSegment[] = []
  const blocks: { left: string[]; right: string[] }[] = []
  let pendingLeft: string[] = []
  let pendingRight: string[] = []
  const flush = () => {
    if (!pendingLeft.length && !pendingRight.length) return
    segments.push({ kind: 'change', block: blocks.length, left: pendingLeft, right: pendingRight })
    blocks.push({ left: pendingLeft, right: pendingRight })
    pendingLeft = []
    pendingRight = []
  }
  for (const op of ops) {
    if (op.kind === 'same') {
      flush()
      const last = segments[segments.length - 1]
      if (last?.kind === 'same') last.lines.push(op.line)
      else segments.push({ kind: 'same', lines: [op.line] })
      continue
    }
    if (op.kind === 'left') pendingLeft.push(op.line)
    else pendingRight.push(op.line)
  }
  flush()
  return { segments: foldMark(segments), blocks, degraded: false }
}
