import { SQL_DUMP_CHUNK_BYTES, SQL_DUMP_SKIP_CELL_BYTES } from '../../shared/sql-dump.ts'

const MYSQL_FAMILY = new Set(['mysql', 'oceanbase-mysql'])
const ORACLE_FAMILY = new Set(['oracle', 'oceanbase-oracle'])
const PG_TYPE_MAP = {
  int2: 'smallint', int4: 'integer', int8: 'bigint', float4: 'real', float8: 'double precision',
  bool: 'boolean', varchar: 'character varying', bpchar: 'character', timestamptz: 'timestamp with time zone',
  timestamp: 'timestamp', bytea: 'bytea', numeric: 'numeric', date: 'date', text: 'text', json: 'json', jsonb: 'jsonb', uuid: 'uuid',
}

export function dumpQuoteIdent(dialect, name) {
  const text = String(name ?? '')
  if (MYSQL_FAMILY.has(dialect)) return '`' + text.replaceAll('`', '``') + '`'
  if (dialect === 'sqlserver') return '[' + text.replaceAll(']', ']]') + ']'
  return '"' + text.replaceAll('"', '""') + '"'
}

function dumpQualified(dialect, schema, table) {
  if (dialect === 'sqlite') return dumpQuoteIdent(dialect, table)
  const cleanSchema = String(schema ?? '').trim()
  return cleanSchema ? `${dumpQuoteIdent(dialect, cleanSchema)}.${dumpQuoteIdent(dialect, table)}` : dumpQuoteIdent(dialect, table)
}

export function dumpQuoteString(dialect, value) {
  const text = String(value)
  if (MYSQL_FAMILY.has(dialect)) {
    const escaped = text
      .replaceAll('\\', '\\\\').replaceAll("'", "''")
      .replaceAll('\u0000', '\\0').replaceAll('\n', '\\n').replaceAll('\r', '\\r').replaceAll('\u001a', '\\Z')
    return `'${escaped}'`
  }
  const doubled = text.replaceAll("'", "''")
  return dialect === 'sqlserver' ? `N'${doubled}'` : `'${doubled}'`
}

function pad(value, size = 2) { return String(value).padStart(size, '0') }

function formatDateParts(value) {
  return {
    date: `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`,
    ms: pad(value.getMilliseconds(), 3),
  }
}

function oracleTemporalLiteral(type, text) {
  const upper = String(type || '').toUpperCase()
  if (!/^(DATE|TIMESTAMP)/.test(upper)) return undefined
  const clean = String(text).trim().replace(/\s+AD$/i, '')
  if (upper.startsWith('DATE')) return `TO_DATE('${clean.slice(0, 19)}', 'YYYY-MM-DD HH24:MI:SS')`
  if (upper.includes('WITH TIME ZONE') || upper.includes('WITH LOCAL TIME ZONE')) return `TO_TIMESTAMP_TZ('${clean}', 'YYYY-MM-DD HH24:MI:SS.FF9 TZR TZD')`
  const [base, fraction] = clean.split('.')
  if (fraction !== undefined) {
    const digits = fraction.replace(/[^0-9]/g, '').padEnd(9, '0').slice(0, 9)
    return `TO_TIMESTAMP('${base}.${digits}', 'YYYY-MM-DD HH24:MI:SS.FF9')`
  }
  return `TO_TIMESTAMP('${clean}', 'YYYY-MM-DD HH24:MI:SS')`
}

