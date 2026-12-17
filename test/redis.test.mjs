import test from 'node:test'
import assert from 'node:assert/strict'
import { getDataSource, getRedisDataSource, registeredAllDataSources, createDataSourceRegistry } from './helpers/runtime-providers.mjs'
import { validateConnection, connectionFingerprint, canReuseSavedLogin, passwordRequired } from '../src/shared/connection-input.ts'
import { redisKeyMatches, redisScanMatch } from '../src/shared/redis-scan-match.ts'
import { authorizeRedisCommand } from '../src/host/redis-policy.ts'
import { commandMetadata, encodeReply, geohashScore, redisLiteralScanPattern, routingKey } from '../src/host/data-sources/redis/index.mjs'
import { publicConnection } from '../src/host/saved-connections.ts'
import { clientWorkspaceDescriptor, supportedAllDataSources } from '../src/shared/data-sources/registry.ts'
import { redisCommandDatabase, redisDatabaseIds, redisDatabaseLabel, redisQueryRoot, redisRootDatabase, redisRootIsQueries, redisSelectedDatabase } from '../src/shared/data-sources/redis.ts'
import { readFileSync } from 'node:fs'

const input = { name: '', dialect: 'redis', host: 'localhost', port: 6379, database: '0', oracleMode: 'service', username: '', password: '', environment: 'sit', tls: false }

test('Redis has an isolated contract and SQL callers reject it', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.dependencies.redis, '6.2.1')
  assert.ok(pkg.files.includes('lib/redis-worker.mjs'))
  assert.deepEqual(registeredAllDataSources(), ['mysql', 'oceanbase-mysql', 'oracle', 'oceanbase-oracle', 'sqlite', 'sqlserver', 'postgresql', 'redis'])
  assert.deepEqual([...supportedAllDataSources], [...registeredAllDataSources(), 'kafka', 'nacos'])
  assert.equal(getRedisDataSource('redis').family, 'redis')
  assert.deepEqual(getRedisDataSource('redis').capabilities, clientWorkspaceDescriptor('redis').capabilities)
  assert.doesNotMatch(readFileSync(new URL('../src/shared/data-sources/redis.ts', import.meta.url), 'utf8'), /from ['"](?:redis|node:|\.\.\/\.\.\/host)/)
  assert.throws(() => getDataSource('redis'), /不是 SQL/)
  assert.throws(() => getRedisDataSource('mysql'), /不是 Redis/)
  assert.throws(() => createDataSourceRegistry([{ ...getRedisDataSource('redis'), driver: {} }]), /驱动能力不完整/)
})

test('Redis accepts no password and distinguishes database and TLS in fingerprint', () => {
  const clean = validateConnection(input)
  assert.equal(clean.database, '0')
  assert.equal(clean.username, '')
  assert.equal(clean.redisMode, 'standalone')
  assert.equal(validateConnection({ ...input, redisMode: undefined }).redisMode, 'standalone')
  assert.notEqual(connectionFingerprint(clean), connectionFingerprint({ ...clean, database: '1' }))
  assert.notEqual(connectionFingerprint(clean), connectionFingerprint({ ...clean, tls: true }))
  assert.throws(() => validateConnection({ ...input, database: '01' }), /DB 编号/)
  assert.throws(() => validateConnection({ ...input, tls: false, caPem: 'CA' }), /CA 证书/)
})

test('Redis connection modes validate master name, cluster DB 0, and fingerprints', () => {
  assert.throws(() => validateConnection({ ...input, redisMode: 'replica' }), /连接方式/)
  assert.throws(() => validateConnection({ ...input, redisMode: 'sentinel', sentinelMaster: '  ' }), /Master 名称/)
  const sentinel = validateConnection({ ...input, port: 26379, redisMode: 'sentinel', sentinelMaster: ' mymaster ' })
  assert.equal(sentinel.redisMode, 'sentinel')
  assert.equal(sentinel.sentinelMaster, 'mymaster')
  assert.throws(() => validateConnection({ ...input, redisMode: 'cluster', database: '1' }), /DB 0/)
  const cluster = validateConnection({ ...input, redisMode: 'cluster', database: '0' })
  assert.equal(cluster.database, '0')
  assert.equal(cluster.redisMode, 'cluster')
  assert.equal(cluster.sentinelMaster, undefined)
  const standaloneKey = connectionFingerprint(validateConnection(input))
  const sentinelKey = connectionFingerprint(sentinel)
  const otherMaster = connectionFingerprint({ ...sentinel, sentinelMaster: 'other' })
  const clusterKey = connectionFingerprint(cluster)
  assert.match(standaloneKey, /standalone/)
  assert.match(sentinelKey, /sentinel/)
  assert.match(sentinelKey, /mymaster/)
  assert.match(clusterKey, /cluster/)
  assert.notEqual(standaloneKey, sentinelKey)
  assert.notEqual(sentinelKey, otherMaster)
  assert.notEqual(standaloneKey, clusterKey)
})

test('Redis database nodes are db0, db1… and a click selects one', () => {
  const listed = { database: '0', databases: ['0', '1', '2'], settings: { redisMode: 'standalone' } }
  assert.deepEqual(redisDatabaseIds(listed), ['0', '1', '2'])
  assert.deepEqual(redisDatabaseIds(listed).map(redisDatabaseLabel), ['db0', 'db1', 'db2'])
  assert.equal(redisSelectedDatabase(listed, ''), '')
  assert.equal(redisSelectedDatabase(listed, '1'), '1')
  assert.equal(redisSelectedDatabase(listed, '9'), '')
  assert.equal(redisCommandDatabase(listed, '1'), '1')
  assert.equal(redisCommandDatabase(listed, ''), '0')
  assert.equal(redisCommandDatabase({ database: '4' }, ''), '4')
  assert.deepEqual(redisDatabaseIds({ database: '0', settings: { redisMode: 'cluster' }, databases: ['0', '1'] }), ['0'])
  assert.deepEqual(redisDatabaseIds({ database: '4' }), ['4'])
  assert.deepEqual(redisDatabaseIds({ database: 0, databases: [0, 1, 2], settings: { redisMode: 'standalone' } }), ['0', '1', '2'])
  assert.equal(redisSelectedDatabase({ database: 0, databases: [0, 1, 2] }, '1'), '1')
  assert.equal(redisCommandDatabase({ database: 0, databases: [0, 1, 2] }, ''), '0')
})

test('Redis tree encodes the saved-query node without leaving the database scope', () => {
  const listed = { database: '0', databases: ['0', '1'], settings: { redisMode: 'standalone' } }
  assert.equal(redisQueryRoot('1'), '1#queries')
  assert.equal(redisRootDatabase('1#queries'), '1')
  assert.equal(redisRootDatabase('1'), '1')
  assert.equal(redisRootIsQueries('1#queries'), true)
  assert.equal(redisRootIsQueries('1'), false)
  // 查询节点高亮、命令台库与页签恢复都按所属库解析，不能把 #queries 当作库名。
  assert.equal(redisSelectedDatabase(listed, redisQueryRoot('1')), '1')
  assert.equal(redisCommandDatabase(listed, redisQueryRoot('1')), '1')
  assert.equal(redisSelectedDatabase(listed, redisQueryRoot('9')), '')
})

