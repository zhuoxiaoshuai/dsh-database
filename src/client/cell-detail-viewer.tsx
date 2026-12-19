import {copyText} from './workspace/parts/feedback/clipboard.ts'
import React, { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownToLine, Check, ChevronDown, ChevronUp, Download, Search, WrapText, X } from 'lucide-react'
import { formatPreview, isBinaryPlaceholder } from '../shared/cell-value.ts'
import { useDragResize } from './workspace/parts/hooks/use-drag-resize.ts'
import { formatValue } from './workspace/parts/formatted-cell-value.ts'
import { JsonStructure } from './workspace/parts/json-tree.tsx'
import { parseJsonStructure } from './workspace/parts/json-structure.ts'
import { assistNativeInputKeyDown } from './workspace/parts/controls/native-input-assist.ts'

export type CellDetailViewerHandle = { focusEditor(): void }

/** 距底部 24px 内即预取下一批；滚轮与键盘 PageDown 走同一条滚动事件。 */
const SCROLL_LOAD_THRESHOLD = 24
/** 搜索高亮上限：再多命中对定位没有帮助，还会拖慢大文本的 Range 构建。 */
const SEARCH_HIGHLIGHT_LIMIT = 500
const SEARCH_HIGHLIGHT = 'db-detail-search'
type HighlightRegistryLike = { set(name: string, highlight: unknown): void; delete(name: string): void }
type HighlightCtorLike = new (...ranges: Range[]) => unknown

