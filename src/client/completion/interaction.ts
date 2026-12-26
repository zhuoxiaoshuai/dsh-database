import { Prec, type Extension } from '@codemirror/state'
import { Direction, EditorView, ViewPlugin, keymap, tooltips } from '@codemirror/view'
import { acceptCompletion, autocompletion, closeCompletion, completionStatus, moveCompletionSelection, pickedCompletion, startCompletion, type Completion, type CompletionResult, type CompletionSource } from '@codemirror/autocomplete'
import { resolveWorkbenchTheme, subscribeWorkbenchTheme } from '../workspace/parts/theme/workbench-theme.ts'
import { hostAliasedVariables } from '../workspace/parts/theme/theme-tokens.ts'
import { adoptCompletionOption } from './option-reuse.ts'

let themeSequence = 0

function guardCompletionKey(run: (view: EditorView) => boolean) {
  return (view: EditorView) => {
    if (view.composing) return false
    return run(view)
  }
}

/** 补全打开时左右移动光标仍按补全更新处理，避免 CodeMirror 因 selection 事务关闭弹层再重开。 */
function moveCursorKeepingCompletion(arrowRight: boolean, prepareRight?: (view: EditorView) => void) {
  return (view: EditorView) => {
    if (completionStatus(view.state) === null) return false
    const range = view.state.selection.main
    if (!range.empty) return false
    const ltr = view.textDirectionAt(range.head) === Direction.LTR
    const next = view.moveByChar(range, arrowRight === ltr)
    if (next.head === range.head) return true
    // CodeMirror 在光标越过当前结果 to 时会先判为 pending，向右移动前先把本轮结果右界临时扩到文末。
    if (arrowRight) prepareRight?.(view)
    view.dispatch({
      selection: { anchor: next.head, head: next.head },
      userEvent: 'input.type',
      scrollIntoView: true,
    })
    return true
  }
}

function sourcePrepareRightMove(source: CompletionSource | readonly CompletionSource[], view: EditorView): boolean {
  for (const item of Array.isArray(source) ? source : [source]) {
    const prepare = (item as { prepareRightMove?: (view: EditorView) => void }).prepareRightMove
    if (typeof prepare === 'function') {
      prepare(view)
      return true
    }
  }
  return false
}

function completionOptionKey(item: string | Completion): string {
  if (typeof item === 'string') return item
  const section = typeof item.section === 'string' ? item.section : item.section?.name || ''
  return `${item.label}\0${item.apply ?? ''}\0${item.type || ''}\0${item.detail || ''}\0${item.info || ''}\0${item.boost ?? ''}\0${item.displayLabel || ''}\0${section}`
}

export function completionOptionSignature(result: CompletionResult | null | undefined): string {
  if (!result) return ''
  return `${result.from}\0${result.to}\0${result.options.map(completionOptionKey).join('\n')}`
}

/** 重复查询时复用语义相同的候选项对象，保留 CodeMirror 基于对象身份的选中项。 */
export function createCompletionOptionReuse() {
  let previous = new Map<string, Completion>()
  return (result: CompletionResult | null): CompletionResult | null => {
    if (!result) return result
    const next = new Map<string, Completion>()
    const options = result.options.map(item => typeof item === 'string' ? item : adoptCompletionOption(previous, next, item))
    previous = next
    return { ...result, options }
  }
}

/** 候选列表项被省略号截断时，把完整「名称 + 说明」挂成 title：鼠标悬停即可看到全量。 */
function completionTitles() {
  return ViewPlugin.define(view => {
    let frame = 0
    const sync = () => {
      frame = 0
      for (const item of view.dom.ownerDocument.querySelectorAll<HTMLElement>('.cm-tooltip-autocomplete li')) {
        const label = item.querySelector('.cm-completionLabel')?.textContent || ''
        const detail = item.querySelector('.cm-completionDetail')?.textContent || ''
        const text = detail ? `${label}    ${detail}` : label
        if (text && item.title !== text) item.title = text
      }
    }
    return {
      update() { if (!frame) frame = requestAnimationFrame(sync) },
      destroy() { if (frame) cancelAnimationFrame(frame) },
    }
  })
}

