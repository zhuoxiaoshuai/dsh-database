import test from 'node:test'
import assert from 'node:assert/strict'
import { byteLengthOf, displayBytes, encodeTextBytes, fromBytesString, isBytesString, parseBytes, toBytesString } from '../../../../src/shared/redis-bytes.ts'
import { parseRedisCommand, parseRedisCommandArgs } from '../../../../src/shared/redis-command.ts'
import { EventEmitter } from 'node:events'
import { createRedisClients } from '../../../../src/host/data-sources/redis/clients.mjs'
import { COMMANDS, encodeRedisKey, redisCompletionAt, redisKeySlot, redisParameterHint, redisRemoteKeyCompletion } from '../../../../src/client/redis/completion.ts'
import { REDIS_HELP, REDIS_OPTION_HELP, REDIS_SUBCOMMAND_HELP } from '../../../../src/client/redis/help.ts'
import { getRedisDataSource } from '../../../support/runtime-providers.mjs'
import { REDIS_DANGER_SUMMARY_LIMIT, analyzeRedisCommand, redisDangerPrompt } from '../../../../src/shared/redis-danger.ts'
import { mergeCachedKeys, removeCachedKey } from '../../../../src/client/redis/key-cache.ts'

// ---- redis-bytes.test.mjs ----
{
const bytesOf = (...values) => String.fromCharCode(...values)

test('displayBytes keeps readable UTF-8 and escapes every other byte', () => {
  // 中文 Key 保持原样
  assert.equal(displayBytes(bytesOf(0xe4, 0xb8, 0xad)), '中')
  assert.equal(displayBytes('app:order:1'), 'app:order:1')
  // Java 序列化前缀逐字节转义
  assert.equal(displayBytes(bytesOf(0xac, 0xed, 0x00, 0x05) + 'java'), '\\xAC\\xED\\x00\\x05java')
  // 合法 UTF-8 但含控制字符时也要转义
  assert.equal(displayBytes(bytesOf(0x00) + 'abc'), '\\x00abc')
  // U+0080 必须保留两个字节，否则回写会变成单字节 0x80
  assert.equal(displayBytes(bytesOf(0xc2, 0x80)), '\\xC2\\x80')
  // 字面反斜杠要转义，才能与 \xNN 区分
  assert.equal(displayBytes('a\\xAC'), 'a\\\\xAC')
})

test('displayBytes keeps readable characters when only control bytes need escaping', () => {
  const sample = encodeTextBytes('张三\n李四\t尾')
  assert.equal(displayBytes(sample), '张三\\x0A李四\\x09尾')
  assert.equal(displayBytes(sample, { keepNewlines: true }), '张三\n李四\\x09尾')
  assert.equal(parseBytes(displayBytes(sample, { keepNewlines: true })), sample)
})

test('parseBytes inverts displayBytes for text, binary and control bytes', () => {
  const binary = [
    bytesOf(0x00, 0x01), bytesOf(0xac, 0xed, 0x00, 0x05) + 'com.x.Y',
    bytesOf(0xc2, 0x80), bytesOf(0x7f), bytesOf(0x61, 0x5c, 0x78, 0x41, 0x43),
  ]
  const texts = ['abc', '中文', 'app:order:1', 'a:b', 'C:\\temp', '\\x41']
  for (const sample of [...binary, ...texts.map(encodeTextBytes)]) {
    assert.equal(parseBytes(displayBytes(sample)), sample, `roundtrip ${JSON.stringify(sample)}`)
  }
})

test('parseBytes only interprets \\xNN and \\\\ so Windows paths survive', () => {
  assert.equal(parseBytes('C:\\temp'), 'C:\\temp')
  assert.equal(parseBytes('\\x41'), 'A')
  assert.equal(parseBytes('\\\\x41'), '\\x41')
  assert.throws(() => parseBytes('\\xZZ'), /两位十六进制/)
})

test('byte helpers reject non-byte input instead of truncating it', () => {
  assert.equal(isBytesString('中文'), false)
  assert.equal(isBytesString(bytesOf(0xe4, 0xb8, 0xad)), true)
  assert.equal(byteLengthOf(bytesOf(0xe4, 0xb8, 0xad)), 3)
  assert.throws(() => fromBytesString('中文'), /编码无效/)
  assert.equal(toBytesString(Uint8Array.from([0xac, 0xed])), bytesOf(0xac, 0xed))
})

test('mixed hexadecimal escapes preserve complete Unicode code points', () => {
  for (const [command, hex] of [
    [String.raw`SET k \x41😀`, '41f09f9880'],
    [String.raw`SET k 😀\x41`, 'f09f988041'],
    [String.raw`SET k "中\x00😀"`, 'e4b8ad00f09f9880'],
    [String.raw`SET k \x41\xF0\x9F\x98\x80`, '41f09f9880'],
  ]) {
    const parsed = parseRedisCommandArgs(command)
    assert.equal(Buffer.from(parsed[2].value, 'latin1').toString('hex'), hex)
  }
})

test('command parser marks hexadecimal arguments as bytes', () => {
  const parsed = parseRedisCommandArgs('GET "\\xac\\xed\\x00\\x05java"')
  assert.deepEqual(parsed.map(arg => arg.value), ['GET', bytesOf(0xac, 0xed, 0x00, 0x05) + 'java'])
  assert.deepEqual(parsed.map(arg => arg.bytes), [false, true])
  // 普通文本参数仍然是文本
  assert.deepEqual(parseRedisCommandArgs('SET k 中文').map(arg => arg.bytes), [false, false, false])
  // 命令名禁止转义，防止绕过 AUTH 检测
  assert.throws(() => parseRedisCommandArgs('"\\x41UTH" x'), /命令名不支持十六进制转义/)
  assert.throws(() => parseRedisCommandArgs('GET \\xZ'), /两位十六进制/)
  assert.deepEqual(parseRedisCommand('SET k \\x00'), ['SET', 'k', bytesOf(0x00)])
})

test('Redis command parser preserves UTF-8 text mixed with hexadecimal bytes', () => {
  const parsed = parseRedisCommandArgs(String.raw`SET k "中\x00"`)
  assert.deepEqual(parsed[2].bytes, true)
  assert.deepEqual([...Buffer.from(parsed[2].value, 'latin1')], [0xe4, 0xb8, 0xad, 0x00])
  assert.deepEqual(parseRedisCommandArgs(String.raw`SET k "\\x41"`)[2].bytes, false)
})
}

