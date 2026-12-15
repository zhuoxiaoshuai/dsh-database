import { validateConnection, connectionFingerprint } from '../../../shared/connection-input.ts'
import { postgresqlRuntime } from './runtime.mjs'
import { sqlExplorerProvider } from '../sql-explorer.ts'
import { sqlKnowledgeProvider } from '../sql-knowledge.ts'
import { normalizeLegacyStoredSettings } from '../stored-config.ts'
import { createSqlTextExecution } from '../sql-execution.ts'
import type { HostSourceModule } from '../module-types.ts'

export const postgresqlModule: HostSourceModule = {
  id: 'postgresql', family: 'sql', runtime: postgresqlRuntime,
  connection: { validate: validateConnection, fingerprint: connectionFingerprint, normalizeStoredSettings: normalizeLegacyStoredSettings },
  explorer: sqlExplorerProvider('postgresql'), knowledge: sqlKnowledgeProvider('postgresql'),
  execution: createSqlTextExecution('postgresql'),
}
