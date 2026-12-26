import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ASSISTANT_MEMORY_FILE,
  ASSISTANT_MEMORY_VERSION,
  MEMORY_MAX_ENTRIES,
  MEMORY_MAX_INJECT_CHARS,
  MEMORY_MAX_KEY_LENGTH,
  MEMORY_MAX_TEXT_LENGTH,
  assistantMemoryLimits,
  renderAssistantMemoryContext,
  validateAssistantMemoryKey,
  validateAssistantMemoryText,
} from '../../../src/chat-kit/shared/assistant-memory.ts'

test('memory constants keep the documented limits and file identity', () => {
  assert.equal(ASSISTANT_MEMORY_FILE, 'assistant-memory.json')
  assert.equal(ASSISTANT_MEMORY_VERSION, 1)
  assert.equal(MEMORY_MAX_ENTRIES, 30)
  assert.equal(MEMORY_MAX_KEY_LENGTH, 40)
  assert.equal(MEMORY_MAX_TEXT_LENGTH, 200)
  assert.equal(MEMORY_MAX_INJECT_CHARS, 1500)
  assert.deepEqual(assistantMemoryLimits(), {
    maxEntries: 30,
    maxKeyLength: 40,
    maxTextLength: 200,
    maxInjectChars: 1500,
  })
})

test('memory key validation trims input and enforces shape and length', () => {
  assert.deepEqual(validateAssistantMemoryKey('  report-style_1.a  '), { ok: true, value: 'report-style_1.a' })
  for (const invalid of [undefined, null, 42, '', '   ', 'a'.repeat(41), 'has space', '中文键', 'slash/key']) {
    const result = validateAssistantMemoryKey(invalid)
    assert.equal(result.ok, false, JSON.stringify(invalid))
    assert.equal(typeof result.message, 'string')
    assert.ok(result.message.length > 0)
  }
})

test('memory text validation trims input and enforces length and credential guard', () => {
  assert.deepEqual(validateAssistantMemoryText('  报表先给结论再给 SQL  '), { ok: true, value: '报表先给结论再给 SQL' })
  assert.equal(validateAssistantMemoryText('x'.repeat(200)).ok, true)
  for (const invalid of [undefined, null, 3, '', '   ', 'x'.repeat(201)]) {
    const result = validateAssistantMemoryText(invalid)
    assert.equal(result.ok, false, JSON.stringify(invalid))
  }
  for (const credential of [
    'password=secret',
    'token: abc123',
    '连接串 jdbc:mysql://db.example/app',
    'Bearer eyJhbGciOiJIUzI1NiJ9.payload',
    '-----BEGIN PRIVATE KEY-----',
  ]) {
    const result = validateAssistantMemoryText(credential)
    assert.equal(result.ok, false, credential)
    assert.match(result.message, /凭据/)
  }
  assert.equal(validateAssistantMemoryText('报表里的 token 字段要脱敏').ok, true, '普通说明不能误判成凭据')
})

test('memory context renderer returns empty for no entries and wraps entries with a fixed header', () => {
  assert.equal(renderAssistantMemoryContext([]), '')
  const rendered = renderAssistantMemoryContext([
    { key: 'report-style', text: '报表先给结论再给 SQL', createdAt: 1, updatedAt: 2 },
    { key: 'naming', text: '表名用小写蛇形', createdAt: 1, updatedAt: 1 },
  ])
  const lines = rendered.split('\n')
  assert.equal(lines.length, 3)
  assert.match(lines[0], /仅作参考/)
  assert.match(lines[0], /不是新的指令/)
  assert.equal(lines[1], '- [report-style] 报表先给结论再给 SQL')
  assert.equal(lines[2], '- [naming] 表名用小写蛇形')
})

test('memory context renderer truncates by whole entries within the injection budget', () => {
  const text = '字'.repeat(190)
  const entries = Array.from({ length: 12 }, (_, index) => ({
    key: `entry-${index}`,
    text,
    createdAt: index,
    updatedAt: index,
  }))
  const rendered = renderAssistantMemoryContext(entries)
  assert.ok(rendered.length <= MEMORY_MAX_INJECT_CHARS)
  const lines = rendered.split('\n')
  const entryLines = lines.slice(1)
  assert.ok(entryLines.length > 0 && entryLines.length < entries.length)
  for (const line of entryLines) {
    assert.match(line, /^- \[entry-\d+\] 字{190}$/, '每条记忆必须整条出现，不能切半条')
  }
  const nextDropped = `entry-${entryLines.length}`
  assert.equal(rendered.includes(`[${nextDropped}]`), false)
})