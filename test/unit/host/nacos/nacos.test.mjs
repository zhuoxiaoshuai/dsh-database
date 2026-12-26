import test from 'node:test'
import assert from 'node:assert/strict'
import { validateNacosConfigFormat as validate, diagnoseNacosConfigFormat as diagnose } from '../../../../src/shared/nacos-config-format.mjs'
import { NacosService } from '../../../../src/host/nacos-service.ts'
import { NACOS_CONFIG_TYPES, normalizeNacosConfigType, resolveNacosConfigType, nacosConfigValidationNote } from '../../../../src/shared/nacos-config-types.mjs'
import { createHash } from 'node:crypto'
import { parse as parseYaml } from 'yaml'
import { formatNacosConfigText } from '../../../../src/shared/nacos-config-text.mjs'
import { discoverDatasources, extractDatasourceEntries, inferAlias, parseJdbcUrl, resolvePlaceholders } from '../../../../src/host/data-sources/nacos/datasource-discovery.mjs'
import { NamingService } from '../../../../src/host/data-sources/nacos/naming-service.mjs'
import { protectedConfig, applyPublicEdits, aiProjection } from '../../../../src/host/data-sources/nacos/config-protection.mjs'
import { ConfigurationService } from '../../../../src/host/data-sources/nacos/configuration-service.mjs'

