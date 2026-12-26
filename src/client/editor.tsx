import React, { useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Compartment, EditorState, Prec, Transaction } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, drawSelection, crosshairCursor, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, hoverTooltip, rectangularSelection, scrollPastEnd } from '@codemirror/view'
import { addCursorAbove, addCursorBelow, defaultKeymap, deleteLine, history, historyKeymap, indentWithTab, isolateHistory, moveLineDown, moveLineUp, redo, redoDepth, toggleBlockComment, undo, undoDepth } from '@codemirror/commands'
import { codeFolding, foldGutter, foldKeymap } from '@codemirror/language'
import { highlightSelectionMatches, selectNextOccurrence } from '@codemirror/search'
import { duplicateSelectionOrLine, editorInputAssistExtensions, editorInputAssistKeymap, insertFlushNewline, toggleLineCommentAtLineStart } from './workspace/parts/controls/text-editor-extensions.ts'
import { editorSearchExtensions, openEditorSearch } from './workspace/parts/controls/editor-search.ts'
import { sql, MySQL, MSSQL, PLSQL, PostgreSQL, SQLite } from '@codemirror/lang-sql'
import { workbenchHighlighting, workbenchEditorTheme } from './workspace/parts/theme/editor-theme.ts'
import { hostAliasedVariables } from './workspace/parts/theme/theme-tokens.ts'
import { resolveWorkbenchTheme } from './workspace/parts/theme/workbench-theme.ts'
import { CheckSquare, CirclePlay, ClipboardPaste, Copy, Play, Redo2, Replace, Scissors, Search, Table2, TextSelect, Undo2, WandSparkles } from 'lucide-react'
import { closeCompletion, completionStatus } from '@codemirror/autocomplete'
import type { Connection, Dialect, SqlDialect } from '../shared/workbench.ts'
import { locateStatement } from '../shared/sql-lex.ts'
import type { SchemaCache } from './schema/schema-cache.ts'
import { createSqlCompletionSource, opensTableSlot } from './sql/completion/source.ts'
import { createCompletionInteraction } from './completion/interaction.ts'
import { hasUserTextChange, useEditorHost } from './workspace/parts/hooks/editor-host.ts'
import { clientWorkspaceDescriptor } from '../shared/data-sources/registry.ts'
import { useTabVisible } from './workspace/tab-host.tsx'
import { TreeMenu, TreeMenuSeparator } from './workspace/tree/tree-menu.tsx'
import { copyText } from './workspace/parts/feedback/clipboard.ts'
import { captureSqlEditorFormat, sqlFormatEdit, type SqlEditorHandle } from './sql/editor-format.ts'
import { resolveEditorHover, type EditorHoverInfo } from './sql/editor-hover.ts'
import { cutSqlSelectionSpec, pasteSqlSelectionSpec, selectedSqlSnapshot, selectedSqlText } from './sql/editor-selection.ts'
import { resolveEditorTableAt, resolveEditorTableSelection } from './sql/table-ref.ts'

function dialectSupport(dialect: Dialect) {
  const source = clientWorkspaceDescriptor(dialect)
  if (source.family !== 'sql') throw new Error('此数据源不使用 SQL 编辑器。')
  const dialects = { mysql: MySQL, 'oceanbase-mysql': MySQL, oracle: PLSQL, 'oceanbase-oracle': PLSQL, sqlite: SQLite, sqlserver: MSSQL, postgresql: PostgreSQL } satisfies Record<SqlDialect, typeof MySQL>
  return sql({ dialect: dialects[source.id] })
}

function hoverElement(info: EditorHoverInfo, view: EditorView): HTMLElement {
  const root = document.createElement('div')
  root.className = 'db-sql-hover'
  const theme = resolveWorkbenchTheme(view.dom.ownerDocument, view.dom)
  for (const [name, value] of Object.entries(hostAliasedVariables(theme.variables))) root.style.setProperty(name, value)
  root.style.colorScheme = theme.scheme
  const head = document.createElement('div')
  head.className = 'db-sql-hover-head'
  const title = document.createElement('span')
  title.className = 'db-sql-hover-title'
  title.textContent = info.title
  head.append(title)
  if (info.badge) {
    const badge = document.createElement('span')
    badge.className = 'db-sql-hover-badge'
    badge.textContent = info.badge
    head.append(badge)
  }
  root.append(head)
  for (const row of info.rows) {
    const line = document.createElement('div')
    line.className = 'db-sql-hover-row'
    const label = document.createElement('span')
    label.className = 'db-sql-hover-label'
    label.textContent = row.label
    const value = document.createElement('span')
    value.className = 'db-sql-hover-value'
    value.textContent = row.value
    line.append(label, value)
    root.append(line)
  }
  if (info.columns?.length) {
    const list = document.createElement('div')
    list.className = 'db-sql-hover-columns'
    for (const column of info.columns) {
      const line = document.createElement('div')
      line.className = 'db-sql-hover-column'
      const name = document.createElement('span')
      name.className = 'db-sql-hover-column-name'
      name.textContent = column.name
      const type = document.createElement('span')
      type.className = 'db-sql-hover-column-type'
      type.textContent = [column.type, column.key].filter(Boolean).join(' · ')
      line.append(name, type)
      list.append(line)
    }
    root.append(list)
  }
  if (info.moreColumns) {
    const more = document.createElement('div')
    more.className = 'db-sql-hover-more'
    more.textContent = `其余 ${info.moreColumns} 列`
    root.append(more)
  }
  return root
}

