// 直接依赖 @redis/client：'redis' 伞包会额外加载 bloom/json/search/timeseries 四个模块，冷启动多 ~260 ms。
import { createClient, createCluster, createSentinel, RESP_TYPES } from '@redis/client'
import { nativeErrorText } from '../../connect-error.mjs'
import { redisRuntime } from './runtime.mjs'
import { isBytesString } from '../../../shared/redis-bytes.ts'

const MAX_BYTES = 1024 * 1024
// Key 列表的 SCAN COUNT：每页 500 条，把「加载全部」的往返次数压到 1/5（20 ms RTT 下 1 万 Key 由 ~6.3 s 降到 ~1.3 s）。
const SCAN_COUNT = 500
// 成员分页（HSCAN/SSCAN/ZSCAN）保持 100：单页超过 MEMBER_PAGE 上限会被截断，取多了只浪费带宽。
const PAGE = 100
const MEMBER_PAGE = 256
const ATOMIC_GEO_RENAME = "local added=redis.call('GEOADD',KEYS[1],ARGV[1],ARGV[2],ARGV[3]); if ARGV[4] ~= '' and ARGV[4] ~= ARGV[3] then redis.call('ZREM',KEYS[1],ARGV[4]) end; return added"
const ATOMIC_HSET_RENAME_TTL = "local changed=redis.call('HSET',KEYS[1],ARGV[1],ARGV[2]); if ARGV[3] ~= '' and ARGV[3] ~= ARGV[1] then redis.call('HDEL',KEYS[1],ARGV[3]) end; if ARGV[4] ~= '' then redis.call('HEXPIRE',KEYS[1],ARGV[4],'FIELDS',1,ARGV[1]) elseif ARGV[5] == '1' then redis.call('HPERSIST',KEYS[1],'FIELDS',1,ARGV[1]) end; return changed"
const ATOMIC_MEMBER_RENAME = "local changed=redis.call(ARGV[1],KEYS[1],ARGV[2],ARGV[3]); if ARGV[4] ~= '' and ARGV[4] ~= ARGV[3] then redis.call(ARGV[5],KEYS[1],ARGV[4]) end; return changed"
const ATOMIC_SADD_RENAME = "local changed=redis.call('SADD',KEYS[1],ARGV[1]); if ARGV[2] ~= '' and ARGV[2] ~= ARGV[1] then redis.call('SREM',KEYS[1],ARGV[2]) end; return changed"
const ATOMIC_ZADD_RENAME = "local changed=redis.call('ZADD',KEYS[1],ARGV[1],ARGV[2]); if ARGV[3] ~= '' and ARGV[3] ~= ARGV[2] then redis.call('ZREM',KEYS[1],ARGV[3]) end; return changed"
const ATOMIC_CREATE_KEY = "if redis.call('EXISTS',KEYS[1]) ~= 0 then return redis.error_reply('ERR target key already exists') end; return redis.call(ARGV[1],KEYS[1],unpack(ARGV,2))"
const CREATE_ONLY_OPERATIONS = new Set(['set', 'hset', 'lpush', 'sadd', 'zadd'])
const DB_NUMBER_RE = /^(0|[1-9]\d{0,4})$/
const blobMapping = { [RESP_TYPES.BLOB_STRING]: Buffer }
const text = value => Buffer.isBuffer(value) ? value.toString('utf8') : String(value ?? '')
// Key 与成员名走字节通道：latin1 与字节 1:1，任意字节（含 Java 序列化前缀 AC ED 00 05）无损往返。
// 注意：只有标识槽用 keyText；值仍用 text（UTF-8），否则中文值会变成乱码。
const keyText = value => Buffer.isBuffer(value) ? value.toString('latin1') : String(value ?? '')
const keyBytes = value => { if (typeof value !== 'string' || !isBytesString(value)) throw new Error('Redis 字节串编码无效。'); return Buffer.from(value, 'latin1') }
const KEYLESS = new Set(['ACL', 'ASKING', 'AUTH', 'BGREWRITEAOF', 'BGSAVE', 'CLIENT', 'CLUSTER', 'COMMAND', 'CONFIG', 'DBSIZE', 'ECHO', 'FAILOVER', 'FLUSHALL', 'FLUSHDB', 'FUNCTION', 'HELLO', 'INFO', 'LASTSAVE', 'LATENCY', 'MODULE', 'MONITOR', 'PING', 'PSYNC', 'PUBSUB', 'READWRITE', 'READONLY', 'REPLICAOF', 'REPLCONF', 'RESET', 'ROLE', 'SAVE', 'SCAN', 'SCRIPT', 'SELECT', 'SENTINEL', 'SHUTDOWN', 'SLAVEOF', 'SLOWLOG', 'SWAPDB', 'SYNC', 'TIME', 'WAIT'])

