import { mysqlText } from '../../../shared/connection-text.ts'
import { sqlConnectionPermissionNote, type ConnectionFormSource } from './connection-form-types.ts'
import { endpointRow, hostPortConnectionInput } from './connection-form-endpoint.tsx'
import { mysqlSource } from '../../../shared/data-sources/mysql.ts'

export const mysqlConnectionForm: ConnectionFormSource = {
  importText: mysqlText,
  id: 'mysql', displayName: mysqlSource.displayName,

  permissionNote: sqlConnectionPermissionNote,
  createInput: options => hostPortConnectionInput('mysql', mysqlSource.defaultPort, '', options),
  showCredentials: () => true,
  endpoint(input, patch) {
    if (input.dialect !== 'mysql') return null
    return endpointRow(input, patch, <label className="db-form-label db-form-key">数据库 · 可选<input value={input.database} maxLength={128} onChange={event => patch({ database: event.target.value })} placeholder="可留空，先连接服务器" /></label>)
  },
}
