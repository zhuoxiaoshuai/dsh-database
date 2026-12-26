import { RangeSetBuilder, StateField, type Extension, type Text } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'

const gcd = (a: number, b: number): number => { while (b) [a, b] = [b, a % b]; return a }

/** 每行缩进列数；空行记为 -1，由相邻非空行桥接。Tab 按 CodeMirror 的 tabSize 展开到下一个制表位。 */
function lineIndents(doc: Text, tabSize: number): number[] {
  const indents: number[] = []
  for (let number = 1; number <= doc.lines; number++) {
    const text = doc.line(number).text
    const whitespace = /^[ \t]*/.exec(text)![0]
    if (whitespace.length === text.length) { indents.push(-1); continue }
    let columns = 0
    for (const char of whitespace) columns += char === '\t' ? tabSize - columns % tabSize : 1
    indents.push(columns)
  }
  return indents
}

const lineGuides = new Map<string, Decoration>()
function lineGuide(levels: number, step: number): Decoration {
  const key = `${levels}:${step}`
  let guide = lineGuides.get(key)
  if (!guide) {
    guide = Decoration.line({ class: 'db-indent-guide', attributes: { style: `--db-indent-levels:${levels};--db-indent-step:${step}` } })
    lineGuides.set(key, guide)
  }
  return guide
}

/** 生成缩进对齐线行装饰：step 取全文档非空行缩进列数的公约数（1 列时回退到 2），每行画到自身缩进层级为止。 */
function buildIndentGuides(doc: Text, tabSize: number): DecorationSet {
  const indents = lineIndents(doc, tabSize)
  let step = 0
  for (const indent of indents) if (indent > 0) step = step ? gcd(step, indent) : indent
  if (!step) return Decoration.none
  if (step < 2) step = 2
  const builder = new RangeSetBuilder<Decoration>()
  for (let index = 0; index < indents.length; index++) {
    let indent = indents[index]
    if (indent < 0) {
      let previous = index - 1, next = index + 1
      while (previous >= 0 && indents[previous] < 0) previous--
      while (next < indents.length && indents[next] < 0) next++
      if (previous < 0 || next >= indents.length) continue
      indent = Math.min(indents[previous], indents[next])
    }
    const levels = Math.floor(indent / step)
    if (levels < 1) continue
    const from = doc.line(index + 1).from
    builder.add(from, from, lineGuide(levels, step))
  }
  return builder.finish()
}

const indentGuideField = StateField.define<DecorationSet>({
  create: state => buildIndentGuides(state.doc, state.tabSize),
  update: (guides, transaction) => transaction.docChanged ? buildIndentGuides(transaction.state.doc, transaction.state.tabSize) : guides,
  provide: field => EditorView.decorations.from(field),
})

/** 文本编辑器的缩进层级对齐线；空缩进行不加装饰，与语言无关。 */
export function indentGuides(): Extension { return indentGuideField }