/** 原始驱动值 → 目标方言可执行的 SQL 字面量。 */
export function dumpLiteral(dialect, value, columnType = '') {
  if (value === null || value === undefined) return 'NULL'
  if (value instanceof Uint8Array) {
    const hex = Buffer.from(value).toString('hex')
    if (dialect === 'sqlserver') return '0x' + hex
    if (dialect === 'postgresql') return `'\\x${hex}'::bytea`
    if (ORACLE_FAMILY.has(dialect)) return `HEXTORAW('${hex}')`
    return `X'${hex}'`
  }
  if (value instanceof Date) {
    const { date, ms } = formatDateParts(value)
    if (MYSQL_FAMILY.has(dialect) || dialect === 'sqlite') return `'${date}.${ms}'`
    if (dialect === 'sqlserver') return `'${date}.${ms}'`
    if (dialect === 'postgresql') return `'${date}.${ms}'`
    return `TIMESTAMP '${date}.${ms}'`
  }
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL'
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'boolean') return ORACLE_FAMILY.has(dialect) || dialect === 'sqlserver' ? (value ? '1' : '0') : (value ? 'TRUE' : 'FALSE')
  if (typeof value === 'string') {
    if (ORACLE_FAMILY.has(dialect)) {
      const temporal = oracleTemporalLiteral(columnType, value)
      if (temporal) return temporal
    }
    return dumpQuoteString(dialect, value)
  }
  try {
    return dumpQuoteString(dialect, JSON.stringify(value))
  } catch {
    return dumpQuoteString(dialect, String(value))
  }
}

export function isLargeDumpValue(value) {
  if (typeof value === 'string') return Buffer.byteLength(value, 'utf8') > SQL_DUMP_SKIP_CELL_BYTES
  if (value instanceof Uint8Array) return value.byteLength > SQL_DUMP_SKIP_CELL_BYTES
  return false
}

export function buildDumpSelect(dialect, { schema, table, columns, primaryKeys = [], offset, limit }) {
  const qualified = dumpQualified(dialect, schema, table)
  const columnSql = columns.map(name => dumpQuoteIdent(dialect, name)).join(', ')
  const order = primaryKeys.length ? primaryKeys.map(name => dumpQuoteIdent(dialect, name)).join(', ') : ''
  const orderSql = order ? ` ORDER BY ${order}` : dialect === 'sqlserver' ? ' ORDER BY (SELECT NULL)' : ''
  if (ORACLE_FAMILY.has(dialect)) return `SELECT ${columnSql} FROM ${qualified}${orderSql} OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`
  if (dialect === 'sqlserver') return `SELECT ${columnSql} FROM ${qualified}${orderSql} OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`
  return `SELECT ${columnSql} FROM ${qualified}${orderSql} LIMIT ${limit} OFFSET ${offset}`
}

export function dumpDropStatement(dialect, schema, table) {
  const qualified = dumpQualified(dialect, schema, table)
  if (dialect === 'sqlserver') return `IF OBJECT_ID(N'${qualified.replaceAll("'", "''")}', N'U') IS NOT NULL DROP TABLE ${qualified};`
  return `DROP TABLE IF EXISTS ${qualified};`
}

function columnTypeOf(column, dialect) {
  const raw = String(column?.type ?? column?.dataType ?? column?.columnType ?? column?.udt_name ?? column?.data_type ?? '').trim()
  if (!raw) return ''
  if (dialect === 'postgresql') return PG_TYPE_MAP[raw.toLowerCase()] || raw
  return raw
}

/** 数据库未提供建表原文时，按目录列元数据生成 CREATE TABLE。 */
export function generateDumpDdl(dialect, schema, table, columns, primaryKeys = []) {
  const qualified = dumpQualified(dialect, schema, table)
  const lines = columns.map(column => {
    const parts = [dumpQuoteIdent(dialect, column.name)]
    const type = columnTypeOf(column, dialect)
    if (type) parts.push(type)
    if (column.nullable === false) parts.push('NOT NULL')
    const defaultValue = column.default ?? column.defaultValue ?? column.columnDefault
    if (defaultValue !== undefined && defaultValue !== null && defaultValue !== '') parts.push(`DEFAULT ${String(defaultValue)}`)
    return '  ' + parts.join(' ')
  })
  const keys = primaryKeys.filter(Boolean)
  if (keys.length) lines.push(`  PRIMARY KEY (${keys.map(name => dumpQuoteIdent(dialect, name)).join(', ')})`)
  return `CREATE TABLE ${qualified} (\n${lines.join(',\n')}\n);`
}

