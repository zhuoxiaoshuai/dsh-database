import { obText } from '../../shared/connection-text.ts'
import { oceanbaseOracleSource } from '../../shared/data-sources/oceanbase-oracle.ts'
import { endpointRow, hostPortConnectionInput } from '../workspace/connection/connection-form-endpoint.tsx'
import { sqlConnectionPermissionNote } from '../workspace/connection/connection-form-types.ts'
import { useSqlWorkspaceBindings } from '../sql/workspace-bindings.tsx'
import { sqlHistory } from './sql-history.tsx'
import type { ClientSourceModule } from './types.ts'

export const oceanbaseOracleModule: ClientSourceModule = {
  id: 'oceanbase-oracle', descriptor: oceanbaseOracleSource, history: sqlHistory('oceanbase-oracle'),
  logo: { viewBox: '0 0 32 32', className: 'db-dialect-oracle', artwork: <text x="1" y="23" fill="currentColor" fontSize="20">OB</text> },
  connection: {
    importText: obText,
    id: 'oceanbase-oracle', displayName: oceanbaseOracleSource.displayName,
    permissionNote: sqlConnectionPermissionNote,
    createInput: options => hostPortConnectionInput('oceanbase-oracle', 2881, '', options, { tenant: '' }),
    showCredentials: () => true,
    endpoint(input, patch) {
      if (input.dialect !== 'oceanbase-oracle') return null
      return endpointRow(input, patch, <label className="db-form-label db-form-key">租户 · 必填<input required value={input.tenant || ''} maxLength={128} onChange={event => patch({ tenant: event.target.value })} /></label>)
    },
    fields(input, patch) {
      if (input.dialect !== 'oceanbase-oracle') return null
      return <>
        <label className="db-form-label">集群名 · 可选<input value={input.cluster || ''} maxLength={256} onChange={e => patch({ cluster: e.target.value })}/></label>
        <label className="db-form-label">默认 Schema · 可选<input value={input.database} placeholder="留空用账号默认 Schema" maxLength={128} onChange={e => patch({ database: e.target.value })}/></label>
      </>
    },
  },
  workspace: { mode: 'standard', useBindings: useSqlWorkspaceBindings },
}
