import React, { useEffect, useRef, useState } from 'react'
import { SqlCmdBar } from './sql-cmdbar.tsx'
import { SqlEditor } from './editor.tsx'
import type { SchemaCache } from './schema/schema-cache.ts'
import { ExecutionWorkbench } from './workspace/source/execution-workbench.tsx'
import type { Connection } from '../shared/workbench.ts'
import { prepareSqlFormat } from '../shared/sql-format.ts'
import type { SqlEditorFormatRequest, SqlEditorHandle } from './sql/editor-format.ts'
import { AiControlBar } from './workspace/source/ai-control-bar.tsx'
import { useWorkbenchConfirm } from './workspace/parts/overlay/confirm.tsx'

export type SqlQueryActions = {
  run: boolean
  runAll: boolean
  cancel: boolean
  format: boolean
  clear: boolean
  save: boolean
  explain: boolean
  applyToQuery: boolean
  ai: boolean
}

/** 「更多执行方式」菜单里的运行 SQL 文件项。 */
export type SqlRunFileAction = {
  disabled?: boolean
  disabledReason?: string
  onClick(): void
}

const defaultActions: SqlQueryActions = {
  run: true,
  runAll: false,
  cancel: true,
  format: true,
  clear: true,
  save: true,
  explain: true,
  applyToQuery: false,
  ai: false,
}

export type SqlRunWorkspaceAiProps = {
  controller: 'ai' | 'user'
  saveState?: string
  pending?: 'ai' | 'user'
  connectionName: string
  target: string
  onTakeover(): void
  onReturnAi(): void
}

