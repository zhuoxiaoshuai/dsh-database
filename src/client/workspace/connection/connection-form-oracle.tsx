import { oracleText } from '../../../shared/connection-text.ts'
import { sqlConnectionPermissionNote, type ConnectionFormSource } from './connection-form-types.ts'
import { endpointRow, hostPortConnectionInput } from './connection-form-endpoint.tsx'
import { ConnectionField, ConnectionSelect } from './connection-form-ui.tsx'
import { oracleSource } from '../../../shared/data-sources/oracle.ts'

export const oracleConnectionForm: ConnectionFormSource = {
  importText: oracleText,
  id: 'oracle', displayName: oracleSource.displayName,

  permissionNote: sqlConnectionPermissionNote,
  createInput: options => hostPortConnectionInput('oracle', oracleSource.defaultPort, '', options),
  showCredentials: () => true,
  endpoint(input, patch) {
    if (input.dialect !== 'oracle') return null
    return endpointRow(input, patch, <ConnectionField label={input.oracleMode === 'service' ? 'Service Name' : 'SID'} className="db-form-key"><input required value={input.database} maxLength={128} onChange={event => patch({ database: event.target.value })} placeholder={input.oracleMode === 'service' ? '例如：ORCLPDB1' : '例如：ORCL'} /></ConnectionField>)
  },
  fields(input, patch) {
    if (input.dialect !== 'oracle') return null
    return <>
      <ConnectionField label="连接方式"><ConnectionSelect value={input.oracleMode} onChange={event => patch({ oracleMode: event.target.value as 'service' | 'sid' })}><option value="service">Service Name</option><option value="sid">SID</option></ConnectionSelect></ConnectionField>
      <ConnectionField label="驱动模式"><ConnectionSelect value={input.oracleDriverMode || 'thin'} onChange={event => patch({ oracleDriverMode: event.target.value as 'thin' | 'thick' })}><option value="thin">Thin（免客户端）</option><option value="thick">Thick（Oracle Client）</option></ConnectionSelect></ConnectionField>
      {input.oracleDriverMode === 'thick' && <ConnectionField label="Oracle Client 目录" className="db-form-span" help={{ label: 'Oracle Client 说明', text: '需安装 64 位 Instant Client，修改后需要重新连接。' }}><input value={input.oracleClientPath || ''} onChange={event => patch({ oracleClientPath: event.target.value })} placeholder="C:\oracle\instantclient_19" maxLength={1024} /></ConnectionField>}
    </>
  },
}