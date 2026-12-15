import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { RESULT_CARD_TOOLS } from '../src/client/ai-result-tools.ts'

const root = new URL('../', import.meta.url)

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

test('should register through RESULT_CARD_TOOLS loop when wiring toolview slot', () => {
  // 防止以后退回单 key 写死：注册必须以常量驱动，否则新增工具名时静默漏渲染。
  const source = readFileSync(new URL('src/client/index.tsx', root), 'utf8')
  const usesConstant = source.includes('for (const key of RESULT_CARD_TOOLS)') || source.includes('RESULT_CARD_TOOLS.map')
  assert.ok(usesConstant, 'index.tsx 必须遍历 RESULT_CARD_TOOLS 注册结果卡')
  assert.equal(
    source.includes("key: 'database_execute_sql'"),
    false,
    '不应残留把 v1 工具名写死进单次 register 的旧写法',
  )
})
