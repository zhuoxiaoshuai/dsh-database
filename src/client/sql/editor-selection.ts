import { EditorSelection, type EditorState, type TransactionSpec } from '@codemirror/state'

const SQL_WORD_CHAR = /[\p{L}\p{N}_$#]/u

/** 多块选中的文档顺序拼接：只有相邻边界都是标识符字符时补换行，避免把两个 token 粘在一起。 */
export function joinSelectedSql(blocks: readonly string[]): string {
  let result = ''
  for (const block of blocks) {
    if (!block) continue
    if (result && SQL_WORD_CHAR.test(result.at(-1) ?? '') && SQL_WORD_CHAR.test(block[0] ?? '')) result += '\n'
    result += block
  }
  return result
}

/** 当前编辑器全部非空选区的拼接文本；只有空光标时返回空字符串。 */
export function selectedSqlText(state: Pick<EditorState, 'selection' | 'sliceDoc'>): string {
  const blocks: string[] = []
  for (const range of state.selection.ranges) {
    if (!range.empty) blocks.push(state.sliceDoc(range.from, range.to))
  }
  return joinSelectedSql(blocks)
}

export function selectedSqlSnapshot(state: Pick<EditorState, 'selection' | 'sliceDoc'>): { text: string; empty: boolean } {
  const text = selectedSqlText(state)
  return { text, empty: !state.selection.ranges.some(range => !range.empty) }
}

/** 删除所有非空选区；空光标保持不动。 */
export function cutSqlSelectionSpec(state: EditorState): TransactionSpec | undefined {
  if (!state.selection.ranges.some(range => !range.empty)) return undefined
  const spec = state.changeByRange(range => {
    if (range.empty) return { range }
    return { changes: { from: range.from, to: range.to, insert: '' }, range: EditorSelection.cursor(range.from) }
  })
  return { ...spec, userEvent: 'delete.cut', scrollIntoView: true }
}

/** 在所有光标/选区处粘贴同一段文本，每个落点光标移到插入内容之后。 */
export function pasteSqlSelectionSpec(state: EditorState, text: string): TransactionSpec {
  const spec = state.changeByRange(range => ({
    changes: { from: range.from, to: range.to, insert: text },
    range: EditorSelection.cursor(range.from + text.length),
  }))
  return { ...spec, userEvent: 'input.paste', scrollIntoView: true }
}