export function resolveDumpDefinition(dialect, schema, table, columns, primaryKeys, catalogDefinition) {
  const actual = catalogDefinition?.status === 'actual' && Array.isArray(catalogDefinition.values)
    ? String(catalogDefinition.values[0]?.ddl ?? '').trim()
    : ''
  if (actual) return { ddl: actual.replace(/;\s*$/, '') + ';', kind: 'actual' }
  return { ddl: generateDumpDdl(dialect, schema, table, columns, primaryKeys), kind: 'generated' }
}

/**
 * 生成单个分片：首块带结构，随后按行输出 INSERT。
 * rows 为数据库原始行数组（已按页读取）；hasMore 表示后面还有行。
 */
export function buildDumpChunk({ dialect, schema, table, columns, columnTypes = [], primaryKeys = [], definition, ddlKind = 'actual', options, rows, offset, hasMore, includeStructure }) {
  const isOracle = ORACLE_FAMILY.has(dialect)
  const qualified = dumpQualified(dialect, schema, table)
  const identColumns = columns.map(name => dumpQuoteIdent(dialect, name)).join(', ')
  const warnings = []
  let sql = ''
  if (includeStructure && options.structure && definition) {
    const structure = []
    if (options.dropTable) structure.push(dumpDropStatement(dialect, schema, table))
    structure.push(String(definition).trim())
    sql += structure.join('\n') + '\n\n'
  }
  if (!options.data) {
    return { sql, rowsRead: 0, rowsWritten: 0, skippedLarge: 0, nextOffset: offset, done: true, warning: warnings.join(' ') || undefined }
  }
  const multiRow = options.multiRow === true && !isOracle
  const groupLimit = dialect === 'sqlserver' ? Math.max(1, Math.floor(2000 / Math.max(1, columns.length))) : 100
  let rowsRead = 0, rowsWritten = 0, skippedLarge = 0
  let group = [], groupBytes = 0
  const flush = () => {
    if (!group.length) return
    if (multiRow && group.length > 1) sql += `INSERT INTO ${qualified} (${identColumns}) VALUES\n  ${group.join(',\n  ')};\n`
    else for (const tuple of group) sql += `INSERT INTO ${qualified} (${identColumns}) VALUES ${tuple};\n`
    group = []
    groupBytes = 0
  }
  for (const row of rows) {
    const values = Array.isArray(row) ? row : columns.map(name => row?.[name])
    if (options.skipLarge && values.some(isLargeDumpValue)) {
      skippedLarge += 1
      rowsRead += 1
      continue
    }
    const literals = []
    for (let index = 0; index < columns.length; index += 1) {
      literals.push(dumpLiteral(dialect, values[index], columnTypes[index] || ''))
    }
    const tuple = `(${literals.join(', ')})`
    const statementOverhead = multiRow ? 64 : 56
    const estimated = Buffer.byteLength(tuple) + 2 + (group.length === 0 ? statementOverhead : 0)
    if (rowsWritten > 0 && Buffer.byteLength(sql) + groupBytes + estimated > SQL_DUMP_CHUNK_BYTES) break
    group.push(tuple)
    groupBytes += estimated
    rowsWritten += 1
    rowsRead += 1
    if (group.length >= groupLimit) flush()
  }
  flush()
  if (skippedLarge > 0) warnings.push(`跳过 ${skippedLarge} 行超过 256 KiB 的单值。`)
  const consumedAll = rowsRead === rows.length
  return {
    sql,
    rowsRead,
    rowsWritten,
    skippedLarge,
    nextOffset: offset + rowsRead,
    done: consumedAll && !hasMore,
    warning: warnings.join(' ') || undefined,
  }
}

export function dumpColumnNames(columns) {
  return (Array.isArray(columns) ? columns : []).map(column => String(typeof column === 'string' ? column : column?.name ?? '')).filter(Boolean)
}

export function dumpColumnTypes(dialect, columns) {
  return (Array.isArray(columns) ? columns : []).map(column => column ? columnTypeOf(column, dialect) : '')
}