test('Redis lists server databases without using the shared client SELECT', async () => {
  const driver = getRedisDataSource('redis').driver
  const configured = redisMock(command => {
    if (command === 'CONFIG') return [Buffer.from('databases'), Buffer.from('3')]
    if (command === 'INFO') throw new Error('NOPERM')
    throw new Error(command)
  })
  assert.deepEqual(await driver.databases(configured.client, { database: '0', redisMode: 'standalone' }), ['0', '1', '2'])
  assert.equal(configured.calls.some(call => call[0] === 'SELECT'), false)
  const denied = redisMock(command => {
    if (command === 'CONFIG') throw new Error('NOPERM')
    if (command === 'INFO') return 'db2:keys=1,expires=0,avg_ttl=0\n'
    throw new Error(command)
  })
  const fallback = await driver.databases(denied.client, { database: '0' })
  assert.equal(fallback.length, 16)
  assert.equal(fallback[0], '0')
  assert.equal(fallback[2], '2')
  const cluster = redisMock(() => { throw new Error('should not query') })
  assert.deepEqual(await driver.databases(cluster.client, { database: '0', redisMode: 'cluster' }), ['0'])
})

test('scan can hydrate key types for the current page', async () => {
  const driver = getRedisDataSource('redis').driver
  const mock = redisMock((command, args) => {
    if (command === 'SCAN') return ['0', ['user:1', 'user:2']]
    if (command === 'TYPE') return args[1] === 'user:1' ? 'hash' : 'string'
    throw new Error(command)
  })
  const page = await driver.scan(mock.client, { cursor: '0', match: '*', withTypes: true })
  assert.deepEqual(page.keys, ['user:1', 'user:2'])
  assert.deepEqual(page.types, { 'user:1': 'hash', 'user:2': 'string' })
  const plain = await driver.scan(mock.client, { cursor: '0', match: '*' })
  assert.equal(plain.types, undefined)
})

test('probe reads per-database key counts from INFO keyspace', async () => {
  const driver = getRedisDataSource('redis').driver
  const mock = redisMock((command, args) => {
    if (command === 'PING') return 'PONG'
    if (command === 'INFO' && args[1] === 'server') return 'redis_version:7.2.0\r\n'
    if (command === 'INFO' && args[1] === 'keyspace') return 'db0:keys=12,expires=1,avg_ttl=0\r\ndb1:keys=3,expires=0,avg_ttl=0\r\n'
    throw new Error(command)
  })
  const probe = await driver.probe(mock.client, { database: '0' })
  assert.deepEqual(probe.databaseKeyCounts, { '0': 12, '1': 3 })
})

test('handshake 一次往返取齐连接元数据，结果与 probe + databases 等价', async () => {
  const driver = getRedisDataSource('redis').driver
  const reply = (command, args) => {
    if (command === 'PING') return 'PONG'
    if (command === 'INFO' && args[1] === 'server') return 'redis_version:7.2.0\r\n'
    if (command === 'INFO' && args[1] === 'keyspace') return 'db0:keys=12,expires=1,avg_ttl=0\r\ndb1:keys=3,expires=0,avg_ttl=0\r\n'
    if (command === 'CONFIG') return ['databases', '4']
    throw new Error(command)
  }
  const batched = redisMock(reply)
  const session = await driver.handshake(batched.client, { database: '0', redisMode: 'standalone' })
  const single = redisMock(reply)
  const probed = await driver.probe(single.client, { database: '0' })
  const listed = await driver.databases(single.client, { database: '0' })
  assert.deepEqual(session.probe, probed, '连接回执的版本与 Key 数必须与逐条探测一致')
  assert.deepEqual(session.databases, listed, '库清单必须与逐条查询一致')
  // 连接期只发一轮：INFO keyspace 不再重复，CONFIG 与 INFO 同批写出。
  assert.deepEqual(batched.calls.map(call => call[0]), ['PING', 'INFO', 'INFO', 'CONFIG'])
  assert.equal(batched.calls.filter(call => call[0] === 'INFO' && call[1][1] === 'keyspace').length, 1)
})

test('handshake 在 ACL 拒绝 INFO 与 CONFIG 时仍能建立连接', async () => {
  const driver = getRedisDataSource('redis').driver
  const mock = redisMock(command => {
    if (command === 'PING') return 'PONG'
    throw new Error('NOPERM this user has no permissions to run the command')
  })
  const session = await driver.handshake(mock.client, { database: '0', redisMode: 'standalone' })
  assert.equal(session.probe.version, 'Redis')
  assert.equal(session.probe.databaseKeyCounts, undefined)
  assert.equal(session.databases.length, 16)
  assert.equal(session.databases[0], '0')
})

test('handshake 对集群只取单库清单且不发送 CONFIG', async () => {
  const driver = getRedisDataSource('redis').driver
  const mock = redisMock((command, args) => {
    if (command === 'PING') return 'PONG'
    if (command === 'INFO' && args[1] === 'server') return 'redis_version:7.2.0\r\n'
    if (command === 'INFO' && args[1] === 'keyspace') return ''
    throw new Error(command)
  })
  const session = await driver.handshake(mock.client, { database: '0', redisMode: 'cluster' })
  assert.deepEqual(session.databases, ['0'])
  assert.equal(mock.calls.some(call => call[0] === 'CONFIG'), false)
})

test('handshake 在服务端接了连接却不回包时按截止时间失败', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const driver = getRedisDataSource('redis').driver
  const silent = { sendCommand: () => new Promise(() => {}) }
  const pending = assert.rejects(driver.handshake(silent, { database: '0', redisMode: 'standalone' }), /PING 超时/)
  t.mock.timers.tick(5000)
  await pending
})

test('redis explorer forwards type metadata when requested', async () => {
  const { redisExplorer } = await import('../src/host/data-sources/redis/explorer.ts')
  const calls = []
  const transport = { request: async (action, input) => { calls.push([action, input]); return { keys: ['a'], types: { a: 'hash' }, cursor: '0' } } }
  const page = await redisExplorer.list(transport, { withTypes: true, database: '0' })
  assert.equal(calls[0][0], 'redis-scan')
  assert.equal(calls[0][1].withTypes, true)
  assert.equal(page.nodes[0].metadata.type, 'hash')
})

