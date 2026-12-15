import { mockHostModule } from './fixtures/source-module-host.ts'
import {mysqlRuntime} from '../src/host/data-sources/mysql/runtime.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createClientSourceRegistry } from '../src/shared/data-sources/registry.ts'
import { createKnowledgePolicyRegistry } from '../src/host/knowledge-policy-registry.ts'
import { createClientModuleRegistry } from '../src/client/data-sources/registry-core.ts'
import { createHostModuleRegistry } from '../src/host/data-sources/modules.ts'
import { createSourceAiRegistry, sourceAiModules } from '../src/host/data-sources/ai-modules.ts'

test('registries validate isolated source contracts; full workflow uses source-module UI acceptance', async () => {
  const ids = ['mock-source']
  const client = createClientSourceRegistry([{
    id: 'mock-source', displayName: 'Mock', connection: {
      validateConnectionTarget: database => { if (!database) throw new Error('target required') },
      connectionExtras: () => ({}), connectionFingerprintSuffix: () => ['mock'],
    },
  }], ids)
  const host = createHostModuleRegistry([{ ...mockHostModule, explorer: { id: 'mock-source', list: async () => ({ sourceId: 'mock-source', nodes: [{ ref: 'item:1', title: 'Item', kind: 'item', hasChildren: false }], complete: true }), read: mockHostModule.explorer.read }, knowledge: { id: 'mock-source', dispatch: (_store, connectionId, body) => ({ connectionId, text: body.text }) } }], ids)
  const modules = createClientModuleRegistry([{
    id: 'mock-source', descriptor: { id: 'mock-source' }, connection: { id: 'mock-source',createInput(){},showCredentials(){},fields:input=>input.database },
    workspace: { mode: 'standard', useBindings() { return {} } },
    history: { id: 'mock-source', renderText: record => record.text,
      resultEnvelope: (_record, payload) => ({ sourceId: 'mock-source', kind: 'document', status: 'succeeded', truncated: false, payload }),
      renderResult: envelope => envelope.payload.value },
  }], ids)
  const knowledgePolicy = createKnowledgePolicyRegistry([{ id: 'mock-source', analyze: text => ({ fingerprint: `mock:${text}`, operation: 'READ', risk: 'readonly', semantic: false }) }], ids)

  client.get('mock-source').connection.validateConnectionTarget('database')
  assert.equal(modules.get('mock-source').connection.fields({ database: 'database' }), 'database')
  const page = await host.get('mock-source').explorer.list({}, {})
  assert.equal((await host.get('mock-source').explorer.read({request: async () => ({value:1})}, { ref: page.nodes[0].ref })).value, 1)
  const history = modules.get('mock-source').history
  const envelope = history.resultEnvelope({}, { value: 1 })
  assert.equal(history.renderResult(envelope), 1)
  assert.deepEqual(host.get('mock-source').knowledge.dispatch({}, 'connection-1', { text: 'READ item' }), { connectionId: 'connection-1', text: 'READ item' })
  assert.equal(knowledgePolicy.get('mock-source').analyze('READ item').fingerprint, 'mock:READ item')
  for (const registry of [client, host, modules, knowledgePolicy]) assert.throws(() => registry.get('unknown'), /不支持/)
})

