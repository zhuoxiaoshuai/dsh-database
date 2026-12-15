import { AlignLeft, ArrowUpLeft, BookOpen, Eraser, ListChecks, Play, Save, Square } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { Button, IconButton } from './workspace/parts/controls/button.tsx'
import { FitLabel } from './workspace/parts/controls/fit-label.tsx'
import { ResourceActions } from './workspace/parts/controls/resource-actions.tsx'
import type { SqlQueryActions } from './sql-run-workspace.tsx'

/**
 * 查询动作条的三种呈现共用同一份动作定义：
 * - icon 平铺（`iconActions`，sql-workspace-tab 用它）
 * - 菜单直接区（`ResourceActions` 按容器宽度取 1/2/3 个）
 * - 溢出菜单（其余动作）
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
  formatSelection, iconActions, onRun, onCancel, onExplain, onRunAll, onSave, onApply, onFormat, onClear,
}: SqlCmdBarProps): ReactNode {
  // 主按钮定宽：运行/运行选中/停止 三态共用一个宽度，绝不因文案变化把命令条右侧顶开。
  // 历史：2026-11-16 用户要求按钮缩小 1/3，定宽 min-width 48 挡不住四字文案，选词后长到 58（2026-11-23 反馈）。
  // 2026-12-12 设计稿把主按钮放到 96 并锁定 width/min/max 三值：无选区「运行」（等于跑全部）、
  // 有选区「运行选中」、执行中「停止」，三条文案同宽，右侧图标与环境选择永不位移。
  const primaryStyle: CSSProperties = { width: 96, minWidth: 96, maxWidth: 96, flex: '0 0 auto', paddingInline: 0, overflow: 'hidden', justifyContent: 'center' }
  const cancelling = !!(busy && actions.cancel && onCancel)
  const runLabel = cancelling ? '停止' : hasSelection ? '运行选中' : '运行'
  if (!iconActions) return <ResourceActions label="更多查询操作" items={[
    { id: 'run', fit: true, label: runLabel, priority: 'primary', visible: actions.run, disabled: cancelling ? false : runDisabled, style: primaryStyle, onClick: cancelling ? () => onCancel?.() : onRun },
    { id: 'format', label: formatSelection ? '格式化选中' : '格式化全文', visible: actions.format, disabled: busy, onClick: onFormat },
    { id: 'explain', label: '解释', visible: actions.explain && !!onExplain, disabled: explainDisabled, onClick: () => onExplain?.() },
    { id: 'all', label: '运行全部', priority: 'overflow', visible: actions.runAll, disabled: runDisabled, onClick: () => onRunAll?.() },
    { id: 'save', label: '保存', priority: 'overflow', visible: actions.save && !!onSave, disabled: saveDisabled, onClick: () => onSave?.() },
    { id: 'clear', label: '清空', priority: 'overflow', visible: actions.clear, disabled: busy || !sql, onClick: onClear },
    { id: 'apply', label: '复制到当前查询', visible: actions.applyToQuery && !!onApply, onClick: () => onApply?.() },
  ]} />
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
    <span className="db-cmd-sep" aria-hidden="true"><i /></span>
  </>
}

