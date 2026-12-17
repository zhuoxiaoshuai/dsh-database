import React, { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { EditorState, type Extension } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, highlightActiveLine, lineNumbers } from '@codemirror/view'
import { MergeView, type Chunk } from '@codemirror/merge'
import { workbenchEditorTheme, workbenchHighlighting } from '../theme/editor-theme.ts'
import { indentGuides } from '../controls/indent-guides.ts'

export type TextDiffIssue = { from: number; to: number; line: number; column: number; message: string }

const noLanguage: Extension[] = []
const noIssues: readonly TextDiffIssue[] = []
const collapsedPhrases = { '$ unchanged lines': '$ 行未修改 · 点击展开' }
const collapseUnchanged = { margin: 2, minSize: 3 }
/** 定位变更时，变更起点之后至少要能看到的字符数。 */
const REVEAL_AFTER_CHARS = 5
/** 视口左右保留的呼吸边距（px）。 */
const REVEAL_EDGE_PAD_PX = 8
/** 横向滚到锚点时，锚点放在列宽的约 20% 处，保证后面有足够内容可见。 */
const REVEAL_LEFT_RATIO = 0.2

class TextDiffIssueWidget extends WidgetType {
  constructor(readonly message: string) { super() }
  toDOM() { const node = document.createElement('span'); node.className = 'db-config-issue-inline'; node.textContent = this.message; node.title = this.message; return node }
}

const charWidthCache = new Map<string, number>()
function measureCharWidth(scroller: HTMLElement): number {
  const style = getComputedStyle(scroller)
  const key = `${style.fontFamily}|${style.fontSize}|${style.fontWeight}`
  const cached = charWidthCache.get(key)
  if (cached) return cached
  const probe = document.createElement('span')
  probe.textContent = '0'.repeat(20)
  probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;line-height:0;pointer-events:none;left:-9999px;top:0'
  probe.style.fontFamily = style.fontFamily
  probe.style.fontSize = style.fontSize
  probe.style.fontWeight = style.fontWeight
  document.body.appendChild(probe)
  const width = probe.getBoundingClientRect().width / 20
  probe.remove()
  const result = width > 0 ? width : 8
  charWidthCache.set(key, result)
  return result
}

/**
 * 计算把变更起点横向滚到可见位置所需的 scrollLeft。
 * 已经在视口内且起点之后有 REVEAL_AFTER_CHARS 个字符可见时返回 null，不打断用户当前位置。
 */
function revealScrollLeft(editor: EditorView, offset: number, charWidth: number): number | null {
  const doc = editor.state.doc
  const anchor = Math.min(Math.max(offset, 0), doc.length)
  const line = doc.lineAt(anchor)
  const scroller = editor.scrollDOM
  const viewport = scroller.clientWidth
  const maxScroll = scroller.scrollWidth - viewport
  if (viewport <= 0 || maxScroll <= 1) return null
  const anchorCoords = editor.coordsAtPos(anchor)
  if (!anchorCoords) return null
  const scrollerRect = scroller.getBoundingClientRect()
  const anchorX = anchorCoords.left - scrollerRect.left + scroller.scrollLeft
  const endCoords = editor.coordsAtPos(line.to)
  const lineEndX = endCoords ? endCoords.right - scrollerRect.left + scroller.scrollLeft : anchorX + (line.to - anchor) * charWidth
  const needAfter = Math.max(0, Math.min(REVEAL_AFTER_CHARS * charWidth, lineEndX - anchorX))
  const anchorInView = anchorCoords.left - scrollerRect.left
  if (anchorInView >= REVEAL_EDGE_PAD_PX && anchorInView + needAfter <= viewport - REVEAL_EDGE_PAD_PX) return null
  const target = Math.max(0, Math.min(maxScroll, Math.round(anchorX - viewport * REVEAL_LEFT_RATIO)))
  return Math.abs(target - scroller.scrollLeft) <= 0.5 ? null : target
}

/** 纵向把变更行居中到外层滚动容器。 */
function centerScrollDelta(root: HTMLElement, editor: EditorView, offset: number): number {
  const anchor = Math.min(Math.max(offset, 0), editor.state.doc.length)
  const coords = editor.coordsAtPos(anchor)
  if (!coords) return 0
  const rect = root.getBoundingClientRect()
  if (!rect.height) return 0
  const delta = (coords.top + coords.bottom) / 2 - (rect.top + rect.height / 2)
  return Math.abs(delta) > 1 ? delta : 0
}

