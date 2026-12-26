import React from 'react'
import { ChevronDown, ChevronUp, Filter, Replace, Search, X } from 'lucide-react'
import { compensateSuppressedDelete } from '../text-input-delete.ts'
import type { SearchScope } from './match.ts'

export function GridSearchBar({
  query, index, total, scope, highlightAll, progressive, matchCase, fields,
  inputRef, replaceOpen, replaceWith, replaceInputRef, replaceAvailable,
  onQuery, onPrev, onNext, onClose,
  onReplaceOpenChange, onReplaceWithChange, onReplace, onReplaceAll,
  onScopeChange, onHighlightAllChange, onProgressiveChange, onMatchCaseChange,
}: {
  query: string
  index: number
  total: number
  scope: SearchScope
  highlightAll: boolean
  progressive: boolean
  matchCase: boolean
  /** 结果列名，供「查找字段」模式做输入即过滤的下拉候选。 */
  fields: readonly string[]
  inputRef: React.RefObject<HTMLInputElement>
  replaceOpen: boolean
  replaceWith: string
  replaceInputRef: React.RefObject<HTMLInputElement>
  /** 当前结果是否允许写回草稿（只读结果禁用替换入口）。 */
  replaceAvailable: boolean
  onQuery(value: string): void
  onPrev(): void
  onNext(): void
  /** 清空、关条并回焦网格（Esc / 关闭钮语义）。 */
  onClose(): void
  onReplaceOpenChange(open: boolean): void
  onReplaceWithChange(value: string): void
  onReplace(): void
  onReplaceAll(): void
  onScopeChange(value: SearchScope): void
  onHighlightAllChange(value: boolean): void
  onProgressiveChange(value: boolean): void
  onMatchCaseChange(value: boolean): void
}): React.ReactElement {
  const shown = query.trim() ? (total ? `${index + 1}/${total}` : '0/0') : ''
  const replaceDisabled = !replaceAvailable || !query.trim() || total === 0
  const replaceTitle = !query.trim() ? '请先输入查找内容' : total === 0 ? '没有匹配项' : !replaceAvailable ? '当前结果不可编辑' : '替换匹配格中的内容'
  const instanceId = React.useId()
  const scopeName = `db-grid-search-scope-${instanceId}`
  // 防御式兜底：未找到上游拦截退格的证据；只有上游真 preventDefault 时才由产品补删。
  const caretAfterEdit = React.useRef<number | null>(null)
  React.useEffect(() => {
    const input = inputRef.current
    const caret = caretAfterEdit.current
    if (!input || caret == null) return
    caretAfterEdit.current = null
    input.setSelectionRange(caret, caret)
  }, [query])
  const [menuOpen, setMenuOpen] = React.useState(false)
  const scopeRef = React.useRef<HTMLSpanElement>(null)
  // 「查找字段」候选：输入即过滤，键盘上下选、回车确认；列表空时给明确空态。
  const [fieldOpen, setFieldOpen] = React.useState(false)
  const [fieldIndex, setFieldIndex] = React.useState(0)
  const fieldRef = React.useRef<HTMLSpanElement>(null)
  const fieldListRef = React.useRef<HTMLDivElement>(null)
  const fieldQuery = query.trim().toLowerCase()
  const fieldList = React.useMemo(
    () => (scope === 'field' ? fields.filter(name => name.toLowerCase().includes(fieldQuery)) : []),
    [fields, fieldQuery, scope],
  )
  React.useEffect(() => {
    if (!fieldOpen) return
    const closeOnOutside = (event: PointerEvent) => {
      if (fieldRef.current?.contains(event.target as Node)) return
      setFieldOpen(false)
    }
    document.addEventListener('pointerdown', closeOnOutside)
    return () => document.removeEventListener('pointerdown', closeOnOutside)
  }, [fieldOpen])
  React.useEffect(() => { setFieldIndex(0) }, [fieldQuery, scope])
  // 候选可见性：scope=field 时由「聚焦 / 输入 / 点击输入框 / ↑↓ / 从条件下拉切到查找字段」重新打开，
  // 仅由「选字段 / Esc / 点候选外 / 切回查找数据」关闭（不再只靠一次 onFocus）。
  const previousScope = React.useRef(scope)
  React.useEffect(() => {
    if (scope !== 'field') {
      setFieldOpen(false)
      previousScope.current = scope
      return
    }
    const switched = previousScope.current !== 'field'
    previousScope.current = scope
    if (switched) {
      setFieldOpen(true)
      queueMicrotask(() => inputRef.current?.focus())
    }
  }, [scope])
  // 高亮项滚动到候选列表可视区内（只滚列表自身，不带动外层滚动容器）。
  React.useEffect(() => {
    if (!fieldOpen || scope !== 'field') return
    const list = fieldListRef.current
    const item = list?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!list || !item) return
    const itemRect = item.getBoundingClientRect()
    const listRect = list.getBoundingClientRect()
    if (itemRect.top < listRect.top) list.scrollTop -= listRect.top - itemRect.top
    else if (itemRect.bottom > listRect.bottom) list.scrollTop += itemRect.bottom - listRect.bottom
  }, [fieldOpen, fieldIndex, scope, fieldList])
  React.useEffect(() => {
    if (!menuOpen) return
    const closeOnOutside = (event: PointerEvent) => {
      if (scopeRef.current?.contains(event.target as Node)) return
      setMenuOpen(false)
    }
    document.addEventListener('pointerdown', closeOnOutside)
    return () => document.removeEventListener('pointerdown', closeOnOutside)
  }, [menuOpen])
  const confirmField = (name: string) => {
    onQuery(name)
    setFieldOpen(false)
    inputRef.current?.focus()
  }
  // 防御式补偿：唯一实现在 text-input-delete.ts，编辑器查找/替换框共用同一份。
  const compensateDelete = (event: React.KeyboardEvent<HTMLInputElement>): boolean => {
    const input = event.currentTarget
    const fixed = compensateSuppressedDelete(
      event.nativeEvent,
      query,
      input.selectionStart ?? query.length,
      input.selectionEnd ?? query.length,
    )
    if (!fixed) return false
    event.preventDefault()
    event.stopPropagation()
    if (fixed.next !== query) { caretAfterEdit.current = fixed.caret; onQuery(fixed.next) }
    return true
  }
  return <div className="db-grid-search" onKeyDown={event => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      inputRef.current?.focus()
      inputRef.current?.select()
      return
    }
    // 候选浮层先收，再收条件下拉，最后才关整条（既有 Esc 顺序不变）。
    if (event.key === 'Escape' && fieldOpen) {
      event.preventDefault()
      event.stopPropagation()
      setFieldOpen(false)
      return
    }
    // 条件下拉打开时 Esc 只收下拉，不关整条。
    if (event.key === 'Escape' && menuOpen) {
      event.preventDefault()
      event.stopPropagation()
      setMenuOpen(false)
      return
    }
    // Esc 语义不随焦点位置变化：焦点在上/下一条或清除按钮上时，同样清空并关闭查找条、回焦网格。
    // 输入框内的 Esc 已由 input 自行 stopPropagation，不会重复触发。
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
  }}>
    {/* 设计要求 .fb-field 内置搜索图标与命中计数（main-v2 #L406-414 / #L826），计数在输入框边框内。 */}
    <span className="db-grid-search-field" ref={fieldRef}>
      <Search size={11} aria-hidden="true" />
      <input
        ref={inputRef}
        className="db-grid-search-input"
        value={query}
        aria-label={scope === 'field' ? '在当前结果中查找字段' : '在当前结果中查找'}
        aria-expanded={scope === 'field' ? fieldOpen : undefined}
        placeholder={scope === 'field' ? '查找字段' : '查找'}
        onChange={event => {
          onQuery(event.target.value)
          if (scope === 'field') setFieldOpen(true)
        }}
        onFocus={() => { if (scope === 'field') setFieldOpen(true) }}
        onClick={() => { if (scope === 'field') setFieldOpen(true) }}
        onKeyDown={event => {
          // 上游若在捕获阶段 preventDefault，浏览器默认删除会被吞：走共享补偿函数代删一次。
          if (compensateDelete(event)) return
          // 「查找字段」候选：上下键未开先开（不动高亮）；已开移动高亮；回车确认，空态回车只收浮层。
          if (scope === 'field' && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            event.stopPropagation()
            if (!fieldOpen) { setFieldOpen(true); return }
            if (fieldList.length) {
              const step = event.key === 'ArrowDown' ? 1 : -1
              setFieldIndex(current => (current + step + fieldList.length) % fieldList.length)
            }
            return
          }
          if (fieldOpen && scope === 'field' && event.key === 'Enter') {
            event.preventDefault()
            event.stopPropagation()
            const picked = fieldList[Math.min(fieldIndex, fieldList.length - 1)]
            if (picked) confirmField(picked)
            else setFieldOpen(false)
            return
          }
          // 输入框内 Esc 先收候选浮层，保留「先收浮层、再关整条」的顺序。
          if (fieldOpen && scope === 'field' && event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            setFieldOpen(false)
            return
          }
          // 退格/删除/方向键是输入框自己的编辑动作：只拦外层监听，不让宿主全局快捷键吃掉。
          if (['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
            event.stopPropagation()
            return
          }
          if (event.key === 'Enter') {
            event.preventDefault()
            event.stopPropagation()
            if (event.shiftKey) onPrev()
            else onNext()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            // Esc = 关闭查找并回焦网格；清除按钮只清空，两者语义分开。
            onClose()
          }
        }}
      />
      <span className="db-grid-search-count" aria-live="polite">{total ? shown : '0/0'}</span>
      {query && <button type="button" className="db-grid-search-clear" aria-label="清除查找内容" title="清除" onClick={() => { onQuery(''); inputRef.current?.focus() }}><X size={10} aria-hidden="true" /></button>}
      {fieldOpen && scope === 'field' && <div className="db-grid-search-fields" role="listbox" aria-label="字段候选" ref={fieldListRef}>
        {fieldList.length === 0 && <div className="db-grid-search-fields-empty">无匹配字段</div>}
        {fieldList.map((name, position) => (
          <div
            key={name}
            role="option"
            aria-selected={position === fieldIndex}
            className={`db-grid-search-fields-item${position === fieldIndex ? ' is-active' : ''}`}
            onPointerDown={event => { event.preventDefault(); confirmField(name) }}
            onMouseMove={() => setFieldIndex(position)}
          >{name}</div>
        ))}
      </div>}
    </span>
    <button type="button" className="db-grid-search-btn" aria-label="上一条" title="上一条" disabled={!total} onClick={onPrev}><ChevronUp size={12} aria-hidden="true" /></button>
    <button type="button" className="db-grid-search-btn" aria-label="下一条" title="下一条" disabled={!total} onClick={onNext}><ChevronDown size={12} aria-hidden="true" /></button>
    {scope === 'data' && <button
      type="button"
      className="db-grid-search-btn db-grid-search-replace-toggle"
      aria-label={replaceOpen ? '收起替换' : '展开替换'}
      aria-expanded={replaceOpen}
      aria-pressed={replaceOpen}
      title={replaceOpen ? '收起替换' : '替换'}
      disabled={!replaceAvailable}
      onClick={() => onReplaceOpenChange(!replaceOpen)}
    ><Replace size={12} aria-hidden="true" /><span>替换</span></button>}
    {/* 查找条件：五项文案与 navicat 结果查找行「查找数据」下拉一致（main-v2 #L921-931 / #L1751）。 */}
    <span className="db-grid-search-scope" ref={scopeRef}>
      <button
        type="button"
        className="db-grid-search-btn db-grid-search-scope-btn"
        aria-haspopup="true"
        aria-expanded={menuOpen}
        aria-label="查找条件"
        title="查找条件"
        onClick={() => setMenuOpen(open => !open)}
      >
        <Filter size={12} aria-hidden="true" />
        <span className="db-grid-search-scope-label">{scope === 'field' ? '字段' : '数据'}</span>
        <ChevronDown size={10} aria-hidden="true" />
      </button>
      {menuOpen && <div className="db-grid-search-menu" role="group" aria-label="查找条件">
        <label>
          <input type="radio" name={scopeName} checked={scope === 'data'} onChange={() => onScopeChange('data')} />
          查找数据
        </label>
        <label>
          <input type="radio" name={scopeName} checked={scope === 'field'} onChange={() => onScopeChange('field')} />
          查找字段
        </label>
        <span className="db-grid-search-menu-sep" aria-hidden="true" />
        <label>
          <input type="checkbox" checked={highlightAll} onChange={event => onHighlightAllChange(event.target.checked)} />
          全部高亮显示
        </label>
        <label>
          <input type="checkbox" checked={progressive} onChange={event => onProgressiveChange(event.target.checked)} />
          递进搜索
        </label>
        <label>
          <input type="checkbox" checked={matchCase} onChange={event => onMatchCaseChange(event.target.checked)} />
          大小写符合
        </label>
      </div>}
    </span>
    <button type="button" className="db-grid-search-btn db-grid-search-close" aria-label="关闭查找" title="关闭查找" onClick={onClose}><X size={12} aria-hidden="true" /></button>
    {replaceOpen && scope === 'data' && <div className="db-grid-search-replace-row">
      <span className="db-grid-search-field db-grid-search-replace-field">
        <input
          ref={replaceInputRef}
          className="db-grid-search-replace-input"
          value={replaceWith}
          aria-label="替换为"
          placeholder="替换为"
          onChange={event => onReplaceWithChange(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault()
              event.stopPropagation()
              onReplace()
              return
            }
            // 输入框内退格/方向键不冒泡到全局网格快捷键。
            if (['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) event.stopPropagation()
          }}
        />
      </span>
      <button type="button" className="db-grid-search-text-btn" disabled={replaceDisabled} title={replaceTitle} onClick={onReplace}>替换</button>
      <button type="button" className="db-grid-search-text-btn" disabled={replaceDisabled} title={replaceTitle} onClick={onReplaceAll}>全部替换</button>
    </div>}
    {/* 用户 2026-11-15：去掉「Esc 清除」提示文字，条尾不再保留关闭入口（关闭钮已前置）。 */}
  </div>
}
