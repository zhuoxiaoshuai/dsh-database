import React, { useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Compartment, Prec, Transaction } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, drawSelection } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands'
import { duplicateSelectionOrLine, editorInputAssistExtensions, editorInputAssistKeymap, insertFlushNewline, toggleLineCommentAtLineStart } from './workspace/parts/controls/text-editor-extensions.ts'
import { editorSearchExtensions, openEditorSearch } from './workspace/parts/controls/editor-search.ts'
import { sql, MySQL, MSSQL, PLSQL, PostgreSQL, SQLite } from '@codemirror/lang-sql'
import { workbenchHighlighting, workbenchEditorTheme } from './workspace/parts/theme/editor-theme.ts'
import { closeCompletion, completionStatus, startCompletion } from '@codemirror/autocomplete'
import type { Connection, Dialect, SqlDialect } from '../shared/workbench.ts'
import { locateStatement } from '../shared/sql-lex.ts'
import type { SchemaCache } from './schema/schema-cache.ts'
import { createEditorCompletionRefresh, createSqlCompletionSource, opensTableSlot } from './sql/completion/source.ts'
import { createCompletionInteraction } from './completion/interaction.ts'
import { hasUserTextChange, useEditorHost } from './workspace/parts/hooks/editor-host.ts'
import { clientWorkspaceDescriptor } from '../shared/data-sources/registry.ts'
import { useTabVisible } from './workspace/tab-host.tsx'
import { TreeMenu, TreeMenuSeparator } from './workspace/tree/tree-menu.tsx'
import { copyText } from './workspace/parts/feedback/clipboard.ts'
import { captureSqlEditorFormat, sqlFormatEdit, type SqlEditorHandle } from './sql/editor-format.ts'
import { resolveEditorTableAt } from './sql/table-ref.ts'

