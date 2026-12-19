import test from 'node:test'
import assert from 'node:assert/strict'
import { RESULT_CARD_TOOLS } from '../../../../src/client/ai-result-tools.ts'

test('should cover both v1 and v2 tool names when resolving result card keys', () => {
  assert.ok(RESULT_CARD_TOOLS.includes('database_execute_sql'), 'v1 工具名作为回退必须保留')
  assert.ok(RESULT_CARD_TOOLS.includes('db_execute'), 'v2 执行工具名必须被接管')
})

test('should not include unrelated tool names when listing card keys', () => {
  // db_status 等只读工具走宿主通用行，卡片只管执行结果。
  assert.equal(RESULT_CARD_TOOLS.includes('db_status'), false)
})

test('should keep keys unique when listing card keys', () => {
  assert.equal(new Set(RESULT_CARD_TOOLS).size, RESULT_CARD_TOOLS.length)
})

test('must drive registration from both v1 and v2 names instead of a single hardcoded key', () => {
  // 防止退回单 key 写死：常量必须同时持有 v1 回退名与 v2 执行名，注册面才不会静默漏渲染。
  assert.equal(RESULT_CARD_TOOLS.length, 2)
  assert.deepEqual([...RESULT_CARD_TOOLS].sort(), ['database_execute_sql', 'db_execute'])
})
