import test from 'node:test'
import assert from 'node:assert/strict'
import { discoverDatasources, extractDatasourceEntries, inferAlias, parseJdbcUrl, resolvePlaceholders } from '../../../../src/host/data-sources/nacos/datasource-discovery.mjs'

test('should parse MySQL JDBC URLs when host, port and database are present', () => {
  // Arrange
  const simple = 'jdbc:mysql://127.0.0.1:3307/shop?useSSL=false'
  const multiHost = 'jdbc:mysql://db1:3307,db2:3308/shop'
  const defaultPort = 'jdbc:mysql://mysql.internal/shop'
  const withoutDatabase = 'jdbc:mysql://localhost:3306'

  // Act
  const first = parseJdbcUrl(simple)
  const second = parseJdbcUrl(multiHost)
  const third = parseJdbcUrl(defaultPort)
  const fourth = parseJdbcUrl(withoutDatabase)

  // Assert
  assert.deepEqual(first, { engine: 'mysql', host: '127.0.0.1', port: 3307, database: 'shop' })
  assert.deepEqual(second, { engine: 'mysql', host: 'db1', port: 3307, database: 'shop' })
  assert.deepEqual(third, { engine: 'mysql', host: 'mysql.internal', port: 3306, database: 'shop' })
  assert.deepEqual(fourth, { engine: 'mysql', host: 'localhost', port: 3306, database: '' })
})

test('should parse Oracle service and SID JDBC URLs when both forms are valid', () => {
  // Arrange
  const service = 'jdbc:oracle:thin:@//db.example.com:1521/ORCLPDB1'
  const serviceWithoutPort = 'jdbc:oracle:thin:@//db.example.com/ORCLPDB1'
  const sid = 'jdbc:oracle:thin:@db.example.com:1521:ORCL'

  // Act
  const first = parseJdbcUrl(service)
  const second = parseJdbcUrl(serviceWithoutPort)
  const third = parseJdbcUrl(sid)

  // Assert
  assert.deepEqual(first, { engine: 'oracle', host: 'db.example.com', port: 1521, database: 'ORCLPDB1' })
  assert.deepEqual(second, { engine: 'oracle', host: 'db.example.com', port: 1521, database: 'ORCLPDB1' })
  assert.deepEqual(third, { engine: 'oracle', host: 'db.example.com', port: 1521, database: 'ORCL' })
})

test('should return undefined when the JDBC URL is unsupported or malformed', () => {
  // Arrange
  const urls = [
    'jdbc:postgresql://db.example.com:5432/shop',
    'jdbc:mysql://',
    'jdbc:oracle:thin:@(DESCRIPTION=(ADDRESS=(HOST=db)))',
    'https://db.example.com',
    '',
  ]

  // Act & Assert
  for (const url of urls) assert.equal(parseJdbcUrl(url), undefined, url)
})

test('should extract datasource entries from multi-document YAML when passwords exist', () => {
  // Arrange
  const text = [
    'spring:',
    '  datasource:',
    '    url: jdbc:mysql://${db.host}:3306/shop',
    '    username: app_user',
    '    password: topsecret',
    '---',
    'custom:',
    '  datasource:',
    '    jdbc-url: jdbc:oracle:thin:@db.example.com:1521:ORCL',
    '    username: scott',
  ].join('\n')

  // Act
  const entries = extractDatasourceEntries(text)

  // Assert
  assert.equal(entries.length, 2)
  assert.deepEqual(entries[0], { key: 'spring.datasource.url', url: 'jdbc:mysql://${db.host}:3306/shop', username: 'app_user', password: 'topsecret' })
  assert.deepEqual(entries[1], { key: 'custom.datasource.jdbc-url', url: 'jdbc:oracle:thin:@db.example.com:1521:ORCL', username: 'scott' })
})

