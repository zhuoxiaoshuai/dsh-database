import { validateConnection, connectionFingerprint } from '../../../shared/connection-input.ts'
import { sqlserverRuntime } from './runtime.mjs'
import { sqlExplorerProvider } from '../sql-explorer.ts'
import { sqlKnowledgeProvider } from '../sql-knowledge.ts'
import { normalizeLegacyStoredSettings } from '../stored-config.ts'
import { createSqlTextExecution } from '../sql-execution.ts'
import type { HostSourceModule } from '../module-types.ts'

export const sqlserverModule: HostSourceModule = {
  id: 'sqlserver', family: 'sql', runtime: sqlserverRuntime,
  connection: { validate: validateConnection, fingerprint: connectionFingerprint, normalizeStoredSettings: normalizeLegacyStoredSettings },
  explorer: sqlExplorerProvider('sqlserver'), knowledge: sqlKnowledgeProvider('sqlserver'),
  execution: createSqlTextExecution('sqlserver'),
}
