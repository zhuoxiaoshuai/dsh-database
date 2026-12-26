import { validateConnection, connectionFingerprint } from '../../../shared/connection-input.ts'
import { oceanbaseMysqlRuntime } from './runtime.mjs'
import { sqlExplorerProvider } from '../sql-explorer.ts'
import { sqlKnowledgeProvider } from '../sql-knowledge.ts'
import type { HostSourceModule } from '../module-types.ts'
import { normalizeLegacyStoredSettings } from '../stored-config.ts'
import { createSqlTextExecution } from '../sql-execution.ts'

export const oceanbaseMysqlModule: HostSourceModule = {
  id: 'oceanbase-mysql', family: 'sql', runtime: oceanbaseMysqlRuntime,
  connection: { validate: validateConnection, fingerprint: connectionFingerprint, normalizeStoredSettings: normalizeLegacyStoredSettings },
  explorer: sqlExplorerProvider('oceanbase-mysql'), knowledge: sqlKnowledgeProvider('oceanbase-mysql'),
  execution: createSqlTextExecution('oceanbase-mysql'),
}
