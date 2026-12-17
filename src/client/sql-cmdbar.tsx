import { AlignLeft, ArrowUpLeft, BookOpen, Eraser, ListChecks, Pin, PinOff, Play, Save, Square } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { Button, IconButton } from './workspace/parts/controls/button.tsx'
import { FitLabel } from './workspace/parts/controls/fit-label.tsx'
import { ResourceActions } from './workspace/parts/controls/resource-actions.tsx'
import type { SqlQueryActions } from './sql-run-workspace.tsx'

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
  /** 卡片窄档（<620px）：只留运行 + 解释 + 更多查询操作菜单。 */
  compact?: boolean
  keepResults?: boolean
  onToggleKeepResults?(): void
  /** 绑定态为「保存」，无绑定态为「保存到查询」。 */
  saveLabel?: string
  /** 条目组（详情 / 相似），紧跟在「置顶 · 清空」之后。 */
  entryActions?: ReactNode
  onRun(): void
  onCancel?(): void
  onExplain?(): void
  onRunAll?(): void
  onSave?(): void
  onApply?(): void
  onFormat(): void
  onClear(): void
}

export function SqlCmdBar({
  actions, busy, hasSelection, runDisabled, explainDisabled, saveDisabled, sql,
  formatSelection, iconActions, dense = false, compact = false, keepResults, onToggleKeepResults, saveLabel = '保存到查询', entryActions,
  onRun, onCancel, onExplain, onRunAll, onSave, onApply, onFormat, onClear,
}: SqlCmdBarProps): ReactNode {
  // 主按钮定宽：运行/运行选中/停止 三态共用一个宽度，绝不因文案变化把命令条右侧顶开。
  // 2026-12-17 V8 定稿：卡头内 72×24；历史 96 宽仅保留给非卡头的嵌入场景。
  const primaryStyle: CSSProperties = dense
    ? { width: 72, minWidth: 72, maxWidth: 72, flex: '0 0 auto', paddingInline: 0, overflow: 'hidden', justifyContent: 'center' }
    : { width: 96, minWidth: 96, maxWidth: 96, flex: '0 0 auto', paddingInline: 0, overflow: 'hidden', justifyContent: 'center' }
  const cancelling = !!(busy && actions.cancel && onCancel)
  const runLabel = cancelling ? '停止' : hasSelection ? '运行选中' : '运行'
  const keepLabel = keepResults ? '保留上次结果：已开启' : '保留上次结果：已关闭'
  if (!iconActions) return <ResourceActions label="更多查询操作" items={[
    { id: 'run', fit: true, label: runLabel, priority: 'primary', visible: actions.run, disabled: cancelling ? false : runDisabled, style: primaryStyle, onClick: cancelling ? () => onCancel?.() : onRun },
    { id: 'format', label: formatSelection ? '格式化选中' : '格式化全文', visible: actions.format, disabled: busy, onClick: onFormat },
    { id: 'explain', label: '解释', visible: actions.explain && !!onExplain, disabled: explainDisabled, onClick: () => onExplain?.() },
    { id: 'all', label: '运行全部', priority: 'overflow', visible: actions.runAll, disabled: runDisabled, onClick: () => onRunAll?.() },
    { id: 'save', label: '保存', priority: 'overflow', visible: actions.save && !!onSave, disabled: saveDisabled, onClick: () => onSave?.() },
    { id: 'clear', label: '清空', priority: 'overflow', visible: actions.clear, disabled: busy || !sql, onClick: onClear },
    { id: 'apply', label: '复制到当前查询', visible: actions.applyToQuery && !!onApply, onClick: () => onApply?.() },
  ]} />
  if (dense) {
    const runButton = actions.run && (cancelling
      ? <Button variant="primary" className="db-cmd-run" style={primaryStyle} onClick={() => onCancel?.()}><Square size={10} strokeWidth={2.2} aria-hidden="true" /><FitLabel text={runLabel} /></Button>
      : <Button variant="primary" className="db-cmd-run" disabled={runDisabled} style={primaryStyle} onClick={onRun}><Play size={10} strokeWidth={2.2} aria-hidden="true" /><FitLabel text={runLabel} /></Button>)
    if (compact) return <>
      {runButton}
      <span className="db-cmd-sep" aria-hidden="true"><i /></span>
      {actions.explain && onExplain && <IconButton className="db-cmd-icon" label="解释 SQL" disabled={explainDisabled} onClick={() => onExplain?.()}><BookOpen size={14} strokeWidth={1.6} aria-hidden="true" /></IconButton>}
      <ResourceActions label="更多查询操作" items={[
        { id: 'format', label: formatSelection ? '格式化选中' : '格式化全文', priority: 'overflow', visible: actions.format, disabled: busy, onClick: onFormat },
        { id: 'all', label: '运行全部', priority: 'overflow', visible: actions.runAll, disabled: runDisabled, onClick: () => onRunAll?.() },
        { id: 'save', label: saveLabel, priority: 'overflow', visible: actions.save && !!onSave, disabled: saveDisabled, onClick: () => onSave?.() },
        { id: 'keep', label: keepResults ? '取消保留上次结果' : '保留上次结果', priority: 'overflow', visible: !!onToggleKeepResults, onClick: () => onToggleKeepResults?.() },
        { id: 'clear', label: '清空', priority: 'overflow', visible: actions.clear, disabled: busy || !sql, onClick: onClear },
        { id: 'apply', label: '复制到当前查询', priority: 'overflow', visible: actions.applyToQuery && !!onApply, onClick: () => onApply?.() },
      ]} />
      {entryActions && <><span className="db-cmd-sep" aria-hidden="true"><i /></span>{entryActions}</>}
    </>
    return <>
      {runButton}
      <span className="db-cmd-sep" aria-hidden="true"><i /></span>
      {actions.explain && onExplain && <IconButton className="db-cmd-icon" label="解释 SQL" disabled={explainDisabled} onClick={() => onExplain?.()}><BookOpen size={14} strokeWidth={1.6} aria-hidden="true" /></IconButton>}
      {actions.format && <IconButton className="db-cmd-icon" label={formatSelection ? '格式化选中' : '格式化全文'} disabled={busy} onClick={onFormat}><AlignLeft size={14} strokeWidth={1.6} aria-hidden="true" /></IconButton>}
      {actions.runAll && <IconButton className="db-cmd-icon" label="运行全部语句" disabled={runDisabled} onClick={() => onRunAll?.()}><ListChecks size={14} strokeWidth={1.6} aria-hidden="true" /></IconButton>}
      {actions.save && onSave && <IconButton className="db-cmd-icon" label={saveLabel} disabled={saveDisabled} onClick={() => onSave?.()}><Save size={14} strokeWidth={1.6} aria-hidden="true" /></IconButton>}
      {(onToggleKeepResults || actions.clear || (actions.applyToQuery && onApply)) && <span className="db-cmd-sep" aria-hidden="true"><i /></span>}
      {onToggleKeepResults && <IconButton className={`db-cmd-icon db-icon-toggle db-sql-keep-result${keepResults ? ' is-on' : ''}`} label={keepLabel} aria-pressed={!!keepResults} onClick={onToggleKeepResults}>{keepResults ? <Pin size={14} strokeWidth={1.6} aria-hidden="true" /> : <PinOff size={14} strokeWidth={1.6} aria-hidden="true" />}</IconButton>}
      {actions.clear && <IconButton className="db-cmd-icon db-icon-danger" label="清空查询与结果" disabled={busy || !sql} onClick={onClear}><Eraser size={14} strokeWidth={1.6} aria-hidden="true" /></IconButton>}
      {actions.applyToQuery && onApply && <IconButton className="db-cmd-icon" label="复制到当前查询" onClick={() => onApply?.()}><ArrowUpLeft size={14} strokeWidth={1.6} aria-hidden="true" /></IconButton>}
      {entryActions && <><span className="db-cmd-sep" aria-hidden="true"><i /></span>{entryActions}</>}
    </>
  }
  return <>
    {actions.run && (cancelling
      ? <Button variant="primary" style={primaryStyle} onClick={() => onCancel?.()}><Square size={11} aria-hidden="true" /><FitLabel text={runLabel} /></Button>
      : <Button variant="primary" disabled={runDisabled} style={primaryStyle} onClick={onRun}><Play size={11} aria-hidden="true" /><FitLabel text={runLabel} /></Button>)}
    <span className="db-cmd-sep" aria-hidden="true"><i /></span>
    {actions.explain && onExplain && <IconButton label="解释" disabled={explainDisabled} onClick={() => onExplain?.()}><BookOpen size={15} strokeWidth={1.7} aria-hidden="true" /></IconButton>}
    {actions.format && <IconButton label={formatSelection ? '格式化选中' : '格式化全文'} disabled={busy} onClick={onFormat}><AlignLeft size={15} strokeWidth={1.7} aria-hidden="true" /></IconButton>}
    {actions.runAll && <IconButton label="运行全部语句" disabled={runDisabled} onClick={() => onRunAll?.()}><ListChecks size={15} strokeWidth={1.7} aria-hidden="true" /></IconButton>}
    {actions.save && onSave && <IconButton label="保存到查询" disabled={saveDisabled} onClick={() => onSave?.()}><Save size={15} strokeWidth={1.7} aria-hidden="true" /></IconButton>}
    {actions.clear && <IconButton label="清空查询与结果" disabled={busy || !sql} onClick={onClear}><Eraser size={15} strokeWidth={1.7} aria-hidden="true" /></IconButton>}
    {actions.applyToQuery && onApply && <IconButton label="复制到当前查询" onClick={() => onApply?.()}><ArrowUpLeft size={15} aria-hidden="true" /></IconButton>}
  </>
}