test('cluster SCAN pages each master with a nodeIndex:nodeCursor', async () => {
  const calls = []
  const nodes = [0, 1].map(index => ({
    async sendCommand(args) {
      calls.push([index, [...args]])
      if (index === 0 && args[1] === '0') return ['42', ['a', 'a']]
      if (index === 0) return ['0', ['b']]
      return ['0', ['c']]
    },
  }))
  const client = { redisMode: 'cluster', masters: nodes, async nodeClient(node) { return node } }
  const driver = getRedisDataSource('redis').driver
  const first = await driver.scan(client, { cursor: '0', match: 'user:*' })
  assert.deepEqual(first.keys, ['a'])
  assert.equal(first.cursor, '0:42')
  assert.equal(first.complete, false)
  assert.deepEqual(calls[0][1], ['SCAN', '0', 'MATCH', 'user:*', 'COUNT', '500'])
  const second = await driver.scan(client, { cursor: first.cursor, match: 'user:*' })
  assert.deepEqual(second.keys, ['b'])
  assert.equal(second.cursor, '1:0')
  const third = await driver.scan(client, { cursor: second.cursor })
  assert.deepEqual(third.keys, ['c'])
  assert.equal(third.cursor, '0')
  assert.equal(third.complete, true)
  assert.equal(calls.length, 3)
  assert.equal(calls[2][0], 1)
  assert.equal(calls[2][1][1], '0')
  await assert.rejects(driver.scan(client, { cursor: '9:0' }), /游标无效/)
})

test('saved Redis login reopens without a password form, same as a remembered MySQL password', () => {
  assert.equal(passwordRequired('redis'), false)
  assert.equal(passwordRequired('mysql'), true)
  assert.equal(canReuseSavedLogin({ dialect: 'redis' }), true)
  assert.equal(canReuseSavedLogin({ dialect: 'redis', hasPassword: true }), true)
  assert.equal(canReuseSavedLogin({ dialect: 'mysql' }), false)
  assert.equal(canReuseSavedLogin({ dialect: 'mysql', hasPassword: true }), true)
})

test('Redis command metadata prefers COMMAND DOCS and falls back to COMMAND INFO', async () => {
  let mode = 'docs'
  const client = { async sendCommand(args) {
    if (mode === 'docs') {
      if (args[0] === 'COMMAND' && args[1] === 'DOCS') return { strlen: { summary: 'Length of a string.', arguments: [{ name: 'key', type: 'key' }] } }
    } else {
      if (args[0] === 'COMMAND' && args[1] === 'DOCS') throw new Error("ERR unknown subcommand 'DOCS'. Try COMMAND HELP.")
      if (args[0] === 'COMMAND') return [['STRLEN', 2, ['readonly'], 1, 1, 1]]
    }
    return 'OK'
  } }
  const docs = await commandMetadata(client, {})
  assert.equal(docs.source, 'docs')
  assert.equal(docs.commands.strlen.arguments[0].type, 'key')
  mode = 'info'
  const info = await commandMetadata(client, {})
  assert.equal(info.source, 'info')
  assert.equal(info.commands.strlen.firstKey, 1)
})

test('Redis command metadata falls back for explicit NOPERM and ACL denials', async () => {
  for (const message of [
    "NOPERM this user has no permissions to run the 'command|docs' command",
    'ERR ACL failure: permission denied',
  ]) {
    const calls = []
    const client = { async sendCommand(args) {
      calls.push(args)
      if (args[0] === 'COMMAND' && args[1] === 'DOCS') throw new Error(message)
      if (args[0] === 'COMMAND') return [['STRLEN', 2, ['readonly'], 1, 1, 1]]
      throw new Error(`unexpected command: ${args.join(' ')}`)
    } }
    const result = await commandMetadata(client, {})
    assert.equal(result.source, 'info')
    assert.equal(result.commands.strlen.firstKey, 1)
    assert.deepEqual(calls, [['COMMAND', 'DOCS'], ['COMMAND']])
  }
})

test('Redis command metadata still throws authentication and network failures', async () => {
  for (const message of [
    'NOAUTH Authentication required.',
    'NOAUTH Authentication required: syntax error',
    'WRONGPASS invalid username-password pair or user is disabled.',
    'ECONNRESET socket hang up',
    'ECONNRESET unsupported protocol',
  ]) {
    const calls = []
    const client = { async sendCommand(args) {
      calls.push(args)
      throw new Error(message)
    } }
    await assert.rejects(commandMetadata(client, {}), error => error.message === message)
    assert.deepEqual(calls, [['COMMAND', 'DOCS']])
  }
})

test('command parsing keeps quoted arguments and Host blacklist matches exact command or subcommand', () => {
  assert.deepEqual(authorizeRedisCommand('SET "a b" "x\\ny"'), ['SET', 'a b', 'x\ny'])
  assert.deepEqual(authorizeRedisCommand('FLUSHALL'), ['FLUSHALL'])
  assert.throws(() => authorizeRedisCommand('CONFIG SET x y', [['CONFIG', 'SET']]), /禁止/)
  assert.deepEqual(authorizeRedisCommand('CONFIG GET x', [['CONFIG', 'SET']]), ['CONFIG', 'GET', 'x'])
  assert.throws(() => authorizeRedisCommand('PING\nFLUSHALL'), /一条/)
  const previous = process.env.DSH_REDIS_COMMAND_BLACKLIST
  try {
    process.env.DSH_REDIS_COMMAND_BLACKLIST = '{bad'
    assert.throws(() => authorizeRedisCommand('PING'), /黑名单配置无效/)
  } finally {
    if (previous === undefined) delete process.env.DSH_REDIS_COMMAND_BLACKLIST
    else process.env.DSH_REDIS_COMMAND_BLACKLIST = previous
  }
})

test('Redis replies retain nil, binary, map and set while bounding output', () => {
  assert.deepEqual(encodeReply(null).result, { type: 'nil' })
  assert.equal(encodeReply(Buffer.from([0xff, 0x00])).result.type, 'binary')
  assert.equal(encodeReply(new Map([['a', 1]])).result.type, 'map')
  assert.equal(encodeReply(new Set(['a'])).result.type, 'set')
  assert.equal(encodeReply(Buffer.alloc(1024 * 1024 + 1, 97)).truncated, true)
})

test('connection snapshots do not expose custom CA content', () => {
  const row = { id: 'redis-1', settings: { ...input, caPem: 'SECRET_CA', tls: true }, protectedCa: 'encrypted' }
  const snapshot = publicConnection(row)
  assert.equal(snapshot.settings.caPem, undefined)
  assert.equal(snapshot.hasCa, true)
  assert.ok(!JSON.stringify(snapshot).includes('SECRET_CA'))
})

test('Redis key search wraps plain text and keeps globs', () => {
  assert.equal(redisScanMatch(''), '*')
  assert.equal(redisScanMatch('   '), '*')
  assert.equal(redisScanMatch('order'), '*order*')
  assert.equal(redisScanMatch('order user'), '*order*')
  assert.equal(redisScanMatch('user:*'), 'user:*')
  assert.equal(redisScanMatch('a]b\\c'), '*a\\]b\\\\c*')
  assert.equal(redisKeyMatches('app:order:1', 'order'), true)
  assert.equal(redisKeyMatches('app:Order:User', 'order user'), true)
  assert.equal(redisKeyMatches('app:order:1', 'order user'), false)
  assert.equal(redisKeyMatches('User:1', 'user:*'), true)
  assert.equal(redisKeyMatches('other', ''), true)
})

