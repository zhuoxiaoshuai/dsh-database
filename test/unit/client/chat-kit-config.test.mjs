import test from 'node:test'
import assert from 'node:assert/strict'
import { resolvePluginChatClientConfig } from '../../../src/chat-kit/client/config.ts'

test('client config derives preset, endpoints, slot key, default texts and memory from id and title', () => {
  const config = resolvePluginChatClientConfig({ id: 'api-workbench', title: 'API 助手' })

  assert.equal(config.presetId, 'api-workbench-chat')
  assert.equal(config.sessionEndpoint, '/plugins/api-workbench/chat/session')
  assert.equal(config.slotKey, 'api-workbench.chat.conversation')
  assert.equal(config.texts.assistantName, 'API 助手')
  assert.equal(config.texts.panelTitle, 'API 助手')
  assert.equal(config.texts.panelBadge, '仅本插件工具')
  assert.match(config.texts.inputPlaceholder, /API 助手/)
  assert.equal(config.texts.suggestions.length > 0, true)
  assert.equal(config.memory.listEndpoint, '/plugins/api-workbench/assistant-memory')
  assert.equal(config.memory.forgetEndpoint, undefined, '删除端点由记忆弹层按列表端点派生')
})

test('client config accepts partial business overrides without losing derived defaults', () => {
  const config = resolvePluginChatClientConfig({
    id: 'database',
    title: '数据库助手',
    texts: { panelBadge: '仅数据库工具', newChat: '新建会话' },
    memory: { forgetEndpoint: '/plugins/database/assistant-memory/forget' },
  })

  assert.equal(config.presetId, 'database-chat')
  assert.equal(config.slotKey, 'database.chat.conversation')
  assert.equal(config.texts.panelBadge, '仅数据库工具')
  assert.equal(config.texts.newChat, '新建会话')
  assert.equal(config.texts.inputPlaceholder, '问数据库助手…', '未覆盖的文案仍来自默认模板')
  assert.equal(config.memory.listEndpoint, '/plugins/database/assistant-memory')
  assert.equal(config.memory.forgetEndpoint, '/plugins/database/assistant-memory/forget')
})

test('client config can disable memory explicitly', () => {
  const config = resolvePluginChatClientConfig({ id: 'remote', memory: false })
  assert.equal(config.memory, undefined)
  assert.equal(config.texts.assistantName, 'remote 助手')
})

test('client config rejects missing plugin id', () => {
  assert.throws(() => resolvePluginChatClientConfig({ id: '   ' }), /非空插件标识 id/)
})