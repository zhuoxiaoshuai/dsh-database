import test from 'node:test'
import assert from 'node:assert/strict'
import { applyPluginAssistantMemoryContext } from '../../../src/chat-kit/host/index.ts'

test('memory context registers a required runtime context between working directory and harness source', () => {
  const definitions = []
  const labels = []
  const ctx = {
    systemPrompt: { context(definition) { definitions.push(definition); return () => {} } },
    effect(callback, label) { labels.push(label); return callback() },
  }

  applyPluginAssistantMemoryContext(ctx, { namespace: 'database' })

  assert.equal(definitions.length, 1)
  assert.deepEqual(labels, ['database-memory-context: register memory context'])
  const definition = definitions[0]
  assert.equal(definition.name, 'database-assistant-memory')
  assert.equal(definition.order, 150)
  assert.equal(definition.required, true, 'persona 关闭 runtime context 时必须靠 required 保住记忆注入')
  assert.equal(definition.interpolate, false)
  assert.equal(typeof definition.text, 'function')
  assert.equal(definition.text(), '')
})

test('memory context reads systemPrompt through ctx.get and releases the returned registration', () => {
  const definitions = []
  const disposers = []
  let released = false
  const services = new Map([['systemPrompt', { context(definition) { definitions.push(definition); return () => { released = true } } }]])
  const ctx = {
    get: name => services.get(name),
    effect(callback) {
      const dispose = callback()
      disposers.push(dispose)
      return dispose
    },
  }

  applyPluginAssistantMemoryContext(ctx, { namespace: 'api-workbench', contextName: 'custom-memory', order: 180, required: false })

  assert.equal(definitions.length, 1)
  assert.equal(definitions[0].name, 'custom-memory')
  assert.equal(definitions[0].order, 180)
  assert.equal(definitions[0].required, false)
  assert.equal(disposers.length, 1)
  assert.equal(typeof disposers[0], 'function')
  disposers[0]()
  assert.equal(released, true)
})