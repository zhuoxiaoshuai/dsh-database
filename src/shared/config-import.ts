import { isMap, isScalar, isSeq, parseAllDocuments } from 'yaml'

export const CONFIG_IMPORT_MAX_FILES = 100
export const CONFIG_IMPORT_MAX_FILE_BYTES = 1024 * 1024
export const CONFIG_IMPORT_MAX_TOTAL_BYTES = 10 * 1024 * 1024
export const CONFIG_IMPORT_MAX_PLACEHOLDER_DEPTH = 5
export const CONFIG_IMPORT_BATCH_LIMIT = 50

export type ConfigDocumentFormat = 'yaml' | 'properties' | 'json'
export type ConfigImportSource = 'file' | 'nacos'
export type ConfigImportDialect = 'mysql' | 'oracle' | 'redis' | 'kafka' | 'nacos'

export type ConfigImportFields = {
  name: string
  dialect: ConfigImportDialect
  host?: string
  port?: number
  database?: string
  username?: string
  oracleMode?: 'service' | 'sid'
  tls?: boolean
  redisMode?: 'standalone'
  brokers?: string[]
  saslMechanism?: 'none'
  protocol?: 'http' | 'https'
  contextPath?: string
}

export type ConfigIssue = {
  kind: 'unsupported' | 'invalid' | 'missing-field' | 'missing-placeholder' | 'placeholder-cycle' | 'placeholder-depth' | 'duplicate-key'
  message: string
  keyPath?: string
}

export type ConfigEvidence = {
  source: ConfigImportSource
  sourceLabel: string
  namespaceId?: string
  group?: string
  dataId?: string
  fileIndex?: number
  docIndex?: number
  keyPath: string
}

export type ConfigCandidate = {
  candidateId: string
  source: ConfigImportSource
  dialect: ConfigImportDialect | 'other'
  typeLabel: string
  name: string
  fields: Partial<ConfigImportFields>
  evidence: ConfigEvidence
  issues: ConfigIssue[]
}

export type ConfigDocument = {
  source: ConfigImportSource
  sourceLabel: string
  content: string
  format?: ConfigDocumentFormat
  namespaceId?: string
  group?: string
  dataId?: string
  fileIndex?: number
}

export type ConfigDocumentIssue = {
  source: ConfigImportSource
  sourceLabel: string
  message: string
}

export type ConfigImportParseResult = {
  candidates: ConfigCandidate[]
  scanned: number
  skipped: { count: number; reasons: Record<string, number> }
  documentIssues: ConfigDocumentIssue[]
}

type Format = ConfigDocumentFormat
type Entry = { key: string; value: string }
type Unit = { docIndex: number; fields: Map<string, string>; lookup: Map<string, Entry>; duplicates: string[] }