/** Read-only before/after text. Callers supply language extensions; this view does not execute the text. */
export function TextDiff({ before, after, extensions: language = noLanguage, extensionKey = '', issues = noIssues, note, beforeLabel = '变更前', afterLabel = '变更后', autoFocus = false, label = '文本差异' }: {
  before: string
  after: string
  extensions?: Extension[]
  extensionKey?: string
  issues?: readonly TextDiffIssue[]
  note?: string
  beforeLabel?: string
  afterLabel?: string
  autoFocus?: boolean
  label?: string
}): React.ReactElement {
  const panel = useRef<HTMLElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const xbar = useRef<HTMLDivElement>(null)
  const merge = useRef<MergeView>()
  const revealRef = useRef<(view: MergeView, chunk: Chunk, select: boolean) => void>(() => {})
  const locateIssueRef = useRef<(issue: TextDiffIssue) => void>(() => {})
  const position = useRef(-1)
  const [navigation, setNavigation] = useState({ index: -1, total: 0 })
  const [xWidth, setXWidth] = useState(0)
  const move = (direction: number) => {
    const view = merge.current
    if (!view?.chunks.length) return
    const index = position.current < 0 ? (direction > 0 ? 0 : view.chunks.length - 1) : (position.current + direction + view.chunks.length) % view.chunks.length
    position.current = index
    revealRef.current(view, view.chunks[index], true)
    setNavigation({ index, total: view.chunks.length })
  }
  const locateIssue = (issue: TextDiffIssue) => locateIssueRef.current(issue)
  useEffect(() => {
    const rootEl = root.current
    if (!rootEl) return
    const extensions = [EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.contentAttributes.of({ tabindex: '0' }), EditorState.phrases.of(collapsedPhrases), lineNumbers(), highlightActiveLine(), workbenchHighlighting, workbenchEditorTheme, indentGuides(), ...language]
    const diagnosticMarks = EditorView.decorations.compute([], state => {
      const ranges = []
      const lines = new Set<number>()
      for (const issue of issues) {
        const from = after.slice(0, issue.from).replace(/\r\n?|\n/g, '\n').length
        const to = after.slice(0, issue.to).replace(/\r\n?|\n/g, '\n').length
        if (to > from) ranges.push(Decoration.mark({ class: 'db-config-error-range' }).range(from, to))
        const line = state.doc.line(Math.min(issue.line, state.doc.lines))
        if (lines.has(line.number)) continue
        lines.add(line.number)
        ranges.push(Decoration.line({ class: 'db-config-error-line' }).range(line.from))
        ranges.push(Decoration.widget({ widget: new TextDiffIssueWidget(issues.filter(item => item.line === issue.line).map(item => item.message).join('；')), side: 1 }).range(line.to))
      }
      return Decoration.set(ranges, true)
    })
    const view = new MergeView({ parent: rootEl, a: { doc: before, extensions }, b: { doc: after, extensions: [...extensions, diagnosticMarks] }, highlightChanges: true, collapseUnchanged, diffConfig: { scanLimit: 10000, timeout: 100 } })
    merge.current = view
    position.current = -1
    setNavigation({ index: -1, total: view.chunks.length })
    const scrollerA = view.a.scrollDOM, scrollerB = view.b.scrollDOM
    const bar = xbar.current
    // Programmatic scroll events echo asynchronously: remember the value each element was set to and
    // ignore the matching event, so one shorter column never drags the other back.
    const expected = new WeakMap<HTMLElement, number>()
    const colMax = (scroller: HTMLElement) => Math.max(0, scroller.scrollWidth - scroller.clientWidth)
    const maxScroll = () => Math.max(colMax(scrollerA), colMax(scrollerB))
    const barMax = () => bar ? Math.max(0, bar.scrollWidth - bar.clientWidth) : 0
    const applyLeft = (el: HTMLElement, left: number) => {
      const target = Math.max(0, left)
      if (Math.abs(el.scrollLeft - target) <= 0.5) return
      el.scrollLeft = target
      expected.set(el, el.scrollLeft)
    }
    // 比例同步：底部共享滚动条的视口是整条差异区（约两列宽），列的原生横向视口只有半宽，
    // 用 0–1 的比例把「列内容位置」和「共享条滑块位置」互相换算。
    const applyRatio = (ratio: number, targets: readonly (HTMLElement | null | undefined)[]) => {
      const clamped = Math.max(0, Math.min(1, ratio))
      for (const target of targets) {
        if (!target) continue
        if (target === bar) applyLeft(target, clamped * barMax())
        else applyLeft(target, clamped * colMax(target))
      }
    }
    const ratioOf = (scroller: HTMLElement) => {
      const max = colMax(scroller)
      return max > 1 ? scroller.scrollLeft / max : 0
    }
    const propagate = (source: HTMLElement) => {
      const seen = expected.get(source)
      const left = source.scrollLeft
      if (seen !== undefined && Math.abs(left - seen) <= 1) { expected.delete(source); return }
      const ratio = source === bar ? (barMax() > 1 ? left / barMax() : 0) : ratioOf(source)
      const targets: (HTMLElement | null | undefined)[] = source === bar ? [scrollerA, scrollerB] : [source === scrollerA ? scrollerB : scrollerA, bar]
      applyRatio(ratio, targets)
    }
    let measureFrame = 0
    const measure = () => {
      measureFrame = 0
      const max = maxScroll()
      const width = Math.max(scrollerA.scrollWidth, scrollerB.scrollWidth)
      setXWidth(previous => {
        const next = max > 1 ? width : 0
        return previous === next ? previous : next
      })
      if (bar) {
        const limit = Math.max(0, width - bar.clientWidth)
        if (bar.scrollLeft > limit) applyLeft(bar, limit)
        // 折叠/展开/缩放后保持滑块与当前列位置一致。
        applyRatio(ratioOf(scrollerA), [bar])
      }
    }
    const scheduleMeasure = () => { if (!measureFrame) measureFrame = requestAnimationFrame(measure) }
    const revealColumn = (editor: EditorView, offset: number, charWidth: number): number | null => {
      const target = revealScrollLeft(editor, offset, charWidth)
      if (target === null) return null
      applyLeft(editor.scrollDOM, target)
      const max = colMax(editor.scrollDOM)
      return max > 1 ? target / max : 0
    }
    revealRef.current = (targetView, chunk, select) => {
      const charWidth = measureCharWidth(targetView.a.scrollDOM)
      // 块起点是第一行行首；真正改动可能在该行很靠后的列。优先定位块内第一处字符级改动的起点，
      // 这样「下一处/上一处」会把变更本身带到可视区，而不是只把行首带进来。
      const first = chunk.changes?.[0]
      const startA = chunk.fromA + (first?.fromA ?? 0)
      const startB = chunk.fromB + (first?.fromB ?? 0)
      let ratio: number | null = null
      for (const [editor, offset] of [[targetView.a, startA], [targetView.b, startB]] as const) {
        const anchor = Math.min(Math.max(offset, 0), editor.state.doc.length)
        const revealed = revealColumn(editor, anchor, charWidth)
        if (revealed !== null) ratio = ratio === null ? revealed : Math.max(ratio, revealed)
        if (select) editor.dispatch({ selection: { anchor } })
      }
      if (ratio !== null && bar) applyRatio(ratio, [bar])
      const delta = centerScrollDelta(rootEl, targetView.a, startA)
      if (delta) rootEl.scrollTop += delta
    }
    locateIssueRef.current = issue => {
      const editor = view.b
      const line = editor.state.doc.line(Math.min(issue.line, editor.state.doc.lines))
      const anchor = Math.min(line.to, line.from + issue.column - 1)
      const ratio = revealColumn(editor, anchor, measureCharWidth(editor.scrollDOM))
      if (ratio !== null && bar) applyRatio(ratio, [bar])
      const delta = centerScrollDelta(rootEl, editor, anchor)
      if (delta) rootEl.scrollTop += delta
      editor.dispatch({ selection: { anchor } })
      editor.focus()
    }
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rootEl.clientHeight : 1
      let dx = event.deltaX * unit
      let dy = event.deltaY * unit
      if (event.shiftKey && dx === 0) { dx = dy; dy = 0 }
      if (Math.abs(dx) > Math.abs(dy)) {
        const reference = colMax(scrollerA) >= colMax(scrollerB) ? scrollerA : scrollerB
        const max = colMax(reference)
        if (max <= 1) return
        const current = ratioOf(reference)
        const next = Math.max(0, Math.min(1, current + dx / max))
        if (Math.abs(next - current) < 0.0005) return
        event.preventDefault()
        applyRatio(next, [scrollerA, scrollerB, bar])
        return
      }
      if (!dy) return
      const limit = rootEl.scrollHeight - rootEl.clientHeight
      if (limit <= 0) return
      const next = Math.max(0, Math.min(limit, rootEl.scrollTop + dy))
      if (Math.abs(next - rootEl.scrollTop) <= 0.5) return
      event.preventDefault()
      rootEl.scrollTop = next
    }
    const onScrollA = () => propagate(scrollerA)
    const onScrollB = () => propagate(scrollerB)
    const onScrollBar = () => { if (bar) propagate(bar) }
    scrollerA.addEventListener('scroll', onScrollA, { passive: true })
    scrollerB.addEventListener('scroll', onScrollB, { passive: true })
    bar?.addEventListener('scroll', onScrollBar, { passive: true })
    rootEl.addEventListener('wheel', onWheel, { passive: false })
    const resizeObserver = new ResizeObserver(scheduleMeasure)
    for (const node of [rootEl, scrollerA, scrollerB, view.a.contentDOM, view.b.contentDOM]) resizeObserver.observe(node)
    const mutationObserver = new MutationObserver(scheduleMeasure)
    mutationObserver.observe(view.a.contentDOM, { childList: true, subtree: true })
    mutationObserver.observe(view.b.contentDOM, { childList: true, subtree: true })
    window.addEventListener('resize', scheduleMeasure)
    measure()
    // Unchanged ranges collapse above the first change, so the first change opens in view; scrolling also covers configs too short to collapse.
    const frame = requestAnimationFrame(() => {
      if (view.chunks.length) revealRef.current(view, view.chunks[0], false)
      scheduleMeasure()
      if (autoFocus) panel.current?.focus({ preventScroll: true })
    })
    return () => {
      cancelAnimationFrame(frame)
      if (measureFrame) cancelAnimationFrame(measureFrame)
      resizeObserver.disconnect()
      mutationObserver.disconnect()
      window.removeEventListener('resize', scheduleMeasure)
      scrollerA.removeEventListener('scroll', onScrollA)
      scrollerB.removeEventListener('scroll', onScrollB)
      bar?.removeEventListener('scroll', onScrollBar)
      rootEl.removeEventListener('wheel', onWheel)
      merge.current = undefined
      revealRef.current = () => {}
      locateIssueRef.current = () => {}
      view.destroy()
    }
  }, [after, autoFocus, before, extensionKey, issues])
  return <section ref={panel} className={`db-config-diff-panel${navigation.index >= 0 ? ' is-navigated' : ''}`} tabIndex={0} aria-label="差异导航" onKeyDownCapture={event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    move(event.key === 'ArrowDown' ? 1 : -1)
  }}>
    <div className="db-config-diff-toolbar"><span className="db-resource-summary" aria-live="polite">{navigation.total ? `${navigation.index < 0 ? '—' : navigation.index + 1} / ${navigation.total} 处变更` : '无内容变更'}</span><span className="db-config-diff-hint">↑ / ↓ 定位变更</span>
      <button type="button" className="db-icon-button" aria-label="上一处变更" title="上一处变更（↑）" disabled={!navigation.total} onClick={() => move(-1)}><ArrowUp size={14} /></button>
      <button type="button" className="db-icon-button" aria-label="下一处变更" title="下一处变更（↓）" disabled={!navigation.total} onClick={() => move(1)}><ArrowDown size={14} /></button>
    </div>
    {note && <p className="db-info-note">{note}</p>}
    {!!issues.length && <div className="db-config-issues" role="alert"><strong>格式问题（{issues.length === 100 ? '前 100 项' : issues.length}），修正后才能发布</strong>{issues.map((issue, index) => <button type="button" className="db-text-button" key={index} onClick={() => locateIssue(issue)}>第 {issue.line} 行，第 {issue.column} 列 · {issue.message}</button>)}</div>}
    <div className="db-nacos-diff-labels"><span>{beforeLabel}</span><span>{afterLabel}</span></div>
    <div className="db-nacos-diff-wrap">
      <div ref={root} className="db-nacos-diff" aria-label={label} />
      <div ref={xbar} className="db-diff-xbar" hidden={xWidth <= 0} aria-hidden="true" data-testid="diff-xbar"><div className="db-diff-xbar-content" style={{ width: xWidth || undefined }} /></div>
    </div>
  </section>
}