import { obMysqlText } from '../../shared/connection-text.ts'
import { oceanbaseMysqlSource } from '../../shared/data-sources/oceanbase-mysql.ts'
import { endpointRow, hostPortConnectionInput } from '../workspace/connection/connection-form-endpoint.tsx'
import { sqlConnectionPermissionNote } from '../workspace/connection/connection-form-types.ts'
import { useSqlWorkspaceBindings } from '../sql/workspace-bindings.tsx'
import { sqlHistory } from './sql-history.tsx'
import type { ClientSourceModule } from './types.ts'

export const oceanbaseMysqlModule: ClientSourceModule = {
  id: 'oceanbase-mysql', descriptor: oceanbaseMysqlSource, history: sqlHistory('oceanbase-mysql'),
  logo: { viewBox: '0 0 32 32', artwork: <text x="1" y="23" fill="currentColor" fontSize="20">OB</text> },
  connection: {
    importText: obMysqlText,
    id: 'oceanbase-mysql', displayName: oceanbaseMysqlSource.displayName,
    permissionNote: sqlConnectionPermissionNote,
    help: { label: '租户与集群说明', text: '集群名仅用于经 OBProxy（2883）连接；直连 OBServer（2881）请留空。账号按「用户名@租户」组合，密码单独输入。' },
    createInput: options => hostPortConnectionInput('oceanbase-mysql', 2881, '', options, { tenant: '' }),
    showCredentials: () => true,
    endpoint(input, patch) {
      if (input.dialect !== 'oceanbase-mysql') return null
      return endpointRow(input, patch, <label className="db-form-label db-form-key">租户 · 必填<input required value={input.tenant || ''} maxLength={128} onChange={event => patch({ tenant: event.target.value })} /></label>)
    },
    fields(input, patch) {
      if (input.dialect !== 'oceanbase-mysql') return null
      return <>
        <label className="db-form-label">集群名 · 可选<input value={input.cluster || ''} maxLength={256} onChange={event => patch({ cluster: event.target.value })}/></label>
        <label className="db-form-label">默认数据库 · 可选<input value={input.database} placeholder="留空使用租户默认库" maxLength={128} onChange={event => patch({ database: event.target.value })}/></label>
      </>
    },
  },
  workspace: { mode: 'standard', useBindings: useSqlWorkspaceBindings },
}