test('should extract datasource entries from properties and ignore unrelated url keys', () => {
  // Arrange
  const text = [
    '# comment',
    'spring.datasource.url=jdbc:mysql://10.0.0.8:3306/shop',
    'spring.datasource.username=app',
    'spring.datasource.password=pa55word',
    'spring.datasource.hikari.jdbc-url=jdbc:mysql://10.0.0.9:3306/report',
    'other.url=jdbc:mysql://ignored:3306/other',
  ].join('\n')

  // Act
  const entries = extractDatasourceEntries(text)

  // Assert
  assert.deepEqual(entries.map(item => item.key), ['spring.datasource.url', 'spring.datasource.hikari.jdbc-url'])
  assert.deepEqual(entries.map(item => item.url), ['jdbc:mysql://10.0.0.8:3306/shop', 'jdbc:mysql://10.0.0.9:3306/report'])
  assert.equal(entries[0].username, 'app')
  assert.equal(entries[0].password, 'pa55word')
  // 不同前缀的密码不能错配给 hikari 条目。
  assert.equal(entries[1].password, undefined)
})

test('should resolve placeholders when values and defaults are available', () => {
  // Arrange
  const fields = new Map([['db.host', '10.0.0.8'], ['db.port', '3307']])

  // Act
  const direct = resolvePlaceholders('jdbc:mysql://${db.host}:${db.port}/shop', fields)
  const withDefault = resolvePlaceholders('jdbc:mysql://${db.host}:${missing.port:3306}/shop', fields)

  // Assert
  assert.deepEqual(direct, { ok: true, value: 'jdbc:mysql://10.0.0.8:3307/shop', keys: ['db.host', 'db.port'] })
  assert.deepEqual(withDefault, { ok: true, value: 'jdbc:mysql://10.0.0.8:3306/shop', keys: ['db.host'] })
})

test('should fail placeholder resolution when the target is missing or nested too deeply', () => {
  // Arrange
  const missing = new Map()
  const nested = new Map([
    ['a', '${b}'], ['b', '${c}'], ['c', '${d}'], ['d', '${e}'], ['e', '${f}'], ['f', 'value'],
  ])
  const acceptable = new Map([
    ['a', '${b}'], ['b', '${c}'], ['c', '${d}'], ['d', '${e}'], ['e', 'value'],
  ])

  // Act
  const absent = resolvePlaceholders('jdbc:mysql://${db.host}:3306/shop', missing)
  const tooDeep = resolvePlaceholders('${a}', nested)
  const atLimit = resolvePlaceholders('${a}', acceptable)

  // Assert
  assert.deepEqual(absent, { ok: false, reason: 'missing' })
  assert.deepEqual(tooDeep, { ok: false, reason: 'depth' })
  assert.deepEqual(atLimit, { ok: true, value: 'value', keys: ['a', 'b', 'c', 'd', 'e'] })
})

test('should infer alias from the last meaningful placeholder host segment', () => {
  // Arrange
  const aliased = 'jdbc:mysql://${db.shop.host}:3306/shop'
  const genericOnly = 'jdbc:mysql://${db.host}:3306/shop'
  const literalHost = 'jdbc:mysql://10.0.0.8:3306/shop'
  const oracle = 'jdbc:oracle:thin:@//${orders.host}:1521/ORCL'

  // Act & Assert
  assert.equal(inferAlias(aliased), 'shop')
  assert.equal(inferAlias(genericOnly), undefined)
  assert.equal(inferAlias(literalHost), undefined)
  assert.equal(inferAlias(oracle), 'orders')
})