test('Key suggestion escapes glob characters and bounds pages, duplicates and results', async () => {
  assert.equal(redisLiteralScanPattern('a*?[\\'), 'a\\*\\?\\[\\\\*')
  assert.throws(() => redisLiteralScanPattern('a'), /2 个字符/)
  const driver = getRedisDataSource('redis').driver
  const calls = []
  const client = { async sendCommand(args) {
    calls.push(args)
    return [String(calls.length), calls.length === 1 ? [] : [Buffer.from('ab:one'), Buffer.from('ab:one'), Buffer.from([0xff])]]
  } }
  const result = await driver.suggestKeys(client, { prefix: 'ab' })
  assert.deepEqual(result.keys, ['ab:one'])
  assert.equal(result.complete, false)
  assert.equal(result.scannedPages, 5)
  assert.equal(calls.length, 5)
  assert.ok(calls.every(args => args.join(' ').includes('MATCH ab* COUNT 500')))
  const many = { async sendCommand() { return ['7', Array.from({ length: 100 }, (_, index) => `ab:${index}`)] } }
  assert.equal((await driver.suggestKeys(many, { prefix: 'ab' })).keys.length, 30)
  const abort = new AbortController()
  abort.abort()
  await assert.rejects(driver.suggestKeys(client, { prefix: 'ab' }, abort.signal), /取消/)
})

function redisMock(reply) {
  const calls = []
  const client = { async sendCommand(args) {
    const command = String(args[0]).toUpperCase()
    calls.push([command, args])
    const result = reply(command, args)
    if (result instanceof Error) throw result
    return result
  } }
  return { client, calls }
}

test('Redis key expire and persist map to EXPIRE/PERSIST', async () => {
  const driver = getRedisDataSource('redis').driver
  const mock = redisMock(command => command === 'EXPIRE' || command === 'PERSIST' ? 1 : new Error(command))
  await driver.key(mock.client, { key: 'k', operation: 'expire', seconds: 90 })
  await driver.key(mock.client, { key: 'k', operation: 'persist' })
  const expire = mock.calls.find(([command]) => command === 'EXPIRE')
  assert.equal(expire[1][2], '90')
  assert.ok(mock.calls.some(([command]) => command === 'PERSIST'))
  await assert.rejects(driver.key(mock.client, { key: 'k', operation: 'expire', seconds: 0 }), /TTL 秒数无效/)
})

test('key read attaches best-effort memory, encoding and idle metadata', async () => {
  const driver = getRedisDataSource('redis').driver
  const full = redisMock((command, args) => {
    if (command === 'TYPE') return 'hash'
    if (command === 'TTL') return 60
    if (command === 'HSCAN') return ['0', ['f', 'v']]
    if (command === 'HTTL') return [9]
    if (command === 'MEMORY') return 2048
    if (command === 'OBJECT') return args[1] === 'ENCODING' ? 'listpack' : 120
    throw new Error(command)
  })
  const detail = await driver.key(full.client, { key: 'h', operation: 'read' })
  assert.deepEqual(detail.meta, { memoryBytes: 2048, encoding: 'listpack', idleSeconds: 120 })
  assert.equal(detail.rows[0].cells.ttl, '9')

  const partial = redisMock(command => {
    if (command === 'TYPE') return 'string'
    if (command === 'TTL') return -1
    if (command === 'GET') return 'v'
    if (command === 'OBJECT') return 'embstr'
    throw new Error(command)
  })
  const stringKey = await driver.key(partial.client, { key: 's', operation: 'read' })
  assert.deepEqual(stringKey.meta, { encoding: 'embstr' })

  const none = redisMock(command => {
    if (command === 'TYPE') return 'string'
    if (command === 'TTL') return -1
    if (command === 'GET') return 'v'
    throw new Error(command)
  })
  assert.equal('meta' in await driver.key(none.client, { key: 's', operation: 'read' }), false)
})

test('hash field TTL can be cleared and unsupported Redis versions get a clear error', async () => {
  const driver = getRedisDataSource('redis').driver
  const cleared = redisMock(command => command === 'HPERSIST' ? 1 : new Error(command))
  await driver.key(cleared.client, { key: 'h', operation: 'hpersist', field: 'f' })
  const persistCall = cleared.calls.find(([command]) => command === 'HPERSIST')
  assert.equal(persistCall[1][2], 'FIELDS')
  assert.equal(persistCall[1][3], '1')

  const atomic = redisMock(command => command === 'EVAL' ? 1 : new Error(command))
  await driver.key(atomic.client, { key: 'h', operation: 'hset', field: 'f', value: 'v', persistTtl: true })
  const evalCall = atomic.calls.find(([command]) => command === 'EVAL')
  assert.equal(evalCall[1][6], '')
  assert.equal(evalCall[1][7], '')
  assert.equal(evalCall[1][8], '1')
  await assert.rejects(driver.key(atomic.client, { key: 'h', operation: 'hset', field: 'f', value: 'v', seconds: 30, persistTtl: true }), /Key 编辑参数无效/)

  const missingPersist = redisMock(() => new Error('ERR unknown command `HPERSIST`'))
  await assert.rejects(driver.key(missingPersist.client, { key: 'h', operation: 'hpersist', field: 'f' }), /7\.4\+/)
  const missingExpire = redisMock(command => command === 'HEXPIRE' ? new Error('ERR unknown command `HEXPIRE`') : new Error(command))
  await assert.rejects(driver.key(missingExpire.client, { key: 'h', operation: 'hexpire', field: 'f', seconds: 30 }), /7\.4\+/)
  const missingHset = redisMock(command => command === 'EVAL' ? new Error('ERR user_script: unknown command HEXPIRE') : new Error(command))
  await assert.rejects(driver.key(missingHset.client, { key: 'h', operation: 'hset', field: 'f', value: 'v', seconds: 30 }), /7\.4\+/)
})

