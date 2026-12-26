import {copyText} from './workspace/parts/feedback/clipboard.ts'
import React, { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownToLine, Check, ChevronDown, ChevronUp, Download, Replace, Search, WrapText, X } from 'lucide-react'
import { formatPreview, isBinaryPlaceholder } from '../shared/cell-value.ts'
import { useDragResize } from './workspace/parts/hooks/use-drag-resize.ts'
import { formatValue } from './workspace/parts/formatted-cell-value.ts'
import { JsonStructure } from './workspace/parts/json-tree.tsx'
import { parseJsonStructure } from './workspace/parts/json-structure.ts'
import { assistNativeInputKeyDown } from './workspace/parts/controls/native-input-assist.ts'
import { textareaTabEdit } from './workspace/parts/controls/textarea-tab.ts'
import { textareaDeleteLineEdit, textareaDuplicateEdit, textareaMoveLineEdit, textareaToggleCommentEdit, type TextareaDevEdit } from './workspace/parts/controls/textarea-dev-edit.ts'
import { searchShortcutCommand, selectedTextForSearch } from './workspace/parts/controls/search-selection.ts'

export type CellDetailViewerHandle = { focusEditor(): void }

/** 距底部 24px 内即预取下一批；滚轮与键盘 PageDown 走同一条滚动事件。 */
const SCROLL_LOAD_THRESHOLD = 24
/** 搜索高亮上限：再多命中对定位没有帮助，还会拖慢大文本的 Range 构建。 */
const SEARCH_HIGHLIGHT_LIMIT = 500
const SEARCH_HIGHLIGHT = 'db-detail-search'
const SEARCH_HIGHLIGHT_CURRENT = 'db-detail-search-current'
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
  const pendingSelection = useRef<[number, number] | null>(null)
  const bodyRef = useRef<HTMLPreElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const pointerFocusRef = useRef(false)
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
  const [locateTick, setLocateTick] = useState(0)
  const findRef = useRef<HTMLInputElement>(null)
  const replaceRef = useRef<HTMLInputElement>(null)
  const findBtnRef = useRef<HTMLButtonElement>(null)
  const mirrorRef = useRef<HTMLDivElement>(null)
  const pendingFindSelect = useRef(false)
  const findOpenRef = useRef(findOpen)
  const searchRef = useRef(search)
  const replaceOpenRef = useRef(replaceOpen)
  findOpenRef.current = findOpen
  searchRef.current = search
  replaceOpenRef.current = replaceOpen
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
    setLocateTick(0)
    pendingFindSelect.current = false
  }
  useImperativeHandle(ref, () => ({
    focusEditor() { editorRef.current?.focus() },
  }))
  // 自定义编辑（Tab 缩进、复制/移动/删除行、注释）后恢复选区：受控 textarea 的 DOM 值更新晚于 setDraft，必须等本次渲染落地再设置光标。
  useLayoutEffect(() => {
    const selection = pendingSelection.current
    if (!selection) return
    pendingSelection.current = null
    const editor = editorRef.current
    if (!editor) return
    editor.focus()
    editor.setSelectionRange(selection[0], selection[1])
  }, [draft])
  const applyTextareaEdit = (edit: TextareaDevEdit | null): boolean => {
    if (!edit) return false
    if (edit.value !== draft) {
      pendingSelection.current = [edit.selectionStart, edit.selectionEnd]
      setDraft(edit.value)
    } else if (editorRef.current) {
      editorRef.current.setSelectionRange(edit.selectionStart, edit.selectionEnd)
    }
    return true
  }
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
  // 字段详情内的 Ctrl+F / Ctrl+R 归详情自己的查找替换；选中文本直接带入查找框，Ctrl+R 同时展开替换行；网格查找在 useFindShortcut 里避开详情区域。
  useEffect(() => {
    if (!expanded) return
    const onKey = (event: KeyboardEvent): void => {
      const command = searchShortcutCommand(event)
      if (!command) return
      const root = rootRef.current
      if (!root) return
      const active = document.activeElement
      const popover = root.querySelector('.db-cell-find-popover')
      const activeInPopover = active instanceof Node && !!popover?.contains(active)
      const selected = activeInPopover ? '' : selectedTextForSearch(root, '.db-cell-find-popover')
      const inside = (active instanceof Node && root.contains(active)) || root.matches(':hover') || !!selected
      if (!inside) return
      if (structure) return
      event.preventDefault()
      event.stopPropagation()
      const wasOpen = findOpenRef.current
      if (selected) {
        setHitPosition(null)
        if (wasOpen && selected !== searchRef.current) {
          pendingFindSelect.current = true
          setSearch(selected)
        } else if (!wasOpen) {
          setSearch(selected)
        } else {
          findRef.current?.focus()
          findRef.current?.select()
        }
      } else if (command === 'find' && wasOpen) {
        findRef.current?.focus()
        findRef.current?.select()
      }
      setFindOpen(true)
      if (command === 'replace') {
        setReplaceOpen(true)
        if (wasOpen && replaceOpenRef.current) {
          replaceRef.current?.focus()
          replaceRef.current?.select()
        }
      } else if (!wasOpen) {
        setReplaceOpen(false)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [expanded, structure])
  // 字段详情内的 Ctrl+A 只全选当前详情正文（编辑态全选草稿，只读态全选正文），不扩成整页全选。
  useEffect(() => {
    if (!expanded) {
      pointerFocusRef.current = false
      return
    }
    // 只读正文 <pre> 点击后焦点停在 body；记录最近一次指针是否落在详情内，避免 Ctrl+A 退化成整页全选。
    const onPointerDown = (event: PointerEvent): void => {
      const root = rootRef.current
      pointerFocusRef.current = !!root && event.target instanceof Node && root.contains(event.target)
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => window.removeEventListener('pointerdown', onPointerDown, true)
  }, [expanded])
  useEffect(() => {
    if (!expanded) return
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'a') return
      const root = rootRef.current
      if (!root) return
      const active = document.activeElement
      const inside = (active instanceof Node && root.contains(active)) || pointerFocusRef.current || root.matches(':hover')
      if (!inside) return
      // 查找/替换输入框里的 Ctrl+A 归输入框自己，避免抢成正文全选。
      if (active instanceof HTMLInputElement && active.closest('.db-cell-find-popover')) return
      if (structure) return
      event.preventDefault()
      event.stopPropagation()
      if (canEdit) {
        const editor = editorRef.current
        if (!editor) return
        editor.focus()
        editor.select()
        return
      }
      const body = bodyRef.current
      if (!body) return
      const range = document.createRange()
      range.selectNodeContents(body)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [expanded, canEdit, structure])
  useLayoutEffect(() => {
    if (!findOpen) return
    findRef.current?.focus()
    findRef.current?.select()
  }, [findOpen])
  useLayoutEffect(() => {
    if (!findOpen || !pendingFindSelect.current) return
    pendingFindSelect.current = false
    findRef.current?.focus()
    findRef.current?.select()
  }, [findOpen, search])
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
  const activeIndex = matches.length ? Math.min(hitPosition ?? 0, matches.length - 1) : -1
  const shownPosition = activeIndex >= 0 ? activeIndex + 1 : 0
  /** 把命中文本滚进可视区：上方超出贴顶留 8px，下方超出贴底留 8px。 */
  const revealRange = (node: HTMLElement, range: Range): void => {
    const box = node.getBoundingClientRect(), hit = range.getBoundingClientRect()
    const top = box.top + 8, bottom = box.bottom - 8
    if (hit.top < top) node.scrollTop += hit.top - top
    else if (hit.bottom > bottom) node.scrollTop += hit.bottom - bottom
  }
  const syncMirror = (): void => {
    const editor = editorRef.current, mirror = mirrorRef.current
    if (!editor || !mirror) return
    const width = `${editor.clientWidth}px`
    if (mirror.style.width !== width) mirror.style.width = width
    const inner = mirror.firstElementChild as HTMLElement | null
    if (inner) inner.style.transform = `translate(${-editor.scrollLeft}px, ${-editor.scrollTop}px)`
  }
  /** 上一处/下一处共用一条路径：编辑态换 textarea 选区，两种模式都由定位 effect 滚动到当前命中。 */
  const stepMatch = (delta: number): void => {
    if (!matches.length) return
    const index = hitPosition == null
      ? (delta > 0 ? 0 : matches.length - 1)
      : (hitPosition + delta + matches.length) % matches.length
    setHitPosition(index)
    setLocateTick(value => value + 1)
    if (canEdit) {
      const editor = editorRef.current
      if (!editor) return
      editor.focus()
      editor.setSelectionRange(matches[index], matches[index] + search.length)
    }
  }
  // 替换：只读值不可改（浮层里输入与按钮同步禁用）；编辑态只改草稿，仍由 ✓ 写回单元格。
  const replaceOne = (): void => {
    if (!canEdit || !search || !matches.length) return
    const at = activeIndex >= 0 ? matches[activeIndex] : matches[0]
    const next = draft.slice(0, at) + replaceWith + draft.slice(at + search.length)
    setDraft(next)
    setHitPosition(null)
    setLocateTick(value => value + 1)
  }
  const replaceAll = (): void => {
    if (!canEdit || !search || !matches.length) return
    setDraft(draft.split(search).join(replaceWith))
    setHitPosition(null)
    setLocateTick(value => value + 1)
  }
  // 搜索未命中：逐批续读直到命中或全部取完；到达预览上限后 done 生效，不会死循环。
  useLayoutEffect(() => {
    if (!searchLoading || scrollLoad?.loading) return
    scrollLoad?.onReachEnd()
  }, [searchLoading, scrollLoad?.loading, bodyText])
  // 只读态命中用 CSS Custom Highlight 标注：全部命中一层、当前命中单独一层；不拆分文本节点，大文本也不拖慢渲染。
  useLayoutEffect(() => {
    const node = bodyRef.current
    // Custom Highlight：注册表挂在 CSS.highlights，构造函数是全局 Highlight（不在 CSS 命名空间下）。
    const api = globalThis as unknown as { CSS?: { highlights?: HighlightRegistryLike }; Highlight?: HighlightCtorLike }
    const clear = (): void => {
      api.CSS?.highlights?.delete(SEARCH_HIGHLIGHT)
      api.CSS?.highlights?.delete(SEARCH_HIGHLIGHT_CURRENT)
    }
    if (!expanded || canEdit || structured || !node || !api.CSS?.highlights || !api.Highlight) return clear()
    const textNode = Array.from(node.childNodes).find(child => child.nodeType === Node.TEXT_NODE)
    if (!search || !matches.length || !textNode) return clear()
    const ranges = matches.map(start => {
      const range = document.createRange()
      range.setStart(textNode, start)
      range.setEnd(textNode, start + search.length)
      return range
    })
    api.CSS.highlights.set(SEARCH_HIGHLIGHT, new api.Highlight(...ranges))
    const current = ranges[Math.max(0, activeIndex)]
    api.CSS.highlights.set(SEARCH_HIGHLIGHT_CURRENT, new api.Highlight(current))
    revealRange(node, current)
    return clear
  }, [bodyText, search, expanded, canEdit, structured, activeIndex, matches, locateTick])
  // 编辑态：textarea 内容不受 ::highlight 作用，用镜像层同步文字排版渲染命中底色；滚动时同步偏移。
  useLayoutEffect(() => {
    if (!expanded || !canEdit || !search) return
    syncMirror()
  }, [expanded, canEdit, search, draft])
  // 编辑态定位:镜像层里的当前命中符号与 textarea 排版一致，按其位置调整 textarea.scrollTop。
  useLayoutEffect(() => {
    if (!expanded || !canEdit || !search || activeIndex < 0) return
    const editor = editorRef.current, mirror = mirrorRef.current
    if (!editor || !mirror) return
    syncMirror()
    const mark = mirror.querySelector<HTMLElement>(`mark[data-match-index="${activeIndex}"]`)
    if (!mark) return
    const mr = mark.getBoundingClientRect(), er = editor.getBoundingClientRect()
    const top = er.top + 8, bottom = er.bottom - 8
    if (mr.top < top) editor.scrollTop = Math.max(0, editor.scrollTop + mr.top - top)
    else if (mr.bottom > bottom) editor.scrollTop = Math.max(0, editor.scrollTop + mr.bottom - bottom)
    syncMirror()
  }, [expanded, canEdit, search, activeIndex, matches, locateTick])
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
        {structureValue !== undefined && <button type="button" aria-pressed={structured} onClick={() => { setSearch(''); setHitPosition(null); setFindOpen(false); setReplaceOpen(false); setStructure(current => !current) }}>{structured ? '还原' : '结构化'}</button>}
        <select
          aria-label="字段详情格式"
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
          onClick={() => setWrap(value => !value)}
        ><WrapText size={14} aria-hidden="true" /></button>}
        <button type="button" onClick={() => void copy()}>{incomplete?'复制预览':'复制'}</button>
        {canEdit && <button
          type="button"
          className="db-cell-detail-icon db-cell-detail-apply"
          aria-label="应用到单元格"
          onClick={apply}
        ><Check size={14} aria-hidden="true" /></button>}
        <button
          ref={findBtnRef}
          type="button"
          className="db-cell-detail-icon"
          aria-pressed={findOpen}
          aria-expanded={findOpen}
          aria-label="查找替换"
          title="查找与替换"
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
        {onDownload && <button type="button" className="db-cell-detail-icon" aria-label="下载完整值" disabled={downloadDisabled} onClick={onDownload}><Download size={14} /></button>}
        {scrollLoad && <button
          type="button"
          className="db-cell-detail-bottom"
          aria-label="到底部"
          disabled={scrollLoad.loading || !scrollLoad.canLoad}
          onClick={() => { setJumpBottom(true); scrollLoad.onLoadAll() }}
        >
          {scrollLoad.loading ? <span className="db-spinner" aria-hidden="true" /> : <ArrowDownToLine size={13} aria-hidden="true" />}
          <span>到底部</span>
        </button>}
      </div>}
    </header>
    {/* 详情查找条：停靠在详情头部下方、正文上方，独占一行占位，正文整体让位不遮挡。 */}
    {findOpen && <div className="db-cell-find-popover" role="dialog" aria-label="查找替换">
      <div className="db-cell-find-row">
        <span className="db-cell-find-field">
          <Search size={12} aria-hidden="true" />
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
          {search && <button type="button" className="db-cell-find-clear" aria-label="清除查找内容" title="清除" onClick={() => { setHitPosition(null); setSearch(''); findRef.current?.focus() }}><X size={10} aria-hidden="true" /></button>}
        </span>
        <button type="button" className="db-cell-find-btn" aria-label="上一处" title="上一处" disabled={!matches.length} onClick={() => stepMatch(-1)}><ChevronUp size={12} aria-hidden="true" /></button>
        <button type="button" className="db-cell-find-btn" aria-label="下一处" title="下一处" disabled={!matches.length} onClick={() => stepMatch(1)}><ChevronDown size={12} aria-hidden="true" /></button>
        <button type="button" className="db-cell-find-btn db-cell-find-toggle" aria-label={replaceOpen ? '收起替换' : '展开替换'} aria-expanded={replaceOpen} aria-pressed={replaceOpen} title={replaceOpen ? '收起替换' : '替换'} onClick={() => setReplaceOpen(open => !open)}>
          <Replace size={12} aria-hidden="true" /><span>替换</span>
        </button>
        <button type="button" className="db-cell-find-btn db-cell-find-close" aria-label="关闭查找" title="关闭查找" onClick={() => setFindOpen(false)}><X size={12} aria-hidden="true" /></button>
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
    {canEdit ? <div className="db-cell-detail-editor-wrap">
      {search && matches.length > 0 && <div ref={mirrorRef} className="db-cell-detail-editor-mirror" aria-hidden="true"><div>
        {(() => {
          const parts: React.ReactNode[] = []
          let cursor = 0
          matches.forEach((at, index) => {
            if (at > cursor) parts.push(draft.slice(cursor, at))
            parts.push(<mark key={index} data-match-index={index} className={index === activeIndex ? 'is-current' : undefined}>{draft.slice(at, at + search.length)}</mark>)
            cursor = at + search.length
          })
          if (cursor < draft.length) parts.push(draft.slice(cursor))
          return parts
        })()}
      </div></div>}
      <textarea ref={editorRef} className="db-cell-detail-editor" aria-label={`编辑 ${column || '单元格'}`} value={draft} onChange={e => setDraft(e.target.value)} onScroll={syncMirror} onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          const target = event.currentTarget
          const start = target.selectionStart ?? draft.length
          const end = target.selectionEnd ?? draft.length
          const mod = event.ctrlKey || event.metaKey
          if (event.key === 'Tab' && !mod && !event.altKey) {
            event.preventDefault()
            event.stopPropagation()
            applyTextareaEdit(textareaTabEdit(draft, start, end, event.shiftKey))
            return
          }
          if (mod && !event.altKey) {
            const key = event.key.toLowerCase()
            if (key === 'a' && !event.shiftKey) {
              event.preventDefault()
              event.stopPropagation()
              target.select()
              return
            }
            if (key === 'd' && !event.shiftKey) {
              event.preventDefault()
              event.stopPropagation()
              applyTextareaEdit(textareaDuplicateEdit(draft, start, end))
              return
            }
            if ((key === '/' || event.code === 'Slash') && !event.shiftKey) {
              event.preventDefault()
              event.stopPropagation()
              applyTextareaEdit(textareaToggleCommentEdit(draft, start, end))
              return
            }
            if (key === 'k' && event.shiftKey) {
              event.preventDefault()
              event.stopPropagation()
              applyTextareaEdit(textareaDeleteLineEdit(draft, start, end))
              return
            }
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              event.stopPropagation()
              apply()
              return
            }
          }
          if (event.altKey && !mod && !event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault()
            event.stopPropagation()
            applyTextareaEdit(textareaMoveLineEdit(draft, start, end, event.key === 'ArrowUp' ? -1 : 1))
            return
          }
          if (assistNativeInputKeyDown(event, draft, setDraft)) return
          if (findOpen && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setFindOpen(false) }
        }} spellCheck={false} />
    </div>
      : structured ? <JsonStructure value={structureValue} />
        : <pre ref={bodyRef} className={`db-cell-detail${isNull || value === '' ? ' db-null' : ''}`} style={{ whiteSpace: wrap ? 'pre-wrap' : 'pre' }} tabIndex={scrollLoad ? 0 : undefined} onScroll={onBodyScroll}>{bodyText}{scrollLoad && <span className="db-cell-detail-load" role="status" aria-live="polite">{scrollLoad.loading && <span className="db-spinner" aria-hidden="true" />}{scrollLoad.status}</span>}</pre>}
    {extra}
  </div>
})