// ---- redis-clients.test.mjs ----
{
const tick = () => new Promise(resolve => setImmediate(resolve))
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const gate = () => { let resolve; const promise = new Promise(done => { resolve = done }); return {promise, resolve} }

function fixture() {
  const events = []
  const provider = { driver: {
    async open({ database }) { const client = new EventEmitter(); client.database = database; client.destroy = () => { if (client.closed) return; client.closed = true; events.push(`close:${database}`); client.emit('end') }; events.push(`open:${database}`); return client },
    async close(client) { client?.destroy() },
  } }
  return { provider, events }
}

test('repair swaps Redis generations without closing a leased client', async () => {
  const { provider, events } = fixture(), reports = []
  const clients = createRedisClients({ provider, credentials: {}, homeDatabase: '0', report: (...args) => reports.push(args) })
  await clients.initializeHome()
  const first = await clients.acquire('0')
  await clients.repairHome()
  assert.equal(events.includes('close:0'), false)
  assert.ok(reports.some(([id, state]) => id === 'transport' && state === 'ready'))
  const second = await clients.acquire('0')
  assert.notEqual(first.client, second.client)
  first.release()
  await tick()
  assert.equal(events.includes('close:0'), true)
  second.release()
  await clients.close()
})

test('an unexpected Redis socket end degrades the generation and the next acquire replaces it', async () => {
  const { provider, events } = fixture(), reports = []
  const clients = createRedisClients({ provider, credentials: {}, homeDatabase: '0', report: (...args) => reports.push(args) })
  await clients.initializeHome()
  const first = await clients.acquire('0')
  first.client.emit('end')
  assert.equal(clients.isReady('0'), false)
  assert.ok(reports.some(([id, state]) => id === 'transport' && state === 'degraded'))
  first.release()
  const second = await clients.acquire('0')
  assert.equal(clients.isReady('0'), true)
  assert.equal(events.filter(event => event === 'open:0').length, 2)
  second.release()
  await clients.close()
})

test('should degrade sentinel state on a master client error but ignore replica errors', async () => {
  const events = [], reports = []
  const provider = { driver: {
    async open({ database }) {
      const client = new EventEmitter()
      client.database = database
      // 哨兵门面：没有 end/disconnect，只能靠 client-error 感知主节点损失。
      client.redisMode = 'sentinel'
      client.destroy = () => { if (client.closed) return; client.closed = true; events.push(`close:${database}`) }
      events.push(`open:${database}`)
      return client
    },
    async close(client) { client?.destroy() },
  } }
  const clients = createRedisClients({ provider, credentials: {}, homeDatabase: '0', report: (...args) => reports.push(args) })
  await clients.initializeHome()
  const first = await clients.acquire('0')
  first.client.emit('client-error', { type: 'REPLICA', error: new Error('replica down') })
  assert.equal(clients.isReady('0'), true)
  assert.equal(reports.some(([id, state]) => id === 'transport' && state === 'degraded'), false)
  first.client.emit('client-error', { type: 'MASTER', error: new Error('master down') })
  assert.equal(clients.isReady('0'), false)
  assert.ok(reports.some(([id, state]) => id === 'transport' && state === 'degraded'))
  first.release()
  const second = await clients.acquire('0')
  assert.notEqual(first.client, second.client)
  assert.equal(events.filter(event => event === 'open:0').length, 2)
  second.release()
  await clients.close()
})

test('extra Redis databases are evicted only when idle', async () => {
  const { provider, events } = fixture()
  const clients = createRedisClients({ provider, credentials: {}, homeDatabase: '0', maxExtras: 1 })
  await clients.initializeHome()
  const lease = await clients.acquire('1')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20)
  await assert.rejects(clients.acquire('2', controller.signal), error => error.cancelled === true)
  clearTimeout(timer)
  assert.equal(events.includes('close:1'), false)
  lease.release()
  const next = await clients.acquire('2')
  await tick()
  assert.equal(events.includes('close:1'), true)
  next.release()
  await clients.close()
})