const createOnlyCases = [
  { operation: 'set', input: { value: 'new' }, seed: value => ({ type: 'string', value }), apply: (_state, args) => 'OK' },
  { operation: 'hset', input: { field: 'new-field', value: 'new' }, seed: value => ({ type: 'hash', value: new Map([['old-field', value]]) }), apply: (state, args) => { state.value.set(args[0], args[1]); return 1 } },
  { operation: 'lpush', input: { value: 'new' }, seed: value => ({ type: 'list', value: [value] }), apply: (state, args) => { state.value.unshift(args[0]); return state.value.length } },
  { operation: 'sadd', input: { value: 'new' }, seed: value => ({ type: 'set', value: new Set([value]) }), apply: (state, args) => { state.value.add(args[0]); return 1 } },
  { operation: 'zadd', input: { value: 'new', score: 2 }, seed: value => ({ type: 'zset', value: new Map([[value, 1]]) }), apply: (state, args) => { state.value.set(args[1], Number(args[0])); return 1 } },
]
function createOnlyMock(seed) {
  const values = new Map(seed ? [['target', structuredClone(seed)]] : [])
  const calls = []
  const decode = value => Buffer.isBuffer(value) ? value.toString('latin1') : String(value)
  const client = { async sendCommand(args) {
    const command = String(args[0]).toUpperCase()
    calls.push([command, args])
    if (command === 'EVAL') {
      if (values.has(decode(args[3]))) throw new Error('ERR target key already exists')
      const operation = String(args[4]).toLowerCase()
      const fixture = createOnlyCases.find(item => item.operation === operation)
      const state = operation === 'set' ? { type: 'string', value: decode(args[5]) }
        : operation === 'hset' ? { type: 'hash', value: new Map([[decode(args[5]), decode(args[6])]]) }
        : operation === 'lpush' ? { type: 'list', value: [decode(args[5])] }
        : operation === 'sadd' ? { type: 'set', value: new Set([decode(args[5])]) }
        : { type: 'zset', value: new Map([[decode(args[6]), Number(args[5])]]) }
      const result = fixture.apply(state, args.slice(5).map(decode))
      if (result instanceof Error) throw result
      values.set(decode(args[3]), state)
      return result
    }
    const fixture = createOnlyCases.find(item => item.operation.toUpperCase() === command)
    if (!fixture) throw new Error(command)
    let state = values.get(decode(args[1]))
    if (!state) {
      state = { type: '', value: undefined }
      values.set(decode(args[1]), state)
    }
    const result = fixture.apply(state, args.slice(2).map(decode))
    if (result instanceof Error) throw result
    state.type = state.type || fixture.seed('').type
    return result
  } }
  return { client, calls, values }
}

for (const fixture of createOnlyCases) test(`createOnly ${fixture.operation} rejects an existing key without changing it`, async () => {
  const driver = getRedisDataSource('redis').driver
  const mock = createOnlyMock(fixture.seed('old'))
  const before = structuredClone(mock.values.get('target'))
  await assert.rejects(driver.key(mock.client, { key: 'target', operation: fixture.operation, createOnly: true, ...fixture.input }), /已存在/)
  assert.deepEqual(mock.values.get('target'), before)
  assert.equal(mock.calls.length, 1)
  assert.equal(mock.calls[0][0], 'EVAL')
})

for (const fixture of createOnlyCases) test(`createOnly ${fixture.operation} atomically creates a missing key`, async () => {
  const driver = getRedisDataSource('redis').driver
  const mock = createOnlyMock()
  await driver.key(mock.client, { key: 'target', operation: fixture.operation, createOnly: true, ...fixture.input })
  assert.ok(mock.values.has('target'))
  assert.equal(mock.calls.length, 1)
  assert.equal(mock.calls[0][0], 'EVAL')
})

test('concurrent createOnly string writes allow exactly one winner', async () => {
  const driver = getRedisDataSource('redis').driver
  const mock = createOnlyMock()
  const results = await Promise.allSettled([
    driver.key(mock.client, { key: 'target', operation: 'set', createOnly: true, value: 'first' }),
    driver.key(mock.client, { key: 'target', operation: 'set', createOnly: true, value: 'second' }),
  ])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(results.filter(result => result.status === 'rejected').length, 1)
  assert.equal(['first', 'second'].includes(mock.values.get('target').value), true)
})

test('cluster routing keys follow stream command grammar and preserve binary keys', () => {
  assert.equal(routingKey(['XREAD', 'COUNT', '2', 'BLOCK', '0', 'STREAMS', 'events', '0', 'other', '0']), 'events')
  assert.equal(routingKey(['xread', 'block', '0', 'streams', 'events', '$']), 'events')
  assert.equal(routingKey(['XREADGROUP', 'GROUP', 'workers', 'consumer-1', 'COUNT', '2', 'STREAMS', 'events', '>']), 'events')
  assert.equal(routingKey(['XREADGROUP', 'GROUP', 'STREAMS', 'consumer-1', 'STREAMS', 'events', '>']), 'events')
  const binary = Buffer.from([0xff, 0x00, 0x73])
  assert.equal(routingKey(['XREAD', 'STREAMS', binary, '0']), binary)
  assert.equal(routingKey(['XREADGROUP', 'GROUP', 'g', 'c', 'STREAMS', binary, '>']), binary)
  for (const subcommand of ['CREATE', 'SETID', 'DESTROY', 'CREATECONSUMER', 'DELCONSUMER']) {
    assert.equal(routingKey(['XGROUP', subcommand, binary, 'group']), binary)
  }
  assert.equal(routingKey(['XGROUP', 'HELP']), undefined)
  assert.equal(routingKey(['XGROUP', 'UNKNOWN', 'events']), undefined)
  assert.equal(routingKey(['XREAD', 'COUNT', '2']), undefined)
  assert.equal(routingKey(['XREADGROUP', 'GROUP', 'g', 'c']), undefined)
  assert.equal(routingKey(['EVAL', 'script', '1', binary, 'arg']), binary)
  assert.equal(routingKey(['EVAL', 'script', '0']), undefined)
  assert.equal(routingKey(['MEMORY', 'USAGE', binary]), binary)
  assert.equal(routingKey(['GET', binary]), binary)
  assert.equal(routingKey(['SCAN', '0']), undefined)
})

