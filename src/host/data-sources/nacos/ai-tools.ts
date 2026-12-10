import { defineTool } from '@deepseek-ai/dsh-tools'
import type { AiToolContext } from '../../ai-tool-registration.ts'
import type { NacosAiPort } from '../../ai-service-ports.ts'
import type { ExecutionStore } from '../../execution-store.ts'
import { toolOwner, type ToolExecution } from '../../ai-tool-context.ts'
import { resolveAiConnection } from '../../ai-connection-resolve.ts'
import {nacosConfigTypeValues} from '../../../shared/nacos-config-types.mjs'
import { appendAudit, type AuditEvent } from '../../audit-log.ts'

/** 只拼接定位字段，配置正文绝不进入审计。 */
function nacosTarget(input: Record<string, unknown>): string | undefined {
  const parts = [input.dataId, input.group, input.namespaceId]
    .filter(value => typeof value === 'string' && value !== '')
  return parts.length > 0 ? parts.join(' / ') : undefined
}
const output = {schema: {type: 'string' as const}, render: (_: unknown, value: string) => [{type: 'text' as const, text: value}]}
const string = (description = '') => ({type: 'string' as const, required: true as const, description})
const handle = {
  connectionId: { type: 'string' as const, description: '来自 nacos_status.connections。唯一已登录连接可省略。' },
  generation: { type: 'string' as const, description: '来自 nacos_status.connections。省略则用当前 generation。' },
}
export function registerNacosAiTools(ctx: AiToolContext, service: NacosAiPort, _executions: ExecutionStore, validOwner: (id: string) => boolean) {
  const request = async (args: Record<string, unknown>, execution: ToolExecution, operation: string, input: Record<string, unknown>) => {
    const owner = toolOwner(execution, validOwner)
    const resolved = resolveAiConnection({
      connections: service.refs ? service.refs() : service.list(),
      family: 'nacos',
      connectionId: args.connectionId,
      generation: args.generation,
    })
    if (!resolved.ok) return JSON.stringify(resolved)
    const connection = resolved.connection
    // 只读锁优先于环境分级：写入工具在改文档或下发前直接拒绝，读取工具不受影响。
    if ((operation === 'nacos-write' || operation === 'nacos-instance-write') && connection.readOnly === true) throw new Error('该连接已开启只读锁，不能执行 Nacos 写操作。')
    const kind = typeof input.kind === 'string' ? input.kind : (operation === 'nacos-instance-write' ? 'instance' : 'write')
    // preview 只生成差异不落盘：只有 publish/delete 与实例上下线才进审计。
    const auditedWrite = (operation === 'nacos-write' || operation === 'nacos-instance-write') && kind !== 'preview'
    // 开关关闭时工厂返回 undefined，行为与以前一致；只拦真正的写入，preview 不打扰。
    if (operation === 'nacos-write') {
      const confirmWrite = ctx.writeApproval?.(execution)
      if (confirmWrite) {
        await confirmWrite({
          action: `写入 Nacos 配置（${kind}）`,
          target: `SIT · ${String((connection as { name?: string }).name ?? connection.id)}`,
          detail: [input.dataId, input.group, input.namespace].filter(value => typeof value === 'string' && value).join(' / '),
          source: 'nacos',
        })
      }
    }
    const auditEvent = (): Omit<AuditEvent, 'kind' | 'outcome'> => {
      const target = nacosTarget(input)
      return {
        source: 'nacos',
        action: operation === 'nacos-instance-write' ? 'Nacos 实例上下线' : `写入 Nacos 配置（${kind}）`,
        connectionId: connection.id,
        connectionName: connection.name,
        environment: connection.environment,
        statementKind: kind,
        ...(target ? { target } : {}),
      } satisfies Omit<AuditEvent, 'kind' | 'outcome'>
    }
    let payload: unknown
    try {
      payload = await service.sourceNative({ owner, connectionId: connection.id, generation: connection.generation, action: operation, input, actor: 'ai', signal: execution.signal, callId: execution.callId, rootCallId: execution.rootCallId })
    } catch (error) {
      if (auditedWrite) appendAudit(ctx.audit, { ...auditEvent(), kind: 'write-error', outcome: 'failed', errorCode: 'nacos-write-failed' })
      throw error
    }
    if (auditedWrite) appendAudit(ctx.audit, { ...auditEvent(), kind: 'write-allowed', outcome: 'allowed' })
    return JSON.stringify(payload)
  }
  ctx.tools.register(defineTool({name: 'nacos_status', description: '先调本工具取 connectionId。配置中心用 nacos_*。', parameters: {}, output,
    isConcurrencySafe: () => true,
    async execute(_: unknown) {
      const connections = (service.refs ? service.refs() : service.list()).filter(c => c.dialect === 'nacos').map(c => ({connectionId:c.id,generation:c.generation,name:c.name,environment:c.environment,live:c.live,health:c.health}))
      return JSON.stringify({
        connections,
        help: '先用返回的 connectionId 和 generation 调 nacos_namespaces。唯一已登录连接可省略这两个参数。',
        next: connections.filter(item => item.live).map(item => ({
          tool: 'nacos_namespaces',
          args: { connectionId: item.connectionId, generation: item.generation },
        })),
      })
    }}), {kind:'local'})
  ctx.tools.register(defineTool({name: 'nacos_namespaces', description: '查询连接的 Namespace 列表。', parameters: {...handle}, output,
    isConcurrencySafe: () => true,
    execute: (args: Record<string, unknown>, execution: ToolExecution) => request(args, execution, 'nacos-namespaces', {})}), {kind:'connection',family:'nacos'})
  const page = {pageNo: {type:'integer' as const}, pageSize: {type:'integer' as const, description:'默认50，最大100。'}}
  const optionalTarget = {
    group: {type: 'string' as const},
    dataId: {type: 'string' as const},
  }
  ctx.tools.register(defineTool({name: 'nacos_config',
    description: '配置只读操作。action=search 分页搜索；get 读配置及 MD5（正文脱敏）；history 查历史列表或详情；listeners 查监听者。',
    parameters: {...handle,
      action: {type:'string' as const, enum:['search','get','history','listeners'], required:true, description:'search 搜索；get 读取；history 历史；listeners 监听者。'},
      namespaceId: string('使用 Namespace ID；public 传 public 或空字符串。'),
      ...optionalTarget,
      historyId: {type:'string' as const, description:'history 指定时返回该条历史详情。'},
      ...page,
    }, output,
    isConcurrencySafe: () => true,
    async execute(args: {connectionId?: string; generation?: string; action?: string; namespaceId?: string; group?: string; dataId?: string; historyId?: string; pageNo?: number; pageSize?: number}, execution: ToolExecution) {
      const target = {namespaceId: args.namespaceId, ...(args.group !== undefined ? {group: args.group} : {}), ...(args.dataId !== undefined ? {dataId: args.dataId} : {})}
      const requireConfig = () => {
        if (args.group === undefined || args.dataId === undefined) throw new Error('action=get、history、listeners 需要 group 和 dataId。')
      }
      if (args.action === 'search') return request(args, execution, 'nacos-configs', {...target, ...(args.pageNo !== undefined ? {pageNo: args.pageNo} : {}), ...(args.pageSize !== undefined ? {pageSize: args.pageSize} : {})})
      if (args.action === 'get') { requireConfig(); return request(args, execution, 'nacos-config', target) }
      if (args.action === 'history') { requireConfig(); return request(args, execution, 'nacos-history', {...target, ...(args.historyId !== undefined ? {historyId: args.historyId} : {}), ...(args.pageNo !== undefined ? {pageNo: args.pageNo} : {}), ...(args.pageSize !== undefined ? {pageSize: args.pageSize} : {})}) }
      if (args.action === 'listeners') { requireConfig(); return request(args, execution, 'nacos-listeners', target) }
      throw new Error('action 须为 search、get、history 或 listeners。')
    }}), {kind:'connection',family:'nacos'})
  ctx.tools.register(defineTool({name: 'nacos_config_write',
    description: '配置写操作（仅 SIT）。action=preview 生成脱敏差异并签发 previewToken；publish 执行已预览的新增/修改；delete 删除已预览配置。',
    parameters: {...handle,
      action: {type:'string' as const, enum:['preview','publish','delete'], required:true, description:'preview 预览；publish 发布；delete 删除。'},
      namespaceId: string('使用 Namespace ID；public 传 public 或空字符串。'),
      group: string(),
      dataId: string(),
      kind: {type:'string' as const, enum:['create','update','delete'], description:'preview 必填；publish 用 create 或 update。'},
      type: {type:'string' as const, enum:nacosConfigTypeValues, description:'新增内容类型。'},
      content: {type:'string' as const, description:'仅新增；禁止提供敏感凭据或不透明脚本、模板内容。'},
      edits: {type:'array' as const, items:{type:'object' as const, additionalProperties:false as const, properties:{oldText:{type:'string' as const, required:true as const},newText:{type:'string' as const, required:true as const}}}, description:'修改只支持非敏感原文的唯一精确匹配替换。'},
      expectedMd5: {type:'string' as const, description:'修改和删除必须提供读取时的 MD5。'},
      previewToken: {type:'string' as const, description:'publish 和 delete 必填，来自 preview。'},
    }, output,
    async execute(args: {connectionId?: string; generation?: string; action?: string; namespaceId?: string; group?: string; dataId?: string; kind?: string; type?: string; content?: string; edits?: unknown; expectedMd5?: string; previewToken?: string}, execution: ToolExecution) {
      const input = {
        namespaceId: args.namespaceId, group: args.group, dataId: args.dataId,
        ...(args.kind !== undefined ? {kind: args.kind} : {}),
        ...(args.type !== undefined ? {type: args.type} : {}),
        ...(args.content !== undefined ? {content: args.content} : {}),
        ...(args.edits !== undefined ? {edits: args.edits} : {}),
        ...(args.expectedMd5 !== undefined ? {expectedMd5: args.expectedMd5} : {}),
        ...(args.previewToken !== undefined ? {previewToken: args.previewToken} : {}),
      }
      if (args.action === 'preview') {
        if (args.kind === undefined) throw new Error('action=preview 需要 kind。')
        return request(args, execution, 'nacos-preview', input)
      }
      if (args.action === 'publish') {
        if (args.kind !== 'create' && args.kind !== 'update') throw new Error('action=publish 的 kind 须为 create 或 update。')
        if (args.previewToken === undefined) throw new Error('action=publish 需要 previewToken。')
        return request(args, execution, 'nacos-write', input)
      }
      if (args.action === 'delete') {
        if (args.previewToken === undefined || args.expectedMd5 === undefined) throw new Error('action=delete 需要 previewToken 和 expectedMd5。')
        return request(args, execution, 'nacos-write', {...input, kind: 'delete'})
      }
      throw new Error('action 须为 preview、publish 或 delete。')
    }}), {kind:'connection',family:'nacos'})
  ctx.tools.register(defineTool({name: 'nacos_services',
    description: '服务只读操作。action=search 按 Namespace、Group、服务名分页搜索；detail 读服务详情及一个集群的实例分页。',
    parameters: {...handle,
      action: {type:'string' as const, enum:['search','detail'], required:true, description:'search 搜索；detail 详情。'},
      namespaceId: string('使用 Namespace ID；public 传 public 或空字符串。'),
      group: {type:'string' as const, description:'detail 必填。'},
      serviceName: {type:'string' as const, description:'detail 必填。'},
      clusterName: {type:'string' as const, description:'detail 可选，缺省用第一个集群，不扫描其他集群。'},
      ...page,
    }, output,
    isConcurrencySafe: () => true,
    async execute(args: {connectionId?: string; generation?: string; action?: string; namespaceId?: string; group?: string; serviceName?: string; clusterName?: string; pageNo?: number; pageSize?: number}, execution: ToolExecution) {
      const target = {namespaceId: args.namespaceId, ...(args.group !== undefined ? {group: args.group} : {}), ...(args.serviceName !== undefined ? {serviceName: args.serviceName} : {}), ...(args.pageNo !== undefined ? {pageNo: args.pageNo} : {}), ...(args.pageSize !== undefined ? {pageSize: args.pageSize} : {})}
      if (args.action === 'search') return request(args, execution, 'nacos-services', target)
      if (args.action === 'detail') {
        if (args.group === undefined || args.serviceName === undefined) throw new Error('action=detail 需要 group 和 serviceName。')
        return request(args, execution, 'nacos-service', {...target, ...(args.clusterName !== undefined ? {clusterName: args.clusterName} : {}), includeInstances: true})
      }
      throw new Error('action 须为 search 或 detail。')
    }}), {kind:'connection',family:'nacos'})
}