export const CellDetailViewer = forwardRef<CellDetailViewerHandle, {
  incomplete?: boolean
  extra?: React.ReactNode
  column?: string
  /** 单元格所属结果与坐标的变化标识；用于阻止草稿跨单元格复用。 */
  resetKey?: string
  value: string | null | undefined
  /** 续读后的全文：存在时以它为正文与格式化的输入。 */
  text?: string
  /** 滚动加载：正文滚到底自动续读，底部只留一行轻量状态；「到底部」是额外的整段加载入口。 */
  scrollLoad?: {
    loading: boolean
    /** 正在执行「到底部」的连续加载：按钮显示旋转态。 */
    loadingAll: boolean
    done: boolean
    canLoad: boolean
    status: string
    onReachEnd(): void
    onLoadAll(): void
  }
  onDownload?(): void
  downloadDisabled?: boolean
  editable?: boolean
  binary?: boolean
  onApply?(value: string | null): void
  expanded: boolean
  height: number
  maxHeight: number
  onExpandedChange(expanded: boolean): void
  onHeightChange(height: number): void
  onResizeStart?(): void
}>(function CellDetailViewer({
  incomplete, extra, column, resetKey, value, text, scrollLoad, onDownload, downloadDisabled, editable, binary: binaryFlag, onApply, expanded, height, maxHeight, onExpandedChange, onHeightChange, onResizeStart,
}, ref) {
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const bodyRef = useRef<HTMLPreElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState(value ?? '')
  // 默认「原文」：JSON/XML 是显式切换项，首屏不再先做一次格式化。
  const [kind, setKind] = useState('raw')
  // 结构化视图与原文视图互斥；切到另一个单元格时回到原文。
  const [structure, setStructure] = useState(false)
  // 字段详情自己的查找/替换浮层：默认只展开查找行，替换行由行尾箭头按需展开，避免一开面板就压住正文。
  const [search, setSearch] = useState('')
  const [findOpen, setFindOpen] = useState(false)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [replaceWith, setReplaceWith] = useState('')
  const [hitPosition, setHitPosition] = useState<number | null>(null)
  const findRef = useRef<HTMLInputElement>(null)
  const replaceRef = useRef<HTMLInputElement>(null)
  // 默认不折行：单元格里看到的是一行，详情里先给同样的「一行 + 横向滚动」，需要时再点换行。
  const [wrap, setWrap] = useState(false)
  const [copyFeedback,setCopyFeedback]=useState('')
  // 「到底部」点击后置位：等连续加载收尾再滚到正文末尾，加载过程不抢滚动位置。
  const [jumpBottom,setJumpBottom]=useState(false)
  const binary = binaryFlag ?? isBinaryPlaceholder(value ?? null)
  const isNull = value === null
  const canEdit = !!editable && !binary && !isNull
  const draftOwner = useRef({ value, column, resetKey })
  if (draftOwner.current.value !== value || draftOwner.current.column !== column || draftOwner.current.resetKey !== resetKey) {
    draftOwner.current = { value, column, resetKey }
    setDraft(value ?? '')
    setStructure(false)
    setSearch('')
    setReplaceWith('')
    setFindOpen(false)
    setReplaceOpen(false)
    setHitPosition(null)
  }
  useImperativeHandle(ref, () => ({
    focusEditor() { editorRef.current?.focus() },
  }))
  // 非编辑态 Esc 收起详情；焦点在输入类控件（行内单元格编辑器、搜索框、正文编辑器）时不抢 Esc。
  // 焦点在查找浮层的按钮上时，Esc 只收查找浮层，不收起整块详情。
  // Esc 是宿主也在用的键：焦点与指针都不在详情里时不能替用户收起插件面板。
  useEffect(() => {
    if (!expanded) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      const root = rootRef.current
      if (!root) return
      const inside = (!!target && root.contains(target)) || root.matches(':hover')
      if (!inside) return
      if (findOpen && target?.closest('.db-cell-find-popover')) {
        event.preventDefault()
        event.stopPropagation()
        setFindOpen(false)
        return
      }
      onExpandedChange(false)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [expanded, onExpandedChange, findOpen])
  // 字段详情内的 Ctrl+F 归详情自己的查找替换；网格查找已在 useFindShortcut 里避开详情区域。
  useEffect(() => {
    if (!expanded) return
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f') return
      const root = rootRef.current
      if (!root) return
      const active = document.activeElement
      const inside = (active instanceof Node && root.contains(active)) || root.matches(':hover')
      if (!inside) return
      if (structure) return
      event.preventDefault()
      event.stopPropagation()
      setFindOpen(true)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [expanded, structure])
  useLayoutEffect(() => {
    if (!findOpen) return
    findRef.current?.focus()
    findRef.current?.select()
  }, [findOpen])
  useLayoutEffect(() => {
    if (!findOpen || !replaceOpen) return
    replaceRef.current?.focus()
    replaceRef.current?.select()
  }, [findOpen, replaceOpen])
  const copy = async () => {
    const text = isNull ? 'NULL' : value === '' ? '' : (value ?? '')
    setCopyFeedback(await copyText(text)?'已复制':'复制失败，请选中文字复制')
  }
  const apply = () => {
    if (!canEdit || draftOwner.current.value !== value || draftOwner.current.column !== column || draftOwner.current.resetKey !== resetKey) return
    onApply?.(draft)
  }
  const dragOrigin = useRef(height)
  const onResize = useDragResize((start, current) => {
    onHeightChange(Math.round(dragOrigin.current + start.clientY - current.clientY))
  })
  const raw = isNull ? 'NULL' : value === '' ? '""' : (value ?? '')
  // 全文（续读）优先作为格式化输入：切换 JSON/XML 必须对正文生效，不能因为续读内容存在就退回原文。
  const source = text ?? raw
  const displayed = useMemo(() => binary || isNull ? raw : formatValue(source, kind), [binary, isNull, raw, source, kind])
  // 结构化只对只读的 JSON 对象/数组开放；续读全文可用时以全文为准，避免拿截断预览去解析。
  const structureValue = useMemo(
    () => canEdit || binary || isNull ? undefined : parseJsonStructure(text ?? value ?? ''),
    [canEdit, binary, isNull, text, value],
  )
  const structured = structure && structureValue !== undefined
  const bodyText = displayed
  // 搜索以「当前正文」为准：只读看格式化后的正文，编辑态直接看草稿。
  const searchText = canEdit ? draft : bodyText
  const matches = useMemo(() => {
    if (!search) return [] as number[]
    const positions: number[] = []
    for (let at = searchText.indexOf(search); at >= 0 && positions.length < SEARCH_HIGHLIGHT_LIMIT; at = searchText.indexOf(search, at + search.length)) positions.push(at)
    return positions
  }, [searchText, search])
  const searchLoading = !!search && !canEdit && matches.length === 0 && !!scrollLoad && !scrollLoad.done && scrollLoad.canLoad
  const searchStatus = matches.length
    ? `找到 ${matches.length}${matches.length >= SEARCH_HIGHLIGHT_LIMIT ? '+' : ''} 处`
    : searchLoading || scrollLoad?.loading ? '正在加载全文以搜索…' : '未找到'
  const shownPosition = matches.length ? Math.min(hitPosition ?? 0, matches.length - 1) + 1 : 0
  /** 只读态跳转：把指定命中滚进可视区（正文没有可编辑光标，只能滚动定位）。 */
  const revealMatch = (index: number): void => {
    const node = bodyRef.current
    const textNode = node && Array.from(node.childNodes).find(child => child.nodeType === Node.TEXT_NODE) as Text | undefined
    if (!node || !textNode) return
    const range = document.createRange()
    range.setStart(textNode, matches[index])
    range.setEnd(textNode, matches[index] + search.length)
    const box = node.getBoundingClientRect(), hit = range.getBoundingClientRect()
    if (hit.top < box.top || hit.bottom > box.bottom) node.scrollTop += hit.top - box.top - 8
  }
  /** 上一处/下一处共用一条路径：编辑态换 textarea 选区，只读态滚动定位。 */
  const stepMatch = (delta: number): void => {
    if (!matches.length) return
    const index = hitPosition == null
      ? (delta > 0 ? 0 : matches.length - 1)
      : (hitPosition + delta + matches.length) % matches.length
    setHitPosition(index)
    if (canEdit) {
      const editor = editorRef.current
      if (!editor) return
      editor.focus()
      editor.setSelectionRange(matches[index], matches[index] + search.length)
    } else revealMatch(index)
  }
  // 替换：只读值不可改（浮层里输入与按钮同步禁用）；编辑态只改草稿，仍由 ✓ 写回单元格。
  const replaceOne = (): void => {
    if (!canEdit || !search || !matches.length) return
    const start = editorRef.current?.selectionStart ?? 0
    const at = matches.find(position => position >= start) ?? matches[0]
    const next = draft.slice(0, at) + replaceWith + draft.slice(at + search.length)
    setDraft(next)
    setHitPosition(null)
    const caret = at + replaceWith.length
    requestAnimationFrame(() => { const editor = editorRef.current; if (editor) { editor.focus(); editor.setSelectionRange(caret, caret) } })
  }
  const replaceAll = (): void => {
    if (!canEdit || !search || !matches.length) return
    setDraft(draft.split(search).join(replaceWith))
    setHitPosition(null)
  }
  // 搜索未命中：逐批续读直到命中或全部取完；到达预览上限后 done 生效，不会死循环。
  useLayoutEffect(() => {
    if (!searchLoading || scrollLoad?.loading) return
    scrollLoad?.onReachEnd()
  }, [searchLoading, scrollLoad?.loading, bodyText])
  // 命中位置用 CSS Custom Highlight 标注：不拆分文本节点，大文本也不会拖慢渲染。
  useLayoutEffect(() => {
    const node = bodyRef.current
    // Custom Highlight：注册表挂在 CSS.highlights，构造函数是全局 Highlight（不在 CSS 命名空间下）。
    const api = globalThis as unknown as { CSS?: { highlights?: HighlightRegistryLike }; Highlight?: HighlightCtorLike }
    const clear = (): void => { api.CSS?.highlights?.delete(SEARCH_HIGHLIGHT) }
    if (!expanded || !node || !api.CSS?.highlights || !api.Highlight) return clear()
    const textNode = Array.from(node.childNodes).find(child => child.nodeType === Node.TEXT_NODE)
    if (!search || !matches.length || !textNode) return clear()
    const ranges = matches.map(start => {
      const range = document.createRange()
      range.setStart(textNode, start)
      range.setEnd(textNode, start + search.length)
      return range
    })
    api.CSS.highlights.set(SEARCH_HIGHLIGHT, new api.Highlight(...ranges))
    // 第一处命中不在可视区时才滚动，避免用户手动浏览时被拽回来。
    const box = node.getBoundingClientRect(), hit = ranges[0].getBoundingClientRect()
    if (hit.top < box.top || hit.bottom > box.bottom) node.scrollTop += hit.top - box.top - 8
    return clear
  }, [bodyText, search, expanded])
  // 「到底部」收尾后再滚到末尾：加载过程中不改变用户的滚动位置。
  useLayoutEffect(() => {
    if (!jumpBottom || scrollLoad?.loading) return
    setJumpBottom(false)
    const node = bodyRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [jumpBottom, scrollLoad?.loading, bodyText])
  const onBodyScroll = (event: React.UIEvent<HTMLPreElement>): void => {
    const node = event.currentTarget
    if (node.scrollTop + node.clientHeight >= node.scrollHeight - SCROLL_LOAD_THRESHOLD) scrollLoad?.onReachEnd()
  }
  // 首屏不足一屏时自动续读：没有滚动条也能继续加载，避免"加载不出来"的观感。
  useLayoutEffect(() => {
    const node = bodyRef.current
    if (!node || !scrollLoad?.canLoad || scrollLoad.loading || scrollLoad.done) return
    if (node.scrollHeight <= node.clientHeight + SCROLL_LOAD_THRESHOLD) scrollLoad.onReachEnd()
  }, [bodyText, scrollLoad?.canLoad, scrollLoad?.loading, scrollLoad?.done])
  // 未选中单元格（value 为 undefined）时整块不渲染：切换结果集清空选中后不会留下空面板。
  if (value === undefined) return null
  if (!expanded) return <button
    type="button"
    className="db-cell-preview-bar"
    aria-label="展开字段详情"
    onClick={() => onExpandedChange(true)}
  >
    <ChevronUp size={14} />
    <strong>{column || '字段详情'}</strong>
    <span>{formatPreview(value ?? null)}</span>
  </button>
  return <div ref={rootRef} className="db-cell-detail-viewer" style={{ height: Math.min(height, maxHeight) }} aria-label="字段详情">
    <div className="db-cell-detail-resizer" role="separator" aria-orientation="horizontal" aria-label="调整字段详情高度" onPointerDown={event => { dragOrigin.current = height; onResizeStart?.(); onResize(event) }} />
    {copyFeedback&&<span role="status" className="db-muted">{copyFeedback}</span>}
    <header className="db-cell-detail-head">
      <button type="button" className="db-cell-detail-toggle" aria-label="收起字段详情" onClick={() => onExpandedChange(false)}><ChevronDown size={14} /></button>
      <strong>{column || '单元格'}</strong>
      {/* 主操作紧跟列名（2026-12-12 裁决）：结构化 → 格式 → 换行 → 复制 → 应用到单元格 → 查找。 */}
      <div className="db-cell-detail-actions">
        {structureValue !== undefined && <button type="button" aria-pressed={structured} title={structured ? '回到原文视图' : '以可折叠结构查看 JSON'} onClick={() => { setSearch(''); setHitPosition(null); setFindOpen(false); setReplaceOpen(false); setStructure(current => !current) }}>{structured ? '还原' : '结构化'}</button>}
        <select
          aria-label="字段详情格式"
          title={canEdit ? '编辑态：把草稿格式化成所选视图，正文仍可编辑' : undefined}
          value={kind}
          disabled={structured}
          onChange={event => {
            const next = event.target.value
            // 编辑态选择 JSON/XML 是一次显式的「格式化草稿」：正文继续留在 textarea 里可编辑；
            // 只读态只切换展示，不改动单元格值。
            if (canEdit && next !== 'raw') setDraft(current => formatValue(current, next))
            setKind(next)
            setHitPosition(null)
          }}
        >
          <option value="raw">原文</option>
          <option value="json">JSON</option>
          <option value="xml">XML</option>
        </select>
        {!structured && <button
          type="button"
          className="db-cell-detail-icon"
          aria-pressed={wrap}
          aria-label={wrap ? '自动换行：已开启' : '自动换行：已关闭'}
          title={wrap ? '自动换行：长文本折行显示，点击关闭' : '自动换行：长文本单行显示、可横向滚动，点击开启'}
          onClick={() => setWrap(value => !value)}
        ><WrapText size={14} aria-hidden="true" /></button>}
        <button type="button" onClick={() => void copy()}>{incomplete?'复制预览':'复制'}</button>
        {canEdit && <button
          type="button"
          className="db-cell-detail-icon db-cell-detail-apply"
          aria-label="应用到单元格"
          title="应用到单元格：把这里的修改写回当前格"
          onClick={apply}
        ><Check size={14} aria-hidden="true" /></button>}
        <button
          type="button"
          className="db-cell-detail-icon"
          aria-pressed={findOpen}
          aria-expanded={findOpen}
          aria-label="查找替换"
          title="查找与替换（Ctrl+F）"
          disabled={structured}
          onClick={() => setFindOpen(open => {
            // 每次重开都从「只有查找行」开始，替换由行尾箭头按需展开。
            if (!open) setReplaceOpen(false)
            return !open
          })}
        ><Search size={14} aria-hidden="true" /></button>
      </div>
      {/* 辅助项靠右：下载完整值、连续续读到底部。 */}
      {(onDownload || scrollLoad) && <div className="db-cell-detail-aside">
        {onDownload && <button type="button" className="db-cell-detail-icon" aria-label="下载完整值" title="下载完整值" disabled={downloadDisabled} onClick={onDownload}><Download size={14} /></button>}
        {scrollLoad && <button
          type="button"
          className="db-cell-detail-bottom"
          aria-label="到底部"
          title={scrollLoad.done ? '已全部加载' : scrollLoad.loadingAll ? '正在加载全部内容' : '到底部：连续加载全部内容'}
          disabled={scrollLoad.loading || !scrollLoad.canLoad}
          onClick={() => { setJumpBottom(true); scrollLoad.onLoadAll() }}
        >
          {scrollLoad.loading ? <span className="db-spinner" aria-hidden="true" /> : <ArrowDownToLine size={13} aria-hidden="true" />}
          <span>到底部</span>
        </button>}
      </div>}
      {findOpen && <div className="db-cell-find-popover" role="dialog" aria-label="查找替换">
        <div className="db-cell-find-row">
          <span className="db-cell-find-field">
            <input
              ref={findRef}
              aria-label="查找内容"
              placeholder="查找"
              value={search}
              onChange={event => { setHitPosition(null); setSearch(event.target.value) }}
              onKeyDown={event => {
                if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); stepMatch(1) }
                else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setFindOpen(false) }
                else if (['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) event.stopPropagation()
              }}
            />
            <span className="db-cell-find-count" title={searchStatus} aria-live="polite">{search ? `${shownPosition}/${matches.length}` : '0/0'}</span>
            {/* 搜索图标放字段右端（2026-12-13 裁决）：左边让给输入内容。 */}
            <Search size={11} aria-hidden="true" />
          </span>
          <button type="button" className="db-cell-find-btn" aria-label="上一处" title="上一处" disabled={!matches.length} onClick={() => stepMatch(-1)}><ChevronUp size={12} aria-hidden="true" /></button>
          <button type="button" className="db-cell-find-btn" aria-label="下一处" title="下一处" disabled={!matches.length} onClick={() => stepMatch(1)}><ChevronDown size={12} aria-hidden="true" /></button>
          <button type="button" className="db-cell-find-btn" aria-label="关闭查找" title="关闭查找" onClick={() => setFindOpen(false)}><X size={12} aria-hidden="true" /></button>
          {/* 替换默认收起：行尾下箭头展开，避免一开浮层就压两行正文。 */}
          <button type="button" className="db-cell-find-btn db-cell-find-toggle" aria-label={replaceOpen ? '收起替换' : '展开替换'} aria-expanded={replaceOpen} title={replaceOpen ? '收起替换' : '替换'} onClick={() => setReplaceOpen(open => !open)}>
            <ChevronDown size={12} aria-hidden="true" style={{ transform: replaceOpen ? 'rotate(180deg)' : undefined }} />
          </button>
        </div>
        {replaceOpen && <div className="db-cell-find-row">
          <span className="db-cell-find-field">
            <input
              ref={replaceRef}
              aria-label="替换为"
              placeholder={canEdit ? '替换为' : '只读值不可替换'}
              value={replaceWith}
              disabled={!canEdit}
              onChange={event => setReplaceWith(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); replaceOne() }
                else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setFindOpen(false) }
                else if (['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) event.stopPropagation()
              }}
            />
          </span>
          <button type="button" className="db-cell-find-text" disabled={!canEdit || !search || !matches.length} title={canEdit ? '替换当前一处' : '只读值不可替换'} onClick={replaceOne}>替换</button>
          <button type="button" className="db-cell-find-text" disabled={!canEdit || !search || !matches.length} title={canEdit ? '替换全部命中' : '只读值不可替换'} onClick={replaceAll}>全部替换</button>
        </div>}
      </div>}
    </header>
    {canEdit ? <textarea ref={editorRef} className="db-cell-detail-editor" aria-label={`编辑 ${column || '单元格'}`} value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={event => { if (assistNativeInputKeyDown(event, draft, setDraft)) return; if (findOpen && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setFindOpen(false) } }} spellCheck={false} />
      : structured ? <JsonStructure value={structureValue} />
        : <pre ref={bodyRef} className={`db-cell-detail${isNull || value === '' ? ' db-null' : ''}`} style={{ whiteSpace: wrap ? 'pre-wrap' : 'pre' }} tabIndex={scrollLoad ? 0 : undefined} onScroll={onBodyScroll}>{bodyText}{scrollLoad && <span className="db-cell-detail-load" role="status" aria-live="polite">{scrollLoad.loading && <span className="db-spinner" aria-hidden="true" />}{scrollLoad.status}</span>}</pre>}
    {extra}
  </div>
})