test('key read reports string, list, hash ttl, stream, json, bitmap and leaves small zset scores as zset', async () => {
  const driver = getRedisDataSource('redis').driver
  const stringKey = redisMock(command => {
    if (command === 'TYPE') return 'string'
    if (command === 'TTL') return -1
    if (command === 'OBJECT') return 'raw'
    if (command === 'GET') return Buffer.from('hello')
    throw new Error(command)
  })
  const text = await driver.key(stringKey.client, { key: 'a', operation: 'read' })
  assert.equal(text.keyType, 'string')
  assert.equal(text.value.result.value, 'hello')
  assert.equal(stringKey.calls.some(call => call[0] === 'PFCOUNT'), false)

  const hll = redisMock(command => {
    if (command === 'TYPE') return 'string'
    if (command === 'TTL') return -1
    if (command === 'OBJECT') return 'raw'
    if (command === 'GET') return Buffer.concat([Buffer.from('HYLL'), Buffer.alloc(12)])
    if (command === 'GETRANGE') return Buffer.concat([Buffer.from('HYLL'), Buffer.alloc(12)])
    if (command === 'PFCOUNT') return 4
    throw new Error(command)
  })
  // TYPE=string 一律按原始字符串读，不按内容猜类型
  const plain = await driver.key(hll.client, { key: 'h', operation: 'read' })
  assert.equal(plain.keyType, 'string')
  assert.match(plain.value.result.value, /^HYLL/)
  assert.equal(hll.calls.some(call => call[0] === 'PFCOUNT'), false)
  // 显式进入 Bit 视图时才识别 HyperLogLog
  const log = await driver.key(hll.client, { key: 'h', operation: 'read', bits: true })
  assert.equal(log.keyType, 'hyperloglog')
  assert.equal(log.card.count, '4')

  const list = redisMock(command => {
    if (command === 'TYPE') return 'list'
    if (command === 'TTL') return -1
    if (command === 'LRANGE') return ['a', 'b']
    if (command === 'LLEN') return 2
    throw new Error(command)
  })
  const listed = await driver.key(list.client, { key: 'l', operation: 'read' })
  assert.equal(listed.keyType, 'list')
  assert.deepEqual(listed.rows.map(row => row.id), ['1', '2'])

  const hash = redisMock(command => {
    if (command === 'TYPE') return 'hash'
    if (command === 'TTL') return -1
    if (command === 'HSCAN') return ['0', ['field', 'value']]
    if (command === 'HTTL') throw new Error('ERR unknown command HTTL')
    throw new Error(command)
  })
  const hashed = await driver.key(hash.client, { key: 'h', operation: 'read' })
  assert.equal(hashed.rows[0].cells.ttl, '-1')
  const hashTtl = redisMock(command => {
    if (command === 'TYPE') return 'hash'
    if (command === 'TTL') return -1
    if (command === 'HSCAN') return ['0', ['field', 'value']]
    if (command === 'HTTL') return [9]
    throw new Error(command)
  })
  assert.equal((await driver.key(hashTtl.client, { key: 'h', operation: 'read' })).rows[0].cells.ttl, '9')

  const stream = redisMock((command, args) => {
    if (command === 'TYPE') return 'stream'
    if (command === 'TTL') return -1
    if (command === 'XRANGE') return args[2] === '-' ? [['8-1', ['user', 'a', 'ok', '1']]] : []
    throw new Error(command)
  })
  const streamed = await driver.key(stream.client, { key: 's', operation: 'read' })
  assert.equal(streamed.keyType, 'stream')
  assert.equal(streamed.rows[0].cells.fields, 'user=a\nok=1')
  assert.equal(streamed.cursor, '8-1')
  await driver.key(stream.client, { key: 's', operation: 'read', cursor: '8-1' })
  assert.equal(stream.calls.at(-1)[1][2], '(8-1')

  const json = redisMock(command => {
    if (command === 'TYPE') return 'ReJSON-RL'
    if (command === 'TTL') return -1
    if (command === 'JSON.GET') return '{"a":1}'
    throw new Error(command)
  })
  const document = await driver.key(json.client, { key: 'j', operation: 'read' })
  assert.equal(document.keyType, 'json')
  assert.equal(document.value.result.value, '{"a":1}')

  const zset = redisMock(command => {
    if (command === 'TYPE') return 'zset'
    if (command === 'TTL') return -1
    if (command === 'ZSCAN') return ['0', ['one', '1']]
    if (command === 'GEOPOS') return [['13.3', '38.1']]
    throw new Error(command)
  })
  const scored = await driver.key(zset.client, { key: 'z', operation: 'read' })
  assert.equal(scored.keyType, 'zset')
  assert.equal(scored.rows[0].cells.score, '1')

  const lon = 13.361389
  const lat = 38.115556
  const score = geohashScore(lon, lat)
  assert.ok(score >= 2 ** 32)
  const geo = redisMock(command => {
    if (command === 'TYPE') return 'zset'
    if (command === 'TTL') return -1
    if (command === 'ZSCAN') return ['0', ['palermo', String(score)]]
    if (command === 'GEOPOS') return [[String(lon), String(lat)]]
    throw new Error(command)
  })
  const place = await driver.key(geo.client, { key: 'g', operation: 'read' })
  assert.equal(place.keyType, 'geo')
  assert.equal(place.rows[0].cells.lon, String(lon))
  assert.equal(place.rows[0].cells.lat, String(lat))

  const bits = redisMock((command, args) => {
    if (command === 'TYPE') return 'string'
    if (command === 'TTL') return -1
    if (command === 'OBJECT') return 'raw'
    if (command === 'GETRANGE') return Buffer.from('x')
    if (command === 'STRLEN') return 1
    if (command === 'BITFIELD') return Array((args.length - 2) / 3).fill(0)
    throw new Error(command)
  })
  const bitmap = await driver.key(bits.client, { key: 'b', operation: 'read', bits: true })
  assert.equal(bitmap.keyType, 'bitmap')
  assert.equal(bitmap.rows.length, 8)
  assert.equal(bitmap.more, false)

  const bloom = redisMock(command => {
    if (command === 'TYPE') return 'MBbloom--'
    if (command === 'TTL') return -1
    if (command === 'BF.INFO') throw new Error('ERR unknown command `BF.INFO`')
    throw new Error(command)
  })
  await assert.rejects(driver.key(bloom.client, { key: 'bloom', operation: 'read' }), /unknown command/)
})

test('GEO detection validates every member on the current zset page', async () => {
  const driver = getRedisDataSource('redis').driver
  const lon = 13.361389
  const lat = 38.115556
  const score = geohashScore(lon, lat)
  const geoA = Buffer.from([0xff, 0x00, 0x41])
  const geoB = Buffer.from('place-b')
  const ordinary = Buffer.from('ordinary')
  const position = [String(lon), String(lat)]

  const readPage = async (pairs, positions, cursor = '0') => {
    const mock = redisMock((command, args) => {
      if (command === 'TYPE') return 'zset'
      if (command === 'TTL') return -1
      if (command === 'ZSCAN') return [cursor, pairs.flat()]
      if (command === 'GEOPOS') return args.slice(2).map(member => positions.get(member.toString('latin1')) ?? null)
      throw new Error(command)
    })
    return driver.key(mock.client, { key: 'places', operation: 'read' })
  }

  const geoFirst = await readPage([[geoA, String(score)], [ordinary, String(score)]], new Map([[geoA.toString('latin1'), position]]))
  assert.equal(geoFirst.keyType, 'zset')
  assert.equal(geoFirst.rows[0].cells.score, String(score))
  assert.equal(geoFirst.rows[1].cells.score, String(score))
  assert.equal(geoFirst.rows[1].cells.lon, undefined)

  const ordinaryFirst = await readPage([[ordinary, String(score)], [geoA, String(score)]], new Map([[geoA.toString('latin1'), position]]))
  assert.equal(ordinaryFirst.keyType, 'zset')

  const mismatched = await readPage([[geoA, String(score)], [geoB, String(score + 2)]], new Map([[geoA.toString('latin1'), position], [geoB.toString('latin1'), position]]))
  assert.equal(mismatched.keyType, 'zset')
  assert.equal(mismatched.rows[1].cells.score, String(score + 2))

  const pureGeo = await readPage([[geoA, String(score)], [geoB, String(score)]], new Map([[geoA.toString('latin1'), position], [geoB.toString('latin1'), position]]), '17')
  assert.equal(pureGeo.keyType, 'geo')
  assert.equal(pureGeo.cursor, '17')
  assert.equal(pureGeo.more, true)
  assert.deepEqual(pureGeo.rows.map(row => row.cells.member), [geoA.toString('latin1'), 'place-b'])
  assert.deepEqual(pureGeo.rows.map(row => row.cells.lon), [String(lon), String(lon)])

  const emptyMock = redisMock(command => command === 'TYPE' ? 'zset' : command === 'TTL' ? -1 : command === 'ZSCAN' ? ['0', []] : new Error('GEOPOS must not run for an empty page'))
  const empty = await driver.key(emptyMock.client, { key: 'places', operation: 'read' })
  assert.equal(empty.keyType, 'zset')
  assert.deepEqual(empty.rows, [])

  const pages = new Map([['0', [[geoA, String(score)]]], ['17', [[geoB, String(score)], [ordinary, '1']]]])
  const pagedMock = redisMock((command, args) => {
    if (command === 'TYPE') return 'zset'
    if (command === 'TTL') return -1
    if (command === 'ZSCAN') return [args[2] === '0' ? '17' : '0', pages.get(args[2]).flat()]
    if (command === 'GEOPOS') return args.slice(2).map(() => position)
    throw new Error(command)
  })
  const first = await driver.key(pagedMock.client, { key: 'places', operation: 'read' })
  const second = await driver.key(pagedMock.client, { key: 'places', operation: 'read', cursor: first.cursor })
  assert.equal(first.keyType, 'geo')
  assert.equal(second.keyType, 'zset')
  assert.equal(second.rows[1].cells.score, '1')
})

