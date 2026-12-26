import { quoteIdentifier } from './query-policy.mjs'
import { getSqlDialect } from './dialects/registry.mjs'

const DEFAULT_EXPRESSION = /^(?:CURRENT_TIMESTAMP(?:\(\d+\))?|CURRENT_DATE|CURRENT_TIME(?:\(\d+\))?|LOCALTIME(?:\(\d+\))?|LOCALTIMESTAMP(?:\(\d+\))?|NOW(?:\(\d+\))?|UUID\(\))$/i

export function createDdlPlan(dialect, schema, table, operations, metadata, sqlMode = '') {
  const sqlDialect = getSqlDialect(dialect)
  if (!Array.isArray(operations) || !operations.length || operations.length > 20) throw new Error('一次结构保存需要 1 到 20 个有序步骤。')
  const identifier = name => quoteIdentifier(dialect, name, {
    maxBytes: sqlDialect.maxIdentifierBytes,
    rejectControls: true,
    requireNonWhitespace: true,
    errorMessage: '对象名称无效或过长。',
  })
  const literal = value => { if (typeof value !== 'string' || value.length > 4000 || value.includes('\0')) throw new Error('文本值无效或过长。'); value = sqlDialect.escapeLiteral(value, sqlMode); return "'" + value.replaceAll("'", "''") + "'" }
  let current = table, existing = new Set((metadata?.columns || []).map(c => c.name)), destructive = false
  const indexes = new Set((metadata?.indexes?.values || []).map(i => i.name ?? i.INDEX_NAME ?? i.index_name))
  const constraints = new Set((metadata?.constraints?.values || []).map(c => c.name ?? c.CONSTRAINT_NAME ?? c.constraint_name))
  const incomplete = section => section?.status === 'partial' || section?.truncated === true
  const requireComplete = (section, label) => { if (incomplete(section)) throw new Error(`${label}字典不完整，无法确认结构变更目标。`) }
  const qualified = name => identifier(schema) + '.' + identifier(name)
  const defaultClauseSql = column => {
    if (!Object.hasOwn(column, 'default') || column.default === null || column.default === undefined) return ''
    if (column.defaultExpression === true) {
      if (typeof column.default !== 'string' || !DEFAULT_EXPRESSION.test(column.default.trim())) throw new Error('默认值表达式尚未验证。')
      return ` DEFAULT ${column.default.trim()}`
    }
    if (typeof column.default === 'number' && Number.isFinite(column.default)) return ' DEFAULT ' + String(column.default)
    return ' DEFAULT ' + literal(column.default)
  }
  const extraClause = column => {
    if (!Object.hasOwn(column, 'extra')) return { identity: undefined, onUpdate: '' }
    const extra = column.extra === undefined || column.extra === null ? '' : String(column.extra).trim()
    if (!extra) return { identity: false, onUpdate: '' }
    if (dialect !== 'mysql') throw new Error('该方言不支持额外字段属性。')
    if (/^auto_increment$/i.test(extra)) return { identity: true, onUpdate: '' }
    if (/^on\s+update\s+current_timestamp$/i.test(extra)) return { identity: false, onUpdate: ' ON UPDATE CURRENT_TIMESTAMP' }
    throw new Error('字段额外属性尚未验证。')
  }
  const preservedDefinition = (column, preserved = {}) => {
    const extra = extraClause(column)
    const identity = extra.identity !== undefined ? extra.identity : (column.identity || preserved.identity)
    const onUpdate = extra.onUpdate || (extra.identity !== undefined ? '' : (preserved.onUpdate || ''))
    let text = `${identifier(column.name)} ${validateType(column)}`
    if (preserved.collation) text += ` COLLATE ${preserved.collation}`
    if (identity) text += sqlDialect.identityClause
    if (preserved.defaultClause) text += preserved.defaultClause
    else text += defaultClauseSql(column)
    if (onUpdate) text += onUpdate
    text += column.nullable === false ? ' NOT NULL' : ' NULL'
    if (sqlDialect.inlineColumnComment && column.comment !== undefined) text += ' COMMENT ' + literal(column.comment)
    return text
  }
  const validateType = column => {
    if (!column || typeof column.type !== 'string') throw new Error('请指定字段类型。')
    const type = sqlDialect.validateColumnType ? sqlDialect.validateColumnType(column.type, metadata?.typeContext || {}) : column.type.trim().toUpperCase()
    if (!sqlDialect.columnTypePattern.test(type)) throw new Error('字段类型尚未验证。')
    return type
  }
  const definition = column => preservedDefinition(column)
  const generatedColumn = row => {
    if (!row) return false
    if (row.generated === true || row.generated === 1 || row.generated === '1') return true
    if (typeof row.generated === 'string' && row.generated.trim() && !/^(?:0|no|false)$/i.test(row.generated.trim())) return true
    if (String(row.virtualColumn || '').toUpperCase() === 'YES') return true
    return /generated/i.test(String(row.extra || '').replace(/default_generated/ig, ''))
  }
  const preservedModifyColumn = (dialect, column) => {
    const original = (metadata?.columns || []).find(row => row?.name === column.name)
    if (!original) return {}
    if (generatedColumn(original)) throw new Error('该字段包含生成列属性，暂不支持通过界面修改。')
    if (dialect !== 'mysql') return {}
    const extra = String(original.extra || '')
    const remainingExtra = extra.replace(/auto_increment/ig, '').replace(/default_generated/ig, '').replace(/on\s+update\s+current_timestamp(?:\(\d+\))?/ig, '').trim()
    if (remainingExtra) throw new Error('该字段包含额外属性，暂不支持通过界面修改。')
    const extraOwned = Object.hasOwn(column, 'extra')
    const preserved = {}
    if (!extraOwned) {
      preserved.identity = /auto_increment/i.test(extra)
      if (/on\s+update\s+current_timestamp/i.test(extra)) preserved.onUpdate = ' ON UPDATE CURRENT_TIMESTAMP'
    }
    if (!Object.hasOwn(column, 'default') && original.defaultValue !== undefined && original.defaultValue !== null) {
      const raw = String(original.defaultValue)
      if (/default_generated/i.test(extra)) {
        if (!/^(?:CURRENT_TIMESTAMP(?:\(\d\))?|CURRENT_DATE|CURRENT_TIME(?:\(\d\))?|LOCALTIME(?:\(\d\))?|LOCALTIMESTAMP(?:\(\d\))?|NOW(?:\(\d\))?|UUID\(\))$/i.test(raw.trim())) {
          throw new Error('该字段的默认值表达式暂不支持通过界面修改。')
        }
        preserved.defaultClause = ` DEFAULT ${raw.trim()}`
      } else {
        preserved.defaultClause = ` DEFAULT ${/^-?\d+(?:\.\d+)?$/.test(raw) ? raw : literal(raw)}`
      }
    }
    if (original.collation) {
      const collation = String(original.collation)
      if (!/^[A-Za-z0-9_]{1,64}$/.test(collation)) throw new Error('字段排序规则尚未验证。')
      preserved.collation = collation
    }
    return preserved
  }
  const nestedStorage = (column,index=0) => {
    if(!sqlDialect.validateColumnType || !metadata?.typeContext?.nestedTableTypes?.includes(column.type.trim().toUpperCase()))return ''
    return ` NESTED TABLE ${identifier(column.name)} STORE AS ${identifier(current.slice(0,64)+'_NT_'+(index+1))}`
  }
  const columns = values => { if (!Array.isArray(values) || !values.length || values.length > 16 || values.some(c => !existing.has(c))) throw new Error('索引或约束字段无效。'); return values.map(identifier).join(', ') }
  const steps = []
  for (const operation of operations) {
    if (!operation || typeof operation.kind !== 'string') throw new Error('结构步骤无效。')
    const target = qualified(current), beforeTable = current
    let sql
    switch (operation.kind) {
      case 'createTable': {
        if (steps.length || metadata?.columns?.length || !Array.isArray(operation.columns) || !operation.columns.length || operation.columns.length > 100) throw new Error('建表需指定 1 到 100 个字段，且目标尚不存在。')
        existing = new Set(operation.columns.map(c => c.name)); if (existing.size !== operation.columns.length) throw new Error('字段名称重复。')
        const fields = operation.columns.map(definition)
        if (operation.primary?.length) fields.push('PRIMARY KEY (' + columns(operation.primary) + ')')
        sql = `CREATE TABLE ${target} (${fields.join(', ')})${sqlDialect.createTableSuffix}${operation.columns.map(nestedStorage).join('')}`; break
      }
      case 'renameTable': sql = sqlDialect.renameTable(target, identifier(operation.name), qualified(operation.name)); current = operation.name; break
      case 'comment': sql = sqlDialect.commentTable(target, literal(operation.comment), schema, current); break
      case 'columnComment': if (!existing.has(operation.name) || !sqlDialect.supportsColumnComment) throw new Error('该方言不支持独立的字段注释语句，请通过修改字段保存完整定义。'); sql = sqlDialect.commentColumn(target, identifier(operation.name), literal(operation.comment), schema, current); break
      case 'addColumn': if (existing.has(operation.column?.name)) throw new Error('字段已存在。'); sql = `ALTER TABLE ${target} ADD ${sqlDialect.columnDefinition(definition(operation.column))}${nestedStorage(operation.column,existing.size)}`; existing.add(operation.column.name); break
      case 'renameColumn': {
        if (!existing.has(operation.name) || typeof operation.rename !== 'string' || !operation.rename || existing.has(operation.rename)) throw new Error('字段不存在或新名称已存在。')
        if (typeof sqlDialect.renameColumn !== 'function') throw new Error('该方言暂不支持修改字段名称。')
        sql = sqlDialect.renameColumn(target, identifier(operation.name), identifier(operation.rename), schema, current, operation.rename)
        existing.delete(operation.name); existing.add(operation.rename); break
      }
      case 'modifyColumn': {
        if (!existing.has(operation.column?.name)) throw new Error('字段不存在。')
        const preserved = preservedModifyColumn(dialect, operation.column)
        destructive = true
        const columnDefinition = dialect === 'mysql' ? preservedDefinition(operation.column, preserved) : definition(operation.column)
        sql = sqlDialect.alterColumn(target, sqlDialect.columnDefinition(columnDefinition), operation.column)
        break
      }
      case 'dropColumn': if (!existing.has(operation.name) || existing.size === 1) throw new Error('字段不存在或为最后一个字段。'); destructive = true; sql = `ALTER TABLE ${target} DROP COLUMN ${identifier(operation.name)}`; existing.delete(operation.name); break
      case 'addIndex': requireComplete(metadata?.indexes, '索引'); if (indexes.has(operation.name)) throw new Error('索引已存在。'); sql = `CREATE ${operation.unique ? 'UNIQUE ' : ''}INDEX ${sqlDialect.indexName(identifier(operation.name), qualified(operation.name))} ON ${typeof sqlDialect.indexOnTable === 'function' ? sqlDialect.indexOnTable(schema, current, target) : target} (${columns(operation.columns)})`; indexes.add(operation.name); break
      case 'dropIndex': requireComplete(metadata?.indexes, '索引'); if (!indexes.has(operation.name)) throw new Error('该索引不属于目标表。'); sql = sqlDialect.dropIndex(target, identifier(operation.name), qualified(operation.name)); indexes.delete(operation.name); break
      case 'addConstraint': {
        requireComplete(metadata?.constraints, '约束')
        let body
        if (operation.type === 'primary' || operation.type === 'unique') body = `${operation.type === 'primary' ? 'PRIMARY KEY' : 'UNIQUE'} (${columns(operation.columns)})`
        else if (operation.type === 'foreign') { if (!Array.isArray(operation.references?.columns) || !operation.references.columns.length || operation.references.columns.length !== operation.columns?.length) throw new Error('外键引用无效。'); body = `FOREIGN KEY (${columns(operation.columns)}) REFERENCES ${qualified(operation.references.table)} (${operation.references.columns.map(identifier).join(', ')})` }
        else if (operation.type === 'check') { const operators = { eq: '=', ne: '<>', gt: '>', lt: '<', gte: '>=', lte: '<=' }; if (!existing.has(operation.check?.column) || !Object.hasOwn(operators, operation.check?.operator)) throw new Error('检查约束无效。'); const v = operation.check.value; if (typeof v !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(v)) throw new Error('此检查约束仅支持精确数字比较。'); body = `CHECK (${identifier(operation.check.column)} ${operators[operation.check.operator]} ${v})` }
        else throw new Error('约束类型无效。')
        if (constraints.has(operation.name)) throw new Error('约束已存在。'); constraints.add(operation.name)
        sql = typeof sqlDialect.addConstraint === 'function'
          ? sqlDialect.addConstraint(target, identifier(operation.name), body)
          : `ALTER TABLE ${target} ADD CONSTRAINT ${identifier(operation.name)} ${body}`; break
      }
      case 'dropConstraint': {
        requireComplete(metadata?.constraints, '约束')
        if (!constraints.has(operation.name)) throw new Error('该约束不属于目标表。'); constraints.delete(operation.name)
        const found = metadata?.constraints?.values?.find(c => (c.name ?? c.CONSTRAINT_NAME) === operation.name)
        const clause = constraintName => {
          if (!found) throw new Error('约束不存在。')
          const rawType = found.type || found.CONSTRAINT_TYPE
          const value = { primary: 'PRIMARY KEY', 'PRIMARY KEY': 'PRIMARY KEY', foreign: 'FOREIGN KEY ' + constraintName, 'FOREIGN KEY': 'FOREIGN KEY ' + constraintName, unique: 'INDEX ' + constraintName, UNIQUE: 'INDEX ' + constraintName, check: 'CHECK ' + constraintName, CHECK: 'CHECK ' + constraintName }[rawType]
          if (!value) throw new Error('约束类型尚未验证。')
          return value
        }
        sql = sqlDialect.dropConstraint(target, identifier(operation.name), clause)
        break
      }
      case 'dropTable': destructive = true; sql = `DROP TABLE ${target}`; break
      case 'truncateTable': destructive = true; sql = typeof sqlDialect.truncateTable === 'function' ? sqlDialect.truncateTable(target) : `TRUNCATE TABLE ${target}`; break
      case 'analyzeTable':
        if (operation.name !== undefined && operation.name !== current) throw new Error('统计维护必须使用已检查的目标表。')
        sql = sqlDialect.analyzeTable(target, schema, current); break
      default: throw new Error('结构操作尚未支持。')
    }
    steps.push({ kind: operation.kind, table: beforeTable, afterTable: current, sql, state: 'not-run' })
    if (operation.kind === 'dropTable' && steps.length !== operations.length) throw new Error('删除表必须为最后一步。')
  }
  if (Buffer.byteLength(JSON.stringify(steps)) > 16384) throw new Error('结构变更超过 16 KiB。')
  return { kind: 'ddl', schema, table, finalTable: current, steps, destructive, sqlMode, operations: structuredClone(operations) }
}