export function SqlEditor(props: {
  value: string
  dialect: Dialect
  schema: string
  schemas?: string[]
  connection?: Connection
  cache?: SchemaCache
  visible?: boolean
  runDisabled?: boolean
  /** 执行/格式化进行中或只读时禁用对应快捷键；与工具条按钮保持同一判据。 */
  formatDisabled?: boolean
  explainDisabled?: boolean
  /** 只读：条目已归档/不存在时保留正文但禁止编辑。 */
  readOnly?: boolean
  onChange(value: string): void
  onSelectionChange?(text: string): void
  onCursorChange?(offset: number): void
  onRun(selection?: string, mode?: 'current' | 'all'): void
  onSave?(): void
  /** 美化（格式化）SQL：与工具栏「格式化」同一入口，范围按当前选区/全文由编辑器句柄决定。 */
  onFormat?(): void
  /** 解释 SQL：与工具栏「解释」同一入口，有选区按选区、否则按全部语句。 */
  onExplain?(): void
  /** 右键 SQL 中的表名 / 选中表名 →「查看详情」：右侧按表结构下拉同一路径展开结构面板。 */
  onShowTable?(target: { schema: string; table: string }): void
  formatRef?: React.Ref<SqlEditorHandle>
}) {
  const visible = useTabVisible() && props.visible !== false
  // 菜单在打开时快照：选区是否有内容、文档是否为空、撤销/重做栈深度，以及选区/右键词是否为已知表。
  const [menu, setMenu] = useState<{ element: HTMLElement; x?: number; y?: number; text: string; empty: boolean; docEmpty: boolean; canUndo: boolean; canRedo: boolean; table?: { schema: string; table: string } }>()
  const [menuNote, setMenuNote] = useState('')
  const dialectConf = useRef(new Compartment())
  const completionSource = useRef<ReturnType<typeof createSqlCompletionSource> | null>(null)
  const { root, view, current } = useEditorHost({ ...props, disabled: props.readOnly, visible }, current => {
    const source = createSqlCompletionSource(() => current.current)
    completionSource.current = source
    const interaction = createCompletionInteraction(source, {
      onClose: source.refresh.dismiss,
      onAcceptCompletion: completion => source.recordAccepted(completion),
      activateOnCompletion: completion => opensTableSlot(completion.label),
    })
    return { extensions: [
      lineNumbers(), foldGutter({ openText: '⌄', closedText: '›' }), codeFolding({ placeholderText: '⋯' }), history(), drawSelection(), EditorState.allowMultipleSelections.of(true), EditorView.lineWrapping,
      highlightActiveLine(), highlightActiveLineGutter(), highlightSpecialChars(), scrollPastEnd(), rectangularSelection(), crosshairCursor(),
      highlightSelectionMatches({ minSelectionLength: 2, maxMatches: 100, wholeWords: true }),
      ...editorInputAssistExtensions(), ...interaction.extensions,
      hoverTooltip((editor, pos) => {
        if (completionStatus(editor.state) !== null) return null
        const live = current.current
        const info = resolveEditorHover({
          sql: editor.state.doc.toString(), offset: pos, dialect: live.dialect,
          connection: live.connection, cache: live.cache, schema: live.schema, schemas: live.schemas,
        })
        if (!info) return null
        return { pos, above: true, create: editorView => ({ dom: hoverElement(info, editorView) }) }
      }, { hideOnChange: true, hoverTime: 300 }),
      workbenchHighlighting, workbenchEditorTheme,
      dialectConf.current.of(dialectSupport(current.current.dialect)),
      // 查找/替换必须在自带 keymap 之前注册：searchKeymap 与 defaultKeymap 同优先级，靠前者先命中。
      ...editorSearchExtensions(),
      // Ctrl+D 与回车定格：searchKeymap 也占用 Mod-d，这里用高优先级抢在它前面。
      Prec.high(keymap.of([
        { key: 'Mod-d', run: duplicateSelectionOrLine },
        { key: 'Enter', run: insertFlushNewline },
      ])),
      keymap.of([
        ...editorInputAssistKeymap,
        { key: 'Mod-Alt-ArrowUp', run: addCursorAbove },
        { key: 'Mod-Alt-ArrowDown', run: addCursorBelow },
        { key: 'Mod-Alt-d', run: selectNextOccurrence },
        { key: 'Mod-Enter', run: editor => {
          const selection = selectedSqlText(editor.state)
          current.current.onRun(selection.trim() ? selection : undefined, selection.trim() ? 'current' : 'all')
          return true
        } },
        { key: 'Mod-Shift-Enter', run: () => {
          current.current.onRun(undefined, 'all')
          return true
        } },
        { key: 'Mod-s', run: () => {
          if (current.current.onSave) { current.current.onSave(); return true }
          return false
        } },
        { key: 'Mod-Shift-f', run: () => {
          if (current.current.disabled || current.current.formatDisabled || !current.current.onFormat) return false
          current.current.onFormat()
          return true
        } },
        { key: 'Mod-Shift-e', run: () => {
          if (current.current.disabled || current.current.explainDisabled || current.current.runDisabled || !current.current.onExplain) return false
          current.current.onExplain()
          return true
        } },
        // 行注释：统一插到绝对行首，避免行有缩进时落在选区起点。
        { key: 'Mod-/', run: toggleLineCommentAtLineStart('--') },
        { key: 'Mod-Alt-/', run: toggleBlockComment },
        { key: 'Alt-ArrowUp', run: moveLineUp },
        { key: 'Alt-ArrowDown', run: moveLineDown },
        { key: 'Mod-Shift-k', run: deleteLine },
        ...foldKeymap,
        ...defaultKeymap, ...historyKeymap, indentWithTab,
      ]),
      EditorView.domEventHandlers({
        contextmenu(event, editor) {
          const { from, to } = editor.state.selection.main
          const selection = selectedSqlSnapshot(editor.state)
          if (current.current.visible === false) return false
          closeCompletion(editor)
          setMenuNote('')
          const coords = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : null
          const offset = coords ? editor.posAtCoords(coords) : null
          const sqlText = editor.state.doc.toString()
          const lookup = { dialect: current.current.dialect, connection: current.current.connection, cache: current.current.cache, schema: current.current.schema, schemas: current.current.schemas }
          const table = current.current.onShowTable
            ? from !== to
              ? resolveEditorTableSelection({ sql: sqlText, from, to, ...lookup })
              : offset != null
                ? resolveEditorTableAt({ sql: sqlText, offset, ...lookup })
                : undefined
            : undefined
          setMenu({
            element: editor.contentDOM,
            ...(event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : {}),
            text: selection.text,
            empty: selection.empty,
            docEmpty: editor.state.doc.length === 0,
            canUndo: undoDepth(editor.state) > 0,
            canRedo: redoDepth(editor.state) > 0,
            table,
          })
          return true
        },
      }),
      EditorView.contentAttributes.of({ 'aria-label': 'SQL 编辑器', 'spellcheck': 'false' }),
      EditorView.updateListener.of(update => {
        if (hasUserTextChange({ transactions: update.transactions.filter(transaction => !transaction.annotation(sqlFormatEdit)) })) current.current.onChange(update.state.doc.toString())
        if (update.docChanged) setMenu(undefined)
        if (!update.docChanged && update.selectionSet && !update.view.composing && completionStatus(update.startState) !== null) {
          const before = update.startState.selection.main, after = update.state.selection.main
          // 左右移动由补全同步 update 处理，不能再用 startCompletion 重开列表。
          const smoothMove = update.transactions.some(transaction => !transaction.docChanged && transaction.isUserEvent('input.type'))
          if (before.head !== after.head && !smoothMove) {
            const state = update.state
            queueMicrotask(() => {
              if (update.view.state !== state || update.view.state.selection.main.head !== after.head || update.view.composing) return
              if (!after.empty) closeCompletion(update.view)
              else if (completionStatus(update.view.state) === null) source.requery(update.view)
            })
          }
        }
        if (update.docChanged || update.selectionSet) {
          source.refresh.observe(update.view, current.current)
          const text = selectedSqlText(update.state)
          current.current.onSelectionChange?.(text)
          current.current.onCursorChange?.(update.state.selection.main.head)
        }
      }),
      // 注意：tooltips parent=document.body 时，CodeMirror 会把编辑器 themeClasses 复制给 body 下的
      // tooltip 容器，theme 的 '&' 选择器会命中它导致 height:100% 撑高整页——编辑器本体样式必须
      // 写在 style.css 的 .db-editor>.cm-editor 下，不能出现在 theme '&' 键里。
      EditorView.theme({
        '.cm-scroller': { overflow: 'auto' },
        '.cm-content': { padding: '8px 0' },
        '.cm-gutters': { padding: '0 8px' },
        '.cm-cursor': { borderLeftColor: 'var(--db-text)' },
        '.cm-selectionBackground, .cm-selectionLayer .cm-selectionBackground': { background: 'var(--db-selection) !important' },
        '&.cm-focused .cm-selectionBackground, &.cm-focused .cm-selectionLayer .cm-selectionBackground': { background: 'var(--db-selection) !important' },
        '&.cm-focused': { outline: 'none' },
        // 查找条的版式（底部 26 整条、13 列网格、控件尺寸）只由 styles/m05-03.css 负责，
        // 这里不再写 position/size/flex 规则，避免两处写同一批规则后互相拽回。
        '.cm-panels': { boxSizing: 'border-box', background: 'var(--db-bg)', fontSize: '11px', color: 'var(--db-text)' },
        '.cm-searchMatch': { background: 'var(--db-warn-tint)' },
        '.cm-searchMatch.cm-searchMatch-selected': { background: 'var(--db-warn-tint)' },
      }),
    ], dispose: () => { source.refresh.reset(); completionSource.current = null; interaction.dispose() } }
  })
  useImperativeHandle(props.formatRef, () => ({
    captureFormat() {
      const instance = view.current
      if (!instance) throw new Error('编辑器尚未就绪。')
      const owner = { id: current.current.connection?.id, generation: current.current.connection?.generation }
      const context = current.current.schema
      const dialect = current.current.dialect
      return captureSqlEditorFormat(instance, () => view.current === instance
        && current.current.connection?.id === owner.id && current.current.connection?.generation === owner.generation
        && current.current.schema === context && current.current.dialect === dialect)
    },
    clear() {
      const instance = view.current
      if (!instance) return
      const length = instance.state.doc.length
      if (!length) return
      // 清空必须是用户编辑事务：不带 externalTextSync，Ctrl+Z 才能撤销；isolateHistory 保证连续清空各自独立成步。
      instance.focus()
      instance.dispatch({
        changes: { from: 0, to: length, insert: '' },
        selection: { anchor: 0 },
        annotations: [Transaction.userEvent.of('delete'), isolateHistory.of('full')],
        scrollIntoView: true,
      })
    },
    openSearch() {
      const instance = view.current
      if (instance) openEditorSearch(instance)
    },
  }), [])
  useEffect(() => {
    const instance = view.current
    if (!instance) return
    instance.dispatch({ effects: dialectConf.current.reconfigure(dialectSupport(props.dialect)) })
  }, [props.dialect])
  useEffect(() => {
    if (visible) return
    const instance = view.current
    if (!instance) return
    completionSource.current?.refresh.dismiss(instance)
    closeCompletion(instance)
  }, [visible])
  useEffect(() => {
    if (!props.cache) return
    return props.cache.subscribe(() => {
      const instance = view.current
      if (!instance) return
      if (current.current.visible === false || !instance.hasFocus) return
      completionSource.current?.refresh(instance, current.current)
    })
  }, [props.cache])
  useEffect(() => { setMenu(undefined) }, [visible])
  useEffect(() => {
    setMenu(undefined)
    const instance = view.current
    if (!instance) return
    completionSource.current?.refresh.reset()
    completionSource.current?.refresh.observe(instance, current.current)
    closeCompletion(instance)
  }, [props.connection?.id, props.connection?.generation, props.schema, props.dialect, props.cache])
  const searchFromMenu = (replace: boolean) => {
    if (replace && (props.readOnly || current.current.disabled)) return
    const instance = view.current
    if (instance) openEditorSearch(instance, replace)
  }
  const withEditor = (action: (instance: EditorView) => void) => {
    const instance = view.current
    if (instance) action(instance)
  }
  /** 复制选区：写剪贴板失败时保留正文并给出快捷键提示。 */
  const copySelection = (cut: boolean) => withEditor(instance => {
    const state = instance.state
    const text = selectedSqlText(state)
    if (!text) return
    void copyText(text).then(ok => {
      if (!ok) { setMenuNote(`${cut ? '剪切' : '复制'}失败，请使用编辑器快捷键。`); return }
      const live = instance.state
      if (cut && (current.current.disabled || live.doc !== state.doc || !live.selection.eq(state.selection))) return
      if (cut) {
        const spec = cutSqlSelectionSpec(live)
        if (spec) instance.dispatch(spec)
      }
    })
  })
  /** 粘贴：读取剪贴板后以用户事务替换选区，保证可撤销；无权限时提示改用快捷键。 */
  const pasteSelection = () => withEditor(instance => {
    const state = instance.state
    const read = navigator.clipboard?.readText?.()
    if (!read) { setMenuNote('当前环境不支持读取剪贴板，请使用 Ctrl+V 粘贴。'); return }
    void read.then(text => {
      if (!text) return
      const live = instance.state
      if (current.current.disabled || live.doc !== state.doc || !live.selection.eq(state.selection)) return
      instance.dispatch(pasteSqlSelectionSpec(live, text))
    }).catch(() => setMenuNote('无法读取剪贴板，请使用 Ctrl+V 粘贴。'))
  })
  const selectCurrentStatement = () => withEditor(instance => {
    const range = locateStatement(instance.state.doc.toString(), instance.state.selection.main.head, props.dialect)
    instance.dispatch({ selection: { anchor: range.start, head: range.end }, scrollIntoView: true })
  })
  const selectWholeDocument = () => withEditor(instance => {
    const end = instance.state.doc.length
    instance.dispatch({ selection: { anchor: 0, head: end }, scrollIntoView: true })
  })
  const showDetails = !!menu?.table && !!props.onShowTable
  return <>
    <div className="db-editor" ref={root} />
    {/* 分组与顺序对齐 Navicat 右键菜单；只保留本产品真实存在的能力，缺失项不占位。
        includeAnchor=false：锚点是正文容器，点在正文里必须关菜单（此前点编辑器不消失的根因）。 */}
    {menu && visible && <TreeMenu anchor={menu} close={() => setMenu(undefined)} label="SQL 编辑器操作" includeAnchor={false}>
      {showDetails && <>
        <button type="button" className="db-menu-primary" onClick={() => { if (menu.table) props.onShowTable?.(menu.table) }}><Table2 size={14} aria-hidden="true" />查看详情</button>
        <TreeMenuSeparator/>
      </>}
      <button type="button" className={showDetails ? undefined : 'db-menu-primary'} disabled={menu.empty || props.runDisabled} onClick={() => props.onRun(menu.text, 'current')}><Play size={14} aria-hidden="true" />运行已选择的</button>
      <button type="button" disabled={props.runDisabled} onClick={() => props.onRun(undefined, 'all')}><CirclePlay size={14} aria-hidden="true" />运行全部</button>
      <TreeMenuSeparator/>
      <button type="button" disabled={props.readOnly || !menu.canUndo} onClick={() => withEditor(instance => { instance.focus(); undo(instance) })}><Undo2 size={14} aria-hidden="true" />撤销</button>
      <button type="button" disabled={props.readOnly || !menu.canRedo} onClick={() => withEditor(instance => { instance.focus(); redo(instance) })}><Redo2 size={14} aria-hidden="true" />重做</button>
      <TreeMenuSeparator/>
      <button type="button" disabled={props.readOnly || menu.empty} onClick={() => copySelection(true)}><Scissors size={14} aria-hidden="true" />剪切</button>
      <button type="button" disabled={menu.empty} onClick={() => copySelection(false)}><Copy size={14} aria-hidden="true" />复制</button>
      <button type="button" disabled={props.readOnly} onClick={pasteSelection}><ClipboardPaste size={14} aria-hidden="true" />粘贴</button>
      <TreeMenuSeparator/>
      <button type="button" disabled={!props.onFormat || props.readOnly || menu.docEmpty} onClick={() => props.onFormat?.()}><WandSparkles size={14} aria-hidden="true" />美化 SQL</button>
      <TreeMenuSeparator/>
      <button type="button" onClick={() => searchFromMenu(false)}><Search size={14} aria-hidden="true" />查找…</button>
      <button type="button" disabled={props.readOnly} onClick={() => searchFromMenu(true)}><Replace size={14} aria-hidden="true" />替换…</button>
      <TreeMenuSeparator/>
      <button type="button" disabled={menu.docEmpty} onClick={selectCurrentStatement}><TextSelect size={14} aria-hidden="true" />选择当前语句</button>
      <button type="button" disabled={menu.docEmpty} onClick={selectWholeDocument}><CheckSquare size={14} aria-hidden="true" />全选</button>
    </TreeMenu>}
    {menuNote && <span role="status" className="db-info-note">{menuNote}</span>}
  </>
}