test('key writes rename, setbit and reject empty stream entries', async () => {
  const driver = getRedisDataSource('redis').driver
  const taken = redisMock(command => command === 'RENAMENX' ? 0 : new Error(command))
  await assert.rejects(driver.key(taken.client, { key: 'a', operation: 'rename', value: 'b' }), /已存在/)
  const renamed = redisMock(command => command === 'RENAMENX' ? 1 : new Error(command))
  assert.equal((await driver.key(renamed.client, { key: 'a', operation: 'rename', value: 'b' })).result.result.value, '1')
  const bit = redisMock(command => command === 'SETBIT' ? 0 : new Error(command))
  await driver.key(bit.client, { key: 'b', operation: 'setbit', offset: 3, value: '1' })
  assert.deepEqual(bit.calls[0][1].map(item => Buffer.isBuffer(item) ? item.toString('latin1') : item), ['SETBIT', 'b', '3', '1'])
  const stream = redisMock(() => new Error('should not send'))
  await assert.rejects(driver.key(stream.client, { key: 's', operation: 'xadd', entries: ['', 'v'] }), /参数无效/)
})

test('key writes send every value slot as bytes so non-ASCII text is not re-encoded', async () => {
  const driver = getRedisDataSource('redis').driver
  // 读路径用 cellText（latin1 字节串），UI 经 parseBytes 还原后原样回传；
  // 驱动必须按字节下发，否则 @redis/client 会按 UTF-8 再编码一次。
  const value = Buffer.from('中文值', 'utf8').toString('latin1')
  const mock = redisMock(command => command === 'HSET' ? 1 : command === 'TYPE' ? 'hash' : command === 'TTL' ? -1 : new Error(command))
  await driver.key(mock.client, { key: 'k', operation: 'hset', field: 'f', value })
  const hset = mock.calls.find(([command]) => command === 'HSET')
  assert.ok(hset, 'HSET must be sent')
  assert.ok(Buffer.isBuffer(hset[1][3]), 'value must reach the client as a Buffer')
  assert.equal(hset[1][3].toString('utf8'), '中文值')
  assert.equal(hset[1][3].length, Buffer.byteLength('中文值'), 'must not double-encode UTF-8')
})

test('binary and Chinese keys keep exact bytes through scan, read and rename', async () => {
  const driver = getRedisDataSource('redis').driver
  const binary = Buffer.from([0xac, 0xed, 0x00, 0x05, 0x6a, 0x61, 0x76, 0x61])
  const chinese = Buffer.from('中文订单', 'utf8')

  const scan = redisMock(command => command === 'SCAN' ? ['0', [binary, chinese]] : new Error(command))
  const page = await driver.scan(scan.client, {})
  assert.deepEqual(page.keys, [binary.toString('latin1'), chinese.toString('latin1')])

  const stringReply = command => {
    if (command === 'TYPE') return 'string'
    if (command === 'TTL') return -1
    if (command === 'OBJECT') return 'raw'
    if (command === 'GET') return 'v'
    return new Error(command)
  }
  const read = redisMock(stringReply)
  const detail = await driver.key(read.client, { key: page.keys[0], operation: 'read' })
  assert.equal(detail.keyType, 'string')
  const type = read.calls.find(call => call[0] === 'TYPE')
  assert.ok(Buffer.isBuffer(type[1][1]))
  assert.deepEqual(type[1][1], binary)

  // 中文 Key 走同一通道，不能被 latin1 截断
  const cnRead = redisMock(stringReply)
  await driver.key(cnRead.client, { key: page.keys[1], operation: 'read' })
  assert.deepEqual(cnRead.calls.find(call => call[0] === 'TYPE')[1][1], chinese)

  const rename = redisMock(command => command === 'RENAMENX' ? 1 : new Error(command))
  await driver.key(rename.client, { key: page.keys[0], operation: 'rename', value: page.keys[1] })
  assert.deepEqual(rename.calls[0][1].slice(1), [binary, chinese])
})

test('binary hash fields round-trip and HTTL receives the real field bytes', async () => {
  const driver = getRedisDataSource('redis').driver
  const field = Buffer.from([0x00, 0xff, 0x61])
  const client = redisMock(command => {
    if (command === 'TYPE') return 'hash'
    if (command === 'TTL') return -1
    if (command === 'HSCAN') return ['0', [field, Buffer.from('值')]]
    if (command === 'HTTL') return [10]
    return new Error(command)
  })
  const detail = await driver.key(client.client, { key: 'h', operation: 'read' })
  assert.equal(detail.rows[0].cells.field, field.toString('latin1'))
  assert.equal(detail.rows[0].cells.ttl, '10')
  assert.deepEqual(client.calls.find(call => call[0] === 'HTTL')[1][4], field)
})

function memberPageMock(type, count, cursor = '0') {
  const calls = []
  const client = { async sendCommand(args) {
    const command = String(args[0]).toUpperCase()
    calls.push(args)
    if (command === 'TYPE') return type
    if (command === 'TTL') return -1
    if (command === 'HSCAN' || command === 'SSCAN' || command === 'ZSCAN') {
      const values = Array.from({ length: type === 'hash' || type === 'zset' ? count * 2 : count }, (_, index) => `item-${Math.floor(index / (type === 'hash' || type === 'zset' ? 2 : 1))}`)
      return [cursor, values]
    }
    if (command === 'HTTL') return args.slice(4).map(() => 10)
    if (command === 'GEOPOS') return args.slice(2).map(() => null)
    throw new Error(command)
  } }
  return { client, calls }
}

