import { createHash } from 'node:crypto'
import { resolvePrimaryKeys } from '../shared/primary-keys.mjs'
import { quoteIdentifier } from './query-policy.mjs'
import { getSqlDialect } from './dialects/registry.mjs'
import { isBinaryColumnType } from './cell-value.mjs'
import { isGeneratedColumn } from '../shared/column-write-policy.mjs'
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
export function createDmlPlan(dialect, schema, table, operation, metadata) {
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
  const primary = resolvePrimaryKeys(dialect, metadata)
  if (primary.some(name => !names.has(name))) throw new Error('缺少可靠主键，暂不支持受控记录维护。')
  if (!['insert', 'update', 'delete'].includes(operation?.kind)) throw new Error('记录操作无效。')
  const values = operation.values || {}
  if (!sqlDialect.columnCapabilities && Object.keys(values).some(name => isBinaryColumnType(byName.get(name)?.type))) throw new Error('二进制字段只支持查看，不支持文本写回。')
  if (!values || typeof values !== 'object' || Array.isArray(values) || Object.keys(values).some(k => !names.has(k))) throw new Error('写入字段不存在。')
  let sql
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
    const tuple = row => keys.map(key => bind(row[key], byName.get(key))).join(', ')
    sql = `INSERT INTO ${target} (${keys.map(quote).join(', ')}) VALUES ${rows.map(row => `(${tuple(row)})`).join(', ')}`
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
    // 主键齐全且旧值非 NULL 时按主键定位，否则回退到整行旧值比较。
    const completeKey = primary.length > 0 && primary.every(name => carried(name) && original[name] !== null)
    const locator = completeKey
      ? primary.map(name => byName.get(name))
      : columns.filter(column => comparableColumn(dialect, column) && carried(column.name))
    let set = ''
    const extra = []
    if (operation.kind === 'update') {
      const keys = Object.keys(values)
      if (!keys.length) throw new Error('没有待保存的字段。')
      for (const key of keys) {
        const column = byName.get(key)
        if (!column || !writable(column)) throw new Error('此表包含尚未验证的字段类型或生成列，暂不开放记录维护。')
        const comparableValue = sqlDialect.columnCapabilities && values[key]?.originalSha256 ? false : comparableColumn(dialect, column)
        // 无完整主键时 WHERE 已包含全部可比原值，不必再收集乐观比较列。
        if (comparableValue && completeKey && carried(key)) extra.push(column)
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
    } else if (completeKey) {
      for (const column of columns) {
        if (!comparableColumn(dialect, column)) continue
        // Partial query projections may delete by a complete primary key. Preserve
        // optimistic comparisons for every direct source column the result actually carried.
        if (carried(column.name) && !primary.includes(column.name)) extra.push(column)
      }
    }
    const whereCols = completeKey ? [...locator, ...extra.filter(column => !primary.includes(column.name))] : locator
    if (!whereCols.length) throw new Error('结果中没有可用于定位记录的字段，请刷新后重试。')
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
  return { kind: 'dml', operation: operation.kind, schema, table, sql, params, maxRows: MAINTENANCE_BATCH_ROW_LIMIT, expectedRows: rows ? rows.length : 1, ...(valueChecks.length?{valueChecks}: {}) }
}
import { DEFAULT_BATCH_PARAMETER_LIMIT, MAINTENANCE_BATCH_ROW_LIMIT } from '../shared/data-sources/sql-capabilities.ts'