test('should discover datasources with resolved passwords when configs use placeholders', async () => {
  // Arrange
  const documents = new Map([
    ['app.yaml', ['spring:', '  datasource:', '    url: jdbc:mysql://${db.host}:3306/shop', '    username: ${db.user}', '    password: ${db.pass}'].join('\n')],
    ['constants.properties', ['db.host=10.0.0.8', 'db.user=app', 'db.pass=topsecret'].join('\n')],
    ['bad.properties', 'spring.datasource.url=jdbc:mysql://${missing.host}:3306/broken'],
    ['oracle.properties', ['spring.datasource.url=jdbc:oracle:thin:@//db.example.com:1521/ORCL', 'spring.datasource.password=s3cret'].join('\n')],
  ])
  const configs = {
    list: async () => ({ items: [...documents.keys()].map(dataId => ({ dataId })), total: documents.size, pageNo: 1 }),
    read: async ({ dataId }) => ({ content: documents.get(dataId) }),
  }

  // Act
  const result = await discoverDatasources({ configs, namespaceId: 'public', group: 'DEFAULT_GROUP' })

  // Assert
  assert.equal(result.scanned, 4)
  assert.equal(result.truncated, false)
  assert.equal(result.sources.length, 2)
  assert.equal(result.skipped.count, 1)
  assert.equal(result.skipped.reasons['placeholder-missing'], 1)
  const mysql = result.sources.find(source => source.engine === 'mysql')
  const oracle = result.sources.find(source => source.engine === 'oracle')
  assert.equal(mysql.host, '10.0.0.8')
  assert.equal(mysql.port, 3306)
  assert.equal(mysql.database, 'shop')
  assert.equal(mysql.username, 'app')
  assert.equal(mysql.password, 'topsecret')
  assert.equal(mysql.id.length, 14)
  // 密码占位符的 key 不进证据，证据只描述连接目标来自哪里。
  assert.deepEqual(mysql.evidence, { dataId: 'app.yaml', key: 'spring.datasource.url', placeholders: ['db.host', 'db.user'] })
  assert.equal(oracle.host, 'db.example.com')
  assert.equal(oracle.database, 'ORCL')
  assert.equal(oracle.password, 's3cret')
})

test('should keep the source without password when the password placeholder is missing', async () => {
  // Arrange
  const documents = new Map([
    ['app.properties', ['spring.datasource.url=jdbc:mysql://10.0.0.8:3306/shop', 'spring.datasource.password=${vault.pass}'].join('\n')],
  ])
  const configs = {
    list: async () => ({ items: [{ dataId: 'app.properties' }], total: 1, pageNo: 1 }),
    read: async ({ dataId }) => ({ content: documents.get(dataId) }),
  }

  // Act
  const result = await discoverDatasources({ configs, namespaceId: 'public', group: 'DEFAULT_GROUP' })

  // Assert
  assert.equal(result.sources.length, 1)
  assert.equal(result.sources[0].host, '10.0.0.8')
  assert.equal('password' in result.sources[0], false)
})

test('should fill the password from a later duplicate when the first hit has none', async () => {
  // Arrange
  const documents = new Map([
    ['target.properties', 'spring.datasource.url=jdbc:mysql://10.0.0.8:3306/shop'],
    ['creds.properties', ['spring.datasource.url=jdbc:mysql://10.0.0.8:3306/shop', 'spring.datasource.password=late'].join('\n')],
  ])
  const configs = {
    list: async () => ({ items: [...documents.keys()].map(dataId => ({ dataId })), total: documents.size, pageNo: 1 }),
    read: async ({ dataId }) => ({ content: documents.get(dataId) }),
  }

  // Act
  const result = await discoverDatasources({ configs, namespaceId: 'public', group: 'DEFAULT_GROUP' })

  // Assert
  assert.equal(result.sources.length, 1)
  assert.equal(result.sources[0].password, 'late')
  assert.equal(result.sources[0].evidence.dataId, 'target.properties')
})

test('should stop at 200 data-ids and mark the result truncated when more configs exist', async () => {
  // Arrange
  const total = 250
  const configs = {
    list: async ({ pageNo, pageSize }) => ({
      items: Array.from({ length: Math.max(0, Math.min(pageSize, total - (pageNo - 1) * pageSize)) }, (_, index) => ({ dataId: `config-${(pageNo - 1) * pageSize + index}` })),
      total,
      pageNo,
    }),
    read: async () => ({ content: 'app.name=demo' }),
  }

  // Act
  const result = await discoverDatasources({ configs, namespaceId: '', group: 'DEFAULT_GROUP' })

  // Assert
  assert.equal(result.scanned, 200)
  assert.equal(result.truncated, true)
  assert.deepEqual(result.sources, [])
})
