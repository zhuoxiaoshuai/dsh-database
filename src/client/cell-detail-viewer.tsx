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
  // 查找只保留结果网格左下角入口（2026-12-17 裁决）：单元格详情内不再重复一套查找/替换。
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
  }
  useImperativeHandle(ref, () => ({
    focusEditor() { editorRef.current?.focus() },
  }))
  // 非编辑态 Esc 收起详情；焦点在输入类控件（行内单元格编辑器、搜索框、正文编辑器）时不抢 Esc。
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
      {/* 主操作紧跟列名（2026-12-12 裁决）：结构化 → 格式 → 换行 → 复制 → 应用到单元格。查找只在结果网格左下角保留一处（2026-12-17）。 */}
      <div className="db-cell-detail-actions">
        {structureValue !== undefined && <button type="button" aria-pressed={structured} title={structured ? '回到原文视图' : '以可折叠结构查看 JSON'} onClick={() => setStructure(current => !current)}>{structured ? '还原' : '结构化'}</button>}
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
        {canEdit && <button
          type="button"
          className="db-cell-detail-icon db-cell-detail-apply"
          aria-label="应用到单元格"
          title="应用到单元格：把这里的修改写回当前格"
          onClick={apply}
        ><Check size={14} aria-hidden="true" /></button>}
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
    </header>
    {canEdit ? <textarea ref={editorRef} className="db-cell-detail-editor" aria-label={`编辑 ${column || '单元格'}`} value={draft} onChange={e => setDraft(e.target.value)} spellCheck={false} />
      : structured ? <JsonStructure value={structureValue} />
        : <pre ref={bodyRef} className={`db-cell-detail${isNull || value === '' ? ' db-null' : ''}`} style={{ whiteSpace: wrap ? 'pre-wrap' : 'pre' }} tabIndex={scrollLoad ? 0 : undefined} onScroll={onBodyScroll}>{bodyText}{scrollLoad && <span className="db-cell-detail-load" role="status" aria-live="polite">{scrollLoad.loading && <span className="db-spinner" aria-hidden="true" />}{scrollLoad.status}</span>}</pre>}
    {extra}
  </div>
})
