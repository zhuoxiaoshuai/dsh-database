import { defineTool } from '@deepseek-ai/dsh-tools'
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerNacosAiTools } from '../src/host/data-sources/nacos/ai-tools.ts'

function fixture(connections = []) {
  const tools = new Map()
  const calls = []
  const service = {
    list: () => connections,

    sourceNative: async ({connectionId:id,generation,action}) => {
      calls.push({ id, generation, action })
      return { id, generation, action }
    },
  }
  registerNacosAiTools({ defineTool, tools: { register(tool) { tools.set(tool.name, tool) } } }, service, {}, id => id === 'owner')
  const execution = { agent: { session: { id: 'owner' } }, callId: 'c', rootCallId: 'r', signal: new AbortController().signal }
  return { tools, calls, execution }
}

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
