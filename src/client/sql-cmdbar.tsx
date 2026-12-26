import { AlignLeft, ArrowUpLeft, BookOpen, ChevronDown, Eraser, FileText, ListChecks, Pin, PinOff, Play, Save, Search, Square } from 'lucide-react'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { Button, IconButton } from './workspace/parts/controls/button.tsx'
import { FitLabel } from './workspace/parts/controls/fit-label.tsx'
import { ResourceActions } from './workspace/parts/controls/resource-actions.tsx'
import { MenuSurface } from './workspace/parts/overlay/menu.tsx'
import type { MenuAnchor } from './workspace/parts/overlay/floating-surface.tsx'
import type { SqlQueryActions, SqlRunFileAction } from './sql-run-workspace.tsx'

/**
 * 查询动作条的三种呈现共用同一份动作定义：
 * - 卡头常驻（`iconActions + dense`，V8 查询卡片 28px 卡头）
 * - icon 平铺（`iconActions`，其它嵌入场景）
 * - 菜单直接区（`ResourceActions` 按容器宽度取 1/2/3 个）
 *
 * 只搬呈现，不搬行为：格式化/清空需要编辑器 ref 与本地状态，仍由调用方以回调传入。
 */
type SqlCmdBarProps = {
  actions: SqlQueryActions
  busy: boolean
  hasSelection: boolean
  runDisabled: boolean
  explainDisabled: boolean
  saveDisabled: boolean
  sql: string
  formatSelection: boolean
  iconActions: boolean
  /** V8 卡头版：24×24 图标按钮 / 14px 1.6 线宽 / 运行 72×24。 */
  dense?: boolean
  /** 卡片窄档（<620px）：只留运行 + 更多执行方式 + 更多查询操作菜单。 */
  compact?: boolean
  keepResults?: boolean
  onToggleKeepResults?(): void
  /** 绑定态为「保存」，无绑定态为「保存到查询」。 */
  saveLabel?: string
  /** 条目组（详情 / 相似），紧跟在「置顶 · 清空」之后。 */
  entryActions?: ReactNode
  /** 运行按钮（含「更多执行方式」箭头）之后插入的上下文控件（当前为数据库选择器）。 */
  afterRun?: ReactNode
  /** 「运行 SQL 文件…」：与解释、运行全部一起收进主运行按钮右侧的「更多执行方式」菜单。 */
  runFileAction?: SqlRunFileAction
  onRun(): void
  onCancel?(): void
  onExplain?(): void
  onRunAll?(): void
  onSave?(): void
  onApply?(): void
  onFormat(): void
  onClear(): void
  onSearch?(): void
}

