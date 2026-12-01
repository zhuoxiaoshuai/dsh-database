import {EditorState, type Extension} from '@codemirror/state'
import {EditorView, keymap} from '@codemirror/view'
import {defaultKeymap, history, historyKeymap} from '@codemirror/commands'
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
 return [history(),EditorView.lineWrapping,...(maxLength===undefined?[]:[EditorState.changeFilter.of(transaction=>transaction.newDoc.length<=maxLength)]),
 // 纯文本编辑器没有语言 commentTokens，Ctrl+/ 用显式行首注释命令兜底。
 ...(commentLine?[EditorState.languageData.of(()=>[{commentTokens:{line:commentLine}}])]:[]),
 keymap.of([...(commentLine?[{key:'Mod-/',run:toggleLineCommentAtLineStart(commentLine)}]:[]),...(run?[{key:'Mod-Enter',run:(editor:EditorView)=>{run(editor.state.doc.toString());return true}}]:[]),...defaultKeymap,...historyKeymap]),
 EditorView.contentAttributes.of({'aria-label':label,spellcheck:'false'})]
}
