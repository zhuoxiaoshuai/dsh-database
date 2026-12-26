import { scope, paging } from './configuration-service.mjs'
import { NacosError } from './http-client.mjs'
export class NamingService {
  constructor(client) { this.client = client }
  async read(action, input, signal) {
    const target = scope(input), namespaceId = target.namespaceId || 'public'
    if (action === 'nacos-services') {
      const data = await this.client.request('/v1/ns/catalog/services', {query: {namespaceId, ...paging(input), serviceNameParam: input.serviceName || '', groupNameParam: input.group || '', withInstances: false}, signal})
      return {items: data.serviceList || data.list || [], total: data.count ?? data.totalCount}
    }
    if (!input.group || !input.serviceName) throw new NacosError('invalid', '请明确提供 Group 和服务名。')
    const serviceName = `${input.group}@@${input.serviceName}`
    if (action === 'nacos-service') {
      const service = await this.client.request('/v1/ns/catalog/service', {query: {namespaceId, serviceName}, signal})
      if (!input.includeInstances) return service
      const clusterName = input.clusterName || service.clusters?.[0]?.name || 'DEFAULT'
      const instances = await this.client.request('/v1/ns/catalog/instances', {query: {namespaceId, serviceName, clusterName, ...paging(input)}, signal})
      return {...service, clusterName, instances}
    }
    if (action === 'nacos-instances') return this.client.request('/v1/ns/catalog/instances', {query: {namespaceId, serviceName, clusterName: input.clusterName || 'DEFAULT', ...paging(input)}, signal})
    throw new NacosError('unsupported', '不支持此 Nacos 服务读取操作。')
  }

  /**
   * 实例上下线：只切 enabled，不删实例。
   * v1 命名接口成功回执是纯文本 ok，且 ephemeral 必须与注册态一致，否则 Nacos 直接拒绝。
   */
  async write(input, signal) {
    const namespaceId = typeof input.namespaceId === 'string' ? input.namespaceId : ''
    if (!input.group || !input.serviceName) throw new NacosError('invalid', '请明确提供 Group 和服务名。')
    if (typeof input.ip !== 'string' || !input.ip) throw new NacosError('invalid', '请明确提供实例 IP。')
    if (!Number.isSafeInteger(input.port) || input.port < 1 || input.port > 65535) throw new NacosError('invalid', '实例端口无效。')
    if (typeof input.enabled !== 'boolean') throw new NacosError('invalid', '请明确提供实例启用状态。')
    const query = {
      namespaceId,
      serviceName: `${input.group}@@${input.serviceName}`,
      groupName: input.group,
      clusterName: input.clusterName || 'DEFAULT',
      ip: input.ip,
      port: input.port,
      enabled: input.enabled,
      ...(typeof input.ephemeral === 'boolean' ? {ephemeral: input.ephemeral} : {}),
      ...(input.weight !== undefined ? {weight: input.weight} : {}),
    }
    const result = await this.client.request('/v1/ns/instance', {method: 'PUT', query, signal, text: true})
    if (String(result).trim().toLowerCase() !== 'ok') throw new NacosError('conflict', '实例状态未得到成功回执，请刷新实例列表核对。')
    return {serviceName: input.serviceName, group: input.group, clusterName: query.clusterName, ip: input.ip, port: input.port, enabled: input.enabled}
  }
}
