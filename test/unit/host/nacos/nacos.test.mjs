import { defineTool } from '@deepseek-ai/dsh-tools'
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerNacosAiTools } from '../../../../src/host/data-sources/nacos/ai-tools.ts'
import { NamingService } from '../../../../src/host/data-sources/nacos/naming-service.mjs'
import { protectedConfig, applyPublicEdits, aiProjection } from '../../../../src/host/data-sources/nacos/config-protection.mjs'
import { NacosService } from '../../../../src/host/nacos-service.ts'
import { ConfigurationService } from '../../../../src/host/data-sources/nacos/configuration-service.mjs'

function fixture(connections = []) {
  const tools = new Map()
  const calls = []
  const service = {
    list: () => connections,

    sourceNative: async ({ connectionId: id, generation, action }) => {
      calls.push({ id, generation, action })
      return { id, generation, action }
    },
  }
  registerNacosAiTools({ defineTool, tools: { register(tool) { tools.set(tool.name, tool) } } }, service, {}, id => id === 'owner')
  const execution = { agent: { session: { id: 'owner' } }, callId: 'c', rootCallId: 'r', signal: new AbortController().signal }
  return { tools, calls, execution }
}

function fakeClient(reply = 'ok') {
  const calls = []
  return {
    calls,
    request(path, options) { calls.push({ path, options }); return Promise.resolve(typeof reply === 'function' ? reply(path, options) : reply) },
  }
}

const offline = { namespaceId: 'dev', group: 'DEFAULT_GROUP', serviceName: 'order-service', ip: '10.0.0.8', port: 8080, clusterName: 'DEFAULT', ephemeral: true, enabled: false }

test('nacos write tools refuse a readOnly connection without dispatching', async () => {
  const state = fixture([{ id: 'n1', dialect: 'nacos', generation: 'g1', live: true, name: 'one', environment: 'sit', readOnly: true }])
  await assert.rejects(
    state.tools.get('nacos_config_write').execute({ action: 'publish', namespaceId: '', group: 'G', dataId: 'app.yaml',
      kind: 'update', previewToken: 'token', expectedMd5: 'md5', edits: [{ oldText: 'a', newText: 'b' }] }, state.execution),
    /只读锁/,
  )
  assert.equal(state.calls.length, 0)
})

test('nacos merged tools keep optional handles and per-action required fields', () => {
  const { tools } = fixture()
  const namespaces = tools.get('nacos_namespaces').parameters
  assert.equal(namespaces.required, undefined)
  assert.match(namespaces.properties.connectionId.description, /唯一已登录/)
  assert.match(namespaces.properties.generation.description, /省略则用当前/)
  const config = tools.get('nacos_config').parameters
  assert.deepEqual(config.required, ['action', 'namespaceId'])
  assert.deepEqual(config.properties.action.enum, ['search', 'get', 'history', 'listeners'])
  const write = tools.get('nacos_config_write').parameters
  assert.deepEqual(write.required, ['action', 'namespaceId', 'group', 'dataId'])
  assert.deepEqual(write.properties.type.enum, ['yaml', 'json', 'properties', 'xml', 'html', 'text'])
  assert.ok(write.properties.previewToken)
  assert.ok(write.properties.expectedMd5)
  const services = tools.get('nacos_services').parameters
  assert.deepEqual(services.required, ['action', 'namespaceId'])
  assert.deepEqual(services.properties.action.enum, ['search', 'detail'])
})

test('nacos tools bind the only live connection and return a Nacos list otherwise', async () => {
  const none = fixture()
  const missing = JSON.parse(await none.tools.get('nacos_namespaces').execute({}, none.execution))
  assert.equal(missing.ok, false)
  assert.match(missing.error, /Nacos/)
  assert.doesNotMatch(missing.error, /Kafka/)
  assert.match(missing.help, /nacos_status/)
  assert.deepEqual(missing.connections, [])
  assert.equal(none.calls.length, 0)

  const only = fixture([
    { id: 'n1', dialect: 'nacos', generation: 'g1', live: true, name: 'one' },
    { id: 'sql1', dialect: 'mysql', generation: 'gs', live: true, name: 'sql' },
  ])
  const listed = JSON.parse(await only.tools.get('nacos_status').execute({}, only.execution))
  assert.match(listed.help, /可省略/)
  assert.equal(listed.next[0].tool, 'nacos_namespaces')
  assert.equal(listed.connections.length, 1)
  const omitted = JSON.parse(await only.tools.get('nacos_namespaces').execute({}, only.execution))
  assert.deepEqual(omitted, { id: 'n1', generation: 'g1', action: 'nacos-namespaces' })
  assert.equal(only.calls.length, 1)

  const stale = JSON.parse(await only.tools.get('nacos_namespaces').execute({ connectionId: 'n1', generation: 'old' }, only.execution))
  assert.equal(stale.ok, false)
  assert.equal(stale.connections.find(item => item.connectionId === 'n1').generation, 'g1')
  assert.match(stale.help, /nacos_status/)
  assert.equal(only.calls.length, 1)

  const foreign = JSON.parse(await only.tools.get('nacos_namespaces').execute({ connectionId: 'sql1', generation: 'gs' }, only.execution))
  assert.equal(foreign.ok, false)
  assert.match(foreign.error, /Nacos/)
  assert.equal(foreign.connections.some(item => item.connectionId === 'sql1'), false)
  assert.equal(only.calls.length, 1)

  const many = fixture([
    { id: 'n1', dialect: 'nacos', generation: 'g1', live: true, name: 'one' },
    { id: 'n2', dialect: 'nacos', generation: 'g2', live: true, name: 'two' },
  ])
  const ambiguous = JSON.parse(await many.tools.get('nacos_namespaces').execute({}, many.execution))
  assert.equal(ambiguous.ok, false)
  assert.deepEqual(ambiguous.connections.map(item => item.connectionId), ['n1', 'n2'])
  assert.match(ambiguous.help, /nacos_status/)
  assert.equal(many.calls.length, 0)
})