function redisModeOf(input) {
  if (input?.redisMode === undefined || input?.redisMode === 'standalone') return 'standalone'
  if (input.redisMode === 'sentinel' || input.redisMode === 'cluster') return input.redisMode
  throw new Error('Redis 连接方式无效。')
}
function assertRedisTarget(database, input = {}) {
  const mode = redisModeOf(input)
  if (!DB_NUMBER_RE.test(String(database ?? '')) || Number(database) > 65535) throw new Error('Redis DB 编号必须为 0–65535。')
  if (mode === 'cluster' && String(database) !== '0') throw new Error('Redis 集群只使用 DB 0。')
  if (mode === 'sentinel' && (typeof input.sentinelMaster !== 'string' || input.sentinelMaster.length > 128 || !input.sentinelMaster.trim())) throw new Error('请填写 Master 名称。')
  return mode
}
function authOptions(input) {
  return { ...(input.username ? { username: input.username } : {}), ...(input.password ? { password: input.password } : {}) }
}
/** 握手期单次往返的上限：服务端接了 TCP 却不回包时快速失败，不再等宿主 15 秒兜底。 */
const HANDSHAKE_TIMEOUT_MS = 5000
/** 给连接期命令加截止时间；超时后仍在飞行的回复由内部 catch 兜住，不再属于任何人。 */
function withDeadline(promise, message, ms = HANDSHAKE_TIMEOUT_MS) {
  let timer
  const expiry = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(message), { code: 'redis_handshake_timeout', effect: 'none', phase: 'check' })), ms) })
  promise.catch(() => {})
  return Promise.race([promise, expiry]).finally(() => clearTimeout(timer))
}
function socketOptions(input) {
  return { connectTimeout: 5000, reconnectStrategy: false, ...(input.tls ? { tls: true, ...(input.caPem ? { ca: input.caPem } : {}) } : {}) }
}
function createOptions(input) {
  return { socket: { host: input.host, port: input.port, ...socketOptions(input) }, database: Number(input.database), ...authOptions(input) }
}
export function routingKey(args) {
  const command = String(args[0] || '').toUpperCase()
  if (command === 'EVAL' || command === 'EVALSHA' || command === 'EVAL_RO' || command === 'EVALSHA_RO' || command === 'FCALL' || command === 'FCALL_RO') {
    const count = Number(args[2])
    return Number.isInteger(count) && count > 0 ? args[3] : undefined
  }
  const sub = String(args[1] || '').toUpperCase()
  if (command === 'XREAD' || command === 'XREADGROUP') {
    let index = command === 'XREADGROUP' ? 4 : 1
    for (; index < args.length; index += 1) {
      if (String(args[index] || '').toUpperCase() === 'STREAMS') return args[index + 1]
    }
    return undefined
  }
  if (command === 'XGROUP') return ['CREATE', 'SETID', 'DESTROY', 'CREATECONSUMER', 'DELCONSUMER'].includes(sub) ? args[2] : undefined
  if (command === 'MEMORY') return sub === 'USAGE' ? args[2] : undefined
  if (command === 'OBJECT') return sub && sub !== 'HELP' ? args[2] : undefined
  if (command === 'BITOP') return args[2]
  if (command === 'MIGRATE') return args[3]
  if (!args[1] || KEYLESS.has(command)) return undefined
  return args[1]
}
function isClusterClient(client) {
  return client?.redisMode === 'cluster' && Array.isArray(client.masters) && typeof client.nodeClient === 'function'
}
function adapt(source, sendCommand, extra = {}) {
  const client = {
    connect: () => source.connect(),
    on(event, handler) {
      source.on(event, handler)
      if (event === 'end') source.on('disconnect', handler)
      return this
    },
    destroy: () => source.destroy(),
    sendCommand,
  }
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(extra))) Object.defineProperty(client, key, descriptor)
  return client
}

/**
 * 取消作用域兼容层：redis 6 只有单机客户端实现 withAbortSignal；
 * 集群/哨兵（以及未来可能变化的客户端）没有该方法时退化为命令级 abortSignal 选项。
 * 两者都不可用时仍返回原客户端，只失去取消能力，不影响读写。
 */
function abortScoped(source, signal) {
  return typeof source.withAbortSignal === 'function'
    ? { client: source.withAbortSignal(signal), options: undefined }
    : { client: source, options: { abortSignal: signal } }
}

function commandCredentials(credentials, requested) {
  const database = requested === undefined || requested === null || requested === '' ? credentials.database : requested
  assertRedisTarget(database, credentials)
  return { ...credentials, database: String(database) }
}
function rememberServerError(client) {
  let server
  client.on('error', error => { if (!server) server = error })
  return () => server
}

async function failConnect(client, error, serverError) {
  await new Promise(resolve => setImmediate(resolve))
  const server = serverError()
  const serverText = nativeErrorText(server, '')
  const failure = serverText && !/client is closed/i.test(serverText) ? server : error
  try { client.destroy() } catch { /* already closed */ }
  throw failure
}

async function open(input) {
  const mode = assertRedisTarget(input.database, input)
  if (mode === 'standalone') {
    const client = createClient(createOptions(input)).withTypeMapping(blobMapping)
    const serverError = rememberServerError(client)
    try { await client.connect(); return client }
    catch (error) { await failConnect(client, error, serverError) }
  }
  const source = mode === 'cluster'
    ? createCluster({
      rootNodes: [{ socket: { host: input.host, port: input.port } }],
      defaults: { ...authOptions(input), socket: socketOptions(input) },
      // 默认会对所有 master 并行建连，整体耗时取最慢节点；只连实际用到的分片。
      minimizeConnections: true,
    }).withTypeMapping(blobMapping)
    : createSentinel({
      name: input.sentinelMaster.trim(),
      sentinelRootNodes: [{ host: input.host, port: input.port }],
      nodeClientOptions: { ...authOptions(input), database: Number(input.database), socket: socketOptions(input) },
      sentinelClientOptions: { ...authOptions(input), socket: socketOptions(input) },
    }).withTypeMapping(blobMapping)
  const client = mode === 'cluster'
    ? adapt(source, args => source.sendCommand(routingKey(args), undefined, args), {
      redisMode: 'cluster',
      get masters() { return source.masters },
      async nodeClient(node) {
        const child = await source.nodeClient(node)
        return { sendCommand: args => child.sendCommand(args, { typeMapping: blobMapping }) }
      },
      withAbortSignal(signal) {
        const { client: scoped, options } = abortScoped(source, signal)
        return adapt(scoped, args => scoped.sendCommand(routingKey(args), undefined, args, options), {
          redisMode: 'cluster',
          get masters() { return scoped.masters },
          async nodeClient(node) {
            const child = await scoped.nodeClient(node)
            return { sendCommand: args => child.sendCommand(args, { typeMapping: blobMapping, ...options }) }
          },
        })
      },
    })
    : adapt(source, args => source.sendCommand(undefined, args), {
      redisMode: 'sentinel',
      withAbortSignal(signal) {
        const { client: scoped, options } = abortScoped(source, signal)
        return adapt(scoped, args => scoped.sendCommand(undefined, args, options), { redisMode: 'sentinel' })
      },
    })
  const serverError = rememberServerError(source)
  try { await source.connect(); return client }
  catch (error) { await failConnect(source, error, serverError) }
}
async function close(client) { try { await client?.destroy() } catch { /* already closed */ } }

function argumentsFor(value, flags) {
  if (!Array.isArray(value) || !value.length || value.length > 256) throw new Error('单次命令参数无效或超过 64 KiB。')
  let total = 0
  for (const arg of value) {
    if (typeof arg === 'string') total += Buffer.byteLength(arg)
    else if (Buffer.isBuffer(arg)) total += arg.length
    else throw new Error('单次命令参数无效或超过 64 KiB。')
    if (total > 65536) throw new Error('单次命令参数无效或超过 64 KiB。')
  }
  if (!flags) return value
  // 命令台用 \xNN 写出的字节参数按 latin1 还原，其余参数保持文本（UTF-8）。
  return value.map((arg, index) => flags[index] && typeof arg === 'string' ? Buffer.from(arg, 'latin1') : arg)
}
async function send(client, args, flags) { return client.sendCommand(argumentsFor(args, flags)) }

