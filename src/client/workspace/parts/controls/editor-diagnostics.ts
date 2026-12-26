import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'

export type TextDiffIssue = { from: number; to: number; line: number; column: number; message: string }

const normalizeSource = (text: string) => text.replace(/\r\n?/g, '\n')

export const setDiagnostics = StateEffect.define<{ issues: readonly TextDiffIssue[]; after: string }>()

class DiagnosticsIssueWidget extends WidgetType {
  readonly message: string
  constructor(message: string) { super(); this.message = message }
  toDOM() { const node = document.createElement('span'); node.className = 'db-config-issue-inline'; node.textContent = this.message; node.title = this.message; return node }
}

/** 与 Nacos 格式对比共用的诊断装饰：错误行红标、错误范围波浪线、行尾内联原因。 */
export function buildDiagnostics(state: EditorState, issues: readonly TextDiffIssue[], source: string): DecorationSet {
  if (!issues.length) return Decoration.none
  const ranges = []
  const normalized = normalizeSource(source)
  const lines = new Set<number>()
  const clamp = (value: number) => Math.max(0, Math.min(value, state.doc.length))
  for (const issue of issues) {
    const from = clamp(normalized.slice(0, Math.max(0, Math.min(issue.from, normalized.length))).length)
    const to = clamp(normalized.slice(0, Math.max(0, Math.min(issue.to, normalized.length))).length)
    if (to > from) ranges.push(Decoration.mark({ class: 'db-config-error-range' }).range(from, to))
    const line = state.doc.line(Math.min(Math.max(1, issue.line), state.doc.lines))
    if (lines.has(line.number)) continue
    lines.add(line.number)
    ranges.push(Decoration.line({ class: 'db-config-error-line' }).range(line.from))
    ranges.push(Decoration.widget({ widget: new DiagnosticsIssueWidget(issues.filter(item => item.line === issue.line).map(item => item.message).join('；')), side: 1 }).range(line.to))
  }
  return Decoration.set(ranges, true)
}

/** 可被 setDiagnostics 原地更新的诊断字段；文档变更时先映射，收到完整问题列表后再重建。 */
export function createDiagnosticsField(issues: readonly TextDiffIssue[], source: string): Extension {
  return StateField.define<DecorationSet>({
    create(state) { return buildDiagnostics(state, issues, source) },
    update(value, transaction) {
      let next = value.map(transaction.changes)
      for (const effect of transaction.effects) {
        if (effect.is(setDiagnostics)) next = buildDiagnostics(transaction.state, effect.value.issues, effect.value.after)
      }
      return next
    },
    provide: field => EditorView.decorations.from(field),
  })
}