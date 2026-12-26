import {EditorSelection, EditorState, type Extension} from '@codemirror/state'
import {EditorView, keymap} from '@codemirror/view'
import {defaultKeymap, deleteLine, history, historyKeymap, moveLineDown, moveLineUp} from '@codemirror/commands'
import {closeBrackets, closeBracketsKeymap} from '@codemirror/autocomplete'
import {bracketMatching} from '@codemirror/language'

/** 编辑器共用的括号/引号输入辅助与匹配高亮；调用方需把 keymap 放在 defaultKeymap 之前。 */
export function editorInputAssistExtensions():Extension[] {
  return [
    closeBrackets(),
    bracketMatching(),
    EditorView.theme({
      '&.cm-focused .cm-matchingBracket': {backgroundColor:'var(--db-warn-tint)', boxShadow:'inset 0 0 0 1px var(--db-warn)'},
      '&.cm-focused .cm-nonmatchingBracket': {backgroundColor:'var(--db-error-tint)', boxShadow:'inset 0 0 0 1px var(--db-error)'},
    }),
  ]
}

export const editorInputAssistKeymap = closeBracketsKeymap

/** Ctrl+D：有选区就把选中文本原样再插一份并选中副本；无选区则整行复制到下一行，光标落在副本同列。 */
export function duplicateSelectionOrLine(view:EditorView):boolean {
  const {state} = view
  // 只读正文（归档/历史）不能靠快捷键改写。
  if (state.readOnly) return false
  const copiedLines = new Set<number>()
  const transaction = state.changeByRange(range=>{
    if (!range.empty) {
      const text = state.sliceDoc(range.from, range.to)
      return {changes:{from:range.to,insert:text}, range:EditorSelection.range(range.to, range.to + text.length)}
    }
    const line = state.doc.lineAt(range.head)
    // 同一行上的多个光标只复制一次，避免在同一位置重复插入。
    if (copiedLines.has(line.from)) return {range}
    copiedLines.add(line.from)
    const column = range.head - line.from
    return {changes:{from:line.to,insert:`\n${line.text}`}, range:EditorSelection.cursor(line.to + 1 + column)}
  })
  view.dispatch({...transaction, scrollIntoView:true, userEvent:'input.duplicate'})
  return true
}

/** Enter 只换行、不继承上一行缩进：新行固定在行首（与 Navicat 的定格一致）。 */
export function insertFlushNewline(view:EditorView):boolean {
  // 只读正文不插入换行，交回默认键位（同样会被 readOnly 拦下）。
  if (view.state.readOnly) return false
  view.dispatch({...view.state.replaceSelection('\n'), scrollIntoView:true, userEvent:'input'})
  return true
}

/** 行注释统一插到绝对行首（缩进之前），而不是选区起点。 */
export function toggleLineCommentAtLineStart(token:string) {
  const marker = `${token} `
  return (view:EditorView):boolean => {
    const lines = new Map<number,{from:number;text:string}>()
    for (const range of view.state.selection.ranges) {
      const last = view.state.doc.lineAt(range.to)
      let line = view.state.doc.lineAt(range.from)
      for (;;) {
        lines.set(line.number,line)
        if (line.number >= last.number) break
        line = view.state.doc.line(line.number + 1)
      }
    }
    const picked = [...lines.values()].filter(line=>line.text.trim())
    if (!picked.length) return false
    const commentPos = picked.map(line=>{
      if (line.text.startsWith(token)) return 0
      const indent = line.text.length - line.text.trimStart().length
      return line.text.startsWith(token,indent) ? indent : -1
    })
    const allCommented = commentPos.every(pos=>pos >= 0)
    const changes = picked.flatMap((line,index)=>{
      if (!allCommented) return [{from:line.from,to:line.from,insert:marker}]
      const pos = commentPos[index]
      const after = line.text.slice(pos + token.length)
      return [{from:line.from + pos,to:line.from + pos + token.length + (after.startsWith(' ')?1:0),insert:''}]
    })
    view.dispatch({changes,scrollIntoView:true})
    return true
  }
}

/** Text editing only. Completion, dialect and source limits remain caller-owned. */
export function textEditorExtensions(label:string, maxLength?:number, run?:(text:string)=>void, commentLine?:string):Extension[] {
 return [history(),EditorView.lineWrapping,...editorInputAssistExtensions(),...(maxLength===undefined?[]:[EditorState.changeFilter.of(transaction=>transaction.newDoc.length<=maxLength)]),
 // 纯文本编辑器没有语言 commentTokens，Ctrl+/ 用显式行首注释命令兜底。
 ...(commentLine?[EditorState.languageData.of(()=>[{commentTokens:{line:commentLine}}])]:[]),
 keymap.of([...editorInputAssistKeymap,{key:'Mod-d',run:duplicateSelectionOrLine},{key:'Alt-ArrowUp',run:moveLineUp},{key:'Alt-ArrowDown',run:moveLineDown},{key:'Mod-Shift-k',run:deleteLine},...(commentLine?[{key:'Mod-/',run:toggleLineCommentAtLineStart(commentLine)}]:[]),...(run?[{key:'Mod-Enter',run:(editor:EditorView)=>{run(editor.state.doc.toString());return true}}]:[]),...defaultKeymap,...historyKeymap]),
 EditorView.contentAttributes.of({'aria-label':label,spellcheck:'false'})]
}
