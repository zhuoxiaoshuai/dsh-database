/** 对象页筛选条件的纯逻辑：与后端 BrowseRequest.filters 的契约一一对应。
 *  宿主侧（src/host/browse.mjs）接受的操作符是固定集合，值一律参数化，最多 8 条。 */

export type ObjectFilterOperator = 'eq' | 'ne' | 'gt' | 'lt' | 'gte' | 'lte' | 'contains' | 'null'

export type ObjectFilterCondition = {
  /** 本地稳定 id，只用于 React key 与行内操作，不进请求。 */
  id: string
  column: string
  operator: ObjectFilterOperator
  value: string
}

export type BrowseFilter = { column: string; operator: string; value: string }

/** 宿主 buildBrowse 的上限：一次最多 8 条条件。 */
export const OBJECT_FILTER_LIMIT = 8

export const OBJECT_FILTER_OPERATORS: readonly ObjectFilterOperator[] = ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'contains', 'null']

export const OBJECT_FILTER_OPERATOR_LABELS: Record<ObjectFilterOperator, string> = {
  eq: '=',
  ne: '≠',
  gt: '>',
  lt: '<',
  gte: '≥',
  lte: '≤',
  contains: '包含',
  null: '为空',
}

const NUMERIC_TYPES = /^(tiny|small|medium|big)?int\b|^(decimal|numeric|float|double|real|number|serial|bigserial|money)\b/
const TEMPORAL_TYPES = /^(date|time|datetime|timestamp|year|interval)\b/
const TEXT_TYPES = /^(char|varchar|nvarchar|nchar|text|tinytext|mediumtext|longtext|clob|nclob|enum|set|json|jsonb|uuid|citext|name)\b/
const BINARY_TYPES = /^(binary|varbinary|blob|tinyblob|mediumblob|longblob|bytea|image|raw)\b/

const COMPARABLE: ObjectFilterOperator[] = ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'null']
const TEXTUAL: ObjectFilterOperator[] = ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'contains', 'null']
const BINARY: ObjectFilterOperator[] = ['null']

/**
 * 某列可用的操作符：优先用宿主下发的白名单（MaintenanceCapability.columns[].capabilities.filters），
 * 缺省按列类型推断——只影响下拉里给什么选项，最终校验仍在宿主。
 */
export function operatorsForType(type: string | undefined, whiteList?: readonly string[]): ObjectFilterOperator[] {
  const allowed = (whiteList || []).filter((item): item is ObjectFilterOperator => (OBJECT_FILTER_OPERATORS as readonly string[]).includes(item))
  if (allowed.length) return OBJECT_FILTER_OPERATORS.filter(operator => allowed.includes(operator))
  const normalized = String(type || '').trim().toLowerCase()
  if (!normalized) return COMPARABLE
  if (BINARY_TYPES.test(normalized)) return BINARY
  if (TEXT_TYPES.test(normalized)) return TEXTUAL
  if (NUMERIC_TYPES.test(normalized) || TEMPORAL_TYPES.test(normalized)) return COMPARABLE
  return COMPARABLE
}

/** 「为空」不需要值；其余条件没有值就不算生效。 */
export function operatorNeedsValue(operator: ObjectFilterOperator): boolean {
  return operator !== 'null'
}

/** 新条件默认用第一个可用列与该列的默认操作符，避免出现空下拉。 */
export function defaultCondition(id: string, column: string, type?: string, whiteList?: readonly string[]): ObjectFilterCondition {
  const operators = operatorsForType(type, whiteList)
  const operator = operators.includes('eq') ? 'eq' : operators[0] || 'eq'
  return { id, column, operator, value: '' }
}

export type ConditionUsage = {
  /** 真正会发出去的条件（列已选、需要值的已填）。 */
  usable: ObjectFilterCondition[]
  /** 缺值的条件条数：用于提示，不阻断其它条件生效。 */
  incomplete: number
  /** 超出宿主上限的部分。 */
  overflow: number
}

export function conditionUsage(conditions: readonly ObjectFilterCondition[], limit = OBJECT_FILTER_LIMIT): ConditionUsage {
  const usable: ObjectFilterCondition[] = []
  let incomplete = 0
  for (const condition of conditions) {
    if (!condition.column.trim()) { incomplete += 1; continue }
    if (operatorNeedsValue(condition.operator) && condition.value === '') { incomplete += 1; continue }
    usable.push(condition)
  }
  return {
    usable: usable.slice(0, limit),
    incomplete,
    overflow: Math.max(0, usable.length - limit),
  }
}

/** 条件 → 宿主 filters。id 丢弃，顺序保留（AND 语义，顺序不影响结果，但保持可读）。 */
export function toBrowseFilters(conditions: readonly ObjectFilterCondition[], limit = OBJECT_FILTER_LIMIT): BrowseFilter[] {
  return conditionUsage(conditions, limit).usable.map(condition => ({
    column: condition.column,
    operator: condition.operator,
    value: operatorNeedsValue(condition.operator) ? condition.value : '',
  }))
}

/** 结构签名：切换条件是否等于已应用的条件下发筛选，都靠它比较（不含 id）。 */
export function filterSignature(conditions: readonly ObjectFilterCondition[], limit = OBJECT_FILTER_LIMIT): string {
  return JSON.stringify(toBrowseFilters(conditions, limit))
}

/** 底栏一行摘要；空条件返回空串，由调用方决定是否显示。 */
export function describeFilters(conditions: readonly ObjectFilterCondition[], limit = OBJECT_FILTER_LIMIT): string {
  const usable = conditionUsage(conditions, limit).usable
  if (!usable.length) return ''
  return usable
    .map(condition => `${condition.column} ${OBJECT_FILTER_OPERATOR_LABELS[condition.operator]}${operatorNeedsValue(condition.operator) ? ' ' + condition.value : ''}`)
    .join(' · ')
}

/** 把列清单整理成下拉项：去重、保序、跳过无名字段。 */
export function filterableColumns<T extends { name?: unknown; type?: unknown }>(columns: readonly T[] | undefined): { name: string; type: string }[] {
  const seen = new Set<string>()
  const list: { name: string; type: string }[] = []
  for (const column of columns || []) {
    const name = typeof column.name === 'string' ? column.name.trim() : ''
    if (!name || seen.has(name)) continue
    seen.add(name)
    list.push({ name, type: typeof column.type === 'string' ? column.type : '' })
  }
  return list
}
