import React, { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { Annotation, EditorState, Transaction, type Extension } from '@codemirror/state'
import { EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, selectAll, toggleComment } from '@codemirror/commands'
import { MergeView, diff, getChunks, uncollapseUnchanged, type Change } from '@codemirror/merge'
import { workbenchEditorTheme, workbenchHighlighting } from '../theme/editor-theme.ts'
import { indentGuides } from '../controls/indent-guides.ts'
import { duplicateSelectionOrLine } from '../controls/text-editor-extensions.ts'
import { createDiagnosticsField, setDiagnostics, type TextDiffIssue } from '../controls/editor-diagnostics.ts'

export type { TextDiffIssue } from '../controls/editor-diagnostics.ts'

const noLanguage: Extension[] = []
const noIssues: readonly TextDiffIssue[] = []
const collapsedPhrases = { '$ unchanged lines': '$ 行未修改 · 点击展开' }
const collapseUnchanged = { margin: 2, minSize: 3 }
const diffConfig = { scanLimit: 10000, timeout: 100 }
/** 定位变更块时，块末尾与视口右缘保留的字符数。 */
const REVEAL_AFTER_CHARS = 5
/** 视口边缘保留的极小呼吸边距（px）。 */
const REVEAL_EDGE_PAD_PX = 4

type Block = { fromA: number; toA: number; fromB: number; toB: number }
const normalizeText = (text: string) => text.replace(/\r\n?/g, '\n')

const externalSync = Annotation.define<boolean>()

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

type CollapsedGap = { from: number; fromLine: number; toLine: number }

/**
 * 按 @codemirror/merge 的 collapseUnchanged 规则重算未修改段，保留 gap 序号与左右栏的对应关系。
 * 不读取 DOM 或库内私有字段，折叠栏是否实际存在以 uncollapseUnchanged 的过滤结果为准。
 */
function collapsedGaps(state: EditorState, isA: boolean): Array<CollapsedGap | null> {
  const chunks = getChunks(state)?.chunks
  if (!chunks) return []
  const gaps: Array<CollapsedGap | null> = []
  let prevLine = 1
  for (let i = 0; ; i++) {
    const chunk = i < chunks.length ? chunks[i] : null
    const fromLine = i ? prevLine + collapseUnchanged.margin : 1
    const toLine = chunk
      ? state.doc.lineAt(Math.min(state.doc.length, isA ? chunk.fromA : chunk.fromB)).number - 1 - collapseUnchanged.margin
      : state.doc.lines
    gaps.push(toLine - fromLine + 1 >= collapseUnchanged.minSize ? { from: state.doc.line(fromLine).from, fromLine, toLine } : null)
    if (!chunk) break
    prevLine = state.doc.lineAt(Math.min(state.doc.length, isA ? chunk.toA : chunk.toB)).number
  }
  return gaps
}

/**
 * 统一的横向定位规则：把变更块末尾放在视口右缘左侧 5 个字符处；块后不足 5 个字符
 * 或到达行尾时由 diff 内容右侧的留白补齐，不再改回块起点顶头。
 * 每次都按内容坐标计算并 clamp 到 [0, maxScroll]，不依赖当前 scrollLeft，避免时前时后。
 */
function revealScrollLeft(editor: EditorView, from: number, to: number, charWidth: number): number | null {
  const doc = editor.state.doc
  const start = Math.min(Math.max(from, 0), doc.length)
  const end = Math.min(Math.max(to, start), doc.length)
  const scroller = editor.scrollDOM
  const viewport = scroller.clientWidth
  const maxScroll = scroller.scrollWidth - viewport
  if (viewport <= 0 || maxScroll <= 1) return null
  const startCoords = editor.coordsAtPos(start)
  if (!startCoords) return null
  const endChar = end > start && doc.sliceString(end - 1, end) === '\n' ? end - 1 : end
  const endCoords = endChar === start ? startCoords : editor.coordsAtPos(endChar)
  if (!endCoords) return null
  const scrollerRect = scroller.getBoundingClientRect()
  const endX = endCoords.left - scrollerRect.left + scroller.scrollLeft
  const target = endX + REVEAL_AFTER_CHARS * charWidth - viewport + REVEAL_EDGE_PAD_PX
  const clamped = Math.max(0, Math.min(maxScroll, Math.round(target)))
  return Math.abs(clamped - scroller.scrollLeft) <= 0.5 ? null : clamped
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

function lineStarts(text: string): number[] {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1)
  return starts
}
function lineNumberAt(starts: readonly number[], offset: number): number {
  let low = 0, high = starts.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (starts[mid] <= offset) low = mid
    else high = mid - 1
  }
  return low + 1
}
/**
 * 原始字符级 diff → 变更块：
 * - 同一行被未改字符隔开的多处改动各自成块；
 * - 相邻改动行各只有一处改动时合并成一块（跨行连续改动算一块）；
 * - 跨行改动本身单独成块。
 */
