import type { ConnectionFormSource } from './connection-form-types.ts'
import { endpointRow, hostPortConnectionInput } from './connection-form-endpoint.tsx'
import { ConnectionField, ConnectionSelect } from './connection-form-ui.tsx'
import { nacosSource } from '../../../shared/data-sources/nacos.ts'
import { nacosText } from '../../../shared/connection-text.ts'

export const nacosConnectionForm: ConnectionFormSource = {
  importText: nacosText,
  id: 'nacos', displayName: nacosSource.displayName,

  permissionNote: '人工配置写入需预览确认；AI 写入在 SIT 直接执行，UAT 需逐次人工授权，PVT/未设置为只读；SIT/UAT 可逐次授权 AI 查看明文。未填密码时使用匿名访问。',
  createInput: options => hostPortConnectionInput('nacos', nacosSource.defaultPort, '', options),
  showCredentials: () => true,
  endpoint(input, patch) {
    if (input.dialect !== 'nacos') return null
    return endpointRow(input, patch, <ConnectionField label="命名空间" optional className="db-form-key"><input value={input.database} maxLength={128} onChange={event => patch({ database: event.target.value })} placeholder="public，可留空" /></ConnectionField>)
  },
  advanced(input, patch) {
    if (input.dialect !== 'nacos') return null
    return <>
      <ConnectionField label="协议"><ConnectionSelect value={input.protocol || 'http'} onChange={event => patch({ protocol: event.target.value as 'http' | 'https' })}><option value="http">HTTP</option><option value="https">HTTPS</option></ConnectionSelect></ConnectionField>
      <ConnectionField label="Context path" optional><input value={input.contextPath ?? '/nacos'} maxLength={256} onChange={event => patch({ contextPath: event.target.value })} /></ConnectionField>
    </>
  },
}