export function encodeReply(reply) {
  const budget = { left: MAX_BYTES, truncated: false }
  const take = data => { const part = data.subarray(0, Math.max(0, budget.left)); budget.left -= part.length; if (part.length < data.length) budget.truncated = true; return part }
  const visit = (item, depth = 0) => {
    if (depth > 12 || budget.left <= 0) { budget.truncated = true; return { type: 'truncated' } }
    if (item == null) return { type: 'nil' }
    if (Buffer.isBuffer(item) || typeof item === 'string') {
      const full = Buffer.isBuffer(item) ? item : Buffer.from(item)
      const part = take(full), decoded = part.toString('utf8'), binary = !Buffer.from(decoded).equals(part)
      return { type: binary ? 'binary' : 'string', value: binary ? part.toString('base64') : decoded, length: full.length, ...(binary ? { encoding: 'base64' } : {}) }
    }
    if (typeof item === 'number' || typeof item === 'bigint') return { type: 'integer', value: String(item) }
    if (item instanceof Error) return { type: 'error', value: take(Buffer.from(item.message)).toString('utf8') }
    if (Array.isArray(item) || item instanceof Set) {
      const values = Array.isArray(item) ? item : [...item]
      if (values.length > 1000) budget.truncated = true
      return { type: Array.isArray(item) ? 'array' : 'set', value: values.slice(0, 1000).map(value => visit(value, depth + 1)) }
    }
    const values = item instanceof Map ? [...item] : Object.entries(item)
    if (values.length > 1000) budget.truncated = true
    return { type: 'map', value: values.slice(0, 1000).map(([key, value]) => [visit(key, depth + 1), visit(value, depth + 1)]) }
  }
  const result = visit(reply)
  return { result, truncated: budget.truncated }
}

function cursorReply(reply) {
  const pair = Array.isArray(reply) ? reply : [reply.cursor, reply.keys ?? reply.tuples]
  const cursor = text(pair[0])
  if (!/^\d+$/.test(cursor) || !Array.isArray(pair[1])) throw new Error('SCAN 响应无效。')
  return { cursor, values: pair[1] }
}
function scanMatch(input) {
  return typeof input.match === 'string' && input.match.length <= 256 ? input.match : '*'
}
function clusterCursor(value, count) {
  if (value === undefined || value === '0') return { index: 0, cursor: '0' }
  const match = /^(\d{1,6}):(\d{1,30})$/.exec(typeof value === 'string' ? value : '')
  const index = match ? Number(match[1]) : -1
  if (!match || index >= count) throw new Error('SCAN 游标无效。')
  return { index, cursor: match[2] }
}
// 当前页最多补多少条 TYPE：SCAN 的 COUNT 只是提示，避免单页过大时命令数失控。
const TYPE_HYDRATE_LIMIT = 512
async function pageTypes(node, values, enabled) {
  if (enabled !== true || !values.length) return undefined
  const entries = await Promise.all(values.slice(0, TYPE_HYDRATE_LIMIT).map(async raw => {
    try { return [keyText(raw), text(await send(node, ['TYPE', raw]))] } catch { return [keyText(raw), ''] }
  }))
  const types = {}
  for (const [name, type] of entries) if (name && type) types[name] = type
  return Object.keys(types).length ? types : undefined
}
async function scan(client, input) {
  const match = scanMatch(input)
  if (isClusterClient(client)) {
    const masters = client.masters
    if (!masters.length) throw new Error('集群没有可用的主节点。')
    const position = clusterCursor(input.cursor, masters.length)
    const node = await client.nodeClient(masters[position.index])
    const page = cursorReply(await send(node, ['SCAN', position.cursor, 'MATCH', match, 'COUNT', String(SCAN_COUNT)]))
    const names = page.values.map(keyText)
    const types = await pageTypes(node, page.values, input.withTypes)
    const cursor = page.cursor !== '0' ? `${position.index}:${page.cursor}` : position.index + 1 < masters.length ? `${position.index + 1}:0` : '0'
    return { cursor, keys: [...new Set(names)], scanned: names.length, complete: cursor === '0', ...(types ? { types } : {}) }
  }
  const cursor = numericCursor(input)
  const page = cursorReply(await send(client, ['SCAN', cursor, 'MATCH', match, 'COUNT', String(SCAN_COUNT)]))
  const names = page.values.map(keyText)
  const types = await pageTypes(client, page.values, input.withTypes)
  return { cursor: page.cursor, keys: [...new Set(names)], scanned: names.length, complete: page.cursor === '0', ...(types ? { types } : {}) }
}

export function redisLiteralScanPattern(prefix) {
  if (typeof prefix !== 'string' || Array.from(prefix).length < 2 || Buffer.byteLength(prefix) > 128) throw new Error('Key 补全前缀需为 2 个字符以上且不超过 128 字节。')
  const pattern = prefix.replace(/[\\*?\[\]]/g, '\\$&') + '*'
  if (Buffer.byteLength(pattern) > 256) throw new Error('Key 补全前缀包含过多特殊字符。')
  return pattern
}

async function suggestKeys(client, input, signal) {
  const match = redisLiteralScanPattern(input.prefix)
  // 前缀是用户文本，按 UTF-8 折成字节串后再与 SCAN 出的 latin1 Key 比较。
  const prefixBytes = Buffer.from(input.prefix, 'utf8').toString('latin1')
  const keys = new Set()
  const cluster = isClusterClient(client)
  const targets = cluster ? client.masters : [null]
  if (cluster && !targets.length) throw new Error('集群没有可用的主节点。')
  let cursor = '0', pages = 0, stoppedEarly = false
  for (let index = 0; index < targets.length; index++) {
    const node = cluster ? await client.nodeClient(targets[index]) : client
    cursor = '0'
    do {
      if (signal?.aborted) throw new Error('读取已取消。')
      const page = cursorReply(await send(node, ['SCAN', cursor, 'MATCH', match, 'COUNT', String(SCAN_COUNT)]))
      pages += 1
      cursor = page.cursor
      for (const value of page.values) {
        const name = keyText(value)
        if (name.startsWith(prefixBytes) && name.length <= 4096) keys.add(name)
        if (keys.size >= 30) break
      }
    } while (cursor !== '0' && pages < 5 && keys.size < 30)
    if (cursor !== '0' || pages >= 5 || keys.size >= 30) {
      stoppedEarly = cursor !== '0' || index + 1 < targets.length
      break
    }
  }
  if (signal?.aborted) throw new Error('读取已取消。')
  return { keys: [...keys], complete: cluster ? !stoppedEarly && cursor === '0' : cursor === '0', scannedPages: pages }
}
const GEO_LAT_MIN = -85.05112878
const GEO_LAT_MAX = 85.05112878
const GEO_LON_MIN = -180
const GEO_LON_MAX = 180