const PLACEHOLDER = /\$\{([^{}]+)\}/g
const MYSQL_IGNORED_PARAMS = new Set(['servertimezone', 'useunicode', 'characterencoding', 'allowpublickeyretrieval', 'connecttimeout', 'sockettimeout', 'useinformationschema', 'tinyint1isbit', 'nullcatalogmeanscurrent'])
const HOST_PATTERN = /^[A-Za-z0-9._:-]+$/
const ORACLE_TARGET = /^[a-zA-Z0-9._$#-]+$/
const NACOS_PATH = /^\/(?:[A-Za-z0-9_-]+\/?)*$/
const REDIS_DB = /^(0|[1-9]\d{0,4})$/

function bump(reasons: Record<string, number>, reason: string) {
  reasons[reason] = (reasons[reason] || 0) + 1
}

function cleanText(value: string) {
  const text = value.trim()
  if (!text) return ''
  return text.length > 120 ? `${text.slice(0, 119)}…` : text
}

function hashIdentity(text: string) {
  let hash = 2166136261
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

function addIssue(issues: ConfigIssue[], issue: ConfigIssue) {
  if (!issues.some(item => item.kind === issue.kind && item.message === issue.message)) issues.push(issue)
}

function decodePart(value: string) {
  try { return decodeURIComponent(value) } catch { return undefined }
}

function parseBoolean(value: string) {
  const text = value.trim().toLowerCase()
  if (['true', 'yes', '1'].includes(text)) return true
  if (['false', 'no', '0'].includes(text)) return false
  return undefined
}

function validHost(host: string) {
  return !!host && host.length <= 253 && HOST_PATTERN.test(host) && !host.includes('://')
}

function parseHostPort(raw: string, defaultPort: number) {
  const text = raw.trim()
  if (!text || /[\s/?#@]/.test(text)) return undefined
  const bracketed = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(text)
  const plain = /^([^:[\]]+)(?::(\d{1,5}))?$/.exec(text)
  const match = bracketed || plain
  if (!match) return undefined
  const host = bracketed ? match[1] : match[1]
  if (bracketed && (!/^[0-9a-fA-F:.]+$/.test(host) || !host.includes(':'))) return undefined
  if (!validHost(host)) return undefined
  const port = match[2] === undefined ? defaultPort : Number(match[2])
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined
  return { host, port }
}

function validPort(value: number) {
  return Number.isInteger(value) && value >= 1 && value <= 65535
}

export function configFormatFromName(name?: string, type?: string): ConfigDocumentFormat | undefined {
  const normalizedType = typeof type === 'string' ? type.trim().toLowerCase() : ''
  if (['yaml', 'yml'].includes(normalizedType)) return 'yaml'
  if (normalizedType === 'properties') return 'properties'
  if (normalizedType === 'json') return 'json'
  if (typeof name !== 'string') return undefined
  const lower = name.toLowerCase()
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml'
  if (lower.endsWith('.properties')) return 'properties'
  if (lower.endsWith('.json')) return 'json'
  return undefined
}

function detectFormat(document: ConfigDocument): Format {
  const named = document.format || configFormatFromName(document.dataId) || configFormatFromName(document.sourceLabel)
  if (named) return named
  const text = document.content.trim()
  if (!text) return 'yaml'
  if (/^[{[]/.test(text)) {
    try { JSON.parse(text); return 'json' } catch { /* fall through */ }
  }
  if (text.split(/\r?\n/).some(line => /^[ \t]*[^#!\s][^=:\n]*=/.test(line))) return 'properties'
  return 'yaml'
}

function flattenValue(value: unknown, prefix: string, fields: Map<string, string>, duplicates: string[]) {
  if (value === null || value === undefined) return
  if (isScalar(value)) {
    const scalar = value.value
    if (prefix && scalar !== null && scalar !== undefined) setField(prefix, String(scalar), fields, duplicates)
    return
  }
  if (isSeq(value)) {
    value.items.forEach((item, index) => flattenValue(item, `${prefix}[${index}]`, fields, duplicates))
    return
  }
  if (isMap(value)) {
    for (const pair of value.items) {
      const key = isScalar(pair.key) ? (pair.key.value === null || pair.key.value === undefined ? '' : String(pair.key.value)) : ''
      if (!key) continue
      flattenValue(pair.value, prefix ? `${prefix}.${key}` : key, fields, duplicates)
    }
    return
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    if (prefix) setField(prefix, String(value), fields, duplicates)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => flattenValue(item, `${prefix}[${index}]`, fields, duplicates))
    return
  }
  if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) flattenValue(item, prefix ? `${prefix}.${key}` : key, fields, duplicates)
  }
}

function setField(key: string, value: string, fields: Map<string, string>, duplicates: string[]) {
  if (fields.has(key)) {
    if (!duplicates.includes(key)) duplicates.push(key)
    return
  }
  fields.set(key, value)
}

function propertiesFields(text: string, fields: Map<string, string>, duplicates: string[]) {
  let pending = ''
  const lines = text.split(/\r?\n/)
  for (const raw of lines) {
    if (!pending && /^\s*[#!]/.test(raw)) continue
    const continuation = /(^|[^\\])\\\s*$/.test(raw)
    if (continuation) {
      pending += raw.replace(/\\\s*$/, '')
      continue
    }
    const logical = (pending + raw).trim()
    pending = ''
    if (!logical) continue
    const index = logical.search(/[=:]/)
    const key = (index < 0 ? logical : logical.slice(0, index)).trim()
    if (!key) continue
    setField(key, index < 0 ? '' : logical.slice(index + 1).trim(), fields, duplicates)
  }
  if (pending.trim()) {
    const logical = pending.trim()
    const index = logical.search(/[=:]/)
    const key = (index < 0 ? logical : logical.slice(0, index)).trim()
    if (key) setField(key, index < 0 ? '' : logical.slice(index + 1).trim(), fields, duplicates)
  }
}

function buildUnits(document: ConfigDocument, format: Format): { units: Unit[]; errors: string[]; empty: boolean } {
  const text = document.content
  if (typeof text !== 'string' || !text.trim()) return { units: [], errors: [], empty: true }
  const units: Unit[] = []
  const errors: string[] = []
  if (format === 'json') {
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { return { units: [], errors: ['JSON 解析失败。'], empty: false } }
    const fields = new Map<string, string>()
    const duplicates: string[] = []
    flattenValue(parsed, '', fields, duplicates)
    if (!fields.size) return { units: [], errors: [], empty: true }
    units.push({ docIndex: 0, fields, lookup: makeLookup(fields), duplicates })
    return { units, errors, empty: false }
  }
  if (format === 'properties') {
    const fields = new Map<string, string>()
    const duplicates: string[] = []
    propertiesFields(text, fields, duplicates)
    if (!fields.size) return { units: [], errors: [], empty: true }
    units.push({ docIndex: 0, fields, lookup: makeLookup(fields), duplicates })
    return { units, errors, empty: false }
  }
  let docs: ReturnType<typeof parseAllDocuments>
  try { docs = parseAllDocuments(text, { prettyErrors: false }) } catch { return { units: [], errors: ['YAML 解析失败。'], empty: false } }
  docs.forEach((doc, docIndex) => {
    if (doc.errors?.length) {
      const line = doc.errors[0]?.linePos?.[0]?.line
      errors.push(line ? `第 ${line} 行存在 YAML 语法错误。` : 'YAML 语法错误。')
      return
    }
    if (!doc.contents) return
    const fields = new Map<string, string>()
    const duplicates: string[] = []
    flattenValue(doc.contents, '', fields, duplicates)
    if (fields.size) units.push({ docIndex, fields, lookup: makeLookup(fields), duplicates })
  })
  return { units, errors, empty: !units.length && !errors.length }
}

function makeLookup(fields: Map<string, string>) {
  const lookup = new Map<string, Entry>()
  for (const [key, value] of fields) {
    const normalized = key.toLowerCase()
    if (!lookup.has(normalized)) lookup.set(normalized, { key, value })
  }
  return lookup
}

function resolveText(text: string, fields: Map<string, string>, baseKey: string, issues: ConfigIssue[], stack: Set<string> = new Set(), depth = 0): string | undefined {
  const matches = [...text.matchAll(PLACEHOLDER)]
  if (!matches.length) return text
  if (depth >= CONFIG_IMPORT_MAX_PLACEHOLDER_DEPTH) {
    addIssue(issues, { kind: 'placeholder-depth', message: `变量嵌套超过 ${CONFIG_IMPORT_MAX_PLACEHOLDER_DEPTH} 层。`, keyPath: baseKey })
    return undefined
  }
  let result = ''
  let cursor = 0
  for (const match of matches) {
    const token = match[1]
    const colon = token.indexOf(':')
    const name = (colon < 0 ? token : token.slice(0, colon)).trim()
    const fallback = colon < 0 ? undefined : token.slice(colon + 1)
    if (!name) {
      addIssue(issues, { kind: 'invalid', message: '变量占位符格式无效。', keyPath: baseKey })
      return undefined
    }
    let replacement: string
    let nextStack = stack
    if (fields.has(name)) {
      if (stack.has(name)) {
        addIssue(issues, { kind: 'placeholder-cycle', message: `变量 ${name} 存在循环引用。`, keyPath: baseKey })
        return undefined
      }
      replacement = fields.get(name) ?? ''
      nextStack = new Set(stack)
      nextStack.add(name)
    } else if (fallback !== undefined) {
      replacement = fallback
    } else {
      addIssue(issues, { kind: 'missing-placeholder', message: `变量 ${name} 未定义。`, keyPath: baseKey })
      return undefined
    }
    const nested = resolveText(replacement, fields, baseKey, issues, nextStack, depth + 1)
    if (nested === undefined) return undefined
    result += text.slice(cursor, match.index) + nested
    cursor = match.index + match[0].length
  }
  return result + text.slice(cursor)
}

function resolveEntry(entry: Entry | undefined, unit: Unit, issues: ConfigIssue[]) {
  if (!entry) return undefined
  return resolveText(entry.value, unit.fields, entry.key, issues)
}

function missingField(issues: ConfigIssue[], message: string, keyPath: string) {
  addIssue(issues, { kind: 'missing-field', message, keyPath })
}

function truncateName(value: string, fallback: string) {
  const text = value.trim()
  return (text || fallback).slice(0, 80)
}

function pickName(alias: string | undefined, appName: string | undefined, suffix: string, fallback: string) {
  const trimmedAlias = alias?.trim()
  if (trimmedAlias) return truncateName(trimmedAlias, fallback)
  if (appName?.trim()) return truncateName(`${appName.trim()}-${suffix}`, fallback)
  return truncateName(fallback, suffix)
}

function computeCandidateId(dialect: ConfigCandidate['dialect'], fields: Partial<ConfigImportFields>, fallbackKey: string) {
  const known = !!fields.dialect && dialect === fields.dialect
  if (known && (fields.host || fields.brokers?.length)) {
    const identity = [
      fields.dialect,
      fields.host?.toLowerCase() ?? '',
      fields.port ?? '',
      fields.database ?? '',
      fields.username ?? '',
      fields.oracleMode ?? '',
      fields.tls ? 'tls' : 'plain',
      fields.redisMode ?? '',
      fields.protocol ?? '',
      fields.contextPath ?? '',
      (fields.brokers ?? []).join(','),
    ].join('\0')
    return `${dialect}_${hashIdentity(identity)}`
  }
  return `cfg_${hashIdentity(fallbackKey)}`
}

function cleanFields(fields: Partial<ConfigImportFields>): Partial<ConfigImportFields> {
  const out: Partial<ConfigImportFields> = {}
  if (typeof fields.name === 'string') out.name = fields.name
  if (fields.dialect) out.dialect = fields.dialect
  if (typeof fields.host === 'string' && fields.host) out.host = fields.host
  if (typeof fields.port === 'number' && fields.port) out.port = fields.port
  if (typeof fields.database === 'string') out.database = fields.database
  if (typeof fields.username === 'string') out.username = fields.username
  if (fields.oracleMode) out.oracleMode = fields.oracleMode
  if (fields.tls !== undefined) out.tls = fields.tls
  if (fields.redisMode) out.redisMode = fields.redisMode
  if (Array.isArray(fields.brokers)) out.brokers = [...fields.brokers]
  if (fields.saslMechanism) out.saslMechanism = fields.saslMechanism
  if (fields.protocol) out.protocol = fields.protocol
  if (typeof fields.contextPath === 'string') out.contextPath = fields.contextPath
  return out
}

function getLookup(unit: Unit, key: string) {
  return unit.lookup.get(key.toLowerCase())
}

function appNameOf(unit: Unit) {
  const entry = getLookup(unit, 'spring.application.name')
  if (!entry) return undefined
  const issues: ConfigIssue[] = []
  const value = resolveEntry(entry, unit, issues)
  return value?.trim() || undefined
}

function parseMysqlUrl(url: string): { ok: true; host: string; port: number; database: string; username?: string } | { ok: false; kind: 'invalid' | 'unsupported'; message: string } {
  let parsed: URL
  try { parsed = new URL(url.replace(/^jdbc:/i, '')) } catch { return { ok: false, kind: 'invalid', message: 'MySQL 连接串格式不正确。' } }
  if (parsed.protocol !== 'mysql:') return { ok: false, kind: 'invalid', message: 'MySQL 连接串协议无效。' }
  if (parsed.hash) return { ok: false, kind: 'invalid', message: 'MySQL 连接串不支持片段。' }
  const host = parsed.hostname.replace(/^\[|\]$/g, '')
  if (!validHost(host)) return { ok: false, kind: 'invalid', message: 'MySQL 主机地址无效。' }
  const port = parsed.port ? Number(parsed.port) : 3306
  if (!validPort(port)) return { ok: false, kind: 'invalid', message: 'MySQL 端口无效。' }
  const rawDatabase = parsed.pathname.startsWith('/') ? parsed.pathname.slice(1) : parsed.pathname
  const database = decodePart(rawDatabase)
  if (database === undefined || database.includes('/')) return { ok: false, kind: 'invalid', message: 'MySQL 数据库名无效。' }
  const seen = new Set<string>()
  for (const [rawKey, value] of parsed.searchParams) {
    const key = rawKey.toLowerCase() === 'ssl-mode' ? 'sslmode' : rawKey.toLowerCase()
    if (seen.has(key)) return { ok: false, kind: 'invalid', message: `连接参数重复：${rawKey}。` }
    seen.add(key)
    if (key === 'usessl' || key === 'requiressl' || key === 'tls') {
      const flag = parseBoolean(value)
      if (flag === undefined) return { ok: false, kind: 'invalid', message: `${rawKey} 取值无效。` }
      if (flag) return { ok: false, kind: 'unsupported', message: '首版不支持 MySQL TLS 配置。' }
      continue
    }
    if (key === 'sslmode') {
      const mode = value.trim().toUpperCase()
      if (mode === 'DISABLED') continue
      if (['REQUIRED', 'VERIFY_CA', 'VERIFY_IDENTITY', 'PREFERRED'].includes(mode)) return { ok: false, kind: 'unsupported', message: '首版不支持 MySQL TLS 配置。' }
      return { ok: false, kind: 'invalid', message: `${rawKey} 取值无效。` }
    }
    if (!MYSQL_IGNORED_PARAMS.has(key)) return { ok: false, kind: 'unsupported', message: `不支持的连接参数：${rawKey}。` }
  }
  let rawUsername = ''
  if (parsed.username) {
    const decoded = decodePart(parsed.username)
    if (decoded === undefined) return { ok: false, kind: 'invalid', message: 'MySQL 用户名编码无效。' }
    rawUsername = decoded
  }
  return { ok: true, host, port, database, ...(rawUsername ? { username: rawUsername } : {}) }
}

function parseOracleUrl(url: string): { ok: true; host: string; port: number; database: string; oracleMode: 'service' | 'sid' } | { ok: false; kind: 'invalid' | 'unsupported'; message: string } {
  const text = url.trim()
  if (/description/i.test(text)) return { ok: false, kind: 'unsupported', message: '首版不支持 Oracle DESCRIPTION / RAC 连接串。' }
  const service = /^jdbc:oracle:(?:thin|oci):@(?:\/\/)?([^/\s]+)\/([^/?#\s]+)$/i.exec(text)
  if (service) {
    const parsed = parseHostPort(service[1], 1521)
    const database = service[2].replace(/[/;]+$/, '')
    if (!parsed) return { ok: false, kind: 'invalid', message: 'Oracle 主机或端口无效。' }
    if (!ORACLE_TARGET.test(database)) return { ok: false, kind: 'invalid', message: 'Oracle 服务名无效。' }
    return { ok: true, ...parsed, database, oracleMode: 'service' }
  }
  const sid = /^jdbc:oracle:(?:thin|oci):@([^/\s]+):([^:/\s]+)$/i.exec(text)
  if (sid) {
    const parsed = parseHostPort(sid[1], 1521)
    const database = sid[2].replace(/[/;]+$/, '')
    if (!parsed) return { ok: false, kind: 'invalid', message: 'Oracle 主机或端口无效。' }
    if (!ORACLE_TARGET.test(database)) return { ok: false, kind: 'invalid', message: 'Oracle SID 无效。' }
    return { ok: true, ...parsed, database, oracleMode: 'sid' }
  }
  return { ok: false, kind: 'unsupported', message: '首版不支持该 Oracle 连接串格式。' }
}

function jdbcKind(rawUrl: string) {
  const match = /^jdbc:([a-z0-9]+):/i.exec(rawUrl.trim())
  const driver = match?.[1]?.toLowerCase() ?? ''
  if (driver === 'mysql') return { dialect: 'mysql' as const, typeLabel: 'MySQL' }
  if (driver === 'oracle') return { dialect: 'oracle' as const, typeLabel: 'Oracle' }
  if (driver === 'postgresql') return { dialect: 'other' as const, typeLabel: 'PostgreSQL', message: '首版暂不支持 PostgreSQL 配置导入。' }
  if (driver === 'sqlserver') return { dialect: 'other' as const, typeLabel: 'SQL Server', message: '首版暂不支持 SQL Server 配置导入。' }
  if (driver === 'oceanbase') return { dialect: 'other' as const, typeLabel: 'OceanBase', message: '首版暂不支持 OceanBase 配置导入。' }
  if (driver) return { dialect: 'other' as const, typeLabel: driver.toUpperCase(), message: `首版不支持 ${driver} 连接。` }
  return { dialect: 'other' as const, typeLabel: 'JDBC', message: '首版不支持该 JDBC 连接串。' }
}

function aliasOfDatasourceKey(normalizedKey: string) {
  const match = /^spring\.datasource\.dynamic\.datasource\.([^.]+)\.(?:jdbc-url|url)$/.exec(normalizedKey)
  return match?.[1]
}

function baseOfDatasourceKey(normalizedKey: string) {
  return normalizedKey.replace(/\.(?:jdbc-url|url)$/, '')
}

function extractJdbc(unit: Unit, document: ConfigDocument, appName: string | undefined, add: (candidate: Omit<ConfigCandidate, 'candidateId' | 'source'>) => void) {
  for (const [normalized, entry] of unit.lookup) {
    if (!/^.*datasource.*\.(?:jdbc-url|url)$/.test(normalized)) continue
    const issues: ConfigIssue[] = []
    const resolved = resolveEntry(entry, unit, issues)
    const kind = jdbcKind(resolved ?? entry.value)
    const alias = aliasOfDatasourceKey(normalized)
    const base = baseOfDatasourceKey(normalized)
    const evidenceKey = entry.key
    if (kind.dialect === 'other') {
      add({
        dialect: 'other',
        typeLabel: kind.typeLabel,
        name: pickName(alias, appName, kind.typeLabel.toLowerCase(), kind.typeLabel),
        fields: { name: pickName(alias, appName, kind.typeLabel.toLowerCase(), kind.typeLabel) },
        evidence: makeEvidence(document, unit, evidenceKey),
        issues: resolved === undefined ? issues : [{ kind: 'unsupported', message: kind.message ?? '首版不支持该连接类型。', keyPath: evidenceKey }],
      })
      continue
    }
    const usernameEntry = getLookup(unit, `${base}.username`) || getLookup(unit, `${base}.user`)
    let username = resolveEntry(usernameEntry, unit, issues)
    if (resolved === undefined) {
      const name = alias || appName || kind.typeLabel
      add({
        dialect: kind.dialect,
        typeLabel: kind.typeLabel,
        name: truncateName(name, kind.typeLabel),
        fields: { name: truncateName(name, kind.typeLabel), dialect: kind.dialect },
        evidence: makeEvidence(document, unit, evidenceKey),
        issues,
      })
      continue
    }
    if (kind.dialect === 'mysql') {
      const parsed = parseMysqlUrl(resolved)
      if (!parsed.ok) {
        add({
          dialect: 'mysql',
          typeLabel: 'MySQL',
          name: pickName(alias, appName, 'mysql', 'MySQL'),
          fields: { name: pickName(alias, appName, 'mysql', 'MySQL'), dialect: 'mysql' },
          evidence: makeEvidence(document, unit, evidenceKey),
          issues: [...issues, { kind: parsed.kind, message: parsed.message, keyPath: evidenceKey }],
        })
        continue
      }
      username = username?.trim() || parsed.username || ''
      if (username.length > 128) addIssue(issues, { kind: 'invalid', message: '用户名长度超过限制。', keyPath: usernameEntry?.key ?? evidenceKey })
      if (!username && !issues.some(issue => issue.kind === 'missing-placeholder' || issue.kind === 'placeholder-cycle' || issue.kind === 'placeholder-depth')) {
        missingField(issues, '缺少用户名。', usernameEntry?.key ?? evidenceKey)
      }
      const name = pickName(alias, appName, 'mysql', parsed.database || 'MySQL')
      add({
        dialect: 'mysql',
        typeLabel: 'MySQL',
        name,
        fields: { name, dialect: 'mysql', host: parsed.host, port: parsed.port, database: parsed.database, username },
        evidence: makeEvidence(document, unit, evidenceKey),
        issues,
      })
      continue
    }
    const parsed = parseOracleUrl(resolved)
    if (!parsed.ok) {
      add({
        dialect: 'oracle',
        typeLabel: 'Oracle',
        name: pickName(alias, appName, 'oracle', 'Oracle'),
        fields: { name: pickName(alias, appName, 'oracle', 'Oracle'), dialect: 'oracle' },
        evidence: makeEvidence(document, unit, evidenceKey),
        issues: [...issues, { kind: parsed.kind, message: parsed.message, keyPath: evidenceKey }],
      })
      continue
    }
    username = username?.trim() || ''
    if (username.length > 128) addIssue(issues, { kind: 'invalid', message: '用户名长度超过限制。', keyPath: usernameEntry?.key ?? evidenceKey })
    if (!username && !issues.some(issue => issue.kind === 'missing-placeholder' || issue.kind === 'placeholder-cycle' || issue.kind === 'placeholder-depth')) {
      missingField(issues, '缺少用户名。', usernameEntry?.key ?? evidenceKey)
    }
    const name = pickName(alias, appName, 'oracle', parsed.database || 'Oracle')
    add({
      dialect: 'oracle',
      typeLabel: 'Oracle',
      name,
      fields: { name, dialect: 'oracle', host: parsed.host, port: parsed.port, database: parsed.database, username, oracleMode: parsed.oracleMode },
      evidence: makeEvidence(document, unit, evidenceKey),
      issues,
    })
  }
}

function firstPrefixKey(unit: Unit, prefix: string, starts: string[]) {
  for (const [key, entry] of unit.lookup) {
    if (!key.startsWith(`${prefix}.`)) continue
    const tail = key.slice(prefix.length + 1)
    if (starts.some(start => tail === start || tail.startsWith(`${start}.`))) return entry
  }
  return undefined
}

function parseRedisUrl(value: string): { ok: true; host: string; port: number; database?: string; username?: string; tls: boolean } | { ok: false; message: string } {
  let parsed: URL
  try { parsed = new URL(value) } catch { return { ok: false, message: 'Redis 连接串格式不正确。' } }
  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') return { ok: false, message: 'Redis 连接串协议无效。' }
  if (parsed.search || parsed.hash) return { ok: false, message: 'Redis 连接串不支持查询参数或片段。' }
  const host = parsed.hostname.replace(/^\[|\]$/g, '')
  if (!validHost(host)) return { ok: false, message: 'Redis 主机地址无效。' }
  const port = parsed.port ? Number(parsed.port) : 6379
  if (!validPort(port)) return { ok: false, message: 'Redis 端口无效。' }
  let database: string | undefined
  if (parsed.pathname && parsed.pathname !== '/') {
    const match = /^\/(\d+)$/.exec(parsed.pathname)
    if (!match || !REDIS_DB.test(match[1]) || Number(match[1]) > 65535) return { ok: false, message: 'Redis DB 编号无效。' }
    database = String(Number(match[1]))
  }
  let username = ''
  if (parsed.username) {
    const decoded = decodePart(parsed.username)
    if (decoded === undefined) return { ok: false, message: 'Redis 用户名编码无效。' }
    username = decoded
  }
  return { ok: true, host, port, ...(database !== undefined ? { database } : {}), ...(username ? { username } : {}), tls: parsed.protocol === 'rediss:' }
}

function extractRedis(unit: Unit, document: ConfigDocument, appName: string | undefined, add: (candidate: Omit<ConfigCandidate, 'candidateId' | 'source'>) => void) {
  for (const prefix of ['spring.redis', 'spring.data.redis']) {
    const sentinelKey = firstPrefixKey(unit, prefix, ['sentinel', 'cluster'])
    const keys = ['url', 'host', 'port', 'database', 'username', 'ssl', 'ssl.enabled']
    const entries = new Map(keys.map(key => [key, getLookup(unit, `${prefix}.${key}`)]))
    const present = [...entries.values()].filter((entry): entry is Entry => !!entry)
    if (!sentinelKey && !present.length) continue
    const name = appName ? truncateName(`${appName}-redis`, 'Redis') : 'Redis'
    const firstKey = sentinelKey?.key ?? present[0].key
    if (sentinelKey) {
      add({
        dialect: 'redis',
        typeLabel: 'Redis',
        name,
        fields: { name, dialect: 'redis' },
        evidence: makeEvidence(document, unit, firstKey),
        issues: [{ kind: 'unsupported', message: '首版不支持 Redis 哨兵或集群连接。', keyPath: sentinelKey.key }],
      })
      continue
    }
    const issues: ConfigIssue[] = []
    const url = resolveEntry(entries.get('url'), unit, issues)
    const hostEntry = resolveEntry(entries.get('host'), unit, issues)
    const portText = resolveEntry(entries.get('port'), unit, issues)
    const dbText = resolveEntry(entries.get('database'), unit, issues)
    const username = resolveEntry(entries.get('username'), unit, issues)?.trim() ?? ''
    const sslText = resolveEntry(entries.get('ssl'), unit, issues)
    const sslEnabledText = resolveEntry(entries.get('ssl.enabled'), unit, issues)
    let explicitTls: boolean | undefined
    if (sslText !== undefined) {
      const parsed = parseBoolean(sslText)
      if (parsed === undefined) addIssue(issues, { kind: 'invalid', message: 'Redis TLS 取值无效。', keyPath: entries.get('ssl')!.key })
      else explicitTls = parsed
    }
    if (sslEnabledText !== undefined) {
      const parsed = parseBoolean(sslEnabledText)
      if (parsed === undefined) addIssue(issues, { kind: 'invalid', message: 'Redis TLS 取值无效。', keyPath: entries.get('ssl.enabled')!.key })
      else if (explicitTls !== undefined && parsed !== explicitTls) addIssue(issues, { kind: 'invalid', message: 'Redis TLS 配置冲突。', keyPath: entries.get('ssl.enabled')!.key })
      else explicitTls = parsed
    }
    let host = hostEntry
    let port: number | undefined
    let database: string | undefined
    let tls = explicitTls ?? false
    let urlUsername: string | undefined
    if (url !== undefined) {
      const parsed = parseRedisUrl(url)
      if (parsed.ok) {
        host = parsed.host
        port = parsed.port
        database = parsed.database
        urlUsername = parsed.username
        if (hostEntry !== undefined && hostEntry.toLowerCase() !== parsed.host.toLowerCase()) addIssue(issues, { kind: 'invalid', message: 'Redis URL 与独立连接字段不一致。', keyPath: entries.get('host')!.key })
        if (portText !== undefined && Number(portText) !== parsed.port) addIssue(issues, { kind: 'invalid', message: 'Redis URL 与独立连接字段不一致。', keyPath: entries.get('port')!.key })
        const urlDb = parsed.database ?? '0'
        if (dbText !== undefined && String(Number(dbText)) !== urlDb) addIssue(issues, { kind: 'invalid', message: 'Redis URL 与独立连接字段不一致。', keyPath: entries.get('database')!.key })
        if (explicitTls !== undefined && explicitTls !== parsed.tls) addIssue(issues, { kind: 'invalid', message: 'Redis URL 与 TLS 配置不一致。', keyPath: entries.get('ssl')?.key ?? firstKey })
        tls = parsed.tls
      } else {
        addIssue(issues, { kind: 'invalid', message: parsed.message, keyPath: entries.get('url')!.key })
      }
    }
    if (url === undefined || hostEntry !== undefined && !port) {
      const parsedPort = portText === undefined ? 6379 : /^\d+$/.test(portText.trim()) ? Number(portText) : NaN
      if (!validPort(parsedPort)) addIssue(issues, { kind: 'invalid', message: 'Redis 端口无效。', keyPath: entries.get('port')?.key ?? firstKey })
      else if (port === undefined) port = parsedPort
      if (database === undefined) {
        if (dbText === undefined) database = '0'
        else {
          const value = dbText.trim()
          if (!REDIS_DB.test(value) || Number(value) > 65535) addIssue(issues, { kind: 'invalid', message: 'Redis DB 编号无效。', keyPath: entries.get('database')!.key })
          else database = String(Number(value))
        }
      }
    }
    if (url === undefined && hostEntry === undefined && !issues.some(issue => issue.kind === 'missing-placeholder' || issue.kind === 'placeholder-cycle' || issue.kind === 'placeholder-depth')) {
      missingField(issues, '缺少 host。', firstKey)
    }
    const usernameFinal = username || urlUsername || ''
    if (usernameFinal.length > 128) addIssue(issues, { kind: 'invalid', message: '用户名长度超过限制。', keyPath: entries.get('username')?.key ?? firstKey })
    const fields: Partial<ConfigImportFields> = { name, dialect: 'redis', username: usernameFinal, tls, redisMode: 'standalone' }
    if (host) fields.host = host
    if (port !== undefined) fields.port = port
    if (database !== undefined) fields.database = database
    add({
      dialect: 'redis',
      typeLabel: 'Redis',
      name,
      fields,
      evidence: makeEvidence(document, unit, entries.get('url')?.key ?? entries.get('host')?.key ?? firstKey),
      issues,
    })
  }
}

function parseBroker(value: string) {
  const match = /^(\[[^\]]+\]|[^:/\s]+):(\d{1,5})$/.exec(value.trim())
  if (!match) return undefined
  const port = Number(match[2])
  if (!validPort(port)) return undefined
  const rawHost = match[1]
  const bracketed = rawHost.startsWith('[')
  const host = bracketed ? rawHost.slice(1, -1) : rawHost
  if (bracketed ? !/^[0-9a-fA-F:.]+$/.test(host) || !host.includes(':') : !/^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(host)) return undefined
  return { canonical: `${rawHost.toLowerCase()}:${port}`, host, port }
}

function kafkaAuthEntry(unit: Unit, base: string) {
  const authPattern = /(?:^|\.)(?:properties\.)?(?:security\.protocol|sasl\.mechanism|sasl\.jaas\.config|ssl\.[a-z0-9._-]+)$/
  for (const [key, entry] of unit.lookup) {
    if (base === 'spring.kafka.bootstrap-servers') {
      if (key !== 'spring.kafka.bootstrap-servers' && key.startsWith('spring.kafka.') && authPattern.test(key)) return entry
    } else if (authPattern.test(key) && !key.startsWith('spring.kafka.')) {
      return entry
    }
  }
  return undefined
}

function extractKafka(unit: Unit, document: ConfigDocument, appName: string | undefined, add: (candidate: Omit<ConfigCandidate, 'candidateId' | 'source'>) => void) {
  for (const base of ['spring.kafka.bootstrap-servers', 'bootstrap.servers']) {
    const exact = getLookup(unit, base)
    const indexed: { index: number; entry: Entry }[] = []
    for (const [key, entry] of unit.lookup) {
      const match = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\[(\\d+)\\]$`).exec(key)
      if (match) indexed.push({ index: Number(match[1]), entry })
    }
    if (!exact && !indexed.length) continue
    indexed.sort((a, b) => a.index - b.index)
    const firstKey = exact?.key ?? indexed[0].entry.key
    const name = appName ? truncateName(`${appName}-kafka`, 'Kafka') : 'Kafka'
    const issues: ConfigIssue[] = []
    const auth = kafkaAuthEntry(unit, base)
    if (auth) {
      const resolvedAuth = resolveEntry(auth, unit, issues)
      const rawAuth = (resolvedAuth ?? auth.value).trim()
      const isPlain = /(?:^|\.)security\.protocol$/.test(auth.key.toLowerCase()) && rawAuth.toUpperCase() === 'PLAINTEXT'
      if (rawAuth && !isPlain) addIssue(issues, { kind: 'unsupported', message: '首版不支持 Kafka 认证或 TLS 配置。', keyPath: auth.key })
    }
    const parts: string[] = []
    if (exact) {
      const value = resolveEntry(exact, unit, issues)
      if (value !== undefined) parts.push(value)
    } else {
      for (const item of indexed) {
        const value = resolveEntry(item.entry, unit, issues)
        if (value !== undefined) parts.push(value)
      }
    }
    const raw = parts.join(',')
    const tokens = raw.split(/[\s,]+/).map(item => item.trim()).filter(Boolean)
    if (!tokens.length && !issues.some(issue => issue.kind === 'missing-placeholder' || issue.kind === 'placeholder-cycle' || issue.kind === 'placeholder-depth')) {
      missingField(issues, '缺少 bootstrap-servers。', firstKey)
    }
    if (tokens.length > 16) addIssue(issues, { kind: 'invalid', message: 'Kafka Broker 数量超过 16 个。', keyPath: firstKey })
    const parsed = tokens.map(parseBroker)
    if (parsed.some(item => !item)) addIssue(issues, { kind: 'invalid', message: 'Broker 地址无效。', keyPath: firstKey })
    const brokers = [...new Set(parsed.filter((item): item is NonNullable<typeof item> => !!item).map(item => item.canonical))].sort()
    const fields: Partial<ConfigImportFields> = { name: appName ? name : brokers.length ? truncateName(`Kafka · ${brokers[0]}`, 'Kafka') : name, dialect: 'kafka', database: '', username: '', tls: false, saslMechanism: 'none' }
    if (parsed[0]) {
      fields.host = parsed[0].host
      fields.port = parsed[0].port
    }
    if (brokers.length) fields.brokers = brokers
    add({
      dialect: 'kafka',
      typeLabel: 'Kafka',
      name: fields.name ?? name,
      fields,
      evidence: makeEvidence(document, unit, firstKey),
      issues,
    })
  }
}

type NacosScope = { entries: Map<string, Entry>; present: boolean; first?: Entry }

const NACOS_FIELD_KEYS: Record<string, string[]> = {
  serverAddr: ['server-addr', 'serveraddr'],
  namespace: ['namespace', 'namespaceid'],
  username: ['username'],
  contextPath: ['context-path', 'contextpath'],
  protocol: ['protocol'],
}

function nacosScope(unit: Unit, prefix: string): NacosScope {
  const entries = new Map<string, Entry>()
  let first: Entry | undefined
  for (const [field, suffixes] of Object.entries(NACOS_FIELD_KEYS)) {
    for (const suffix of suffixes) {
      const entry = getLookup(unit, `${prefix}.${suffix}`)
      if (entry) {
        entries.set(field, entry)
        first ??= entry
        break
      }
    }
  }
  return { entries, present: entries.size > 0, ...(first ? { first } : {}) }
}

function parseNacosAddr(value: string, explicitProtocol: string | undefined, explicitContext: string | undefined) {
  const issues: { kind: 'unsupported' | 'invalid'; message: string }[] = []
  const items = value.split(',').map(item => item.trim()).filter(Boolean)
  if (items.length !== 1) return { issues: [{ kind: 'unsupported' as const, message: '首版仅支持单端点 Nacos 地址。' }] }
  let rest = items[0]
  let scheme: 'http' | 'https' | undefined
  const schemeMatch = /^(https?):\/\/(.+)$/i.exec(rest)
  if (schemeMatch) {
    scheme = schemeMatch[1].toLowerCase() as 'http' | 'https'
    rest = schemeMatch[2]
  }
  if (/[\s?#]/.test(rest)) return { issues: [{ kind: 'invalid' as const, message: 'Nacos 地址格式不正确。' }] }
  const slash = rest.indexOf('/')
  const hostPort = slash < 0 ? rest : rest.slice(0, slash)
  const rawPath = slash < 0 ? '' : rest.slice(slash)
  const parsed = parseHostPort(hostPort, 8848)
  if (!parsed) return { issues: [{ kind: 'invalid' as const, message: 'Nacos 主机或端口无效。' }] }
  if (rawPath && !NACOS_PATH.test(rawPath)) return { issues: [{ kind: 'invalid' as const, message: 'Nacos 路径无效。' }] }
  if (rawPath.length > 256) return { issues: [{ kind: 'invalid' as const, message: 'Nacos 路径过长。' }] }
  let protocol: 'http' | 'https' = 'http'
  if (explicitProtocol !== undefined) {
    const normalized = explicitProtocol.trim().toLowerCase()
    if (normalized !== 'http' && normalized !== 'https') return { issues: [{ kind: 'invalid' as const, message: 'Nacos 协议无效。' }] }
    if (scheme && scheme !== normalized) return { issues: [{ kind: 'invalid' as const, message: 'Nacos 协议配置冲突。' }] }
    protocol = normalized
  } else if (scheme) protocol = scheme
  let contextPath = '/nacos'
  if (explicitContext !== undefined) {
    const context = explicitContext.trim()
    if (context.length > 256 || (context && !NACOS_PATH.test(context))) return { issues: [{ kind: 'invalid' as const, message: 'Nacos 路径无效。' }] }
    contextPath = context.replace(/\/+$/, '')
  } else if (rawPath) {
    contextPath = rawPath.replace(/\/+$/, '') || '/'
  }
  return { host: parsed.host, port: parsed.port, protocol, contextPath, issues }
}

function extractNacos(unit: Unit, document: ConfigDocument, appName: string | undefined, add: (candidate: Omit<ConfigCandidate, 'candidateId' | 'source'>) => void) {
  const base = nacosScope(unit, 'spring.cloud.nacos')
  const config = nacosScope(unit, 'spring.cloud.nacos.config')
  const discovery = nacosScope(unit, 'spring.cloud.nacos.discovery')
  const subScopes = [config, discovery].filter(scope => scope.present)
  const jobs = subScopes.length ? subScopes : base.present ? [base] : []
  for (const scope of jobs) {
    const effective = (field: string) => scope.entries.get(field) ?? base.entries.get(field)
    const firstEntry = [...scope.entries.values()][0] ?? base.first
    if (!firstEntry) continue
    const issues: ConfigIssue[] = []
    const serverEntry = effective('serverAddr')
    const namespaceEntry = effective('namespace')
    const userEntry = effective('username')
    const contextEntry = effective('contextPath')
    const protocolEntry = effective('protocol')
    const serverAddr = resolveEntry(serverEntry, unit, issues)
    const namespaceRaw = resolveEntry(namespaceEntry, unit, issues)
    const username = resolveEntry(userEntry, unit, issues)?.trim() ?? ''
    const contextText = resolveEntry(contextEntry, unit, issues)
    const protocolText = resolveEntry(protocolEntry, unit, issues)
    const name = appName ? truncateName(`${appName}-nacos`, 'Nacos') : namespaceRaw && namespaceRaw !== 'public' ? truncateName(`nacos-${namespaceRaw}`, 'Nacos') : 'Nacos'
    const fields: Partial<ConfigImportFields> = { name, dialect: 'nacos' }
    if (serverEntry === undefined) {
      if (!issues.some(issue => issue.kind === 'missing-placeholder' || issue.kind === 'placeholder-cycle' || issue.kind === 'placeholder-depth')) missingField(issues, '缺少 server-addr。', firstEntry.key)
    }
    if (serverAddr !== undefined) {
      const parsed = parseNacosAddr(serverAddr, protocolText, contextText)
      for (const issue of parsed.issues) addIssue(issues, { ...issue, keyPath: serverEntry?.key ?? firstEntry.key })
      if (!parsed.issues.length && parsed.host && parsed.port) {
        fields.host = parsed.host
        fields.port = parsed.port
        fields.protocol = parsed.protocol
        fields.contextPath = parsed.contextPath
      }
    }
    let database = ''
    if (namespaceRaw !== undefined) {
      const trimmed = namespaceRaw.trim()
      if (/[\u0000-\u001f]/.test(trimmed) || trimmed.length > 128) addIssue(issues, { kind: 'invalid', message: '命名空间无效。', keyPath: namespaceEntry?.key ?? firstEntry.key })
      else database = trimmed === 'public' ? '' : trimmed
    }
    if (username.length > 128) addIssue(issues, { kind: 'invalid', message: '用户名长度超过限制。', keyPath: userEntry?.key ?? firstEntry.key })
    fields.database = database
    fields.username = username
    add({
      dialect: 'nacos',
      typeLabel: 'Nacos',
      name,
      fields,
      evidence: makeEvidence(document, unit, serverEntry?.key ?? firstEntry.key),
      issues,
    })
  }
}

function makeEvidence(document: ConfigDocument, unit: Unit, keyPath: string): ConfigEvidence {
  return {
    source: document.source,
    sourceLabel: document.sourceLabel,
    ...(document.namespaceId !== undefined ? { namespaceId: document.namespaceId } : {}),
    ...(document.group !== undefined ? { group: document.group } : {}),
    ...(document.dataId !== undefined ? { dataId: document.dataId } : {}),
    ...(document.fileIndex !== undefined ? { fileIndex: document.fileIndex } : {}),
    docIndex: unit.docIndex,
    keyPath,
  }
}

function keyScope(key: string) {
  const parts = key.toLowerCase().split('.')
  if (parts[0] === 'spring' && parts.length > 1) {
    if (parts[1] === 'cloud' && parts.length > 2 && parts[2] === 'nacos') return parts.slice(0, 4).join('.')
    return parts.slice(0, 2).join('.')
  }
  return parts[0]
}

function extractUnit(unit: Unit, document: ConfigDocument): Omit<ConfigCandidate, 'candidateId' | 'source'>[] {
  const out: Omit<ConfigCandidate, 'candidateId' | 'source'>[] = []
  const appName = appNameOf(unit)
  const add = (candidate: Omit<ConfigCandidate, 'candidateId' | 'source'>) => {
    const scope = keyScope(candidate.evidence.keyPath)
    const duplicates = unit.duplicates.filter(key => keyScope(key) === scope)
    const duplicateIssues: ConfigIssue[] = duplicates.length
      ? [{
          kind: 'duplicate-key',
          message: `存在重复的配置键：${duplicates.slice(0, 3).join('、')}${duplicates.length > 3 ? ' 等' : ''}。`,
          keyPath: duplicates[0],
        }]
      : []
    out.push({ ...candidate, fields: cleanFields(candidate.fields), issues: [...duplicateIssues, ...candidate.issues] })
  }
  extractJdbc(unit, document, appName, add)
  extractRedis(unit, document, appName, add)
  extractKafka(unit, document, appName, add)
  extractNacos(unit, document, appName, add)
  return out
}

function fallbackKey(document: ConfigDocument, unit: Unit, keyPath: string, index: number) {
  return [
    document.source,
    document.sourceLabel,
    document.namespaceId ?? '',
    document.group ?? '',
    document.dataId ?? '',
    document.fileIndex ?? '',
    unit.docIndex,
    keyPath,
    index,
  ].join('\0')
}

export function parseConfigDocuments(documents: readonly ConfigDocument[]): ConfigImportParseResult {
  const reasons: Record<string, number> = {}
  const documentIssues: ConfigDocumentIssue[] = []
  const byId = new Map<string, ConfigCandidate>()
  let scanned = 0
  let candidateIndex = 0
  for (const document of documents) {
    const format = detectFormat(document)
    const { units, errors, empty } = buildUnits(document, format)
    if (empty) {
      bump(reasons, 'no-content')
      documentIssues.push({ source: document.source, sourceLabel: document.sourceLabel, message: '配置内容为空。' })
      continue
    }
    for (const error of errors) {
      bump(reasons, 'parse-error')
      documentIssues.push({ source: document.source, sourceLabel: document.sourceLabel, message: cleanText(error) })
    }
    if (units.length) scanned += 1
    let docCandidates = 0
    for (const unit of units) {
      const extracted = extractUnit(unit, document)
      for (const raw of extracted) {
        const fallback = fallbackKey(document, unit, raw.evidence.keyPath, candidateIndex)
        candidateIndex += 1
        const candidateId = computeCandidateId(raw.dialect, raw.fields, fallback)
        const candidate: ConfigCandidate = { candidateId, source: document.source, ...raw }
        const existing = byId.get(candidateId)
        if (!existing) {
          byId.set(candidateId, candidate)
        } else {
          const keyPaths = new Set([...existing.evidence.keyPath.split(' / '), ...candidate.evidence.keyPath.split(' / ')])
          existing.evidence = { ...existing.evidence, keyPath: [...keyPaths].join(' / ') }
          if (existing.issues.length && !candidate.issues.length) {
            byId.set(candidateId, { ...candidate, evidence: existing.evidence })
          }
        }
        docCandidates += 1
      }
    }
    if (units.length && !docCandidates && !errors.length) bump(reasons, 'no-candidate')
  }
  const candidates = [...byId.values()]
  const skippedCount = Object.values(reasons).reduce((sum, count) => sum + count, 0)
  return { candidates, scanned, skipped: { count: skippedCount, reasons }, documentIssues }
}

export function configCandidateDisplayMeta(candidate: ConfigCandidate) {
  const fields = candidate.fields
  if (candidate.dialect === 'kafka') {
    if (fields.brokers?.length) return fields.brokers.join('、')
    return candidate.issues[0]?.message ?? ''
  }
  if (candidate.dialect === 'nacos') {
    const parts: string[] = []
    if (fields.host && fields.port) parts.push(`${fields.host}:${fields.port}`)
    if (fields.database) parts.push(`命名空间 ${fields.database}`)
    else parts.push('命名空间 public')
    if (fields.protocol) parts.push(fields.protocol)
    if (fields.contextPath) parts.push(fields.contextPath)
    return parts.join(' · ')
  }
  if (candidate.dialect === 'redis') {
    const target = fields.host && fields.port ? `${fields.host}:${fields.port}` : ''
    const parts = [target, fields.database !== undefined ? `db${fields.database}` : '', fields.tls ? 'TLS' : '', fields.username || ''].filter(Boolean)
    return parts.join(' · ') || (candidate.issues[0]?.message ?? '')
  }
  if (candidate.dialect === 'mysql' || candidate.dialect === 'oracle') {
    const target = fields.host && fields.port ? `${fields.host}:${fields.port}` : ''
    const parts = [target, fields.database || '', fields.username || '', candidate.dialect === 'oracle' ? (fields.oracleMode === 'sid' ? 'SID' : 'Service') : ''].filter(Boolean)
    return parts.join(' · ') || (candidate.issues[0]?.message ?? '')
  }
  return candidate.issues[0]?.message ?? ''
}