function computeBlocks(before: string, after: string): Block[] {
  const raw = diff(before, after, diffConfig)
  const merged: Block[] = []
  for (const change of raw as readonly Change[]) {
    if (change.fromA === change.toA && change.fromB === change.toB) continue
    const last = merged[merged.length - 1]
    if (last && last.toA === change.fromA && last.toB === change.fromB) {
      last.toA = change.toA
      last.toB = change.toB
    } else {
      merged.push({ fromA: change.fromA, toA: change.toA, fromB: change.fromB, toB: change.toB })
    }
  }
  const startsA = lineStarts(before), startsB = lineStarts(after)
  const units: ({ kind: 'multi'; block: Block; lineA: number; lineB: number } | { kind: 'line'; blocks: Block[]; lineA: number; lineB: number })[] = []
  let bucket: { kind: 'line'; blocks: Block[]; lineA: number; lineB: number } | null = null
  const flushBucket = () => { if (bucket) { units.push(bucket); bucket = null } }
  for (const block of merged) {
    const lineA = lineNumberAt(startsA, block.fromA), endLineA = lineNumberAt(startsA, block.toA)
    const lineB = lineNumberAt(startsB, block.fromB), endLineB = lineNumberAt(startsB, block.toB)
    const spansLines = lineA !== endLineA || lineB !== endLineB || before.slice(block.fromA, block.toA).includes('\n') || after.slice(block.fromB, block.toB).includes('\n')
    if (spansLines) {
      flushBucket()
      units.push({ kind: 'multi', block, lineA, lineB })
    } else if (bucket && bucket.lineA === lineA && bucket.lineB === lineB) {
      bucket.blocks.push(block)
    } else {
      flushBucket()
      bucket = { kind: 'line', blocks: [block], lineA, lineB }
    }
  }
  flushBucket()
  const blocks: Block[] = []
  let run: { block: Block; lineA: number; lineB: number } | null = null
  const flushRun = () => { if (run) { blocks.push(run.block); run = null } }
  for (const unit of units) {
    if (unit.kind === 'multi') { flushRun(); blocks.push(unit.block); continue }
    if (unit.blocks.length > 1) { flushRun(); for (const block of unit.blocks) blocks.push(block); continue }
    const block = unit.blocks[0]
    if (run && unit.lineA === run.lineA + 1 && unit.lineB === run.lineB + 1) {
      run.block.toA = block.toA
      run.block.toB = block.toB
      run.lineA = unit.lineA
      run.lineB = unit.lineB
    } else {
      flushRun()
      run = { block: { ...block }, lineA: unit.lineA, lineB: unit.lineB }
    }
  }
  flushRun()
  return blocks
}

/** 左列点击命中：优先命中区间，再命中同一行的纯新增块，最后退回点击行附近的变更块。 */
function pickBlock(blocks: readonly Block[], editor: EditorView, x: number, y: number): Block | null {
  if (!blocks.length) return null
  const pos = editor.posAtCoords({ x, y }, false)
  if (pos == null) return null
  const line = editor.state.doc.lineAt(Math.min(Math.max(pos, 0), editor.state.doc.length))
  const direct = blocks.find(block => block.fromA !== block.toA && pos >= block.fromA && pos < block.toA)
  if (direct) return direct
  const insertions = blocks.filter(block => block.fromA === block.toA && editor.state.doc.lineAt(block.fromA).number === line.number)
  if (insertions.length) return insertions.reduce((best, block) => Math.abs(block.fromA - pos) < Math.abs(best.fromA - pos) ? block : best)
  const distance = (block: Block) => {
    if (block.fromA === block.toA) return Math.abs(block.fromA - pos)
    if (pos < block.fromA) return block.fromA - pos
    if (pos > block.toA) return pos - block.toA
    return 0
  }
  const nearby = blocks.filter(block => {
    const start = Math.min(block.fromA, block.toA)
    const end = Math.max(block.fromA, block.toA)
    return line.from <= end && line.to >= start
  })
  return nearby.length ? nearby.reduce((best, block) => distance(block) < distance(best) ? block : best) : null
}

