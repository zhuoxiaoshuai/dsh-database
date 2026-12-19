import test from 'node:test'
import assert from 'node:assert/strict'
import { aiResultMeta, aiResultView } from '../../../../src/host/ai-presentation.ts'

const receipt = value => JSON.stringify(value)

test('aiResultMeta keeps columns, row count and elapsed time from a query', () => {
  const meta = aiResultMeta({}, receipt({
    ok: true,
    status: 'succeeded',
    columns: ['id', 'name'],
    rows: [['1', 'a'], ['2', 'b']],
    rowCount: 2,
    elapsedMs: 12,
    executionId: 'exe_1',
    tables: ['users'],
  }))
  assert.deepEqual(meta, {
    ok: true,
    status: 'succeeded',
    columns: ['id', 'name'],
    rowCount: 2,
    elapsedMs: 12,
    executionId: 'exe_1',
  })
})

test('aiResultMeta marks a redacted result set (rows removed on non-SIT)', () => {
  const meta = aiResultMeta({}, receipt({ ok: true, columns: ['id'], rowCount: 5, elapsedMs: 3 }))
  assert.equal(meta.redacted, true)
  assert.equal(meta.rowCount, 5)
  assert.equal('rows' in meta, false)
})

test('aiResultMeta keeps affected rows for a write', () => {
  const meta = aiResultMeta({}, receipt({ ok: true, status: 'succeeded', affectedRows: 3, elapsedMs: 40 }))
  assert.equal(meta.affectedRows, 3)
  assert.equal(meta.redacted, undefined)
})

test('aiResultMeta carries the failure code without the message body', () => {
  const meta = aiResultMeta({}, receipt({ ok: false, code: 'PARTIAL_EXECUTION', error: 'statement 2 failed', message: 'x'.repeat(400) }))
  assert.equal(meta.ok, false)
  assert.equal(meta.code, 'PARTIAL_EXECUTION')
  assert.equal(meta.error, true)
  assert.equal('message' in meta, false)
})

test('aiResultMeta truncates a very wide table and never returns undefined', () => {
  const columns = Array.from({ length: 200 }, (_, index) => `c${index}`)
  const meta = aiResultMeta({}, receipt({ ok: true, columns, rows: [columns], rowCount: 1 }))
  assert.equal(meta.columns.length, 64)
  assert.deepEqual(aiResultMeta({}, 'not json'), {})
  assert.deepEqual(aiResultMeta({}, '[1,2]'), {})
  assert.deepEqual(aiResultMeta({}, undefined), {})
})

test('aiResultMeta omits ok when the receipt never reported it', () => {
  // 回执没写 ok 不等于失败：只读工具成功时不带 ok，旧实现会填成 ok:false，
  // 让 AI 把成功显示成失败并写进会话日志。缺失、true、false 三态必须分清。
  const meta = aiResultMeta({}, receipt({ columns: ['id'], rows: [['1']], rowCount: 1, elapsedMs: 5 }))
  assert.equal('ok' in meta, false)
  assert.equal(meta.rowCount, 1)
  const view = aiResultView({}, { content: [{ type: 'text', text: 'body' }], isError: false, meta })
  assert.doesNotMatch(view.title, /失败/)
  // 明确的失败仍然必须判失败，不能因为「缺失才不输出」而丢掉失败信号。
  const failed = aiResultMeta({}, receipt({ ok: false, code: 'PARTIAL_EXECUTION' }))
  assert.equal(failed.ok, false)
})

test('aiResultView summarizes a query, a write and a failure', () => {
  const content = [{ type: 'text', text: 'body' }]
  const query = aiResultView({}, { content, isError: false, meta: { ok: true, rowCount: 12, elapsedMs: 480 } })
  assert.equal(query.title, '12 行 · 480ms')
  assert.equal(query.content, content)
  const write = aiResultView({}, { content, isError: false, meta: { ok: true, affectedRows: 3, elapsedMs: 40 } })
  assert.equal(write.title, '影响 3 行 · 40ms')
  const failed = aiResultView({}, { content, isError: true, meta: { ok: false, code: 'PARTIAL_EXECUTION' } })
  assert.equal(failed.title, '失败')
})

test('aiResultView declines when the tool produced no summary fields', () => {
  const content = [{ type: 'text', text: 'body' }]
  assert.equal(aiResultView({}, { content, isError: false }), undefined)
  assert.equal(aiResultView({}, { content, isError: false, meta: {} }), undefined)
})
