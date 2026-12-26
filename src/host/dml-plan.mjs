import { createHash } from 'node:crypto'
import { resolveRowLocatorKeys } from '../shared/row-locator.mjs'
import { quoteIdentifier } from './query-policy.mjs'
import { getSqlDialect } from './dialects/registry.mjs'
import { isBinaryColumnType } from './cell-value.mjs'
import { isGeneratedColumn } from '../shared/column-write-policy.mjs'
import { DEFAULT_BATCH_PARAMETER_LIMIT, MAINTENANCE_BATCH_ROW_LIMIT } from '../shared/data-sources/sql-capabilities.ts'
// 仅 MySQL 系只有行级触发器，合并连续 INSERT 不改变触发次数；其它方言保持一条操作一条语句。
const MERGE_INSERT_DIALECTS = new Set(['mysql', 'oceanbase-mysql'])
// 生成/虚拟列不可赋值；auto_increment 允许显式写入，交给数据库处理。
const generated = column => isGeneratedColumn(column) && !/auto_increment/i.test(String(column?.extra || ''))
const typeOf = column => String(column.type || '')
const comparable = column => !generated(column) && /^(?:tinyint|smallint|mediumint|int|integer|bigint|decimal|numeric|number|float|double|real|bit|bool|boolean|year|time|char|varchar|varchar2|nchar|nvarchar2|date|datetime|timestamp|enum|set)(?:\b|\()/i.test(typeOf(column))
const assignable = column => !generated(column) && /^(?:tinyint|smallint|mediumint|int|integer|bigint|decimal|numeric|number|float|double|real|bit|bool|boolean|year|time|char|varchar|varchar2|nchar|nvarchar2|nclob|clob|date|datetime|timestamp|enum|set|json|text|tinytext|mediumtext|longtext|blob|tinyblob|mediumblob|longblob|raw)(?:\b|\()/i.test(typeOf(column))
// 判定字段旧值能否参与 WHERE 等值比较；供跨模块复用。
export function comparableColumn(dialect, column) {
  const sqlDialect = getSqlDialect(dialect)
  return sqlDialect.columnCapabilities ? sqlDialect.columnCapabilities(column).comparable : comparable(column)
}
/**
 * 单个操作生成一条参数化 DML；批量保存把多个操作合成一个审批计划，同一事务内顺序执行。
 * 这样一次保存只需 1 次预览 + 1 次执行、1 次元数据校验与 1 次提交。
 */
export function createDmlPlan(dialect, schema, table, operation, metadata) {
  if (operation?.kind !== 'batch') return createSingleDmlPlan(dialect, schema, table, operation, metadata)
  const operations = operation.operations
  if (!Array.isArray(operations) || operations.length < 1 || operations.length > MAINTENANCE_BATCH_ROW_LIMIT) {
    throw new Error(`单次批量保存需为 1–${MAINTENANCE_BATCH_ROW_LIMIT} 项。`)
  }
  const compiled = operations.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !['insert', 'update', 'delete'].includes(item.kind)) {
      throw new Error(`第 ${index + 1} 项记录操作无效。`)
    }
    if (item.rows !== undefined) throw new Error('批量保存不支持嵌套批量插入。')
    try {
      const plan = createSingleDmlPlan(dialect, schema, table, item, metadata)
      return {
        item,
        statement: {
          kind: plan.operation,
          sql: plan.sql,
          params: plan.params,
          expectedRows: plan.expectedRows,
          ...(plan.batchFallback ? { batchFallback: plan.batchFallback } : {}),
          ...(plan.valueChecks?.length ? { valueChecks: plan.valueChecks } : {}),
        },
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(operations.length > 1 ? `第 ${index + 1} 项：${message}` : message)
    }
  })
  const compiledParams = compiled.flatMap(({ statement }) => statement.params)
  if (Buffer.byteLength(JSON.stringify(compiledParams)) > 256 * 1024) throw new Error('批量变更内容超过 256 KiB，请分批保存。')
  const statements = mergeInsertStatements(dialect, schema, table, metadata, compiled)
  const params = statements.flatMap(statement => statement.params)
  const valueChecks = statements.flatMap(statement => statement.valueChecks || [])
  return {
    kind: 'dml',
    operation: 'batch',
    schema,
    table,
    sql: statements.map(statement => statement.sql).join(';\n'),
    params,
    statements,
    operationCount: operations.length,
    expectedRows: statements.reduce((sum, statement) => sum + statement.expectedRows, 0),
    maxRows: MAINTENANCE_BATCH_ROW_LIMIT,
    ...(valueChecks.length ? { valueChecks } : {}),
  }
}
const insertKeySignature = values => JSON.stringify(Object.keys(values).sort())
const mergeableInsert = ({ item, statement }) => item.kind === 'insert'
  && item.rows === undefined
  && statement.kind === 'insert'
  && statement.expectedRows === 1
  && !statement.valueChecks?.length
  && !statement.batchFallback
