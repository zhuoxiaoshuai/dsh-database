/**
 * 截断引导：已达服务器上限时不再给可执行 next；未达上限时续读上限不得越过服务端上限。
 *
 * 行为覆盖用例；行为断言保持不变。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { aiToolResult } from '../../../../src/host/ai-tool-contract.ts'
import { DEFAULT_QUERY_ROW_LIMIT } from '../../../../src/shared/limits.ts'

test('truncation guidance never suggests a limit beyond the server cap', () => {
  const atCap = JSON.parse(aiToolResult('database_execute_sql', { limit: DEFAULT_QUERY_ROW_LIMIT }, JSON.stringify({ truncated: true, rows: [] })))
  // 已达上限时不再给可执行 next：同一参数只会拿回同样多的行，改为 guidance 要求收窄。
  assert.deepEqual(atCap.next, [])
  assert.match(String(atCap.guidance), /收窄/)

  const belowCap = JSON.parse(aiToolResult('database_execute_sql', { limit: 100 }, JSON.stringify({ truncated: true, rows: [] })))
  const nextLimit = belowCap.next[0].args.limit
  assert.ok(nextLimit > 100 && nextLimit <= DEFAULT_QUERY_ROW_LIMIT)
})