test('combined modules reject incomplete capabilities and unknown IDs', () => {
  const clientModule = { id: 'mysql', descriptor: { id: 'mysql' }, connection: { id: 'mysql',createInput(){},showCredentials(){},fields(){} }, workspace: { mode: 'standard', useBindings: () => ({}) },
    history: { id: 'mysql', renderText() {}, resultEnvelope() {}, renderResult() {} } }
  const client = createClientModuleRegistry([clientModule], ['mysql'])
  assert.equal(client.get('mysql'), clientModule)
  assert.throws(() => client.get('unknown'), /不支持/)
  assert.throws(() => createClientModuleRegistry([{ ...clientModule, workspace: undefined }], ['mysql']), /不完整/)
  assert.equal(createClientModuleRegistry([{ ...clientModule, history: undefined }], ['mysql']).get('mysql').history, undefined)
  assert.throws(() => createClientModuleRegistry([{ ...clientModule, history: {} }], ['mysql']), /不完整/)
  assert.throws(() => createClientModuleRegistry([{ ...clientModule, workspace: { mode: 'legacy-sql', render: () => null } }], ['mysql']), /不完整/)
  assert.throws(() => createClientModuleRegistry([{ ...clientModule, workspace: { mode: 'standard', useBindings: undefined } }], ['mysql']), /不完整/)
  assert.throws(() => createClientModuleRegistry([clientModule, clientModule], ['mysql']), /重复/)
  const hostModule = { id: 'mysql', runtime: mysqlRuntime, connection: { validate() {}, fingerprint() {}, normalizeStoredSettings() {} },
    explorer: { list() {}, read() {} }, knowledge: { dispatch() {} },
    execution: { mode: 'standard-text', prepareText() {}, normalizeContext() {}, authorize() {} } }
  assert.throws(()=>createClientModuleRegistry([{...clientModule,tree:{}}],['mysql']),/不完整/)
  assert.throws(()=>createHostModuleRegistry([{...hostModule,runtime:{id:'mysql'}}],['mysql']),/不完整/)
  const host = createHostModuleRegistry([hostModule], ['mysql'])
  assert.equal(host.get('mysql'), hostModule)
  assert.throws(() => host.get('unknown'), /不支持/)
  assert.equal(createHostModuleRegistry([{ ...hostModule, knowledge: undefined }], ['mysql']).get('mysql').knowledge, undefined)
  assert.throws(() => createHostModuleRegistry([{ ...hostModule, knowledge: {} }], ['mysql']), /不完整/)
  assert.throws(() => createHostModuleRegistry([{ ...hostModule, native: {} }], ['mysql']), /不完整/)
  const nativeExplorer = { ...hostModule.explorer, nativeActions: ['missing'] }
  assert.throws(() => createHostModuleRegistry([{ ...hostModule, explorer: nativeExplorer, native: () => ({}) }], ['mysql']), /不完整/)
  assert.throws(() => createHostModuleRegistry([{ ...hostModule, explorer: { ...nativeExplorer, nativeActions: ['catalog'] } }], ['mysql']), /不完整/)
  assert.throws(() => createHostModuleRegistry([{ ...hostModule, connection: { ...hostModule.connection, normalizeStoredSettings: undefined } }], ['mysql']), /不完整/)
  const standard = { ...hostModule, execution: { mode: 'standard-text', prepareText() {}, normalizeContext() {}, authorize() {} } }
  assert.equal(createHostModuleRegistry([standard], ['mysql']).get('mysql'), standard)
  for (const missing of ['prepareText', 'normalizeContext', 'authorize']) assert.throws(() => createHostModuleRegistry([{ ...standard, execution: { ...standard.execution, [missing]: undefined } }], ['mysql']), /不完整/)
  assert.throws(() => createHostModuleRegistry([{ ...standard, execution: { mode: 'legacy-adapter' } }], ['mysql']), /不完整/)
  assert.throws(() => createHostModuleRegistry([standard, standard], ['mysql']), /重复/)
})

test('AI tool registration is separate from standalone source execution', () => {
  assert.deepEqual(sourceAiModules.ids(), ['mysql', 'oceanbase-mysql', 'oracle', 'oceanbase-oracle', 'sqlite', 'sqlserver', 'postgresql', 'redis', 'kafka', 'nacos'])
  assert.equal(sourceAiModules.get('mysql').register, sourceAiModules.get('oracle').register)
  assert.equal(sourceAiModules.get('mysql').key, 'sql')
  assert.throws(() => createSourceAiRegistry([]), /不完整/)
  assert.throws(() => createSourceAiRegistry([sourceAiModules.get('mysql')]), /不完整/)
  const mysql = sourceAiModules.get('mysql')
  assert.throws(() => createSourceAiRegistry([...sourceAiModules.ids().map(id => sourceAiModules.get(id)), mysql]), /不完整|重复/)
  assert.throws(() => createSourceAiRegistry(sourceAiModules.ids().map(id => id === 'mysql'
    ? { ...sourceAiModules.get(id), register: undefined } : sourceAiModules.get(id))), /不完整/)
  assert.throws(() => createSourceAiRegistry(sourceAiModules.ids().map(id => id === 'mysql'
    ? { ...sourceAiModules.get(id), key: 'redis' } : sourceAiModules.get(id))), /工具组与方言不匹配/)
})