test('concurrent extra opens reserve capacity before the native login settles', async () => {
  const login = gate(), calls = []
  let physical = 0, peak = 0
  const provider = {driver:{
    async open({database}) { calls.push(database); peak = Math.max(peak, ++physical); await login.promise; return {database} },
    async close() { physical-- },
  }}
  const clients = createRedisClients({provider,homeDatabase:'0',maxExtras:2})
  try {
    const a = clients.acquire('1'), b = clients.acquire('2'), controller = new AbortController()
    const c = clients.acquire('3',controller.signal)
    const cancelled = assert.rejects(c,error=>error.cancelled)
    await tick()
    assert.deepEqual(calls,['1','2'])
    login.resolve()
    const leases = await Promise.all([a,b])
    await pause(20)
    assert.equal(peak,2)
    controller.abort(); await cancelled
    leases.forEach(lease=>lease.release())
  } finally { login.resolve(); await clients.close() }
  assert.equal(physical,0)
})

test('idle eviction holds its slot until delayed close confirms release', async () => {
  const closing = gate(), calls = []
  const provider = {driver:{
    async open({database}) { calls.push(database); return {database} },
    async close(client) { if(client.database==='1')await closing.promise },
  }}
  const clients = createRedisClients({provider,homeDatabase:'0',maxExtras:1})
  try {
    const first=await clients.acquire('1');first.release()
    const pending=clients.acquire('2')
    await pause(20)
    assert.deepEqual(calls,['1'])
    closing.resolve()
    const next=await pending;next.release()
    assert.deepEqual(calls,['1','2'])
  } finally {closing.resolve();await clients.close()}
})

