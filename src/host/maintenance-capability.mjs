import { unavailableMaintenanceCapability as unavailable } from '../shared/maintenance-capability.mjs'
import { randomUUID } from 'node:crypto'
import { resolvePrimaryKeys } from '../shared/primary-keys.mjs'
import { resolveRowLocatorKeys } from '../shared/row-locator.mjs'
import { getDataSource } from './data-sources/sql-registry.mjs'
import { getSqlDialect } from './dialects/registry.mjs'
import { isBinaryColumnType } from './cell-value.mjs'
import { isGeneratedColumn, isHiddenColumn, viewColumnAllows } from '../shared/column-write-policy.mjs'
import { createFieldResolver } from '../shared/field-resolver.ts'
import { skipRegion } from '../shared/sql-lex.ts'
import { foldIdentifier, unquoteIdentifier as unquote } from '../shared/identifier-case.mjs'

const systemSchemas = new Set(['mysql', 'information_schema', 'performance_schema', 'sys', 'sysaux', 'system', 'xdb', 'outln'])


function withoutRegions(sql, dialect, markLiterals = false) {
  let out = '', i = 0
  while (i < sql.length) {
    const region = skipRegion(sql, i, dialect)
    if (region.kind) {
      out += region.kind === 'quotedIdent' ? sql.slice(i, region.index) : markLiterals && region.kind === 'string' ? '?' : ' '.repeat(region.index - i)
      i = region.index; continue
    }
    out += sql[i++]
  }
  return out
}

function topLevelIndex(sql, word, start = 0) {
  let depth = 0
  const upper = sql.toUpperCase()
  for (let i = start; i <= sql.length - word.length; i++) {
    if (sql[i] === '(') { depth++; continue }
    if (sql[i] === ')') { depth--; continue }
    if (depth !== 0 || upper.slice(i, i + word.length) !== word) continue
    const before = i ? upper[i - 1] : ' '
    const after = upper[i + word.length] || ' '
    if (!/[A-Z0-9_$#]/.test(before) && !/[A-Z0-9_$#]/.test(after)) return i
  }
  return -1
}

function splitTopLevel(text) {
  const values = []
  let depth = 0, start = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')') depth--
    else if (text[i] === ',' && depth === 0) { values.push(text.slice(start, i).trim()); start = i + 1 }
  }
  values.push(text.slice(start).trim())
  return values.filter(Boolean)
}

function maskNested(sql) {
  let out = '', depth = 0
  for (const ch of sql) {
    if (ch === '(') { depth++; out += ' '; continue }
    if (ch === ')') { depth = Math.max(0, depth - 1); out += ' '; continue }
    out += depth ? ' ' : ch
  }
  return out
}

