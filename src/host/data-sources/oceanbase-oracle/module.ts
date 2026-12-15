import { validateConnection, connectionFingerprint } from '../../../shared/connection-input.ts'
import { sqlExplorerProvider } from '../sql-explorer.ts'
import { sqlKnowledgeProvider } from '../sql-knowledge.ts'
import { createSqlTextExecution } from '../sql-execution.ts'
import { normalizeLegacyStoredSettings } from '../stored-config.ts'
import { oceanbaseOracleRuntime } from './runtime.mjs'
import type { HostSourceModule } from '../module-types.ts'

export const oceanbaseOracleModule: HostSourceModule = {
  id: 'oceanbase-oracle', family: 'sql', runtime: oceanbaseOracleRuntime,
  connection: { validate: validateConnection, fingerprint: connectionFingerprint, normalizeStoredSettings: normalizeLegacyStoredSettings },
  explorer: sqlExplorerProvider('oceanbase-oracle'), knowledge: sqlKnowledgeProvider('oceanbase-oracle'),
  execution: createSqlTextExecution('oceanbase-oracle'),
}