// ---- nacos-config-format.test.mjs ----
{
test('JSON and YAML validate syntax without exposing content in diagnostics',()=>{
  for(const [type,content] of [['json','{"port":80}'],['json','[1,true,null]'],['yaml','a: &a 1\nb: *a\n'],['yaml','a: 1\n---\na: 2']])assert.doesNotThrow(()=>validate(content,type))
  for(const [type,content] of [['json','{"password":"secret",}'],['json','{"port":1,"port":2}'],['json',''],['yaml','password: [secret'],['yaml','a: 1\na: 2']])assert.throws(()=>validate(content,type),e=>/格式错误.*行.*列/.test(e.message)&&!e.message.includes('secret'))
})
test('Properties accepts Java escapes, continuations, empty and repeated keys but rejects malformed Unicode',()=>{
  for(const content of ['','flag','x=','x=1\nx=2','# \\uINVALID\nx=1','path=C:\\folder','a\\ b=value','x=\\u4e2d','x=one\\\n  two','x=\\\\uNOTUNICODE'])assert.doesNotThrow(()=>validate(content,'properties'))
  for(const content of ['x=\\u12','x=\\u12GG','x=\\u123','# comment\\\nnext=\\uGGGG','x=\\\rnext=\\uGGGG','x=one\\\n  \\uNOPE'])assert.throws(()=>validate(content,'properties'),/Properties 格式错误/)
  assert.doesNotThrow(()=>validate('not structured at all','text'))
})
test('Host validates both preview and execution while deletion does not validate old malformed content',async()=>{
  const service=new NacosService(),connection={id:'c',generation:'g',name:'n',dialect:'nacos',environment:'sit',live:true}
  const base={namespaceId:'',group:'G',dataId:'a.json',expectedMd5:'m',kind:'update',type:'json',content:'{"secret":'}
  let writes=0
  const send=async action=>{if(action==='nacos-config')return {content:'{malformed',type:'json',md5:'m'};writes++;return {saved:true}}
  for(const action of ['nacos-preview','nacos-write'])await assert.rejects(service.request({ owner: 'owner', connection, action, input: base, actor: 'user' }, send, ()=>{}),/JSON 格式错误/)
  assert.equal(writes,0)
  const change={...base,kind:'delete'},preview=await service.request({ owner: 'owner', connection, action: 'nacos-preview', input: change, actor: 'user' }, send, ()=>{})
  await service.request({ owner: 'owner', connection, action: 'nacos-write', input: {...change,previewToken:preview.previewToken}, actor: 'user' }, send, ()=>{})
  assert.equal(writes,1)
})

test('structured diagnostics locate multiple errors without leaking source, including CRLF and continuations',()=>{
  const source='{\r\n  "secret": 1,\r\n  "secret": 2,\r\n  "nested": {"a":1,"a":2}\r\n}'
  const issues=diagnose(source,'json')
  assert.equal(issues.length,2)
  assert.deepEqual([issues[0].line,issues[0].column,issues[0].from],[3,3,source.indexOf('"secret": 2')])
  assert.equal(issues[1].line,4)
  assert.equal(JSON.stringify(issues).includes('secret'),false)
  assert.equal(diagnose('a: 1\na: 2\nb: 1\nb: 2','yaml').filter(i=>i.code==='DUPLICATE_KEY').length,2)
  const props=diagnose('x=one\\\r\n  \\uNOPE','properties')
  assert.deepEqual([props[0].line,props[0].column],[2,3])
  assert.equal(diagnose('a: 1\n'.repeat(500),'yaml').length,100)
})

test('YAML config requires mappings in every document while preserving nested lists, anchors and multiple documents',()=>{
  for(const content of ['222\nkkk\nkkk kkk\n\n333','', '# comment','null','- item','a: 1\n---\njust text']){
    assert.equal(diagnose(content,'yaml')[0].code,'CONFIG_ROOT')
    assert.throws(()=>validate(content,'yaml'),/顶层键值对象/)
  }
  for(const content of ['{}','items:\n  - one\n  - two','a: &a 1\nb: *a','a: 1\n---\nb: 2'])assert.doesNotThrow(()=>validate(content,'yaml'))
  assert.deepEqual(diagnose('arbitrary content','text'),[])
})

test('Host blocks scalar YAML at both preview and write for human and AI',async()=>{
  const service=new NacosService(),connection={id:'c',generation:'g',name:'n',dialect:'nacos',environment:'sit',live:true}
  const input={namespaceId:'',group:'G',dataId:'bad.yaml',kind:'create',content:'222\nkkk',type:'yaml'}
  let writes=0
  const send=async action=>{if(action==='nacos-config')throw Object.assign(new Error('missing'),{category:'not-found'});writes++;return {}}
  for(const actor of ['user','ai'])for(const action of ['nacos-preview','nacos-write'])await assert.rejects(service.request({ owner: 'owner', connection, action, input, actor }, send, ()=>{}),/顶层键值对象/)
  assert.equal(writes,0)
})

test('six format definitions normalize aliases and preserve explicit remote/unknown types',()=>{
  assert.deepEqual(NACOS_CONFIG_TYPES.map(item=>item.type),['yaml','json','properties','xml','html','text'])
  assert.equal(normalizeNacosConfigType('YML'),'yaml')
  assert.equal(resolveNacosConfigType('text','app.xml'),'text')
  assert.equal(resolveNacosConfigType(undefined,'app.HTML'),'html')
  assert.equal(resolveNacosConfigType('customType','app.yaml'),'customType')
  assert.match(nacosConfigValidationNote('customType'),/未校验/)
  assert.match(nacosConfigValidationNote('text'),/不进行格式校验/)
})

test('XML validates one root, tags, attributes and entities while allowing namespace, CDATA and inert DOCTYPE',()=>{
  for(const content of ['<?xml version="1.0"?><root xmlns:n="urn:test"><n:item a="1"><![CDATA[a < b]]></n:item><!--ok--></root>','<!DOCTYPE root SYSTEM "https://invalid.example/unfetched"><root/>','<root value="&amp;&#65;&#x42;"/>'])assert.deepEqual(diagnose(content,'xml'),[])
  for(const content of ['','plain','<a/><b/>','<a><b></a>','<a x=bad/>','<a x="1" x="2"/>','<a>&missing;</a>','<a>&#0;</a>','<a x="&#xD800;"/>','<!-- <!ENTITY fake "secret"> --><root>&fake;</root>','<unbound:a/>','<a xmlns:xml="invalid"/>','<a xmlns:x="urn:same" xmlns:y="urn:same" x:p="1" y:p="2"/>'])assert.ok(diagnose(content,'xml').length,content)
  const issues=diagnose('<root>\r\n<a x="secret" x="secret"/>\r\n</root>','xml')
  assert.equal(issues[0].line,2);assert.equal(JSON.stringify(issues).includes('secret'),false)
})

test('HTML validates document and fragments with void elements and optional closing tags',()=>{
  for(const content of ['<!DOCTYPE html><html><head><title>test</title></head><body><input disabled><br><p>one<p>two</body></html>','<ul><li>one<li>two</ul>','<div title="&amp;">ok</div>','plain HTML text'])assert.deepEqual(diagnose(content,'html'),[])
  for(const content of ['<div a="1" a="2">text</div>','<div a="secret','<!-- unclosed','<p>&nonexistent;</p>'])assert.ok(diagnose(content,'html').length,content)
})

test('Properties invalid Unicode is checked even when the file ends in a continuation',()=>{
  for(const ending of ['\n','\r\n','\r'])assert.throws(()=>validate('x=\\uBAD\\'+ending,'properties'),/Unicode/)
  assert.doesNotThrow(()=>validate('x=valid\\\n','properties'))
})
}

