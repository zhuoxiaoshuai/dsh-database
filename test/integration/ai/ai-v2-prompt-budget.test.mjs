/**
 * v2 常驻提示词预算门禁（上下文封顶策略 · 批次 A）。
 *
 * 只允许比基线更小：任何新增描述都必须同时删掉等量文字。
 * 另锁三类上限：顶层描述 ≤ 120 字符、单参数描述 ≤ 80 字符、按需指南 ≤ 200 字符。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { connectionOf, createControlledService, createSurface, describeSurface } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'

const BUDGET = JSON.parse(readFileSync(new URL('../../fixtures/ai-tool-baseline.v2.json', import.meta.url), 'utf8'))
const V1_TOOL_NAMES = /database_catalog|database_execute_sql|database_status|database_history|database_templates|database_import_connections/
const MAX_DESCRIPTION_CHARS = 120
const MAX_PARAM_DESCRIPTION_CHARS = 80
const MAX_GUIDE_CHARS = 200

function v2Surface() {
  const control = createControlledService({ connections: [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a' })] })
  return createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })
}

test('v2 常驻面只允许比基线更小（逐工具与总量）', () => {
  const described = describeSurface(v2Surface())
  assert.equal(described.toolCount, BUDGET.toolCount)
  assert.deepEqual(described.tools.map(tool => tool.name), BUDGET.tools.map(tool => tool.name), '工具名集合与基线一致')

  const descriptionBytes = described.tools.reduce((sum, tool) => sum + tool.descriptionBytes, 0)
  const schemaBytes = described.tools.reduce((sum, tool) => sum + tool.schemaBytes, 0)
  assert.ok(descriptionBytes <= BUDGET.descriptionBytes, `顶层描述总字节 ${descriptionBytes} 超过基线 ${BUDGET.descriptionBytes}`)
  assert.ok(schemaBytes <= BUDGET.schemaBytes, `常驻 schema 总字节 ${schemaBytes} 超过基线 ${BUDGET.schemaBytes}`)

  for (const [index, tool] of described.tools.entries()) {
    const cap = BUDGET.tools[index]
    assert.ok(tool.descriptionBytes <= cap.descriptionBytes, `${tool.name} 顶层描述 ${tool.descriptionBytes} 字节超过基线 ${cap.descriptionBytes}`)
    assert.ok(tool.schemaBytes <= cap.schemaBytes, `${tool.name} schema ${tool.schemaBytes} 字节超过基线 ${cap.schemaBytes}`)
  }
})

test('v2 描述与参数文案不超过字符上限，且不出现 v1 工具名', () => {
  const surface = v2Surface()
  const described = describeSurface(surface)
  for (const tool of described.tools) {
    assert.ok([...tool.description].length <= MAX_DESCRIPTION_CHARS, `${tool.name} 顶层描述 ${[...tool.description].length} 字符 > ${MAX_DESCRIPTION_CHARS}`)
    assert.doesNotMatch(tool.description, V1_TOOL_NAMES, `${tool.name} 描述里出现 v1 工具名`)
    const properties = surface.tools.get(tool.name).parameters?.properties ?? {}
    for (const [key, node] of Object.entries(properties)) {
      const text = typeof node?.description === 'string' ? node.description : ''
      assert.ok([...text].length <= MAX_PARAM_DESCRIPTION_CHARS, `${tool.name}.${key} 参数描述 ${[...text].length} 字符 > ${MAX_PARAM_DESCRIPTION_CHARS}`)
      assert.doesNotMatch(text, V1_TOOL_NAMES, `${tool.name}.${key} 参数描述里出现 v1 工具名`)
    }
  }
})

test('共享目标字段只保留一份描述（避免同义文案在多个工具里各自膨胀）', () => {
  const surface = v2Surface()
  for (const key of ['connectionId', 'generation', 'environment']) {
    const texts = new Set()
    for (const tool of surface.tools.values()) {
      const text = tool.parameters?.properties?.[key]?.description
      if (typeof text === 'string' && text) texts.add(text)
    }
    assert.equal(texts.size, 1, `${key} 在各工具中的描述必须一致：${[...texts].join(' | ')}`)
  }
})

test('按需指南每条 ≤200 字符，且 workflow 不再引导无条件先调 db_status', async () => {
  const surface = v2Surface()
  const unknown = await surface.invoke('db_status', { topic: '__missing__' })
  const topics = Array.isArray(unknown.topics) ? unknown.topics : []
  assert.ok(topics.includes('workflow'), 'workflow 必须存在')
  for (const topic of topics) {
    const receipt = await surface.invoke('db_status', { topic })
    assert.equal(receipt.ok, true, `${topic} 指南读取失败`)
    assert.ok([...receipt.guide].length <= MAX_GUIDE_CHARS, `${topic} 指南 ${[...receipt.guide].length} 字符 > ${MAX_GUIDE_CHARS}`)
    assert.doesNotMatch(receipt.guide, V1_TOOL_NAMES, `${topic} 指南里出现 v1 工具名`)
    if (topic === 'workflow') {
      assert.match(receipt.guide, /目标明确直接调工具/, 'workflow 指南应先鼓励直接调工具')
      assert.doesNotMatch(receipt.guide, /不确定.*就调 db_status/, '不再引导无条件先调 db_status')
    }
  }
})