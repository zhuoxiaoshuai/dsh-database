import {copyText} from './workspace/parts/feedback/clipboard.ts'
import React, { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownToLine, Check, ChevronDown, ChevronUp, Download, WrapText } from 'lucide-react'
import { formatPreview, isBinaryPlaceholder } from '../shared/cell-value.ts'
import { useDragResize } from './workspace/parts/hooks/use-drag-resize.ts'
import { formatValue } from './workspace/parts/formatted-cell-value.ts'
import { JsonStructure } from './workspace/parts/json-tree.tsx'
import { parseJsonStructure } from './workspace/parts/json-structure.ts'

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
  const searchRef = useRef<HTMLInputElement>(null)
  /** 编辑态查找到第几处：正文里没有可用的高亮层，用 textarea 选区逐处跳转。 */
  const hitCursor = useRef(0)
  const [draft, setDraft] = useState(value ?? '')
  // 默认「原文」：JSON/XML 是显式切换项，首屏不再先做一次格式化。
  const [kind, setKind] = useState('raw')
  // 结构化视图与原文视图互斥；切到另一个单元格时回到原文。
  const [structure, setStructure] = useState(false)
  const [search, setSearch] = useState('')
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
    setSearch('')
    setStructure(false)
    hitCursor.current = 0
  }
  useImperativeHandle(ref, () => ({
    focusEditor() { editorRef.current?.focus() },
  }))
  // 非编辑态 Esc 收起详情；焦点在输入类控件（行内单元格编辑器、搜索框、正文编辑器）时不抢 Esc。
  useEffect(() => {
    if (!expanded) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      onExpandedChange(false)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [expanded, onExpandedChange])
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
  // 搜索以「当前正文」为准：只读看格式化后的正文，编辑态直接看草稿（不再禁用查找）。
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
  /** 编辑态跳转：搜索框里回车定位下一处命中（textarea 里没有可高亮的 DOM，只能用选区）。 */
  const jumpToMatch = (): void => {
    const editor = editorRef.current
    if (!editor || !matches.length) return
    const index = hitCursor.current % matches.length
    hitCursor.current = index + 1
    editor.focus()
    editor.setSelectionRange(matches[index], matches[index] + search.length)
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
  return <div className="db-cell-detail-viewer" style={{ height: Math.min(height, maxHeight) }} aria-label="字段详情">
    <div className="db-cell-detail-resizer" role="separator" aria-orientation="horizontal" aria-label="调整字段详情高度" onPointerDown={event => { dragOrigin.current = height; onResizeStart?.(); onResize(event) }} />
    {copyFeedback&&<span role="status" className="db-muted">{copyFeedback}</span>}
    <header className="db-cell-detail-head">
      <button type="button" className="db-cell-detail-toggle" aria-label="收起字段详情" onClick={() => onExpandedChange(false)}><ChevronDown size={14} /></button>
      <strong>{column || '单元格'}</strong>
      <div className="db-cell-detail-actions">
        {/* 搜索框与视图/动作同组靠右：左侧只留「列名」，行首不再被一个输入框切断。 */}
        <input
          ref={searchRef}
          className="db-cell-detail-search"
          aria-label="字段详情内搜索"
          value={search}
          disabled={structured}
          placeholder={structured ? '结构化视图不支持查找' : '搜索内容'}
          title={canEdit ? '回车定位到下一处命中' : undefined}
          onChange={event => { hitCursor.current = 0; setSearch(event.target.value) }}
          onKeyDown={event => { if (event.key === 'Enter' && canEdit) { event.preventDefault(); jumpToMatch() } }}
        />
        {search && !structured && <span className="db-cell-detail-search-status" role="status" aria-live="polite">{searchStatus}</span>}
        {structureValue !== undefined && <button type="button" aria-pressed={structured} title={structured ? '回到原文视图' : '以可折叠结构查看 JSON'} onClick={() => { setSearch(''); setStructure(current => !current) }}>{structured ? '还原' : '结构化'}</button>}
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
        {/* 提交入口与其它动作同档图标：文字按钮在 9 个控件的行里太抢，功能不变。 */}
        {canEdit && <button
          type="button"
          className="db-cell-detail-icon db-cell-detail-apply"
          aria-label="应用到单元格"
          title="应用到单元格：把这里的修改写回当前格"
          onClick={apply}
        ><Check size={14} aria-hidden="true" /></button>}
      </div>
    </header>
    {canEdit ? <textarea ref={editorRef} className="db-cell-detail-editor" aria-label={`编辑 ${column || '单元格'}`} value={draft} onChange={e => setDraft(e.target.value)} spellCheck={false} />
      : structured ? <JsonStructure value={structureValue} />
        : <pre ref={bodyRef} className={`db-cell-detail${isNull || value === '' ? ' db-null' : ''}`} style={{ whiteSpace: wrap ? 'pre-wrap' : 'pre' }} tabIndex={scrollLoad ? 0 : undefined} onScroll={onBodyScroll}>{bodyText}{scrollLoad && <span className="db-cell-detail-load" role="status" aria-live="polite">{scrollLoad.loading && <span className="db-spinner" aria-hidden="true" />}{scrollLoad.status}</span>}</pre>}
    {extra}
  </div>
})
