import type { NacosClientDescriptor } from './types.ts'
export const nacosSource: NacosClientDescriptor = Object.freeze({
  id: 'nacos', family: 'nacos', showsSchemaTree: false, displayName: 'Nacos', badge: 'NACOS', defaultPort: 8848,
  connection: {
    requiresUsername: false, requiresPassword: false,
    validateConnectionTarget(database: string) {
      if (/[\u0000-\u001f]/.test(database)) throw new Error('命名空间无效。')
    },
    connectionExtras: (input: Record<string, unknown>) => {
      if(input.protocol !== undefined && !['http','https'].includes(String(input.protocol))) throw new Error('Nacos 协议无效。')
      return {protocol: input.protocol ?? 'http', contextPath: input.contextPath ?? '/nacos'}
    },
    // 指纹须含 protocol/contextPath，与 Host 端 nacosEndpoint 一致：同 host:port 的 http/https、
    // 不同 contextPath 属不同端点，否则导入去重/sameLogin/持久缓存键会串台、复用错端点会话。
    connectionFingerprintSuffix: (input: { protocol?: string; contextPath?: string }) =>
      [String(input.protocol ?? 'http'), String(input.contextPath ?? '/nacos')],
  },
})
