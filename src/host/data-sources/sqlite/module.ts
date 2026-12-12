import { validateConnection, connectionFingerprint } from '../../../shared/connection-input.ts'
import { sqliteRuntime } from './runtime.mjs'
import { sqlExplorerProvider } from '../sql-explorer.ts'
import { sqlKnowledgeProvider } from '../sql-knowledge.ts'
import { createSqlTextExecution } from '../sql-execution.ts'
import { normalizeLegacyStoredSettings } from '../stored-config.ts'
import type { HostSourceModule } from '../module-types.ts'

export const sqliteModule: HostSourceModule = {
  id: 'sqlite', family: 'sql', runtime: sqliteRuntime,
  connection: { validate: validateConnection, fingerprint: connectionFingerprint, normalizeStoredSettings: normalizeLegacyStoredSettings },
  explorer: sqlExplorerProvider('sqlite'), knowledge: sqlKnowledgeProvider('sqlite'), execution: createSqlTextExecution('sqlite'),
}
