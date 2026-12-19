import { sqlConnectionPermissionNote, type ConnectionFormSource } from './connection-form-types.ts'
import { endpointRow, hostPortConnectionInput } from './connection-form-endpoint.tsx'
import { sqlserverText } from '../../../shared/connection-text.ts'
import { sqlserverSource } from '../../../shared/data-sources/sqlserver.ts'

export const sqlserverConnectionForm: ConnectionFormSource = {
  importText: sqlserverText,
  id: 'sqlserver', displayName: sqlserverSource.displayName,
  permissionNote: sqlConnectionPermissionNote,
  help: { label: 'SQL Server 连接说明', text: '不支持 Windows 集成认证；NTLM 需填写域、用户名和密码。关闭「信任服务器证书」时，服务器证书链必须可信。' },
  createInput: options => hostPortConnectionInput('sqlserver', sqlserverSource.defaultPort, '', options, {
    authentication: 'sql', encrypt: true, trustServerCertificate: true,
  }),
  showCredentials: () => true,
  endpoint(input, patch) {
    if (input.dialect !== 'sqlserver') return null
    return endpointRow(input, patch, <label className="db-form-label db-form-key">数据库 · 必填<input required value={input.database} maxLength={128} onChange={event => patch({ database: event.target.value })} placeholder="例如 master 或业务库" /></label>)
  },
  fields(input, patch) {
    if (input.dialect !== 'sqlserver') return null
    return <>
      <label className="db-form-label">认证方式 · 必填<select value={input.authentication ?? 'sql'} onChange={event => patch({ authentication: event.target.value as 'sql' | 'ntlm' })}>
        <option value="sql">SQL Server 认证</option>
        <option value="ntlm">NTLM（domain + 用户名 + 密码）</option>
      </select></label>
      {input.authentication === 'ntlm' && <label className="db-form-label">Domain · 必填<input required value={input.domain ?? ''} maxLength={128} onChange={event => patch({ domain: event.target.value })} placeholder="例如 CORP" autoComplete="off" /></label>}
      <label className="db-form-label">实例名 · 可选<input value={input.instanceName ?? ''} maxLength={128} onChange={event => patch({ instanceName: event.target.value })} placeholder="命名实例，例如 SQLEXPRESS" autoComplete="off" /></label>
    </>
  },
  flags(input, patch) {
    if (input.dialect !== 'sqlserver') return null
    return <>
      <label className="db-form-check"><input type="checkbox" checked={input.encrypt !== false} onChange={event => patch({ encrypt: event.target.checked })} />加密连接</label>
      <label className="db-form-check"><input type="checkbox" checked={input.trustServerCertificate !== false} onChange={event => patch({ trustServerCertificate: event.target.checked })} />信任服务器证书</label>
    </>
  },
}