test('same DB creation is shared and one cancelled waiter cannot cancel another', async () => {
  const login=gate();let opens=0
  const provider={driver:{async open(){opens++;await login.promise;return {}},async close(){}}}
  const clients=createRedisClients({provider,homeDatabase:'0',maxExtras:1})
  try {
    const controller=new AbortController()
    const cancelled=assert.rejects(clients.acquire('1',controller.signal),error=>error.cancelled)
    const other=clients.acquire('1')
    await tick();controller.abort();await cancelled
    login.resolve()
    const lease=await other
    assert.equal(opens,1);lease.release()
  } finally {login.resolve();await clients.close()}
})

test('failed opens release reserved capacity and a cancelled late open is closed', async () => {
  const late=gate(), closed=[];let attempts=0
  const provider={driver:{
    async open({database}){attempts++;if(attempts===1)throw new Error('login failed');if(database==='1')await late.promise;return {database}},
    async close(client){closed.push(client.database)},
  }}
  const clients=createRedisClients({provider,homeDatabase:'0',maxExtras:1})
  try {
    await assert.rejects(clients.acquire('1'),/login failed/)
    const controller=new AbortController()
    const cancelled=assert.rejects(clients.acquire('1',controller.signal),error=>error.cancelled)
    await tick();controller.abort();await cancelled
    const next=clients.acquire('2')
    await tick();assert.equal(attempts,2)
    late.resolve()
    const lease=await next
    assert.ok(closed.includes('1'));assert.equal(attempts,3);lease.release()
  } finally {late.resolve();await clients.close()}
})

test('extra force repair waits for old leases and confirmed close before replacement', async () => {
  const {provider,events}=fixture(),closing=gate(),close=provider.driver.close
  provider.driver.close=async client=>{await closing.promise;await close(client)}
  const clients=createRedisClients({provider,homeDatabase:'0',maxExtras:1})
  try {
    const lease=await clients.acquire('1'),repair=clients.repair('1')
    await tick();assert.equal(events.filter(event=>event==='open:1').length,1)
    lease.release()
    await pause(20);assert.equal(events.filter(event=>event==='open:1').length,1)
    closing.resolve();await repair
    assert.deepEqual(events,['open:1','close:1','open:1'])
  } finally {closing.resolve();await clients.close()}
})

test('close cancels slot waiters and force-repair lease waits without a dependency cycle', async () => {
  for (const repair of [false,true]) {
    const {provider}=fixture(),clients=createRedisClients({provider,homeDatabase:'0',maxExtras:1})
    const lease=await clients.acquire('1')
    const waiting=repair?clients.repair('1'):clients.acquire('2')
    const rejected=assert.rejects(waiting,error=>error.cancelled)
    await tick()
    await clients.close()
    await rejected
    lease.release()
  }
})

test('close retains ownership of an uninterruptible opening until late resource cleanup', async () => {
  const login=gate();let closed=false,settled=false
  const provider={driver:{async open(){await login.promise;return {}},async close(){closed=true}}}
  const clients=createRedisClients({provider,homeDatabase:'0',maxExtras:1})
  const rejected=assert.rejects(clients.acquire('1'),error=>error.cancelled)
  await tick()
  const shutdown=clients.close().then(()=>{settled=true})
  await tick();assert.equal(settled,false)
  login.resolve();await shutdown;await rejected
  assert.equal(closed,true)
})

