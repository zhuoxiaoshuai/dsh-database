import { authorizeSelect, quoteIdentifier, splitStatements } from './query-policy.mjs'
import { DEFAULT_QUERY_PAGE_SIZE } from './shared/limits.mjs'
import { getSqlDialect } from './dialects/registry.mjs'
import { resolvePrimaryKeys } from '../shared/primary-keys.mjs'
export function buildBrowse(dialect, input, metadata) {
  const sqlDialect = getSqlDialect(dialect)
  const quote = value => quoteIdentifier(dialect, value)
  const page = input.page ?? 0
  if (!Number.isInteger(page) || page < 0 || page > 10000 || !metadata.columns?.length || metadata.truncated) throw new Error('目标结构或分页无效。')
  const byName = new Map(metadata.columns.map(c => [c.name, c]))
  const names = new Set(metadata.columns.map(c => c.name)), params = [], predicates = []
  if (!Array.isArray(input.filters ?? []) || (input.filters?.length ?? 0) > 8) throw new Error('最多支持 8 个筛选条件。')
  for (const filter of input.filters || []) {
    if (!names.has(filter.column)) throw new Error('筛选字段不存在。')
    if (filter.operator === 'null') { predicates.push(quote(filter.column) + ' IS NULL'); continue }
    const operators = { eq: '=', ne: '<>', gt: '>', lt: '<', gte: '>=', lte: '<=', contains: 'LIKE' }
    if (!Object.hasOwn(operators, filter.operator) || typeof filter.value !== 'string' || filter.value.length > 4096) throw new Error('筛选条件无效。')
    const column = byName.get(filter.column)
    const value = filter.operator === 'contains' ? '%' + filter.value.replaceAll('!', '!!').replaceAll('%', '!%').replaceAll('_', '!_') + '%' : filter.value
    const transformed = sqlDialect.filterBind(column, value, sqlDialect.bindPlaceholder(params.length + 1), filter.operator)
    params.push(transformed.value)
    predicates.push(`${quote(filter.column)} ${operators[filter.operator]} ${transformed.expression}${filter.operator === 'contains' ? " ESCAPE '!'" : ''}`)
  }
  const primary = resolvePrimaryKeys(dialect, metadata)
  const order = []
  if (input.sort?.column && sqlDialect.columnCapabilities && !sqlDialect.columnCapabilities(byName.get(input.sort.column)).sortable) throw new Error('该字段类型不支持排序。')
  if (input.sort?.column) { if (!names.has(input.sort.column) || !['ASC', 'DESC'].includes(input.sort.direction)) throw new Error('排序条件无效。'); order.push(`${quote(input.sort.column)} ${input.sort.direction}`) }
  for (const column of primary) if (column !== input.sort?.column) order.push(quote(column) + ' ASC')
  // 分页语法由各方言的 limitClause 实现；缺失时显式拒绝，不生成无分页的“伪分页”SQL。
  if (typeof sqlDialect.limitClause !== 'function') throw new Error('当前数据源不支持服务端分页。')
  const fetchSize = DEFAULT_QUERY_PAGE_SIZE + 1
  const offset = page * DEFAULT_QUERY_PAGE_SIZE
  const orderTail = sqlDialect.pageClauseNeedsOrder === true && !order.length ? ' ORDER BY (SELECT NULL)' : ''
  const sql = `SELECT ${[...names].map(name=>sqlDialect.projectColumn?sqlDialect.projectColumn(byName.get(name),quote):quote(name)).join(', ')} FROM ${quote(input.schema)}.${quote(input.table)}${predicates.length ? ' WHERE ' + predicates.join(' AND ') : ''}${order.length ? ' ORDER BY ' + order.join(', ') : ''}${orderTail} ${sqlDialect.limitClause(fetchSize, offset)}`
  const projectedTypes=sqlDialect.projectColumn?Object.fromEntries(metadata.columns.filter(column=>sqlDialect.columnCapabilities(column).kind==='xml').map(column=>[column.name,column.type])):undefined
  return { sql, params, schema: input.schema, limit: DEFAULT_QUERY_PAGE_SIZE, ...(projectedTypes&&Object.keys(projectedTypes).length?{projectedTypes}:{}),warning: primary.length ? '使用主键补齐排序；并发增删仍可能使不同页发生变化。' : '未发现可靠唯一键，分页可能重复或遗漏；建议显式选择稳定排序。' }
}

