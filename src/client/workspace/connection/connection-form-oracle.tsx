import { oracleText } from '../../../shared/connection-text.ts'
import { sqlConnectionPermissionNote, type ConnectionFormSource } from './connection-form-types.ts'
import { hostPortConnectionInput, hostPortRow } from './connection-form-host-port.tsx'
import { oracleSource } from '../../../shared/data-sources/oracle.ts'

export const oracleConnectionForm: ConnectionFormSource = {
  importText: oracleText,
  id: 'oracle', displayName: oracleSource.displayName,

  permissionNote: sqlConnectionPermissionNote,
  createInput: options => hostPortConnectionInput('oracle', oracleSource.defaultPort, '', options),
  showCredentials: () => true,
  fields(input, patch) {
    if (input.dialect !== 'oracle') return null
    return <>
      {hostPortRow(input, patch)}
      <label className="db-form-label">驱动模式<select value={input.oracleDriverMode || 'thin'} onChange={event=>patch({oracleDriverMode:event.target.value as 'thin'|'thick'})}><option value="thin">Thin（免客户端）</option><option value="thick">Thick（Oracle Client）</option></select></label>
      {input.oracleDriverMode==='thick' && <label className="db-form-label">Oracle Client 目录<input value={input.oracleClientPath || ''} onChange={event=>patch({oracleClientPath:event.target.value})} placeholder="C:\oracle\instantclient_19" maxLength={1024}/><small>需要本机 64 位 Instant Client Basic；修改后重建连接。</small></label>}
      <label className="db-form-label">连接方式<select value={input.oracleMode} onChange={event => patch({ oracleMode: event.target.value as 'service' | 'sid' })}><option value="service">Service Name</option><option value="sid">SID</option></select></label>
      <label className="db-form-label">{input.oracleMode === 'service' ? 'Service Name' : 'SID'}<input required value={input.database} maxLength={128} onChange={event => patch({ database: event.target.value })} placeholder={input.oracleMode === 'service' ? '例如：ORCLPDB1' : '例如：ORCL'} /></label>
    </>
  },
}