test('a failed close does not release physical capacity for another extra login', async () => {
  let opens=0
  const provider={driver:{async open(){opens++;return {}},async close(){throw new Error('cleanup failed')}}}
  const clients=createRedisClients({provider,homeDatabase:'0',maxExtras:1})
  const lease=await clients.acquire('1');lease.release()
  await assert.rejects(clients.acquire('2'),/cleanup failed/)
  assert.equal(opens,1)
  await assert.rejects(clients.close(),/cleanup failed/)
})
}

// ---- redis-completion.test.mjs ----
{
test('Redis command and subcommand completion replaces only the current token', () => {
  const command = redisCompletionAt('pi', 2)
  assert.ok(command.options.some(item => item.label === 'PING'))
  assert.equal(command.from, 0)
  assert.equal(command.to, 2)
  const middle = redisCompletionAt('SET key value', 2, true)
  assert.ok(middle.options.some(item => item.label === 'SET'))
  assert.equal(middle.from, 0)
  assert.equal(middle.to, 3)
  const subcommand = redisCompletionAt('CONFIG GE', 9)
  assert.ok(subcommand.options.some(item => item.label === 'GET'))
  assert.equal(subcommand.from, 7)
  assert.equal(subcommand.to, 9)
})

test('Redis fixed arguments are offered while free values are only hinted', () => {
  assert.ok(redisCompletionAt('SET key value N', 15)?.options.some(item => item.label === 'NX'))
  assert.ok(redisCompletionAt('SCAN 0 MA', 9)?.options.some(item => item.label === 'MATCH'))
  assert.equal(redisCompletionAt('GET ', 4, true), null)
  assert.match(redisParameterHint('GET '), /读取一个.*参数：写一个 Key/)
  assert.match(redisParameterHint('SET key "unfinished'), /写入或覆盖.*参数：先写 Key 和值/)
  assert.equal(redisCompletionAt('GET mykey', 9), null)
  assert.match(redisParameterHint('SOMENEWCOMMAND x'), /未收录该命令/)
  assert.match(redisParameterHint('MULTI'), /独立连接/)
})

test('KEYS offers glob pattern examples instead of pretending the argument is a Key name', () => {
  const examples = redisCompletionAt('KEYS ', 5, true)
  assert.ok(examples?.options.some(item => item.label === '*'))
  assert.ok(examples?.options.some(item => item.label === 'user:*'))
  assert.ok(redisCompletionAt('KEYS u', 6)?.options.some(item => item.label === 'user:*'))
  assert.equal(redisKeySlot('KEYS user:*', 10), null)
  assert.match(redisParameterHint('KEYS '), /用法：KEYS pattern/)
  assert.match(redisParameterHint('KEYS '), /glob 模式/)
})

test('server command metadata extends names, usage and key slots beyond the static table', () => {
  const metadata = { source: 'docs', commands: {
    strlen: { name: 'STRLEN', summary: 'Get the length of the string value.', arguments: [{ name: 'key', type: 'key' }] },
    config: { name: 'CONFIG', summary: 'A container for server configuration commands.', subcommands: { get: { name: 'CONFIG GET', arguments: [{ name: 'parameter', type: 'string' }] } } },
  } }
  const command = redisCompletionAt('str', 3, false, [], metadata)
  assert.ok(command?.options.some(item => item.label === 'STRLEN'))
  assert.ok(redisCompletionAt('CONFIG G', 8, false, [], metadata)?.options.some(item => item.label === 'GET'))
  assert.equal(redisKeySlot('STRLEN my', 9, metadata)?.prefix, 'my')
  assert.match(redisParameterHint('STRLEN my', metadata), /用法：STRLEN key/)
  assert.match(redisParameterHint('STRLEN my', metadata), /Get the length/)
})

test('every listed Redis command, subcommand and fixed option has Chinese help', () => {
  assert.deepEqual(Object.keys(REDIS_HELP).sort(), Object.keys(COMMANDS).sort())
  for (const [name, spec] of Object.entries(COMMANDS)) {
    const help = REDIS_HELP[name]
    for (const field of ['summary', 'parameters', 'result', 'example']) assert.ok(help[field]?.length > 3, `${name} ${field}`)
    const option = redisCompletionAt(name.slice(0, 2), 2)?.options.find(item => item.label === name)
    assert.match(option?.info || '', /用途：.*参数：.*返回：.*示例：/s)
    for (const sub of spec.subcommands || []) assert.ok(REDIS_SUBCOMMAND_HELP[name]?.[sub], `${name} ${sub}`)
    for (const fixed of spec.options || []) assert.ok(REDIS_OPTION_HELP[name]?.[fixed], `${name} ${fixed}`)
  }
  assert.match(REDIS_HELP.FLUSHALL.summary, /所有 DB/)
})

test('Key slots are declared rather than guessed, including repeated and alternating arguments', () => {
  for (const [value, pos] of [['GET my', 6], ['SET my value', 6], ['DEL one my', 10], ['MGET one my', 11], ['MSET one value my two', 17], ['MEMORY USAGE my', 15], ['OBJECT ENCODING my', 18]]) {
    assert.equal(redisKeySlot(value, pos)?.prefix, 'my', value)
  }
  for (const value of ['HGET hash field', 'HSET hash field value', 'SCAN 0 MATCH prefix', 'SET key value', 'MSET one value', 'MEMORY STATS my', 'FUTURE my']) {
    assert.equal(redisKeySlot(value, value.length), null, value)
  }
})

test('cached and remote Key completion replaces only the active argument and roundtrips quotes', () => {
  const result = redisCompletionAt('GET ca', 6, false, ['cache:one', 'cache:two', 'other'])
  assert.deepEqual(result.options.map(item => item.label), ['cache:one', 'cache:two'])
  assert.equal(result.from, 4)
  assert.equal(result.to, 6)
  const middle = redisCompletionAt('MGET ca tail', 7, false, ['cache:one'])
  assert.equal(middle.from, 5)
  assert.equal(middle.to, 7)
  assert.equal(redisRemoteKeyCompletion('GET ca', 6, ['cache:remote'])?.options[0].detail, '本次限量扫描')
  for (const key of ['space key', 'quote"key', "single'key", 'slash\\key', 'a\nb']) {
    const encoded = encodeRedisKey(key)
    assert.equal(parseRedisCommand(`GET ${encoded}`)[1], key)
  }
  assert.equal(encodeRedisKey('\u0000bad'), '\\x00bad')
  assert.equal(encodeRedisKey('\ufffdbad'), null)
  // 二进制 Key 补全后必须能被命令台还原成同样的字节
  const binary = String.fromCharCode(0xac, 0xed, 0x00, 0x05) + 'java'
  assert.equal(parseRedisCommand(`GET ${encodeRedisKey(binary)}`)[1], binary)
  assert.equal(redisCompletionAt('GET ', 4, true, ['space key'])?.options[0].apply, '"space key"')
})

test('Redis completion tolerates quotes and escapes without changing execution rules', () => {
  assert.equal(redisCompletionAt('SET "key with spaces" value N', 29)?.options[0]?.label, 'NX')
  assert.equal(redisCompletionAt('CONFIG "GE', 10), null)
  assert.equal(redisCompletionAt('CONFIG GE\\', 10), null)
  assert.equal(redisCompletionAt('GET key\nDEL key', 4), null)
})
}

