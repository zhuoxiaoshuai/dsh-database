import test, { describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseConfigDocuments,
  configFormatFromName,
  configCandidateDisplayMeta,
} from '../../../src/shared/config-import.ts'

const file = (sourceLabel, content, extra = {}) => ({ source: 'file', sourceLabel, content, ...extra })
const parse = (...documents) => parseConfigDocuments(documents)
const candidatesOf = (...documents) => parse(...documents).candidates

describe('config import parsing', () => {
  test('解析混合 YAML 样例，产出五类候选且不带密码', () => {
    const content = `spring:
  application:
    name: demo
  datasource:
    dynamic:
      datasource:
        orders:
          url: jdbc:mysql://mysql.example.test:3306/orders?useSSL=false&serverTimezone=UTC
          username: orders_app
          password: secret-mysql
        reports:
          url: jdbc:oracle:thin:@//oracle.example.test:1521/REPORTS
          username: report_reader
          password: secret-oracle
  redis:
    host: cache.example.test
    port: 6380
    database: 2
    password: secret-redis
  kafka:
    bootstrap-servers:
      - broker-a.example.test:9092
      - broker-b.example.test:9092
  cloud:
    nacos:
      config:
        server-addr: http://config.example.test:8848/nacos
        namespace: demo-ns
        username: nacos-user
        password: secret-nacos
`
    const result = parse(file('application-demo.yml', content))
    assert.equal(result.candidates.length, 5)
    assert.deepEqual(result.candidates.map(item => item.dialect), ['mysql', 'oracle', 'redis', 'kafka', 'nacos'])
    const mysql = result.candidates.find(item => item.dialect === 'mysql')
    assert.equal(mysql.name, 'orders')
    assert.deepEqual(mysql.fields, { name: 'orders', dialect: 'mysql', host: 'mysql.example.test', port: 3306, database: 'orders', username: 'orders_app' })
    assert.equal(mysql.evidence.keyPath, 'spring.datasource.dynamic.datasource.orders.url')
    const oracle = result.candidates.find(item => item.dialect === 'oracle')
    assert.equal(oracle.fields.oracleMode, 'service')
    assert.equal(oracle.fields.database, 'REPORTS')
    const redis = result.candidates.find(item => item.dialect === 'redis')
    assert.deepEqual(redis.fields, { name: 'demo-redis', dialect: 'redis', host: 'cache.example.test', port: 6380, database: '2', username: '', tls: false, redisMode: 'standalone' })
    const kafka = result.candidates.find(item => item.dialect === 'kafka')
    assert.deepEqual(kafka.fields.brokers, ['broker-a.example.test:9092', 'broker-b.example.test:9092'])
    const nacos = result.candidates.find(item => item.dialect === 'nacos')
    assert.deepEqual(nacos.fields, { name: 'demo-nacos', dialect: 'nacos', host: 'config.example.test', port: 8848, database: 'demo-ns', username: 'nacos-user', protocol: 'http', contextPath: '/nacos' })
    assert.equal(JSON.stringify(result.candidates).includes('secret'), false)
    assert.ok(result.candidates.every(item => item.issues.length === 0))
  })

  test('解析 JSON 嵌套配置并保留数组下标来源', () => {
    const result = parse(file('config.json', JSON.stringify({
      spring: {
        datasource: { url: 'jdbc:mysql://db.test:3306/app', username: 'app' },
        kafka: { 'bootstrap-servers': ['a.test:9092', 'b.test:9092'] },
      },
    })))
    assert.equal(result.candidates.length, 2)
    const kafka = result.candidates.find(item => item.dialect === 'kafka')
    assert.deepEqual(kafka.fields.brokers, ['a.test:9092', 'b.test:9092'])
    assert.equal(kafka.evidence.keyPath, 'spring.kafka.bootstrap-servers[0]')
  })

  test('properties 支持续行、重复键标记与旧式 Redis 前缀', () => {
    const content = [
      'spring.datasource.url=jdbc:mysql://db.test:3306/app\\',
      '?useSSL=false',
      'spring.datasource.username=app',
      'spring.redis.host=redis.test',
      'spring.redis.host=other.test',
    ].join('\n')
    const result = parse(file('application.properties', content))
    const mysql = result.candidates.find(item => item.dialect === 'mysql')
    const redis = result.candidates.find(item => item.dialect === 'redis')
    assert.equal(mysql.fields.host, 'db.test')
    assert.equal(mysql.issues.length, 0)
    assert.equal(redis.fields.host, 'redis.test')
    assert.ok(redis.issues.some(issue => issue.kind === 'duplicate-key'))
    assert.equal(redis.fields.database, '0')
  })

  test('文档内变量解析支持默认值并隔离跨文档常量', () => {
    const documents = [
      file('variables.yml', 'app:\n  db: appdb\n  host: shared.test\n'),
      file('app.yml', `spring:
  datasource:
    url: jdbc:mysql://\${app.host}:\${DB_PORT:3306}/\${app.db:fallback}
    username: app
`),
    ]
    const first = candidatesOf(...documents)
    const second = candidatesOf(...documents.reverse())
    assert.equal(first.length, 1)
    assert.ok(first[0].issues.some(issue => issue.kind === 'missing-placeholder'))
    assert.equal(JSON.stringify(first[0].issues[0]), JSON.stringify(second[0].issues[0]))
    assert.equal(first[0].fields.host, undefined)
    const local = candidatesOf(file('local.yml', 'host: db.test\nspring:\n  datasource:\n    url: jdbc:mysql://${host}:${PORT:3306}/${DB:orders}\n    username: app\n'))
    assert.equal(local[0].issues.length, 0)
    assert.deepEqual(local[0].fields, { name: 'orders', dialect: 'mysql', host: 'db.test', port: 3306, database: 'orders', username: 'app' })
  })

  test('变量循环与嵌套超过五层给出待补全原因', () => {
    const cycle = candidatesOf(file('cycle.yml', 'a: ${b}\nb: ${a}\nspring:\n  datasource:\n    url: jdbc:mysql://db.test:3306/${a}\n    username: u\n'))
    assert.ok(cycle[0].issues.some(issue => issue.kind === 'placeholder-cycle'))
    const chain = ['k1: ${k2}', 'k2: ${k3}', 'k3: ${k4}', 'k4: ${k5}', 'k5: ${k6}', 'k6: value'].join('\n')
    const depth = candidatesOf(file('depth.yml', `host: value\n${chain}\nspring:\n  datasource:\n    url: jdbc:mysql://db.test:3306/${'${k1}'}\n    username: u\n`))
    assert.ok(depth[0].issues.some(issue => issue.kind === 'placeholder-depth'))
    const defaultChain = candidatesOf(file('default.yml', 'spring:\n  datasource:\n    url: jdbc:mysql://${HOST:db.test}:3306/${DB:orders}\n    username: ${USER:app}\n'))
    assert.equal(defaultChain[0].issues.length, 0)
    assert.equal(defaultChain[0].fields.host, 'db.test')
  })

  test('Oracle 区分 service 与 SID，DESCRIPTION 标不支持', () => {
    const content = `spring:
  datasource:
    dynamic:
      datasource:
        svc:
          url: jdbc:oracle:thin:@//ora.test:1522/ORCLPDB
          username: s1
        sid:
          url: jdbc:oracle:thin:@ora.test:1521:ORCL
          username: s2
        tns:
          url: jdbc:oracle:thin:@(DESCRIPTION=(ADDRESS=(HOST=ora.test)(PORT=1521))(CONNECT_DATA=(SERVICE_NAME=x)))
          username: s3
`
    const result = parse(file('oracle.yml', content))
    const svc = result.candidates.find(item => item.name === 'svc')
    const sid = result.candidates.find(item => item.name === 'sid')
    const tns = result.candidates.find(item => item.name === 'tns')
    assert.equal(svc.fields.oracleMode, 'service')
    assert.equal(svc.fields.port, 1522)
    assert.equal(sid.fields.oracleMode, 'sid')
    assert.equal(sid.fields.database, 'ORCL')
    assert.ok(tns.issues.some(issue => issue.kind === 'unsupported'))
  })

  test('MySQL TLS 与未知参数不被降级', () => {
    const tls = candidatesOf(file('tls.yml', 'spring:\n  datasource:\n    url: jdbc:mysql://db.test:3306/app?sslMode=REQUIRED\n    username: app\n'))
    assert.ok(tls[0].issues.some(issue => issue.kind === 'unsupported' && /TLS/.test(issue.message)))
    const unknown = candidatesOf(file('param.yml', 'spring:\n  datasource:\n    url: jdbc:mysql://db.test:3306/app?allowMultiQueries=true\n    username: app\n'))
    assert.ok(unknown[0].issues.some(issue => issue.kind === 'unsupported'))
    const disabled = candidatesOf(file('ok.yml', 'spring:\n  datasource:\n    url: jdbc:mysql://db.test:3306/app?useSSL=false&sslMode=DISABLED&connectTimeout=3000\n    username: app\n'))
    assert.equal(disabled[0].issues.length, 0)
  })

  test('不支持的数据源只影响对应配置行', () => {
    const content = `spring:
  datasource:
    dynamic:
      datasource:
        mysql1:
          url: jdbc:mysql://db.test:3306/app
          username: app
        pg1:
          url: jdbc:postgresql://pg.test:5432/app
          username: app
`
    const result = parse(file('mixed.yml', content))
    assert.equal(result.candidates.length, 2)
    const mysql = result.candidates.find(item => item.dialect === 'mysql')
    const pg = result.candidates.find(item => item.typeLabel === 'PostgreSQL')
    assert.equal(mysql.issues.length, 0)
    assert.equal(pg.dialect, 'other')
    assert.ok(pg.issues.some(issue => issue.kind === 'unsupported' && /PostgreSQL/.test(issue.message)))
  })

  test('Redis URL 解析、TLS 冲突与哨兵集群不支持', () => {
    const url = candidatesOf(file('redis-url.yml', 'spring:\n  data:\n    redis:\n      url: rediss://user:secret@redis.test:6380/3\n'))
    assert.equal(url[0].issues.length, 0)
    assert.equal(url[0].fields.tls, true)
    assert.equal(url[0].fields.port, 6380)
    assert.equal(url[0].fields.database, '3')
    assert.equal(url[0].fields.username, 'user')
    assert.equal(JSON.stringify(url).includes('secret'), false)
    const conflict = candidatesOf(file('redis-conflict.yml', 'spring:\n  redis:\n    url: redis://redis.test:6379/0\n    host: other.test\n'))
    assert.ok(conflict[0].issues.some(issue => issue.kind === 'invalid' && /不一致/.test(issue.message)))
    const sentinel = candidatesOf(file('redis-sentinel.yml', 'spring:\n  redis:\n    sentinel:\n      master: mymaster\n      nodes: a:26379\n'))
    assert.ok(sentinel[0].issues.some(issue => issue.kind === 'unsupported' && /哨兵/.test(issue.message)))
    const cluster = candidatesOf(file('redis-cluster.yml', 'spring:\n  redis:\n    cluster:\n      nodes: a:6379\n'))
    assert.ok(cluster[0].issues.some(issue => issue.kind === 'unsupported'))
  })

  test('Kafka 校验 Broker 数量、认证限制与非法地址', () => {
    const tooMany = Array.from({ length: 17 }, (_, i) => `b${i}.test:9092`).join(',')
    const over = candidatesOf(file('kafka-over.yml', `spring:\n  kafka:\n    bootstrap-servers: ${tooMany}\n`))
    assert.ok(over[0].issues.some(issue => issue.kind === 'invalid' && /16/.test(issue.message)))
    const auth = candidatesOf(file('kafka-auth.yml', 'spring:\n  kafka:\n    bootstrap-servers: a.test:9092\n    properties:\n      security.protocol: SASL_PLAINTEXT\n'))
    assert.ok(auth[0].issues.some(issue => issue.kind === 'unsupported'))
    const plain = candidatesOf(file('kafka-plain.yml', 'spring:\n  kafka:\n    bootstrap-servers: a.test:9092\n    properties:\n      security.protocol: PLAINTEXT\n'))
    assert.equal(plain[0].issues.length, 0)
    const bad = candidatesOf(file('kafka-bad.properties', 'bootstrap.servers=a.test:9092,not-a-broker\n'))
    assert.ok(bad[0].issues.some(issue => issue.kind === 'invalid'))
  })

  test('Nacos 合并等价 config/discovery，不同 Namespace 分别出候选，多端点不支持', () => {
    const same = candidatesOf(file('nacos.yml', `spring:
  cloud:
    nacos:
      config:
        server-addr: nacos.test:8848
        namespace: ns-a
        username: nacos
      discovery:
        server-addr: nacos.test:8848
        namespace: ns-a
        username: nacos
`))
    assert.equal(same.length, 1)
    assert.equal(same[0].fields.database, 'ns-a')
    assert.equal(same[0].evidence.keyPath, 'spring.cloud.nacos.config.server-addr / spring.cloud.nacos.discovery.server-addr')
    const different = candidatesOf(file('nacos-diff.yml', `spring:
  cloud:
    nacos:
      config:
        server-addr: nacos.test:8848
        namespace: ns-a
      discovery:
        server-addr: nacos.test:8848
        namespace: ns-b
`))
    assert.equal(different.length, 2)
    assert.deepEqual(different.map(item => item.fields.database).sort(), ['ns-a', 'ns-b'])
    const baseMerge = candidatesOf(file('nacos-base.yml', `spring:
  cloud:
    nacos:
      server-addr: https://nacos.test:9443
      context-path: /custom
      config:
        namespace: ns-x
`))
    assert.equal(baseMerge.length, 1)
    assert.equal(baseMerge[0].fields.protocol, 'https')
    assert.equal(baseMerge[0].fields.port, 9443)
    assert.equal(baseMerge[0].fields.contextPath, '/custom')
    const multi = candidatesOf(file('nacos-multi.yml', 'spring:\n  cloud:\n    nacos:\n      config:\n        server-addr: a.test:8848,b.test:8848\n'))
    assert.ok(multi[0].issues.some(issue => issue.kind === 'unsupported' && /单端点/.test(issue.message)))
  })

  test('缺失必填字段与不支持类型产出可读展示信息', () => {
    const missing = candidatesOf(file('missing.yml', 'spring:\n  datasource:\n    url: jdbc:mysql://db.test:3306/app\n'))
    assert.ok(missing[0].issues.some(issue => issue.kind === 'missing-field' && /用户名/.test(issue.message)))
    assert.match(configCandidateDisplayMeta(missing[0]), /db\.test:3306/)
    const empty = parse(file('empty.yml', '   \n'))
    assert.equal(empty.candidates.length, 0)
    assert.equal(empty.skipped.reasons['no-content'], 1)
    assert.equal(empty.documentIssues.length, 1)
    const failed = parse(file('broken.yml', 'spring: [unclosed\n'))
    assert.equal(failed.candidates.length, 0)
    assert.equal(failed.skipped.reasons['parse-error'], 1)
    assert.match(failed.documentIssues[0].message, /YAML/)
  })

  test('格式推断优先扩展名与显式类型', () => {
    assert.equal(configFormatFromName('app.yml'), 'yaml')
    assert.equal(configFormatFromName('app.properties'), 'properties')
    assert.equal(configFormatFromName('app.json'), 'json')
    assert.equal(configFormatFromName('noext', 'yaml'), 'yaml')
    assert.equal(configFormatFromName('noext'), undefined)
    const doc = (sourceLabel, content, format) => ({ source: 'nacos', sourceLabel, content, format })
    const result = parse(doc('application', 'spring.datasource.url=jdbc:mysql://db.test:3306/app\nspring.datasource.username=app', 'properties'))
    assert.equal(result.candidates[0].fields.host, 'db.test')
  })

  test('候选项身份稳定且重复目标跨文件合并', () => {
    const yaml = 'spring:\n  datasource:\n    url: jdbc:mysql://db.test:3306/app\n    username: app\n'
    const result = parse(file('a.yml', yaml), file('b.yml', yaml))
    assert.equal(result.candidates.length, 1)
    assert.equal(result.candidates[0].evidence.sourceLabel, 'a.yml')
  })
})