// Calls outside this set may invoke a stored function with side effects.
const FILTER_PARENTHESIS_PREFIXES = new Set([
  'AND','OR','NOT','IN','EXISTS','ANY','SOME','ALL','WHERE','HAVING','ON','FROM','JOIN','AS','SELECT','WHEN','THEN','ELSE',
  'ABS','CEIL','CEILING','FLOOR','ROUND','TRUNC','MOD','POWER','SQRT','SIGN',
  'AVG','COUNT','MIN','MAX','SUM','COALESCE','NULLIF','NVL','NVL2','IF','IFNULL',
  'LOWER','UPPER','LENGTH','CHAR_LENGTH','TRIM','LTRIM','RTRIM','SUBSTR','SUBSTRING','REPLACE','CONCAT','INSTR','LOCATE',
  'CAST','CONVERT','TO_CHAR','TO_DATE','TO_TIMESTAMP','TO_NUMBER','EXTRACT','DATE','DATE_FORMAT','REGEXP_LIKE',
  'CHAR','VARCHAR','VARCHAR2','DECIMAL','NUMERIC','NUMBER','TIMESTAMP','DATETIME',
])
// Keep the predicate inside its generated parentheses before asking the dialect
// parser to validate the complete query. Ambiguous quoting fails closed.
export async function buildFilteredBrowse(dialect, input) {
  const invalid = () => new Error('无法验证表格筛选。请修正表达式，或在查询页手动执行。')
  const quote = name => quoteIdentifier(dialect, name, {maxLength:128,rejectControls:true,requireNonWhitespace:true})
  const page = input.page ?? 0
  if (input.filters !== undefined || typeof input.filterSql !== 'string' || input.filterSql.length > 4096 ||
      !Number.isInteger(page) || page < 0 || page > 10000) throw invalid()
  const filter = input.filterSql.trim()
  if (filter.includes(String.fromCharCode(92))) throw invalid()
  const tokens = /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|[A-Za-z0-9_$\u0080-\u{10FFFF}]+|--|\/\*|:=|\s+|./gsu
  let depth = 0
  const forbidden = new Set(['INTO','UPDATE','LOCK','SHARE','NEXTVAL','GET_LOCK','RELEASE_LOCK','RELEASE_ALL_LOCKS','LOAD_FILE','SLEEP','BENCHMARK'])
  let previous = '', beforePrevious = ''
  for (const token of filter.match(tokens) || []) {
    if (/^\s+$/.test(token)) continue
    if (token === '(') {
      if (/^[A-Za-z0-9_$"`\u0080-\u{10FFFF}]/u.test(previous) && (beforePrevious === '.' || !/^[A-Za-z_]+$/.test(previous) || !FILTER_PARENTHESIS_PREFIXES.has(previous.toUpperCase()))) throw invalid()
      depth++
    }
    else if (token === ')' && --depth < 0) throw invalid()
    else if ([59, 39, 34, 96, 92, 35].includes(token.charCodeAt(0)) && token.length === 1) throw invalid()
    else if (['--','/*',':=','@'].includes(token) || forbidden.has(token.toUpperCase()) ||
      (/^n?q$/i.test(previous) && token.startsWith("'"))) throw invalid()
    beforePrevious = previous
    previous = token
  }
  if (depth) throw invalid()
  const sort = input.sort
  if (sort && (!['ASC','DESC'].includes(sort.direction) || !sort.column)) throw invalid()
  const limit = DEFAULT_QUERY_PAGE_SIZE
  const sqlDialect = getSqlDialect(dialect)
  const clause = sqlDialect.limitClause(limit, page * limit)
  const orderTail = sqlDialect.pageClauseNeedsOrder === true && !sort ? ' ORDER BY (SELECT NULL)' : ''
  const sql = 'SELECT * FROM ' + quote(input.schema) + '.' + quote(input.table) +
    (filter ? ' WHERE (' + filter + ')' : '') +
    (sort ? ' ORDER BY ' + quote(sort.column) + ' ' + sort.direction : '') +
    orderTail + ' ' + clause
  if (filter) {
    try {
      if (splitStatements(sql, dialect).length !== 1) throw invalid()
      await authorizeSelect(dialect, sql, input.schema)
    } catch { throw invalid() }
  }
  return {sql, schema:input.schema, limit, warning:sort ? '' : '未指定排序，数据变化时分页可能重复或遗漏。'}
}