function commandMissing(error) {
  return /unknown command/i.test(String(error instanceof Error ? error.message : error))
}
// 单元格一律走字节串：field/member 需要字节精确回写，值交给前端 displayBytes 呈现。
// 不再输出 "(binary, N bytes)" —— 那是无法回写的假字符串，曾被当成真实字段名发回 Redis。
function cellText(item) {
  return keyText(item)
}
function looksLikeHyperLogLog(value) {
  const buf = Buffer.isBuffer(value) ? value : Buffer.from(String(value ?? ''))
  return buf.length >= 16 && buf.subarray(0, 4).toString('latin1') === 'HYLL'
}
function namedType(type) {
  if (type === 'rejson-rl' || type === 'json') return 'json'
  if (type === 'tsdb-type' || type === 'timeseries') return 'timeseries'
  if (type.includes('bloom')) return 'bloom'
  return type
}
function numericCursor(input) {
  return typeof input.cursor === 'string' && /^\d{1,30}$/.test(input.cursor) ? input.cursor : '0'
}
function streamCursor(input) {
  return typeof input.cursor === 'string' && /^\d{1,20}-\d{1,10}$/.test(input.cursor) ? input.cursor : ''
}
function spreadGeo(value) {
  let bits = BigInt(value)
  const steps = [[16n, 0x0000ffff0000ffffn], [8n, 0x00ff00ff00ff00ffn], [4n, 0x0f0f0f0f0f0f0f0fn], [2n, 0x3333333333333333n], [1n, 0x5555555555555555n]]
  for (const [shift, mask] of steps) bits = (bits | (bits << shift)) & mask
  return bits
}
export function geohashScore(lon, lat) {
  const latOffset = Math.min(Math.floor(((lat - GEO_LAT_MIN) / (GEO_LAT_MAX - GEO_LAT_MIN)) * 2 ** 26), 2 ** 26 - 1)
  const lonOffset = Math.min(Math.floor(((lon - GEO_LON_MIN) / (GEO_LON_MAX - GEO_LON_MIN)) * 2 ** 26), 2 ** 26 - 1)
  return Number(spreadGeo(latOffset) | (spreadGeo(lonOffset) << 1n))
}
function isGeoScore(score, lon, lat) {
  if (!Number.isInteger(score) || score < 2 ** 32) return false
  if (lon < GEO_LON_MIN || lon > GEO_LON_MAX || lat < GEO_LAT_MIN || lat > GEO_LAT_MAX) return false
  return Math.abs(geohashScore(lon, lat) - score) <= 1
}
function positionOf(reply) {
  const row = Array.isArray(reply) ? reply[0] : undefined
  if (!Array.isArray(row) || row[0] == null || row[1] == null) return undefined
  const lon = Number(text(row[0]))
  const lat = Number(text(row[1]))
  return Number.isFinite(lon) && Number.isFinite(lat) ? [lon, lat] : undefined
}
function infoLines(reply) {
  if (!Array.isArray(reply)) return [{ label: 'INFO', value: cellText(reply) }]
  const lines = []
  for (let index = 0; index + 1 < reply.length; index += 2) lines.push({ label: cellText(reply[index]), value: cellText(reply[index + 1]) })
  if (reply.length % 2 === 1) lines.push({ label: 'INFO', value: cellText(reply[reply.length - 1]) })
  return lines
}
function invalidEdit() { throw new Error('Key 编辑参数无效。') }
// 字节串按字符数（即字节数）计，普通文本按 UTF-8 字节数计。
function sizeOf(value) { return isBytesString(value) ? value.length : Buffer.byteLength(value) }
function bounded(value, max) {
  if (typeof value !== 'string' || sizeOf(value) > max) invalidEdit()
  return value
}
async function optionalCommand(client, args) {
  try { return await send(client, args) }
  catch (error) {
    if (commandMissing(error)) return undefined
    throw error
  }
}

