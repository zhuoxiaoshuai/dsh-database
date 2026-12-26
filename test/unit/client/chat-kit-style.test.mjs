import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PLUGIN_CHAT_CSS,
  PLUGIN_CHAT_STYLE_SELECTOR,
  ensurePluginChatStyle,
} from '../../../src/chat-kit/client/chat-style.ts'

function fakeDocument() {
  const appended = []
  const created = []
  return {
    appended,
    created,
    doc: {
      querySelector(selector) {
        assert.equal(selector, PLUGIN_CHAT_STYLE_SELECTOR)
        return appended[0] ?? null
      },
      createElement(tagName) {
        assert.equal(tagName, 'style')
        const node = { dataset: {}, textContent: null }
        created.push(node)
        return node
      },
      head: {
        appendChild(node) { appended.push(node) },
      },
    },
  }
}

test('ensurePluginChatStyle: 首次调用注入自包含样式，重复调用复用同一节点', () => {
  const { appended, created, doc } = fakeDocument()

  ensurePluginChatStyle(doc)
  ensurePluginChatStyle(doc)

  assert.equal(appended.length, 1)
  assert.equal(created.length, 1)
  assert.equal(appended[0].dataset.pluginChat, 'true')
  assert.equal(appended[0].textContent, PLUGIN_CHAT_CSS)
  assert.match(PLUGIN_CHAT_CSS, /\.plugin-chat-panel\{/)
})

test('ensurePluginChatStyle: 已存在的样式节点内容过期时就地更新且不重复追加', () => {
  const { appended, created, doc } = fakeDocument()
  ensurePluginChatStyle(doc)

  appended[0].textContent = 'stale'
  ensurePluginChatStyle(doc)

  assert.equal(appended.length, 1)
  assert.equal(created.length, 1)
  assert.equal(appended[0].textContent, PLUGIN_CHAT_CSS)
})

test('ensurePluginChatStyle: 没有文档对象时静默跳过', () => {
  assert.doesNotThrow(() => { ensurePluginChatStyle(undefined) })
})

test('PLUGIN_CHAT_CSS: 提供通用入口按钮样式', () => {
  assert.match(PLUGIN_CHAT_CSS, /\.plugin-chat-entry\{/)
  assert.match(PLUGIN_CHAT_CSS, /\.plugin-chat-entry:hover\{/)
  assert.match(PLUGIN_CHAT_CSS, /\.plugin-chat-entry svg\{/)
})

test('PLUGIN_CHAT_CSS: 不再包含自绘输入条、队列与模型选择样式', () => {
  assert.doesNotMatch(PLUGIN_CHAT_CSS, /\.plugin-chat-(?:composer|input|send|stop|queue|model)/)
})

test('PLUGIN_CHAT_CSS: 助手面板内隐藏其它插件注入输入条左右工具栏的扩展入口', () => {
  const rule = '.plugin-chat-panel [data-slot="conversation.input.left"]>[data-slot-item],'
    + '.plugin-chat-panel [data-slot="conversation.input.right"]>[data-slot-item]{display:none!important}'
  assert.ok(PLUGIN_CHAT_CSS.includes(rule), '助手面板必须隐藏 conversation.input.left/right 的外来条目')
  assert.equal(PLUGIN_CHAT_CSS.match(/\[data-slot="conversation\.input\.(?:left|right)"\]/g)?.length, 2, '隐藏规则必须限定在 .plugin-chat-panel 内，不能影响主会话输入条')
})

test('PLUGIN_CHAT_CSS: 自包含且不依赖任何插件私有变量', () => {
  const defined = new Set([...PLUGIN_CHAT_CSS.matchAll(/(--plugin-chat-[a-z-]+)\s*:/g)].map(match => match[1]))
  const used = new Set([...PLUGIN_CHAT_CSS.matchAll(/var\((--plugin-chat-[a-z-]+)/g)].map(match => match[1]))
  for (const name of used) assert.ok(defined.has(name), `${name} 在样式中有使用但没有定义`)
  assert.doesNotMatch(PLUGIN_CHAT_CSS, /--db-/, '聊天模块不应引用任何具体插件的私有变量')
})