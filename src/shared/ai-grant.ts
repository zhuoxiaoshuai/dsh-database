/** 人工即时授权（Nacos 写入 / 脱敏读取）在 Host 与插件页之间共享的待审条目形状。 */
export type GrantWriteKind = 'create' | 'update' | 'delete' | 'online' | 'offline'

export type NacosWriteGrantView = {
  operation: 'config' | 'instance'
  writeKind: GrantWriteKind
  connectionId: string
  connectionName: string
  environment: string
  namespaceId: string
  group: string
  dataId?: string
  serviceName?: string
  ip?: string
  port?: number
  clusterName?: string
  type?: string
  /** 配置正文的完整明文（加密配置与人审弹窗共享同一份视图；不得写入模型上下文或审计）。 */
  before?: string
  /** 变更后的完整明文；删除时为空串。 */
  after?: string
}

export type NacosUnmaskGrantView = {
  connectionId: string
  connectionName: string
  environment: string
  resource: string
  fields: string[]
  scope: 'read' | 'preview'
}

export type GrantPendingView = {
  id: string
  kind: 'nacos-write' | 'nacos-unmask'
  toolName: string
  createdAt: number
  expiresAt: number
  write?: NacosWriteGrantView
  unmask?: NacosUnmaskGrantView
}