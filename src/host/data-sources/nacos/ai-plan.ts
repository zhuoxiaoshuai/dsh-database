export type NacosWritePlan = { operation: 'nacos-preview' | 'nacos-write'; input: Record<string, unknown> }

/** 服务端对 dataId / serviceName 的长度上限；与 v2 跨源入口保持同一口径。 */
const NACOS_FIELD_MAX = 256

/** 单个定位字段：类型、空值、长度与控制字符一次判完，返回可读的中文原因。 */
function fieldProblem(field: string, value: unknown, allowEmpty = false): string | undefined {
  if (typeof value !== 'string') return `${field} 必须是字符串。`
  if (!allowEmpty && value === '') return `${field} 不能为空。`
  if (value.length > NACOS_FIELD_MAX) return `${field} 最多 ${NACOS_FIELD_MAX} 个字符。`
  if (/[\u0000-\u001f\u007f]/.test(value)) return `${field} 不能包含控制字符。`
  return undefined
}

/**
 * 配置写入的登录前校验：定位字段与名称规则与登录状态无关，必须先于按需登录判定。
 * `name` 若被当成 dataId 使用，按映射后的字段校验，不能绕过长度与控制字符规则。
 */
export function nacosWriteTargetError(input: Record<string, unknown>): string | undefined {
  // public 命名空间允许传空字符串，其余字段一律不接受空值。
  const namespaceId = input.namespaceId === '' ? undefined : fieldProblem('namespaceId', input.namespaceId)
  return namespaceId
    ?? fieldProblem('group', input.group)
    ?? fieldProblem('dataId', input.dataId === undefined ? input.name : input.dataId)
    ?? (input.serviceName === undefined ? undefined : fieldProblem('serviceName', input.serviceName))
}

/**
 * 配置写的参数映射：服务端只接受 `nacos-preview` / `nacos-write`；删除通过 `kind=delete` 表达。
 */
export function nacosWritePlan(args: Record<string, unknown>): NacosWritePlan {
  const input = {
    namespaceId: args.namespaceId,
    group: args.group,
    dataId: args.dataId,
    ...(args.kind !== undefined ? { kind: args.kind } : {}),
    ...(args.type !== undefined ? { type: args.type } : {}),
    ...(args.content !== undefined ? { content: args.content } : {}),
    ...(args.edits !== undefined ? { edits: args.edits } : {}),
    ...(args.expectedMd5 !== undefined ? { expectedMd5: args.expectedMd5 } : {}),
    ...(args.previewToken !== undefined ? { previewToken: args.previewToken } : {}),
  }
  if (args.action === 'preview') {
    if (args.kind === undefined) throw new Error('action=preview 需要 kind。')
    if (args.unmask !== undefined && typeof args.unmask !== 'boolean') throw new Error('unmask 必须是布尔值。')
    return { operation: 'nacos-preview', input: { ...input, ...(args.unmask === true ? { unmask: true } : {}) } }
  }
  if (args.action === 'publish') {
    if (args.kind !== 'create' && args.kind !== 'update') throw new Error('action=publish 的 kind 须为 create 或 update。')
    if (args.previewToken === undefined) throw new Error('action=publish 需要 previewToken。')
    return { operation: 'nacos-write', input }
  }
  if (args.action === 'delete') {
    if (args.previewToken === undefined || args.expectedMd5 === undefined) throw new Error('action=delete 需要 previewToken 和 expectedMd5。')
    return { operation: 'nacos-write', input: { ...input, kind: 'delete' } }
  }
  throw new Error('action 须为 preview、publish 或 delete。')
}