test('offline toggles enabled through the v1 instance endpoint', async () => {
  const client = fakeClient()
  const result = await new NamingService(client).write(offline)
  assert.equal(client.calls.length, 1)
  const [call] = client.calls
  assert.equal(call.path, '/v1/ns/instance')
  assert.equal(call.options.method, 'PUT')
  assert.equal(call.options.text, true)
  assert.equal(call.options.query.serviceName, 'DEFAULT_GROUP@@order-service')
  assert.equal(call.options.query.groupName, 'DEFAULT_GROUP')
  assert.equal(call.options.query.namespaceId, 'dev')
  assert.equal(call.options.query.enabled, false)
  assert.equal(call.options.query.ephemeral, true)
  assert.equal(call.options.query.port, 8080)
  assert.deepEqual(result, { serviceName: 'order-service', group: 'DEFAULT_GROUP', clusterName: 'DEFAULT', ip: '10.0.0.8', port: 8080, enabled: false })
})

test('online restores the same instance without dropping ephemeral', async () => {
  const client = fakeClient('ok')
  await new NamingService(client).write({ ...offline, enabled: true, ephemeral: false })
  assert.equal(client.calls[0].options.query.enabled, true)
  assert.equal(client.calls[0].options.query.ephemeral, false)
})

test('a non-ok receipt is a conflict, not a success', async () => {
  await assert.rejects(() => new NamingService(fakeClient('')).write(offline), /刷新实例列表核对/)
  await assert.rejects(() => new NamingService(fakeClient('false')).write(offline), { code: 'conflict' })
})

test('missing or invalid targets never reach Nacos', async () => {
  const client = fakeClient()
  const service = new NamingService(client)
  await assert.rejects(() => service.write({ ...offline, serviceName: '' }), { code: 'invalid' })
  await assert.rejects(() => service.write({ ...offline, ip: '' }), { code: 'invalid' })
  await assert.rejects(() => service.write({ ...offline, port: 70000 }), { code: 'invalid' })
  await assert.rejects(() => service.write({ ...offline, port: '8080' }), { code: 'invalid' })
  await assert.rejects(() => service.write({ ...offline, enabled: 'false' }), { code: 'invalid' })
  assert.equal(client.calls.length, 0)
})

test('XML model view protects direct, indirect, encoded, CDATA and comment credentials while exact public edits preserve bytes', () => {
  const sources = [
    '<config><password>keep-private</password><port>80</port></config>',
    '<config><property name="pass&#119;ord" value="keep-private"/><port>80</port></config>',
    '<config><entry key="token">keep-private</entry><port>80</port></config>',
    '<config><value><![CDATA[Bearer keep-private]]></value><port>80</port></config>',
    '<config><value>&#66;earer keep-private</value><port>80</port></config>',
    '<config><!--password: keep-private--><port>80</port></config>',
  ]
  for (const source of sources) {
    const model = protectedConfig(source, 'xml'); assert.equal(model.safe, true); assert.equal(model.text.includes('keep-private'), false)
    assert.equal(applyPublicEdits(source, 'xml', [{ oldText: '80', newText: '81' }]), source.replace('80', '81'))
    assert.throws(() => applyPublicEdits(source, 'xml', [{ oldText: 'keep-private', newText: 'changed' }]), /人工编辑/)
    assert.throws(() => applyPublicEdits(source, 'xml', [{ oldText: '<port>80</port>', newText: '<token>80</token>' }]), /人工编辑/)
    assert.equal(JSON.stringify(aiProjection({ content: source, type: 'xml' })).includes('keep-private'), false)
  }
})

