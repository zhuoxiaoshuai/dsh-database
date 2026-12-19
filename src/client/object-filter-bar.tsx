import React from 'react'
import { Filter, Plus, RefreshCw, X } from 'lucide-react'
import { assistNativeInputKeyDown } from './workspace/parts/controls/native-input-assist.ts'
import {
  OBJECT_FILTER_LIMIT,
  OBJECT_FILTER_OPERATOR_LABELS,
  conditionUsage,
  defaultCondition,
  operatorNeedsValue,
  operatorsForType,
  type ObjectFilterCondition,
} from '../shared/object-filters.ts'

export type ObjectFilterColumn = { name: string; type: string; operators?: readonly string[] }

/**
 * 对象页卡头的筛选条：条件由「列 · 操作符 · 值」三段拼出来，值才需要打字。
 * 完全受控——条件、SQL 草稿、模式都由对象页持有，组件只负责渲染与就地编辑。
 */
export function ObjectFilterBar({
  columns, conditions, sqlMode, sql, busy, appliedSignature, currentSignature, exportActions,
  onConditionsChange, onSqlChange, onSqlModeChange, onApply, onClear, onRefresh,
}: {
  columns: readonly ObjectFilterColumn[]
  conditions: readonly ObjectFilterCondition[]
  /** 裸表达式模式：给确实需要手写 WHERE 的场景留的备选，不是默认入口。 */
  sqlMode: boolean
  sql: string
  busy: boolean
  /** 结果区右侧的导出动作组（沿用结果头同一个组件）。 */
  exportActions?: React.ReactNode
  /** 已应用条件签名：用来判断当前条件是否与网格里的结果一致。 */
  appliedSignature: string
  /** 当前条件签名。 */
  currentSignature: string
  onConditionsChange(next: ObjectFilterCondition[]): void
  onSqlChange(sql: string): void
  onSqlModeChange(on: boolean): void
  onApply(): void
  onClear(): void
  onRefresh(): void
}) {
  const usage = conditionUsage(conditions)
  const count = usage.usable.length
  const canApply = !busy && (sqlMode ? true : count > 0)
  const canClear = !busy && (conditions.length > 0 || !!sql || (appliedSignature !== '[]' && appliedSignature !== ''))
  // 只在「已经把条件敲进去、但还没点筛选」时提醒；空条件与已应用结果不一致不提示（那是清空该做的事）。
  const pendingFilter = !sqlMode && !!currentSignature && currentSignature !== appliedSignature

  const patch = (id: string, next: Partial<ObjectFilterCondition>) => {
    onConditionsChange(conditions.map(condition => condition.id === id ? { ...condition, ...next } : condition))
  }
  const changeColumn = (id: string, name: string) => {
    const column = columns.find(item => item.name === name)
    const operators = operatorsForType(column?.type, column?.operators)
    const current = conditions.find(condition => condition.id === id)
    patch(id, {
      column: name,
      operator: current && operators.includes(current.operator) ? current.operator : operators[0] || 'eq',
    })
  }
  const changeOperator = (id: string, operator: ObjectFilterCondition['operator']) => patch(id, { operator })
  const addCondition = () => {
    if (conditions.length >= OBJECT_FILTER_LIMIT || !columns.length) return
    const used = new Set(conditions.map(condition => condition.column))
    const next = columns.find(column => !used.has(column.name)) || columns[0]
    onConditionsChange([...conditions, defaultCondition(crypto.randomUUID(), next.name, next.type, next.operators)])
  }
  const removeCondition = (id: string) => onConditionsChange(conditions.filter(condition => condition.id !== id))

  return <div className="db-object-filterbar">
    <div className="db-object-filter-label">
      <Filter size={13} strokeWidth={1.7} aria-hidden="true" />
      <span>筛选</span>
    </div>
    {sqlMode
      ? <div className="db-object-filter-sql">
          <input aria-label="筛选表达式" className="db-object-filter-sql-input" value={sql} spellCheck={false}
            placeholder="status = 1 AND username LIKE '%test%'" onChange={event => onSqlChange(event.target.value)}
            onKeyDown={event => { assistNativeInputKeyDown(event, sql, onSqlChange) }} />
        </div>
      : <div className="db-object-filter-conds">
          {conditions.map((condition, index) => {
            const column = columns.find(item => item.name === condition.column)
            const operators = operatorsForType(column?.type, column?.operators)
            const list = operators.includes(condition.operator) ? operators : [condition.operator, ...operators]
            return <div className="db-object-filter-cond" key={condition.id}>
              <select aria-label={`第 ${index + 1} 个条件的字段`} className="db-object-filter-column" value={condition.column}
                onChange={event => changeColumn(condition.id, event.target.value)}>
                {!column && <option value={condition.column}>{condition.column || '选择字段'}</option>}
                {columns.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
              </select>
              <select aria-label={`第 ${index + 1} 个条件的操作符`} className="db-object-filter-operator" value={condition.operator}
                onChange={event => changeOperator(condition.id, event.target.value as ObjectFilterCondition['operator'])}>
                {list.map(operator => <option key={operator} value={operator}>{OBJECT_FILTER_OPERATOR_LABELS[operator]}</option>)}
              </select>
              {operatorNeedsValue(condition.operator)
                ? <input aria-label={`第 ${index + 1} 个条件的值`} className="db-object-filter-value" value={condition.value} spellCheck={false}
                    placeholder={condition.operator === 'contains' ? '包含的文本' : '值'}
                    onChange={event => patch(condition.id, { value: event.target.value })}
                    onKeyDown={event => {
                      if (assistNativeInputKeyDown(event, condition.value, value => patch(condition.id, { value }))) return
                      if (event.key === 'Enter') { event.preventDefault(); if (!busy) onApply() }
                    }} />
                : <span className="db-object-filter-value is-blank" aria-hidden="true">—</span>}
              <button type="button" className="db-object-filter-kill" aria-label={`删除条件 ${index + 1}`}
                title="删除条件" onClick={() => removeCondition(condition.id)}>
                <X size={11} strokeWidth={1.8} aria-hidden="true" />
              </button>
            </div>
          })}
          {!conditions.length && <button type="button" className="db-object-filter-add is-empty" onClick={addCondition} disabled={!columns.length}>
            <Plus size={12} strokeWidth={1.8} aria-hidden="true" /><span>条件</span>
          </button>}
          {!!conditions.length && <button type="button" className="db-object-filter-add" onClick={addCondition}
            disabled={conditions.length >= OBJECT_FILTER_LIMIT} title={conditions.length >= OBJECT_FILTER_LIMIT ? `一次最多 ${OBJECT_FILTER_LIMIT} 条条件` : '添加条件'}>
            <Plus size={12} strokeWidth={1.8} aria-hidden="true" /><span>条件</span>
          </button>}
        </div>}
    <div className="db-object-filter-actions">
      {usage.incomplete > 0 && <span className="db-object-filter-note" role="status">{usage.incomplete} 条待填值</span>}
      {pendingFilter && <span className="db-object-filter-note" role="status">条件已改，待筛选</span>}
      <button type="button" className="db-object-filter-toggle" aria-pressed={sqlMode} title="用 SQL 表达式筛选"
        onClick={() => onSqlModeChange(!sqlMode)}>SQL</button>
      <button type="button" className="db-object-filter-apply" disabled={!canApply} onClick={onApply}>
        {busy ? '筛选中' : count ? `筛选 ${count}` : '筛选'}
      </button>
      <button type="button" className="db-object-filter-clear" disabled={!canClear} onClick={onClear}>清空</button>
      <span className="db-object-filter-sep" aria-hidden="true" />
      <button type="button" className="db-object-filter-icon" aria-label="刷新" title="刷新" disabled={busy} onClick={onRefresh}>
        <RefreshCw size={13} strokeWidth={1.7} className={busy ? 'db-spin' : undefined} aria-hidden="true" />
      </button>
      {exportActions}
    </div>
  </div>
}
