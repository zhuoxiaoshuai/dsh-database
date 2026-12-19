import { oracleText } from '../../../shared/connection-text.ts'
import { sqlConnectionPermissionNote, type ConnectionFormSource } from './connection-form-types.ts'
import { endpointRow, hostPortConnectionInput } from './connection-form-endpoint.tsx'
import { oracleSource } from '../../../shared/data-sources/oracle.ts'
import { ResourceHelp } from '../parts/overlay/action-menu.tsx'

export const oracleConnectionForm: ConnectionFormSource = {
  importText: oracleText,
  id: 'oracle', displayName: oracleSource.displayName,

  permissionNote: sqlConnectionPermissionNote,
  createInput: options => hostPortConnectionInput('oracle', oracleSource.defaultPort, '', options),
  showCredentials: () => true,
  endpoint(input, patch) {
    if (input.dialect !== 'oracle') return null
    return endpointRow(input, patch, <label className="db-form-label db-form-key">{input.oracleMode === 'service' ? 'Service Name' : 'SID'} · 必填<input required value={input.database} maxLength={128} onChange={event => patch({ database: event.target.value })} placeholder={input.oracleMode === 'service' ? '例如：ORCLPDB1' : '例如：ORCL'} /></label>)
  },
  fields(input, patch) {
    if (input.dialect !== 'oracle') return null
    return <>
      <label className="db-form-label">连接方式 · 必填<select value={input.oracleMode} onChange={event => patch({ oracleMode: event.target.value as 'service' | 'sid' })}><option value="service">Service Name</option><option value="sid">SID</option></select></label>
      <label className="db-form-label">驱动模式<select value={input.oracleDriverMode || 'thin'} onChange={event=>patch({oracleDriverMode:event.target.value as 'thin'|'thick'})}><option value="thin">Thin（免客户端）</option><option value="thick">Thick（Oracle Client）</option></select></label>
      {input.oracleDriverMode==='thick' && <label className="db-form-label db-form-span"><span className="db-form-label-text">Oracle Client 目录 · 必填<ResourceHelp label="Oracle Client 说明">需安装 64 位 Instant Client，修改后需要重新连接。</ResourceHelp></span><input value={input.oracleClientPath || ''} onChange={event=>patch({oracleClientPath:event.target.value})} placeholder="C:\oracle\instantclient_19" maxLength={1024}/></label>}
    </>
  },
}