test('HTML model views protect attributes, indirect names, entity encoding, comments and opaque script/template source', () => {
  const sources = [
    '<input name="password" value="keep-private"><p>80</p>',
    '<meta name="to&#107;en" content="keep-private"><p>80</p>',
    '<div password="keep-private"></div><p>80</p>',
    '<div title="&#66;earer keep-private"></div><p>80</p>',
    '<!-- token: keep-private --><p>80</p>',
    '<script>keep-private</script><p>80</p>',
    '<style>/* keep-private */</style><p>80</p>',
    '<button onclick="keep-private">go</button><p>80</p>',
    '<p>{{ keep-private }}</p><p>80</p>',
    '<template><span>keep-private</span></template><p>80</p>',
    '<iframe srcdoc="keep-private"></iframe><p>80</p>',
    '<div data-config="{&quot;password&quot;:&quot;keep-private&quot;}"></div><p>80</p>',
    '<!DOCTYPE html><html><head><meta name="token" content="keep-private"></head><body><p>80</p></body></html>',
  ]
  for (const source of sources) {
    const view = protectedConfig(source, 'html'); assert.equal(view.safe, true, source); assert.equal(view.text.includes('keep-private'), false, source)
    assert.equal(applyPublicEdits(source, 'html', [{ oldText: '80', newText: '81' }]), source.replace('80', '81'))
    assert.throws(() => applyPublicEdits(source, 'html', [{ oldText: 'keep-private', newText: 'changed' }]), /人工编辑/)
  }
})

test('malformed, DTD/entity and ambiguously repaired markup fail closed, while legal optional endings remain editable', () => {
  for (const [type, source] of [['xml', '<!DOCTYPE root [<!ENTITY a "keep-private">]><root>&a;</root>'], ['xml', '<root>&unknown;</root>'], ['html', '<table>keep-private<tr><td>80</td></tr></table>'], ['html', '<div><span>80'], ['html', '<div password="keep-private" password="other">80</div>']]) {
    assert.equal(protectedConfig(source, type).safe, false, source)
    assert.throws(() => applyPublicEdits(source, type, [{ oldText: '80', newText: '81' }]), /人工编辑/)
    assert.equal(JSON.stringify(aiProjection({ type, content: source })).includes('keep-private'), false)
  }
  const optional = '<ul><li>80<li>90</ul>'
  assert.equal(applyPublicEdits(optional, 'html', [{ oldText: '80', newText: '81' }]), optional.replace('80', '81'))
})

test('Host XML/HTML SIT preview and write redact secrets and preserve originals; UAT/PVT and credential/opaque creates rejected', async () => {
  for (const type of ['xml', 'html']) {
    const service = new NacosService(), connection = { id: 'c', generation: 'g', name: 'n', dialect: 'nacos', environment: 'sit', live: true }
    let content = type === 'xml' ? '<root><password>keep-private</password><port>80</port></root>' : '<input name="password" value="keep-private"><p>80</p>'
    let writes = 0
    const send = async (action, input) => {
      if (action === 'nacos-config') return { content, type, md5: 'm' }
      assert.equal(input.content, content.replace('80', '81')); content = input.content; writes++; return { saved: true }
    }
    const change = { namespaceId: '', group: 'G', dataId: 'app.' + type, kind: 'update', type, expectedMd5: 'm', edits: [{ oldText: '80', newText: '81' }] }
    const preview = await service.request({ owner: 'owner', connection, action: 'nacos-preview', input: change, actor: 'ai' }, send, () => {})
    assert.equal(JSON.stringify(preview).includes('keep-private'), false)
    await service.request({ owner: 'owner', connection, action: 'nacos-write', input: { ...change, previewToken: preview.previewToken }, actor: 'ai' }, send, () => {})
    assert.equal(writes, 1); assert.ok(content.includes('keep-private'))
    for (const environment of ['uat', 'pvt']) await assert.rejects(service.request({ owner: 'owner', connection: { ...connection, environment }, action: 'nacos-preview', input: change, actor: 'ai' }, send, () => {}), /SIT/)
    const absent = async () => { throw Object.assign(new Error('missing'), { category: 'not-found' }) }
    const creation = { ...change, kind: 'create', content }
    await assert.rejects(service.request({ owner: 'owner', connection, action: 'nacos-preview', input: creation, actor: 'ai' }, absent, () => {}), /敏感凭据/)
    if (type === 'html') await assert.rejects(service.request({ owner: 'owner', connection, action: 'nacos-preview', input: { ...creation, content: '<script>ordinary code</script>' }, actor: 'ai' }, absent, () => {}), /敏感凭据/)
    const safeCreate = { ...creation, content: type === 'xml' ? '<root port="80"/>' : '<p>80</p>' }
    assert.ok((await service.request({ owner: 'owner', connection, action: 'nacos-preview', input: safeCreate, actor: 'ai' }, absent, () => {})).previewToken)
  }
})

test('configuration and history retain server types, otherwise infer all six supported extensions', async () => {
  const service = new ConfigurationService({ request: async () => ({ content: 'test', md5: 'm', type: 'text' }) })
  const target = { namespaceId: '', group: 'G', dataId: 'app.xml' }
  assert.equal((await service.read('nacos-config', target)).type, 'text')
  service.client.request = async () => ({ content: 'test', md5: 'm' })
  assert.equal((await service.read('nacos-history', { ...target, historyId: '1' })).type, 'xml')
  assert.equal((await service.read('nacos-config', { ...target, dataId: 'app.html' })).type, 'html')
})
