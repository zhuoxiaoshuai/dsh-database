import { obText } from '../../shared/connection-text.ts'
import { oceanbaseOracleSource } from '../../shared/data-sources/oceanbase-oracle.ts'
import { hostPortConnectionInput, hostPortRow } from '../workspace/connection/connection-form-host-port.tsx'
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
    fields(input, patch) {
      if (input.dialect !== 'oceanbase-oracle') return null
      return <>{hostPortRow(input, patch)}
        <label className="db-form-label">集群名 · 可选<input value={input.cluster || ''} maxLength={256} onChange={e => patch({ cluster: e.target.value })}/></label>
        <label className="db-form-label">租户<input required value={input.tenant || ''} maxLength={128} onChange={e => patch({ tenant: e.target.value })}/></label>
        <details><summary>高级设置</summary><label className="db-form-label">默认 Schema · 可选<input value={input.database} placeholder="留空使用当前账号的默认 Schema" maxLength={128} onChange={e => patch({ database: e.target.value })}/></label></details>
      </>
    },
  },
  workspace: { mode: 'standard', useBindings: useSqlWorkspaceBindings },
}