// ---- nacos-config-text-format.test.mjs ----
{
const hash = text => createHash('sha256').update(text, 'utf8').digest('hex')
const textOf = result => {
  assert.equal(result.ok, true, result.reason)
  return result.text
}
const trimmedLines = text => text.split('\n').map(line => line.trim()).filter(Boolean)
const compact = text => text.replace(/\s+/g, '')
const expectRefused = (content, type) => {
  const before = hash(content)
  const result = formatNacosConfigText(content, type)
  assert.equal(result.ok, false)
  assert.equal(result.text, null)
  assert.equal(hash(content), before)
  return result
}

test('should keep key order, number literals and escapes when JSON is formatted', () => {
  const source = '{"z":1.50,"a":1e3,"nested":{"b":"\\u4e2d","a":[1,2]},"s":"a\\tb"}'
  const result = formatNacosConfigText(source, 'json')
  const formatted = textOf(result)
  assert.equal(formatted, '{\n  "z": 1.50,\n  "a": 1e3,\n  "nested": {\n    "b": "\\u4e2d",\n    "a": [\n      1,\n      2\n    ]\n  },\n  "s": "a\\tb"\n}\n')
  assert.ok(formatted.indexOf('"z"') < formatted.indexOf('"a"'))
  assert.deepEqual(JSON.parse(formatted), JSON.parse(source))
  assert.equal(textOf(formatNacosConfigText(formatted, 'json')), formatted)
})

test('should refuse malformed JSON without touching the original text', () => {
  for (const source of ['{"a":', '{"a":1,}', '{"a":1,"a":2}', '']) {
    const result = expectRefused(source, 'json')
    assert.match(result.reason, /格式错误|重复/)
    assert.ok(result.issues.length > 0)
  }
})

test('should keep comments, anchors and block scalar whitespace when YAML indentation is normalized', () => {
  const source = [
    'service:',
    '    name: demo',
    '    port: 80',
    '    # 保留注释',
    '    tags:',
    '        - a',
    '        - b',
    '    text: |',
    '        line one   ',
    '        line two',
    '    anchor: &base',
    '        retries: 3',
    '    alias: *base',
    '',
  ].join('\n')
  const result = formatNacosConfigText(source, 'yaml')
  const formatted = textOf(result)
  assert.equal(formatted, [
    'service:',
    '  name: demo',
    '  port: 80',
    '  # 保留注释',
    '  tags:',
    '    - a',
    '    - b',
    '  text: |',
    '      line one   ',
    '      line two',
    '  anchor: &base',
    '    retries: 3',
    '  alias: *base',
    '',
  ].join('\n'))
  assert.ok(formatted.includes('# 保留注释'))
  assert.ok(formatted.includes('&base') && formatted.includes('*base'))
  assert.ok(formatted.includes('line one   '), '块标量内容里的行尾空格属于值，必须保留')
  assert.deepEqual(parseYaml(formatted), parseYaml(source))
  assert.deepEqual(trimmedLines(formatted), trimmedLines(source))
  assert.equal(textOf(formatNacosConfigText(formatted, 'yaml')), formatted)
})

test('should shift block scalar content together with its parent key so the value is unchanged', () => {
  const source = 'a:\n b: |\n  x\n'
  const formatted = textOf(formatNacosConfigText(source, 'yaml'))
  assert.deepEqual(parseYaml(formatted), parseYaml(source))
  assert.equal(parseYaml(formatted).a.b, 'x\n')
})

test('should leave indentation inside multi-line quoted scalars untouched', () => {
  const source = 'a: "one\n   two"\nb: 2\n'
  const formatted = textOf(formatNacosConfigText(source, 'yaml'))
  assert.ok(formatted.includes('a: "one\n   two"'))
  assert.deepEqual(parseYaml(formatted), parseYaml(source))
})

test('should refuse malformed YAML without touching the original text', () => {
  for (const source of ['a: [1,', 'a: 1\na: 2', '- item\n', '']) {
    const result = expectRefused(source, 'yaml')
    assert.ok(result.reason.length > 0)
  }
})

test('should normalize whitespace in Properties while preserving comments, escapes and continuations', () => {
  const source = '# 端口\r\nport = 8080\r\npath = C:\\folder\r\na\\ b: value\r\nx=one\\\r\n  two\r\n'
  const formatted = textOf(formatNacosConfigText(source, 'properties'))
  // 续行的行首空白在 Java Properties 中本就被忽略，去掉后值不变；分隔符保持原样（不把 : 改 =）。
  assert.equal(formatted, '# 端口\nport=8080\npath=C:\\folder\na\\ b:value\nx=one\\\ntwo\n')
  assert.equal(compact(formatted), compact(source))
  assert.equal(textOf(formatNacosConfigText(formatted, 'properties')), formatted)
})

test('should preserve trailing and escaped whitespace that belongs to Properties values', () => {
  const source = [
    'plain=value   ',
    'tab=value\t',
    'form=value\f',
    'escaped=value\\ ',
    'escapedTab=value\\\t',
    'colon : value   ',
    'continuation=one\\',
    '  two   ',
    '',
  ].join('\n')
  const formatted = textOf(formatNacosConfigText(source, 'properties'))
  assert.equal(formatted, [
    'plain=value   ',
    'tab=value\t',
    'form=value\f',
    'escaped=value\\ ',
    'escapedTab=value\\\t',
    'colon:value   ',
    'continuation=one\\',
    'two   ',
    '',
  ].join('\n'))
  assert.equal(textOf(formatNacosConfigText(formatted, 'properties')), formatted)
})

test('should refuse malformed Unicode escapes in Properties without touching the original text', () => {
  for (const source of ['x=\\u12GG', 'x=one\\\n  \\uNOPE']) expectRefused(source, 'properties')
})

test('should reindent element-only XML and keep comments, CDATA and attributes verbatim', () => {
  const source = '<root a="1"><!-- keep --><item/><item><name>n</name></item><data><![CDATA[a < b]]></data></root>'
  const formatted = textOf(formatNacosConfigText(source, 'xml'))
  assert.equal(formatted, [
    '<root a="1">',
    '  <!-- keep -->',
    '  <item/>',
    '  <item>',
    '    <name>n</name>',
    '  </item>',
    '  <data>',
    '    <![CDATA[a < b]]>',
    '  </data>',
    '</root>',
    '',
  ].join('\n'))
  assert.equal(compact(formatted), compact(source))
  assert.equal(textOf(formatNacosConfigText(formatted, 'xml')), formatted)
})

test('should keep text nodes verbatim for mixed XML and refuse broken markup', () => {
  const source = '<root><p>中文 内容</p><list><item>x <b>y</b> z</item></list></root>'
  const formatted = textOf(formatNacosConfigText(source, 'xml'))
  assert.equal(formatted, '<root>\n  <p>中文 内容</p>\n  <list>\n    <item>x <b>y</b> z</item>\n  </list>\n</root>\n')
  assert.equal(compact(formatted), compact(source))
  expectRefused('<root><item></root>', 'xml')
})

test('should refuse HTML and text formatting instead of risking render changes', () => {
  assert.match(expectRefused('<div> a </div>', 'html').reason, /HTML/)
  assert.match(expectRefused('plain text', 'text').reason, /纯文本/)
  assert.match(expectRefused('a=1', 'custom-format').reason, /未校验/)
})
}

