export const ORACLE_DATE_FORMAT = 'YYYY-MM-DD HH24:MI:SS'
const TEMPORAL = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:(?:\s*)(Z|[+-]\d{2}:\d{2}))?$/i

export function classifyOracleTemporal(column) {
  const type = String(column?.type || '').toUpperCase().replace(/\s+/g, ' ').trim()
  if (!type) return null
  const fromName = type.match(/TIMESTAMP\s*\((\d+)\)/)
  const rawScale = column?.scale
  const parsedScale = rawScale === null || rawScale === undefined || rawScale === '' ? NaN : Number(rawScale)
  const scale = Number.isInteger(parsedScale) ? parsedScale : (fromName ? Number(fromName[1]) : 6)
  if (type === 'DATE' || type.startsWith('DATE(') || type.startsWith('DATE ')) return { kind: 'date', scale: 0 }
  if (!/^TIMESTAMP\b/.test(type)) return null
  if (/\bWITH LOCAL TIME ZONE\b/.test(type)) return { kind: 'tsltz', scale: Number.isInteger(scale) ? scale : 6 }
  if (/\bWITH TIME ZONE\b/.test(type)) return { kind: 'tstz', scale: Number.isInteger(scale) ? scale : 6 }
  return { kind: 'timestamp', scale: Number.isInteger(scale) ? scale : 6 }
}

function assertCivil(year, month, day, hour, minute, second, era) {
  const y = Number(year), mo = Number(month), d = Number(day), h = Number(hour), mi = Number(minute), s = Number(second)
  if ([y, mo, d, h, mi, s].some(n => !Number.isInteger(n))) throw new Error('时间值无效。')
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) throw new Error('时间值无效。')
  const civil=era==='BC'?1-y:y
  const leap=civil%4===0&&(civil%100!==0||civil%400===0)
  if (y<1 || era==='BC'&&y>4712 || d>[31,leap?29:28,31,30,31,30,31,31,30,31,30,31][mo-1]) throw new Error('时间值无效。')
}

function padFraction(frac, scale) {
  const digits = frac || ''
  if (!Number.isInteger(scale) || scale < 0 || scale > 9) throw new Error('时间列精度无效。')
  if (scale === 0) {
    if (/[1-9]/.test(digits)) throw new Error('时间值精度超过列定义。')
    return ''
  }
  if (digits.length > scale && /[1-9]/.test(digits.slice(scale))) throw new Error('时间值精度超过列定义。')
  return digits.slice(0, scale).padEnd(scale, '0')
}

function parseTemporal(value,era) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('时间值无效。')
  const match = TEMPORAL.exec(value.trim())
  if (!match) throw new Error('时间值无效。')
  const [, year, month, day, hour, minute, second, fraction, zone] = match
  assertCivil(year, month, day, hour, minute, second,era)
  let offset
  if (zone) {
    if (/^z$/i.test(zone)) offset = '+00:00'
    else {
      const sign = zone[0], hh = Number(zone.slice(1, 3)), mm = Number(zone.slice(4, 6))
      if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh > 14 || mm > 59 || hh*60+mm > (sign==='-'?720:840)) throw new Error('时间值无效。')
      offset = `${sign}${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
    }
  }
  return { year, month, day, hour, minute, second, fraction: fraction || '', offset }
}

function formatCivil(parts, fraction) {
  const body = `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`
  return fraction ? `${body}.${fraction}` : body
}

export function canonicalizeOracleTemporal(column, value,era) {
  const classified = classifyOracleTemporal(column)
  if (!classified) throw new Error('不是可规范化的 Oracle 时间列。')
  const parts = parseTemporal(value,era)
  const fraction = padFraction(parts.fraction, classified.scale)
  if (classified.kind === 'date') {
    if (parts.offset) throw new Error('DATE 不接受时区偏移。')
    return formatCivil(parts, '')
  }
  if (classified.kind === 'timestamp') {
    if (parts.offset && parts.offset !== '+00:00') throw new Error('TIMESTAMP 不接受时区偏移。')
    return formatCivil(parts, fraction)
  }
  if (classified.kind === 'tsltz') {
    if (parts.offset && parts.offset !== '+00:00') throw new Error('TIMESTAMP WITH LOCAL TIME ZONE 仅接受 UTC。')
    return formatCivil(parts, fraction)
  }
  if (!parts.offset) throw new Error('TIMESTAMP WITH TIME ZONE 需要显式偏移。')
  return `${formatCivil(parts, fraction)} ${parts.offset}`
}

export function oracleTemporalExpression(classified, placeholder) {
  if (classified.kind === 'date') return `TO_DATE(${placeholder}, '${ORACLE_DATE_FORMAT}')`
  const stamp = classified.scale > 0 ? `YYYY-MM-DD HH24:MI:SS.FF${classified.scale}` : ORACLE_DATE_FORMAT
  if (classified.kind === 'timestamp') return `TO_TIMESTAMP(${placeholder}, '${stamp}')`
  if (classified.kind === 'tsltz') return `CAST(TO_TIMESTAMP(${placeholder}, '${stamp}') AS TIMESTAMP WITH LOCAL TIME ZONE)`
  const tz = classified.scale > 0 ? `${stamp} TZH:TZM` : `${ORACLE_DATE_FORMAT} TZH:TZM`
  return `TO_TIMESTAMP_TZ(${placeholder}, '${tz}')`
}

export function normalizeOracleFetchedString(value) {
  if (typeof value !== 'string') return value
  const text = value.trim()
  const match = TEMPORAL.exec(text)
  if (!match || match[0] !== text) return value
  const [, year, month, day, hour, minute, second, fraction, zone] = match
  try { assertCivil(year, month, day, hour, minute, second) } catch { return value }
  const frac = (fraction || '').replace(/0+$/, '')
  const body = `${year}-${month}-${day} ${hour}:${minute}:${second}${frac ? `.${frac}` : ''}`
  if (!zone) return body
  const offset = /^z$/i.test(zone) ? '+00:00' : zone
  return `${body} ${offset}`
}

// Extended Oracle civil syntax is kept outside JS Date (which cannot preserve FF9/BC/TZR).
export function bindExtendedOracleTemporal(column,value,placeholder) {
  if(typeof value!=='string') throw new Error('时间值无效。')
  const era=/\s+(BC|AD)$/i.exec(value.trim())
  let text=value.trim().replace(/\s+(BC|AD)$/i,'')
  const region=/\s+([A-Za-z_]+(?:\/[A-Za-z_+\-]+)+)(?:\s+([A-Za-z]{2,8}))?$/.exec(text)
  const temporal=classifyOracleTemporal(column)
  if(region && temporal.kind!=='tstz')throw new Error('区域时区仅适用于 TIMESTAMP WITH TIME ZONE。')
  if(region)text=text.slice(0,region.index)+' +00:00'
  const bc=era?.[1].toUpperCase()==='BC'
  let canonical=canonicalizeOracleTemporal(column,text,bc?'BC':'AD')
  if(region)canonical=canonical.replace(/ \+00:00$/,' '+region[1]+(region[2]?' '+region[2]:''))
  if(bc)canonical+=' BC'
  let expression=oracleTemporalExpression(temporal,placeholder)
  if(region)expression=expression.replace('TZH:TZM',region[2]?'TZR TZD':'TZR')
  if(bc)expression=expression.replace(/'\)$/," BC')").replace(/'\) AS/," BC') AS")
  return {value:canonical,expression}
}