// 入口兜底：bytes 串原样使用；含 0xFF 以上码点说明是普通文本，按 UTF-8 折成字节串。
function keyIdentity(value) {
  if (typeof value !== 'string' || !value) return ''
  return isBytesString(value) ? value : Buffer.from(value, 'utf8').toString('latin1')
}
async function key(client, input) {
  const name = keyIdentity(input.key)
  if (!name || name.length > 4096) throw new Error('Key 无效。')
  const target = keyBytes(name)
  const operation = input.operation || 'read'
  if (operation === 'delete') return { result: encodeReply(await send(client, ['DEL', target])) }
  if (operation === 'persist') return { result: encodeReply(await send(client, ['PERSIST', target])) }
  if (operation === 'expire') {
    if (!Number.isInteger(input.seconds) || input.seconds < 1 || input.seconds > 2147483647) throw new Error('TTL 秒数无效。')
    return { result: encodeReply(await send(client, ['EXPIRE', target, String(input.seconds)])) }
  }
  if (operation !== 'read') return mutateKey(client, name, operation, input)
  return readKey(client, name, input)
}
async function mutateKey(client, name, operation, input) {
  const target = keyBytes(name)
  // 所有字符串槽位都是 latin1 字节串（与读路径 cellText 对称），统一还原成 Buffer 再下发。
  // 内容槽若按普通字符串下发，@redis/client 会按 UTF-8 再编码一次：中文值 6 字节会写成 12 字节，
  // 而删除路径用 member(value) 却能匹配，形成「删除能匹配、编辑会写坏」。
  // 分数、经纬度、偏移量、时间戳是数字字面量，不经过这里。
  const member = value => typeof value === 'string' ? keyBytes(value) : value
  if (operation === 'rename') {
    const next = bounded(input.value, 4096)
    if (!next || next === name) invalidEdit()
    const reply = Number(text(await send(client, ['RENAMENX', target, member(next)])))
    if (reply === 0) throw new Error('目标 Key 已存在。')
    return { result: encodeReply(reply) }
  }
  if (operation === 'setbit') {
    if (!Number.isInteger(input.offset) || input.offset < 0 || input.offset > 4294967295 || (input.value !== '0' && input.value !== '1')) invalidEdit()
    return { result: encodeReply(await send(client, ['SETBIT', target, String(input.offset), input.value])) }
  }
  if (operation === 'xdel') {
    if (typeof input.id !== 'string' || !/^\d{1,20}-\d{1,10}$/.test(input.id)) invalidEdit()
    return { result: encodeReply(await send(client, ['XDEL', target, input.id])) }
  }
  if (operation === 'xadd') {
    const entries = Array.isArray(input.entries) ? input.entries : (typeof input.field === 'string' && typeof input.value === 'string' ? [input.field, input.value] : undefined)
    if (!entries || entries.length < 2 || entries.length > 64 || entries.length % 2 || entries.some((item, index) => typeof item !== 'string' || (index % 2 === 0 && !item) || sizeOf(item) > 65536)) invalidEdit()
    // 字段名与字段值都是字节串通道。
    return { result: encodeReply(await send(client, ['XADD', target, '*', ...entries.map(item => member(item))])) }
  }
  if (operation === 'geoadd') {
    const spot = bounded(input.value, 4096)
    const previous = typeof input.previous === 'string' && input.previous ? bounded(input.previous, 4096) : ''
    if (!spot || !Number.isFinite(Number(input.lon)) || !Number.isFinite(Number(input.lat))) invalidEdit()
    if (previous && previous !== spot) {
      const reply = await send(client, ['EVAL', ATOMIC_GEO_RENAME, '1', target, String(input.lon), String(input.lat), member(spot), member(previous)])
      return { result: encodeReply(reply) }
    }
    const reply = await send(client, ['GEOADD', target, String(input.lon), String(input.lat), member(spot)])
    return { result: encodeReply(reply) }
  }
  if (operation === 'tsadd') {
    const value = bounded(input.value, 65536)
    if (!/^\d{1,20}$/.test(String(input.timestamp ?? ''))) invalidEdit()
    return { result: encodeReply(await send(client, ['TS.ADD', target, String(input.timestamp), member(value)])) }
  }
  if (operation === 'hexpire') {
    const field = bounded(input.field, 4096)
    if (!field || !Number.isInteger(input.seconds) || input.seconds < 1 || input.seconds > 2147483647) invalidEdit()
    try { return { result: encodeReply(await send(client, ['HEXPIRE', target, String(input.seconds), 'FIELDS', '1', member(field)])) } }
    catch (error) { throw fieldTtlError(error) }
  }
  if (operation === 'hpersist') {
    const field = bounded(input.field, 4096)
    if (!field) invalidEdit()
    try { return { result: encodeReply(await send(client, ['HPERSIST', target, 'FIELDS', '1', member(field)])) } }
    catch (error) { throw fieldTtlError(error) }
  }
  const field = input.field
  const value = input.value
  if (typeof value !== 'string' || sizeOf(value) > 65536) throw new Error('值超过 64 KiB。')
  const command = {
    set: ['SET', target, member(value)], hset: ['HSET', target, member(field), member(value)], hdel: ['HDEL', target, member(field)],
    lpush: ['LPUSH', target, member(value)], lset: ['LSET', target, String(input.index), member(value)], lrem: ['LREM', target, '1', member(value)],
    sadd: ['SADD', target, member(value)], srem: ['SREM', target, member(value)],
    zadd: ['ZADD', target, String(input.score), member(value)], zrem: ['ZREM', target, member(value)],
    pfadd: ['PFADD', target, member(value)], bfadd: ['BF.ADD', target, member(value)], bfexists: ['BF.EXISTS', target, member(value)],
    jsonset: ['JSON.SET', target, '$', member(value)],
  }[operation]
  if (!command || command.some(arg => typeof arg !== 'string' && !Buffer.isBuffer(arg)) || (['hset', 'hdel', 'hexpire'].includes(operation) && (typeof field !== 'string' || !field || sizeOf(field) > 4096)) || (operation === 'lset' && (!Number.isInteger(input.index) || input.index < 0)) || (operation === 'zadd' && !Number.isFinite(input.score))) invalidEdit()
  if (typeof input.previous === 'string' && input.previous && sizeOf(input.previous) > 4096) invalidEdit()
  if (input.createOnly === true && CREATE_ONLY_OPERATIONS.has(operation)) {
    try {
      const reply = await send(client, ['EVAL', ATOMIC_CREATE_KEY, '1', target, command[0], ...command.slice(2)])
      return { result: encodeReply(reply) }
    } catch (error) {
      if (/ERR target key already exists/.test(String(error?.message || ''))) throw new Error('目标 Key 已存在。')
      throw error
    }
  }
  const previous = typeof input.previous === 'string' && input.previous && input.previous !== (operation === 'hset' ? field : value) ? input.previous : ''
  const seconds = operation === 'hset' && Number.isInteger(input.seconds) && input.seconds >= 1 && input.seconds <= 2147483647 ? input.seconds : undefined
  const persistTtl = operation === 'hset' && input.persistTtl === true
  if (persistTtl && seconds !== undefined) invalidEdit()
  if (operation === 'hset' && (previous || seconds !== undefined || persistTtl)) {
    try {
      const reply = await send(client, ['EVAL', ATOMIC_HSET_RENAME_TTL, '1', target, member(field), member(value), previous ? member(previous) : '', seconds === undefined ? '' : String(seconds), persistTtl ? '1' : ''])
      return { result: encodeReply(reply) }
    } catch (error) { throw seconds !== undefined || persistTtl ? fieldTtlError(error) : error }
  }
  if ((operation === 'sadd' || operation === 'zadd') && previous) {
    const script = operation === 'sadd' ? ATOMIC_SADD_RENAME : ATOMIC_ZADD_RENAME
    const args = operation === 'sadd'
      ? ['EVAL', script, '1', target, member(value), member(previous)]
      : ['EVAL', script, '1', target, String(input.score), member(value), member(previous)]
    return { result: encodeReply(await send(client, args)) }
  }
  const reply = await send(client, command)
  return { result: encodeReply(reply) }
}
function fieldTtlError(error) {
  return commandMissing(error) ? new Error('当前 Redis 版本不支持 Hash 字段 TTL（需要 7.4+）。') : error
}
async function keyMeta(client, target) {
  const [memory, encoding, idle] = await Promise.all([
    send(client, ['MEMORY', 'USAGE', target]).catch(() => undefined),
    send(client, ['OBJECT', 'ENCODING', target]).catch(() => undefined),
    send(client, ['OBJECT', 'IDLETIME', target]).catch(() => undefined),
  ])
  const meta = {}
  const present = value => value !== undefined && value !== null
  const memoryBytes = present(memory) ? Number(text(memory)) : NaN
  if (Number.isFinite(memoryBytes) && memoryBytes >= 0) meta.memoryBytes = memoryBytes
  const encodingText = present(encoding) ? text(encoding) : ''
  if (encodingText) meta.encoding = encodingText.slice(0, 64)
  const idleSeconds = present(idle) ? Number(text(idle)) : NaN
  if (Number.isFinite(idleSeconds) && idleSeconds >= 0) meta.idleSeconds = idleSeconds
  return Object.keys(meta).length ? meta : undefined
}
async function readKey(client, name, input) {
  const target = keyBytes(name)
  // TYPE / TTL / 元信息并行发出（同连接流水线）；元信息任一项失败只缺该项，不影响读取。
  const [typeReply, ttlReply, meta] = await Promise.all([
    send(client, ['TYPE', target]),
    send(client, ['TTL', target]),
    keyMeta(client, target),
  ])
  const type = text(typeReply).toLowerCase()
  const ttl = Number(text(ttlReply))
  const offset = Number.isInteger(input.offset) && input.offset >= 0 && input.offset <= (input.bits === true ? 4294967295 : 1000000) ? input.offset : 0
  const cursor = numericCursor(input)
  const base = { key: name, ttl, offset, ...(meta ? { meta } : {}) }
  if (type === 'none') return { ...base, keyType: 'none', value: encodeReply(null), more: false }
  if (type === 'string') return readString(client, name, input, base, offset)
  if (type === 'list') return readList(client, name, base, offset)
  if (type === 'hash' || type === 'set' || type === 'zset') return readMembers(client, name, type, base, cursor)
  if (type === 'stream') return readStream(client, name, base, streamCursor(input))
  const keyType = namedType(type)
  if (keyType === 'json') return { ...base, keyType, value: encodeReply(await send(client, ['JSON.GET', target])), more: false }
  if (keyType === 'timeseries') return readSeries(client, name, base, cursor)
  if (keyType === 'bloom') {
    const reply = await send(client, ['BF.INFO', target])
    return { ...base, keyType, value: encodeReply(reply), card: { lines: infoLines(reply) }, more: false }
  }
  return { ...base, keyType: type, value: encodeReply(null), more: false }
}
async function readString(client, name, input, base, offset) {
  const target = keyBytes(name)
  if (input.bits === true) {
    let encoding = ''
    try { encoding = text(await send(client, ['OBJECT', 'ENCODING', target])).toLowerCase() } catch { encoding = '' }
    const head = encoding === 'hyperloglog' ? undefined : await send(client, ['GETRANGE', target, '0', '15'])
    const count = await hyperLogLogCount(client, name, encoding, head)
    if (count !== undefined) return hyperLogLogResult(base, count)
    return readBitmap(client, name, base, offset)
  }
  // TYPE 为 string 时一律按原始字符串返回：不按值内容猜类型、不做格式化。
  return { ...base, keyType: 'string', value: encodeReply(await send(client, ['GET', target])), more: false }
}
async function hyperLogLogCount(client, name, encoding, raw) {
  if (encoding !== 'hyperloglog' && !looksLikeHyperLogLog(raw)) return undefined
  try { return await send(client, ['PFCOUNT', keyBytes(name)]) }
  catch (error) {
    if (encoding === 'hyperloglog') throw error
    return undefined
  }
}
function hyperLogLogResult(base, count) {
  const countText = text(count)
  return { ...base, keyType: 'hyperloglog', value: encodeReply(count), card: { count: countText }, more: false }
}
async function readBitmap(client, name, base, offset) {
  const total = Number(text(await send(client, ['STRLEN', keyBytes(name)]))) * 8
  const count = Math.min(PAGE, Math.max(0, total - offset))
  const bits = count ? await readBits(client, name, offset, count) : []
  return {
    ...base, keyType: 'bitmap', value: encodeReply(null), more: offset + count < total && count === PAGE,
    rows: bits.map((bit, index) => ({ id: String(offset + index), cells: { offset: String(offset + index), bit } })),
  }
}
async function readBits(client, name, start, count) {
  const bits = []
  for (let at = 0; at < count;) {
    const size = Math.min(80, count - at)
    const args = ['BITFIELD', keyBytes(name)]
    for (let index = 0; index < size; index += 1) args.push('GET', 'u1', String(start + at + index))
    const reply = await send(client, args)
    const values = Array.isArray(reply) ? reply : [reply]
    for (const item of values) bits.push(text(item) === '1' ? '1' : '0')
    at += size
  }
  return bits
}
async function readList(client, name, base, offset) {
  const target = keyBytes(name)
  const reply = await send(client, ['LRANGE', target, String(offset), String(offset + PAGE - 1)])
  const items = Array.isArray(reply) ? reply : []
  const more = offset + PAGE < Number(text(await send(client, ['LLEN', target])))
  return {
    ...base, keyType: 'list', value: encodeReply(reply), more,
    rows: items.map((item, index) => ({ id: String(offset + index + 1), cells: { index: String(offset + index), value: cellText(item) } })),
  }
}
// COUNT 只是 Redis 的工作提示，单次响应可能远超它；显示与增强命令都必须有独立硬上限。
function memberChunks(name, members, overhead) {
  const chunks = []
  let chunk = [], bytes = keyBytes(name).length + 64
  const maxCount = 256 - overhead
  for (const member of members) {
    const value = keyBytes(member)
    if (chunk.length === maxCount || bytes + value.length > 65536) { chunks.push(chunk); chunk = []; bytes = keyBytes(name).length + 64 }
    chunk.push(value); bytes += value.length
  }
  if (chunk.length) chunks.push(chunk)
  return chunks
}
async function readMembers(client, name, type, base, cursor) {
  const op = type === 'hash' ? 'HSCAN' : type === 'set' ? 'SSCAN' : 'ZSCAN'
  const page = cursorReply(await send(client, [op, keyBytes(name), cursor, 'COUNT', String(PAGE)]))
  const cap = type === 'set' ? MEMBER_PAGE : MEMBER_PAGE * 2
  const truncated = page.values.length > cap
  const values = page.values.slice(0, cap)
  // 被截断的响应无法从原游标之后找回，必须显式标记不完整；只有非零游标才可继续续扫。
  const more = page.cursor !== '0'
  if (type === 'set') {
    const value = encodeReply(new Set(values))
    return {
      ...base, keyType: 'set', value, cursor: page.cursor, more, ...(truncated || value.truncated ? { truncated: true } : {}),
      rows: values.map((item, index) => ({ id: String(index + 1), cells: { member: cellText(item) } })),
    }
  }
  const pairs = Array.from({ length: Math.floor(values.length / 2) }, (_, index) => [values[index * 2], values[index * 2 + 1]])
  if (type === 'hash') {
    const fields = pairs.map(pair => cellText(pair[0]))
    const ttls = await hashTtls(client, name, fields)
    const value = encodeReply(new Map(pairs))
    return {
      ...base, keyType: 'hash', value, cursor: page.cursor, more, ...(truncated || value.truncated ? { truncated: true } : {}),
      rows: pairs.map((pair, index) => ({ id: String(index + 1), cells: { field: cellText(pair[0]), value: cellText(pair[1]), ttl: ttls[index] ?? '-1' } })),
    }
  }
  const geo = await geoRows(client, name, pairs)
  const value = encodeReply(new Map(pairs))
  return {
    ...base, keyType: geo ? 'geo' : 'zset', value, cursor: page.cursor, more, ...(truncated || value.truncated ? { truncated: true } : {}),
    rows: geo ?? pairs.map((pair, index) => ({ id: String(index + 1), cells: { member: cellText(pair[0]), score: cellText(pair[1]) } })),
  }
}
async function hashTtls(client, name, fields) {
  if (!fields.length) return []
  if (fields.some(field => keyBytes(name).length + 64 + keyBytes(field).length > 65536)) return fields.map(() => '-1')
  const values = []
  try {
    for (const chunk of memberChunks(name, fields, 4)) {
      const reply = await send(client, ['HTTL', keyBytes(name), 'FIELDS', String(chunk.length), ...chunk])
      if (!Array.isArray(reply)) return fields.map(() => '-1')
      values.push(...chunk.map((_, index) => reply[index] === undefined ? '-1' : text(reply[index])))
    }
    return values
  } catch (error) {
    if (commandMissing(error) || /参数无效/.test(String(error instanceof Error ? error.message : error))) return fields.map(() => '-1')
    throw error
  }
}
async function geoRows(client, name, pairs) {
  if (!pairs.length) return undefined
  if (pairs.some(pair => keyBytes(name).length + 64 + keyBytes(cellText(pair[0])).length > 65536)) return undefined
  const located = []
  try {
    for (const chunk of memberChunks(name, pairs.map(pair => cellText(pair[0])), 2)) {
      const reply = await optionalCommand(client, ['GEOPOS', keyBytes(name), ...chunk])
      if (reply === undefined || !Array.isArray(reply) || reply.length !== chunk.length) return undefined
      located.push(...reply)
    }
  } catch (error) {
    if (commandMissing(error)) return undefined
    throw error
  }
  if (located.length !== pairs.length) return undefined
  const rows = []
  for (let index = 0; index < pairs.length; index += 1) {
    const position = positionOf([located[index]])
    if (!position || !isGeoScore(Number(cellText(pairs[index][1])), position[0], position[1])) return undefined
    rows.push({ id: String(index + 1), cells: { member: cellText(pairs[index][0]), lon: text(located[index][0]), lat: text(located[index][1]) } })
  }
  return rows
}
async function readStream(client, name, base, cursor) {
  const start = cursor ? `(${cursor}` : '-'
  const reply = await send(client, ['XRANGE', keyBytes(name), start, '+', 'COUNT', String(PAGE)])
  const entries = Array.isArray(reply) ? reply : []
  const last = entries.at(-1)
  return {
    ...base, keyType: 'stream', value: encodeReply(reply), more: entries.length === PAGE, ...(last ? { cursor: cellText(last[0]) } : {}),
    rows: entries.map(entry => {
      const id = cellText(Array.isArray(entry) ? entry[0] : '')
      const fields = streamFields(Array.isArray(entry) ? entry[1] : [])
      return { id, cells: { id, fields } }
    }),
  }
}
function streamFields(pairs) {
  if (!Array.isArray(pairs)) return ''
  const lines = []
  for (let index = 0; index + 1 < pairs.length; index += 2) lines.push(`${cellText(pairs[index])}=${cellText(pairs[index + 1])}`)
  return lines.join('\n')
}
async function readSeries(client, name, base, cursor) {
  const start = cursor === '0' ? '-' : `(${cursor}`
  const reply = await send(client, ['TS.RANGE', keyBytes(name), start, '+', 'COUNT', String(PAGE)])
  const entries = Array.isArray(reply) ? reply : []
  const last = entries.at(-1)
  return {
    ...base, keyType: 'timeseries', value: encodeReply(reply), more: entries.length === PAGE, ...(Array.isArray(last) ? { cursor: cellText(last[0]) } : {}),
    rows: entries.map((entry, index) => {
      const pair = Array.isArray(entry) ? entry : []
      return { id: String(index + 1), cells: { time: cellText(pair[0]), value: cellText(pair[1]) } }
    }),
  }
}
function configField(reply, name) {
  if (reply instanceof Map) {
    for (const [key, value] of reply) if (text(key).toLowerCase() === name) return text(value)
    return ''
  }
  if (Array.isArray(reply)) {
    for (let index = 0; index + 1 < reply.length; index += 2) if (text(reply[index]).toLowerCase() === name) return text(reply[index + 1])
    return ''
  }
  if (reply && typeof reply === 'object') {
    for (const [key, value] of Object.entries(reply)) if (key.toLowerCase() === name) return text(value)
  }
  return ''
}
const DATABASE_LIST_CAP = 128
function keyspaceCounts(value) {
  const counts = {}
  for (const match of String(value ?? '').matchAll(/^db(\d+):keys=(\d+)/gm)) counts[match[1]] = Number(match[2])
  return Object.keys(counts).length ? counts : undefined
}
function databaseIds(input, configReply, keyspaceText) {
  let configured = 0
  const parsed = Number(configField(configReply, 'databases'))
  if (Number.isInteger(parsed) && parsed >= 1) configured = Math.min(parsed, DATABASE_LIST_CAP)
  let highest = 0
  const current = Number(input?.database)
  if (Number.isInteger(current) && current >= 0 && current < DATABASE_LIST_CAP) highest = current
  for (const match of String(keyspaceText ?? '').matchAll(/^db(\d+):/gm)) {
    const index = Number(match[1])
    if (index >= 0 && index < DATABASE_LIST_CAP) highest = Math.max(highest, index)
  }
  const count = Math.min(DATABASE_LIST_CAP, Math.max(configured || 16, highest + 1, 1))
  return Array.from({ length: count }, (_, index) => String(index))
}
// 连接期的元数据命令一律先发再等：node-redis 会把同一 tick 内的命令合并成一次写出，
// 高延迟链路上（跨机房/VPN）省下的往返直接体现为连接耗时。
async function databases(client, input) {
  try {
    if (redisModeOf(input) === 'cluster') return ['0']
    const config = send(client, ['CONFIG', 'GET', 'databases']).catch(() => undefined)
    const keyspace = send(client, ['INFO', 'keyspace']).catch(() => undefined)
    const [configReply, info] = await withDeadline(Promise.all([config, keyspace]), 'Redis 库清单读取超时。')
    return databaseIds(input, configReply, text(info ?? ''))
  } catch {
    const current = String(input?.database ?? '0')
    return DB_NUMBER_RE.test(current) ? [current] : ['0']
  }
}
async function probe(client, input) {
  const alive = send(client, ['PING'])
  const server = send(client, ['INFO', 'server']).catch(() => undefined)
  // INFO keyspace 一次给出所有 DB 的 Key 数量，目录树无需逐库执行 DBSIZE。
  const keyspace = send(client, ['INFO', 'keyspace']).catch(() => undefined)
  await withDeadline(alive, 'Redis 连接无响应（PING 超时）。')
  const [serverText, keyspaceText] = await withDeadline(Promise.all([server, keyspace]), 'Redis 版本与 Key 数读取超时。')
  const version = `Redis ${text(serverText ?? '').match(/^redis_version:(.+)$/m)?.[1]?.trim() || ''}`.trim()
  const databaseKeyCounts = keyspaceCounts(text(keyspaceText ?? ''))
  return { version, database: String(input.database), databases: [], ...(databaseKeyCounts ? { databaseKeyCounts } : {}) }
}
/** 一次往返取齐连接期全部元数据：存活、版本、各库 Key 数、库清单（原先要 5 次串行往返，且 INFO keyspace 重复一次）。 */
async function handshake(client, input) {
  const mode = redisModeOf(input)
  const alive = send(client, ['PING'])
  const server = send(client, ['INFO', 'server']).catch(() => undefined)
  const keyspace = send(client, ['INFO', 'keyspace']).catch(() => undefined)
  const config = mode === 'cluster' ? undefined : send(client, ['CONFIG', 'GET', 'databases']).catch(() => undefined)
  await withDeadline(alive, 'Redis 连接无响应（PING 超时）。')
  const [serverText, keyspaceText, configReply] = await withDeadline(Promise.all([server, keyspace, config]), 'Redis 连接元数据读取超时。')
  const info = text(keyspaceText ?? '')
  const databaseKeyCounts = keyspaceCounts(info)
  return {
    probe: {
      version: `Redis ${text(serverText ?? '').match(/^redis_version:(.+)$/m)?.[1]?.trim() || ''}`.trim(),
      database: String(input.database),
      databases: [],
      ...(databaseKeyCounts ? { databaseKeyCounts } : {}),
    },
    databases: mode === 'cluster' ? ['0'] : databaseIds(input, configReply, info),
  }
}