function dialectSupport(dialect: Dialect) {
  const source = clientWorkspaceDescriptor(dialect)
  if (source.family !== 'sql') throw new Error('此数据源不使用 SQL 编辑器。')
  const dialects = { mysql: MySQL, 'oceanbase-mysql': MySQL, oracle: PLSQL, 'oceanbase-oracle': PLSQL, sqlite: SQLite, sqlserver: MSSQL, postgresql: PostgreSQL } satisfies Record<SqlDialect, typeof MySQL>
  return sql({ dialect: dialects[source.id] })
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
  /** 只读：条目已归档/不存在时保留正文但禁止编辑。 */
  readOnly?: boolean
  onChange(value: string): void
  onSelectionChange?(text: string): void
  onCursorChange?(offset: number): void
  onRun(selection?: string, mode?: 'current' | 'all'): void
  onSave?(): void
  /** 美化（格式化）SQL：与工具栏「格式化」同一入口，范围按当前选区/全文由编辑器句柄决定。 */
  onFormat?(): void
  /** 右键 SQL 中的表名 →「显示表格」：右侧按表结构下拉同一路径展开结构面板。 */
  onShowTable?(target: { schema: string; table: string }): void
  formatRef?: React.Ref<SqlEditorHandle>
}) {
  const visible = useTabVisible() && props.visible !== false
  // 菜单在打开时快照：选区是否有内容、文档是否为空、撤销/重做栈深度，以及右键词是否为已知表。
  const [menu, setMenu] = useState<{ element: HTMLElement; x?: number; y?: number; text: string; empty: boolean; docEmpty: boolean; canUndo: boolean; canRedo: boolean; table?: { schema: string; table: string } }>()
  const [menuNote, setMenuNote] = useState('')
  const dialectConf = useRef(new Compartment())
  const completionStarter = useRef<(view: EditorView) => boolean>(startCompletion)
  const refreshCompletions = useRef(createEditorCompletionRefresh(view => completionStarter.current(view)))
  const { root, view, current } = useEditorHost({ ...props, disabled: props.readOnly, visible }, current => {
    const source = createSqlCompletionSource(() => current.current, refreshCompletions.current)
    completionStarter.current = view => source.requery(view)
    const interaction = createCompletionInteraction(source, { onClose: editor => refreshCompletions.current.dismiss(editor), activateOnCompletion: completion => opensTableSlot(completion.label) })
    return { extensions: [
      lineNumbers(), history(), drawSelection(), EditorView.lineWrapping, ...editorInputAssistExtensions(), ...interaction.extensions, workbenchHighlighting, workbenchEditorTheme,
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
        { key: 'Mod-Enter', run: editor => {
          const selection = editor.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to)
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
        // 行注释：统一插到绝对行首，避免行有缩进时落在选区起点。
        { key: 'Mod-/', run: toggleLineCommentAtLineStart('--') },
        ...defaultKeymap, ...historyKeymap, indentWithTab,
      ]),
      EditorView.domEventHandlers({
        contextmenu(event, editor) {
          const { from, to } = editor.state.selection.main
          const text = editor.state.sliceDoc(from, to)
          if (current.current.visible === false) return false
          closeCompletion(editor)
          setMenuNote('')
          const coords = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : null
          const offset = coords ? editor.posAtCoords(coords) : null
          const table = current.current.onShowTable && offset != null
            ? resolveEditorTableAt({ sql: editor.state.doc.toString(), offset, dialect: current.current.dialect, connection: current.current.connection, cache: current.current.cache, schema: current.current.schema, schemas: current.current.schemas })
            : undefined
          setMenu({
            element: editor.contentDOM,
            ...(event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : {}),
            text,
            empty: from === to,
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
          if (before.head !== after.head) {
            const state = update.state
            queueMicrotask(() => {
              if (update.view.state !== state || update.view.state.selection.main.head !== after.head || update.view.composing) return
              if (!after.empty) closeCompletion(update.view)
              else source.requery(update.view)
            })
          }
        }
        if (update.docChanged || update.selectionSet) {
          refreshCompletions.current.observe(update.view, current.current)
          const text = update.state.sliceDoc(update.state.selection.main.from, update.state.selection.main.to)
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
    ], dispose: () => { completionStarter.current = startCompletion; interaction.dispose() } }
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
    refreshCompletions.current.dismiss(instance)
    closeCompletion(instance)
  }, [visible])
  useEffect(() => {
    if (!props.cache) return
    return props.cache.subscribe(() => {
      const instance = view.current
      if (!instance) return
      if (current.current.visible === false || !instance.hasFocus) return
      refreshCompletions.current(instance, current.current)
    })
  }, [props.cache])
  useEffect(() => { setMenu(undefined) }, [visible])
  useEffect(() => {
    setMenu(undefined)
    const instance = view.current
    if (!instance) return
    refreshCompletions.current.observe(instance, current.current)
    closeCompletion(instance)
  }, [props.connection?.id, props.connection?.generation, props.schema, props.dialect])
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
    const state = instance.state, { from, to } = state.selection.main
    void copyText(state.sliceDoc(from, to)).then(ok => {
      if (!ok) { setMenuNote(`${cut ? '剪切' : '复制'}失败，请使用编辑器快捷键。`); return }
      const live = instance.state
      if (cut && (current.current.disabled || live.doc !== state.doc || live.selection.main.from !== from || live.selection.main.to !== to)) return
      if (cut) instance.dispatch({ changes: { from, to, insert: '' }, selection: { anchor: from }, userEvent: 'delete.cut', scrollIntoView: true })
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
      if (current.current.disabled || live.doc !== state.doc || live.selection.main.from !== state.selection.main.from || live.selection.main.to !== state.selection.main.to) return
      const { from, to } = live.selection.main
      instance.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.paste', scrollIntoView: true })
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
  return <>
    <div className="db-editor" ref={root} />
    {/* 分组与顺序对齐 Navicat 右键菜单；只保留本产品真实存在的能力，缺失项不占位。
        includeAnchor=false：锚点是正文容器，点在正文里必须关菜单（此前点编辑器不消失的根因）。 */}
    {menu && visible && <TreeMenu anchor={menu} close={() => setMenu(undefined)} label="SQL 编辑器操作" includeAnchor={false}>
      {menu.table && props.onShowTable && <>
        <button type="button" onClick={() => { if (menu.table) props.onShowTable?.(menu.table) }}>显示表格</button>
        <TreeMenuSeparator/>
      </>}
      <button type="button" disabled={menu.empty || props.runDisabled} onClick={() => props.onRun(menu.text, 'current')}>运行已选择的</button>
      <button type="button" disabled={props.runDisabled} onClick={() => props.onRun(undefined, 'all')}>运行全部</button>
      <TreeMenuSeparator/>
      <button type="button" disabled={props.readOnly || !menu.canUndo} onClick={() => withEditor(instance => { instance.focus(); undo(instance) })}>撤销</button>
      <button type="button" disabled={props.readOnly || !menu.canRedo} onClick={() => withEditor(instance => { instance.focus(); redo(instance) })}>重做</button>
      <TreeMenuSeparator/>
      <button type="button" disabled={props.readOnly || menu.empty} onClick={() => copySelection(true)}>剪切</button>
      <button type="button" disabled={menu.empty} onClick={() => copySelection(false)}>复制</button>
      <button type="button" disabled={props.readOnly} onClick={pasteSelection}>粘贴</button>
      <TreeMenuSeparator/>
      <button type="button" disabled={!props.onFormat || props.readOnly || menu.docEmpty} onClick={() => props.onFormat?.()}>美化 SQL</button>
      <TreeMenuSeparator/>
      <button type="button" onClick={() => searchFromMenu(false)}>查找…</button>
      <button type="button" disabled={props.readOnly} onClick={() => searchFromMenu(true)}>替换…</button>
      <TreeMenuSeparator/>
      <button type="button" disabled={menu.docEmpty} onClick={selectCurrentStatement}>选择当前语句</button>
      <button type="button" disabled={menu.docEmpty} onClick={selectWholeDocument}>全选</button>
    </TreeMenu>}
    {menuNote && <span role="status" className="db-info-note">{menuNote}</span>}
  </>
}
