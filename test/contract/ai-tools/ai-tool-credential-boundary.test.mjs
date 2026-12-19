import test from 'node:test'
import assert from 'node:assert/strict'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { aiToolRegistration } from '../../../src/host/ai-tool-registration.ts'
import { sourceAiModules } from '../../../src/host/data-sources/ai-modules.ts'

// 凭据参数黑名单：密码、CA 私钥材料与「复用已保存密码」开关都不得出现在工具 schema。
const FORBIDDEN_PARAMS = ['password', 'caPem', 'rememberPassword', 'useSavedPassword']
const TOOL_PREFIX = /^(?:database|redis|kafka|nacos)_/
const FAMILY_STATUS_TOOLS = ['database_status', 'redis_status', 'kafka_status', 'nacos_status']

/** 递归扫描 JSON Schema 的所有 properties，返回命中凭据字段的路径。 */
function credentialParamPaths(node, path, found = []) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return found
  const properties = node.properties
  if (properties && typeof properties === 'object' && !Array.isArray(properties)) {
    for (const [key, child] of Object.entries(properties)) {
      const childPath = `${path}.${key}`
      if (FORBIDDEN_PARAMS.includes(key)) found.push(childPath)
      credentialParamPaths(child, childPath, found)
    }
  }
  for (const key of ['items', 'oneOf']) {
    const child = node[key]
    if (Array.isArray(child)) child.forEach((entry, index) => credentialParamPaths(entry, `${path}.${key}[${index}]`, found))
    else credentialParamPaths(child, `${path}.${key}`, found)
  }
  if (node.additionalProperties && typeof node.additionalProperties === 'object') {
    credentialParamPaths(node.additionalProperties, `${path}.additionalProperties`, found)
  }
  return found
}

/** 复刻 Host 注册路径：同一 key 只注册一次，其余按真实注册函数产出运行时 schema。 */
function registerAllAiTools() {
  const tools = new Map()
  const service = { refs: () => [], list: () => [], snapshot: () => ({ connections: [] }) }
  const wrap = aiToolRegistration(tool => tools.set(tool.name, tool), service, () => true)
  const ctx = {
    defineTool,
    tools: { register: (tool, route) => wrap(tool, route) },
    writeApproval: () => undefined,
  }
  const registeredKeys = new Set()
  for (const id of sourceAiModules.ids()) {
    const ai = sourceAiModules.get(id)
    if (registeredKeys.has(ai.key)) continue
    registeredKeys.add(ai.key)
    ai.register(ctx, service, { storageDegraded: false }, () => true, [])
  }
  return tools
}

test('schema auditor detects credential parameters instead of passing vacuously', () => {
  assert.deepEqual(credentialParamPaths({ properties: { password: { type: 'string' } } }, 'parameters'), ['parameters.password'])
  assert.deepEqual(credentialParamPaths({ properties: { connections: { items: { properties: { caPem: { type: 'string' } } } } } }, 'parameters'), ['parameters.connections.items.caPem'])
  assert.deepEqual(credentialParamPaths({ properties: { host: { type: 'string' } } }, 'parameters'), [])
})

test('registered AI tools never expose password, CA or saved-password parameters', () => {
  const tools = registerAllAiTools()
  const names = [...tools.keys()].filter(name => TOOL_PREFIX.test(name))
  assert.ok(names.length > 0, '运行时注册结果为空，断言将失去意义')
  for (const statusTool of FAMILY_STATUS_TOOLS) assert.ok(tools.has(statusTool), `缺少 ${statusTool}，无法覆盖该家族的 schema`)
  const violations = names.flatMap(name => credentialParamPaths(tools.get(name).parameters, `${name}.parameters`))
  assert.deepEqual(violations, [], `AI 工具参数不得包含凭据字段：${violations.join(', ')}`)
})