/**
 * 连续且字段集合相同的 INSERT 复用已有 rows 多行 INSERT 路径；单条 INSERT 与其它方言保持原样。
 * 参数预算已在外层统一校验，这里只按方言参数上限与 100 行拆块。
 */
function mergeInsertStatements(dialect, schema, table, metadata, entries) {
  if (!MERGE_INSERT_DIALECTS.has(dialect)) return entries.map(entry => entry.statement)
  const sqlDialect = getSqlDialect(dialect)
  if (!sqlDialect.supportsBatchInsert) return entries.map(entry => entry.statement)
  const limit = sqlDialect.batchParameterLimit ?? DEFAULT_BATCH_PARAMETER_LIMIT
  const result = []
  let index = 0
  while (index < entries.length) {
    const entry = entries[index]
    if (!mergeableInsert(entry)) {
      result.push(entry.statement)
      index += 1
      continue
    }
    const keys = Object.keys(entry.item.values)
    const signature = insertKeySignature(entry.item.values)
    const maxRows = Math.min(MAINTENANCE_BATCH_ROW_LIMIT, Math.floor(limit / keys.length))
    let end = index + 1
    while (maxRows > 1 && end < entries.length && end - index < maxRows
      && mergeableInsert(entries[end]) && insertKeySignature(entries[end].item.values) === signature) end += 1
    if (end - index < 2) {
      result.push(entry.statement)
      index += 1
      continue
    }
    const plan = createSingleDmlPlan(dialect, schema, table, { kind: 'insert', rows: entries.slice(index, end).map(item => item.item.values) }, metadata)
    result.push({
      kind: plan.operation,
      sql: plan.sql,
      params: plan.params,
      expectedRows: plan.expectedRows,
      ...(plan.batchFallback ? { batchFallback: plan.batchFallback } : {}),
    })
    index = end
  }
  return result
}
export function createSingleDmlPlan(dialect, schema, table, operation, metadata) {
  const sqlDialect = getSqlDialect(dialect)
  const columns = metadata.columns || []
  if (sqlDialect.supportsLobWrite === false && Object.keys(operation?.values || {}).some(name => /^(?:N?CLOB|BLOB|LONG)\b/i.test(String(columns.find(c => c.name === name)?.type || '')))) throw new Error('此数据源不支持 LOB 编辑。')
  if (!columns.length) throw new Error('缺少表结构，暂不开放记录维护。')
  if (metadata.truncated) throw new Error('结构已截断，不开放记录维护。')
  const quote = value => quoteIdentifier(dialect, value)
  const writable = column => sqlDialect.columnCapabilities ? sqlDialect.columnCapabilities(column).writable : assignable(column)
  const byName = new Map(columns.map(c => [c.name, c]))
  const names = new Set(columns.map(c => c.name)), params = []
  const bind = (value, column) => {
    if (!(value === null || typeof value === 'string' || sqlDialect.columnCapabilities && value && typeof value === 'object') || (typeof value === 'string' && value.length > 16384)) throw new Error('字段值须为原始字符串或 NULL。')
    if (value === null) {
      params.push(null)
      return sqlDialect.bindPlaceholder(params.length)
    }
    const transformed = sqlDialect.bindValue(column, value, sqlDialect.bindPlaceholder(params.length + 1))
    params.push(transformed.value)
    return transformed.expression
  }
  const compare = (column, value) => {
    if (value === null) return `${quote(column.name)} IS NULL`
    const placeholder = bind(value, column)
    return sqlDialect.equality(quote(column.name), placeholder, column)
  }
  const target = `${quote(schema)}.${quote(table)}`
  const locatorKeys = resolveRowLocatorKeys(dialect, metadata)
  if (locatorKeys.some(key => key.columns.some(name => !names.has(name)))) throw new Error('缺少可靠主键或唯一键，暂不支持受控记录维护。')
  if (!['insert', 'update', 'delete'].includes(operation?.kind)) throw new Error('记录操作无效。')
  const values = operation.values || {}
  if (!sqlDialect.columnCapabilities && Object.keys(values).some(name => isBinaryColumnType(byName.get(name)?.type))) throw new Error('二进制字段只支持查看，不支持文本写回。')
  if (!values || typeof values !== 'object' || Array.isArray(values) || Object.keys(values).some(k => !names.has(k))) throw new Error('写入字段不存在。')
  let sql
  let batchFallback
  const valueChecks=[]
  // CSV 批量导入：一次一条多行 INSERT，单批仍受 100 行与独立参数预算约束。
  const rows = Array.isArray(operation?.rows) ? operation.rows : undefined
  if (operation?.rows !== undefined && !rows) throw new Error('批量插入的 rows 必须是字段对象数组。')
  if (rows) {
    if (operation.kind !== 'insert') throw new Error('批量插入只支持新增记录。')
    if (!sqlDialect.supportsBatchInsert) throw new Error('此数据源不支持批量插入。')
    if (!rows.length) throw new Error('批量插入至少需要 1 行。')
    if (rows.length > MAINTENANCE_BATCH_ROW_LIMIT) throw new Error(`单次批量插入最多 ${MAINTENANCE_BATCH_ROW_LIMIT} 行。`)
    const keys = []
    const seen = new Set()
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('批量插入的每一行必须是字段对象。')
      for (const key of Object.keys(row)) {
        if (!names.has(key)) throw new Error('写入字段不存在。')
        if (!seen.has(key)) { seen.add(key); keys.push(key) }
      }
    }
    if (!keys.length) throw new Error('请至少填写一个字段。')
    for (const key of keys) {
      const column = byName.get(key)
      if (!column || !writable(column)) throw new Error('此表包含尚未验证的字段类型或生成列，暂不开放记录维护。')
    }
    for (let index = 0; index < rows.length; index += 1) {
      // 只比长度会让同键数的不同集合漏过去，缺的键会被 bind(undefined) 静默写成 NULL。
      if (Object.keys(rows[index]).length !== keys.length || !keys.every(key => Object.hasOwn(rows[index], key))) {
        throw new Error(`第 ${index + 1} 行字段集合与其它行不一致。`)
      }
    }
    const rowTuples = rows.map(row => keys.map(key => bind(row[key], byName.get(key))))
    sql = typeof sqlDialect.batchInsert === 'function'
      ? sqlDialect.batchInsert(target, keys, rowTuples, quote)
      : `INSERT INTO ${target} (${keys.map(quote).join(', ')}) VALUES ${rowTuples.map(row => `(${row.join(', ')})`).join(', ')}`
    if (sqlDialect.batchInsertFallback === true) {
      batchFallback = {
        singleRowSql: `INSERT INTO ${target} (${keys.map(quote).join(', ')}) VALUES (${keys.map((_, index) => sqlDialect.bindPlaceholder(index + 1)).join(', ')})`,
        rowWidth: keys.length,
      }
    }
  } else if (operation.kind === 'insert') {
    const keys = Object.keys(values)
    if (!keys.length) throw new Error('请至少填写一个字段。')
    for (const key of keys) {
      const column = byName.get(key)
      if (!column || !writable(column)) throw new Error('此表包含尚未验证的字段类型或生成列，暂不开放记录维护。')
    }
    sql = `INSERT INTO ${target} (${keys.map(quote).join(', ')}) VALUES (${keys.map(k => bind(values[k], byName.get(k))).join(', ')})`
  } else {
    const original = operation.original
    if (!original || typeof original !== 'object' || Array.isArray(original)) throw new Error('缺少可定位该行的原值，请刷新。')
    // 结果中携带了非 undefined 的原始值才算可用于定位。
    const carried = name => Object.hasOwn(original, name) && original[name] !== undefined
    // 定位只认完整且非空的主键 → 唯一键：WHERE 仅使用键列，不再回退整行旧值猜测。
    const keyed = locatorKeys.find(key => key.columns.every(name => carried(name) && original[name] !== null))
    if (!keyed) throw new Error('缺少完整且非空的主键或唯一键，无法安全定位记录。')
    const locatorNames = keyed.columns
    const locator = locatorNames.map(name => byName.get(name))
    let set = ''
    const extra = []
    if (operation.kind === 'update') {
      const keys = Object.keys(values)
      if (!keys.length) throw new Error('没有待保存的字段。')
      for (const key of keys) {
        const column = byName.get(key)
        if (!column || !writable(column)) throw new Error('此表包含尚未验证的字段类型或生成列，暂不开放记录维护。')
        const comparableValue = sqlDialect.columnCapabilities && values[key]?.originalSha256 ? false : comparableColumn(dialect, column)
        // 有键时再收集乐观比较列；键列本身已在 WHERE 中，不重复加入。
        if (comparableValue && carried(key)) extra.push(column)
        if(sqlDialect.columnCapabilities && !comparableValue) {
          if(!Object.hasOwn(original,key))throw new Error('修改复杂字段需要完整的旧值或摘要。')
          const policy=sqlDialect.columnCapabilities(column), old=original[key]
          const provided=values[key]?.originalSha256
          if(provided!==undefined&&!/^[a-f0-9]{64}$/.test(provided))throw new Error('旧值摘要无效。')
          let digest=provided
          if(old!==null&&!digest){if(typeof old!=='string')throw new Error('旧值需要原始内容或摘要。');const bytes=policy.binary?Buffer.from(old.replace(/^0x/,''),'hex'):Buffer.from(old);digest=createHash('sha256').update(bytes).digest('hex')}
          const checkParams=[]
          // 回退定位可能包含 NULL 旧值，摘要校验语句也要用 IS NULL，不能绑定成等值。
          const predicate=locator.map(column=>{
            if(original[column.name]===null)return `${quote(column.name)} IS NULL`
            const transformed=sqlDialect.bindValue(column,original[column.name],sqlDialect.bindPlaceholder(checkParams.length+1))
            checkParams.push(transformed.value)
            return `${quote(column.name)}=${transformed.expression}`
          }).join(' AND ')
          valueChecks.push({sql:`SELECT ${quote(key)} FROM ${target} WHERE ${predicate} FOR UPDATE`,params:checkParams,digest:old===null?null:digest,type:column.type})
        }
      }
      set = keys.map(k => `${quote(k)}=${bind(values[k], byName.get(k))}`).join(', ')
    } else {
      for (const column of columns) {
        if (!comparableColumn(dialect, column)) continue
        // Partial query projections may delete by a complete key. Preserve
        // optimistic comparisons for every direct source column the result actually carried.
        if (carried(column.name) && !locatorNames.includes(column.name)) extra.push(column)
      }
    }
    const whereCols = [...locator, ...extra.filter(column => !locatorNames.includes(column.name))]
    if (!whereCols.length) throw new Error('缺少完整且非空的主键或唯一键，无法安全定位记录。')
    const where = whereCols.map(column => compare(column, original[column.name])).join(' AND ')
    sql = operation.kind === 'update' ? `UPDATE ${target} SET ${set} WHERE ${where}` : `DELETE FROM ${target} WHERE ${where}`
  }
  // 批量插入是单条多行 INSERT，参数总量按批放宽；单行写入继续沿用 16 KiB。
  const budget = rows ? 256 * 1024 : 16384
  if (Buffer.byteLength(JSON.stringify(params)) > budget) throw new Error(rows
    ? '批量变更内容超过 256 KiB，请拆分文件后重试。'
    : '变更内容超过 16 KiB，请减少本次修改。')
  if (rows) {
    // 一条语句的绑定参数上限由方言决定，宽表必须由调用方缩小批次。
    const limit = sqlDialect.batchParameterLimit ?? DEFAULT_BATCH_PARAMETER_LIMIT
    if (params.length > limit) throw new Error(`单批绑定参数超过 ${limit} 个，请减少列数或拆分文件后重试。`)
  }
  return { kind: 'dml', operation: operation.kind, schema, table, sql, params, maxRows: MAINTENANCE_BATCH_ROW_LIMIT, expectedRows: rows ? rows.length : 1, ...(batchFallback ? { batchFallback } : {}), ...(valueChecks.length?{valueChecks}: {}) }
}
