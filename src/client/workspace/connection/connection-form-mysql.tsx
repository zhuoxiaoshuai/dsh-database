import { mysqlText } from '../../../shared/connection-text.ts'
import { sqlConnectionPermissionNote, type ConnectionFormSource } from './connection-form-types.ts'
import { endpointRow, hostPortConnectionInput } from './connection-form-endpoint.tsx'
import { ConnectionField } from './connection-form-ui.tsx'
import { mysqlSource } from '../../../shared/data-sources/mysql.ts'

export const mysqlConnectionForm: ConnectionFormSource = {
  importText: mysqlText,
  id: 'mysql', displayName: mysqlSource.displayName,

  permissionNote: sqlConnectionPermissionNote,
  createInput: options => hostPortConnectionInput('mysql', mysqlSource.defaultPort, '', options),
  showCredentials: () => true,
  endpoint(input, patch) {
    if (input.dialect !== 'mysql') return null
    return endpointRow(input, patch, <ConnectionField label="数据库" optional className="db-form-key"><input value={input.database} maxLength={128} onChange={event => patch({ database: event.target.value })} placeholder="可留空，先连接服务器" /></ConnectionField>)
  },
}