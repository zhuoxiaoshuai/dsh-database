import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EditorState } from '@codemirror/state'
import { textEditorExtensions } from '../src/client/workspace/parts/controls/text-editor-extensions.ts'

test('plain text editors expose line comment tokens for Ctrl+/', () => {
  const kafka = EditorState.create({ extensions: textEditorExtensions('Kafka 命令', undefined, undefined, '--') })
  assert.deepEqual(kafka.languageDataAt('commentTokens', 0), [{ line: '--' }])
  const nacos = EditorState.create({ extensions: textEditorExtensions('Nacos 配置正文', undefined, undefined, '#') })
  assert.deepEqual(nacos.languageDataAt('commentTokens', 0), [{ line: '#' }])
  const plain = EditorState.create({ extensions: textEditorExtensions('Redis 命令') })
  assert.deepEqual(plain.languageDataAt('commentTokens', 0), [])
})

test('SQL editor binds Mod-/ to absolute line-start comment', () => {
  const source = readFileSync(new URL('../src/client/editor.tsx', import.meta.url), 'utf8')
  assert.match(source, /key: 'Mod-\/'/)
  assert.match(source, /run: toggleLineCommentAtLineStart\('--'\)/)
})