export function SqlCmdBar({
  actions, busy, hasSelection, runDisabled, explainDisabled, saveDisabled, sql,
  formatSelection, iconActions, dense = false, compact = false, keepResults, onToggleKeepResults, saveLabel = '保存到查询', entryActions, afterRun, runFileAction,
  onRun, onCancel, onExplain, onRunAll, onSave, onApply, onFormat, onClear, onSearch,
}: SqlCmdBarProps): ReactNode {
  // 主按钮定宽：运行/运行选中/停止 三态共用一个宽度，绝不因文案变化把命令条右侧顶开。
  // 2026-12-17 V8 定稿：卡头内 72×24；历史 96 宽仅保留给非卡头的嵌入场景。
  const primaryStyle: CSSProperties = dense
    ? { width: 72, minWidth: 72, maxWidth: 72, flex: '0 0 auto', paddingInline: 0, overflow: 'hidden', justifyContent: 'center' }
    : { width: 96, minWidth: 96, maxWidth: 96, flex: '0 0 auto', paddingInline: 0, overflow: 'hidden', justifyContent: 'center' }
  const cancelling = !!(busy && actions.cancel && onCancel)
  const runLabel = cancelling ? '停止' : hasSelection ? '运行选中' : '运行'
  const keepLabel = keepResults ? '保留上次结果：已开启' : '保留上次结果：已关闭'
  const [execMenu, setExecMenu] = useState<MenuAnchor>()
  // 除主「运行」以外的执行方式（运行 SQL 文件、运行全部、解释）统一收进一个展开按钮，不再各占一个工具条按钮。
  const execItems: { id: string; label: string; icon: ReactNode; disabled?: boolean; reason?: string; onClick(): void }[] = []
  if (runFileAction) execItems.push({
    id: 'run-file', label: '运行 SQL 文件…', icon: <FileText size={14} strokeWidth={1.6} aria-hidden="true" />,
    disabled: runFileAction.disabled, reason: runFileAction.disabledReason, onClick: runFileAction.onClick,
  })
  if (actions.runAll && onRunAll) execItems.push({
    id: 'run-all', label: '运行全部语句', icon: <ListChecks size={14} strokeWidth={1.6} aria-hidden="true" />,
    disabled: runDisabled, onClick: () => onRunAll(),
  })
  if (actions.explain && onExplain) execItems.push({
    id: 'explain', label: '解释 SQL', icon: <BookOpen size={14} strokeWidth={1.6} aria-hidden="true" />,
    disabled: explainDisabled, onClick: () => onExplain(),
  })
  const execToggle = execItems.length > 0 ? <>
    <IconButton className={`db-cmd-exec-toggle${dense ? ' db-cmd-icon' : ''}${execMenu ? ' is-open' : ''}`} label="更多执行方式"
      aria-haspopup="menu" aria-expanded={!!execMenu} onClick={event => setExecMenu({ element: event.currentTarget })}>
      <ChevronDown size={dense ? 14 : 15} strokeWidth={1.6} aria-hidden="true" />
    </IconButton>
    {execMenu && <MenuSurface anchor={execMenu} close={() => setExecMenu(undefined)} label="更多执行方式">
      {execItems.map(item => <button key={item.id} type="button" role="menuitem" disabled={item.disabled} title={item.disabled ? (item.reason || item.label) : undefined}
        onClick={() => { setExecMenu(undefined); item.onClick() }}>{item.icon}{item.label}</button>)}
    </MenuSurface>}
  </> : null
  if (!iconActions) return <><ResourceActions label="更多查询操作" items={[
    { id: 'run', fit: true, label: runLabel, priority: 'primary', visible: actions.run, disabled: cancelling ? false : runDisabled, style: primaryStyle, onClick: cancelling ? () => onCancel?.() : onRun },
    { id: 'run-file', label: '运行 SQL 文件…', icon: <FileText size={14} strokeWidth={1.6} aria-hidden="true" />, priority: 'overflow', visible: !!runFileAction, disabled: runFileAction?.disabled, disabledReason: runFileAction?.disabledReason, onClick: () => runFileAction?.onClick() },
    { id: 'format', label: formatSelection ? '格式化选中' : '格式化全文', visible: actions.format, disabled: busy, onClick: onFormat },
    { id: 'explain', label: '解释', visible: actions.explain && !!onExplain, disabled: explainDisabled, onClick: () => onExplain?.() },
    { id: 'all', label: '运行全部', priority: 'overflow', visible: actions.runAll, disabled: runDisabled, onClick: () => onRunAll?.() },
    { id: 'save', label: '保存', priority: 'overflow', visible: actions.save && !!onSave, disabled: saveDisabled, onClick: () => onSave?.() },
    { id: 'clear', label: '清空', priority: 'overflow', visible: actions.clear, disabled: busy || !sql, onClick: onClear },
    { id: 'search', label: '查找', priority: 'overflow', visible: !!onSearch, onClick: () => onSearch?.() },
    { id: 'apply', label: '复制到当前查询', visible: actions.applyToQuery && !!onApply, onClick: () => onApply?.() },
  ]} />{afterRun}</>
  if (dense) {
    const runButton = actions.run && (cancelling
      ? <Button variant="primary" className="db-cmd-run" style={primaryStyle} onClick={() => onCancel?.()}><Square size={10} strokeWidth={2.2} aria-hidden="true" /><FitLabel text={runLabel} /></Button>
      : <Button variant="primary" className="db-cmd-run" disabled={runDisabled} style={primaryStyle} onClick={onRun}><Play size={10} strokeWidth={2.2} aria-hidden="true" /><FitLabel text={runLabel} /></Button>)
    if (compact) return <>
      {runButton}
      {execToggle}
      {afterRun}
      <span className="db-cmd-sep" aria-hidden="true"><i /></span>
      <ResourceActions label="更多查询操作" items={[
        { id: 'format', label: formatSelection ? '格式化选中' : '格式化全文', priority: 'overflow', visible: actions.format, disabled: busy, onClick: onFormat },
        { id: 'save', label: saveLabel, priority: 'overflow', visible: actions.save && !!onSave, disabled: saveDisabled, onClick: () => onSave?.() },
        { id: 'keep', label: keepResults ? '取消保留上次结果' : '保留上次结果', priority: 'overflow', visible: !!onToggleKeepResults, onClick: () => onToggleKeepResults?.() },
        { id: 'clear', label: '清空', priority: 'overflow', visible: actions.clear, disabled: busy || !sql, onClick: onClear },
        { id: 'search', label: '查找', priority: 'overflow', visible: !!onSearch, onClick: () => onSearch?.() },
        { id: 'apply', label: '复制到当前查询', priority: 'overflow', visible: actions.applyToQuery && !!onApply, onClick: () => onApply?.() },
      ]} />
      {entryActions && <><span className="db-cmd-sep" aria-hidden="true"><i /></span>{entryActions}</>}
    </>
    return <>
      {runButton}
      {execToggle}
      {afterRun}
      <span className="db-cmd-sep" aria-hidden="true"><i /></span>
      {actions.format && <IconButton className="db-cmd-icon" label={formatSelection ? '格式化选中' : '格式化全文'} disabled={busy} onClick={onFormat}><AlignLeft size={14} strokeWidth={1.6} aria-hidden="true" /></IconButton>}
      {actions.save && onSave && <IconButton className="db-cmd-icon" label={saveLabel} disabled={saveDisabled} onClick={() => onSave?.()}><Save size={14} strokeWidth={1.6} aria-hidden="true" /></IconButton>}
      {(onToggleKeepResults || actions.clear || (actions.applyToQuery && onApply)) && <span className="db-cmd-sep" aria-hidden="true"><i /></span>}
      {onToggleKeepResults && <IconButton className={`db-cmd-icon db-icon-toggle db-sql-keep-result${keepResults ? ' is-on' : ''}`} label={keepLabel} aria-pressed={!!keepResults} onClick={onToggleKeepResults}>{keepResults ? <Pin size={14} strokeWidth={1.6} aria-hidden="true" /> : <PinOff size={14} strokeWidth={1.6} aria-hidden="true" />}</IconButton>}
      {actions.clear && <IconButton className="db-cmd-icon db-icon-danger" label="清空查询与结果" disabled={busy || !sql} onClick={onClear}><Eraser size={14} strokeWidth={1.6} aria-hidden="true" /></IconButton>}
      {onSearch && <IconButton className="db-cmd-icon" label="查找" onClick={() => onSearch()}><Search size={14} strokeWidth={1.6} aria-hidden="true" /></IconButton>}
      {actions.applyToQuery && onApply && <IconButton className="db-cmd-icon" label="复制到当前查询" onClick={() => onApply?.()}><ArrowUpLeft size={14} strokeWidth={1.6} aria-hidden="true" /></IconButton>}
      {entryActions && <><span className="db-cmd-sep" aria-hidden="true"><i /></span>{entryActions}</>}
    </>
  }
  return <>
    {actions.run && (cancelling
      ? <Button variant="primary" style={primaryStyle} onClick={() => onCancel?.()}><Square size={11} aria-hidden="true" /><FitLabel text={runLabel} /></Button>
      : <Button variant="primary" disabled={runDisabled} style={primaryStyle} onClick={onRun}><Play size={11} aria-hidden="true" /><FitLabel text={runLabel} /></Button>)}
    {execToggle}
    {afterRun}
    <span className="db-cmd-sep" aria-hidden="true"><i /></span>
    {actions.format && <IconButton label={formatSelection ? '格式化选中' : '格式化全文'} disabled={busy} onClick={onFormat}><AlignLeft size={15} strokeWidth={1.7} aria-hidden="true" /></IconButton>}
    {actions.save && onSave && <IconButton label="保存到查询" disabled={saveDisabled} onClick={() => onSave?.()}><Save size={15} strokeWidth={1.7} aria-hidden="true" /></IconButton>}
    {actions.clear && <IconButton label="清空查询与结果" disabled={busy || !sql} onClick={onClear}><Eraser size={15} strokeWidth={1.7} aria-hidden="true" /></IconButton>}
    {onSearch && <IconButton label="查找" onClick={() => onSearch()}><Search size={15} strokeWidth={1.7} aria-hidden="true" /></IconButton>}
    {actions.applyToQuery && onApply && <IconButton label="复制到当前查询" onClick={() => onApply?.()}><ArrowUpLeft size={15} aria-hidden="true" /></IconButton>}
  </>
}