// ---- nacos-datasource-discovery.test.mjs ----
{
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
  assert.deepEqual(first, { engine: 'oracle', host: 'db.example.com', port: 1521, database: 'ORCLPDB1', oracleMode: 'service' })
  assert.deepEqual(second, { engine: 'oracle', host: 'db.example.com', port: 1521, database: 'ORCLPDB1', oracleMode: 'service' })
  assert.deepEqual(third, { engine: 'oracle', host: 'db.example.com', port: 1521, database: 'ORCL', oracleMode: 'sid' })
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

test('should read only requested data-ids without listing the group', async () => {
  const documents = new Map([
    ['app.properties', 'spring.datasource.url=jdbc:mysql://10.0.0.8:3306/shop\nspring.datasource.username=app\nspring.datasource.password=secret'],
    ['other.properties', 'spring.datasource.url=jdbc:mysql://10.0.0.9:3306/other'],
  ])
  let listCalls = 0
  const configs = {
    list: async () => { listCalls += 1; return { items: [...documents.keys()].map(dataId => ({ dataId })), total: documents.size, pageNo: 1 } },
    read: async ({ dataId }) => ({ content: documents.get(dataId) }),
  }

  const result = await discoverDatasources({ configs, namespaceId: 'public', group: 'DEFAULT_GROUP', dataIds: ['app.properties'] })

  assert.equal(listCalls, 0)
  assert.equal(result.scanned, 1)
  assert.equal(result.sources.length, 1)
  assert.equal(result.sources[0].database, 'shop')
  assert.equal(result.sources[0].password, 'secret')
})

test('should reject invalid or excessive requested data-ids before reading', async () => {
  const configs = {
    list: async () => { throw new Error('should not list') },
    read: async () => { throw new Error('should not read') },
  }
  await assert.rejects(discoverDatasources({ configs, namespaceId: '', group: 'G', dataIds: [''] }), /Data ID 无效/)
  await assert.rejects(discoverDatasources({ configs, namespaceId: '', group: 'G', dataIds: Array.from({ length: 201 }, (_, index) => `app-${index}`) }), /200/)
})

test('should carry oracle mode into discovered sources', async () => {
  const documents = new Map([
    ['sid.properties', 'spring.datasource.url=jdbc:oracle:thin:@db.example.com:1521:ORCL\nspring.datasource.username=scott'],
  ])
  const configs = {
    list: async () => ({ items: [{ dataId: 'sid.properties' }], total: 1, pageNo: 1 }),
    read: async ({ dataId }) => ({ content: documents.get(dataId) }),
  }

  const result = await discoverDatasources({ configs, namespaceId: '', group: 'DEFAULT_GROUP' })

  assert.equal(result.sources[0].oracleMode, 'sid')
})
}
