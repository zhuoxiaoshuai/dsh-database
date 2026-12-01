/** 与 formatValue 的保守上限一致：超过 256 KiB 的文本不解析，保持原文视图。 */
export const JSON_PARSE_LIMIT = 262144
/** 单次渲染的节点总数上限：结构化视图只用于阅读，超限后提示而不是拖死面板。 */
export const JSON_NODE_LIMIT = 2000
/** 单个对象/数组一次展开的键数上限。 */
export const JSON_CHILD_LIMIT = 200

/**
 * 结构化视图的解析门槛：只有对象和数组值得展开。
 * 标量（数字、字符串、布尔、null）在树里就是一行，不如原文视图；非法 JSON 返回 undefined。
 */
export function parseJsonStructure(text: string): unknown {
  if (!text || text.length > JSON_PARSE_LIMIT) return undefined
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : undefined
  } catch { return undefined }
}