/** Read-only before/after text. Callers supply language extensions; this view does not execute the text. */
export function TextDiff({ before, after, extensions: language = noLanguage, extensionKey = '', issues = noIssues, note, beforeLabel = '变更前', afterLabel = '变更后', autoFocus = false, editable = false, onAfterChange, label = '文本差异' }: {
  before: string
  after: string
  extensions?: Extension[]
  extensionKey?: string
  issues?: readonly TextDiffIssue[]
  note?: string
  beforeLabel?: string
  afterLabel?: string
  autoFocus?: boolean
  /** 右侧（变更后）可编辑；左侧始终只读，点击左侧变更块选中后由两列中间的按钮覆盖右侧对应块。 */
  editable?: boolean
  onAfterChange?: (value: string) => void
  label?: string
}): React.ReactElement {
  const panel = useRef<HTMLElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const xbar = useRef<HTMLDivElement>(null)
  const viewRef = useRef<MergeView>()
  const blocksRef = useRef<Block[]>([])
  const revealBlockRef = useRef<(index: number, select: boolean) => void>(() => {})
  const locateIssueRef = useRef<(issue: TextDiffIssue) => void>(() => {})
  const position = useRef(-1)
  const afterRef = useRef(after)
  afterRef.current = after
  const issuesRef = useRef(issues)
  issuesRef.current = issues
  const expandIssuesRef = useRef<() => void>(() => {})
  const onAfterChangeRef = useRef(onAfterChange)
  onAfterChangeRef.current = onAfterChange
  const [navigation, setNavigation] = useState({ index: -1, total: 0 })
  const [xWidth, setXWidth] = useState(0)
  const move = (direction: number) => {
    const total = blocksRef.current.length
    if (!total) return
    const index = position.current < 0 ? (direction > 0 ? 0 : total - 1) : (position.current + direction + total) % total
    position.current = index
    setNavigation({ index, total })
    revealBlockRef.current(index, true)
  }
  const locateIssue = (issue: TextDiffIssue) => locateIssueRef.current(issue)
  useEffect(() => {
    const rootEl = root.current
    if (!rootEl) return
    const docBefore = normalizeText(before)
    const docAfter = normalizeText(afterRef.current)
    const diagnosticsField = createDiagnosticsField(issues, docAfter)
    const shared = [EditorState.phrases.of(collapsedPhrases), lineNumbers(), highlightActiveLine(), workbenchHighlighting, workbenchEditorTheme, indentGuides(), ...language]
    // 只读列也挂上默认键位（写命令在 readOnly 下自行返回 false）：Ctrl+A 全选、方向键/Home/End/PageUp 导航与 Shift 扩选。
    const readOnlyKeymap = keymap.of([{key: 'Mod-a', run: selectAll}, ...defaultKeymap])
    const aExtensions: Extension[] = [EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.editorAttributes.of({ class: 'db-diff-a' }), EditorView.contentAttributes.of({ tabindex: '0' }), readOnlyKeymap, ...shared]
    const bExtensions: Extension[] = [
      EditorState.readOnly.of(!editable),
      EditorView.editable.of(editable),
      EditorView.editorAttributes.of({ class: 'db-diff-b' }),
      EditorView.contentAttributes.of({ tabindex: '0' }),
      ...(editable
        ? [history(), keymap.of([{key: 'Mod-a', run: selectAll}, {key: 'Mod-d', run: duplicateSelectionOrLine}, {key: 'Mod-/', run: toggleComment}, ...defaultKeymap, ...historyKeymap])]
        : [readOnlyKeymap]),
      ...shared,
      diagnosticsField,
    ]
    let view: MergeView
    let railRoot: HTMLDivElement | null = null
    let railButton: HTMLButtonElement | null = null
    let scheduleMeasure = () => {}
    function syncRail() {
      if (!view || !railRoot || !railButton) return
      const index = position.current
      const block = index >= 0 ? blocksRef.current[index] : null
      railButton.hidden = !block
      if (!block) return
      const docA = view.a.state.doc
      const start = Math.min(block.fromA, docA.length)
      const rawEnd = Math.max(start, Math.min(block.toA, docA.length))
      const end = rawEnd > start && docA.sliceString(rawEnd - 1, rawEnd) === '\n' ? rawEnd - 1 : rawEnd
      const first = view.a.lineBlockAt(start)
      const last = view.a.lineBlockAt(Math.max(start, end))
      railButton.style.top = `${Math.round((first.top + last.top + last.height) / 2)}px`
      railButton.dataset.block = String(index)
    }
    function selectBlock(index: number) {
      if (!view) return
      const block = blocksRef.current[index]
      if (!block) return
      position.current = index
      setNavigation({ index, total: blocksRef.current.length })
      const docA = view.a.state.doc, docB = view.b.state.doc
      view.a.dispatch({ selection: { anchor: Math.min(block.fromA, docA.length) }, scrollIntoView: false })
      view.b.dispatch({ selection: { anchor: Math.min(block.fromB, docB.length) }, scrollIntoView: false })
      syncRail()
    }
    function applyBlock(index: number) {
      if (!view || !editable) return
      const block = blocksRef.current[index]
      if (!block) return
      const docA = view.a.state.doc, docB = view.b.state.doc
      const replacement = docA.sliceString(Math.min(block.fromA, docA.length), Math.min(block.toA, docA.length))
      const fromB = Math.min(block.fromB, docB.length)
      position.current = -1
      view.b.dispatch({
        changes: { from: fromB, to: Math.min(block.toB, docB.length), insert: replacement },
        selection: { anchor: fromB + replacement.length },
        userEvent: 'input.revert',
        scrollIntoView: false,
      })
      syncRail()
      view.b.focus()
    }
    const refreshBlocks = () => {
      if (!view) return
      const next = computeBlocks(view.a.state.doc.toString(), view.b.state.doc.toString())
      blocksRef.current = next
      let index = position.current
      if (index >= next.length) index = next.length - 1
      if (!next.length) index = -1
      position.current = index
      setNavigation(current => current.index === index && current.total === next.length ? current : { index, total: next.length })
      syncRail()
    }
    let disposed = false
    let expandQueued = false
    function expandIssueGaps(probeLines?: readonly number[]) {
      if (!view) return
      const chunks = getChunks(view.b.state)?.chunks
      if (!chunks) return
      const gapsA = collapsedGaps(view.a.state, true)
      const gapsB = collapsedGaps(view.b.state, false)
      const positionsA: number[] = []
      const positionsB: number[] = []
      if (!chunks.length) {
        // 两侧没有差异时整篇折叠没有导航意义，直接展开全文（包括两侧相同但有异常行的场景）。
        if (gapsA[0]) positionsA.push(gapsA[0].from)
        if (gapsB[0]) positionsB.push(gapsB[0].from)
      } else {
        const maxLine = view.b.state.doc.lines
        const lines = (probeLines ?? issuesRef.current.map(issue => issue.line)).map(line => Math.min(Math.max(1, line), maxLine))
        if (!lines.length) return
        gapsB.forEach((gap, index) => {
          if (!gap || !lines.some(line => line >= gap.fromLine && line <= gap.toLine)) return
          positionsB.push(gap.from)
          const gapA = gapsA[index]
          if (gapA) positionsA.push(gapA.from)
        })
      }
      if (!positionsA.length && !positionsB.length) return
      if (positionsA.length) view.a.dispatch({ effects: positionsA.map(from => uncollapseUnchanged.of(from)) })
      if (positionsB.length) view.b.dispatch({ effects: positionsB.map(from => uncollapseUnchanged.of(from)) })
      scheduleMeasure()
    }
    expandIssuesRef.current = () => expandIssueGaps()
    const queueExpandIssueGaps = () => {
      if (expandQueued || disposed) return
      expandQueued = true
      queueMicrotask(() => {
        expandQueued = false
        if (!disposed) expandIssueGaps()
      })
    }
    const bListener = EditorView.updateListener.of(update => {
      if (!update.docChanged) return
      const external = update.transactions.length > 0 && update.transactions.every(transaction => transaction.annotation(externalSync))
      if (!external && editable && onAfterChangeRef.current) onAfterChangeRef.current(update.state.doc.toString())
      refreshBlocks()
      scheduleMeasure()
      queueExpandIssueGaps()
    })
    bExtensions.push(bListener)
    view = new MergeView({
      parent: rootEl,
      a: { doc: docBefore, extensions: aExtensions },
      b: { doc: docAfter, extensions: bExtensions },
      highlightChanges: true,
      collapseUnchanged,
      diffConfig,
    })
    viewRef.current = view
    expandIssueGaps()
    if (editable) {
      railRoot = document.createElement('div')
      railRoot.className = 'db-diff-rail'
      railButton = document.createElement('button')
      railButton.type = 'button'
      railButton.className = 'db-diff-rail-button'
      railButton.hidden = true
      railButton.title = '用左侧覆盖右侧'
      railButton.setAttribute('aria-label', '用左侧覆盖右侧')
      railButton.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>'
      railRoot.appendChild(railButton)
      const wrapB = view.b.dom.parentElement
      wrapB?.parentElement?.insertBefore(railRoot, wrapB)
      railRoot.addEventListener('mousedown', onRailMouseDown)
      railRoot.addEventListener('click', onRailClick)
    }
    position.current = -1
    refreshBlocks()
    setNavigation({ index: -1, total: blocksRef.current.length })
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
      syncRail()
    }
    scheduleMeasure = () => { if (!measureFrame) measureFrame = requestAnimationFrame(measure) }
    const revealColumn = (editor: EditorView, from: number, to: number, charWidth: number): number | null => {
      const target = revealScrollLeft(editor, from, to, charWidth)
      if (target === null) return null
      applyLeft(editor.scrollDOM, target)
      const max = colMax(editor.scrollDOM)
      return max > 1 ? target / max : 0
    }
    revealBlockRef.current = (index, select) => {
      const block = blocksRef.current[index]
      if (!block) return
      const charWidth = measureCharWidth(view.a.scrollDOM)
      // 以变更块的首尾字符位置定位，统一让块末尾距视口右缘保留 5 个字符宽。
      const startA = Math.min(block.fromA, view.a.state.doc.length), endA = Math.min(Math.max(block.toA, block.fromA), view.a.state.doc.length)
      const startB = Math.min(block.fromB, view.b.state.doc.length), endB = Math.min(Math.max(block.toB, block.fromB), view.b.state.doc.length)
      let ratio: number | null = null
      for (const [editor, from, to] of [[view.a, startA, endA], [view.b, startB, endB]] as const) {
        const revealed = revealColumn(editor, from, to, charWidth)
        if (revealed !== null) ratio = ratio === null ? revealed : Math.max(ratio, revealed)
        // scrollIntoView:false 防止 CodeMirror 把光标滚到视口边缘，覆盖上面的统一横向定位。
        if (select) editor.dispatch({ selection: { anchor: from }, scrollIntoView: false })
      }
      if (ratio !== null && bar) applyRatio(ratio, [bar])
      const delta = centerScrollDelta(rootEl, view.a, startA)
      if (delta) rootEl.scrollTop += delta
      syncRail()
    }
    locateIssueRef.current = issue => {
      const editor = view.b
      // 先展开异常行所在的未修改段，再按展开后的行位置定位。
      expandIssueGaps([issue.line])
      const line = editor.state.doc.line(Math.min(Math.max(1, issue.line), editor.state.doc.lines))
      const anchor = Math.max(line.from, Math.min(line.to, line.from + Math.max(0, issue.column - 1)))
      const ratio = revealColumn(editor, anchor, Math.min(line.to, anchor + 1), measureCharWidth(editor.scrollDOM))
      if (ratio !== null && bar) applyRatio(ratio, [bar])
      const delta = centerScrollDelta(rootEl, editor, anchor)
      if (delta) rootEl.scrollTop += delta
      editor.dispatch({ selection: { anchor }, scrollIntoView: false })
      editor.focus()
    }
    // 左列点击只选中变更块，不直接改写右列；拖选复制不触发选中。
    let downPoint: { x: number; y: number } | null = null
    const onLeftDown = (event: MouseEvent) => { downPoint = event.button === 0 ? { x: event.clientX, y: event.clientY } : null }
    const onLeftClick = (event: MouseEvent) => {
      if (!editable) return
      const start = downPoint
      downPoint = null
      if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const block = pickBlock(blocksRef.current, view.a, event.clientX, event.clientY)
      if (!block) return
      const index = blocksRef.current.indexOf(block)
      if (index < 0) return
      event.preventDefault()
      event.stopPropagation()
      selectBlock(index)
    }
    function onRailMouseDown(event: MouseEvent) {
      if ((event.target as Element | null)?.closest?.('.db-diff-rail-button')) event.preventDefault()
    }
    function onRailClick(event: MouseEvent) {
      const target = event.target as Element | null
      const button = target?.closest?.('.db-diff-rail-button') as HTMLButtonElement | null
      if (!button || button.hidden) return
      event.preventDefault()
      event.stopPropagation()
      applyBlock(position.current)
    }
    view.a.contentDOM.addEventListener('mousedown', onLeftDown)
    view.a.contentDOM.addEventListener('click', onLeftClick)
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
      if (blocksRef.current.length) revealBlockRef.current(0, false)
      scheduleMeasure()
      if (autoFocus) panel.current?.focus({ preventScroll: true })
    })
    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      if (measureFrame) cancelAnimationFrame(measureFrame)
      resizeObserver.disconnect()
      mutationObserver.disconnect()
      window.removeEventListener('resize', scheduleMeasure)
      scrollerA.removeEventListener('scroll', onScrollA)
      scrollerB.removeEventListener('scroll', onScrollB)
      bar?.removeEventListener('scroll', onScrollBar)
      rootEl.removeEventListener('wheel', onWheel)
      view.a.contentDOM.removeEventListener('mousedown', onLeftDown)
      view.a.contentDOM.removeEventListener('click', onLeftClick)
      railRoot?.removeEventListener('mousedown', onRailMouseDown)
      railRoot?.removeEventListener('click', onRailClick)
      railRoot = null
      railButton = null
      viewRef.current = undefined
      blocksRef.current = []
      revealBlockRef.current = () => {}
      locateIssueRef.current = () => {}
      expandIssuesRef.current = () => {}
      view.destroy()
    }
  }, [before, extensionKey, editable])
  // 外部（预览核对/重置）带来的 after 变化：原地替换右列文档，保留光标与撤销栈，不重建 MergeView。
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const next = normalizeText(after)
    if (next === view.b.state.doc.toString()) return
    view.b.dispatch({
      changes: { from: 0, to: view.b.state.doc.length, insert: next },
      annotations: [externalSync.of(true), Transaction.addToHistory.of(false)],
    })
  }, [after])
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.b.dispatch({ effects: setDiagnostics.of({ issues, after: normalizeText(afterRef.current) }) })
    expandIssuesRef.current()
  }, [issues, after])
  const editingRight = (target: EventTarget | null) => editable && !!(target as Element | null)?.closest?.('.db-diff-b')
  return <section ref={panel} className={`db-config-diff-panel${navigation.index >= 0 ? ' is-navigated' : ''}${editable ? ' is-editable' : ''}`} tabIndex={0} aria-label="差异导航" onKeyDownCapture={event => {
    const target = event.target as Element | null
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a') {
      // 焦点落在编辑器正文里时交给该列自己的键位（只选中当前列）；落在面板/工具条上时全选右列（变更后）。
      if (target?.closest?.('.cm-editor')) return
      const view = viewRef.current
      if (!view) return
      event.preventDefault()
      event.stopPropagation()
      view.b.dispatch({ selection: { anchor: 0, head: view.b.state.doc.length }, scrollIntoView: false })
      view.b.focus()
      return
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
    // 右列正在编辑时方向键归光标，不能抢来切换变更块。
    if (editingRight(event.target)) return
    event.preventDefault()
    event.stopPropagation()
    move(event.key === 'ArrowDown' ? 1 : -1)
  }}>
    <div className="db-config-diff-toolbar"><span className="db-resource-summary" aria-live="polite">{navigation.total ? `${navigation.index < 0 ? '—' : navigation.index + 1} / ${navigation.total} 处变更` : '无内容变更'}</span><span className="db-config-diff-hint">↑ / ↓ 定位变更 · Ctrl+A 全选</span>
      <button type="button" className="db-icon-button" aria-label="上一处变更" title="上一处变更（↑）" disabled={!navigation.total} onClick={() => move(-1)}><ArrowUp size={14} /></button>
      <button type="button" className="db-icon-button" aria-label="下一处变更" title="下一处变更（↓）" disabled={!navigation.total} onClick={() => move(1)}><ArrowDown size={14} /></button>
    </div>
    {note && <p className="db-info-note">{note}</p>}
    {!!issues.length && <div className="db-config-issues" role="alert"><strong>格式问题（{issues.length === 100 ? '前 100 项' : issues.length}），修正后才能发布</strong>{issues.map((issue, index) => <button type="button" className="db-text-button" key={index} onClick={() => locateIssue(issue)}>第 {issue.line} 行，第 {issue.column} 列 · {issue.message}</button>)}</div>}
    <div className={`db-nacos-diff-labels${editable ? ' is-editable' : ''}`}><span>{beforeLabel}</span><span>{afterLabel}</span></div>
    <div className="db-nacos-diff-wrap">
      <div ref={root} className="db-nacos-diff" aria-label={label} />
      <div ref={xbar} className="db-diff-xbar" hidden={xWidth <= 0} aria-hidden="true" data-testid="diff-xbar"><div className="db-diff-xbar-content" style={{ width: xWidth || undefined }} /></div>
    </div>
  </section>
}