// Pure type policy, shared by catalog, DDL, DML and the browser. No driver globals.
const normalized = value => String(value || '').trim().replace(/\s+/g, ' ').toUpperCase()
const aliases = { INT: 'NUMBER(38)', INTEGER: 'NUMBER(38)', SMALLINT: 'NUMBER(38)', REAL: 'FLOAT(63)', 'DOUBLE PRECISION': 'FLOAT(126)' }
export function oracleType(column = {}) {
  const type = normalized(column.dbTypeName || column.type)
  const base = type.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim()
  let kind = 'unsupported'
  if (/^(CHAR|VARCHAR2?|NCHAR|NVARCHAR2|CHARACTER|CHARACTER VARYING|NATIONAL CHAR(?:ACTER)?(?: VARYING)?)$/.test(base)) kind = 'text'
  else if (/^(NUMBER|FLOAT|NUMERIC|DECIMAL|DEC|INTEGER|INT|SMALLINT|REAL|DOUBLE PRECISION)$/.test(base)) kind = 'number'
  else if (/^BINARY_(FLOAT|DOUBLE)$/.test(base)) kind = 'float'
  else if (base === 'DATE' || base.startsWith('TIMESTAMP')) kind = 'temporal'
  else if (base.startsWith('INTERVAL')) kind = 'interval'
  else if (/^(RAW|LONG RAW)$/.test(base)) kind = 'binary'
  else if (/^(CLOB|NCLOB|BLOB|BFILE)$/.test(base)) kind = 'lob'
  else if (base === 'LONG') kind = 'long'
  else if (/^(ROWID|UROWID)$/.test(base)) kind = 'rowid'
  else if (/^(SYS\.)?XMLTYPE$/.test(base)) kind = 'xml'
  else if (column.typeOwner && !/^(SYS|ORDSYS)$/.test(normalized(column.typeOwner)) || column.objectType || column.dbTypeClass) kind = 'object'
  const restricted = /(?:^|\.)(?:ANYDATA|ANYTYPE|ANYDATASET|REF|URITYPE|SDO_TOPO_GEOMETRY|SDO_GEORASTER)$/.test(base)
  if (restricted) kind = 'unsupported'
  const binary = kind === 'binary' || base === 'BLOB' || base === 'BFILE'
  const writable = kind !== 'unsupported' && !(kind==='object'&&column.typeMetadataComplete===false) && !column.virtual && !column.generated && column.virtualColumn !== 'YES'
  const comparable = ['text', 'number', 'float', 'temporal', 'interval', 'rowid', 'binary'].includes(kind) && base !== 'LONG RAW'
  return { type, base, kind, binary, writable, comparable, sortable: comparable && kind !== 'binary',
    filters: comparable ? ['null', 'eq', 'ne', ...(kind === 'binary' ? [] : ['gt', 'lt', 'gte', 'lte']), ...(kind === 'text' ? ['contains'] : [])] : ['null'],
    reason: kind==='object'&&column.typeMetadataComplete===false ? '对象类型版本信息不可用或已截断，请先确认结构。' : kind === 'unsupported' ? `类型 ${type || '未知'} 尚无经验证的通用转换，请使用显式投影。` : undefined }
}