function commandEntries(value) {
  if (value instanceof Map) return [...value]
  if (Array.isArray(value)) return value.map((item, index) => [String(item?.[0] ?? index), item])
  if (value && typeof value === 'object') return Object.entries(value)
  return []
}
function clipped(value, max = 400) {
  const result = text(value)
  return result.length > max ? `${result.slice(0, max)}…` : result
}
function commandArguments(value, depth = 0) {
  if (!Array.isArray(value) || depth > 4) return []
  return value.slice(0, 64).flatMap(item => {
    if (!item || typeof item !== 'object') return []
    const row = {}
    if (item.name !== undefined) row.name = clipped(item.name, 80)
    if (item.type !== undefined) row.type = clipped(item.type, 40)
    if (item.token !== undefined) row.token = clipped(item.token, 80)
    if (item.display_text !== undefined) row.display = clipped(item.display_text, 80)
    if (item.optional === true) row.optional = true
    if (item.multiple === true) row.multiple = true
    const children = commandArguments(item.arguments, depth + 1)
    if (children.length) row.arguments = children
    return row.name || row.token || children.length ? [row] : []
  })
}
function commandDoc(name, doc) {
  const row = { name }
  if (!doc || typeof doc !== 'object') return row
  if (doc.summary !== undefined) row.summary = clipped(doc.summary, 500)
  if (doc.since !== undefined) row.since = clipped(doc.since, 40)
  if (doc.group !== undefined) row.group = clipped(doc.group, 40)
  if (doc.complexity !== undefined) row.complexity = clipped(doc.complexity, 300)
  const args = commandArguments(doc.arguments)
  if (args.length) row.arguments = args
  const subcommands = commandEntries(doc.subcommands).slice(0, 64).flatMap(([sub, value]) => {
    const key = String(sub).toUpperCase()
    return value && typeof value === 'object' ? [[key, commandDoc(`${name} ${key}`, value)]] : []
  })
  if (subcommands.length) row.subcommands = Object.fromEntries(subcommands)
  return row
}
function commandInfo(row) {
  if (!Array.isArray(row)) return undefined
  const name = text(row[0])
  if (!name) return undefined
  const result = { name: name.toUpperCase() }
  if (Number.isInteger(row[1])) result.arity = row[1]
  if (Array.isArray(row[2])) result.flags = row[2].map(item => text(item)).filter(Boolean).slice(0, 16)
  for (const [offset, key] of [[3, 'firstKey'], [4, 'lastKey'], [5, 'step']]) if (Number.isInteger(row[offset])) result[key] = row[offset]
  return result
}
/** Redis 7 COMMAND DOCS, with COMMAND INFO fallback for older servers or ACLs that deny DOCS. */
export async function commandMetadata(client, input) {
  const requested = typeof input?.command === 'string' && /^[A-Za-z][A-Za-z0-9._-]{0,127}$/.test(input.command) ? input.command : ''
  try {
    const docs = await send(client, requested ? ['COMMAND', 'DOCS', requested] : ['COMMAND', 'DOCS'])
    const commands = {}
    let count = 0
    for (const [name, doc] of commandEntries(docs)) {
      if (count >= 1024) break
      const key = text(name).toLowerCase()
      if (key) { commands[key] = commandDoc(key.toUpperCase(), doc); count += 1 }
    }
    if (Object.keys(commands).length) return { source: 'docs', commands }
  } catch (error) {
    const message = String(error?.message || error)
    if (!/^(?:NOPERM\b|ERR\s+(?:(?:unknown (?:sub)?command|syntax error|unsupported)\b|ACL failure:\s*permission denied\b))/i.test(message)) throw error
  }
  const rows = await send(client, ['COMMAND'])
  const commands = {}
  for (const row of Array.isArray(rows) ? rows : []) {
    const doc = commandInfo(row)
    if (doc) commands[doc.name.toLowerCase()] = doc
  }
  return { source: 'info', commands }
}

export const redisProvider = Object.freeze({
  id: 'redis', family: 'redis', capabilities: Object.freeze({ command: true, scan: true, key: true }),
  runtime: redisRuntime,
  connection: {
    validateTarget(database, input) { assertRedisTarget(database, input) },
  },
  driver: { open, close, probe, handshake, databases, execute: send, scan, suggestKeys, key, commandMetadata, revive: open, commandCredentials },
  recovery: Object.freeze({ replayCommands: false, uncertainOnInterruption: true }),
})