function topLevelCall(sql, names) {
  const upper = sql.toUpperCase()
  let depth = 0
  for (let i = 0; i < sql.length; i++) {
    if (sql[i] === '(') { depth++; continue }
    if (sql[i] === ')') { depth = Math.max(0, depth - 1); continue }
    if (depth !== 0) continue
    for (const name of names) {
      if (!upper.startsWith(name, i)) continue
      if (i && /[A-Z0-9_$#]/.test(upper[i - 1])) continue
      let j = i + name.length
      while (j < sql.length && /\s/.test(sql[j])) j++
      if (sql[j] === '(') return true
    }
  }
  return false
}

const ident = String.raw`(?:"(?:[^"]|"")*"|` + '`(?:[^`]|``)*`' + String.raw`|\[(?:\]\]|[^\]])*\]|[A-Za-z_$#][\w$#]*)`

export async function analyzeQueryMaintenance(dialect, sql, resultColumns = [], { resultOrigin = false } = {}) {
  const source = String(sql || '')
  let statements
  try { statements = getDataSource(dialect).policy.splitStatements(source, dialect) } catch { return unavailable('query', '无法识别查询语句。') }
  if (!statements.length) return unavailable('query', '没有可分析的查询。')
  if (statements.length !== 1) return unavailable('query', '只能维护单条有效 SELECT 结果。')
  const cleaned = withoutRegions(statements[0], dialect, resultOrigin).trim()
  if (!cleaned) return unavailable('query', '没有可分析的查询。')
  if (/^WITH\b/i.test(cleaned)) return unavailable('query', 'CTE 查询结果统一只读。')
  if (!/^SELECT\b/i.test(cleaned)) return unavailable('query', '只有单条 SELECT 结果可以维护。')
  const outer = maskNested(cleaned)
  if (resultOrigin && (/\b(?:EXCEPT|SELECT)\b/i.test(cleaned.slice(6)) || (dialect === 'mysql' && sql.includes('/*!')))) return unavailable('query', '结果来源不明确。')
  if (/\b(?:UNION|INTERSECT|MINUS)\b/i.test(outer)) return unavailable('query', '集合查询结果来源不唯一。')
  if (/\bJOIN\b/i.test(outer)) return unavailable('query', 'JOIN 结果来自多张表。')
  if (/\bGROUP\s+BY\b|\bHAVING\b/i.test(outer) || topLevelCall(cleaned, ['AVG', 'COUNT', 'GROUP_CONCAT', 'LISTAGG', 'MAX', 'MIN', 'STDDEV', 'SUM', 'VARIANCE'])) {
    return unavailable('query', '聚合结果不是原始记录。')
  }
  if (topLevelCall(cleaned, ['OVER'])) return unavailable('query', '窗口函数结果不可维护。')

  const fromAt = topLevelIndex(cleaned, 'FROM', 6)
  if (fromAt < 0) return unavailable('query', '无法确定结果来源表。')
  const tailWords = ['WHERE', 'ORDER', 'LIMIT', 'OFFSET', 'FETCH', 'FOR']
    .map(word => topLevelIndex(cleaned, word, fromAt + 4)).filter(index => index >= 0)
  const fromEnd = tailWords.length ? Math.min(...tailWords) : cleaned.length
  const fromText = cleaned.slice(fromAt + 4, fromEnd).trim()
    .replace(/\s+(?:USE|FORCE|IGNORE)\s+(?:KEY|INDEX)(?:\s+FOR\s+(?:JOIN|ORDER\s+BY|GROUP\s+BY))?\s*\([^)]*\)/gi, '')
    .replace(/\s+PARTITION\s*\([^)]*\)/gi, '')
    .trim()
  if (fromText.includes(',')) return unavailable('query', '查询涉及多个基础表。')
  if (/^\(/.test(fromText) || /\bSELECT\b/i.test(fromText)) return unavailable('query', '派生表结果统一只读。')
  const tableMatch = fromText.match(new RegExp(`^(${ident})(?:\\s*\\.\\s*(${ident}))?(?:\\s+(?:AS\\s+)?(${ident}))?$`, 'i'))
  if (!tableMatch) return unavailable('query', '来源不是可确认的单一基础表。')
  const identifierCase = getSqlDialect(dialect).identifierCase
  const identifier = value => (resultOrigin || dialect === 'postgresql') && identifierCase !== 'preserve'
    ? foldIdentifier(identifierCase, value)
    : unquote(value)
  const schema = tableMatch[2] ? identifier(tableMatch[1]) : undefined
  const table = identifier(tableMatch[2] || tableMatch[1])
  const alias = tableMatch[3] ? unquote(tableMatch[3]) : undefined
  if (schema && systemSchemas.has(schema.toLowerCase())) return unavailable('query', '系统表统一只读。')

  // DISTINCT/ALL 只影响行去重，不改变列来源；先剥离修饰再映射真实字段。
  const projections = splitTopLevel(cleaned.slice(6, fromAt).trim().replace(/^(?:DISTINCTROW|DISTINCT|ALL)\b/i, '').trim())
  const columns = []
  let hasExpression = false
  for (let index = 0; index < projections.length; index++) {
    const part = projections[index]
    const star = part.match(new RegExp(`^(?:(${ident})\\s*\\.\\s*)?\\*$`, 'i'))
    if (star) {
      if (resultOrigin && projections.length !== 1) return unavailable('query', '无法对应混合通配符。')
      if (star[1] && ![alias, table].filter(Boolean).some(name => name.toLowerCase() === unquote(star[1]).toLowerCase())) {
        return unavailable('query', '通配符不属于目标基础表。')
      }
      for (const resultColumn of resultColumns) columns.push({ resultColumn, sourceColumn: resultColumn, editable: true })
      continue
    }
    const direct = part.match(new RegExp(`^(?:(${ident})\\s*\\.\\s*)?(${ident})(?:\\s+(?:AS\\s+)?(${ident}))?$`, 'i'))
    const resultColumn = resultColumns[index] || (direct ? identifier(direct[3] || direct[2]) : `#${index + 1}`)
    if (!direct || (direct[1] && ![alias, table].filter(Boolean).some(name => name.toLowerCase() === unquote(direct[1]).toLowerCase()))) {
      hasExpression = true
      columns.push({ resultColumn, editable: false, reason: '计算表达式不可编辑。' })
      continue
    }
    if (resultOrigin && (projections.length !== resultColumns.length
      || (identifierCase !== 'preserve' && resultColumn !== identifier(direct[3] || direct[2])))) {
      return unavailable('query', '无法对应原始字段。')
    }
    columns.push({ resultColumn, sourceColumn: identifier(direct[2]), editable: true })
  }
  const counts = new Map()
  const resultKey = name => dialect === 'postgresql' ? name : name.toLowerCase()
  for (const { resultColumn } of columns) {
    const key = resultKey(resultColumn)
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  for (const column of columns) if (counts.get(resultKey(column.resultColumn)) > 1) {
    column.editable = false
    column.reason = '结果列名重复，无法安全映射。'
  }
  return { source: 'query', schema, table, columns, hasExpression }
}

export function finalizeMaintenanceCapability({
  source, schema, table, dialect, metadata, shape, privileges = { insert: true, update: true, delete: true },
}) {
  const primaryKeys = resolvePrimaryKeys(dialect, metadata || {})
  const locatorKeys = resolveRowLocatorKeys(dialect, metadata || {})
  const rawColumns = metadata?.columns || []
  const identityColumns = rawColumns.filter(isGeneratedColumn).map(column => String(column.name))
  const fields = createFieldResolver(rawColumns, column => String(column.name), name => name.toLowerCase())
  const typePolicy = rawColumn => getSqlDialect(dialect).columnCapabilities?.(rawColumn)
  const writableSource = rawColumn => !rawColumn || (typePolicy(rawColumn)?.writable ?? true)
  const columns = (shape?.columns || rawColumns.map(column => ({ resultColumn: String(column.name), sourceColumn: String(column.name), editable: true }))).map(column => {
    const match = column.sourceColumn ? fields.resolve(column.sourceColumn) : undefined
    if (match?.status !== 'matched') return {
      ...column, sourceColumn: undefined, editable: false,
      reason: column.reason || (match?.status === 'ambiguous' ? '目标表字段名有歧义，无法匹配。' : '不是目标表的真实字段。'),
    }
    const rawColumn = match.field
    const sourceColumn = String(rawColumn.name)
    const policy = typePolicy(rawColumn)
    if (policy && !policy.writable) return {...column,sourceColumn,editable:false,reason:policy.reason}
    if (!policy && isBinaryColumnType(rawColumn?.type)) return { ...column, sourceColumn, editable: false, reason: '二进制字段只支持查看。' }
    if (!viewColumnAllows(metadata, sourceColumn, 'update')) return { ...column, sourceColumn, editable: false, reason: '该视图列不可更新。' }
    if (isGeneratedColumn(rawColumn)) return { ...column, sourceColumn, editable: false, reason: /auto_increment/i.test(String(rawColumn?.extra || '')) ? '自增列不可修改。' : '生成列不可修改。' }
    return { ...column, sourceColumn }
  })
  const resultPrimaryKeys = primaryKeys.map(key => {
    const match = fields.resolve(key)
    return match.status === 'matched' ? columns.find(column => column.sourceColumn === String(match.field.name))?.resultColumn : undefined
  }).filter(Boolean)
  const resultLocatorKeys = locatorKeys.flatMap(key => {
    const resultColumns = key.columns.map(column => {
      const match = fields.resolve(column)
      return match.status === 'matched'
        ? columns.find(item => item.sourceColumn === String(match.field.name))?.resultColumn
        : undefined
    })
    return resultColumns.length && resultColumns.every(Boolean) ? [{ ...key, columns: resultColumns }] : []
  })
  const directInsert = source === 'table' || !shape?.hasExpression
  // 安全定位只认完整主键或完整唯一键；无键表不再用整行旧值猜测 UPDATE/DELETE。
  const locatable = resultLocatorKeys.length > 0
  const canUpdate = privileges.update === true && locatable && columns.some(column => column.editable)
  // 新增与修改解耦：没有主键也能新增，但生成列、隐藏列和视图不可插入列仍然排除。
  const insertable = columns.filter(column => {
    const raw = fields.getExact(column.sourceColumn)
    return !!column.sourceColumn && !isGeneratedColumn(raw) && !isHiddenColumn(raw) && writableSource(raw) && viewColumnAllows(metadata, column.sourceColumn, 'insert')
  })
  const canInsert = privileges.insert === true && directInsert && insertable.length > 0
  const canDelete = privileges.delete === true && locatable
  const keyReason = !locatorKeys.length
    ? '目标表缺少主键或唯一键，无法安全定位记录。'
    : '结果中没有完整的主键或唯一键字段，无法安全定位记录。'
  const updateReason = canUpdate ? undefined
    : privileges.update === 'unknown' ? '无法确认账号是否具有目标表的 UPDATE 权限，暂不开放修改。'
      : privileges.update !== true ? '账号没有目标表的 UPDATE 权限。'
        : !locatable ? keyReason
          : '结果中没有可写入的真实字段。'
  const deleteReason = canDelete ? undefined
    : privileges.delete === 'unknown' ? '无法确认账号是否具有目标表的 DELETE 权限，暂不开放删除。'
      : privileges.delete !== true ? '账号没有目标表的 DELETE 权限。'
        : keyReason
  const reason = canUpdate || canInsert || canDelete ? ''
    : [privileges.insert, privileges.update, privileges.delete].includes('unknown') ? '无法确认目标表的写入权限，暂不开放维护。'
      : privileges.insert !== true && privileges.update !== true && privileges.delete !== true ? '账号没有目标表的写入权限。'
        : shape?.hasExpression ? '包含计算列的查询结果不开放新增。'
          : !locatable ? keyReason
            : '结果中没有可写入的真实字段。'
  return {
    id: randomUUID(), source, schema, table, canEnable: canUpdate || canInsert || canDelete,
    canInsert, canUpdate, canDelete, reason,
    insertReason: canInsert ? undefined : privileges.insert === 'unknown' ? '无法确认账号是否具有目标表的 INSERT 权限，暂不开放新增。' : privileges.insert !== true ? '账号没有 INSERT 权限。' : shape?.hasExpression ? '包含计算列的查询结果不开放新增。' : '结果中没有可新增的真实字段（生成列、隐藏列或视图不可插入列已排除）。',
    updateReason,
    deleteReason,
    primaryKeys, resultPrimaryKeys, locatorKeys, resultLocatorKeys, identityColumns, columns,
    insertColumns: insertable.map(column => column.sourceColumn),
    updateColumns: columns.filter(column => column.editable).map(column => column.sourceColumn),
  }
}