export function validateOracleType(input, context = {}) {
  let type = normalized(input)
  if (aliases[type]) return aliases[type]
  type = type.replace(/^CHARACTER VARYING\b/, 'VARCHAR2').replace(/^CHARACTER\b/, 'CHAR').replace(/^NATIONAL CHARACTER VARYING\b/, 'NVARCHAR2').replace(/^NATIONAL CHAR(?:ACTER)?\b/, 'NCHAR').replace(/^(NUMERIC|DECIMAL|DEC)\b/, 'NUMBER').replace(/^VARCHAR\b/, 'VARCHAR2')
  if (/^(NUMBER|FLOAT|BINARY_FLOAT|BINARY_DOUBLE|DATE|LONG|LONG RAW|CLOB|NCLOB|BLOB|BFILE|ROWID|XMLTYPE|SYS\.XMLTYPE)$/.test(type)) return type
  let m = /^(NUMBER)\(\s*(\*|\d+)\s*(?:,\s*(-?\d+)\s*)?\)$/.exec(type)
  if (m) { const p = m[2] === '*' ? 38 : Number(m[2]), s = m[3] === undefined ? 0 : Number(m[3]); if (p >= 1 && p <= 38 && s >= -84 && s <= 127) return `NUMBER(${m[2]}${m[3] === undefined ? '' : ',' + s})` }
  m = /^FLOAT\((\d+)\)$/.exec(type)
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 126) return `FLOAT(${Number(m[1])})`
  m = /^(CHAR|VARCHAR2|NCHAR|NVARCHAR2|RAW|UROWID)(?:\(\s*(\d+)\s*(BYTE|CHAR)?\s*\))?$/.exec(type)
  if (m) {
    const [, name, size, unit] = m, n = size ? Number(size) : 1
    const extended = context.maxStringSize === 'EXTENDED'
    const max = name === 'CHAR' ? 2000 : name === 'NCHAR' ? 1000 : name === 'UROWID' ? 4000 : extended ? 32767 : name === 'RAW' ? 2000 : name === 'NVARCHAR2' ? 2000 : 4000
    if (n < 1 || n > max || unit && !['CHAR', 'VARCHAR2'].includes(name) || !size && ['VARCHAR2','NVARCHAR2','RAW'].includes(name)) throw new Error('Oracle 字段长度或字符长度语义无效，或超过已确认的数据库上限。')
    return size ? `${name}(${n}${unit ? ' ' + unit : ''})` : name
  }
  m = /^TIMESTAMP(?:\((\d+)\))?( WITH (?:LOCAL )?TIME ZONE)?$/.exec(type)
  if (m && (m[1] === undefined || Number(m[1]) <= 9)) return type
  m = /^INTERVAL YEAR(?:\((\d+)\))? TO MONTH$/.exec(type)
  if (m && (!m[1] || Number(m[1]) <= 9)) return type
  m = /^INTERVAL DAY(?:\((\d+)\))? TO SECOND(?:\((\d+)\))?$/.exec(type)
  if (m && (!m[1] || Number(m[1]) <= 9) && (!m[2] || Number(m[2]) <= 9)) return type
  if (Array.isArray(context.objectTypes) && context.objectTypes.includes(type) && /^(?:[A-Z][\w$#]*\.)?[A-Z][\w$#]*$/.test(type)) return type
  throw new Error('Oracle 字段类型或精度尚未验证。')
}

export function oracleInterval(column, value) {
  const type = normalized(column.type || column.dbTypeName)
  const ym = /YEAR/.test(type), text = String(value).trim()
  const m = (ym ? /^([+-]?)(\d+)-(\d{1,2})$/ : /^([+-]?)(\d+) (\d{1,2}):(\d{1,2}):(\d{1,2})(?:\.(\d{1,9}))?$/).exec(text)
  if (!m || ym && Number(m[3]) > 11 || !ym && (Number(m[3]) > 23 || Number(m[4]) > 59 || Number(m[5]) > 59)) throw new Error('INTERVAL 值无效。')
  const leading = Number((type.match(/(?:YEAR|DAY)\((\d+)\)/) || [])[1] ?? column.precision ?? 2)
  const fraction = Number((type.match(/SECOND\((\d+)\)/) || [])[1] ?? column.scale ?? 6)
  if (m[2].replace(/^0+/, '').length > leading || !ym && (m[6] || '').length > fraction) throw new Error('INTERVAL 值超过列精度。')
  const sign = m[1] === '-' ? '-' : '+'
  return ym ? `${sign}${m[2]}-${m[3].padStart(2,'0')}` : `${sign}${m[2]} ${m[3].padStart(2,'0')}:${m[4].padStart(2,'0')}:${m[5].padStart(2,'0')}${m[6] ? '.'+m[6] : ''}`
}

