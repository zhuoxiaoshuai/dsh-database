import { obText } from '../../shared/connection-text.ts'
import { oceanbaseOracleSource } from '../../shared/data-sources/oceanbase-oracle.ts'
import { endpointRow, hostPortConnectionInput } from '../workspace/connection/connection-form-endpoint.tsx'
import { ConnectionField } from '../workspace/connection/connection-form-ui.tsx'
import { sqlConnectionPermissionNote } from '../workspace/connection/connection-form-types.ts'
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
      return endpointRow(input, patch, <ConnectionField label="租户" className="db-form-key"><input required value={input.tenant || ''} maxLength={128} onChange={event => patch({ tenant: event.target.value })} /></ConnectionField>)
    },
    fields(input, patch) {
      if (input.dialect !== 'oceanbase-oracle') return null
      return <>
        <ConnectionField label="集群名" optional><input value={input.cluster || ''} maxLength={256} onChange={e => patch({ cluster: e.target.value })} /></ConnectionField>
        <ConnectionField label="默认 Schema" optional><input value={input.database} placeholder="留空用账号默认 Schema" maxLength={128} onChange={e => patch({ database: e.target.value })} /></ConnectionField>
      </>
    },
  },
}