/** Navicat 式：结果占满；编辑器/工具条可收成细条。 */
export function SqlRunWorkspace({
  className = 'db-sql-run-workspace',
  connection,
  schema,
  schemas,
  cache,
  sql,
  onChange,
  onSelectionChange,
  onCursorChange,
  onShowTable,
  onRun,
  onRunAll,
  onExplain,
  busy = false,
  hasSelection = false,
  onCancel,
  onFormat,
  onClear,
  onSave,
  onApply,
  canRun,
  canSave,
  canExplain,
  actions: actionsPatch,
  iconActions = false,
  readOnly = false,
  runAfter,
  toolbarStart,
  toolbarExtra,
  toolbarEnd,
  headerCard = false,
  entryActions,
  runFileAction,
  headerContext,
  leading,
  keepResults,
  onToggleKeepResults,
  saveLabel,
  ai,
  resultFrame,
  resultHint,
  resultOpen: controlledOpen, resultKey,
  onResultOpenChange,
  editorOpen: controlledEditorOpen,
  onEditorOpenChange,
  editorRatio: controlledRatio,
  onRatioChange,
}: {
  className?: string
  connection: Connection
  schema: string
  schemas?: string[]
  cache?: SchemaCache
  sql: string
  onChange(sql: string): void
  onSelectionChange?(text: string): void
  onCursorChange?(offset: number): void
  onShowTable?(target: { schema: string; table: string }): void
  onRun?(selection?: string, mode?: 'current' | 'all'): void
  onRunAll?(): void
  onExplain?(selection?: string): void
  busy?: boolean
  hasSelection?: boolean
  onCancel?(): void
  onFormat?(request: SqlEditorFormatRequest): Promise<void>
  onClear?(): void
  onSave?(): void
  onApply?(): void
  canRun?: boolean
  canSave?: boolean
  canExplain?: boolean
  actions?: Partial<SqlQueryActions>
  /** 为 true 时动作全部平铺为图标按钮，不再折叠进“更多”菜单。 */
  iconActions?: boolean
  /** 只读：正文禁止编辑，保存动作禁用。 */
  readOnly?: boolean
  /** 运行按钮（含更多执行方式箭头）之后插入的上下文控件（数据库选择器）。 */
  runAfter?: React.ReactNode
  toolbarStart?: React.ReactNode
  toolbarExtra?: React.ReactNode
  toolbarEnd?: React.ReactNode
  /** V8：把工具条呈现为查询卡片的 28px 卡头，条目头片段并入同一行。 */
  headerCard?: boolean
  entryActions?: React.ReactNode
  /** 「运行 SQL 文件…」菜单项（SQL 页签提供，收进主运行按钮右侧的「更多执行方式」菜单）。 */
  runFileAction?: SqlRunFileAction
  headerContext?: React.ReactNode
  /** 页签返回按钮等首行最左插槽（仅页签场景传入）。 */
  leading?: React.ReactNode
  keepResults?: boolean
  onToggleKeepResults?(): void
  saveLabel?: string
  ai?: SqlRunWorkspaceAiProps
  resultFrame: React.ReactElement
  /** 结果收起时恢复条上的可发现提示（如「8 行」）。 */
  resultHint?: React.ReactNode
  resultKey?: string
  resultOpen?: boolean
  onResultOpenChange?(open: boolean): void
  editorOpen?: boolean
  onEditorOpenChange?(open: boolean): void
  editorRatio?: number
  onRatioChange?(ratio: number): void
}): React.ReactElement {
  const actions = { ...defaultActions, ...actionsPatch }
  const runDisabled = busy || !connection.live || (canRun === false) || !sql.trim()
  const saveDisabled = busy || readOnly || (canSave === false) || !sql.trim()
  const explainDisabled = busy || !connection.live || (canExplain === false) || !sql.trim()
  const formatRef = useRef<SqlEditorHandle>(null)
  const formatting = useRef<Promise<void>>()
  const [formatSelection, setFormatSelection] = useState(false)
  const [formatError, setFormatError] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  // 卡片窄档（<620px）：只保留运行 + 解释 + 「更多查询操作」溢出菜单，其余动作收进菜单。
  const [compactHeader, setCompactHeader] = useState(false)
  useEffect(() => {
    if (!headerCard) { setCompactHeader(false); return }
    const node = rootRef.current
    if (!node) return
    const measure = () => setCompactHeader(node.clientWidth > 0 && node.clientWidth < 620)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [headerCard])

  const handleFormat = () => {
    if (formatting.current) return
    setFormatError('')
    const task = (async () => {
      const request = formatRef.current?.captureFormat()
      if (!request) throw new Error('编辑器尚未就绪。')
      if (request.range && !request.text.slice(request.range.from, request.range.to).trim()) return
      if (onFormat) { await onFormat(request); return }
      const result = prepareSqlFormat(request.text, connection.dialect, request.range)
      if (result.text === request.text) return
      request.apply(result)
      onChange(result.text)
    })().catch(error => setFormatError(error instanceof Error ? error.message : '格式化失败。'))
    formatting.current = task
    void task.finally(() => { if (formatting.current === task) formatting.current = undefined })
  }
  const { confirm, confirmation } = useWorkbenchConfirm()
  const handleClear = async () => {
    // E §4 F4：清空不可撤销，先二次确认；确认前编辑器与结果保持原样。
    const ok = await confirm({
      title: '清空查询与结果',
      body: '清空后编辑器正文与本次执行结果都会被移除，且无法撤销。',
      confirmLabel: '清空',
      danger: true,
    })
    if (!ok) return
    // 先让编辑器以用户编辑事务清空（进 undo 栈），再清结果；顺序反了会被外部同步覆盖且无法撤销。
    formatRef.current?.clear()
    if (onClear) { onClear(); return }
    onChange('')
  }
  const run = () => onRun?.(undefined, hasSelection ? 'current' : 'all')
  const toolbar = <div className={`db-catalog-tools db-sql-toolbar${headerCard ? ' is-card-header' : ''}`}>
    {/* V8 两段式：左组 = 标题 │ 运行 │ 解释·格式化·保存 │ 置顶·清空 │ 详情·相似；右组 = 版本/未保存 + 目标胶囊 + ⋯。 */}
    <div className="db-sql-toolbar-main">
      {leading}
      {toolbarStart}
      <SqlCmdBar
        actions={actions}
        busy={busy}
        hasSelection={hasSelection}
        runDisabled={runDisabled}
        explainDisabled={explainDisabled}
        saveDisabled={saveDisabled}
        sql={sql}
        formatSelection={formatSelection}
        iconActions={iconActions}
        dense={headerCard}
        compact={compactHeader}
        keepResults={keepResults}
        onToggleKeepResults={onToggleKeepResults}
        saveLabel={saveLabel}
        entryActions={entryActions}
        afterRun={runAfter}
        runFileAction={runFileAction}
        onRun={run}
        onCancel={onCancel}
        onExplain={onExplain}
        onRunAll={onRunAll}
        onSave={onSave}
        onApply={onApply}
        onFormat={handleFormat}
        onClear={handleClear}
        onSearch={() => formatRef.current?.openSearch()}
      />
      {formatError && <span className="db-error" role="alert">{formatError}</span>}
    </div>
    {(toolbarExtra || (actions.ai && ai) || toolbarEnd || headerContext) && <div className="db-sql-toolbar-right">
      {headerContext}
      {toolbarExtra && <div className="db-sql-toolbar-scope">{toolbarExtra}</div>}
      {actions.ai && ai && <AiControlBar saveState={ai.saveState} pending={ai.pending} controller={ai.controller} connectionName={ai.connectionName} target={ai.target} onTakeover={ai.onTakeover} onReturnAi={ai.onReturnAi} />}
      {toolbarEnd}
    </div>}
  </div>
  return <>
    {confirmation}
    <ExecutionWorkbench
      className={`${className}${headerCard ? ' is-header-card' : ''}${headerCard && compactHeader ? ' is-cmd-compact' : ''}`}
      rootRef={rootRef}
      resultKey={resultKey}
      toolbar={toolbar}
      editor={visible => <div className="db-sql-editor"><SqlEditor formatRef={formatRef} value={sql} dialect={connection.dialect} schema={schema} schemas={schemas} connection={connection} cache={cache} visible={visible} readOnly={readOnly} runDisabled={runDisabled || !actions.run || !onRun} formatDisabled={busy || readOnly} explainDisabled={explainDisabled} onChange={onChange} onSelectionChange={text => { setFormatSelection(text.length > 0); onSelectionChange?.(text) }} onCursorChange={onCursorChange} onShowTable={onShowTable} onRun={(text, mode) => onRun?.(text, mode ?? (text?.trim() ? 'current' : 'all'))} onSave={onSave} onFormat={handleFormat} onExplain={actions.explain && onExplain ? () => onExplain() : undefined} /></div>}
      result={resultFrame}
      resultHint={resultHint}
      resultOpen={controlledOpen}
      onResultOpenChange={onResultOpenChange}
      editorOpen={controlledEditorOpen}
      onEditorOpenChange={onEditorOpenChange}
      editorRatio={controlledRatio}
      onRatioChange={onRatioChange}
    />
  </>
}
