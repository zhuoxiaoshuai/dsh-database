import { validateConnection, connectionFingerprint } from '../../../shared/connection-input.ts'
import { oracleRuntime } from './runtime.mjs'
import { sqlExplorerProvider } from '../sql-explorer.ts'
import { sqlKnowledgeProvider } from '../sql-knowledge.ts'
import type { HostSourceModule } from '../module-types.ts'
import { normalizeLegacyStoredSettings } from '../stored-config.ts'
import { createSqlTextExecution } from '../sql-execution.ts'

export const oracleModule: HostSourceModule = {
  id: 'oracle', family: 'sql', runtime: oracleRuntime,
  connection: { validate: validateConnection, fingerprint: connectionFingerprint, normalizeStoredSettings: normalizeLegacyStoredSettings },
  explorer: sqlExplorerProvider('oracle'), knowledge: sqlKnowledgeProvider('oracle'), execution: createSqlTextExecution('oracle'),
}
