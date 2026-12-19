import { validateConnection, connectionFingerprint } from '../../../shared/connection-input.ts'
import { mysqlRuntime } from './runtime.mjs'
import { sqlExplorerProvider } from '../sql-explorer.ts'
import { sqlKnowledgeProvider } from '../sql-knowledge.ts'
import type { HostSourceModule } from '../module-types.ts'
import { normalizeLegacyStoredSettings } from '../stored-config.ts'
import { createSqlTextExecution } from '../sql-execution.ts'

export const mysqlModule: HostSourceModule = {
  id: 'mysql', family: 'sql', runtime: mysqlRuntime,
  connection: { validate: validateConnection, fingerprint: connectionFingerprint, normalizeStoredSettings: normalizeLegacyStoredSettings },
  explorer: sqlExplorerProvider('mysql'), knowledge: sqlKnowledgeProvider('mysql'), execution: createSqlTextExecution('mysql'),
}