// ---- redis-policy.test.mjs ----
{
test('Redis structured renames and TTL updates use one atomic command', async () => {
  const driver = getRedisDataSource('redis').driver
  const calls = []
  const client = { async sendCommand(args) { calls.push(args); return 1 } }
  await driver.key(client, { key: 'k', operation: 'hset', field: 'new', value: 'v', previous: 'old', seconds: 60 })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'EVAL')
  assert.match(calls[0][1], /HSET/)
  assert.match(calls[0][1], /HDEL/)
  assert.match(calls[0][1], /HEXPIRE/)
})

test('danger analyzer recognizes dangerous Redis commands regardless of case or spacing', () => {
  assert.equal(analyzeRedisCommand('GET foo'), undefined)
  assert.equal(analyzeRedisCommand('PING'), undefined)
  assert.equal(analyzeRedisCommand('CONFIG GET maxmemory'), undefined)
  assert.equal(analyzeRedisCommand('flushdb').command, 'FLUSHDB')
  assert.equal(analyzeRedisCommand('  flushall ASYNC').command, 'FLUSHALL')
  assert.equal(analyzeRedisCommand('keys user:*').command, 'KEYS')
  assert.equal(analyzeRedisCommand('shutdown nosave').command, 'SHUTDOWN')
  assert.equal(analyzeRedisCommand('swapdb 0 1').command, 'SWAPDB')
  assert.equal(analyzeRedisCommand('migrate host 6379 key 0 1000').command, 'MIGRATE')
  assert.equal(analyzeRedisCommand('restore key 0 payload').command, 'RESTORE')
  assert.equal(analyzeRedisCommand('CONFIG SET maxmemory 1gb').command, 'CONFIG SET')
  assert.equal(analyzeRedisCommand('script flush').command, 'SCRIPT FLUSH')
  assert.equal(analyzeRedisCommand('function flush').command, 'FUNCTION FLUSH')
})

