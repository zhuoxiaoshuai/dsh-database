import { createHash } from 'node:crypto'
import { isMap, isScalar, isSeq, parseAllDocuments } from 'yaml'
import { ensureActive } from './request-cancel.mjs'

// 发现过程的硬上限：与 spec 保持一致，避免一次扫描拖垮 Nacos 与宿主。
const MAX_DATA_IDS = 200
const LIST_PAGE_SIZE = 100
const MAX_DOCUMENT_BYTES = 1024 * 1024
const SCAN_TIMEOUT_MS = 60_000

const PLACEHOLDER = /\$\{([^{}]+)\}/g
const DATASOURCE_URL_SUFFIX = /\.(?:jdbc-url|url)$/i
// 占位符主机段里这些词只描述结构，不能作为数据源别名。
const GENERIC_HOST_SEGMENTS = new Set([
  'host', 'hostname', 'port', 'url', 'jdbc', 'jdbc-url', 'jdbcurl', 'server', 'servers',
  'addr', 'address', 'endpoint', 'ip', 'node', 'target', 'name', 'db', 'database',
  'datasource', 'spring', 'connection', 'conn',
])

const invalid = message => Object.assign(new Error(message), { code: 'invalid' })

/** 拆出 host:port，兼容 IPv6 字面量与多主机（只取第一个）。 */
function parseHostPort(value, defaultPort) {
  const first = String(value || '').split(',')[0].trim()
  if (!first) return undefined
  const ipv6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(first)
  const plain = /^([^:\s]+)(?::(\d+))?$/.exec(first)
  const host = ipv6 ? ipv6[1] : plain?.[1]
  const rawPort = ipv6 ? ipv6[2] : plain?.[2]
  if (!host || /[${}\s]/.test(host)) return undefined
  const port = rawPort === undefined ? defaultPort : Number(rawPort)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined
  return { host, port }
}