/** The editor owns this interaction and must dispose it when destroyed. */
export function createCompletionInteraction(source: CompletionSource | readonly CompletionSource[], options: {
  onClose?(view: EditorView): void
  onAcceptCompletion?(completion: Completion): void
  activateOnCompletion?: (completion: Completion) => boolean
} = {}): { extensions: Extension[]; dispose(): void } {
  let tooltipPointer = false
  const onPointer = (event: MouseEvent) => {
    const target = event.target
    tooltipPointer = target instanceof Element && !!target.closest('.cm-tooltip-autocomplete')
  }
  document.addEventListener('mousedown', onPointer, true)
  const themeClass = `db-completion-theme-${++themeSequence}`

  return {
    extensions: [
      ViewPlugin.define(view => {
        const style = view.dom.ownerDocument.createElement('style')
        const sync = () => {
          const theme = resolveWorkbenchTheme(view.dom.ownerDocument, view.dom)
          style.textContent = `.cm-tooltip.cm-tooltip-autocomplete.${themeClass}{${Object.entries(hostAliasedVariables(theme.variables)).map(([name,value]) => `${name}:${value}`).join(';')};color-scheme:${theme.scheme}}`
        }
        sync(); view.dom.ownerDocument.head.appendChild(style)
        const stop = subscribeWorkbenchTheme(sync)
        return { destroy() { stop(); style.remove() } }
      }),
      tooltips({ parent: document.body }),
      completionTitles(),
      EditorView.updateListener.of(update => {
        if (!options.onAcceptCompletion) return
        for (const transaction of update.transactions) {
          const completion = transaction.annotation(pickedCompletion)
          if (completion) options.onAcceptCompletion(completion)
        }
      }),
      autocompletion({
        override: typeof source === 'function' ? [source] : source,
        activateOnTyping: true,
        defaultKeymap: false,
        closeOnBlur: false,
        interactionDelay: 0,
        activateOnCompletion: options.activateOnCompletion,
        tooltipClass: () => themeClass,
      }),
      Prec.highest(keymap.of([
        { key: 'Ctrl-Space', run: guardCompletionKey(view => completionStatus(view.state) === 'active' || startCompletion(view)) },
        { key: 'Ctrl-Shift-Space', run: view => completionStatus(view.state) === 'active' || startCompletion(view) },
        { mac: 'Alt-`', run: view => completionStatus(view.state) === 'active' || startCompletion(view) },
        { mac: 'Alt-i', run: view => completionStatus(view.state) === 'active' || startCompletion(view) },
        { key: 'Escape', run: guardCompletionKey(view => { options.onClose?.(view); return closeCompletion(view) }) },
        { key: 'ArrowLeft', run: guardCompletionKey(moveCursorKeepingCompletion(false)) },
        { key: 'ArrowRight', run: guardCompletionKey(moveCursorKeepingCompletion(true, view => sourcePrepareRightMove(source, view))) },
        { key: 'ArrowDown', run: guardCompletionKey(moveCompletionSelection(true)) },
        { key: 'ArrowUp', run: guardCompletionKey(moveCompletionSelection(false)) },
        { key: 'PageDown', run: guardCompletionKey(moveCompletionSelection(true, 'page')) },
        { key: 'PageUp', run: guardCompletionKey(moveCompletionSelection(false, 'page')) },
        { key: 'Enter', run: guardCompletionKey(acceptCompletion) },
        { key: 'Tab', run: guardCompletionKey(acceptCompletion) },
      ])),
      EditorView.domEventHandlers({
        blur(_event, editor) {
          if (tooltipPointer) {
            tooltipPointer = false
            return
          }
          options.onClose?.(editor)
          closeCompletion(editor)
        },
      }),
    ],
    dispose() { document.removeEventListener('mousedown', onPointer, true) },
  }
}