test('Redis member SCAN pages have a 256-member hard cap and explicit incomplete continuation', async () => {
  const driver = getRedisDataSource('redis').driver
  for (const type of ['hash', 'set', 'zset']) for (const count of [120, 256, 257, 1200]) {
    const mock = memberPageMock(type, count, count > 100 ? '17' : '0')
    const page = await driver.key(mock.client, { key: 'members', operation: 'read' })
    assert.equal(page.rows.length, Math.min(count, 256), `${type} ${count}`)
    assert.equal(page.truncated === true, count > 256, `${type} ${count} truncation`)
    assert.equal(page.more, count > 100, `${type} ${count} continuation`)
    assert.equal(page.value.truncated, false, `${type} ${count} has no nested byte truncation`)
  }
  const terminal = memberPageMock('set', 1200)
  const terminalPage = await driver.key(terminal.client, { key: 'members', operation: 'read' })
  assert.equal(terminalPage.truncated, true)
  assert.equal(terminalPage.more, false, 'cursor 0 cannot continue and must not imply a repeatable next page')

  const mock = memberPageMock('set', 1200)
  const first = await driver.key(mock.client, { key: 'members', operation: 'read' })
  mock.client.sendCommand = async args => args[0] === 'TYPE' ? 'set' : args[0] === 'TTL' ? -1 : ['0', ['next']]
  const next = await driver.key(mock.client, { key: 'members', operation: 'read', cursor: first.cursor })
  assert.deepEqual(next.rows.map(row => row.cells.member), ['next'])
  assert.equal(next.truncated, undefined)
})

test('Redis Hash TTL enhancement chunks 256 fields within argument and byte budgets', async () => {
  const driver = getRedisDataSource('redis').driver
  const mock = memberPageMock('hash', 256)
  const page = await driver.key(mock.client, { key: 'h', operation: 'read' })
  const ttlCalls = mock.calls.filter(args => args[0] === 'HTTL')
  assert.equal(ttlCalls.length, 2)
  assert.deepEqual(ttlCalls.map(args => args.length - 4), [252, 4])
  assert.ok(ttlCalls.every(args => args.length <= 256))
  assert.ok(page.rows.every(row => row.cells.ttl === '10'))

  const oversized = memberPageMock('hash', 257)
  const clipped = await driver.key(oversized.client, { key: 'h', operation: 'read' })
  assert.equal(clipped.rows.length, 256)
  assert.equal(clipped.truncated, true)
  assert.ok(clipped.rows.every(row => row.cells.ttl === '10'))
})

test('Redis Hash TTL enhancement also splits pages at the 64 KiB command budget', async () => {
  const driver = getRedisDataSource('redis').driver
  const mock = redisMock((command, args) => {
    if (command === 'TYPE') return 'hash'
    if (command === 'TTL') return -1
    if (command === 'HSCAN') return ['0', Array.from({ length: 512 }, (_, index) => index % 2 ? 'value' : `field-${index}-${'x'.repeat(1000)}`)]
    if (command === 'HTTL') {
      assert.ok(args.length <= 256)
      assert.ok(args.reduce((sum, arg) => sum + arg.length, 0) <= 65536)
      return args.slice(4).map(() => 10)
    }
    throw new Error(command)
  })
  const page = await driver.key(mock.client, { key: 'h', operation: 'read' })
  const ttlCalls = mock.calls.filter(call => call[0] === 'HTTL').map(call => call[1])
  assert.ok(ttlCalls.length > 1)
  assert.equal(ttlCalls.reduce((sum, args) => sum + (args.length - 4), 0), 256)
  assert.ok(page.rows.every(row => row.cells.ttl === '10'))
})

test('Redis GEOPOS enhancement chunks members and keeps mixed GEO/ZSET pages intact', async () => {
  const driver = getRedisDataSource('redis').driver
  const lon = 13.361389, lat = 38.115556, score = String(geohashScore(lon, lat))
  const positions = new Map()
  const values = []
  for (let index = 0; index < 257; index++) {
    const name = `member-${index}`
    values.push(name, index !== 255 ? score : '1')
    if (index !== 255) positions.set(name, [String(lon), String(lat)])
  }
  const calls = []
  const client = { async sendCommand(args) {
    const command = String(args[0]).toUpperCase()
    calls.push(args)
    if (command === 'TYPE') return 'zset'
    if (command === 'TTL') return -1
    if (command === 'ZSCAN') return ['0', values]
    if (command === 'GEOPOS') {
      assert.ok(args.length <= 256)
      return args.slice(2).map(member => positions.get(String(member)) ?? null)
    }
    throw new Error(command)
  } }
  const mixed = await driver.key(client, { key: 'places', operation: 'read' })
  assert.equal(mixed.keyType, 'zset')
  assert.equal(mixed.rows.length, 256)
  assert.equal(mixed.truncated, true)
  assert.equal(mixed.rows[255].cells.score, '1')
  assert.equal(calls.filter(args => args[0] === 'GEOPOS').length, 2)

  values[255 * 2 + 1] = score
  positions.set('member-255', [String(lon), String(lat)])
  const pure = await driver.key(client, { key: 'places', operation: 'read' })
  assert.equal(pure.keyType, 'geo')
  assert.equal(pure.rows.length, 256)
  assert.ok(pure.rows.every(row => row.cells.lon === String(lon)))
})

test('Redis oversized members skip enhancement commands instead of exceeding the byte budget', async () => {
  const driver = getRedisDataSource('redis').driver
  for (const type of ['hash', 'zset']) {
    const member = 'm'.repeat(65536)
    const mock = redisMock(command => {
      if (command === 'TYPE') return type
      if (command === 'TTL') return -1
      if (command === 'HSCAN' || command === 'ZSCAN') return ['0', [member, type === 'hash' ? 'value' : '1']]
      throw new Error(`unexpected enhancement command: ${command}`)
    })
    const page = await driver.key(mock.client, { key: 'k', operation: 'read' })
    assert.equal(page.rows.length, 1)
    if (type === 'hash') assert.equal(page.rows[0].cells.ttl, '-1')
    else assert.equal(page.keyType, 'zset')
    assert.equal(mock.calls.some(call => call[0] === 'HTTL' || call[0] === 'GEOPOS'), false)
  }
})

test('Redis member pages propagate nested reply truncation to the outer page', async () => {
  const driver = getRedisDataSource('redis').driver
  const mock = redisMock(command => {
    if (command === 'TYPE') return 'hash'
    if (command === 'TTL') return -1
    if (command === 'HSCAN') return ['0', Array.from({ length: 512 }, (_, index) => index % 2 ? Buffer.alloc(8192, 97) : `f${index}`)]
    if (command === 'HTTL') return Array(256).fill(-1)
    throw new Error(command)
  })
  const page = await driver.key(mock.client, { key: 'large', operation: 'read' })
  assert.equal(page.value.truncated, true)
  assert.equal(page.truncated, true)
})

test('String editor UTF-8 encoding preserves Unicode and literal escape text', async()=>{
  const {encodeTextBytes}=await import('../src/shared/redis-bytes.ts')
  const provider=getRedisDataSource('redis')
  for(const value of ['中文','é','😀',String.raw`literal\x41`]) {
    let args
    await provider.driver.key({sendCommand:async input=>{args=input;return 'OK'}},{key:'k',operation:'set',value:encodeTextBytes(value)})
    assert.equal(args[2].toString('hex'),Buffer.from(value).toString('hex'))
  }
  await assert.rejects(provider.driver.key({sendCommand:async()=>{throw Error('must not send')}},{key:'k',operation:'set',value:'中文'}),/编码/)
})