test('multi-line commands pick the highest-risk match and ignore blank lines', () => {
  const text = 'GET a\n\nCONFIG SET appendonly yes\nFLUSHDB'
  assert.equal(analyzeRedisCommand(text).command, 'FLUSHDB')
})

test('danger prompt describes the target, warning and truncated command summary', () => {
  const prompt = redisDangerPrompt('FLUSHDB', { connectionName: '本地 Redis', database: '2' })
  assert.equal(prompt.title, '确认执行 FLUSHDB')
  assert.equal(prompt.confirmLabel, '确认清空')
  assert.equal(prompt.danger, true)
  assert.match(prompt.body, /本地 Redis/)
  assert.match(prompt.body, /DB 2/)
  assert.match(prompt.body, /清空当前数据库/)

  const keys = redisDangerPrompt('KEYS *', { connectionName: 'redis-dev', database: '0' })
  assert.match(keys.body, /阻塞/)

  const long = 'KEYS ' + 'x'.repeat(300)
  const truncated = redisDangerPrompt(long, { connectionName: 'redis-dev', database: '0' })
  assert.match(truncated.body, new RegExp(`KEYS x{${REDIS_DANGER_SUMMARY_LIMIT - 5}}…$`))
  assert.equal(redisDangerPrompt('GET a', { connectionName: 'redis-dev', database: '0' }), undefined)
  assert.equal(redisDangerPrompt('', { connectionName: 'redis-dev', database: '0' }), undefined)
})

test('scanned Redis keys survive a partial scan and visual edits without inventing binary candidates', () => {
  const first = mergeCachedKeys([], ['sample:key', 'two words', 'bad\ufffdkey'])
  assert.deepEqual(first, ['sample:key', 'two words'])
  const partial = mergeCachedKeys(first, ['sample:key', 'other:key'])
  assert.deepEqual(partial, ['sample:key', 'two words', 'other:key'])
  assert.deepEqual(removeCachedKey(partial, 'sample:key'), ['two words', 'other:key'])
  assert.deepEqual(mergeCachedKeys([], partial), partial, 'new connection starts with an empty cache')
})

test('Redis key hint cache remains bounded while a scan continues', () => {
  const many = Array.from({ length: 5100 }, (_, index) => `key:${index}`)
  const result = mergeCachedKeys([], many)
  assert.equal(result.length, 5000)
  assert.deepEqual(mergeCachedKeys(result, ['new:key']), result)
})
}