/** 解析受支持的 JDBC URL；非法或当前不支持的引擎返回 undefined。 */
export function parseJdbcUrl(url) {
  if (typeof url !== 'string') return undefined
  const text = url.trim()
  if (!text) return undefined
  const mysql = /^jdbc:mysql:\/\/([^/?#]+)(?:\/([^?#]*))?/i.exec(text)
  if (mysql) {
    const parsed = parseHostPort(mysql[1], 3306)
    if (!parsed) return undefined
    return { engine: 'mysql', ...parsed, database: (mysql[2] || '').replace(/\/+$/, '') }
  }
  const oracleService = /^jdbc:oracle:(?:thin|oci):@\/\/([^/?#\s]+)\/([^?#\s]+)/i.exec(text)
    || /^jdbc:oracle:(?:thin|oci):@([^/?#\s]+)\/([^?#\s]+)/i.exec(text)
  if (oracleService) {
    const parsed = parseHostPort(oracleService[1], 1521)
    const database = oracleService[2].replace(/[/;]+$/, '')
    if (!parsed || !database) return undefined
    return { engine: 'oracle', ...parsed, database, oracleMode: 'service' }
  }
  const oracleSid = /^jdbc:oracle:(?:thin|oci):@([^/?#\s]+):([^:/?#\s]+)/i.exec(text)
  if (oracleSid) {
    const parsed = parseHostPort(oracleSid[1], 1521)
    const database = oracleSid[2].replace(/[/;]+$/, '')
    if (!parsed || !database) return undefined
    return { engine: 'oracle', ...parsed, database, oracleMode: 'sid' }
  }
  return undefined
}

function flattenInto(value, prefix, out) {
  if (value === null || value === undefined) return
  if (isScalar(value)) {
    if (prefix && value.value !== null && value.value !== undefined) out.set(prefix, String(value.value))
    return
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    if (prefix) out.set(prefix, String(value))
    return
  }
  if (isSeq(value)) {
    value.items.forEach((item, index) => flattenInto(item, `${prefix}[${index}]`, out))
    return
  }
  if (isMap(value)) {
    for (const pair of value.items) {
      const key = isScalar(pair.key) ? String(pair.key.value) : String(pair.key)
      flattenInto(pair.value, prefix ? `${prefix}.${key}` : key, out)
    }
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => flattenInto(item, `${prefix}[${index}]`, out))
    return
  }
  if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) flattenInto(item, prefix ? `${prefix}.${key}` : key, out)
  }
}

/** YAML 多文档：语法错误的文档整体跳过，不猜测内容。 */
function yamlFields(text) {
  const out = new Map()
  let docs
  try { docs = parseAllDocuments(text, { prettyErrors: false }) } catch { return out }
  for (const doc of docs) {
    if (doc.errors?.length || !doc.contents) continue
    flattenInto(doc.contents, '', out)
  }
  return out
}

/** properties 的 `key=value` / `key:value`，支持行尾反斜杠续行。 */
function propertiesFields(text) {
  const out = new Map()
  let pending = ''
  const take = line => {
    let current = pending + line
    if (/(^|[^\\])\\\s*$/.test(current)) { pending = current.replace(/\\\s*$/, ''); return }
    pending = ''
    const trimmed = current.trim()
    if (!trimmed) return
    const index = trimmed.search(/[=:]/)
    const key = (index < 0 ? trimmed : trimmed.slice(0, index)).trim()
    if (!key) return
    out.set(key, index < 0 ? '' : trimmed.slice(index + 1).trim())
  }
  for (const raw of text.split(/\r?\n/)) {
    if (!pending && /^\s*[#!]/.test(raw)) continue
    take(raw)
  }
  if (pending) take('')
  return out
}

/** 只接受路径含 datasource、键名以 .url / .jdbc-url 结尾的字符串条目。 */
function datasourceEntries(fields) {
  const entries = []
  for (const [key, value] of fields) {
    if (!DATASOURCE_URL_SUFFIX.test(key) || !key.toLowerCase().includes('datasource')) continue
    if (!value) continue
    const base = key.replace(DATASOURCE_URL_SUFFIX, '')
    const username = fields.get(`${base}.username`) ?? fields.get(`${base}.user`)
    // 密码按同一前缀取同级键；值可能是占位符，留给合并后的常量表还原。
    const password = fields.get(`${base}.password`)
    entries.push({
      key,
      url: value,
      ...(typeof username === 'string' && username ? { username: username.trim() } : {}),
      ...(typeof password === 'string' && password ? { password } : {}),
    })
  }
  return entries
}

/** 解析配置正文，返回数据源 URL 条目与全部字符串常量（常量供占位符解析）。 */
export function extractDatasourceEntries(text) {
  return scanConfig(text).entries
}

function scanConfig(text) {
  if (typeof text !== 'string' || !text.trim()) return { entries: [], fields: new Map() }
  const fields = yamlFields(text)
  const fromProperties = propertiesFields(text)
  for (const [key, value] of fromProperties) if (!fields.has(key)) fields.set(key, value)
  return { entries: datasourceEntries(fields), fields }
}

/**
 * 解析 `${a.b}` 与 `${a.b:default}`。
 * 返回 {ok:true,value,keys} 或 {ok:false,reason}；reason 为 missing / depth。
 */
export function resolvePlaceholders(value, fields, depth = 5) {
  const keys = []
  const seen = new Set()
  const resolveText = (text, remaining) => {
    const matches = [...text.matchAll(PLACEHOLDER)]
    if (!matches.length) return { ok: true, value: text }
    if (remaining <= 0) return { ok: false, reason: 'depth' }
    let result = '', cursor = 0
    for (const match of matches) {
      const token = match[1]
      const colon = token.indexOf(':')
      const key = (colon < 0 ? token : token.slice(0, colon)).trim()
      const fallback = colon < 0 ? undefined : token.slice(colon + 1)
      const stored = key && typeof fields?.get === 'function' ? fields.get(key) : undefined
      const fromStore = typeof stored === 'string' && stored
      const replacement = fromStore ? stored : fallback
      if (replacement === undefined) return { ok: false, reason: 'missing' }
      // 命中列表只记录真正从配置里取到的 key，默认值不算命中。
      if (fromStore && key && !seen.has(key)) { seen.add(key); keys.push(key) }
      const nested = resolveText(replacement, remaining - 1)
      if (!nested.ok) return nested
      result += text.slice(cursor, match.index) + nested.value
      cursor = match.index + match[0].length
    }
    return { ok: true, value: result + text.slice(cursor) }
  }
  const outcome = resolveText(value, depth)
  return outcome.ok ? { ok: true, value: outcome.value, keys } : outcome
}

/** 从 `${...}` 主机段推断别名；命中泛化词或没有占位符主机时返回 undefined。 */
export function inferAlias(url) {
  if (typeof url !== 'string') return undefined
  const match = /@\/\/(\$\{[^}]+\})|\/\/(\$\{[^}]+\})|@(\$\{[^}]+\})/.exec(url)
  const token = match?.[1] || match?.[2] || match?.[3]
  if (!token) return undefined
  const inner = token.slice(2, -1).split(':')[0]
  const segments = inner.split('.').map(item => item.trim()).filter(Boolean)
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index]
    if (!GENERIC_HOST_SEGMENTS.has(segment.toLowerCase())) return segment
  }
  return undefined
}

const sourceId = source => createHash('sha1')
  .update([source.engine, source.host, source.port, source.database, source.username || ''].join('\0'))
  .digest('hex').slice(0, 14)

function bumpSkip(reasons, reason) {
  reasons[reason] = (reasons[reason] || 0) + 1
}

/**
 * 编排一次发现：列出 data-id → 逐个读取正文 → 合并常量 → 解析 URL。
 * configs 需提供 list({namespaceId,group,...}) 与 read({namespaceId,group,dataId})，
 * 便于测试注入假实现，不依赖真实 Nacos。
 */
export async function discoverDatasources({
  configs, namespaceId, group, dataIds: requestedDataIds, now = Date.now, signal,
  maxDataIds = MAX_DATA_IDS, listPageSize = LIST_PAGE_SIZE,
  maxDocumentBytes = MAX_DOCUMENT_BYTES, timeoutMs = SCAN_TIMEOUT_MS,
} = {}) {
  if (!configs || typeof configs.list !== 'function' || typeof configs.read !== 'function') throw invalid('Nacos 配置读取服务不可用。')
  if (typeof namespaceId !== 'string') throw invalid('请明确提供 Namespace。')
  if (typeof group !== 'string' || !group || group.length > 256 || /[\x00-\x1f]/.test(group)) throw invalid('请明确提供 Group。')
  const deadline = now() + timeoutMs
  const dataIds = []
  let pageNo = 1, truncated = false, knownTotal
  if (requestedDataIds !== undefined) {
    if (!Array.isArray(requestedDataIds) || requestedDataIds.length > maxDataIds) throw invalid(`单次最多读取 ${maxDataIds} 个 Data ID。`)
    for (const dataId of requestedDataIds) {
      if (typeof dataId !== 'string' || !dataId || dataId.length > 256 || /[\x00-\x1f]/.test(dataId)) throw invalid('Data ID 无效。')
      if (!dataIds.includes(dataId)) dataIds.push(dataId)
    }
  } else while (dataIds.length < maxDataIds) {
    ensureActive(signal)
    if (now() >= deadline) { truncated = true; break }
    const page = await configs.list({ namespaceId, group, pageNo, pageSize: listPageSize }, signal)
    const rows = Array.isArray(page?.items) ? page.items : []
    if (!rows.length) break
    for (const row of rows) {
      // 列表按 Group 模糊查询，这里再用精确 Group 过滤，避免扫描到名字相近的分组。
      if (typeof row?.group === 'string' && row.group !== group) continue
      const dataId = row?.dataId
      if (typeof dataId !== 'string' || !dataId) continue
      if (dataIds.length >= maxDataIds) { truncated = true; break }
      dataIds.push(dataId)
    }
    if (Number.isFinite(Number(page?.total))) knownTotal = Number(page.total)
    if (knownTotal !== undefined && dataIds.length >= knownTotal) break
    if (rows.length < listPageSize) break
    pageNo += 1
  }
  if (!truncated && knownTotal !== undefined && dataIds.length < knownTotal) truncated = true

  const fields = new Map(), candidates = [], reasons = {}
  let scanned = 0
  for (const dataId of dataIds) {
    ensureActive(signal)
    if (now() >= deadline) { truncated = true; break }
    let document
    try { document = await configs.read({ namespaceId, group, dataId }, signal) }
    catch (error) {
      if (error?.code === 'cancelled') throw error
      bumpSkip(reasons, 'read-failed')
      continue
    }
    if (typeof document?.content !== 'string' || !document.content) { bumpSkip(reasons, 'no-content'); continue }
    if (Buffer.byteLength(document.content, 'utf8') > maxDocumentBytes) { bumpSkip(reasons, 'document-too-large'); continue }
    scanned += 1
    const extracted = scanConfig(document.content)
    for (const [key, value] of extracted.fields) if (!fields.has(key)) fields.set(key, value)
    for (const entry of extracted.entries) candidates.push({ dataId, ...entry })
  }

  const sources = [], byId = new Map()
  for (const candidate of candidates) {
    const resolved = resolvePlaceholders(candidate.url, fields)
    if (!resolved.ok) { bumpSkip(reasons, `placeholder-${resolved.reason}`); continue }
    const parsed = parseJdbcUrl(resolved.value)
    if (!parsed) { bumpSkip(reasons, 'unsupported-url'); continue }
    const usernameResult = resolvePlaceholders(candidate.username || '', fields)
    const username = usernameResult.ok ? usernameResult.value.trim() : ''
    // 密码与用户名同样还原占位符；取不到就留空，不影响候选项本身。
    // 密码只回到发起发现的人工表单，不进证据字段，也不参与去重 id。
    const passwordResult = candidate.password ? resolvePlaceholders(candidate.password, fields) : { ok: true, value: '' }
    const password = passwordResult.ok ? passwordResult.value : ''
    const placeholderKeys = [...new Set([...resolved.keys, ...(usernameResult.ok ? usernameResult.keys : [])])]
    const source = {
      id: sourceId({ ...parsed, username }),
      ...parsed,
      username,
      ...(password ? { password } : {}),
      alias: inferAlias(candidate.url),
      evidence: {
        dataId: candidate.dataId,
        key: candidate.key,
        ...(placeholderKeys.length ? { placeholders: placeholderKeys } : {}),
      },
    }
    // 同一目标在多个配置里重复出现时只保留第一条证据；密码缺失时用后续命中补齐。
    const existing = byId.get(source.id)
    if (existing) {
      if (!existing.password && source.password) existing.password = source.password
      continue
    }
    byId.set(source.id, source)
    sources.push(source)
  }
  const skippedCount = Object.values(reasons).reduce((sum, count) => sum + count, 0)
  return { sources, scanned, truncated, skipped: { count: skippedCount, reasons } }
}
