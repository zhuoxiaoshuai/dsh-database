import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createPluginChatSession, hidePluginChatPresetFromRoster, pluginChatDirectory } from '../../../src/chat-kit/host/index.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { withEnv } from '../../support/with-env.mjs'

/** 数据库助手的 chat-kit 接入参数（与 src/index.ts 的 installPluginChat 配置一致）。 */
const DATABASE_CHAT_PRESET = 'database-chat'

function databaseChatDir(env = process.env, moduleUrl = import.meta.url) {
  return pluginChatDirectory('database', env, moduleUrl)
}

function createDatabaseChatSession(options = {}) {
  return createPluginChatSession({
    presetId: DATABASE_CHAT_PRESET,
    directory: () => databaseChatDir(options.env, options.moduleUrl),
    assistant: '数据库助手',
  }, options)
}

function hideDatabaseChatPresetFromRoster(service) {
  return hidePluginChatPresetFromRoster(service, DATABASE_CHAT_PRESET)
}

test('databaseChatDir resolves under DSH_HOME instead of process.cwd()', t => {
  const directory = temporaryDirectory(t, 'chat-dir-')
  withEnv(t, { DSH_HOME: directory })

  assert.equal(databaseChatDir(), join(directory, 'database-chat'))
})

test('createDatabaseChatSession without host side services returns 503 and never creates a plain session', async t => {
  const directory = temporaryDirectory(t, 'chat-no-side-')
  withEnv(t, { DSH_HOME: directory })
  const reported = []

  const result = await createDatabaseChatSession({ onError: message => reported.push(message) })

  assert.deepEqual(result, { status: 503, body: { error: '当前宿主版本不支持插件内嵌会话。' } })
  assert.match(reported[0] ?? '', /宿主缺少 side 会话创建服务/)
})

test('createDatabaseChatSession creates a side session with the database-chat preset', async t => {
  const directory = temporaryDirectory(t, 'chat-side-')
  withEnv(t, { DSH_HOME: directory })
  let created
  let selection = { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'low' }

  const result = await createDatabaseChatSession({
    newSessionId: () => 'session-side-1',
    side: {
      agents: {
        async create(options) {
          created = options
          return { agent: { id: options.sessionId } }
        },
      },
      agentPresets: {
        async resolve(id) { return { id } },
        async mount() {},
      },
      agentDefaultModel: {
        currentSelection: () => selection,
      },
    },
  })

  assert.deepEqual(result, { status: 200, body: { sessionId: 'session-side-1' } })
  assert.equal(created.sessionId, 'session-side-1')
  assert.deepEqual(created.meta, {
    cwd: join(directory, 'database-chat'),
    origin: 'side',
    agentPreset: DATABASE_CHAT_PRESET,
  })
  assert.equal(typeof created.setup, 'function')
  selection = { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' }
  assert.equal(created.agentOptions.provider, 'deepseek')
  assert.equal(created.agentOptions.model, 'deepseek-reasoner')
  assert.equal(created.agentOptions.reasoningEffort, 'high')
})

test('createDatabaseChatSession treats incomplete side services as unsupported (503)', async t => {
  const directory = temporaryDirectory(t, 'chat-partial-side-')
  withEnv(t, { DSH_HOME: directory })
  const reported = []

  const result = await createDatabaseChatSession({
    onError: message => reported.push(message),
    side: {
      agents: { async create() { return { agent: { id: 'should-not-create' } } } },
    },
  })

  assert.equal(result.status, 503)
  assert.equal(result.body.error, '当前宿主版本不支持插件内嵌会话。')
  assert.equal(reported.length, 1)
})

test('createDatabaseChatSession hides host failure details behind a generic 503 without falling back', async t => {
  const directory = temporaryDirectory(t, 'chat-side-fail-')
  withEnv(t, { DSH_HOME: directory })
  const reported = []

  const result = await createDatabaseChatSession({
    onError: message => reported.push(message),
    side: {
      agents: { async create() { throw new Error('preset database-chat is not installed: /secret/path') } },
      agentPresets: { async resolve(id) { return { id } }, async mount() {} },
      agentDefaultModel: { currentSelection: () => ({}) },
    },
  })

  assert.equal(result.status, 503)
  assert.equal(result.body.error, '创建数据库助手会话失败，请稍后重试。')
  assert.equal(result.body.error.includes('secret'), false)
  assert.match(reported[0] ?? '', /side 会话创建失败：preset database-chat is not installed/)
})

test('createDatabaseChatSession rejects a side result without a usable sessionId', async t => {
  const directory = temporaryDirectory(t, 'chat-side-no-id-')
  withEnv(t, { DSH_HOME: directory })
  const reported = []

  const result = await createDatabaseChatSession({
    onError: message => reported.push(message),
    side: {
      agents: { async create() { return { agent: { id: '' } } } },
      agentPresets: { async resolve(id) { return { id } }, async mount() {} },
      agentDefaultModel: { currentSelection: () => ({}) },
    },
  })

  assert.equal(result.status, 503)
  assert.equal(result.body.error.includes('sessionId'), false)
  assert.match(reported[0] ?? '', /sessionId/)
})

test('hideDatabaseChatPresetFromRoster hides only database-chat from list and restores on dispose', async () => {
  const rows = [{ id: 'chat' }, { id: DATABASE_CHAT_PRESET }, { id: 'coder' }]
  const listed = []
  const service = {
    async list() {
      listed.push(this === service)
      return rows
    },
    async resolve(id) { return { id } },
  }
  const originalList = service.list

  const restore = hideDatabaseChatPresetFromRoster(service)
  assert.equal(typeof restore, 'function')
  assert.deepEqual((await service.list()).map(row => row.id), ['chat', 'coder'])
  assert.deepEqual(listed, [true])
  assert.equal(typeof service.resolve, 'function')

  restore()
  assert.equal(service.list, originalList)
  assert.deepEqual((await service.list()).map(row => row.id), ['chat', DATABASE_CHAT_PRESET, 'coder'])
})

test('hideDatabaseChatPresetFromRoster leaves missing or malformed services untouched', () => {
  assert.equal(hideDatabaseChatPresetFromRoster(undefined), undefined)
  assert.equal(hideDatabaseChatPresetFromRoster(null), undefined)
  assert.equal(hideDatabaseChatPresetFromRoster({}), undefined)
  assert.equal(hideDatabaseChatPresetFromRoster({ list: 42 }), undefined)
})