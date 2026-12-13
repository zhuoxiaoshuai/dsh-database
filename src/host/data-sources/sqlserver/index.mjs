import { sqlProviderCapabilities } from '../../../shared/data-sources/sql-capabilities.ts'
import { sqlserverDialect } from './driver.mjs'
import * as connection from './connection.mjs'
import * as catalog from './catalog.mjs'
import * as policy from './policy.mjs'
import * as maintenance from './maintenance.mjs'
import { sqlserverRuntime } from './runtime.mjs'

const LOST = /ECONN|ETIMEOUT|ESOCKET|ConnectionError|connection is closed|socket hang up/i
const TIMEOUT = /ETIMEOUT|TimeoutError|timeout/i
const isFatalQuery = (error, flags = {}) => {
  if (flags.aborted || flags.cancelled || error?.cancelled) return true
  return LOST.test(`${error?.code || ''} ${error?.message || ''}`)
}
const isFatalCatalog = error => !error?.cancelled && LOST.test(`${error?.code || ''} ${error?.message || ''}`)

export const sqlserverProvider = Object.freeze({
  id: 'sqlserver', family: 'sql',
  runtime: sqlserverRuntime,
  capabilities: Object.freeze({ ...sqlProviderCapabilities('sqlserver'), showStatement: true }),
  connection,
  driver: sqlserverDialect,
  catalog,
  policy,
  maintenance,
  recovery: Object.freeze({
    discardOnCancel: true,
    discardOnTimeout: error => TIMEOUT.test(`${error?.code || ''} ${error?.message || ''}`),
    isFatalCatalog,
    isFatalQuery,
  }),
})
